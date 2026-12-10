/**
 * 三栏布局的宽度计算与持久化。
 *
 * 布局模型：左右两栏是**固定宽度**（可以拖动分隔条改），中间对话区用 `flex: 1` 吃掉剩余空间。
 * 窗口变窄时先收右栏、再收左栏，保证对话区不窄于 `CHAT_MIN_WIDTH`；用户设定的宽度本身不改写，
 * 所以窗口重新变宽后两栏会自动恢复到设定值。
 *
 * 这里全是纯函数，`App` 渲染时算一次、拖动时再用同一个函数做上下限，行为和持久化对得上。
 */

export type PaneKind = 'sidebar' | 'browser'

/** 折叠后窄条的宽度，和 `.sidebar.is-collapsed` / `.browser-panel.is-collapsed` 对应。 */
export const COLLAPSED_WIDTH = 52

/**
 * 分隔条在布局里占的宽度。
 *
 * 不是 0/1px 而是 7px：`<webview>` 的命中区会溢出它自己的布局盒约 1px，
 * 1px 宽的分隔条有大半抓不住（实测 843.5px 处命中的是 webview 而不是分隔条）。
 * 宽条 + 内容侧 1px 竖线，既好抓又不改变观感。
 */
export const SPLITTER_WIDTH = 7

export const DEFAULT_SIDEBAR_WIDTH = 264
/** 1500px 窗口下约等于原来 `1.12fr` 的分配，升级后观感不变。 */
export const DEFAULT_BROWSER_WIDTH = 640

export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 460
export const BROWSER_MIN_WIDTH = 340
export const BROWSER_MAX_WIDTH = 1400
/** 对话区最小宽度：两侧面板再拖也不能把它压到这么窄以下。 */
export const CHAT_MIN_WIDTH = 360

export interface PaneLayoutInput {
  shellWidth: number
  /** 用户设定的左栏宽度（折叠时也保留，展开后恢复）。 */
  sidebarWidth: number
  /** 用户设定的右栏宽度。 */
  browserWidth: number
  sidebarCollapsed: boolean
  browserCollapsed: boolean
}

export interface FittedPaneWidths {
  sidebar: number
  browser: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function splitterSpace(input: PaneLayoutInput): number {
  return (input.sidebarCollapsed ? 0 : SPLITTER_WIDTH) + (input.browserCollapsed ? 0 : SPLITTER_WIDTH)
}

/** 扣掉分隔条与对话区最小宽度后，两侧面板能分到的总宽度。 */
function paneBudget(input: PaneLayoutInput): number {
  return input.shellWidth - splitterSpace(input) - CHAT_MIN_WIDTH
}

/** 把两边"想要的宽度"收进可用空间。 */
export function fitPaneWidths(input: PaneLayoutInput): FittedPaneWidths {
  const sidebarDesired = input.sidebarCollapsed ? COLLAPSED_WIDTH : input.sidebarWidth
  const browserDesired = input.browserCollapsed ? COLLAPSED_WIDTH : input.browserWidth
  const budget = paneBudget(input)

  const browser = Math.min(browserDesired, Math.max(BROWSER_MIN_WIDTH, budget - sidebarDesired))
  const sidebar = Math.min(sidebarDesired, Math.max(SIDEBAR_MIN_WIDTH, budget - browser))
  return { sidebar, browser }
}

/** 拖动左栏时的合法上限：对话区不破最小宽度的前提下，左栏最大能到多少。 */
export function clampSidebarWidth(width: number, input: PaneLayoutInput): number {
  const { browser } = fitPaneWidths(input)
  const max = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, paneBudget(input) - browser))
  return clamp(Math.round(width), SIDEBAR_MIN_WIDTH, max)
}

/** 拖动右栏时的合法上限。 */
export function clampBrowserWidth(width: number, input: PaneLayoutInput): number {
  const { sidebar } = fitPaneWidths(input)
  const max = Math.min(BROWSER_MAX_WIDTH, Math.max(BROWSER_MIN_WIDTH, paneBudget(input) - sidebar))
  return clamp(Math.round(width), BROWSER_MIN_WIDTH, max)
}

/* ------------------------------------------------------------ 持久化 */

const STORAGE_KEY = 'browserpilot.layout.v1'

export interface StoredLayout {
  sidebarWidth: number
  browserWidth: number
}

const FALLBACK: StoredLayout = {
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  browserWidth: DEFAULT_BROWSER_WIDTH
}

function readWidth(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? clamp(Math.round(value), min, max)
    : fallback
}

/**
 * 布局偏好只影响这个渲染进程，没必要穿过 IPC 存进主进程的设置文件，
 * 放 `localStorage` 就够了（清站点数据只清浏览器分区，碰不到这里）。
 */
export function loadLayoutPrefs(): StoredLayout {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return FALLBACK

    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return FALLBACK

    const record = parsed as Record<string, unknown>
    return {
      sidebarWidth: readWidth(
        record['sidebarWidth'],
        SIDEBAR_MIN_WIDTH,
        SIDEBAR_MAX_WIDTH,
        FALLBACK.sidebarWidth
      ),
      browserWidth: readWidth(
        record['browserWidth'],
        BROWSER_MIN_WIDTH,
        BROWSER_MAX_WIDTH,
        FALLBACK.browserWidth
      )
    }
  } catch {
    // 读不到/解析失败都退回默认值，布局不应该因为这个崩掉。
    return FALLBACK
  }
}

export function saveLayoutPrefs(prefs: StoredLayout): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // 写不进去（配额、隐私模式）就下次用默认值，不影响使用。
  }
}
