import { copyFile } from 'node:fs/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { app, dialog, shell } from 'electron'
import type { DownloadItem, Session } from 'electron'
import type { DownloadInfo, DownloadState } from '@shared/types'

/** 进度事件非常密集，推给渲染进程前先按这个间隔合并。 */
const PROGRESS_INTERVAL_MS = 120

/** 最多同时保留多少条记录，超出时丢最早的已完成条目。 */
const MAX_TRACKED = 20

interface TrackedDownload {
  id: string
  item: DownloadItem
  info: DownloadInfo
  lastSentAt: number
}

/**
 * Tracks downloads started by the embedded browser and exposes them to the UI.
 *
 * 下载不像浏览状态那样有现成的快照接口，所以这里监听浏览器分区的
 * `will-download`，把 `DownloadItem` 的生命周期（updated / done）转成
 * `DownloadInfo` 推给渲染进程。
 *
 * 默认**自动保存到系统"下载"目录**（Chrome 的做法），不弹保存对话框：
 * 代理驱动的浏览器里，一个阻塞式对话框会让自动化流程卡住；文件名冲突时
 * 自动加 ` (1)` 后缀，完成提示里提供"打开文件 / 打开所在文件夹"。
 * 需要改成弹窗时，删掉 `item.setSavePath(...)` 即可。
 */
export class DownloadService {
  private readonly directory: string
  private readonly tracked = new Map<string, TrackedDownload>()
  private readonly listeners = new Set<(items: DownloadInfo[]) => void>()
  /** Paths handed to in-flight downloads, so two items never pick the same name. */
  private readonly reserved = new Set<string>()
  private sequence = 0

  constructor(directory = resolveDownloadDirectory()) {
    this.directory = ensureDirectory(directory)
  }

  /** Starts watching `will-download` on the embedded browser's session. */
  attach(ses: Session): void {
    ses.on('will-download', (_event, item) => this.track(item))
  }

  subscribe(listener: (items: DownloadInfo[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  list(): DownloadInfo[] {
    return [...this.tracked.values()]
      .sort((a, b) => b.info.startedAt - a.info.startedAt)
      .map((entry) => ({ ...entry.info }))
  }

  cancel(id: string): void {
    const entry = this.tracked.get(id)
    if (!entry || entry.info.state !== 'progressing') return
    entry.item.cancel()
  }

  resume(id: string): void {
    const entry = this.tracked.get(id)
    if (!entry || entry.info.state !== 'interrupted' || !entry.item.canResume()) return
    entry.item.resume()
    entry.info.state = 'progressing'
    entry.info.error = undefined
    entry.info.bytesPerSecond = 0
    this.emit()
  }

  async open(id: string): Promise<void> {
    const error = await shell.openPath(this.finishedPath(id))
    // `openPath` 返回空字符串表示成功，否则是系统给的错误说明。
    if (error) throw new Error(error)
  }

  showInFolder(id: string): void {
    shell.showItemInFolder(this.finishedPath(id))
  }

  /** 默认路径是系统"下载"；这个动作让用户自己挑位置（复制一份）。 */
  async saveAs(id: string): Promise<void> {
    const entry = this.tracked.get(id)
    if (!entry) throw new Error('download not found')
    if (entry.info.state !== 'completed') throw new Error('文件还没有下载完成')

    const source = this.finishedPath(id)
    const result = await dialog.showSaveDialog({
      title: '另存为',
      defaultPath: join(this.directory, entry.info.filename),
      buttonLabel: '保存'
    })
    if (result.canceled || !result.filePath) return
    if (resolve(result.filePath) === resolve(source)) return
    await copyFile(source, result.filePath)
  }

  async openFolder(): Promise<void> {
    const error = await shell.openPath(this.directory)
    if (error) throw new Error(error)
  }

  dismiss(id: string): void {
    const entry = this.tracked.get(id)
    if (!entry) return
    if (entry.info.state === 'progressing') entry.item.cancel()
    this.reserved.delete(entry.info.savePath)
    this.tracked.delete(id)
    this.emit()
  }

  /* ------------------------------------------------------------- internal -- */

  private track(item: DownloadItem): void {
    const id = `dl_${Date.now().toString(36)}_${++this.sequence}`
    const filename = sanitizeFilename(item.getFilename())
    const savePath = this.allocateSavePath(filename)
    try {
      item.setSavePath(savePath)
    } catch (error) {
      // 保存路径不可用（权限/磁盘）时退回 Electron 默认的保存对话框。
      this.reserved.delete(savePath)
      console.warn(`[downloads] 无法设置保存路径：${error instanceof Error ? error.message : String(error)}`)
    }

    const info: DownloadInfo = {
      id,
      filename,
      savePath,
      url: item.getURL(),
      state: 'progressing',
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      bytesPerSecond: 0,
      startedAt: Date.now(),
      canResume: false
    }
    const entry: TrackedDownload = { id, item, info, lastSentAt: 0 }
    this.tracked.set(id, entry)
    this.prune()
    this.emit()

    item.on('updated', (_event, state) => {
      entry.info.receivedBytes = item.getReceivedBytes()
      entry.info.totalBytes = item.getTotalBytes()
      entry.info.bytesPerSecond = state === 'progressing' ? item.getCurrentBytesPerSecond() : 0
      // setSavePath 失败时路径由保存对话框决定，这里补上真实值。
      entry.info.savePath = item.getSavePath() || entry.info.savePath

      const nextState = state === 'interrupted' ? 'interrupted' : 'progressing'
      const stateChanged = entry.info.state !== nextState
      entry.info.state = nextState
      entry.info.error = state === 'interrupted' ? '连接中断' : undefined
      entry.info.canResume = state === 'interrupted' ? item.canResume() : false

      // 状态变化不能被节流吞掉，否则 UI 会停在"下载中 38%"。
      if (stateChanged) {
        entry.lastSentAt = Date.now()
        this.emit()
      } else {
        this.emitProgress(entry)
      }
    })

    item.once('done', (_event, state) => this.finish(entry, state))
  }

  private finish(entry: TrackedDownload, state: Exclude<DownloadState, 'progressing'>): void {
    const { item, info } = entry
    info.state = state
    info.receivedBytes = item.getReceivedBytes()
    const total = item.getTotalBytes()
    // 有的服务器不发 Content-Length：用已收字节数收尾，进度条才是满的。
    info.totalBytes = total > 0 ? total : info.receivedBytes
    info.bytesPerSecond = 0
    info.savePath = item.getSavePath() || info.savePath
    this.reserved.delete(info.savePath)
    info.error = state === 'interrupted' ? '下载失败或连接中断' : undefined
    info.canResume = state === 'interrupted' ? item.canResume() : false

    this.prune()
    this.emit()
  }

  private emitProgress(entry: TrackedDownload): void {
    const now = Date.now()
    if (now - entry.lastSentAt < PROGRESS_INTERVAL_MS) return
    entry.lastSentAt = now
    this.emit()
  }

  private emit(): void {
    if (this.listeners.size === 0) return
    const items = this.list()
    for (const listener of this.listeners) listener(items)
  }

  private prune(): void {
    if (this.tracked.size <= MAX_TRACKED) return
    const finished = [...this.tracked.values()]
      .filter((entry) => entry.info.state !== 'progressing')
      .sort((a, b) => a.info.startedAt - b.info.startedAt)
    while (this.tracked.size > MAX_TRACKED && finished.length > 0) {
      const entry = finished.shift()
      if (!entry) break
      this.reserved.delete(entry.info.savePath)
      this.tracked.delete(entry.id)
    }
  }

  private allocateSavePath(filename: string): string {
    const extension = extname(filename)
    const stem = basename(filename, extension)
    let candidate = join(this.directory, filename)
    let index = 1
    while (existsSync(candidate) || this.reserved.has(candidate)) {
      candidate = join(this.directory, `${stem} (${index})${extension}`)
      index += 1
    }
    this.reserved.add(candidate)
    return candidate
  }

  private finishedPath(id: string): string {
    const entry = this.tracked.get(id)
    if (!entry) throw new Error('download not found')
    if (entry.info.state !== 'completed') throw new Error('文件还没有下载完成')
    if (!entry.info.savePath || !existsSync(entry.info.savePath)) {
      throw new Error('文件已不存在')
    }
    return entry.info.savePath
  }
}

/**
 * `MY_AGENT_DOWNLOAD_DIR` 可覆盖保存目录（自动化测试用，避免写进真实"下载"）。
 */
function resolveDownloadDirectory(): string {
  const override = process.env['MY_AGENT_DOWNLOAD_DIR']?.trim()
  if (override) return override
  try {
    return app.getPath('downloads')
  } catch {
    return app.getPath('temp')
  }
}

/** 建好目录；失败时退回临时目录，至少下载还能落盘。 */
function ensureDirectory(directory: string): string {
  try {
    mkdirSync(directory, { recursive: true })
    return directory
  } catch {
    const fallback = app.getPath('temp')
    mkdirSync(fallback, { recursive: true })
    console.warn(`[downloads] 无法使用下载目录 ${directory}，改存 ${fallback}`)
    return fallback
  }
}

/** 去掉 Windows 不允许的字符和保留名，避免 `setSavePath` 直接失败。 */
function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 180)

  if (!cleaned) return 'download'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(cleaned) ? `_${cleaned}` : cleaned
}
