import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'
import { useAppStore } from '../store/appStore'
import { formatBytes } from '../utils/format'

/** 这些状态下弹窗需要出现在用户面前；下载完成时也会重新弹出。 */
const OPEN_STATUSES: ReadonlySet<UpdateState['status']> = new Set([
  'available',
  'downloading',
  'verifying',
  'downloaded'
])

/**
 * 启动时（以及手动检查后）的更新提示。
 *
 * 三种选择：
 * - **下载更新**：主进程用浏览器分区下载安装包，进度同时在工具栏下载面板可见；
 *   下载中可最小化成右下角一条进度条，下载完成会自动展开并提示"立即安装"；
 * - **以后再说**：主进程把状态改成 `later`，本次运行不再提示，下次启动重新检查；
 * - **不再提示**：持久化忽略当前版本，之后只在出现更高版本时才再提示。
 *
 * 下载完成的安装包会记进 `update.json`；下次启动检查到同一版本时先校验 MD5，
 * 通过就直接提示安装，不再重复下载。
 */
export function UpdateDialog() {
  const update = useAppStore((state) => state.update)
  const downloadUpdate = useAppStore((state) => state.downloadUpdate)
  const cancelUpdateDownload = useAppStore((state) => state.cancelUpdateDownload)
  const dismissUpdate = useAppStore((state) => state.dismissUpdate)
  const ignoreUpdate = useAppStore((state) => state.ignoreUpdate)
  const openRelease = useAppStore((state) => state.openUpdateRelease)
  const installUpdate = useAppStore((state) => state.installUpdate)

  /** 只关闭"当前这个状态的这个版本"；下载完成等状态变化会重新弹出。 */
  const [closedKey, setClosedKey] = useState<string | null>(null)
  /** 下载中最小化成一条进度条。 */
  const [minimized, setMinimized] = useState(false)
  /** 安装前主进程会再算一次 MD5，期间禁用按钮避免重复启动安装程序。 */
  const [installing, setInstalling] = useState(false)
  /** 安装失败（例如安装包不是可执行文件/被系统拦截）时在弹窗内说明原因。 */
  const [installError, setInstallError] = useState<string | null>(null)

  const info = update?.update ?? null
  // 把 checkedAt 也算进 key：用户"以后再说"后再手动检查一次，也要重新弹出。
  const key = `${update?.status ?? 'idle'}:${info?.version ?? ''}:${update?.checkedAt ?? 0}`
  const visible = !!update && !!info && OPEN_STATUSES.has(update.status) && closedKey !== key
  const busy = update?.status === 'downloading' || update?.status === 'verifying'

  // 离开下载/校验状态（完成或失败）时自动展开，保证"下载完成直接提示安装"。
  useEffect(() => {
    if (update && update.status !== 'downloading' && update.status !== 'verifying') {
      setMinimized(false)
    }
  }, [update?.status])

  // 状态/版本变化后清掉上一次的安装错误，避免旧提示挂在新弹窗上。
  useEffect(() => {
    setInstallError(null)
  }, [key])

  // 读屏器和键盘用户：Esc 等同"以后再说 / 取消安装 / 最小化"。
  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, key, update?.status, dismissUpdate])

  if (!visible || !update || !info) return null

  const download = update.download
  const percent =
    download && download.totalBytes > 0
      ? Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100))
      : null

  function close(): void {
    if (!update) return
    if (update.status === 'downloading' || update.status === 'verifying') {
      setMinimized(true)
      return
    }
    setClosedKey(key)
    if (update.status === 'available') dismissUpdate()
  }

  const install = async (): Promise<void> => {
    if (installing) return
    setInstalling(true)
    setInstallError(null)
    const error = await installUpdate()
    setInstalling(false)
    if (error) setInstallError(error)
    else setClosedKey(key)
  }

  // 最小化：只保留右下角一条进度条，点击可重新展开。
  if (minimized && busy && download) {
    return (
      <button
        type="button"
        className="update-mini"
        title="点击展开下载详情"
        onClick={() => setMinimized(false)}
      >
        <span className="update-mini-head">
          <span>{update.status === 'verifying' ? '正在校验安装包…' : `正在下载 v${info.version}`}</span>
          <span className="update-mini-percent">{percent === null ? '' : `${percent}%`}</span>
        </span>
        <span className="update-mini-bar">
          <span
            className="update-mini-fill"
            style={percent === null ? undefined : { width: `${percent}%` }}
          />
        </span>
      </button>
    )
  }

  return (
    <div className="overlay update-overlay">
      <div className="dialog update-dialog" role="dialog" aria-modal="true" aria-label="发现新版本">
        <header className="dialog-header">
          <h2>发现新版本 v{info.version}</h2>
          <div className="dialog-header-actions">
            {busy && (
              <button
                type="button"
                className="dialog-close dialog-minimize"
                title="最小化到右下角"
                aria-label="最小化"
                onClick={() => setMinimized(true)}
              >
                －
              </button>
            )}
            <button
              type="button"
              className="dialog-close"
              title={busy ? '下载完成后可关闭' : '关闭'}
              disabled={busy}
              onClick={close}
            >
              ✕
            </button>
          </div>
        </header>

        <div className="dialog-body">
          <p className="update-version">
            <span>当前 v{update.currentVersion}</span>
            <span className="update-arrow">→</span>
            <span className="update-version-new">v{info.version}</span>
            {info.publishedAt && <span className="update-date">发布于 {formatDate(info.publishedAt)}</span>}
          </p>

          {/* 下载/校验/已下载时不再展示大段说明，突出进度和下一步动作。 */}
          {update.status === 'available' && (
            <section className="field-group">
              <h3>更新内容</h3>
              {info.notes ? (
                <pre className="update-notes">{info.notes}</pre>
              ) : (
                <p className="field-hint">该版本没有填写发布说明，可打开发布页查看。</p>
              )}
              <button type="button" className="update-link" onClick={openRelease}>
                在 GitHub 查看完整发布说明
              </button>
            </section>
          )}

          {(update.status === 'downloading' || update.status === 'verifying') && download && (
            <div className="update-progress">
              <div className="update-progress-bar">
                <div
                  className={`update-progress-fill${
                    percent === null || update.status === 'verifying' ? ' is-indeterminate' : ''
                  }`}
                  style={
                    update.status === 'downloading' && percent !== null
                      ? { width: `${percent}%` }
                      : undefined
                  }
                />
              </div>
              <p className="field-hint">
                {update.status === 'verifying'
                  ? '下载完成，正在校验安装包（MD5）…'
                  : download.totalBytes > 0
                    ? `${formatBytes(download.receivedBytes)} / ${formatBytes(download.totalBytes)}（${percent}%）· 下载完成会自动提示安装`
                    : `已下载 ${formatBytes(download.receivedBytes)} · 下载完成会自动提示安装`}
              </p>
            </div>
          )}

          {update.status === 'available' && download?.error && (
            <p className="field-hint is-bad">{download.error}</p>
          )}

          {update.status === 'downloaded' && download && (
            <>
              <p className="field-hint is-ok">
                ✓ 安装包已下载并通过 MD5 校验（{formatBytes(download.totalBytes)}），是否立即安装？
              </p>
              {installError && <p className="field-hint is-bad">{installError}</p>}
            </>
          )}

          {update.status === 'available' && (
            <p className="field-hint">
              安装包来自 GitHub Release。运行安装包即可覆盖安装；模型配置、会话记录与网页登录态都会保留。
            </p>
          )}
        </div>

        <footer className="dialog-footer">
          {update.status === 'available' && (
            <>
              <button type="button" className="ghost-button" onClick={() => void ignoreUpdate()}>
                不再提示
              </button>
              <button type="button" className="ghost-button" onClick={close}>
                以后再说
              </button>
              {info.asset ? (
                <button type="button" className="primary-button" onClick={() => void downloadUpdate()}>
                  下载更新
                </button>
              ) : (
                <button type="button" className="primary-button" onClick={openRelease}>
                  打开发布页
                </button>
              )}
            </>
          )}

          {update.status === 'downloading' && (
            <button type="button" className="ghost-button" onClick={cancelUpdateDownload}>
              取消下载
            </button>
          )}

          {update.status === 'verifying' && (
            <button type="button" className="ghost-button" disabled>
              校验中…
            </button>
          )}

          {update.status === 'downloaded' && (
            <>
              <button type="button" className="ghost-button" onClick={close}>
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={installing}
                onClick={() => void install()}
              >
                {installing ? '正在启动…' : '立即安装'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}
