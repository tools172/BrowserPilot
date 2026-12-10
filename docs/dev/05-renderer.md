# 05 · 渲染层

渲染进程只做两件事：**把主进程的状态画出来**，**把用户操作翻译成 IPC**。

## 1. 组件树

```
App
├─ Sidebar              会话列表 + 底部设置入口
│   └─ (sessions 列表、删除、切换)
├─ ChatPanel            对话区
│   ├─ StatusPill       正在思考 / 正在调工具 / 就绪
│   ├─ MessageItem*     用户气泡 / assistant 气泡
│   │   ├─ ToolCallBlock*  工具调用卡片（可展开）
│   │   └─ renderRichText  纯文本 + 自动识别链接
│   └─ Composer         输入框（Enter 发送 / Shift+Enter 换行 / 流式中变停止）
├─ BrowserPanel         浏览器区
│   ├─ TabStrip         标签条（新建/切换/关闭）
│   ├─ BrowserToolbar   前进/后退/刷新/停止 + 地址栏 + 下载图标（DownloadButton）
│   ├─ FileChooserBar   页面请求文件时的横幅（选择文件… / 取消），来自 BrowserState.fileChooser
│   ├─ WebviewHost      按后端渲染 <webview> 或原生占位 + 上报 bounds
│   └─ StatusBar        悬停链接 / 加载状态 / 后端标识
└─ SettingsDialog       模型与浏览器设置（overlay 弹窗；点遮罩不关闭，只有 ✕/保存/取消）
```

原则：**没有 "container component"**。组件直接 `useAppStore(selector)` 取需要的那一小片状态，
避免层层传 props。

下载 UI 也遵守这个原则，且刻意不做常驻下载栏：`DownloadButton` 只占工具栏一个 28px 图标位，
圆环用 SVG 画合计进度，点开才渲染浮层列表（覆盖页面、不触发布局变化）。
列表里"取消"的条目由行内 `useEffect` 3 秒后自动 `dismiss`；完成项保留为本次会话的历史，
圆环闪绿 6 秒后恢复中性色。主进程始终是唯一真相。

### 1.0 三栏布局必须显式约束行高（踩过的坑）

`.app-shell` 只写 `grid-template-columns` 时，唯一的**隐式行**会按内容高度计算。长对话实测：
容器 `height: 100vh` 是 901px，但 `grid-template-rows` 被内容撑到 **3890px**，于是
`.chat-messages` 拿到的是 3736px 的"自然高度"、`scrollHeight === clientHeight`，
**内部滚动彻底失效**，输入框也被推到视口外（`top: 3788`）。

修复（`styles/app.css`）：

```css
.app-shell { grid-template-rows: minmax(0, 1fr); }   /* 关键：行高必须被约束 */
.chat, .sidebar, .browser-panel { min-height: 0; }   /* flex 子项才能正确收缩 */
.chat-messages { min-height: 0; overflow-y: auto; }
```

修完实测：`grid-template-rows: 901px`、`.chat-messages` 的 `clientHeight 747 / scrollHeight 3736`、可滚动、输入框回到 799。

**自动跟随的规则**（`ChatPanel.tsx`）：

| 场景 | 行为 |
| --- | --- |
| 用户在列表上滚轮/触摸 | 立刻解除跟随（避免流式输出把滚动动画中的视图拽回底部） |
| 滚动停止 180ms | 按"是否停在底部（<40px）"重新决定是否跟随 |
| 发送新消息 | 强制回到底部，让用户看到自己的消息与回复开头 |
| 跟随状态下的每个增量 | 贴底 |

用"滚轮意图 + 停止后判定"而不是直接比较 `scrollTop`，是因为我们自己也程序化改 `scrollTop`，
两者混在一起会互相误判。
### 1.1 布局状态（左右两栏都能收 / 放）

| 状态 | store 字段 | 效果 |
| --- | --- | --- |
| 左栏折叠 | `sidebarCollapsed` | 264px → 52px 窄条，保留「展开 / 新建会话 / 设置」三个入口 |
| 右栏折叠 | `browserCollapsed` | 右栏变 52px 窄条，露出当前标签的 favicon、新建标签、铺满按钮 |
| 右栏铺满 | `browserMaximized` | 隐藏左栏与对话区，浏览器占满整个窗口 |

实现要点：

- 三种状态都只是给 `.app-shell` 加 class（`is-sidebar-collapsed` / `is-browser-collapsed` / `is-browser-maximized`），
  由 CSS Grid 的 `grid-template-columns` 决定列宽，**不重排 DOM**；
- 折叠右侧时 `browser-body` 只是 `display: none`：如果随折叠卸载 `<webview>`，页面会被重新加载、
  滚动位置和表单内容全丢——这是刻意保持挂载的原因；
- `toggleBrowserMaximized()` 会顺带把 `browserCollapsed` 置为 false，避免"铺满了但仍是折叠条"的矛盾状态。
| 两侧都折叠 | 右侧铺满 |
| --- | --- |
| ![折叠态](../assets/layout-collapsed.png) | ![铺满](../assets/layout-maximized.png) |

## 2. store

`src/renderer/src/store/appStore.ts`，一个 zustand store，形状：

```ts
{
  ready, info, settings, backends,          // 启动时拉一次
  sessions, activeSessionId, messages,      // 会话
  status, streaming, error,                 // 本轮对话状态
  browser,                                  // 主进程推来的 BrowserState 镜像
  settingsOpen                              // 本地 UI 状态
}
```

### 2.1 action 清单

| action | 做什么 |
| --- | --- |
| `init()` | 并发拉 `settings/sessions/browserState/backends/info`，注册两个事件订阅，然后打开第一个会话（没有就新建） |
| `openSession(id)` | `sessions:get` 拿完整消息，重置 status/streaming/error |
| `newSession()` | `sessions:create` → 刷新列表 → 打开 |
| `deleteSession(id)` | 删除；如果删的是当前会话，切到第一个或新建 |
| `send(text)` | 置 `streaming=true` + 乐观的 status 文案，调 `chat:send`；失败则落回 error |
| `abort()` / `dismissError()` | 透传 |
| `saveSettings(next)` | `settings:save`（后端切换由主进程重启浏览器），把返回值写回 store |
| `browserCommand(cmd)` | 透传 `browser:command`，失败写 error |
| `handleChatEvent(event)` | **核心**：把 6 种流事件合并进 `messages` |

### 2.2 事件合并规则

```ts
case 'message':  // 按 id upsert（存在则整条替换）
case 'delta':    // 找到 messageId，content += text
case 'status':   // 直接替换 status
case 'session-title': // 只改 sessions 里对应标题（不重新拉列表）
case 'error':    // 存 error + streaming=false
case 'done':     // streaming=false + 刷新会话列表
```

**非当前会话的事件直接丢弃**（`event.sessionId !== activeSessionId`），但 `done` 仍会刷新列表，
这样侧边栏的会话摘要（消息数、时间）保持准确。

### 2.3 为什么不做乐观更新

用户发消息时**不**先在本地 push 一条 user 消息。理由：

- 主进程 emit `message` 的延迟 < 5ms，观感上没有差别；
- 一旦本地插入 + 服务端事件也插入，就需要去重逻辑，反而更复杂；
- 出 bug 时"界面显示的消息"和"落盘的消息"会不一致，排查成本高。

## 3. 消息渲染

`MessageItem`：

- `role === 'user'` → 右对齐蓝色气泡；
- `role === 'tool'` → **返回 null**（不单独渲染，而是由对应的 tool_call 卡片呈现）；
- `role === 'assistant'` → 头像 + 正文气泡 + 工具卡片列表；
  - 内容为空且没有工具调用 → 三个点的"输入中"占位；
  - `message.error` 存在 → 错误样式（红边）。

链接识别不用 markdown 库，`utils/format.ts#splitLinks()` 用正则切出 `https?://…`，
渲染成 `<a onClick={preventDefault → api.app.openExternal(url)}>`。
这样既不用引入 300KB 的 markdown 渲染器，也不会让点击链接把整个 App 导航走。

> 如果将来要支持完整 markdown（表格、代码块），替换点只有 `renderRichText()` 这一个函数。

## 4. `<webview>` 宿主

`components/browser/WebviewHost.tsx` 是唯一与 `webview` 实现耦合的地方。

### 4.1 为什么命令式创建

```tsx
const [initialUrl] = useState(url)   // 首次渲染时冻结，后续 url 变化不重建
useEffect(() => {
  const webview = document.createElement('webview') as WebviewElement
  webview.setAttribute('src', initialUrl)
  webview.setAttribute('partition', 'persist:agent-browser')  // 独立持久化分区
  webview.setAttribute('allowpopups', '')
  webview.addEventListener('dom-ready', () => {
    window.api.browser.attach(tabId, webview.getWebContentsId())
  })
  host.appendChild(webview)
  return () => webview.remove()
}, [tabId, initialUrl])
```

- React 不认识 `<webview>` 这个自定义元素，事件也是 DOM 事件而非合成事件，命令式最省事；
- `initialUrl` 用 `useState` 冻结：否则每次状态更新（loading/title 变化）都会让 React 重设 `src`，
  触发无限 reload；
- `dom-ready` 每次导航都会触发，`attach` 是幂等的（同 id 直接返回）。

### 4.2 隐藏与切换

所有标签的 webview 都留在 DOM 里，非前台用 `display: none` 隐藏。
好处是切标签不需要重新加载页面（保留滚动位置、表单内容），代价是内存占用随标签数线性增长。

### 4.3 bounds 上报

```tsx
useEffect(() => {
  const report = () => {
    const rect = element.getBoundingClientRect()
    window.api.browser.reportBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
  }
  report()
  const observer = new ResizeObserver(report)
  observer.observe(element)
  window.addEventListener('resize', report)
  ...
}, [])
```

`webview` 后端会忽略这个矩形（CSS 自己布局），`WebContentsView` 后端靠它定位。
两种后端共用同一段代码，不需要按后端分支。

### 4.4 切后端时会发生什么

`BrowserState.backend` 变化后：

- webview → 原生：`WebviewHost` 不再渲染 `<webview>`（旧的被卸载、guest 关闭），改为渲染占位层；
- 原生 → webview：重新挂载 `<webview>`，按当前 URL 加载。

因为 `settings:save` 会触发 `browser.restart()`，实际结果是**只保留一个首页标签**，
不会出现"旧标签的 DOM 还在、新后端不知道它"的中间态。

## 5. 地址栏的细节

`BrowserToolbar` 里维护一个本地 `draft`：

```ts
useEffect(() => {
  if (document.activeElement === inputRef.current) return   // 用户正在输入就不覆盖
  setDraft(activeTab?.url ?? '')
}, [activeTab?.url, activeTab?.id])
```

- 用户打字时不会被服务端推送"刷掉"；
- 切标签或页面导航完成后自动同步；
- 提交时把原始字符串丢给主进程，**URL 归一化（裸域名补 https、关键词转搜索）在主进程做**，
  桌面端和 Agent 走同一套规则。

## 6. 样式体系

`styles/app.css` 一个文件，约 900 行，没有 CSS-in-JS、没有 Tailwind。

- **CSS 变量**集中在 `:root`（背景、边框、文字、强调色、圆角、阴影），
  想换主题只改这一块；
- 命名用 `.block-element` + `.is-state`（`.tab.is-active`、`.status-pill.is-tools`）；
- 滚动条、`::placeholder`、数字输入框箭头等都做了暗色适配；
- 动效只有两处：`spin`（加载圈）和 `pulse`（输入中的三个点），刻意克制。

## 7. 性能与已知取舍

| 现状 | 影响 | 如果要优化 |
| --- | --- | --- |
| 整条消息列表随每个 delta 重建数组 | 消息很多时（>200 条）滚动略卡 | 用 `useSyncExternalStore` 细粒度订阅单条消息，或虚拟列表 |
| 所有 webview 常驻 | 标签多了内存上涨 | 加"睡眠标签"：非活跃超过 N 分钟销毁，切回时重建 |
| 无 markdown 渲染 | 模型输出代码块/表格时是纯文本 | 引入 `react-markdown` + 语法高亮，替换 `renderRichText` |
| 无骨架屏 | 首次加载是空白 + "正在启动…" | `App.tsx` 里在 `ready` 前渲染三栏骨架 |
