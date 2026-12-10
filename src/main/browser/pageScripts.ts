/**
 * Page-side helpers.
 *
 * Every function here is serialised with `Function.prototype.toString()` and run
 * inside the *guest* page through `webContents.executeJavaScript()`, therefore
 * each one must be completely self-contained: no imports, no closure over module
 * scope, no references to anything but browser globals.
 *
 * `pagePrelude()` installs the shared runtime on `globalThis.__bpt`; every other
 * function is executed right after it in the same JS world and only talks to
 * those helpers, so refs stay valid across separate `executeJavaScript` calls.
 */

/** Bumped when the page runtime below changes shape. */
export function pagePrelude(): void {
  const g = globalThis as any
  if (g.__bpt && g.__bpt.version === 3) return

  const collapse = (value: string | null | undefined): string =>
    (value ?? '').replace(/\s+/g, ' ').trim()

  const viewOf = (el: Element): any => (el.ownerDocument ? el.ownerDocument.defaultView : null)

  const styleOf = (el: Element): CSSStyleDeclaration | null => {
    const view = viewOf(el)
    return view ? view.getComputedStyle(el) : null
  }

  /** Real on-screen test: layout box + computed visibility (per element's own window). */
  const isVisible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = styleOf(el)
    if (!style) return true
    if (style.visibility === 'hidden' || style.display === 'none') return false
    if (Number(style.opacity || '1') <= 0.05) return false
    return true
  }

  /**
   * Bounding box in *top level* viewport coordinates. Elements inside same-origin
   * iframes get their frame offsets added so the main process can dispatch a
   * trusted mouse event at the right place.
   */
  const absRect = (el: Element): { x: number; y: number; width: number; height: number } => {
    const rect = el.getBoundingClientRect()
    let x = rect.left
    let y = rect.top
    let win: any = viewOf(el)
    let guard = 0
    while (win && win !== window && win.frameElement && guard < 8) {
      const frameRect = (win.frameElement as Element).getBoundingClientRect()
      x += frameRect.left
      y += frameRect.top
      win = win.parent
      guard += 1
    }
    return { x, y, width: rect.width, height: rect.height }
  }

  const textOf = (el: Element): string => {
    const node = el as HTMLElement
    const raw = typeof node.innerText === 'string' ? node.innerText : el.textContent
    return collapse(raw).slice(0, 100)
  }

  const placeholderOf = (el: Element): string => {
    const direct = collapse(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder'))
    if (direct) return direct.slice(0, 90)
    const aria = collapse(el.getAttribute('aria-placeholder'))
    return aria.slice(0, 90)
  }

  const classOf = (el: Element): string => {
    const raw = typeof el.className === 'string' ? el.className : (el.getAttribute('class') ?? '')
    return collapse(raw).slice(0, 60)
  }

  /** Name a control the way a human reading the form would. */
  const labelOf = (el: Element): string => {
    const aria = collapse(el.getAttribute('aria-label'))
    if (aria) return aria.slice(0, 90)

    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const node = el.ownerDocument.getElementById(labelledBy)
      if (node) return collapse(node.textContent).slice(0, 90)
    }

    if (el.id) {
      try {
        const label = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`)
        if (label) return collapse(label.textContent).slice(0, 90)
      } catch {
        /* invalid id for a selector: ignore */
      }
    }

    const wrapping = el.closest('label')
    if (wrapping) return collapse(wrapping.textContent).slice(0, 90)

    const title = collapse(el.getAttribute('title'))
    if (title) return title.slice(0, 90)

    if (el.tagName === 'IMG') return collapse((el as HTMLImageElement).alt).slice(0, 90)
    return ''
  }

  /**
   * Nearest readable ancestor text: the only context a bare `<input type=file>`
   * or an icon-only `<div>` has ("封面设置", "上传视频", …).
   */
  const hintOf = (el: Element): string => {
    const own = collapse(el.textContent)
    let node: Element | null = el.parentElement
    for (let depth = 0; node && depth < 5; depth += 1) {
      if (node === el.ownerDocument.body || node === el.ownerDocument.documentElement) break
      const text = collapse(node.textContent)
      if (text && text !== own) return text.slice(0, 60)
      node = node.parentElement
    }
    return ''
  }

  const resolve = (ref: number): { ok: true; el: Element } | { ok: false; error: string } => {
    const store = g.__bpt
    if (!store || !store.refs || typeof store.refs.get !== 'function') {
      return { ok: false, error: 'no page snapshot yet; call browser_snapshot first' }
    }
    if (store.doc !== document) {
      return { ok: false, error: 'the page navigated since the last snapshot; take a new browser_snapshot' }
    }
    const item = store.refs.get(ref)
    if (!item) return { ok: false, error: `unknown ref ${ref}; take a new browser_snapshot` }
    if (!item.el || !item.el.isConnected) {
      return { ok: false, error: `ref ${ref} is stale (element was re-rendered); take a new browser_snapshot` }
    }
    return { ok: true, el: item.el as Element }
  }

  const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

  /**
   * Waits one frame, but never longer than 50ms: a background/occluded tab
   * throttles requestAnimationFrame to ~1/min, which would otherwise make every
   * click appear to hang.
   */
  const nextFrame = (): Promise<void> =>
    new Promise((done) => {
      let finished = false
      const finish = (): void => {
        if (finished) return
        finished = true
        done()
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish)
      setTimeout(finish, 50)
    })

  /** Top document plus same-origin sub-frames (depth <= 2), used by selector targeting. */
  const documents = (): Document[] => {
    const out: Document[] = [document]
    const walk = (doc: Document, depth: number): void => {
      if (depth > 2) return
      for (const frame of Array.from(doc.querySelectorAll('iframe,frame'))) {
        let inner: Document | null = null
        try {
          inner = (frame as HTMLIFrameElement).contentDocument
        } catch {
          inner = null
        }
        if (!inner) continue
        out.push(inner)
        walk(inner, depth + 1)
      }
    }
    walk(document, 0)
    return out
  }

  const find = (
    spec: { ref?: number; selector?: string; text?: string; index?: number }
  ): { ok: true; el: Element; matches: number } | { ok: false; error: string } => {
    if (typeof spec.ref === 'number') {
      const found = resolve(spec.ref)
      return found.ok ? { ok: true, el: found.el, matches: 1 } : found
    }

    if (spec.selector) {
      for (const doc of documents()) {
        let found: Element | null = null
        try {
          found = doc.querySelector(spec.selector)
        } catch (error) {
          return { ok: false, error: `invalid selector: ${String((error as Error).message || error)}` }
        }
        if (found) return { ok: true, el: found, matches: 1 }
      }
      return { ok: false, error: `no element matches selector "${spec.selector}"` }
    }

    if (spec.text) {
      const store = g.__bpt
      const hits: Element[] = []
      if (store && store.refs && typeof store.refs.forEach === 'function') {
        store.refs.forEach((item: { el: Element }) => {
          if (!item.el || !item.el.isConnected) return
          const node = item.el as HTMLElement
          const label = collapse(
            (typeof node.innerText === 'string' ? node.innerText : node.textContent) ||
              node.getAttribute('aria-label') ||
              ''
          )
          if (label.includes(spec.text as string) && isVisible(node)) hits.push(node)
        })
      }
      if (hits.length === 0) {
        return {
          ok: false,
          error: `no element from the last snapshot contains text "${spec.text}"; take a new browser_snapshot`
        }
      }
      const index = typeof spec.index === 'number' ? Math.max(0, spec.index) : 0
      return { ok: true, el: hits[Math.min(index, hits.length - 1)], matches: hits.length }
    }

    return { ok: false, error: 'provide one of ref / selector / text' }
  }

  /**
   * Icon-only controls: `<svg><use href="#delete">` is the only name a control
   * like Tieba's "···" has. Without it the snapshot has nothing to show the
   * model and the control is invisible even though a human sees it.
   */
  const iconOf = (el: Element): string => {
    const node = el.querySelector('use')
    if (!node) return ''
    const href = node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? ''
    return href.replace(/^#/, '').trim().slice(0, 40)
  }

  /**
   * SVG leaves (`use`, `path`, …) are paint, not controls. A trusted click that
   * lands on one still fires `click` with that leaf as `e.target` — sites that
   * branch on `e.target` (Tieba does) then behave differently from a click on
   * the enclosing element. Treat them as bad click points.
   */
  const SVG_LEAF = ['use', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'g']
  const paintLeaf = (el: Element): boolean => {
    if (SVG_LEAF.indexOf(el.tagName.toLowerCase()) < 0) return false
    return collapse(el.getAttribute('class')).length === 0
  }

  const elementAt = (x: number, y: number): Element | null => {
    try {
      return document.elementFromPoint(x, y)
    } catch {
      return null
    }
  }

  /** Higher = a better place to put a real mouse press. -100 = cannot click here. */
  const scorePoint = (target: Element, x: number, y: number): number => {
    const hit = elementAt(x, y)
    if (!hit) return -100
    if (hit !== target && !target.contains(hit)) return -100
    const rect = hit.getBoundingClientRect()
    let score = 0
    if (hit === target) score += 4
    if (collapse(hit.getAttribute('class')).length > 0) score += 4
    if (paintLeaf(hit)) score -= 14
    if (rect.height < 5 || rect.width < 5) score -= 8
    if (collapse(hit.textContent).length > 0) score += 1
    return score
  }

  /** Centre first; a ring of alternatives when the centre is covered by paint. */
  const pointCandidates = (rect: { x: number; y: number; width: number; height: number }): Array<{ x: number; y: number }> => {
    const insetX = Math.max(2, Math.round(rect.width * 0.2))
    const insetY = Math.max(2, Math.round(rect.height * 0.2))
    const left = Math.round(rect.x) + insetX
    const right = Math.round(rect.x + rect.width) - insetX
    const top = Math.round(rect.y) + insetY
    const bottom = Math.round(rect.y + rect.height) - insetY
    const midX = Math.round(rect.x + rect.width / 2)
    const midY = Math.round(rect.y + rect.height / 2)
    const out: Array<{ x: number; y: number }> = []
    const push = (x: number, y: number): void => {
      const point = { x: Math.round(x), y: Math.round(y) }
      if (!out.some((other) => other.x === point.x && other.y === point.y)) out.push(point)
    }
    push(midX, midY)
    push(left, top)
    push(right, top)
    push(left, bottom)
    push(right, bottom)
    push(midX, top)
    push(midX, bottom)
    push(left, midY)
    push(right, midY)
    push(midX, Math.round(rect.y + rect.height * 0.3))
    push(midX, Math.round(rect.y + rect.height * 0.7))
    return out
  }

  const describeNode = (node: Element | null, target: Element): unknown => {
    if (!node) return null
    return {
      tag: node.tagName.toLowerCase(),
      class: classOf(node),
      text: textOf(node).slice(0, 40),
      sameAsTarget: node === target,
      insideTarget: node === target || target.contains(node)
    }
  }

  g.__bpt = {
    version: 3,
    doc: document,
    refs: new Map(),
    iconOf,
    elementAt,
    scorePoint,
    pointCandidates,
    describeNode,
    watch: null as any,
    collapse,
    viewOf,
    styleOf,
    isVisible,
    absRect,
    textOf,
    placeholderOf,
    classOf,
    labelOf,
    hintOf,
    resolve,
    find,
    sleep,
    nextFrame,
    documents
  }
}

/* -------------------------------------------------------------------------- */
/* Observation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Rich interactive snapshot.
 *
 * 不只是"标准控件"：现代站点（Vue/React/Quill）把按钮和输入框画在普通 `div`
 * 上，点击靠 `addEventListener`，DOM 里没有 `button` / `role` / `onclick` 痕迹。
 * 所以这里额外按 `cursor:pointer` 和按钮类 class 兜底，并把 `data-placeholder`、
 * `accept`、`label`、祖先提示文本一起输出——模型只有拿到这些才能区分
 * "标题框/正文框"、"图片框/视频框"。
 */
export function pageSnapshot(limit: number): unknown {
  const b = (globalThis as any).__bpt
  const store = b
  store.refs = new Map()
  store.doc = document
  store.seq = 0

  const SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    'label',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="searchbox"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="option"]',
    '[role="dialog"]',
    '[contenteditable="true"]',
    '[onclick]',
    '[data-track]',
    '[aria-haspopup]',
    '[tabindex="0"]'
  ].join(',')

  /** Elements that *look* clickable but match no semantic selector. */
  const CLICKISH_CLASS = /(^|[\s_-])(btn|button|clickable|link|tab|menu-item|option|switch|toggle|checkbox|radio)([\s_-]|$)/i

  const entries: Array<{ el: Element; rec: Record<string, unknown>; rect: { x: number; y: number; width: number; height: number } }> = []
  const crossOrigin: string[] = []
  let truncated = false
  let sameOriginFrames = 0

  const add = (el: Element): void => {
    if (entries.length >= limit) {
      truncated = true
      return
    }
    const tag = el.tagName.toLowerCase()
    const input = el as HTMLInputElement
    const isFile = tag === 'input' && input.type === 'file'
    const visible = b.isVisible(el as Element)
    // 文件输入框常常被 opacity/尺寸藏起来，但它仍然能收文件：保留并标记 hidden。
    if (!visible && !isFile) return

    const rect = b.absRect(el)
    const rec: Record<string, unknown> = {
      tag,
      text: b.textOf(el)
    }
    if (!visible) rec.hidden = true

    const role = el.getAttribute('role')
    if (role) rec.role = role
    if (input.type) rec.type = input.type
    const label = b.labelOf(el)
    if (label) rec.label = label
    const placeholder = b.placeholderOf(el)
    if (placeholder) rec.placeholder = placeholder
    const hint = b.hintOf(el)
    if (hint) rec.hint = hint
    // 纯图标控件（贴吧的"···"）没有文字、label、role，图标名是它唯一的身份。
    const icon = b.iconOf(el)
    if (icon) rec.icon = icon
    if (isFile && input.accept) rec.accept = input.accept.slice(0, 120)
    if (typeof input.value === 'string' && input.value && input.type !== 'password') {
      rec.value = b.collapse(input.value).slice(0, 80)
    }
    if (typeof input.checked === 'boolean' && (input.type === 'checkbox' || input.type === 'radio')) {
      rec.checked = input.checked
    }
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') rec.disabled = true
    if (el.getAttribute('aria-expanded') === 'true') rec.expanded = true
    if (tag === 'a' && (el as HTMLAnchorElement).href) rec.href = (el as HTMLAnchorElement).href
    const cls = b.classOf(el)
    if (cls) rec.class = cls

    entries.push({ el, rec, rect })
  }

  const collect = (root: Document | ShadowRoot, depth: number): void => {
    if (entries.length >= limit) {
      truncated = true
      return
    }

    let matched: Element[] = []
    try {
      matched = Array.from(root.querySelectorAll(SELECTOR))
    } catch {
      matched = []
    }
    for (const el of matched) add(el)

    // 兜底：cursor:pointer 的自绘控件（有上限，避免超大页面卡住）。
    let scanned = 0
    try {
      const loose = root.querySelectorAll('div,span,li,i,label,td,img,svg')
      for (const el of Array.from(loose)) {
        if (entries.length >= limit) {
          truncated = true
          break
        }
        if (scanned >= 1500) break
        scanned += 1
        if (el.matches(SELECTOR)) continue
        if (el.closest('a,button')) continue
        const style = b.styleOf(el)
        if (!style || style.cursor !== 'pointer') continue
        if (style.pointerEvents === 'none') continue
        const cls = b.classOf(el)
        const hasSignal = CLICKISH_CLASS.test(cls) || el.hasAttribute('data-track') || el.getAttribute('role') !== null
        const rect = el.getBoundingClientRect()
        if (rect.width < 8 || rect.height < 8 || rect.width > 900 || rect.height > 220) continue
        if (!hasSignal && !b.textOf(el) && !b.labelOf(el) && !b.iconOf(el)) continue
        add(el)
      }
    } catch {
      /* weird root (detached document): ignore */
    }

    // Shadow DOM：开放的 shadow root 里的控件对 document.querySelectorAll 不可见。
    try {
      for (const host of Array.from(root.querySelectorAll('*'))) {
        const shadow = (host as HTMLElement).shadowRoot
        if (shadow) collect(shadow, depth)
      }
    } catch {
      /* ignore */
    }

    if (depth < 2 && root instanceof Document) {
      for (const frame of Array.from(root.querySelectorAll('iframe,frame'))) {
        let inner: Document | null = null
        try {
          inner = (frame as HTMLIFrameElement).contentDocument
        } catch {
          inner = null
        }
        if (!inner) {
          const src = (frame as HTMLIFrameElement).src
          if (src) crossOrigin.push(src.slice(0, 160))
          continue
        }
        sameOriginFrames += 1
        collect(inner, depth + 1)
      }
    }
  }

  collect(document, 0)

  // 同一块可点区域只保留最外层：div.add-btn > div.center > span 会重复三次。
  const near = (
    a: { x: number; y: number; width: number; height: number },
    c: { x: number; y: number; width: number; height: number }
  ): boolean =>
    Math.abs(a.x - c.x) <= 8 &&
    Math.abs(a.y - c.y) <= 8 &&
    Math.abs(a.width - c.width) <= 12 &&
    Math.abs(a.height - c.height) <= 12

  const kept: typeof entries = []
  for (const entry of entries) {
    if (kept.some((other) => other.el !== entry.el && other.el.contains(entry.el) && near(other.rect, entry.rect))) {
      continue
    }
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      const other = kept[i]
      if (entry.el.contains(other.el) && near(other.rect, entry.rect)) kept.splice(i, 1)
    }
    kept.push(entry)
  }

  // 纯容器不是可点目标：包含 3 个以上其它可交互元素的 div 只是布局包装
  // （整个发帖面板、导航栏），留着会误导模型点错。
  const pruned = kept.filter((entry) => {
    const el = entry.el
    // 图标容器已经在列表里时，里面的 <svg> 只是同一块可点区域的重复。
    if (el.tagName.toLowerCase() === 'svg') {
      const parentEntry = kept.find((other) => other !== entry && other.el === el.parentElement)
      if (parentEntry && String(parentEntry.rec.icon ?? '') === String(entry.rec.icon ?? '')) return false
    }
    if (el.matches('input, textarea, select, [contenteditable="true"]')) return true
    let inside = 0
    for (const other of kept) {
      if (other === entry) continue
      if (el.contains(other.el)) {
        inside += 1
        if (inside >= 3) return false
      }
    }
    return true
  })

  const elements: Array<Record<string, unknown>> = []
  for (const entry of pruned) {
    if (elements.length >= limit) {
      truncated = true
      break
    }
    store.seq += 1
    entry.rec.ref = store.seq
    store.refs.set(store.seq, { el: entry.el })
    elements.push(entry.rec)
  }

  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY),
    scrollHeight: Math.round(document.documentElement.scrollHeight),
    viewportHeight: Math.round(window.innerHeight),
    viewportWidth: Math.round(window.innerWidth),
    elements,
    truncated,
    frames: { sameOrigin: sameOriginFrames, crossOrigin: crossOrigin.slice(0, 5) }
  }
}

export function pageReadText(maxChars: number): unknown {
  const pick = (): Element => {
    const candidates = ['article', 'main', '[role="main"]', '#content', '.content']
    for (const selector of candidates) {
      const el = document.querySelector(selector)
      if (el && ((el as HTMLElement).innerText || '').trim().length > 200) return el
    }
    return document.body
  }

  const text = ((pick() as HTMLElement).innerText || document.body?.innerText || '')
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return {
    url: location.href,
    title: document.title,
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars
  }
}

/** Small "where am I" probe used to verify the result of an action. */
export function pageInfo(): unknown {
  const b = (globalThis as any).__bpt
  const active = document.activeElement as HTMLElement | null
  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY),
    scrollHeight: Math.round(document.documentElement.scrollHeight),
    viewportHeight: Math.round(window.innerHeight),
    viewportWidth: Math.round(window.innerWidth),
    focused: active
      ? {
          tag: active.tagName.toLowerCase(),
          text: b.collapse(active.innerText || active.textContent).slice(0, 80),
          placeholder: b.placeholderOf(active),
          value:
            typeof (active as HTMLInputElement).value === 'string'
              ? b.collapse((active as HTMLInputElement).value).slice(0, 80)
              : ''
        }
      : null
  }
}

/* -------------------------------------------------------------------------- */
/* Targeting / interaction                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Resolves a click/type target by ref, CSS selector or visible text, scrolls it
 * into view and returns its centre point in top-level viewport coordinates.
 * The main process then dispatches a *trusted* mouse event there.
 */
export async function pageTarget(target: {
  ref?: number
  selector?: string
  text?: string
  index?: number
}): Promise<unknown> {
  const b = (globalThis as any).__bpt
  const found = b.find(target)
  if (!found.ok) return found
  const el: Element = found.el

  try {
    ;(el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' })
  } catch {
    /* detached: ignore */
  }
  await b.nextFrame()
  await b.sleep(30)

  const rect = b.absRect(el)
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)
  const point = {
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + rect.height / 2)
  }
  const inViewport =
    point.x >= 0 && point.y >= 0 && point.x < window.innerWidth && point.y < window.innerHeight

  return {
    ok: true,
    ref: typeof target.ref === 'number' ? target.ref : undefined,
    point,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width, height },
    inViewport,
    tag: el.tagName.toLowerCase(),
    text: b.textOf(el),
    label: b.labelOf(el),
    placeholder: b.placeholderOf(el),
    value:
      typeof (el as HTMLInputElement).value === 'string'
        ? b.collapse((el as HTMLInputElement).value).slice(0, 80)
        : '',
    editable: (el as HTMLElement).isContentEditable === true,
    fileInput: el instanceof HTMLInputElement && el.type === 'file',
    ambiguous: found.matches > 1 ? found.matches : 0
  }
}

/**
 * Picks where a trusted mouse press should land.
 *
 * The geometric centre is the default, but on icon buttons the centre is often
 * the painted glyph: Tieba's "···" is a 32×32 div wrapping a 24×24 `<svg>` whose
 * `<use>` is a 17×3 line right in the middle. A click dispatched on that `<use>`
 * still bubbles, but its `e.target` is a classless SVG leaf, and Tieba's global
 * click guard closes the menu it just opened — the click "does nothing".
 *
 * So: keep the centre when it is a sane target; otherwise look for a nearby
 * point that hits a node with identity (class / the target itself) and report
 * both, so the caller can tell the model what was actually clicked.
 */
export async function pagePickPoint(target: {
  ref?: number
  selector?: string
  text?: string
  index?: number
}): Promise<unknown> {
  const b = (globalThis as any).__bpt
  const found = b.find(target)
  if (!found.ok) return found
  const el = found.el as Element

  try {
    ;(el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' })
  } catch {
    /* detached: ignore */
  }
  await b.nextFrame()
  await b.sleep(30)

  const rect = b.absRect(el)
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)
  const centre = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
  // Hit testing only works inside this document; in a same-origin iframe the
  // top document's elementFromPoint would report the <iframe> element.
  const sameDoc = el.ownerDocument === document

  let point = centre
  let adjusted = false
  let why = ''
  const centreHit = sameDoc ? b.describeNode(b.elementAt(centre.x, centre.y), el) : null
  const centreScore = sameDoc ? b.scorePoint(el, centre.x, centre.y) : 0

  if (sameDoc && centreScore < 0) {
    let best = centreScore
    let bestPoint = centre
    for (const candidate of b.pointCandidates(rect)) {
      if (candidate.x < 0 || candidate.y < 0) continue
      if (candidate.x >= window.innerWidth || candidate.y >= window.innerHeight) continue
      const score = b.scorePoint(el, candidate.x, candidate.y)
      if (score > best) {
        best = score
        bestPoint = candidate
      }
    }
    if (best > 0 && (bestPoint.x !== centre.x || bestPoint.y !== centre.y)) {
      point = bestPoint
      adjusted = true
      why = `the centre landed on a decorative node (${centreHit ? `<${centreHit.tag}>` : 'nothing'}); clicked a point ${point.y - centre.y >= 0 ? '+' : ''}${point.y - centre.y}px vertically instead`
    }
  }

  return {
    ok: true,
    point,
    centre,
    adjusted,
    why,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width, height },
    inViewport:
      point.x >= 0 && point.y >= 0 && point.x < window.innerWidth && point.y < window.innerHeight,
    hit: sameDoc ? b.describeNode(b.elementAt(point.x, point.y), el) : null,
    centreHit,
    tag: el.tagName.toLowerCase(),
    className: b.classOf(el),
    text: b.textOf(el),
    label: b.labelOf(el),
    icon: b.iconOf(el),
    placeholder: b.placeholderOf(el),
    value:
      typeof (el as HTMLInputElement).value === 'string'
        ? b.collapse((el as HTMLInputElement).value).slice(0, 80)
        : '',
    editable: (el as HTMLElement).isContentEditable === true,
    fileInput: el instanceof HTMLInputElement && el.type === 'file',
    ambiguous: found.matches > 1 ? found.matches : 0
  }
}

/* -------------------------------------------------------------------------- */
/* Action effect                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Starts watching the document so the caller can answer "did that click do
 * anything at all?". Armed before the trusted mouse event, read afterwards.
 */
export function pageWatchStart(): unknown {
  const b = (globalThis as any).__bpt
  if (!b) return { ok: false, error: 'page runtime is not installed' }

  const state: any = {
    started: Date.now(),
    mutations: 0,
    added: 0,
    removed: 0,
    attributes: 0,
    newText: [] as string[],
    url: location.href,
    title: document.title,
    textLen: (document.body ? document.body.innerText || '' : '').length,
    observer: null
  }

  try {
    state.observer = new MutationObserver((records: MutationRecord[]) => {
      for (const record of records) {
        state.mutations += 1
        if (record.type === 'attributes') {
          state.attributes += 1
          continue
        }
        if (record.type === 'characterData') continue
        state.added += record.addedNodes.length
        state.removed += record.removedNodes.length
        if (state.newText.length >= 5) continue
        for (const node of Array.from(record.addedNodes)) {
          if (state.newText.length >= 5) break
          const el = node as Element
          const text =
            node.nodeType === 1
              ? b.collapse(el.textContent || '')
              : b.collapse((node as CharacterData).textContent || '')
          if (text && text.length <= 80 && state.newText.indexOf(text) < 0) state.newText.push(text)
        }
      }
    })
    state.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })
  } catch {
    state.observer = null
  }

  b.watch = state
  return { ok: true }
}

/**
 * Stops the watcher and reports what changed since `pageWatchStart`.
 * `changed: false` is the signal the model needs: the click was dispatched, but
 * nothing in the page reacted — almost always a wrong hit point, not a missing
 * feature.
 */
export function pageWatchRead(): unknown {
  const b = (globalThis as any).__bpt
  const state = b && b.watch
  if (!state) return { ok: false, error: 'no page watch was armed' }

  const textLen = (document.body ? document.body.innerText || '' : '').length
  const urlChanged = location.href !== state.url
  const titleChanged = document.title !== state.title
  const textDelta = textLen - state.textLen
  const report = {
    ok: true,
    elapsed: Date.now() - state.started,
    mutations: state.mutations,
    added: state.added,
    removed: state.removed,
    attributes: state.attributes,
    newText: state.newText.slice(0, 5),
    urlChanged,
    titleChanged,
    textDelta,
    changed: state.mutations > 0 || urlChanged || titleChanged || Math.abs(textDelta) > 1
  }

  try {
    if (state.observer) state.observer.disconnect()
  } catch {
    /* ignore */
  }
  b.watch = null
  return report
}

/** DOM-level click fallback (used when a trusted mouse event cannot land). */
export function pageClick(target: { ref?: number; selector?: string; text?: string; index?: number }): unknown {
  const b = (globalThis as any).__bpt
  const found = b.find(target)
  if (!found.ok) return found
  const el = found.el as HTMLElement

  if (el instanceof HTMLInputElement && el.type === 'file') {
    return {
      ok: false,
      error: 'this element is a file input; use browser_upload with a local file path instead of clicking it'
    }
  }

  try {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  } catch {
    /* ignore */
  }
  const rect = el.getBoundingClientRect()
  const base = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: Math.round(rect.left + rect.width / 2),
    clientY: Math.round(rect.top + rect.height / 2),
    button: 0
  }

  el.focus?.()
  el.dispatchEvent(new PointerEvent('pointerdown', base))
  el.dispatchEvent(new MouseEvent('mousedown', base))
  el.dispatchEvent(new PointerEvent('pointerup', base))
  el.dispatchEvent(new MouseEvent('mouseup', base))
  el.dispatchEvent(new MouseEvent('click', base))
  el.click?.()

  return { ok: true, url: location.href }
}

/**
 * JS-level text insertion. The main path prefers the OS-level `insertText`, but
 * this keeps contenteditable/Quill editors working when focus cannot be
 * established (headless tabs, offscreen elements).
 */
export function pageTypeInto(
  spec: { ref?: number; selector?: string; text?: string; index?: number },
  text: string,
  mode: string
): unknown {
  const b = (globalThis as any).__bpt
  const found = b.find(spec)
  if (!found.ok) return found
  const target = found.el as HTMLElement

  target.focus()

  if (target.isContentEditable) {
    const current = target.textContent ?? ''
    const next = mode === 'append' ? `${current}${text}` : text
    target.textContent = next
    target.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }))
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
  } else if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    const proto =
      target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
    const next = mode === 'append' ? `${target.value}${text}` : text
    descriptor?.set?.call(target, next)
    target.dispatchEvent(new Event('input', { bubbles: true }))
    target.dispatchEvent(new Event('change', { bubbles: true }))
  } else {
    return { ok: false, error: `this element is a <${target.tagName.toLowerCase()}> and cannot receive text` }
  }

  return { ok: true, url: location.href, value: b.collapse(target.textContent ?? '').slice(0, 200) }
}

/** Reads back what an element currently holds, so an action can be verified. */
export function pageField(spec: { ref?: number; selector?: string; text?: string; index?: number }): unknown {
  const b = (globalThis as any).__bpt
  const found = b.find(spec)
  if (!found.ok) return found
  const el = found.el as HTMLElement
  const input = el as HTMLInputElement
  const value = typeof input.value === 'string' ? b.collapse(input.value) : ''
  const text = el.isContentEditable || !value ? b.collapse(el.textContent).slice(0, 200) : ''
  return {
    ok: true,
    tag: el.tagName.toLowerCase(),
    editable: el.isContentEditable === true,
    value: value.slice(0, 200),
    text,
    placeholder: b.placeholderOf(el),
    checked: typeof input.checked === 'boolean' ? input.checked : undefined,
    disabled: el.hasAttribute('disabled')
  }
}

/** Native `<select>` support (custom dropdowns are handled by click + snapshot). */
export function pageSelectOption(ref: number, value: string): unknown {
  const b = (globalThis as any).__bpt
  const found = b.resolve(ref)
  if (!found.ok) return found
  const el = found.el
  if (!(el instanceof HTMLSelectElement)) {
    return { ok: false, error: `ref ${ref} is not a <select>; click it and read the options with browser_snapshot` }
  }
  const options = Array.from(el.options)
  const needle = value.trim()
  const match =
    options.find((option) => option.value === needle) ||
    options.find((option) => b.collapse(option.text) === needle) ||
    options.find((option) => b.collapse(option.text).includes(needle))
  if (!match) {
    return {
      ok: false,
      error: `no option matches "${needle}"`,
      options: options.slice(0, 25).map((option) => b.collapse(option.text))
    }
  }
  el.value = match.value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, value: el.value, text: b.collapse(match.text) }
}

export function pageScroll(mode: string, amount: number, ref: number | null): unknown {
  if (ref !== null) {
    const b = (globalThis as any).__bpt
    const found = b.resolve(ref)
    if (!found.ok) return found
    ;(found.el as HTMLElement).scrollIntoView({ block: 'center', inline: 'nearest' })
  } else if (mode === 'top') {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  } else if (mode === 'bottom') {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior })
  } else {
    window.scrollBy({ top: amount, behavior: 'instant' as ScrollBehavior })
  }

  return {
    ok: true,
    scrollY: Math.round(window.scrollY),
    scrollHeight: Math.round(document.documentElement.scrollHeight),
    viewportHeight: Math.round(window.innerHeight)
  }
}

/**
 * Condition based wait: selector appears/disappears or text appears/disappears.
 * Polls fast first, then settles into 150ms ticks.
 */
export async function pageWaitFor(
  selector: string | null,
  text: string | null,
  gone: boolean,
  timeoutMs: number
): Promise<unknown> {
  const b = (globalThis as any).__bpt
  const started = Date.now()

  const matches = (): boolean => {
    if (selector) {
      const found = document.querySelector(selector)
      if (gone ? !found : !!found) return true
    }
    if (text) {
      const body = document.body ? document.body.innerText || '' : ''
      const found = body.includes(text)
      if (gone ? !found : found) return true
    }
    return false
  }

  if (matches()) return { ok: true, elapsed: 0 }

  while (Date.now() - started < timeoutMs) {
    await b.sleep(120)
    if (matches()) return { ok: true, elapsed: Date.now() - started }
  }
  return {
    ok: false,
    elapsed: Date.now() - started,
    error: `timed out after ${timeoutMs}ms waiting for ${
      selector ? `selector "${selector}"` : `text "${text}"`
    }${gone ? ' to disappear' : ' to appear'}`
  }
}
