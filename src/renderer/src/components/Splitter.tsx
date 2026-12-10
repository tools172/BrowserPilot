import { useEffect, useRef, useState } from 'react'

interface SplitterProps {
  /** 无障碍名称，同时用作悬浮提示。 */
  label: string
  onDragStart: () => void
  /** 指针相对拖拽起点的累计位移（px）。往右为正。 */
  onDrag: (deltaX: number) => void
  onDragEnd: () => void
  /** 双击 / 回车：恢复默认宽度。 */
  onReset: () => void
}

/**
 * 三栏之间的可拖动分隔条。
 *
 * 这里只负责把"拖了多远 / 按了方向键"换算成回调；宽度怎么变、上下限是多少由 `App` 决定，
 * 于是左右两栏共用同一套交互（指针捕获、rAF 节流、拖拽期间的全屏遮罩），不用各写一遍。
 *
 * 为什么需要遮罩：指针一旦移到 `<webview>` 或原生 `WebContentsView` 上，事件可能被那一侧吃掉。
 * 遮罩盖住整个窗口，再用 `setPointerCapture` 双保险，拖动跨过网页区域也不会中断、更不会卡住。
 */
export function Splitter({ label, onDragStart, onDrag, onDragEnd, onReset }: SplitterProps) {
  const [active, setActive] = useState(false)
  const startX = useRef(0)
  const finishRef = useRef<(() => void) | null>(null)

  // 组件在拖拽途中被卸载（例如快捷键收起面板）时也要收尾，否则 body 会一直挂着 is-resizing。
  useEffect(() => () => finishRef.current?.(), [])

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 拿不到指针捕获时仍靠 window 上的监听工作，只是跨到网页上可能中断。
    }

    startX.current = event.clientX
    setActive(true)
    onDragStart()

    let delta = 0
    let frame = 0
    let finished = false

    const flush = (): void => {
      frame = 0
      onDrag(delta)
    }

    const move = (moveEvent: PointerEvent): void => {
      delta = moveEvent.clientX - startX.current
      // 合并到下一帧：拖动时每帧最多改一次宽度，避免带着 <webview> 一起过度重排。
      if (frame === 0) frame = window.requestAnimationFrame(flush)
    }

    const finish = (): void => {
      if (finished) return
      finished = true

      if (frame !== 0) {
        window.cancelAnimationFrame(frame)
        frame = 0
        onDrag(delta)
      }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.classList.remove('is-resizing')
      finishRef.current = null
      setActive(false)
      onDragEnd()
    }

    finishRef.current = finish
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    document.body.classList.add('is-resizing')
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      onReset()
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return

    event.preventDefault()
    const step = event.shiftKey ? 32 : 8
    const delta = event.key === 'ArrowLeft' ? -step : step
    // 每次按键都是一次"从当前宽度出发"的独立拖动，复用同一套 clamp 逻辑。
    onDragStart()
    onDrag(delta)
    onDragEnd()
  }

  return (
    <div
      className={`splitter${active ? ' is-active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={`${label}（拖动调整，双击恢复默认）`}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onLostPointerCapture={() => finishRef.current?.()}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
    >
      {active && <div className="splitter-shield" />}
    </div>
  )
}
