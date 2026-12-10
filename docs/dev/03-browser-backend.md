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

页面脚本写在 `src/main/browser/pageScripts.ts`。分两层：

- `pagePrelude()`：把共享运行时装到 `globalThis.__bpt`（可见性判断、顶层视口坐标、label/hint 提取、ref 解析、同源子帧列表）。幂等，带 `version`，每次调用其它脚本前先执行一次；
- 其余脚本：每个函数仍然**自包含**（不引用模块作用域），只通过 `__bpt` 互相协作。

```ts
// PageAutomation.ts
private async run<T>(expression: string): Promise<T> {
  const code = `(() => { (${pagePrelude.toString()})(); return (${expression}); })()`
  return this.wc.executeJavaScript(code, true)   // userGesture = true
}

snapshot(limit = 220) {
  return this.run(`(${pageSnapshot.toString()})(${Number(limit)})`)
}
```

为什么用 `toString()` 而不是维护一份 `.js` 资源文件：

- 脚本与调用点写在一起，**参数类型由 TS 检查**，改名/改参数编译期就报错；
- 主进程产物不做压缩（`electron.vite.config.ts` 只给 renderer 开了 minify），`toString()` 得到的仍是原始源码；
- 没有构建期拼字符串、没有模板转义地狱。

约束（写新脚本时必须遵守）：

1. 不能引用模块里的变量/导入（共享逻辑放 `pagePrelude`）；
2. 只能返回 JSON 可序列化的值（`executeJavaScript` 会把结果序列化回主进程）；
3. 必须假定页面可能是恶意的：只读 DOM、派发事件，不注入任意 HTML。

### 6.2 页面脚本

| 脚本 | 作用 | 关键实现 |
| --- | --- | --- |
| `pagePrelude()` | 共享运行时 | 安装 `__bpt`：`isVisible`（按元素自己的 window 取 computedStyle）、`absRect`（把同源 iframe 偏移逐层加到顶层视口坐标）、`labelOf/hintOf/textOf/iconOf`、`resolve/find`、`documents`（含同源子帧，深度 2）、`elementAt/scorePoint/pointCandidates`（命中测试） |
| `pageSnapshot(limit)` | 扫描可交互元素 | 语义选择器（`a[href] button input textarea select label [role=…] [contenteditable] [onclick] [data-track] [aria-haspopup] [tabindex="0"]`）**加 `cursor:pointer` 兜底**（现代站点把按钮画在 `div/span` 上）；输出 `label / placeholder（含 data-placeholder）/ hint（最近的可读祖先）/ icon（svg > use 的符号名，如 #ellipsis）/ accept / class / value / checked / expanded`；遍历开放 shadow root 与同源 iframe；同一块可点区域只保留最外层（图标容器已在列表里时丢掉里面的 `<svg>` 镜像）、含 ≥3 个其它交互元素的纯容器剪掉；默认上限 220 |
| `pageReadText(max)` | 提取正文 | 依次尝试 `article / main / [role=main] / #content / .content`，取 `innerText >= 200` 的那个，否则 `body`；压缩空白、去重空行、按 `max` 截断 |
| `pageInfo()` | 当前地址/滚动/焦点 | 动作后核对"我在哪、焦点落在哪个元素" |
| `pageTarget(spec)` | 解析目标并给出坐标 | `ref` / CSS `selector` / 可见 `text` 三选一 → `scrollIntoView({block:'center'})` → 等一帧 → 返回顶层视口中心点、尺寸、是否在视口内、placeholder/label/editable |
| `pagePickPoint(spec)` | 解析目标并挑**可点的落点** | 在 `pageTarget` 的基础上做命中测试：`elementFromPoint` 落在无 class 的 SVG 叶子（`use/path/…`）或 <5px 的节点上时，在元素内试候选点（3×3 网格 + 边中点 + 30%/70% 高度），选一个命中"有身份"节点的；返回 `adjusted/why/centre/hit/centreHit`，供工具结果如实告诉模型"点到了哪个节点" |
| `pageWatchStart()` / `pageWatchRead()` | 动作效果观测 | 派发前装 `MutationObserver`（子树/属性/字符数据），派发后汇总 mutation 数、url/title 变化、新增文本；`changed=false` 是"点了但页面没反应"的硬信号 |
| `pageClick(spec)` | DOM 合成点击（兜底） | 坐标不可用时才走：`pointerdown/mousedown/pointerup/mouseup/click` + `el.click()`；点 file input 会被拒绝 |
| `pageTypeInto(spec, text, mode)` | JS 写入（兜底） | `focus()` → contenteditable 用 `textContent` + `beforeinput/input`；`input/textarea` 用原型 setter 绕过受控组件 |
| `pageField(ref)` | 回读字段 | 返回 value/text/placeholder/checked/disabled，输入后立刻核对 |
| `pageSelectOption(ref, value)` | 原生 `<select>` | 按 value / 文本精确 / 文本包含匹配，派发 `input`+`change` |
| `pageScroll(mode, amount, ref)` | 滚动 | `top/bottom/by/element`；主进程对 `by` 用真实滚轮事件，能触发懒加载 |
| `pageWaitFor(selector, text, gone, timeout)` | 条件等待 | 120ms 轮询选择器/正文文本，条件成立立即返回，不等满超时 |

### 6.3 ref 协议（重点）

模型"看见"页面的方式是快照文本：

```
url: https://tieba.baidu.com/f?kw=李毅
title: 李毅吧-百度贴吧
scroll: 0/789 (viewport 789)
interactive elements (refs valid for this snapshot only):
33. <div class="button-wrapper button-wrapper--gray operate-btn publish"> "发贴"
30. <div placeholder="必填，请输入贴子标题(5-31个字)">
32. <div placeholder="请输入正文（建议200-2000字）">
86. <div class="issue-btn button-wrapper button-wrapper--primary"> "发布"
```

规则：

- `ref` 是**快照内的序号**，映射到主进程侧 `__bpt.refs` 这个 `Map<number, Element>`，不再往 DOM 上打属性；
- 每次快照重建 Map，从 1 重新编号；`__bpt.doc` 记录快照时的 `document`，页面导航后 `resolve()` 会返回
  "the page navigated since the last snapshot"；
- 元素被重新渲染（`!el.isConnected`）时返回 `ref N is stale (element was re-rendered)`，模型据此重新快照；
- **ref 不是唯一入口**：`browser_click` / `browser_type` / `browser_hover` 都接受 `selector` 或 `text`，
  用于快照没覆盖到的自绘控件、动态弹层，或用旧 ref 失败后的重试。

### 6.4 真实输入优先（关键）

早期实现只派发合成 DOM 事件，结果在贴吧这类站点上"点了没反应、输入看不见"——因为前端会校验
`event.isTrusted`、依赖真实焦点与 selection，Quill 之类的编辑器也只认真实的编辑命令。
现在动作走浏览器的输入通道：

| 动作 | 实现 |
| --- | --- |
| 点击 / 右键 / 双击 | `webContents.sendInputEvent({type:'mouseMove'})` + `mouseDown/mouseUp`（在 `pagePickPoint` 给出的、经过命中测试的坐标上；坐标按 `zoomFactor` 从 CSS px 换算成 DIP） |
| 输入 | 先真实点击聚焦 → `selectAll()`（replace 模式）→ `webContents.insertText(text)` |
| 按键 | `sendInputEvent({type:'keyDown'/'char'/'keyUp', keyCode})`，支持 Enter/Escape/Tab/方向键与单字符 |
| 悬停 | `sendInputEvent({type:'mouseMove'})`，用来展开 hover 菜单 |
| 滚动 | `sendInputEvent({type:'mouseWheel', deltaY})`，能触发懒加载 |

坐标不可用（元素在当前视口外、被遮挡、目标是隐藏元素）时，才回退到 `pageClick` / `pageTypeInto` 的 DOM 方案。
输入完成后一定用 `pageField` 回读，把"实际写进去了什么"作为工具结果返回给模型——这正是"以为写进正文、
其实写进标题"那类错误的防线。

**点击也必须可观测。** 真实点击发出去了，但落点可能只是图标里的一个绘制节点（例如贴吧"···"是
`div > svg > use`，中心正好落在 17×3 的 `<use>` 上），站点按 `e.target` 判断时行为完全不同——
页面"什么都不会发生"。如果工具只回报 `clicked`，模型无法区分"点歪了"和"这个功能不存在"，
就会把后者当成结论。所以 `browser_click` 现在回报三件事：

```
clicked <div> class="more-action" icon=#ellipsis (moved off centre — the centre landed on a decorative node (<use>); clicked a point -10px vertically instead)
page reacted (3 DOM mutation(s), new text: "评论权限 删除")
```

没有反应时则明确写 `NO VISIBLE CHANGE in the 250ms after the click (0 DOM mutations, url and title unchanged)`，
并给出下一步（换内层选择器 / 换入口 / 读组件状态），而不是让模型去猜"站点不支持"。
详细决策见 [ADR-14](09-decisions.md)。

### 6.5 点击/输入后的等待

`BrowserService.click()` 在派发后做了 `settle()`：

```ts
await delay(400)                          // SPA 路由/请求的常见延迟
if (tab.loading) await waitForLoad(...)   // 真发生了导航就等加载完
await delay(150)                          // 再给一帧给 React 渲染
```

这让"点完立刻读页面"也能读到新内容，而不需要模型手动 `browser_wait`。需要精确条件时用
`browser_wait_for`：它在页面里轮询选择器/文本，条件一成立就返回。

### 6.6 文件上传与文件选择框（CDP）

JS 出于安全不允许给 `<input type="file">` 赋值，所以上传不能走 `executeJavaScript`。
`PageAutomation.upload(ref, files)` 改用 `webContents.debugger`：

1. `Runtime.evaluate` 从 `__bpt.refs` 里取元素并确认它是 `input[type=file]`（隐藏的输入框也在快照里保留）；
2. 再取一次元素句柄拿到 `objectId`；
3. `DOM.setFileInputFiles({ files, objectId })` —— Chromium 会自动派发 `input` / `change`，
   页面里的预览和校验逻辑照常触发。

页面上经常同时有两个 file input（视频 / 图片·封面），快照会带出 `accept` 与 `hint`，模型据此选对那个。

**点击上传按钮 ≠ 一定能直接 upload。** 很多站点（包括贴吧）是在按钮的 click 处理器里
**临时创建** file input 再 `input.click()`，此时快照里没有这个 input，而且浏览器会弹出原生文件选择框。
原生对话框属于 Chromium 进程之外，agent 看不到它是否打开、用户选了什么，页面 DOM 也不会变化——
这正是"点了没反应"的根源。

`FileChooserBroker`（`src/main/browser/FileChooserBroker.ts`）把这件事变成可观测事件：

1. 每个标签页的 guest `webContents` 绑定后，`webContents.debugger.attach('1.3')`，
   `Page.enable` + `Page.setInterceptFileChooserDialog({enabled:true})`；
2. 页面请求文件时 Chromium **不弹原生框**，改发 `Page.fileChooserOpened`
   （含 `mode` 与 `<input type=file>` 的 `backendNodeId`）；
3. broker 记下这个"等待中的选择框"，读 input 的 `accept` / `multiple`，
   通过 `BrowserState.fileChooser` 推给渲染层，同时把它写进 `browser_state` / `browser_snapshot` 的工具结果；
4. 之后有三条出口：
   - **agent 已有路径**：`browser_upload(path, ref 省略)` → `DOM.setFileInputFiles({files, backendNodeId})`；
   - **用户来选**：应用自己的 `dialog.showOpenDialog`（按 `accept` 生成过滤器）→ 同样用
     `DOM.setFileInputFiles` 附加，并把"用户已选择"事件回灌给 agent；
   - **取消**：`DOM.setFileInputFiles({files: [], backendNodeId})`（空文件列表即可释放这个 chooser）。
5. 只有 `<input type=file>` 有 `backendNodeId`。`showOpenFilePicker` 这类 File System Access API
   的 chooser 没有节点句柄，`fillable=false`：UI 提示用户在页面内手动选择，broker 不假装能代填。

没有采用 `Page.handleFileChooser`：当前 Electron 41 的 Chromium 不暴露该命令
（`-32601`），`DOM.setFileInputFiles` 是实际可用且能触发 `change` 的路径。

失败的情况（debugger 被 DevTools/另一个客户端占用、`fillable=false`、节点已销毁）会返回错误文本，
由 agent 把控制权交给用户。`pageClick` 仍然拒绝直接点击 file input——避免没有拦截时弹出系统框卡住自动化。

> 拦截对**所有标签页**生效，所以用户手动点网页的上传按钮时也会看到应用的横幅而不是系统框；
> 点"选择文件…"即可打开同一个系统对话框，选中的路径仍然由应用接管。这是"应用始终知道选了哪个文件"的代价。

> 上传路径在工具层做白名单校验（图片/常见文档扩展名、必须是存在的绝对路径），
> 页面里出现的路径不会被当作可上传文件。用户通过应用对话框选择的路径是显式操作，不做扩展名白名单。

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
