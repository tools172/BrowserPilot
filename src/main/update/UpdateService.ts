import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, shell } from 'electron'
import type { DownloadItem, Session } from 'electron'
import type { UpdateDownload, UpdateInfo, UpdateState } from '@shared/types'
import { JsonFileStore } from '../util/JsonFileStore'
import { buildUpdateInfo, fetchLatestRelease } from './github'
import { compareVersions } from './version'

/** 启动后延迟多久再发网络请求：让窗口先完成首屏，网络晚一点完全不影响启动。 */
const STARTUP_CHECK_DELAY_MS = 1_200

/**
 * `downloadURL()` 只是"发起下载"，具体的 `will-download` 事件在之后才到。
 * 在这段时间内收到的第一个下载就认为是更新包（同一瞬间用户手动触发另一个下载
 * 的概率可以忽略）；超过这个窗口还不来就放弃认领。
 */
const DOWNLOAD_GRACE_MS = 15_000

/** 进度事件很密集，推给渲染进程前先合并。 */
const PROGRESS_EMIT_INTERVAL_MS = 150

/** `downloadURL()` 之后迟迟没有 `will-download` 时，最多等这么久就报错。 */
const DOWNLOAD_WATCHDOG_MS = 30_000

/** 已下载并通过校验的安装包。跨启动复用，避免重复下载同一个版本。 */
export interface CachedInstaller {
  version: string
  path: string
  filename: string
  size: number
  md5: string
  downloadedAt: number
}

interface UpdatePrefs {
  /** 用户点过"不再提示"的版本（只忽略这个版本，更高版本仍会提示）。 */
  ignoredVersion: string | null
  lastCheckedAt: number | null
  /** 上一次下载完成的安装包；启动检查时校验 MD5 后可直接进入"安装"状态。 */
  installer: CachedInstaller | null
}

const DEFAULT_PREFS: UpdatePrefs = {
  ignoredVersion: null,
  lastCheckedAt: null,
  installer: null
}

/**
 * 版本检查与更新下载的唯一状态机（主进程持有真相）。
 *
 * 设计要点：
 * - **启动路径不碰网络**：`startupCheck()` 只读本地 `update.json`，真正请求延后并
 *   `void` 掉；结果通过事件推给渲染进程，主窗口早就显示完了。
 * - **只在发现更新时提示**：检查失败/离线仅记录状态，不打扰启动；手动检查的失败
 *   会在设置面板里显示原因。
 * - **三种用户选择**：`later()` 只忽略本次运行；`ignore()` 持久化忽略该版本；
 *   `download()` 走浏览器分区的下载通道，进度同时出现在工具栏下载面板。
 */
export class UpdateService {
  private readonly prefs: JsonFileStore<UpdatePrefs>
  private prefsCache: UpdatePrefs = { ...DEFAULT_PREFS }
  private prefsLoading: Promise<void> | null = null
  private readonly listeners = new Set<(state: UpdateState) => void>()

  private readonly state: UpdateState
  private session: Session | null = null

  private inFlight: Promise<UpdateState> | null = null
  private pendingDownloadUrl: string | null = null
  private pendingDownloadVersion: string | null = null
  private pendingDownloadAt = 0
  private downloadItem: DownloadItem | null = null
  private lastProgressEmit = 0

  constructor(baseDir = app.getPath('userData')) {
    this.prefs = new JsonFileStore<UpdatePrefs>(join(baseDir, 'update.json'), DEFAULT_PREFS)
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      latestVersion: null,
      update: null,
      download: null,
      error: null,
      checkedAt: null,
      ignoredVersion: null,
      autoCheckEnabled: isAutoCheckEnabled()
    }
  }

  get path(): string {
    return this.prefs.filePath
  }

  getState(): UpdateState {
    return this.snapshot()
  }

  subscribe(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 挂到内嵌浏览器的持久化分区上，复用它的下载目录、进度与错误处理。 */
  attach(session: Session): void {
    this.session = session
    session.on('will-download', (_event, item) => this.trackDownload(item))
  }

  /**
   * 启动时调用。会先读本地忽略记录（很小、很快），然后把网络检查排到窗口显示之后。
   * 调用方不需要 await 它。
   */
  async startupCheck(): Promise<void> {
    await this.ensurePrefs()
    this.state.autoCheckEnabled = isAutoCheckEnabled()
    this.emit()
    if (!this.state.autoCheckEnabled) {
      console.log('[update] 启动自动检查已关闭（开发态默认关闭；MY_AGENT_UPDATE_CHECK=1 可开启）')
      return
    }

    const timer = setTimeout(() => {
      void this.check()
    }, STARTUP_CHECK_DELAY_MS)
    // 计时器不应阻止应用退出。
    timer.unref?.()
  }

  /** 手动检查（设置面板）也走这里；同一时刻只允许一个请求。 */
  check(options: { manual?: boolean } = {}): Promise<UpdateState> {
    // 下载/校验期间重新检查会打乱下载状态，直接返回当前快照。
    if (this.state.status === 'downloading' || this.state.status === 'verifying') {
      return Promise.resolve(this.snapshot())
    }
    if (this.inFlight) return this.inFlight
    const run = this.runCheck(options.manual === true).finally(() => {
      this.inFlight = null
    })
    this.inFlight = run
    return run
  }

  /** "下载更新"：走浏览器分区下载，完成后状态变成 `downloaded`。 */
  async download(): Promise<UpdateState> {
    const info = this.state.update
    if (!info) throw new Error('没有可下载的更新')
    if (!info.asset) throw new Error('这个版本没有适配当前系统的安装包，请打开发布页手动下载')
    if (!this.session) throw new Error('下载服务尚未就绪')
    // 已经下载好（且能通过校验）就不要重复下载。
    if (this.state.status === 'downloaded') return this.snapshot()
    // 重复点击（或渲染进程重放）不重新开始，避免同一份安装包下两次。
    if (this.state.status === 'downloading' || this.state.status === 'verifying') {
      return this.snapshot()
    }

    const download: UpdateDownload = {
      filename: info.asset.name,
      path: null,
      receivedBytes: 0,
      totalBytes: info.asset.size,
      startedAt: Date.now(),
      error: null,
      md5: null
    }
    this.state.download = download
    this.state.status = 'downloading'
    this.state.error = null
    this.pendingDownloadUrl = info.asset.url
    this.pendingDownloadVersion = info.version
    this.pendingDownloadAt = Date.now()
    this.emit()

    try {
      this.session.downloadURL(info.asset.url)
    } catch (error) {
      this.pendingDownloadUrl = null
      this.pendingDownloadVersion = null
      this.state.status = 'available'
      download.error = describeError(error)
      this.emit()
      throw error
    }

    // 兜底：如果 will-download 一直没来（被拦截、URL 失效），不能让 UI 永远停在"下载中"。
    const watchdog = setTimeout(() => {
      if (this.state.status !== 'downloading' || this.downloadItem) return
      if (this.state.download !== download) return
      this.pendingDownloadUrl = null
      this.pendingDownloadVersion = null
      this.state.status = 'available'
      download.error = '下载没有开始，请重试或打开发布页手动下载'
      this.emit()
    }, DOWNLOAD_WATCHDOG_MS)
    watchdog.unref?.()

    return this.snapshot()
  }

  cancelDownload(): void {
    if (this.state.status !== 'downloading') return
    if (!this.downloadItem) {
      this.pendingDownloadUrl = null
      this.pendingDownloadVersion = null
      this.state.status = 'available'
      if (this.state.download) this.state.download.error = '下载已取消'
      this.emit()
      return
    }
    try {
      this.downloadItem.cancel()
    } catch {
      /* 已经结束时 cancel 会抛错，忽略即可：done 事件会收尾 */
    }
  }

  /** "以后再说"：只影响本次运行，下次启动会重新检查并提示。 */
  later(): void {
    if (!this.state.update) return
    this.state.status = 'later'
    this.emit()
  }

  /** "不再提示"：持久化忽略当前看到的这个版本。 */
  async ignore(): Promise<void> {
    const version = this.state.update?.version
    if (!version) return

    await this.ensurePrefs()
    this.prefsCache = { ...this.prefsCache, ignoredVersion: version }
    await this.savePrefs()
    this.state.ignoredVersion = version
    this.state.status = 'ignored'
    this.emit()
  }

  /** 设置面板的"恢复更新提醒"。 */
  async resetIgnore(): Promise<void> {
    await this.ensurePrefs()
    this.prefsCache = { ...this.prefsCache, ignoredVersion: null }
    await this.savePrefs()
    this.state.ignoredVersion = null
    if (this.state.update) {
      const restored = await this.restoreCachedInstaller(this.state.update)
      this.state.status = restored ? 'downloaded' : 'available'
    } else if (this.state.status === 'ignored') {
      this.state.status = 'idle'
    }
    this.emit()
  }

  async openRelease(): Promise<void> {
    const url = this.state.update?.releaseUrl
    if (!url) throw new Error('没有可打开的发布页面')
    if (!/^https?:\/\//i.test(url)) throw new Error('发布页地址无效')
    await shell.openExternal(url)
  }

  /** "立即安装"：安装前重新校验 MD5，再交给系统启动安装程序。 */
  async install(): Promise<void> {
    const cached = this.prefsCache.installer
    if (!cached) throw new Error('安装包还没有下载完成')
    const info = this.state.update
    if (info && cached.version !== info.version) {
      throw new Error('安装包版本与当前更新不一致，请重新检查更新')
    }

    // 缓存可能被移动/覆盖/损坏；安装前再算一次 MD5，失败就让用户重新下载。
    if (!(await verifyInstallerFile(cached))) {
      await this.invalidateInstaller()
      throw new Error('安装包校验失败（MD5 不匹配），请重新下载')
    }

    if (this.state.download) {
      this.state.download.path = cached.path
      this.state.download.filename = cached.filename
      this.state.download.md5 = cached.md5
    }

    const error = await shell.openPath(cached.path)
    // openPath 返回空字符串表示成功；否则是系统给的原因（文件损坏、被拦截、没有执行权限等）。
    if (error) {
      const detail =
        error === 'Failed to open path'
          ? '系统未能执行该文件，安装包可能已损坏或不是可执行程序'
          : error
      throw new Error(`无法启动安装程序：${detail}`)
    }
  }

  /* ------------------------------------------------------------- internal -- */

  private async runCheck(manual: boolean): Promise<UpdateState> {
    await this.ensurePrefs()

    this.state.status = 'checking'
    this.state.error = null
    this.emit()

    try {
      const release = await fetchLatestRelease(this.state.currentVersion)
      const info = buildUpdateInfo(release)
      const current = app.getVersion()
      this.state.currentVersion = current
      this.state.latestVersion = info.version
      this.state.checkedAt = Date.now()

      if (compareVersions(info.version, current) > 0) {
        // 换了一个新版本：上一版的下载进度/错误不再适用。
        if (this.state.update && this.state.update.version !== info.version) {
          this.state.download = null
        }
        this.state.update = info
        if (!this.shouldPrompt(info.version, manual)) {
          this.state.status = 'ignored'
        } else {
          // 上次已经下载过同一个版本：校验 MD5 后直接进入"可安装"，避免重复下载。
          const restored = await this.restoreCachedInstaller(info)
          this.state.status = restored ? 'downloaded' : 'available'
        }
        console.log(
          `[update] 发现新版本 ${info.version}（当前 ${current}，状态 ${this.state.status}）`
        )
      } else {
        this.state.update = null
        this.state.status = 'up-to-date'
        console.log(`[update] 已是最新版本（当前 ${current}，最新 ${info.version}）`)
      }

      this.prefsCache = { ...this.prefsCache, lastCheckedAt: this.state.checkedAt }
      await this.savePrefs()
    } catch (error) {
      this.state.status = 'error'
      this.state.error = describeError(error)
      console.warn(`[update] 检查更新失败：${this.state.error}`)
    }

    this.emit()
    return this.snapshot()
  }

  /** 手动检查永远展示结果；自动检查才看"不再提示"。 */
  private shouldPrompt(version: string, manual: boolean): boolean {
    if (manual) return true
    const ignored = this.prefsCache.ignoredVersion
    if (!ignored) return true
    return compareVersions(version, ignored) > 0
  }

  private trackDownload(item: DownloadItem): void {
    if (!this.pendingDownloadUrl || !this.pendingDownloadVersion) return
    if (Date.now() - this.pendingDownloadAt > DOWNLOAD_GRACE_MS) {
      this.pendingDownloadUrl = null
      this.pendingDownloadVersion = null
      return
    }

    const version = this.pendingDownloadVersion
    this.pendingDownloadUrl = null
    this.pendingDownloadVersion = null
    this.downloadItem = item

    const download = this.state.download
    if (!download) return

    const filename = item.getFilename()
    if (filename) download.filename = filename
    const total = item.getTotalBytes()
    if (total > 0) download.totalBytes = total

    item.on('updated', (_event, state) => this.updateProgress(item, state === 'interrupted'))

    item.once('done', (_event, state) => {
      this.downloadItem = null
      const current = this.state.download
      if (current) {
        current.receivedBytes = item.getReceivedBytes()
        const bytes = item.getTotalBytes()
        current.totalBytes = bytes > 0 ? bytes : current.receivedBytes
        current.path = item.getSavePath() || current.path
      }

      if (state === 'completed') {
        // 先进入"校验中"再算 MD5：校验完成前不允许安装，也不让 UI 停在 100% 的下载态。
        this.state.status = 'verifying'
        this.emit()
        void this.finalizeDownload(item, version)
        return
      }

      this.state.status = 'available'
      if (current) current.error = state === 'cancelled' ? '下载已取消' : '下载失败或连接中断'
      this.emit()
    })

    this.emit()
  }

  /** 下载完成后计算 MD5 并写入 `update.json`，供下次启动复用。 */
  private async finalizeDownload(item: DownloadItem, version: string): Promise<void> {
    const download = this.state.download
    const path = item.getSavePath() || download?.path || null

    try {
      if (!path) throw new Error('无法确定安装包保存路径')
      const file = await stat(path)
      if (!file.isFile() || file.size <= 0) throw new Error('安装包文件不存在或为空')

      const md5 = await computeMd5(path)
      const filename = basename(path)
      if (download) {
        download.path = path
        download.filename = filename
        download.receivedBytes = file.size
        download.totalBytes = file.size
        download.md5 = md5
        download.error = null
      }

      this.prefsCache = {
        ...this.prefsCache,
        installer: {
          version,
          path,
          filename,
          size: file.size,
          md5,
          downloadedAt: Date.now()
        }
      }
      await this.savePrefs()

      this.state.status = 'downloaded'
      console.log(`[update] 安装包下载完成并记录 MD5：${path}`)
    } catch (error) {
      console.warn(`[update] 安装包校验失败：${describeError(error)}`)
      if (path) await removeFile(path)
      this.prefsCache = { ...this.prefsCache, installer: null }
      await this.savePrefs()
      if (download) download.error = '安装包校验失败，请重新下载'
      this.state.status = 'available'
    }

    this.emit()
  }

  /**
   * 启动检查发现新版本时调用：如果 `update.json` 里记录着**同一个版本**的安装包，
   * 且文件大小 + MD5 都对得上，就直接恢复到 `downloaded`（提示安装），不再下载。
   */
  private async restoreCachedInstaller(info: UpdateInfo): Promise<boolean> {
    const cached = this.prefsCache.installer
    if (!cached) return false

    if (cached.version !== info.version) {
      // 旧版本的安装包与本版本无关；只清记录，不删用户"下载"目录里的文件。
      this.prefsCache = { ...this.prefsCache, installer: null }
      await this.savePrefs()
      return false
    }

    if (!(await verifyInstallerFile(cached))) {
      console.warn(`[update] 已下载安装包校验失败，删除后重新下载：${cached.path}`)
      await removeFile(cached.path)
      this.prefsCache = { ...this.prefsCache, installer: null }
      await this.savePrefs()
      return false
    }

    this.state.download = {
      filename: cached.filename,
      path: cached.path,
      receivedBytes: cached.size,
      totalBytes: cached.size,
      startedAt: cached.downloadedAt,
      error: null,
      md5: cached.md5
    }
    console.log(`[update] 复用已下载安装包（MD5 校验通过）：${cached.path}`)
    return true
  }

  /** 缓存失效（文件损坏/被删除）：删文件、清记录，回到"可下载"状态。 */
  private async invalidateInstaller(): Promise<void> {
    const cached = this.prefsCache.installer
    if (cached) await removeFile(cached.path)
    this.prefsCache = { ...this.prefsCache, installer: null }
    await this.savePrefs()
    this.state.download = null
    this.state.status = 'available'
    this.emit()
  }

  private async savePrefs(): Promise<void> {
    await this.prefs.write(this.prefsCache).catch((error: unknown) => {
      console.warn(`[update] 写入 update.json 失败：${describeError(error)}`)
    })
  }

  private updateProgress(item: DownloadItem, interrupted: boolean): void {
    const download = this.state.download
    if (!download) return

    download.receivedBytes = item.getReceivedBytes()
    const total = item.getTotalBytes()
    if (total > 0) download.totalBytes = total

    if (interrupted) {
      if (this.state.status === 'downloading') {
        this.state.status = 'available'
        download.error = '连接中断，可在下载面板继续'
      }
    } else if (this.state.status === 'available' && this.downloadItem) {
      // 用户在下载面板点了"继续"：回到下载中。
      this.state.status = 'downloading'
      download.error = null
    }

    const now = Date.now()
    if (now - this.lastProgressEmit < PROGRESS_EMIT_INTERVAL_MS) return
    this.lastProgressEmit = now
    this.emit()
  }

  private ensurePrefs(): Promise<void> {
    if (!this.prefsLoading) this.prefsLoading = this.loadPrefs()
    return this.prefsLoading
  }

  private async loadPrefs(): Promise<void> {
    try {
      this.prefsCache = await this.prefs.read()
    } catch (error) {
      console.warn(`[update] 读取 update.json 失败，使用默认值：${describeError(error)}`)
      this.prefsCache = { ...DEFAULT_PREFS }
    }
    this.state.ignoredVersion = this.prefsCache.ignoredVersion
    if (this.prefsCache.lastCheckedAt) this.state.checkedAt = this.prefsCache.lastCheckedAt
  }

  private snapshot(): UpdateState {
    return {
      ...this.state,
      update: this.state.update
        ? {
            ...this.state.update,
            asset: this.state.update.asset ? { ...this.state.update.asset } : null
          }
        : null,
      download: this.state.download ? { ...this.state.download } : null
    }
  }

  private emit(): void {
    if (this.listeners.size === 0) return
    const snapshot = this.snapshot()
    for (const listener of this.listeners) listener(snapshot)
  }
}

/**
 * 启动时是否自动检查：
 * - 打包版默认开启；
 * - 开发态默认关闭，避免每次 `pnpm dev` 都被自己的更新提示打断；
 * - `MY_AGENT_UPDATE_CHECK=1` 强制开启（测试用），`=0` 强制关闭。
 * 手动检查不受这里影响。
 */
function isAutoCheckEnabled(): boolean {
  const flag = process.env['MY_AGENT_UPDATE_CHECK']?.trim()
  if (flag === '0') return false
  return app.isPackaged || flag === '1'
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 流式计算 MD5，避免把 100MB+ 的安装包整个读进内存。 */
function computeMd5(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5')
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/** 文件存在、大小一致、MD5 一致才算有效缓存。 */
async function verifyInstallerFile(cached: CachedInstaller): Promise<boolean> {
  try {
    const file = await stat(cached.path)
    if (!file.isFile() || file.size !== cached.size) return false
    return (await computeMd5(cached.path)) === cached.md5
  } catch {
    return false
  }
}

async function removeFile(path: string): Promise<void> {
  await unlink(path).catch(() => undefined)
}
