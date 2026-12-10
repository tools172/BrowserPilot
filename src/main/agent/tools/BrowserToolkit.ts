import { statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { extname, isAbsolute } from 'node:path'
import type { BrowserTabInfo } from '@shared/types'
import type { BrowserService } from '../../browser/BrowserService'
import type { PageSnapshot } from '../../browser/PageAutomation'
import { readBoolean, readNumber, readString, requireString, truncate } from './args'
import { defineTool, objectSchema, type AgentTool } from './ToolRegistry'

const TAB_ID = {
  type: 'string',
  description: 'Target tab id. Omit to use the foreground tab.'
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
      this.openTabTool(),
      this.closeTabTool(),
      this.switchTabTool(),
      this.navigateTool(),
      this.historyTool(),
      this.snapshotTool(),
      this.readTool(),
      this.clickTool(),
      this.typeTool(),
      this.uploadTool(),
      this.scrollTool(),
      this.waitTool()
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
      'Read the state (url, title, loading, history availability, error) of the foreground tab or a given tab.',
      objectSchema({ tab_id: TAB_ID }),
      async (args) => this.describeTab(await this.currentTab(readString(args, 'tab_id')))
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
      'List the interactive elements (links, buttons, inputs, roles) of the page with numeric refs. Always call this before clicking or typing: refs are only valid for the latest snapshot.',
      objectSchema({ tab_id: TAB_ID }),
      async (args) => {
        const snapshot = await this.browser.snapshot(readString(args, 'tab_id'))
        return this.formatSnapshot(snapshot)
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
      'Click an element by its ref from the latest browser_snapshot.',
      objectSchema(
        { ref: { type: 'number', description: 'Element ref from the latest snapshot.' }, tab_id: TAB_ID },
        ['ref']
      ),
      async (args) => {
        const ref = readNumber(args, 'ref')
        if (ref === undefined) return { content: 'missing required argument "ref"', isError: true }

        const result = await this.browser.clickRef(ref, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'click failed', isError: true }
        return `Clicked ref ${ref}. Now at:\n${this.describeTab(await this.currentTab(readString(args, 'tab_id')))}`
      }
    )
  }

  private typeTool(): AgentTool {
    return defineTool(
      'browser_type',
      'Type text into an input/textarea/contenteditable element by ref, optionally submitting it with Enter.',
      objectSchema(
        {
          ref: { type: 'number', description: 'Element ref from the latest snapshot.' },
          text: { type: 'string', description: 'Text to enter.' },
          submit: { type: 'boolean', description: 'Press Enter / submit the form after typing (default false).' },
          tab_id: TAB_ID
        },
        ['ref', 'text']
      ),
      async (args) => {
        const ref = readNumber(args, 'ref')
        if (ref === undefined) return { content: 'missing required argument "ref"', isError: true }
        const text = readString(args, 'text') ?? ''
        const submit = readBoolean(args, 'submit') ?? false

        const result = await this.browser.typeInto(ref, text, submit, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'typing failed', isError: true }
        return `Typed into ref ${ref}${submit ? ' and submitted' : ''}. Now at:\n${this.describeTab(
          await this.currentTab(readString(args, 'tab_id'))
        )}`
      }
    )
  }

  private uploadTool(): AgentTool {
    return defineTool(
      'browser_upload',
      'Attach a local file to a file input (<input type="file">) on the page. Pass the ref of the file input from the latest snapshot (hidden file inputs are included and marked "hidden"). Only upload a path the user explicitly provided. If the page has no file input, the ref is not a file input, or the upload fails, stop and ask the user to pick the file manually.',
      objectSchema(
        {
          ref: { type: 'number', description: 'Ref of the file input from the latest snapshot.' },
          path: { type: 'string', description: 'Absolute path of the local file to attach.' },
          tab_id: TAB_ID
        },
        ['ref', 'path']
      ),
      async (args) => {
        const ref = readNumber(args, 'ref')
        if (ref === undefined) return { content: 'missing required argument "ref"', isError: true }
        const filePath = resolveUploadPath(requireString(args, 'path'))

        const result = await this.browser.uploadFile(ref, filePath, readString(args, 'tab_id'))
        if (!result.ok) return { content: result.error ?? 'upload failed', isError: true }
        return [
          `Attached "${filePath}" to the file input (ref ${ref}).`,
          'Take a new browser_snapshot to confirm the page shows the selected file, then continue (submit or publish).'
        ].join('\n')
      }
    )
  }

  private scrollTool(): AgentTool {
    return defineTool(
      'browser_scroll',
      'Scroll the page up/down by a pixel amount, or jump to the top/bottom of the document.',
      objectSchema(
        {
          direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
          amount: { type: 'number', description: 'Pixels to scroll when direction is up/down (default 800).' },
          tab_id: TAB_ID
        },
        ['direction']
      ),
      async (args) => {
        const direction = requireString(args, 'direction')
        const tabId = readString(args, 'tab_id')
        const amount = readNumber(args, 'amount') ?? 800

        const result =
          direction === 'top' || direction === 'bottom'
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
      'Wait a moment (max 8s) for a page or a single page app to settle, then report the tab state.',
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

  /* ---------------------------------------------------------------------- */
  /* Formatting helpers                                                     */
  /* ---------------------------------------------------------------------- */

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

  private formatSnapshot(snapshot: PageSnapshot): string {
    const header = [
      `url: ${snapshot.url}`,
      `title: ${snapshot.title}`,
      `scroll: ${snapshot.scrollY}/${snapshot.scrollHeight} (viewport ${snapshot.viewportHeight})`,
      snapshot.elements.length > 0
        ? `interactive elements (refs valid for this snapshot only):`
        : 'no interactive elements found on this page'
    ]

    const lines = snapshot.elements.map((element) => {
      const tag = [
        element.tag,
        element.role ? `role=${element.role}` : '',
        element.type ? `type=${element.type}` : ''
      ]
        .filter(Boolean)
        .join(' ')

      const extras = [
        element.text ? `"${element.text}"` : '',
        element.href ? `href=${element.href}` : '',
        element.placeholder ? `placeholder="${element.placeholder}"` : '',
        element.value ? `value="${element.value}"` : '',
        element.checked === undefined ? '' : `checked=${element.checked}`,
        element.disabled ? 'disabled' : '',
        element.hidden ? 'hidden' : ''
      ].filter(Boolean)

      return `${element.ref}. <${tag}> ${extras.join(' ')}`.trim()
    })

    return [...header, ...lines].join('\n')
  }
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
  '.zip'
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
