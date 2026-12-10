import type { WebContents } from 'electron'
import { MAX_PAGE_TEXT } from '@shared/defaults'
import {
  pageClick,
  pageField,
  pageInfo,
  pagePickPoint,
  pagePrelude,
  pageReadText,
  pageScroll,
  pageSelectOption,
  pageSnapshot,
  pageTarget,
  pageTypeInto,
  pageWaitFor,
  pageWatchRead,
  pageWatchStart
} from './pageScripts'

/** How a click/type target is addressed. `ref` is fastest; the others survive re-renders. */
export interface TargetSpec {
  ref?: number
  selector?: string
  text?: string
  index?: number
}

export interface SnapshotElement {
  ref: number
  tag: string
  text: string
  role?: string
  type?: string
  label?: string
  placeholder?: string
  /** Symbol name of an icon-only control (`<svg><use href="#delete">` → "delete"). */
  icon?: string
  /** Nearest readable ancestor text, e.g. "封面设置" for a bare file input. */
  hint?: string
  accept?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  expanded?: boolean
  href?: string
  class?: string
  /** True for elements we keep despite being invisible (hidden file inputs). */
  hidden?: boolean
}

export interface PageSnapshot {
  url: string
  title: string
  scrollY: number
  scrollHeight: number
  viewportHeight: number
  /** CSS px width of the layout viewport — shrinks when the panel is narrow. */
  viewportWidth: number
  /** Page zoom in effect when the snapshot was taken (1 = 100%). */
  zoom?: number
  elements: SnapshotElement[]
  truncated?: boolean
  frames?: { sameOrigin: number; crossOrigin: string[] }
}

export interface PageText {
  url: string
  title: string
  text: string
  truncated: boolean
}

export interface PageInfo {
  url: string
  title: string
  scrollY: number
  scrollHeight: number
  viewportHeight: number
  viewportWidth: number
  /** Page zoom in effect (1 = 100%). */
  zoom?: number
  focused: { tag: string; text: string; placeholder: string; value: string } | null
}

export interface TargetInfo {
  ok: boolean
  error?: string
  /** Echo of the addressed ref (undefined when the target came from selector/text). */
  ref?: number
  point?: { x: number; y: number }
  rect?: { x: number; y: number; width: number; height: number }
  inViewport?: boolean
  tag?: string
  text?: string
  label?: string
  placeholder?: string
  value?: string
  editable?: boolean
  fileInput?: boolean
  ambiguous?: number
}

export interface ActionResult {
  ok: boolean
  error?: string
  url?: string
  /** Human readable confirmation of what the action did. */
  detail?: string
  /** Where the mouse press actually landed (null when the page could not be hit-tested). */
  hit?: HitInfo | null
  /** True when the centre was covered by paint and a nearby point was used instead. */
  adjusted?: boolean
  /** Why the point moved, when it did. */
  why?: string
  /** What the page did in the ~250ms after the click. */
  effect?: EffectReport | null
  point?: { x: number; y: number }
  scrollY?: number
  scrollHeight?: number
  viewportHeight?: number
  /** How long a wait condition took, in ms. */
  elapsed?: number
  value?: string
  text?: string
  checked?: boolean
  disabled?: boolean
  options?: string[]
}

export type KeyModifier = 'shift' | 'control' | 'alt' | 'meta'

/** The element a trusted mouse press actually landed on. */
export interface HitInfo {
  tag: string
  class: string
  text: string
  sameAsTarget: boolean
  insideTarget: boolean
}

/** What the page did in the window right after an action. */
export interface EffectReport {
  ok: boolean
  elapsed: number
  mutations: number
  added: number
  removed: number
  attributes: number
  newText: string[]
  urlChanged: boolean
  titleChanged: boolean
  textDelta: number
  changed: boolean
}

/** Result of resolving a click target to a concrete, hit-tested point. */
export interface ClickPlan {
  ok: boolean
  error?: string
  point?: { x: number; y: number }
  centre?: { x: number; y: number }
  adjusted?: boolean
  why?: string
  rect?: { x: number; y: number; width: number; height: number }
  inViewport?: boolean
  hit?: HitInfo | null
  centreHit?: HitInfo | null
  tag?: string
  className?: string
  text?: string
  label?: string
  icon?: string
  placeholder?: string
  value?: string
  editable?: boolean
  fileInput?: boolean
  ambiguous?: number
}

export interface ClickOptions {
  button?: 'left' | 'right' | 'middle'
  clickCount?: number
}

export interface TypeOptions {
  mode?: 'replace' | 'append'
  submit?: boolean
}

/**
 * Automation primitives that run inside a single guest `webContents`.
 * Shared by every backend implementation, so `webview` and `WebContentsView`
 * offer exactly the same agent capabilities.
 *
 * 关键设计：**动作走真实的浏览器输入通道**（`sendInputEvent` / `insertText`），
 * 而不是只派发合成 DOM 事件。贴吧、银行、电商这类站点的前端会校验
 * `event.isTrusted`、依赖真实焦点与 selection，合成事件经常"看起来点了但页面没动"。
 * 合成 DOM 事件只作为坐标不可用时的兜底。
 */
export class PageAutomation {
  constructor(private readonly wc: WebContents) {}

  async snapshot(limit = 220): Promise<PageSnapshot> {
    const snapshot = await this.run<PageSnapshot>(`(${pageSnapshot.toString()})(${Number(limit)})`)
    return { ...snapshot, zoom: this.zoom() }
  }

  read(maxChars = MAX_PAGE_TEXT): Promise<PageText> {
    const cap = Math.max(500, Math.min(maxChars, MAX_PAGE_TEXT))
    return this.run<PageText>(`(${pageReadText.toString()})(${cap})`)
  }

  async info(): Promise<PageInfo> {
    const info = await this.run<PageInfo>(`(${pageInfo.toString()})()`)
    return { ...info, zoom: this.zoom() }
  }

  target(spec: TargetSpec): Promise<TargetInfo> {
    return this.run<TargetInfo>(`(${pageTarget.toString()})(${JSON.stringify(spec)})`)
  }

  /**
   * Clicks with a trusted mouse event; falls back to DOM events when needed.
   *
   * The result is deliberately *observable*: it says which node the press hit and
   * whether the page reacted at all. "clicked, nothing happened" is the most
   * expensive ambiguity for an agent — it cannot tell a wrong pixel from a
   * missing feature — so both halves are reported instead of just "clicked".
   */
  async click(spec: TargetSpec, options: ClickOptions = {}): Promise<ActionResult> {
    if (!hasTarget(spec)) return { ok: false, error: 'provide one of ref / selector / text' }

    const plan = await this.run<ClickPlan>(`(${pagePickPoint.toString()})(${JSON.stringify(spec)})`)
    if (!plan.ok) return { ok: false, error: plan.error }
    if (plan.fileInput) {
      return {
        ok: false,
        error: 'this is a file input; use browser_upload with the local file path instead of clicking it'
      }
    }

    const point = plan.point
    if (point && plan.inViewport !== false) {
      try {
        await this.run(`(${pageWatchStart.toString()})()`)
        this.dispatchMouse(point, options)
        await delay(EFFECT_WINDOW_MS)
        const effect = await this.run<EffectReport>(`(${pageWatchRead.toString()})()`)
        return {
          ok: true,
          url: this.wc.getURL(),
          detail: `clicked ${describePlan(plan)}`,
          hit: plan.hit ?? null,
          adjusted: plan.adjusted === true,
          why: plan.why,
          effect,
          point
        }
      } catch {
        /* the page went away mid-click (navigation); fall through to the DOM path */
      }
    }

    const fallback = await this.run<ActionResult>(`(${pageClick.toString()})(${JSON.stringify(spec)})`)
    if (fallback.ok) {
      return { ...fallback, detail: `clicked ${describePlan(plan)} via DOM events` }
    }
    return fallback
  }

  async hover(spec: TargetSpec): Promise<ActionResult> {
    const target = await this.target(spec)
    if (!target.ok) return { ok: false, error: target.error }
    if (target.point) {
      const zoom = this.zoom()
      this.wc.focus()
      this.wc.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(target.point.x * zoom),
        y: Math.round(target.point.y * zoom)
      })
    }
    await delay(40)
    return { ok: true, detail: `hovered ${describeTarget(target)}` }
  }

  /** Current page zoom (1 = 100%). */
  zoom(): number {
    const factor = this.wc.zoomFactor
    return Number.isFinite(factor) && factor > 0 ? factor : 1
  }

  /**
   * Sets the page zoom. Zooming out widens the CSS viewport, which is the honest
   * way to reach desktop-only controls when the panel is narrow — unlike
   * switching to a mobile mirror of the site, which is a different product
   * surface with different semantics.
   */
  async setZoom(factor: number): Promise<number> {
    const clamped = Math.min(3, Math.max(0.25, factor))
    this.wc.setZoomFactor(clamped)
    // Layout reflows asynchronously; the next rect read must see the new viewport.
    await delay(150)
    return this.zoom()
  }

  /**
   * Focuses the field with a real click, then inserts text through Electron's
   * editing pipeline (`selectAll` + `insertText`), which is what React/Vue/Quill
   * expect. Always reads the field back so the caller can verify.
   */
  async type(spec: TargetSpec, text: string, options: TypeOptions = {}): Promise<ActionResult> {
    if (!hasTarget(spec)) return { ok: false, error: 'provide one of ref / selector / text' }

    const target = await this.target(spec)
    if (!target.ok) return { ok: false, error: target.error }
    if (target.fileInput) return { ok: false, error: 'a file input cannot receive text; use browser_upload' }
    if (target.tag === 'select') {
      return { ok: false, error: 'this is a <select>; use browser_select with the option text or value' }
    }

    const mode = options.mode === 'append' ? 'append' : 'replace'
    const canEdit =
      target.editable === true || target.tag === 'input' || target.tag === 'textarea' || target.tag === 'select'

    if (!canEdit) {
      return {
        ok: false,
        error: `ref targets a <${target.tag}> that cannot receive text; take a new snapshot and choose the input/editor element`
      }
    }

    if (target.point) {
      this.wc.focus()
      this.dispatchMouse(target.point, {})
      await delay(50)
    }

    let inserted = false
    if (target.editable !== false || target.tag === 'input' || target.tag === 'textarea') {
      try {
        if (mode === 'replace') this.wc.selectAll()
        else this.pressKey('End')
        await this.wc.insertText(text)
        inserted = true
      } catch {
        inserted = false
      }
    }

    if (!inserted) {
      const fallback = await this.run<ActionResult>(
        `(${pageTypeInto.toString()})(${JSON.stringify(spec)},${JSON.stringify(text)},${JSON.stringify(mode)})`
      )
      if (!fallback.ok) return fallback
    }

    await delay(80)
    const readback = await this.field(spec)

    // 极端情况下 insertText 没落到编辑器里（焦点被抢）：用 JS 再写一次。
    if (readback?.ok && !containsText(readback, text)) {
      const second = await this.run<ActionResult>(
        `(${pageTypeInto.toString()})(${JSON.stringify(spec)},${JSON.stringify(text)},${JSON.stringify(mode)})`
      )
      if (second?.ok) {
        await delay(40)
        const reread = await this.field(spec)
        if (reread.ok) {
          return finishTyping(reread, target, options)
        }
      }
    }

    if (options.submit) {
      this.pressKey('Enter')
      await delay(120)
    }

    if (!readback) return { ok: true, detail: `typed into ${describeTarget(target)}` }
    if (!readback.ok) {
      return { ok: true, detail: `typed into ${describeTarget(target)} (could not read the field back)` }
    }
    if (!containsText(readback, text)) {
      // 不谎报成功：写进去了但读不回来，通常说明目标不是真正的输入框。
      return {
        ok: false,
        error: `typed into ${describeTarget(target)} but the field still reads "${(readback.value || readback.text || '').slice(
          0,
          60
        )}"; it may be read-only or the editor rejected the input — take a new snapshot and pick the real input element`,
        value: readback.value,
        text: readback.text
      }
    }
    return finishTyping(readback, target, options)
  }

  field(spec: TargetSpec): Promise<ActionResult> {
    return this.run<ActionResult>(`(${pageField.toString()})(${JSON.stringify(spec)})`)
  }

  select(ref: number, value: string): Promise<ActionResult> {
    return this.run<ActionResult>(
      `(${pageSelectOption.toString()})(${Number(ref)},${JSON.stringify(value)})`
    )
  }

  /** Sends a real key press (`Enter`, `Escape`, `Tab`, `ArrowDown`, a single character…). */
  pressKey(key: string, modifiers: KeyModifier[] = []): void {
    const wc = this.wc
    wc.focus()
    if (key.length === 1) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
      wc.sendInputEvent({ type: 'char', keyCode: key, modifiers })
      wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
      return
    }
    wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
  }

  async scroll(
    mode: 'by' | 'top' | 'bottom' | 'element',
    amount = 0,
    ref: number | null = null
  ): Promise<ActionResult> {
    if (mode === 'by' && ref === null) {
      const info = await this.info()
      const x = Math.round(info.viewportWidth / 2)
      const y = Math.round(info.viewportHeight / 2)
      this.wc.sendInputEvent({
        type: 'mouseWheel',
        x,
        y,
        deltaX: 0,
        deltaY: Math.trunc(amount),
        canScroll: true
      })
      await delay(180)
      const after = await this.info()
      return {
        ok: true,
        scrollY: after.scrollY,
        scrollHeight: after.scrollHeight,
        viewportHeight: after.viewportHeight
      }
    }

    return this.run<ActionResult>(
      `(${pageScroll.toString()})(${JSON.stringify(mode)},${Number(amount) || 0},${
        ref === null ? 'null' : Number(ref)
      })`
    )
  }

  waitFor(
    selector: string | null,
    text: string | null,
    gone: boolean,
    timeoutMs: number
  ): Promise<ActionResult> {
    return this.run<ActionResult>(
      `(${pageWaitFor.toString()})(${JSON.stringify(selector)},${JSON.stringify(text)},${
        gone ? 'true' : 'false'
      },${Math.max(200, Math.min(timeoutMs, 20_000))})`
    )
  }

  /** Escape hatch: run an expression in the page and return its JSON value. */
  async evaluate(expression: string): Promise<{ ok: boolean; value?: string; error?: string }> {
    const wrapped = `(async () => {
      try {
        const value = await (${expression}
        );
        let serialised;
        try { serialised = JSON.stringify(value); } catch { serialised = String(value); }
        if (typeof serialised !== 'string') serialised = String(serialised);
        return { ok: true, value: serialised.slice(0, 8000) };
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    })()`
    try {
      return (await this.wc.executeJavaScript(wrapped, true)) as {
        ok: boolean
        value?: string
        error?: string
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Attaches local files to an `<input type="file">` identified by `ref`.
   *
   * JS 不能给 file input 赋值（安全限制），所以这里走 DevTools 协议：
   * `Runtime.evaluate` 从快照注册表里拿到元素的 objectId，再 `DOM.setFileInputFiles`。
   * 上传成功后 Chromium 会自动派发 input/change 事件，页面里的预览/校验逻辑照常触发。
   */
  async upload(ref: number, files: string[]): Promise<ActionResult> {
    const wc = this.wc
    if (wc.isDestroyed()) throw new Error('the page is no longer available (tab was closed)')
    if (files.length === 0) return { ok: false, error: 'no file path given' }

    const wasAttached = wc.debugger.isAttached()

    try {
      if (!wasAttached) wc.debugger.attach('1.3')

      const probe = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `(() => {
          const b = globalThis.__bpt;
          if (!b || !b.refs) return 'no-snapshot';
          const item = b.refs.get(${Number(ref)});
          if (!item || !item.el) return 'missing';
          const el = item.el;
          if (!(el instanceof HTMLInputElement) || el.type !== 'file') return 'not-file';
          return 'ok';
        })()`,
        returnByValue: true
      })) as { result?: { value?: unknown } }

      const state = probe.result?.value
      if (state === 'no-snapshot') {
        return { ok: false, error: 'no page snapshot yet; call browser_snapshot then upload again' }
      }
      if (state === 'missing') {
        return { ok: false, error: `element ref ${ref} not found, take a new snapshot` }
      }
      if (state !== 'ok') {
        return {
          ok: false,
          error: `ref ${ref} is not a file input; the page may use a custom uploader, ask the user to pick the file manually`
        }
      }

      const handle = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `globalThis.__bpt.refs.get(${Number(ref)}).el`,
        returnByValue: false
      })) as { result?: { objectId?: string } }

      const objectId = handle.result?.objectId
      if (!objectId) {
        return { ok: false, error: `element ref ${ref} is no longer attached, take a new snapshot` }
      }

      await wc.debugger.sendCommand('DOM.enable')
      await wc.debugger.sendCommand('DOM.setFileInputFiles', {
        files,
        objectId
      })
      await delay(120)
      return { ok: true, url: wc.getURL(), detail: `attached ${files.length} file(s) to ref ${ref}` }
    } catch (error) {
      return {
        ok: false,
        error: `automatic upload failed (${error instanceof Error ? error.message : String(error)}); ask the user to pick the file manually and continue after they confirm`
      }
    } finally {
      if (!wasAttached && wc.debugger.isAttached()) {
        try {
          wc.debugger.detach()
        } catch {
          /* already detached by the runtime */
        }
      }
    }
  }

  private dispatchMouse(point: { x: number; y: number }, options: ClickOptions): void {
    const button = options.button ?? 'left'
    const clickCount = Math.max(1, Math.min(options.clickCount ?? 1, 3))
    // `getBoundingClientRect` is CSS px, `sendInputEvent` is DIP: page zoom scales
    // the two apart. Without this the click drifts as soon as zoom != 100%.
    const zoom = this.zoom()
    const x = Math.round(point.x * zoom)
    const y = Math.round(point.y * zoom)
    this.wc.focus()
    this.wc.sendInputEvent({ type: 'mouseMove', x, y })
    for (let count = 1; count <= clickCount; count += 1) {
      this.wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: count })
      this.wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: count })
    }
  }

  private async run<T>(expression: string): Promise<T> {
    if (this.wc.isDestroyed()) {
      throw new Error('the page is no longer available (tab was closed)')
    }
    const code = `(() => { (${pagePrelude.toString()})(); return (${expression}); })()`
    return (await this.wc.executeJavaScript(code, true)) as T
  }
}

function hasTarget(spec: TargetSpec): boolean {
  return spec.ref !== undefined || Boolean(spec.selector) || Boolean(spec.text)
}

function describeTarget(target: TargetInfo): string {
  const parts = [`<${target.tag ?? 'element'}>`]
  if (target.placeholder) parts.push(`placeholder "${target.placeholder}"`)
  if (target.label) parts.push(`label "${target.label}"`)
  if (target.text) parts.push(`text "${target.text.slice(0, 40)}"`)
  return parts.join(' ')
}

/** How long we watch the page for a reaction before reporting "no visible change". */
const EFFECT_WINDOW_MS = 250

function describePlan(plan: ClickPlan): string {
  const parts = [`<${plan.tag ?? 'element'}>`]
  if (plan.className) parts.push(`class="${plan.className.slice(0, 40)}"`)
  if (plan.icon) parts.push(`icon=#${plan.icon}`)
  if (plan.label) parts.push(`label "${plan.label}"`)
  if (plan.placeholder) parts.push(`placeholder "${plan.placeholder}"`)
  if (plan.text) parts.push(`text "${plan.text.slice(0, 40)}"`)
  if (plan.adjusted) parts.push(`(moved off centre — ${plan.why ?? 'the centre was covered'})`)
  return parts.join(' ')
}

function containsText(readback: ActionResult, text: string): boolean {
  const probe = (text.trim().slice(0, 12) || text).replace(/\s+/g, '')
  if (!probe) return true
  const haystack = `${readback.value ?? ''}${readback.text ?? ''}`.replace(/\s+/g, '')
  return haystack.includes(probe)
}

function finishTyping(readback: ActionResult, target: TargetInfo, options: TypeOptions): ActionResult {
  const parts = [`typed into ${describeTarget(target)}`]
  if (options.mode === 'append') parts.push('(appended)')
  const shown = (readback.value || readback.text || '').slice(0, 60)
  if (shown) parts.push(`→ now "${shown}"`)
  if (options.submit) parts.push('and pressed Enter')
  return { ok: true, value: readback.value, text: readback.text, detail: parts.join(' ') }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
