# 03 · 内嵌浏览器

这是整个项目最值得读的部分：既要让 UI 和 Agent 用同一套方式操作浏览器，又要能在 `webview` 与
`WebContentsView` 之间自由切换（将来还可能有第三种实现）。

## 1. 为什么要抽象

两种实现的能力几乎一样，但"视图从哪来"完全不同：

| | `webview` | `WebContentsView` |
| --- | --- | --- |
| 谁创建视图 | 渲染进程 `<webview>` 标签 | 主进程 `new WebContentsView()` |
| 谁决定位置 | CSS 布局 | 主进程 `setBounds()`（DIP） |
| 拿到 `webContents` | 渲染进程 `dom-ready` 后回传 id | 创建时直接拿到 |
| 层级关系 | 在渲染进程的 DOM 树里 | 浮在渲染进程之上（原生层） |
| 调试 | DevTools 里就是一个 webview | 独立 target |

如果上层代码直接写 `<webview>`，换实现就得重写 UI 和工具。所以：

```
IBrowserBackend（契约，21 个方法）
   └── BaseBrowserBackend（模板方法，实现 90%）
         ├── WebviewBackend        （只实现 createView / destroyView）
         └── WebContentsViewBackend（只实现 createView / destroyView / onActiveChanged / setBounds）
```

## 2. 接口

`src/main/browser/IBrowserBackend.ts`：

```ts
interface IBrowserBackend {
  readonly kind: BrowserBackendKind            // 'webview' | 'webcontentsview'

  init(context: BrowserBackendContext): Promise<void>
  dispose(): Promise<void>
  subscribe(listener): () => void               // 后端 -> BrowserService 的变更通知

  listTabs(): BrowserTabInfo[]
  getActiveTabId(): string | null
  getTab(tabId): BrowserTabInfo | undefined
  getWebContentsId(tabId): number | null

  createTab(url, options?): Promise<BrowserTabInfo>
  closeTab(tabId): Promise<void>
  activateTab(tabId): Promise<void>

  navigate(tabId, url): Promise<void>
  goBack/goForward/reload/stop(tabId): Promise<void>

  waitForReady(tabId, timeoutMs?): Promise<void>   // 等视图挂载 + guest 绑定
  attachWebContents(tabId, contents): void         // 绑定 guest（webview 由渲染进程触发）
  setBounds(rect: Rect): void                      // 原生后端用它定位
  getAutomation(tabId?): Promise<PageAutomation>   // 页面自动化入口
}
```

**关键设计**：`getAutomation()` 返回的 `PageAutomation` 让"页面里能干的事"与"视图怎么渲染"彻底解耦。
两种后端拿到的 `PageAutomation` 行为完全一致。

## 3. 模板方法：Base 做了什么

`BaseBrowserBackend` 用模板方法模式把共性抽干，子类只剩"视图生命周期"：

| 职责 | 实现位置 | 子类是否关心 |
| --- | --- | --- |
| 标签页 Map、id 生成、activeTab | `createTab/closeTab/activateTab` | 否 |
| URL 归一化（裸域名补 https、关键词转搜索） | `normalizeNavigationTarget` | 否 |
| 导航、前进后退、刷新、停止 | `navigate/goBack/...` | 否 |
| 监听 `webContents` 的 12 类事件 | `wireEvents()` | 否 |
| 从 `webContents` 同步 url/title/loading/canGoBack | `syncFromWebContents()` | 否 |
| 页面自动化 | `getAutomation()` | 否 |
| **创建视图** | 抽象方法 `createView(tab)` | **是** |
| **销毁视图** | 抽象方法 `destroyView(tab)` | **是** |
| 切换前台标签时的额外动作（原生视图要显隐） | `onActiveChanged(tab)` 钩子 | 可选 |
| 面板尺寸变化 | `setBounds()` 钩子 | 可选 |

子类的全部代码量：

```ts
// WebviewBackend —— 就这么多
export class WebviewBackend extends BaseBrowserBackend {
  readonly kind = 'webview' as const
  protected async createView(_tab: ManagedTab) { /* 等渲染进程 attach */ }
  protected async destroyView(tab: ManagedTab) {
    const wc = tab.wc; tab.wc = null; tab.ready = false
    if (wc && !wc.isDestroyed()) wc.close()
  }
}
```

## 4. `webview` 的挂载时序

这里没有"主进程请求渲染进程建标签"的 RPC，而是**由状态驱动**：主进程加标签 → 推状态 → React 渲染 `<webview>` → 回传 guest id。

```
UI/Agent        BrowserService      WebviewBackend       renderer(WebviewHost)      guest webContents
   │  createTab ──►│                    │                        │                        │
   │               │──createTab─────────►│                        │                        │
   │               │                    │ tabs.set(id, {ready:false})                    │
   │               │◄──emit 'changed'───│                        │                        │
   │               │──emit BrowserState─────────────────────────►│                        │
   │               │                    │                        │ document.createElement('webview')
   │               │                    │                        │ src=homeUrl，appendChild │
   │               │                    │                        │──────── loadURL ──────►│
   │               │                    │                        │◄───── dom-ready ───────│
   │               │                    │                        │ api.browser.attach(id, wcId)
   │               │◄──attachGuest(tabId, guestId)───────────────│                        │
   │               │──attachWebContents►│                        │                        │
   │               │                    │ wireEvents(12 个事件)                            │
   │               │                    │ syncFromWebContents → ready=true, url, title    │
   │               │◄──emit 'changed'───│                        │                        │
   │               │──emit BrowserState─────────────────────────►│  tab 变成 ready          │
```

`attachGuest` 有两道保险（`BrowserService`）：

```ts
const guest = webContents.fromId(guestId)
if (!guest || guest.isDestroyed()) return
// 只接受"由主窗口渲染进程承载的 guest"，主窗口自己的页面永远不可能成为目标
if (guest.hostWebContents?.id !== this.hostWindow.webContents.id) return
this.backend.attachWebContents(tabId, guest)
```

> 这行校验就是"Agent 绝不能操作主窗口页面"这条约束的落地实现之一：主窗口的 `webContents`
> 没有 `hostWebContents`，永远对不上号。

## 5. 事件流

`wireEvents()` 把 Chromium 的事件翻译成 UI 需要的字段变化。所有事件都会在 `guard()` 里确认
"wc 还活着、标签还在 Map 里"，避免关闭标签后的迟到事件写坏状态。

| `webContents` 事件 | 动作 | 影响 UI |
| --- | --- | --- |
| `did-start-loading` | `loading=true, error=null` | 标签转圈、刷新按钮变停止 |
| `did-stop-loading` / `did-finish-load` | 同步字段 | 转圈结束 |
| `did-navigate` / `did-navigate-in-page` | 同步 url/title/历史可用性 | 地址栏、前进后退按钮 |
| `page-title-updated` | 更新 title | 标签标题 |
| `page-favicon-updated` | 取第一个 favicon | 标签图标 |
| `did-fail-load` | 主框架失败且非 `-3` 时记录错误 | 状态栏红字 |
| `render-process-gone` | `ready=false, error=崩溃原因` | 标签异常 |
| `update-target-url` | emit `{type:'status', text}` | 底部状态栏显示链接 |
| `destroyed` | 清空 wc、`ready=false` | 标签失效 |
| `will-navigate` | 非 http(s) 一律 `preventDefault` | 防 `file:` / `javascript:` |
| `set-window-open-handler` | `target=_blank` → 新开一个我们的标签 | 弹窗不外溢 |

> `did-fail-load` 的 `-3 (ERR_ABORTED)` 必须忽略：用户在页面加载中途点别的链接时它必然出现。

## 6. 页面自动化：怎么"操作网页"

### 6.1 注入方式

页面脚本写在 `src/main/browser/pageScripts.ts`，每个函数都是**自包含**的（不引用模块作用域），
运行时用 `Function.prototype.toString()` 序列化，再交给 guest 执行：

```ts
// PageAutomation.ts
snapshot() {
  return this.run(`(${pageSnapshot.toString()})()`)
}
click(ref: number) {
  return this.run(`(${pageClick.toString()})(${Number(ref)})`)
}
private async run(code: string) {
  if (this.wc.isDestroyed()) throw new Error('the page is no longer available')
  return this.wc.executeJavaScript(code, true)   // userGesture = true
}
```

为什么用 `toString()` 而不是维护一份 `.js` 资源文件：

- 脚本与调用点写在一起，**参数类型由 TS 检查**，改名/改参数编译期就报错；
- 主进程产物不做压缩（`electron.vite.config.ts` 只给 renderer 开了 minify），`toString()` 得到的仍是原始源码；
- 没有构建期拼字符串、没有模板转义地狱。

约束（写新脚本时必须遵守）：

1. 不能引用模块里的变量/导入；
2. 只能返回 JSON 可序列化的值（`executeJavaScript` 会把结果序列化回主进程）；
3. 必须假定页面可能是恶意的：只读 DOM、派发事件，不注入任意 HTML。

### 6.2 五个脚本

| 脚本 | 作用 | 关键实现 |
| --- | --- | --- |
| `pageSnapshot()` | 扫描可交互元素，打上 `data-agent-ref`，返回清单 | 选择器覆盖 `a[href] button input textarea select summary [role=...] [contenteditable] [onclick]`；过滤不可见元素（尺寸 > 0、非 `display:none`、非 `visibility:hidden`）；**隐藏的 `input[type=file]` 例外保留并标记 `hidden`**；最多 160 个 |
| `pageReadText(max)` | 提取正文 | 依次尝试 `article / main / [role=main] / #content / .content`，取 `innerText >= 200` 的那个，否则 `body`；压缩空白、去重空行、按 `max` 截断 |
| `pageClick(ref)` | 点击 | `scrollIntoView({block:'center'})` → 派发 `pointerdown/mousedown/pointerup/mouseup/click` → `el.click()` |
| `pageType(ref, text, submit)` | 输入 | `focus()` → 用原型上的 `value` setter 赋值（绕过 React/Vue 的受控组件拦截）→ 派发 `input`/`change`；`submit` 时补 `Enter` 三连并 `form.requestSubmit()` |
| `pageScroll(mode, amount, ref)` | 滚动 | `top/bottom/by/element` 四种模式，返回当前 `scrollY / scrollHeight / viewportHeight` |

### 6.3 ref 协议（重点）

模型"看见"页面的方式是快照文本：

```
url: https://example.com/
title: Example Domain
scroll: 0/900 (viewport 700)
interactive elements (refs valid for this snapshot only):
1. <a> "More information..." href=https://www.iana.org/domains/example
```

规则：

- `ref` 是**快照内的序号**，映射到 DOM 上的 `data-agent-ref="N"` 属性；
- 每次快照先清掉旧的 `data-agent-ref`，从 1 重新编号；
- 页面一旦变化（导航、点击、动态渲染），旧 ref 可能指向别的元素——所以系统提示词里明确要求
  **"点击/输入前必须重新 snapshot"**；
- `browser_click` / `browser_type` 找不到 ref 时会返回
  `element ref 12 not found, take a new snapshot`，模型看到这句就会重新快照（这是自愈的关键）。

### 6.4 点击/输入后的等待

`BrowserService.clickRef()` 在派发后做了 `settle()`：

```ts
await delay(400)                          // SPA 路由/请求的常见延迟
if (tab.loading) await waitForLoad(...)   // 真发生了导航就等加载完
await delay(150)                          // 再给一帧给 React 渲染
```

这让"点完立刻读页面"也能读到新内容，而不需要模型手动 `browser_wait`。

### 6.5 文件上传（CDP，不是页面脚本）

JS 出于安全不允许给 `<input type="file">` 赋值，所以上传不能走 `executeJavaScript`。
`PageAutomation.upload(ref, path)` 改用 `webContents.debugger`：

1. `Runtime.evaluate` 确认 ref 是 `input[type=file]`（隐藏的输入框也在快照里保留）；
2. 再取一次元素句柄拿到 `objectId`；
3. `DOM.setFileInputFiles({ files: [path], objectId })` —— Chromium 会自动派发 `input` / `change`，
   页面里的预览和校验逻辑照常触发。

失败的情况（没有 file input、自定义上传控件、调试通道被 DevTools 占用）会返回错误文本，
由 agent 把控制权交给用户手动选择文件。另外 `pageClick` 会拒绝点击 file input 本身——
否则会弹出系统文件对话框并卡住页面自动化。

> 上传路径在工具层做白名单校验（图片/常见文档扩展名、必须是存在的绝对路径），
> 页面里出现的路径不会被当作可上传文件。

## 7. `WebContentsView` 实现

`src/main/browser/backends/WebContentsViewBackend.ts`：

```ts
protected async createView(tab) {
  const view = new WebContentsView({ webPreferences: {
    contextIsolation: true, nodeIntegration: false, sandbox: true,
    partition: 'persist:agent-browser'
  }})
  this.views.set(tab.id, view)
  this.context.hostWindow.contentView.addChildView(view)   // 挂到窗口原生层
  this.applyBounds(view, tab.id === this.activeId)
  this.attachWebContents(tab.id, view.webContents)         // 直接拿到 wc，立即绑定
  void view.webContents.loadURL(tab.url)
}
```

> 分区数据落在 `%APPDATA%\BrowserPilot\web_cache\Partitions\agent-browser\`（见 `02-ipc-and-data.md` 第 6 节），
> 与 `webview` 后端共用同一份登录态与缓存。

定位靠渲染进程上报的矩形（`WebviewHost` 里的 `ResizeObserver`）：

```ts
window.api.browser.reportBounds({ x: rect.left, y: rect.top, width, height })
// 主进程：BrowserService.setBounds -> backend.setBounds -> view.setBounds(...)
```

非前台标签用 `{ x:0, y:0, width:0, height:0 }` 隐藏（比 `setVisible` 更兼容）。
窗口 `resize` 时后端会重新 `layout()`。

**已知限制**：原生视图在渲染层之上，窗口缩放的那一帧可能错位；它也不参与 CSS 层级，
所以"页面被弹窗盖住"这种事不会发生——这既是优点也是行为差异。

## 8. 工厂与运行时切换

```ts
// BrowserBackendFactory
this.register({ kind: 'webview',         label: 'webview (default)', supported: true, create: () => new WebviewBackend() })
this.register({ kind: 'webcontentsview', label: 'WebContentsView (native)', supported: WebContentsViewBackend.isSupported(), create: () => new WebContentsViewBackend() })
```

- `create(kind)` 若目标不可用，会回退到第一个可用实现，并打印警告；
- `BrowserService.availableBackends()` 把列表（含 `supported`）给设置面板；
- 用户在设置里改后端 → `settings:save` 检测到 `browser.backend` 变化 → `browser.restart()`：
  销毁旧后端（连带关闭所有 guest）→ 用新实现重建 → 只保留一个首页标签。

## 9. 下载

下载不属于"后端"（视图怎么渲染），而是**浏览器分区**的行为，所以监听点在
`session.fromPartition('persist:agent-browser')` 上——`webview` 与 `WebContentsView`
共用它，两种实现天然一致。

```
页面触发下载
  └─ session.on('will-download')            main/downloads/DownloadService.ts
       ├─ item.setSavePath(<下载目录>/文件)   // 自动保存，不弹对话框；重名加 (1)
       ├─ item.on('updated')                 // 进度/速度，120ms 合并后推 UI
       └─ item.once('done')                  // completed / cancelled / interrupted
             └─ downloads:changed ──► 工具栏下载图标（圆环进度 + 点击浮层）
```

- 保存目录：`app.getPath('downloads')`，`MY_AGENT_DOWNLOAD_DIR` 可覆盖（测试用）。
- **只有"另存为…"会弹文件对话框**：对已完成的文件用 `dialog.showSaveDialog` 选目标再复制一份；
  默认路径始终是系统"下载"，避免对话框打断自动化流程。
- 下载图标在工具栏（`DownloadButton.tsx`）：圆环显示合计进度，多任务时角标显示数量；
  完成后整圈变绿、6 秒后恢复；点击展开的浮层**覆盖**在页面上（不挤压视口，不会触发后端重排）。
  失败项留在浮层里，提供"继续"（`canResume` 时）与"移除"。
- 注意：`WebContentsView` 后端的原生视图在渲染层之上，浮层会被它盖住（与设置弹窗同一个已知限制）；
  默认的 `webview` 后端没有这个问题。

## 10. 上手改动清单

| 想做的事 | 改哪里 |
| --- | --- |
| 让标签页支持"新建到指定位置" | `BaseBrowserBackend.createTab` + `BrowserService` |
| 增加"页面内查找"能力 | `pageScripts.ts` 加函数 + `PageAutomation` 加方法 + `BrowserToolkit` 加工具 |
| 给标签页加速率限制/睡眠 | `BaseBrowserBackend` 的 `createTab`/`activateTab` |
| 让新建标签默认打开某个内网地址 | `settings.browser.homeUrl`（已持久化） |
| 修"某些站点点不动" | 先看 `pageSnapshot` 的可见性过滤（很多站把按钮做成 0 尺寸 + 伪元素） |
