import { statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import type { BrowserTabInfo, FileChooserInfo } from '@shared/types'
import type { ActionResult } from '../../browser/PageAutomation'
import type { PageSnapshot } from '../../browser/PageAutomation'
import type { TargetSpec } from '../../browser/PageAutomation'
import type { BrowserService } from '../../browser/BrowserService'
import { readBoolean, readNumber, readString, requireString, truncate } from './args'
import { defineTool, objectSchema, type AgentTool } from './ToolRegistry'

const TAB_ID = {
  type: 'string',
  description: 'Target tab id. Omit to use the foreground tab.'
} as const

/** How to address an element: a snapshot ref, a CSS selector, or visible text. */
const TARGET = {
  ref: {
    type: 'number',
    description: 'Element ref from the latest browser_snapshot (fastest, but only valid for that snapshot).'
  },
  selector: {
    type: 'string',
    description:
      'CSS selector, e.g. "#publish .issue-btn" or "div[contenteditable=true]". Use it when the element is missing from the snapshot or its ref went stale.'
  },
  text: {
    type: 'string',
    description:
      'Visible text of the element (first snapshot element containing it). Handy for div/span buttons with no id.'
  },
  index: {
    type: 'number',
    description: 'When several elements match text/selector, pick this 0-based one (default 0).'
  }
} as const

/**
 * Every capability the model has over the embedded browser, expressed as tools.
 *
 * Deliberately thin: each tool validates arguments, calls `BrowserService` and
 * formats the result for the model. No browser implementation details leak here.
 */
export class BrowserToolkit {
  constructor(private readonly browser: BrowserService) {}

  tools(): AgentTool[] {
    return [
      this.tabsTool(),
      this.stateTool(),
      this.zoomTool(),
      this.openTabTool(),
      this.closeTabTool(),
      this.switchTabTool(),
      this.navigateTool(),
      this.historyTool(),
      this.snapshotTool(),
      this.readTool(),
      this.clickTool(),
      this.typeTool(),
      this.pressKeyTool(),
      this.selectTool(),
      this.hoverTool(),
      this.uploadTool(),
      this.fileChooseTool(),
      this.scrollTool(),
      this.waitTool(),
      this.waitForTool(),
      this.evalTool()
    ]
  }

  /* ---------------------------------------------------------------------- */
  /* Tabs                                                                   */
  /* ---------------------------------------------------------------------- */

  private tabsTool(): AgentTool {
    return defineTool(
      'browser_tabs',
      'List every tab of the embedded browser with its id, title, url and which one is in the foreground.',
      objectSchema({}),
      async () => {
        const { tabs, activeTabId } = this.browser.listTabs()
        if (tabs.length === 0) return 'No tabs are open. Use browser_open_tab to create one.'
        return [
          `foreground tab: ${activeTabId ?? 'none'}`,
          ...tabs.map(
            (tab) =>
              `${tab.id === activeTabId ? '*' : ' '} ${tab.id} | ${truncate(tab.title, 70)} | ${tab.url}${
                tab.loading ? ' | loading' : ''
              }`
          )
        ].join('\n')
      }
    )
  }

  private stateTool(): AgentTool {
    return defineTool(
      'browser_state',
      'Read the state (url, title, loading, history availability, error, scroll position, focused element) of the foreground tab or a given tab.',
      objectSchema({ tab_id: TAB_ID }),
      async (args) => {
        const tabId = readString(args, 'tab_id')
        const info = await this.browser.pageInfo(tabId).catch(() => null)
        const tab = await this.currentTab(tabId)
        const lines = [this.describeTab(tab)]
        if (info) {
          const zoom = info.zoom && Math.abs(info.zoom - 1) > 0.01 ? `, zoom ${Math.round(info.zoom * 100)}%` : ''
          lines.push(
            `scroll: ${info.scrollY}/${info.scrollHeight} (viewport ${info.viewportWidth}x${info.viewportHeight} CSS px${zoom})`
          )
          if (info.focused) {
            lines.push(
              `focused: <${info.focused.tag}>${info.focused.placeholder ? ` placeholder="${info.focused.placeholder}"` : ''}${
                info.focused.value ? ` value="${truncate(info.focused.value, 60)}"` : ''
              }`
            )
          }
        }
        const chooserLine = this.fileChooserLine(this.browser.getFileChooser(tabId))
        if (chooserLine) lines.push(chooserLine)
        return lines.join('\n')
      }
    )
  }

  /**
   * Viewport control.
   *
   * The page lives in a split pane, so its CSS viewport is whatever the user's
   * layout left over (often < 700px) and responsive sites legitimately hide
   * desktop-only controls there. Zooming out widens the *layout* viewport of the
   * same page — same URL, same semantics — whereas switching to the site's
   * mobile mirror swaps the product surface entirely.
   */
  private zoomTool(): AgentTool {
    return defineTool(
      'browser_zoom',
      [
        'Read or set the page zoom of a tab (0.25–3). Zooming out widens the CSS viewport, which brings back desktop-only controls a narrow panel hides.',
        'Omit factor to read the current zoom; set factor=1 to restore 100%.',
        'Prefer this over opening a mobile version of the site: the mobile mirror is a different surface with fewer features.'
      ].join(' '),
      objectSchema(
        {
          factor: {
            type: 'number',
            description: 'Zoom factor 0.25–3 (1 = 100%). Omit to only read the current zoom.'
          },
          tab_id: TAB_ID
        },
        []
      ),
      async (args) => {
        const tabId = readString(args, 'tab_id')
        const requested = readNumber(args, 'factor')
        const zoom = requested === undefined ? await this.browser.zoom(tabId) : await this.browser.setZoom(requested, tabId)
        const info = await this.browser.pageInfo(tabId).catch(() => null)
        const viewport = info ? `${info.viewportWidth}x${info.viewportHeight} CSS px` : 'unknown'
        return `zoom: ${Math.round(zoom * 100)}% (viewport ${viewport})\n${this.describeTab(await this.currentTab(tabId))}`
      }
    )
  }

  private openTabTool(): AgentTool {
    return defineTool(
      'browser_open_tab',
      'Open a new tab in the embedded browser and optionally load a url in it. The new tab becomes the foreground tab.',
      objectSchema({
        url: { type: 'string', description: 'Url or search keywords to load in the new tab.' },
        activate: { type: 'boolean', description: 'Whether the new tab becomes the foreground tab (default true).' }
      }),
      async (args) => {
        const url = readString(args, 'url') ?? ''
        const activate = readBoolean(args, 'activate') ?? true
        const tab = await this.browser.openTab(url, activate)
        await this.browser.waitForLoad(tab.id).catch(() => undefined)
        const fresh = this.browser.listTabs().tabs.find((item) => item.id === tab.id) ?? tab
        return `Opened a new tab.\n${this.describeTab(fresh)}`
      }
    )
  }

  private closeTabTool(): AgentTool {
    return defineTool(
      'browser_close_tab',
      'Close one tab of the embedded browser.',
      objectSchema({ tab_id: { ...TAB_ID, description: 'Tab id to close.' } }, ['tab_id']),
      async (args) => {
        const tabId = requireString(args, 'tab_id')
        await this.browser.closeTab(tabId)
        const { tabs, activeTabId } = this.browser.listTabs()
        return `Closed ${tabId}. Remaining tabs: ${tabs.length}, foreground: ${activeTabId ?? 'none'}`
      }
    )
  }

  private switchTabTool(): AgentTool {
    return defineTool(
      'browser_switch_tab',
      'Bring one tab to the foreground without closing the others.',
      objectSchema({ tab_id: { ...TAB_ID, description: 'Tab id to activate.' } }, ['tab_id']),
      async (args) => {
        const tabId = requireString(args, 'tab_id')
        await this.browser.activateTab(tabId)
        return this.describeTab(await this.currentTab(tabId))
      }
    )
  }

  /* ---------------------------------------------------------------------- */
  /* Navigation                                                             */
  /* ---------------------------------------------------------------------- */

  private navigateTool(): AgentTool {
    return defineTool(
      'browser_navigate',
      'Load a url (or search keywords) in a tab and wait for the page to finish loading.',
      objectSchema({ url: requireUrlParam(), tab_id: TAB_ID }, ['url']),
      async (args) => {
        const url = requireString(args, 'url')
        const tab = await this.browser.navigate(url, readString(args, 'tab_id'))
        return this.describeTab(tab)
      }
    )
  }

  private historyTool(): AgentTool {
    return defineTool(
      'browser_history',
      'Go back, go forward, reload or stop loading the current page.',
      objectSchema(
        {
          action: { type: 'string', enum: ['back', 'forward', 'reload', 'stop'] },
          tab_id: TAB_ID
        },
        ['action']
      ),
      async (args) => {
        const action = requireString(args, 'action')
        const tabId = readString(args, 'tab_id')
        switch (action) {
          case 'back':
            await this.browser.goBack(tabId)
            break
          case 'forward':
            await this.browser.goForward(tabId)
            break
          case 'reload':
            await this.browser.reload(tabId)
            break
          case 'stop':
            await this.browser.stop(tabId)
            break
          default:
            return { content: `unknown action "${action}"`, isError: true }
        }
        await this.browser.waitForLoad(tabId).catch(() => undefined)
        return this.describeTab(await this.currentTab(tabId))
      }
    )
  }

  /* ---------------------------------------------------------------------- */
  /* Page reading                                                           */
  /* ---------------------------------------------------------------------- */

  private snapshotTool(): AgentTool {
    return defineTool(
      'browser_snapshot',
      [
        'List the interactive elements of the page with numeric refs: links, buttons, inputs, editors, selects, custom div/span buttons, and hidden file inputs.',
        'Each entry may carry placeholder / label / hint / accept / value / class — read them to pick the right element (two empty <div> editors are only distinguishable by placeholder).',
        'Always snapshot before clicking or typing by ref; refs are only valid for the latest snapshot.'
      ].join(' '),
      objectSchema({ tab_id: TAB_ID }),
      async (args) => {
        const snapshot = await this.browser.snapshot(readString(args, 'tab_id'))
        return this.formatSnapshot(snapshot, this.browser.getFileChooser(readString(args, 'tab_id')))
      }
    )
  }

  private readTool(): AgentTool {
    return defineTool(
      'browser_read',
      'Read the visible text of the page (main content preferred). Use it to summarise or extract information.',
      objectSchema({
        tab_id: TAB_ID,
        max_chars: { type: 'number', description: 'Maximum characters to return (default 12000).' }
      }),
      async (args) => {
        const page = await this.browser.readPage(readString(args, 'tab_id'), readNumber(args, 'max_chars'))
        return [
          `url: ${page.url}`,
          `title: ${page.title}`,
          page.truncated ? 'note: content was truncated' : '',
          '',
          page.text || '(the page has no readable text)'
        ]
          .filter(Boolean)
          .join('\n')
      }
    )
  }

  /* ---------------------------------------------------------------------- */
  /* Interaction                                                            */
  /* ---------------------------------------------------------------------- */

  private clickTool(): AgentTool {
    return defineTool(
      'browser_click',
      [
        'Click an element, addressed by ref (from the latest snapshot), a CSS selector, or its visible text.',
        'The click is a real mouse event, so focus, hover menus and frameworks react normally.',
        'The result also says which node the press actually hit and whether the page reacted: when it reports NO VISIBLE CHANGE, the usual cause is a wrong hit point or an inner icon node — not a missing feature. Retry on a more specific (inner) target before concluding anything.',
        'After clicking, verify the result with browser_snapshot / browser_read / browser_wait_for.'
      ].join(' '),
      objectSchema(
        {
          ...TARGET,
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
          click_count: { type: 'number', description: '1 = single click (default), 2 = double click.' },
          tab_id: TAB_ID
        },
        []
      ),
      async (args) => {
        const spec = this.target(args)
        if (!hasTarget(spec)) return { content: 'provide one of ref / selector / text', isError: true }

        const button = readString(args, 'button')
        const clickCount = readNumber(args, 'click_count')
        const result = await this.browser.click(spec, {
          button: button === 'right' || button === 'middle' ? button : 'left',
          clickCount: clickCount && clickCount > 1 ? Math.min(clickCount, 3) : 1
        }, readString(args, 'tab_id'))

        if (!result.ok) return { content: result.error ?? 'click failed', isError: true }
        const lines = [`${result.detail ?? 'clicked'}`]
        const effectLine = describeClickEffect(result)
        if (effectLine) lines.push(effectLine)
        lines.push(this.describeTab(await this.currentTab(readString(args, 'tab_id'))))
        const chooserHint = this.fileChooserHint(this.browser.getFileChooser(readString(args, 'tab_id')))
        if (chooserHint) lines.push('', chooserHint)
        return lines.join('\n')
      }
    )
  }

  private typeTool(): AgentTool {
    return defineTool(
      'browser_type',
      [
        'Type text into an input, textarea or rich-text editor (contenteditable), addressed by ref or CSS selector.',
        'It focuses the field with a real click, replaces (default) or appends the text, and reports what the field now contains — use that to verify you wrote into the right box.',
        'submit=true presses Enter after typing.'
      ].join(' '),
      objectSchema(
        {
          ref: TARGET.ref,
          selector: TARGET.selector,
          index: TARGET.index,
          text: { type: 'string', description: 'Text to enter.' },
          mode: {
            type: 'string',
            enum: ['replace', 'append'],
            description: 'replace = overwrite the field (default); append = keep existing text and add at the end.'
          },
          submit: { type: 'boolean', description: 'Press Enter after typing (default false).' },
          tab_id: TAB_ID
        },
        ['text']
      ),
      async (args) => {
        // `text` is the payload here, so the target may only come from ref/selector.
        const spec: TargetSpec = {}
        const ref = readNumber(args, 'ref')
        const selector = readString(args, 'selector')
        const index = readNumber(args, 'index')
        if (ref !== undefined) spec.ref = ref
        if (selector) spec.selector = selector
        if (index !== undefined) spec.index = index
        if (!hasTarget(spec)) return { content: 'provide ref or selector of the field to type into', isError: true }
        const text = readString(args, 'text') ?? ''
        const mode = readString(args, 'mode') === 'append' ? 'append' : 'replace'
        const submit = readBoolean(args, 'submit') ?? false

        const result = await this.browser.typeInto(spec, text, { mode, submit }, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'typing failed', isError: true }
        return `${result.detail ?? 'typed'}\n${this.describeTab(await this.currentTab(readString(args, 'tab_id')))}`
      }
    )
  }

  private pressKeyTool(): AgentTool {
    return defineTool(
      'browser_press_key',
      'Press a keyboard key in the page (real key event): Enter, Escape, Tab, ArrowDown, Backspace, a single character, etc. Use it to submit, close modals, or move through dropdowns/autocomplete.',
      objectSchema(
        {
          key: {
            type: 'string',
            description: 'Key name (Enter, Escape, Tab, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Backspace, Delete, Home, End, PageUp, PageDown) or a single character.'
          },
          modifiers: {
            type: 'array',
            items: { type: 'string', enum: ['shift', 'control', 'alt', 'meta'] },
            description: 'Optional modifier keys held while pressing.'
          },
          tab_id: TAB_ID
        },
        ['key']
      ),
      async (args) => {
        const key = requireString(args, 'key')
        const raw = args['modifiers']
        const modifiers = Array.isArray(raw)
          ? raw.map((item) => String(item)).filter((item) => ['shift', 'control', 'alt', 'meta'].includes(item))
          : []
        const result = await this.browser.pressKey(
          key,
          modifiers as Array<'shift' | 'control' | 'alt' | 'meta'>,
          readString(args, 'tab_id')
        )
        return `${result.detail}\n${this.describeTab(await this.currentTab(readString(args, 'tab_id')))}`
      }
    )
  }

  private selectTool(): AgentTool {
    return defineTool(
      'browser_select',
      'Choose an option of a native <select> by option text or value. For custom dropdowns (div-based) use browser_click on the trigger, then browser_snapshot and click the option.',
      objectSchema(
        {
          ref: { ...TARGET.ref, description: 'Ref of the <select> from the latest snapshot.' },
          value: { type: 'string', description: 'Option text or value to select.' },
          tab_id: TAB_ID
        },
        ['ref', 'value']
      ),
      async (args) => {
        const ref = readNumber(args, 'ref')
        if (ref === undefined) return { content: 'missing required argument "ref"', isError: true }
        const value = requireString(args, 'value')
        const result = await this.browser.selectOption(ref, value, readString(args, 'tab_id'))
        if (!result.ok) {
          const options = result.options?.length ? `\noptions: ${result.options.join(' | ')}` : ''
          return { content: `${result.error ?? 'select failed'}${options}`, isError: true }
        }
        return `selected "${result.text ?? value}" (value=${result.value ?? ''})`
      }
    )
  }

  private hoverTool(): AgentTool {
    return defineTool(
      'browser_hover',
      'Move the mouse over an element (ref / selector / text) to open hover menus or tooltips, then snapshot to see what appeared.',
      objectSchema({ ...TARGET, tab_id: TAB_ID }, []),
      async (args) => {
        const spec = this.target(args)
        if (!hasTarget(spec)) return { content: 'provide one of ref / selector / text', isError: true }
        const result = await this.browser.hover(spec, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'hover failed', isError: true }
        return `${result.detail ?? 'hovered'}; take a browser_snapshot to see hover-only content.`
      }
    )
  }

  private uploadTool(): AgentTool {
    return defineTool(
      'browser_upload',
      [
        'Attach a local file to the page. Two ways to address the target:',
        '  1. pass ref of an <input type="file"> from the latest snapshot;',
        '  2. omit ref when a click just opened a file chooser — the app suppresses the native dialog and holds the chooser open, and this fills it directly.',
        'The click result says "FILE CHOOSER OPENED" when way 2 applies. Two file inputs are usually different things: check accept (".mp4…" is a video input, "image/png,image/jpeg" is an image input) and hint ("封面设置", "上传视频") before choosing.',
        'Only upload a path the user explicitly provided; after uploading, snapshot to confirm the page shows a preview/file name.'
      ].join('\n'),
      objectSchema(
        {
          path: { type: 'string', description: 'Absolute path of the local file to attach.' },
          ref: {
            type: 'number',
            description:
              'Ref of the file input from the latest snapshot (hidden inputs are listed too). Omit to fill the file chooser that the page just opened.'
          },
          tab_id: TAB_ID
        },
        ['path']
      ),
      async (args) => {
        const filePath = resolveUploadPath(requireString(args, 'path'))
        const tabId = readString(args, 'tab_id')
        const ref = readNumber(args, 'ref')

        if (ref !== undefined) {
          const result = await this.browser.uploadFiles(ref, [filePath], tabId)
          if (!result.ok) return { content: result.error ?? 'upload failed', isError: true }
          return [
            `Attached "${filePath}" to the file input (ref ${ref}).`,
            'Take a new browser_snapshot to confirm the page shows the selected file/preview before continuing.'
          ].join('\n')
        }

        const result = await this.browser.uploadToChooser([filePath], tabId)
        if (!result.ok) {
          return {
            content: [
              result.error ?? 'no file chooser is waiting',
              'Take a browser_snapshot and use the ref of the file input, or call browser_file_choose with action "open" to let the user pick the file.'
            ].join('\n'),
            isError: true
          }
        }
        return [
          `Attached "${filePath}" to the file chooser the page opened.`,
          'Take a new browser_snapshot to confirm the page shows the selected file/preview before continuing.'
        ].join('\n')
      }
    )
  }

  private fileChooseTool(): AgentTool {
    return defineTool(
      'browser_file_choose',
      [
        'Handle a file chooser the page opened. The app intercepts the native dialog, so you cannot see it from the DOM.',
        'action=status: report whether a chooser is waiting.',
        'action=open: show the app-owned file dialog and let the user pick; waits for the selection, then attaches it to the page automatically.',
        'action=cancel: dismiss the waiting chooser.',
        'If the user already gave you a path, prefer browser_upload with that path and no ref; use action=open only when you have no path.'
      ].join('\n'),
      objectSchema(
        {
          action: { type: 'string', enum: ['status', 'open', 'cancel'] },
          tab_id: TAB_ID
        },
        ['action']
      ),
      async (args) => {
        const action = requireString(args, 'action')
        const tabId = readString(args, 'tab_id')

        if (action === 'status') {
          const chooser = this.browser.getFileChooser(tabId)
          if (chooser) return this.fileChooserHint(chooser) ?? 'file chooser is waiting'
          const last = this.browser.getLastFileChooser(tabId)
          if (last?.status === 'accepted') {
            return [
              'no file chooser is waiting; the most recent one was filled with:',
              ...last.files.map((file) => `- ${file}`),
              'Take a browser_snapshot to confirm the page is showing the preview/file name.'
            ].join('\n')
          }
          if (last?.status === 'cancelled') {
            return 'no file chooser is waiting; the most recent one was cancelled.'
          }
          return 'no file chooser is waiting on this tab.'
        }

        if (action === 'open') {
          const result = await this.browser.chooseFile(tabId)
          if (result.cancelled) {
            return 'The user cancelled the file dialog; the chooser was dismissed. Ask what to do next.'
          }
          if (!result.ok) return { content: result.error ?? 'file selection failed', isError: true }
          return [
            `The user selected ${result.files.length} file(s) and they were attached to the page:`,
            ...result.files.map((file) => `- ${file}`),
            'Take a new browser_snapshot to confirm the preview/file name before continuing.'
          ].join('\n')
        }

        if (action === 'cancel') {
          await this.browser.cancelFileChooser(tabId)
          return 'Cancelled the waiting file chooser.'
        }

        return { content: `unknown action "${action}"`, isError: true }
      },
      // action=open waits for a human to pick a file: no timeout.
      { timeoutMs: 0 }
    )
  }

  private scrollTool(): AgentTool {
    return defineTool(
      'browser_scroll',
      'Scroll the page with real wheel events (direction up/down by pixels, or jump to top/bottom). Pass ref to scroll a specific element into view (e.g. a container or a modal).',
      objectSchema(
        {
          direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
          amount: { type: 'number', description: 'Pixels to scroll when direction is up/down (default 800).' },
          ref: { type: 'number', description: 'Optional element ref to scroll into view.' },
          tab_id: TAB_ID
        },
        ['direction']
      ),
      async (args) => {
        const direction = requireString(args, 'direction')
        const tabId = readString(args, 'tab_id')
        const amount = readNumber(args, 'amount') ?? 800
        const ref = readNumber(args, 'ref')

        const result =
          ref !== undefined
            ? await this.browser.scrollPage('element', 0, ref, tabId)
            : direction === 'top' || direction === 'bottom'
              ? await this.browser.scrollPage(direction, 0, null, tabId)
              : await this.browser.scrollPage(
                  'by',
                  direction === 'up' ? -Math.abs(amount) : Math.abs(amount),
                  null,
                  tabId
                )

        if (!result.ok) return { content: result.error ?? 'scroll failed', isError: true }
        return `scrollY: ${result.scrollY} / ${result.scrollHeight} (viewport ${result.viewportHeight})`
      }
    )
  }

  private waitTool(): AgentTool {
    return defineTool(
      'browser_wait',
      'Wait a fixed moment (max 8s) for the page to settle, then report the tab state. Prefer browser_wait_for when you know what you are waiting for.',
      objectSchema({
        ms: { type: 'number', description: 'Milliseconds to wait, 200-8000 (default 1200).' },
        tab_id: TAB_ID
      }),
      async (args) => {
        const ms = Math.min(Math.max(readNumber(args, 'ms') ?? 1200, 200), 8000)
        await new Promise((resolve) => setTimeout(resolve, ms))
        return this.describeTab(await this.currentTab(readString(args, 'tab_id')))
      }
    )
  }

  private waitForTool(): AgentTool {
    return defineTool(
      'browser_wait_for',
      'Wait until a CSS selector or a piece of visible text appears (or disappears). Use it after clicks/submits instead of guessing with fixed sleeps — it returns as soon as the condition holds.',
      objectSchema(
        {
          selector: { type: 'string', description: 'CSS selector to wait for.' },
          text: { type: 'string', description: 'Visible text to wait for.' },
          gone: { type: 'boolean', description: 'Wait for the selector/text to disappear instead (default false).' },
          timeout_ms: { type: 'number', description: 'Timeout in ms (default 8000, max 20000).' },
          tab_id: TAB_ID
        },
        []
      ),
      async (args) => {
        const selector = readString(args, 'selector')
        const text = readString(args, 'text')
        if (!selector && !text) return { content: 'provide selector and/or text', isError: true }
        const gone = readBoolean(args, 'gone') ?? false
        const timeoutMs = readNumber(args, 'timeout_ms') ?? 8_000

        const result = await this.browser.waitFor({ selector, text, gone, timeoutMs }, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'wait timed out', isError: true }
        return `condition met after ${result.elapsed ?? 0}ms.\n${this.describeTab(
          await this.currentTab(readString(args, 'tab_id'))
        )}`
      }
    )
  }

  private evalTool(): AgentTool {
    return defineTool(
      'browser_eval',
      [
        'LAST RESORT: evaluate a JavaScript expression in the page and return its JSON value (max 8000 chars).',
        'Use it only when clicking by ref/selector/text and typing cannot express the step (e.g. read a value out of a custom widget, trigger a framework handler, inspect state).',
        'Do not use it to read cookies/passwords/tokens, to exfiltrate data, or to bypass a login/verification step.'
      ].join(' '),
      objectSchema(
        {
          expression: {
            type: 'string',
            description:
              'A single expression, e.g. document.querySelector("#tb-editor-content").className or [...document.querySelectorAll("li")].map(e=>e.innerText).'
          },
          tab_id: TAB_ID
        },
        ['expression']
      ),
      async (args) => {
        const expression = requireString(args, 'expression')
        const tabId = readString(args, 'tab_id')
        const result = await this.browser.evaluate(expression, tabId)
        if (!result.ok) return { content: `evaluation failed: ${result.error}`, isError: true }
        const hint = this.fileChooserHint(this.browser.getFileChooser(tabId))
        return [`result: ${truncate(String(result.value), 4000)}`, hint ?? ''].filter(Boolean).join('\n\n')
      }
    )
  }

  /* ---------------------------------------------------------------------- */
  /* Formatting helpers                                                     */
  /* ---------------------------------------------------------------------- */

  private target(args: Record<string, unknown>): TargetSpec {
    const spec: TargetSpec = {}
    const ref = readNumber(args, 'ref')
    const selector = readString(args, 'selector')
    const text = readString(args, 'text')
    const index = readNumber(args, 'index')
    if (ref !== undefined) spec.ref = ref
    if (selector) spec.selector = selector
    if (text) spec.text = text
    if (index !== undefined) spec.index = index
    return spec
  }

  private async currentTab(tabId?: string): Promise<BrowserTabInfo> {
    const { tabs, activeTabId } = this.browser.listTabs()
    const target = tabId ? tabs.find((tab) => tab.id === tabId) : tabs.find((tab) => tab.id === activeTabId)
    if (!target) {
      throw new Error(tabId ? `unknown tab: ${tabId}` : 'no browser tab is open')
    }
    return target
  }

  private describeTab(tab: BrowserTabInfo): string {
    const lines = [
      `tab: ${tab.id}`,
      `url: ${tab.url}`,
      `title: ${tab.title}`,
      `loading: ${tab.loading}`,
      `canGoBack: ${tab.canGoBack}, canGoForward: ${tab.canGoForward}`
    ]
    if (tab.error) lines.push(`error: ${tab.error}`)
    return lines.join('\n')
  }

  private fileChooserLine(chooser: FileChooserInfo | null): string | null {
    if (!chooser) return null
    const accept = chooser.accept ? ` accept="${chooser.accept}"` : ''
    const multiple = chooser.multiple ? ', multiple files allowed' : ''
    if (!chooser.fillable) {
      return `file chooser: WAITING for a file${accept}${multiple}, but it has no file input to fill (File System Access API) — ask the user to pick the file in the page.`
    }
    return `file chooser: WAITING for a file${accept}${multiple} — the page's native dialog is suppressed. If you have a path, call browser_upload with {"path":"..."} and no ref; otherwise call browser_file_choose {"action":"open"}.`
  }

  private fileChooserHint(chooser: FileChooserInfo | null): string | null {
    if (!chooser) return null
    const accept = chooser.accept ? ` accept="${chooser.accept}"` : ''
    if (!chooser.fillable) {
      return [
        `FILE CHOOSER OPENED: the page is waiting for a file${accept}${
          chooser.multiple ? ' (multiple allowed)' : ''
        }.`,
        'This chooser has no <input type=file> (the page used the File System Access API), so the app cannot fill it automatically.',
        'Tell the user to pick the file in the page itself, then continue after they confirm; do not retry browser_upload or browser_file_choose for this chooser.'
      ].join('\n')
    }
    return [
      `FILE CHOOSER OPENED: the page is waiting for a file${accept}${
        chooser.multiple ? ' (multiple allowed)' : ''
      }.`,
      'The native dialog is suppressed by the app, so "nothing happened" in the DOM does NOT mean the click failed.',
      'If the user already gave you a local path, call browser_upload with that path and no ref to fill this chooser.',
      'If you do not have a path, call browser_file_choose with {"action":"open"} to let the user pick the file (or {"action":"cancel"} to dismiss the chooser).'
    ].join('\n')
  }

  private formatSnapshot(snapshot: PageSnapshot, chooser: FileChooserInfo | null): string {
    const zoom = snapshot.zoom && Math.abs(snapshot.zoom - 1) > 0.01 ? `, zoom ${Math.round(snapshot.zoom * 100)}%` : ''
    const header = [
      `url: ${snapshot.url}`,
      `title: ${snapshot.title}`,
      `scroll: ${snapshot.scrollY}/${snapshot.scrollHeight} (viewport ${snapshot.viewportWidth}x${snapshot.viewportHeight} CSS px${zoom})`,
      snapshot.elements.length > 0
        ? `interactive elements (refs valid for this snapshot only):`
        : 'no interactive elements found on this page'
    ]

    if (snapshot.truncated) {
      header.push('note: the element list was truncated — scroll or narrow the view, then snapshot again.')
    }
    if (snapshot.frames?.crossOrigin?.length) {
      header.push(
        `note: ${snapshot.frames.crossOrigin.length} cross-origin iframe(s) cannot be inspected: ${snapshot.frames.crossOrigin
          .map((url) => truncate(url, 80))
          .join(', ')}`
      )
    }
    const chooserLine = this.fileChooserLine(chooser)
    if (chooserLine) header.push(chooserLine)

    const lines = snapshot.elements.map((element) => {
      const tag = [
        element.tag,
        element.role ? `role=${element.role}` : '',
        element.type ? `type=${element.type}` : '',
        element.class ? `class="${truncate(element.class, 40)}"` : ''
      ]
        .filter(Boolean)
        .join(' ')

      const extras = [
        element.text ? `"${truncate(element.text, 80)}"` : '',
        element.label ? `label="${truncate(element.label, 60)}"` : '',
        element.icon ? `icon=#${truncate(element.icon, 40)}` : '',
        element.placeholder ? `placeholder="${truncate(element.placeholder, 70)}"` : '',
        element.hint ? `hint="${truncate(element.hint, 50)}"` : '',
        element.accept ? `accept="${truncate(element.accept, 60)}"` : '',
        element.value ? `value="${truncate(element.value, 60)}"` : '',
        element.checked === undefined ? '' : `checked=${element.checked}`,
        element.expanded ? 'expanded=true' : '',
        element.disabled ? 'disabled' : '',
        element.hidden ? 'hidden' : '',
        element.href ? `href=${truncate(element.href, 120)}` : ''
      ].filter(Boolean)

      return `${element.ref}. <${tag}> ${extras.join(' ')}`.trim()
    })

    return [...header, ...lines].join('\n')
  }
}

function hasTarget(spec: TargetSpec): boolean {
  return spec.ref !== undefined || Boolean(spec.selector) || Boolean(spec.text)
}

/**
 * Turns the click's effect report into something the model can act on.
 *
 * 这是最容易踩的坑：真实点击确实发出去了，但落点是被图标覆盖的内层节点，
 * 页面"什么都没发生"。如果模型只看到 "clicked"，它就会把这类失败升级成
 * "站点没有这个功能"——两次会话都是这么栽的。所以这里把另外半个事实讲清楚。
 */
function describeClickEffect(result: ActionResult): string | null {
  const effect = result.effect
  if (!effect || !effect.ok) return null

  if (effect.changed) {
    const parts: string[] = []
    if (effect.urlChanged) parts.push('url changed')
    if (effect.titleChanged) parts.push('title changed')
    if (effect.mutations > 0) parts.push(`${effect.mutations} DOM mutation(s)`)
    if (effect.newText.length > 0) {
      parts.push(
        `new text: ${effect.newText.slice(0, 3).map((text) => `"${truncate(text, 40)}"`).join(', ')}`
      )
    }
    return `page reacted (${parts.join(', ')})`
  }

  const hit = result.hit
  const hitText = hit ? `<${hit.tag}${hit.class ? ` class="${truncate(hit.class, 40)}"` : ''}>` : 'nothing'
  const lines = [
    `NO VISIBLE CHANGE in the ${effect.elapsed}ms after the click (0 DOM mutations, url and title unchanged).`
  ]
  if (hit && !hit.sameAsTarget) {
    lines.push(
      `The press landed on ${hitText}, an inner node of the target — that changes behaviour on sites that branch on e.target.`
    )
  } else if (hit) {
    lines.push(`The press landed on ${hitText} (the target itself).`)
  }
  lines.push(
    'Before concluding anything: (1) click the inner node that owns the handler (e.g. the <svg> inside the button) via a CSS selector; (2) try the same entry from another page/URL; (3) read why nothing renders (component state, conditional markers) with browser_eval. A missing click effect is NOT evidence that the site does not support the feature.'
  )
  return lines.join('\n')
}

function requireUrlParam(): Record<string, unknown> {
  return {
    type: 'string',
    description: 'Absolute url, bare domain, or search keywords.'
  }
}

/**
 * 允许上传的文件类型：覆盖发帖/表单常见的图片与文档。
 * 白名单既避免把任意文件送进网页，也挡住误传目录/系统文件。
 */
const UPLOAD_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.avif',
  '.heic',
  '.heif',
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.mp4',
  '.mov',
  '.webm',
  '.mp3',
  '.wav',
  '.m4a'
])

function resolveUploadPath(raw: string): string {
  const value = raw.trim().replace(/^["']+|["']+$/g, '')
  if (!value) throw new Error('path is empty')
  if (!isAbsolute(value)) throw new Error(`path must be absolute: ${value}`)

  let stats: Stats
  try {
    stats = statSync(value)
  } catch {
    throw new Error(`file not found: ${value}`)
  }
  if (!stats.isFile()) throw new Error(`not a regular file: ${value}`)

  const extension = extname(value).toLowerCase()
  if (!UPLOAD_EXTENSIONS.has(extension)) {
    throw new Error(
      `unsupported file type "${extension || '(none)'}"; allowed: ${[...UPLOAD_EXTENSIONS].join(', ')}`
    )
  }
  return value
}
