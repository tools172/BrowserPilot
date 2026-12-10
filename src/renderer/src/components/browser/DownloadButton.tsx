import { useEffect, useRef, useState } from 'react'
import type { DownloadInfo } from '@shared/types'
import { useAppStore } from '../../store/appStore'
import { formatBytes } from '../../utils/format'

const RING_RADIUS = 10
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/** 完成/失败后圆环闪一下的时长：图标本身不占地方，颜色变化就是提示。 */
const COMPLETED_FLASH_MS = 6000
const FAILED_FLASH_MS = 8000

/** 取消的条目没有后续价值，几秒后自动从列表消失。 */
const CANCELLED_VISIBLE_MS = 3000

/**
 * 工具栏里的下载图标：圆环显示进度，完成后整圈变绿闪一下。
 *
 * 这里刻意不做常驻下载栏——不下载时它只占一个 28px 图标位；
 * 悬浮显示当前任务的摘要，点击才展开浮层列表（浮层覆盖页面，不挤压布局）。
 */
export function DownloadButton() {
  const downloads = useAppStore((state) => state.downloads)
  const openDownloadsFolder = useAppStore((state) => state.openDownloadsFolder)

  const [open, setOpen] = useState(false)
  const [flash, setFlash] = useState<'completed' | 'failed' | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const flashTimer = useRef<number | null>(null)
  const seen = useRef(new Set<string>())

  const active = downloads.filter((item) => item.state === 'progressing')
  const latest = downloads[0] ?? null
  const primary = active[0] ?? latest
  const progress = aggregateProgress(active)

  // 新完成 / 新失败：圆环变色并短暂保留，完成提示不再需要一个"横幅"。
  useEffect(() => {
    const fresh = downloads.find((item) => {
      if (item.state !== 'completed' && item.state !== 'interrupted') return false
      const key = `${item.state}:${item.id}`
      if (seen.current.has(key)) return false
      seen.current.add(key)
      return true
    })
    if (!fresh) return

    setFlash(fresh.state === 'completed' ? 'completed' : 'failed')
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(
      () => setFlash(null),
      fresh.state === 'completed' ? COMPLETED_FLASH_MS : FAILED_FLASH_MS
    )
  }, [downloads])

  useEffect(
    () => () => {
      if (flashTimer.current) window.clearTimeout(flashTimer.current)
    },
    []
  )

  // 点浮层外面、按 Esc 关闭。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const state = active.length > 0 ? 'active' : flash ?? 'idle'
  const indeterminate = active.length > 0 && progress === null
  const ratio = flash === 'completed' ? 1 : progress ?? 0
  const offset = RING_LENGTH * (1 - ratio)

  return (
    <div className={`download-wrap${open ? ' is-open' : ''}`} data-state={state} ref={wrapRef}>
      <button
        type="button"
        className="toolbar-button download-button"
        aria-label="下载"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg className="download-ring" viewBox="0 0 24 24" aria-hidden="true">
          <circle className="download-ring-track" cx="12" cy="12" r={RING_RADIUS} />
          <circle
            className={`download-ring-progress${indeterminate ? ' is-indeterminate' : ''}`}
            cx="12"
            cy="12"
            r={RING_RADIUS}
            style={{ strokeDashoffset: offset }}
          />
        </svg>
        <span className="download-glyph" aria-hidden="true">
          {flash === 'completed' ? '✓' : flash === 'failed' ? '!' : '↓'}
        </span>
        {active.length > 0 && (
          <span className="download-badge">{active.length > 9 ? '9+' : active.length}</span>
        )}
      </button>

      <div className="download-tooltip" role="tooltip">
        <div className="download-tooltip-name">{primary ? primary.filename : '下载'}</div>
        <div className="download-tooltip-meta">
          {primary ? describeDownload(primary) : '暂无下载记录'}
        </div>
        {active.length > 1 && (
          <div className="download-tooltip-more">共 {active.length} 个下载进行中</div>
        )}
        <div className="download-tooltip-hint">点击查看下载列表</div>
      </div>

      {open && (
        <div className="download-panel" role="dialog" aria-label="下载列表">
          <div className="download-panel-head">
            <span className="download-panel-title">下载</span>
            <span className="download-panel-sub">
              {active.length > 0 ? `${active.length} 个进行中` : '最近下载'}
            </span>
            <button
              type="button"
              className="download-panel-close"
              title="关闭"
              onClick={() => setOpen(false)}
            >
              ✕
            </button>
          </div>

          <div className="download-panel-list">
            {downloads.length === 0 ? (
              <div className="download-panel-empty">还没有下载</div>
            ) : (
              downloads.map((download) => (
                <DownloadItem key={download.id} download={download} />
              ))
            )}
          </div>

          <div className="download-panel-foot">
            <button
              type="button"
              className="download-panel-link"
              onClick={() => openDownloadsFolder()}
            >
              打开下载文件夹
            </button>
            <span className="download-panel-hint">默认保存到系统"下载"</span>
          </div>
        </div>
      )}
    </div>
  )
}

function DownloadItem({ download }: { download: DownloadInfo }) {
  const cancelDownload = useAppStore((state) => state.cancelDownload)
  const dismissDownload = useAppStore((state) => state.dismissDownload)
  const openDownload = useAppStore((state) => state.openDownload)
  const revealDownload = useAppStore((state) => state.revealDownload)
  const saveAsDownload = useAppStore((state) => state.saveAsDownload)
  const resumeDownload = useAppStore((state) => state.resumeDownload)

  const active = download.state === 'progressing'
  const done = download.state === 'completed'
  const failed = download.state === 'interrupted'

  // 取消是用户主动行为，留几秒确认后自动清掉，避免列表里堆无意义条目。
  useEffect(() => {
    if (download.state !== 'cancelled') return
    const timer = window.setTimeout(() => dismissDownload(download.id), CANCELLED_VISIBLE_MS)
    return () => window.clearTimeout(timer)
  }, [download.id, download.state, dismissDownload])

  const percent =
    download.totalBytes > 0
      ? Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100))
      : 0

  return (
    <div className="download-item" data-state={download.state}>
      <span className="download-item-icon" aria-hidden="true">
        {done ? '✓' : failed ? '!' : download.state === 'cancelled' ? '–' : '↓'}
      </span>

      <div className="download-item-body">
        <div className="download-item-head">
          <span className="download-item-name" title={download.savePath || download.filename}>
            {download.filename}
          </span>
          <span className="download-item-state">
            {done
              ? '已完成'
              : failed
                ? '失败'
                : download.state === 'cancelled'
                  ? '已取消'
                  : download.totalBytes > 0
                    ? `${percent}%`
                    : '下载中'}
          </span>
        </div>

        {(active || failed) && (
          <div className="download-item-track" aria-hidden="true">
            <div
              className={`download-item-fill${active && download.totalBytes <= 0 ? ' is-indeterminate' : ''}`}
              style={
                active && download.totalBytes <= 0 ? undefined : { width: `${done ? 100 : percent}%` }
              }
            />
          </div>
        )}

        <div className="download-item-meta">{describeDownload(download)}</div>

        <div className="download-item-actions">
          {done && (
            <>
              <button type="button" onClick={() => void openDownload(download.id)}>
                打开
              </button>
              <button type="button" onClick={() => revealDownload(download.id)}>
                位置
              </button>
              <button type="button" onClick={() => void saveAsDownload(download.id)}>
                另存为…
              </button>
              <button type="button" onClick={() => dismissDownload(download.id)}>
                移除
              </button>
            </>
          )}
          {failed && (
            <>
              {download.canResume && (
                <button type="button" onClick={() => resumeDownload(download.id)}>
                  继续
                </button>
              )}
              <button type="button" onClick={() => dismissDownload(download.id)}>
                移除
              </button>
            </>
          )}
          {active && (
            <button
              type="button"
              className="is-danger"
              onClick={() => cancelDownload(download.id)}
            >
              取消
            </button>
          )}
          {download.state === 'cancelled' && (
            <button type="button" onClick={() => dismissDownload(download.id)}>
              移除
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** 多个下载同时进行时，圆环显示"已下载 / 总大小"的合计进度。 */
function aggregateProgress(active: DownloadInfo[]): number | null {
  const known = active.filter((item) => item.totalBytes > 0)
  if (known.length === 0) return null
  const received = known.reduce((sum, item) => sum + item.receivedBytes, 0)
  const total = known.reduce((sum, item) => sum + item.totalBytes, 0)
  return total > 0 ? Math.min(1, received / total) : null
}

function describeDownload(download: DownloadInfo): string {
  if (download.state === 'completed') return `已完成 · ${formatBytes(download.receivedBytes)}`
  if (download.state === 'cancelled') return `已取消 · ${formatBytes(download.receivedBytes)}`
  if (download.state === 'interrupted') return download.error ?? '下载失败'

  const received = formatBytes(download.receivedBytes)
  const total = download.totalBytes > 0 ? ` / ${formatBytes(download.totalBytes)}` : ''
  const speed = download.bytesPerSecond > 0 ? ` · ${formatBytes(download.bytesPerSecond)}/s` : ''
  return `${received}${total}${speed}`
}
