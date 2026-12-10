import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrowserCommand, BrowserTabInfo } from '@shared/types'

interface Props {
  tabs: BrowserTabInfo[]
  activeTabId: string | null
  onCommand: (command: BrowserCommand) => void
}

interface HoverTip {
  title: string
  url: string
  left: number
  top: number
}

/** 滚轮累计到这么多像素才翻一个标签，避免触摸板的小增量一次飞好几个。 */
const WHEEL_STEP = 40
/** 两次翻页之间的最小间隔，把鼠标滚轮的一次"咔哒"合并成一次翻页。 */
const WHEEL_GAP = 200
/** 记住上一次翻页下标的时间窗：窗口内连点继续累加，窗口外重新按实际位置计算。 */
const STEP_MEMORY = 700
/** 悬浮提示的最大宽度（与 CSS 的 max-width 保持一致，用于贴边收拢）。 */
const TIP_MAX_WIDTH = 480

export function TabStrip({ tabs, activeTabId, onCommand }: Props) {
  const listRef = useRef<HTMLDivElement>(null)
  const [nav, setNav] = useState({ left: false, right: false })
  const [tip, setTip] = useState<HoverTip | null>(null)
  const wheelAcc = useRef(0)
  const lastStepAt = useRef(0)
  /** 上一次翻页停靠的标签下标，用来保证"点一下 = 走一格"，与平滑滚动进行到哪无关。 */
  const stepRef = useRef<{ index: number; at: number } | null>(null)

  /**
   * 正好翻一个标签：把目标标签的左边缘对齐到可视区左边缘。
   * 用实测的标签位置而不是固定像素，标签宽度不一致时也仍然是一格一格走。
   * 连点、或上一次平滑滚动还在半路时，用记住的下标继续走，不会因为量到中间值而停错。
   */
  const scrollOneTab = useCallback((direction: 1 | -1): void => {
    const list = listRef.current
    if (!list) return

    const listLeft = list.getBoundingClientRect().left
    const offset = list.scrollLeft
    const positions = [...list.querySelectorAll<HTMLElement>('.tab')].map(
      (tab) => tab.getBoundingClientRect().left - listLeft + offset
    )
    if (positions.length === 0) return

    const now = performance.now()
    const previous = stepRef.current
    let base: number

    if (previous && now - previous.at < STEP_MEMORY) {
      base = previous.index
    } else {
      base = 0
      let best = Number.POSITIVE_INFINITY
      positions.forEach((left, index) => {
        const distance = Math.abs(left - offset)
        if (distance < best) {
          best = distance
          base = index
        }
      })
    }

    const max = list.scrollWidth - list.clientWidth
    let index = Math.max(0, Math.min(positions.length - 1, base + direction))
    // 下标可能落在"对齐后就超过最大滚动量"的位置，退回到真正能停住的最后一格。
    while (index > 0 && positions[index] > max + 1) index -= 1

    stepRef.current = { index, at: now }
    list.scrollTo({ left: Math.min(positions[index], max), behavior: 'smooth' })
  }, [])

  /**
   * 竖直滚轮映射成横向翻页。
   * 必须用原生监听：React 的 onWheel 挂在根节点且是 passive，preventDefault 无效。
   * deltaX 占优说明是触摸板横滑 / Shift+滚轮，交给浏览器原生处理，不抢。
   */
  useEffect(() => {
    const list = listRef.current
    if (!list) return

    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey) return
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      if (list.scrollWidth - list.clientWidth <= 0) return

      event.preventDefault()
      wheelAcc.current += event.deltaY
      if (Math.abs(wheelAcc.current) < WHEEL_STEP) return

      const direction = wheelAcc.current > 0 ? 1 : -1
      wheelAcc.current = 0

      const now = performance.now()
      if (now - lastStepAt.current < WHEEL_GAP) return
      lastStepAt.current = now
      scrollOneTab(direction)
    }

    list.addEventListener('wheel', onWheel, { passive: false })
    return () => list.removeEventListener('wheel', onWheel)
  }, [scrollOneTab])

  /** 激活标签始终可见：切换、新建、关闭，以及右侧栏在窄栏/铺满之间变化时都跟着走。 */
  const revealActive = useCallback((): void => {
    const list = listRef.current
    // 折叠成窄条时尺寸为 0，此时算出来的偏移没有意义，等展开后的 ResizeObserver 再来一次。
    if (!list || list.clientWidth <= 0) return

    const active = list.querySelector<HTMLElement>('.tab.is-active')
    if (!active) return

    const listRect = list.getBoundingClientRect()
    const tabRect = active.getBoundingClientRect()
    if (tabRect.left < listRect.left) list.scrollLeft -= listRect.left - tabRect.left
    else if (tabRect.right > listRect.right) list.scrollLeft += tabRect.right - listRect.right
  }, [])

  /** 溢出时才露出左右箭头和边缘渐隐；顺带在尺寸变化后校正激活标签的位置。 */
  useEffect(() => {
    const list = listRef.current
    if (!list) return

    const updateNav = (): void => {
      const max = list.scrollWidth - list.clientWidth
      const next = { left: list.scrollLeft > 1, right: list.scrollLeft < max - 1 }
      setNav((prev) => (prev.left === next.left && prev.right === next.right ? prev : next))
      // 滚动后提示框位置就失效了，直接收掉，避免它悬在一个已经挪走的标签上。
      setTip((prev) => (prev ? null : prev))
    }

    // 先挂监听再测量：revealActive 会改 scrollLeft，它触发的 scroll 事件必须被接住，
    // 否则箭头状态可能停留在"还没滚动过"的那一帧。
    list.addEventListener('scroll', updateNav)
    updateNav()
    revealActive()

    // 右侧栏在"窄栏 / 铺满整窗"之间切换时宽度变化，只靠 scroll 事件收不到。
    const observer = new ResizeObserver(() => {
      updateNav()
      revealActive()
    })
    observer.observe(list)
    return () => {
      list.removeEventListener('scroll', updateNav)
      observer.disconnect()
    }
  }, [revealActive])

  useEffect(() => {
    revealActive()
  }, [activeTabId, tabs.length, revealActive])

  useEffect(() => {
    setTip(null)
    // 标签增删后下标整体位移，记住的翻页位置作废，下一次按实际位置重新算。
    stepRef.current = null
  }, [tabs.length])

  const showTip = (element: HTMLElement, tab: BrowserTabInfo): void => {
    const rect = element.getBoundingClientRect()
    const width = Math.min(TIP_MAX_WIDTH, window.innerWidth - 16)
    setTip({
      title: tab.title || tab.url || '新标签页',
      url: tab.url,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      top: rect.bottom + 6
    })
  }

  return (
    <>
      <div className="tab-strip">
        <div className={`tabs-shell${nav.left ? ' has-left' : ''}${nav.right ? ' has-right' : ''}`}>
          {nav.left && (
            <button
              type="button"
              className="tabs-nav is-left"
              title="向左翻一个标签页"
              onClick={() => scrollOneTab(-1)}
            >
              ‹
            </button>
          )}
          <div className="tabs" ref={listRef}>
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={`tab${tab.id === activeTabId ? ' is-active' : ''}`}
                onClick={() => onCommand({ type: 'activate-tab', tabId: tab.id })}
                onMouseEnter={(event) => showTip(event.currentTarget, tab)}
                onMouseLeave={() => setTip(null)}
              >
                <span className="tab-icon">
                  {tab.loading ? (
                    <span className="tab-spinner" />
                  ) : tab.faviconUrl ? (
                    <img src={tab.faviconUrl} alt="" />
                  ) : (
                    <span className="tab-globe">◎</span>
                  )}
                </span>
                <span className="tab-title">{tab.title || tab.url || '新标签页'}</span>
                <button
                  type="button"
                  className="tab-close"
                  title="关闭标签页"
                  onClick={(event) => {
                    event.stopPropagation()
                    onCommand({ type: 'close-tab', tabId: tab.id })
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          {nav.right && (
            <button
              type="button"
              className="tabs-nav is-right"
              title="向右翻一个标签页"
              onClick={() => scrollOneTab(1)}
            >
              ›
            </button>
          )}
        </div>
        <button type="button" className="tab-new" title="新建标签页" onClick={() => onCommand({ type: 'new-tab' })}>
          ＋
        </button>
      </div>

      {tip && (
        <div className="tab-tip" style={{ left: tip.left, top: tip.top }} role="tooltip">
          <div className="tab-tip-title">{tip.title}</div>
          <div className="tab-tip-url">{tip.url}</div>
        </div>
      )}
    </>
  )
}
