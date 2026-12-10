import { Menu, clipboard } from 'electron'
import type { BrowserWindow, ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron'

export interface TabContextMenuOptions {
  window: BrowserWindow
  wc: WebContents
  params: ContextMenuParams
  /** 在右侧面板新开一个标签页（保持当前页面不丢）。 */
  openInNewTab: (url: string) => void
}

/**
 * 内嵌网页的右键菜单。
 *
 * 用 `wc.copy()` / `wc.paste()` 这类显式调用而不是 menu role：role 作用在
 * "当前聚焦的 webContents" 上，而菜单一弹出，焦点归属就不再确定了。
 * 「检查元素 / 开发者工具」直接作用于这个标签页的 webContents，与应用壳的
 * DevTools 开关（发布版关闭）互不影响。
 */
export function showTabContextMenu({ window, wc, params, openInNewTab }: TabContextMenuOptions): void {
  if (wc.isDestroyed()) return

  const history = wc.navigationHistory
  const hasSelection = params.selectionText.trim().length > 0

  const template: MenuItemConstructorOptions[] = [
    {
      label: '返回',
      enabled: history.canGoBack(),
      click: () => history.goBack()
    },
    {
      label: '前进',
      enabled: history.canGoForward(),
      click: () => history.goForward()
    },
    { label: '重新加载', click: () => wc.reload() },
    { type: 'separator' },
    { label: '复制', enabled: hasSelection, click: () => wc.copy() },
    {
      label: '剪切',
      enabled: params.isEditable && hasSelection,
      click: () => wc.cut()
    },
    { label: '粘贴', enabled: params.isEditable, click: () => wc.paste() },
    { label: '全选', click: () => wc.selectAll() }
  ]

  if (params.linkURL) {
    template.push(
      { type: 'separator' },
      { label: '复制链接地址', click: () => clipboard.writeText(params.linkURL) },
      { label: '在新标签页打开链接', click: () => openInNewTab(params.linkURL) }
    )
  }

  if (params.srcURL && params.mediaType === 'image') {
    template.push({ label: '复制图片地址', click: () => clipboard.writeText(params.srcURL) })
  }

  template.push(
    { type: 'separator' },
    {
      label: '检查元素',
      click: () => {
        if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' })
        wc.inspectElement(params.x, params.y)
      }
    },
    {
      label: '开发者工具',
      click: () => {
        if (wc.isDevToolsOpened()) wc.closeDevTools()
        else wc.openDevTools({ mode: 'detach', activate: true })
      }
    }
  )

  Menu.buildFromTemplate(template).popup({ window })
}
