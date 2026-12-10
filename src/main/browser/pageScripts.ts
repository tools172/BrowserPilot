/**
 * Page-side helpers.
 *
 * Every function here is serialised with `Function.prototype.toString()` and run
 * inside the *guest* page through `webContents.executeJavaScript()`, therefore
 * each one must be completely self-contained: no imports, no closure over module
 * scope, no references to anything but browser globals.
 */

export function pageSnapshot(): unknown {
  const SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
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
    '[contenteditable="true"]',
    '[onclick]'
  ].join(',')

  const clean = (value: string | null | undefined): string =>
    (value ?? '').replace(/\s+/g, ' ').trim()

  const isVisible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = window.getComputedStyle(el)
    return (
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      Number(style.opacity || '1') > 0.05
    )
  }

  for (const stale of Array.from(document.querySelectorAll('[data-agent-ref]'))) {
    stale.removeAttribute('data-agent-ref')
  }

  const elements: Array<Record<string, unknown>> = []
  let ref = 0

  for (const el of Array.from(document.querySelectorAll(SELECTOR))) {
    if (elements.length >= 160) break

    const input = el as HTMLInputElement
    const tag = el.tagName.toLowerCase()
    const isFileInput = tag === 'input' && input.type === 'file'
    const visible = isVisible(el)
    // 文件输入框经常藏在 display:none 后面，但它仍然能接收文件；
    // 保留它（标记 hidden），agent 才能用 browser_upload 指定路径。
    if (!visible && !isFileInput) continue

    ref += 1
    el.setAttribute('data-agent-ref', String(ref))

    const anchor = el as HTMLAnchorElement
    const ownText = clean(el.textContent)
    const label = clean(el.getAttribute('aria-label'))
    const text = (label || ownText || clean(el.getAttribute('title'))).slice(0, 120)

    const item: Record<string, unknown> = { ref, tag, text }
    if (!visible) item.hidden = true
    const role = el.getAttribute('role')
    if (role) item.role = role
    if (input.type) item.type = input.type
    if (input.placeholder) item.placeholder = clean(input.placeholder).slice(0, 80)
    if (typeof input.value === 'string' && input.value && input.type !== 'password') {
      item.value = clean(input.value).slice(0, 80)
    }
    if (typeof input.checked === 'boolean' && (input.type === 'checkbox' || input.type === 'radio')) {
      item.checked = input.checked
    }
    if (tag === 'a' && anchor.href) item.href = anchor.href
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
      item.disabled = true
    }
    elements.push(item)
  }

  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY),
    scrollHeight: Math.round(document.documentElement.scrollHeight),
    viewportHeight: Math.round(window.innerHeight),
    elements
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

export function pageClick(ref: number): unknown {
  const target = document.querySelector(`[data-agent-ref="${ref}"]`)
  if (!target) {
    return { ok: false, error: `element ref ${ref} not found, take a new snapshot` }
  }
  // 点击文件输入框会弹出系统文件选择框并卡住页面，必须走 browser_upload。
  if (target instanceof HTMLInputElement && target.type === 'file') {
    return {
      ok: false,
      error: 'this element is a file input; use browser_upload with a local file path instead of clicking it'
    }
  }

  target.scrollIntoView({ block: 'center', inline: 'center' })
  const rect = target.getBoundingClientRect()
  const base = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: Math.round(rect.left + rect.width / 2),
    clientY: Math.round(rect.top + rect.height / 2),
    button: 0
  }

  ;(target as HTMLElement).focus?.()
  target.dispatchEvent(new PointerEvent('pointerdown', base))
  target.dispatchEvent(new MouseEvent('mousedown', base))
  target.dispatchEvent(new PointerEvent('pointerup', base))
  target.dispatchEvent(new MouseEvent('mouseup', base))
  target.dispatchEvent(new MouseEvent('click', base))
  ;(target as HTMLElement).click?.()

  return { ok: true, url: location.href }
}

export function pageType(ref: number, text: string, submit: boolean): unknown {
  const target = document.querySelector(`[data-agent-ref="${ref}"]`) as HTMLElement | null
  if (!target) {
    return { ok: false, error: `element ref ${ref} not found, take a new snapshot` }
  }

  target.focus()

  if (target.isContentEditable) {
    target.textContent = text
    target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }))
  } else {
    const proto =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
    descriptor?.set?.call(target, text)
    target.dispatchEvent(new Event('input', { bubbles: true }))
    target.dispatchEvent(new Event('change', { bubbles: true }))
  }

  if (submit) {
    const keyboard = {
      bubbles: true,
      cancelable: true,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13
    }
    target.dispatchEvent(new KeyboardEvent('keydown', keyboard))
    target.dispatchEvent(new KeyboardEvent('keypress', keyboard))
    target.dispatchEvent(new KeyboardEvent('keyup', keyboard))
    const form = (target as HTMLInputElement).form
    if (form) form.requestSubmit()
  }

  return { ok: true, url: location.href }
}

export function pageScroll(mode: string, amount: number, ref: number | null): unknown {
  if (ref !== null) {
    const el = document.querySelector(`[data-agent-ref="${ref}"]`)
    if (!el) return { ok: false, error: `element ref ${ref} not found` }
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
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
