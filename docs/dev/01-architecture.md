# 01 · 架构总览

## 1. 这是什么

一个桌面版"浏览器智能体"：左边是会话，中间是聊天，右边是一个**可以被大模型通过工具操控**的内嵌浏览器。
用户说"帮我打开百度搜一下 X 并总结"，模型就会调用 `browser_open_tab` / `browser_snapshot` / `browser_read` 等工具，
在右侧浏览器里真的把这件事做完。

关键约束（写代码时要一直记得）：

1. 智能体**只能**操作右侧浏览器，不能执行 shell、不能读写本地文件、不能操作用户界面。
2. 模型密钥**只在主进程**，渲染进程（网页环境）拿不到。
3. 浏览器实现是可替换的：`webview` 和 `WebContentsView` 共用同一套上层逻辑。

## 2. 技术栈

| 层 | 选型 | 版本 | 说明 |
| --- | --- | --- | --- |
| 运行时 | Electron | **41.2.0** | 要求 Node ≥ 22 |
| 构建 | electron-vite | 6.0.0 | 一条命令产出 main / preload / renderer 三份包 |
| 构建 | Vite | 7.3.8 | 渲染进程 dev server + HMR |
| 语言 | TypeScript | 5.9.3 | `strict` + `noUnusedLocals` + `noUnusedParameters` |
| UI | React | 19.3.1 | 无 UI 组件库，纯 CSS |
| 状态 | zustand | 5.1.0 | 只做"主进程状态的镜像 + 少量本地 UI 状态" |
| 打包 | electron-builder | 26.18.0 | NSIS 安装包 |
| 依赖管理 | pnpm | 12.x | 仓库根有 `pnpm-workspace.yaml`（只用来声明允许执行的 build script） |

> 没有任何运行时 `dependencies`——所有第三方包都被打进 `out/`，`package.json` 的 `dependencies` 是空的。
> 好处是安装包更小、asar 里没有 `node_modules`；代价是主进程不能 `import` 未打包的第三方模块。

## 3. 进程模型

Electron 有三个执行环境，本项目的职责划分非常明确：

| 进程 | 代码位置 | 负责 | 明确不负责 |
| --- | --- | --- | --- |
| **主进程** (Node) | `src/main/**` | 窗口、Agent 循环、LLM HTTP、浏览器后端、持久化、IPC 路由 | 任何 UI 渲染 |
| **preload** (隔离上下文) | `src/preload/index.ts` | 只做一件事：把收窄后的 API 挂到 `window.api` | 业务逻辑、网络请求 |
| **渲染进程** (Chromium) | `src/renderer/src/**` | React 界面、`<webview>` 宿主、把用户操作转成 IPC | 读写磁盘、调用模型、直接控制别的网页 |
| **guest**（每个标签页） | 运行在 webview/WCV 里 | 加载用户要访问的网站 | 访问 Node、访问我们的 IPC |

```
┌──────────────────────── main (Node) ────────────────────────┐
│  Application (组合根)                                        │
│   ├─ SettingsStore      settings.json                        │
│   ├─ SessionStore       sessions/<id>.json                   │
│   ├─ DownloadService    系统"下载"目录 + 下载图标/浮层      │
│   ├─ UpdateService      update.json + GitHub Release 检查     │
│   ├─ BrowserService ──► IBrowserBackend ──► WebviewBackend   │
│   │                                    └─► WebContentsView   │
│   ├─ ToolRegistry ◄── BrowserToolkit（21 个工具）             │
│   └─ AgentRunner ──► OpenAiCompatibleClient (fetch + SSE)    │
└───────────────▲──────────────────────────┬──────────────────┘
                │ IPC (typed channels)     │ webContents.executeJavaScript
┌───────────────┴───────────┐   ┌──────────▼──────────────────┐
│ renderer (React + zustand)│   │ guest 页面（baidu.com 等）   │
│ 左侧会话 / 中间对话 / 右侧浏览器 │   │ 被注入 snapshot/click 脚本   │
└───────────────────────────┘   └─────────────────────────────┘
```

## 4. 目录结构

```
src/
├── shared/                     # 三层共享，禁止 import electron / node
│   ├── types.ts                # 领域模型 + RendererApi 契约
│   ├── channels.ts             # IPC 通道名唯一来源
│   └── defaults.ts             # 默认设置、单轮预算、12000 字上限
├── main/
│   ├── index.ts                # 组合根 Application：new 出所有对象、串起来
│   ├── security.ts             # 全进程加固（webview 清洗、外壳禁止导航）
│   ├── window/MainWindow.ts    # 建窗口、加载 renderer、外链交给系统浏览器
│   ├── config/
│   │   ├── SettingsStore.ts    # settings.json 读写
│   │   ├── profilePaths.ts     # userData 下的目录约定（sessions/、web_cache/）
│   │   └── cdp.ts              # 9333 调试端口开关
│   ├── sessions/SessionStore.ts# 会话内存索引 + 400ms 防抖落盘（一会话一文件）
│   ├── downloads/DownloadService.ts # 下载跟踪：will-download → 下载图标/浮层
│   ├── update/                 # 版本检查：GitHub Release API + SemVer + 更新包下载
│   │   ├── UpdateService.ts    # 状态机：available / ignored / later / downloading
│   │   ├── github.ts           # /releases/latest 请求 + 按平台挑安装包
│   │   └── version.ts          # 手写 SemVer 比较（无第三方依赖）
│   ├── llm/
│   │   ├── types.ts            # OpenAI wire 类型
│   │   └── OpenAiCompatibleClient.ts # SSE 流式 + tool_calls 重组 + abort + probe
│   ├── browser/
│   │   ├── IBrowserBackend.ts  # 浏览器后端契约
│   │   ├── BaseBrowserBackend.ts # 模板方法：标签簿记/导航/事件/自动化
│   │   ├── BrowserBackendFactory.ts # 注册表 + 工厂
│   │   ├── BrowserService.ts   # 门面：对 UI 和 Agent 暴露同一套方法
│   │   ├── PageAutomation.ts   # 在某个 guest 里执行页面脚本
│   │   ├── pageScripts.ts      # 注入页面的 5 个自包含函数
│   │   └── backends/
│   │       ├── WebviewBackend.ts
│   │       └── WebContentsViewBackend.ts
│   ├── agent/
│   │   ├── systemPrompt.ts     # 系统提示词 + 实时浏览器上下文
│   │   ├── AgentRunner.ts      # 对话循环
│   │   └── tools/
│   │       ├── ToolRegistry.ts # 注册表 + defineTool
│   │       ├── BrowserToolkit.ts # 21 个工具的实现
│   │       └── args.ts         # 宽松参数读取
│   ├── ipc/registerIpcHandlers.ts # 通道 → 方法，带发送方校验
│   └── util/                   # ids / urls / JsonFileStore
├── preload/index.ts            # contextBridge -> window.api（显式枚举）
└── renderer/
    ├── index.html              # 含 CSP meta
    └── src/
        ├── main.tsx / App.tsx
        ├── env.d.ts            # window.api 的全局类型
        ├── store/appStore.ts   # zustand
        ├── components/
        │   ├── Sidebar.tsx / ChatPanel.tsx / Composer.tsx
        │   ├── MessageItem.tsx / ToolCallBlock.tsx / SettingsDialog.tsx
        │   ├── UpdateDialog.tsx  # 新版本提示：下载 / 以后再说 / 不再提示
        │   ├── BrowserPanel.tsx
        │   └── browser/{TabStrip,BrowserToolbar,WebviewHost,StatusBar}.tsx
        ├── utils/format.ts
        └── styles/app.css      # 单文件、CSS 变量、无 CSS-in-JS
```

## 5. 依赖方向

```
renderer ──(window.api)──► preload ──(ipcRenderer.invoke)──► ipc handlers
                                                               │
                                                               ▼
                                                    AgentRunner / BrowserService
                                                               │
                                            ┌──────────────────┴───────────────┐
                                            ▼                                  ▼
                                  OpenAiCompatibleClient                IBrowserBackend
                                                                             │
                                                                    Webview / WCV 实现
```

规则：

- **`shared/` 谁都能用，但它不能依赖 Electron 或 Node**（它会被打进渲染进程）。
- **主进程内部只允许"向下依赖"**：`ipc` → `agent/tools` → `browser`/`llm` → `util`。
  反向依赖用一个"回调注入"解决（例如 `AgentRunner` 通过构造函数拿 `emit`，而不是去 import 窗口）。
- **渲染进程不知道浏览器实现**：它只消费 `BrowserState`，不知道背后是 webview 还是原生视图。

## 6. 启动时序

`src/main/index.ts` 的 `Application.start()`：

```ts
app.setAppUserModelId(...)          // Windows 任务栏分组
applySecurityPolicies()             // 注册 web-contents-created 加固（先于任何 webview）
await app.whenReady()

const window = mainWindow.create()  // 建窗口 + loadURL(dev server) / loadFile(out/renderer)
await settings.load()               // userData/settings.json
await sessions.load()               // userData/sessions/<id>.json（旧 sessions.json 自动拆分）
await browser.start(window)         // 创建后端 + 立即开一个首页标签
downloads.attach(session.fromPartition(BROWSER_PARTITION))  // 监听页面下载
browser.subscribe(state => send(IPC.browser.state, state))
downloads.subscribe(items => send(IPC.downloads.changed, items))
registerIpcHandlers({ ... })        // 之后再注册 IPC，避免渲染进程过早调用
```

渲染进程侧：`App.tsx` 挂载后调用 `store.init()`，一次性拉取 `settings / sessions / browserState / backends / appInfo`，
然后订阅 `chat:event` 与 `browser:state` 两个推送通道。若一个会话都没有，会自动创建一个。

> 注意顺序：`browser.start()` 会 `createTab(homeUrl)` 并 emit 状态。此时渲染进程可能还没订阅，
> 所以渲染进程在 `init()` 里主动 `browser.getState()` 拉一次，不会漏。

## 7. 一次对话的完整链路

以"打开 example.com 读一下"为例：

1. `Composer` 回车 → `store.send(text)` → `window.api.chat.send(sessionId, text)`（渲染进程只负责转发）。
2. 主进程 `chat:send` handler → `AgentRunner.send()`，**立即返回**（不阻塞 IPC），后续全部通过事件推送。
3. `AgentRunner` 把 user 消息写进 `SessionStore` 并 emit `{type:'message'}`；顺带生成会话标题。
4. 进入循环：拼 messages（system + 历史）→ `OpenAiCompatibleClient.streamChat()`。
   - SSE 里的文本增量 → emit `{type:'delta'}` → 气泡逐字出现。
   - 流结束后拿到 `toolCalls`，emit 完整 assistant 消息（含 tool_calls）。
5. 对每个 tool call：`ToolRegistry.invoke(name, args)` → `BrowserToolkit` → `BrowserService` → `IBrowserBackend`。
   - 例如 `browser_open_tab` → `backend.createTab(url)` → 渲染进程挂 `<webview>` → `dom-ready` 回传 guest id →
     `BrowserService.attachGuest()` 把 `webContents` 绑到标签上 → 等加载完成 → 返回标题与 URL。
6. 工具结果作为 `role:'tool'` 消息写回会话并 emit；循环继续，把结果喂给模型。
7. 模型不再要工具 → 结束循环 → emit `{type:'done'}` → store 关掉 streaming、刷新会话列表。
8. `SessionStore` 在 400ms 防抖后落盘 `sessions/<id>.json`（只写变化的会话），并在 `done` 时主动 `flush()`。

## 8. 核心对象职责表

| 对象 | 一句话职责 | 关键方法 |
| --- | --- | --- |
| `Application` | 组合根，唯一的"new"聚集地 | `start()` / `shutdown()` |
| `SettingsStore` | 读写 `settings.json`，内存缓存 | `load/get/save` |
| `SessionStore` | 会话与消息的唯一真相，防抖落盘 | `appendMessage/ensureTitle/flush` |
| `DownloadService` | 跟踪页面下载，自动保存并推送给下载图标/浮层 | `attach/cancel/saveAs/openFolder/dismiss/open` |
| `BrowserService` | 浏览器门面，向 UI/Agent 提供同一套 API | `handleCommand/openTab/snapshot/clickRef…` |
| `IBrowserBackend` | 后端契约（UI 和 Agent 只认它） | `createTab/navigate/getAutomation` |
| `BaseBrowserBackend` | 与实现无关的 90% 逻辑 | `wireEvents/syncFromWebContents` |
| `PageAutomation` | 在一个 guest 上跑页面脚本 | `snapshot/click/type/scroll/read` |
| `ToolRegistry` | 工具注册与调度，兜住所有异常 | `register/definitions/invoke` |
| `BrowserToolkit` | 21 个工具的参数校验与结果格式化 | `tools()` |
| `AgentRunner` | 对话循环、消息映射、中止与错误处理 | `send/abort` |
| `OpenAiCompatibleClient` | HTTP + SSE + tool_calls 重组 | `streamChat/probe` |

## 9. 设计原则（写新代码时请遵守）

1. **先问"这是谁的状态"**：会话和浏览器的真相在主进程；渲染进程只保存镜像，永远不要反向"猜测"。
2. **新能力先加接口再加实现**：想加一种浏览器？加类 + 注册，不要改 `BrowserService` 的调用点。
3. **能靠类型约束的不要靠注释**：跨进程一律走 `shared/types.ts` 的契约。
4. **错误要变成消息，不要变成崩溃**：工具异常在 `ToolRegistry.invoke` 里被转成 `isError` 的文本结果返回给模型，
   模型自己会纠正——这比抛异常中断对话有效得多。
5. **UI 不写业务规则**：例如"没标签页就先建一个"这种判断在 `BrowserService` 里，不在组件里。
