# 02 · 进程通信与数据层

## 1. 三条通信路径

| 路径 | 机制 | 用途 |
| --- | --- | --- |
| 请求/响应 | `ipcRenderer.invoke` ↔ `ipcMain.handle` | 渲染进程要主进程干活并拿回结果（读设置、发消息、执行浏览器命令） |
| 单向推送 | `webContents.send` ↔ `ipcRenderer.on` | 主进程主动推进度（流式文字、工具消息、浏览器状态） |
| 单向命令 | `ipcRenderer.send` ↔ `ipcMain.on` | 高频、不需要回执（`browser:attach`、`browser:bounds`） |

**没有任何一条通道是双向共享内存**：渲染进程改不了主进程的对象，只能发请求。

## 2. 通道全表

定义在 `src/shared/channels.ts`，是唯一来源，主/预/渲染三层都从这里取名字。

### 2.1 请求 / 响应（`invoke`）

| 通道 | 入参 | 返回 | Handler 位置 |
| --- | --- | --- | --- |
| `app:info` | — | `AppInfo`（版本、Electron 版本、平台、配置路径、CDP 端口） | `registerIpcHandlers` |
| `app:open-external` | `url` | `void` | 只允许 `http(s)`，交给系统浏览器 |
| `settings:get` | — | `AppSettings` | `SettingsStore.get()` |
| `settings:save` | `AppSettings` | `AppSettings` | 落盘；**后端类型变了会触发 `browser.restart()`** |
| `settings:probe-llm` | `LlmSettings` | `LlmProbeResult` | 用临时 client 打一次 `ping` |
| `sessions:list` | — | `SessionSummary[]` | `SessionStore.list()` |
| `sessions:get` | `id` | `Session \| null` | 含全部消息 |
| `sessions:create` | — | `Session` | 新会话 |
| `sessions:remove` | `id` | `void` | 删除 |
| `sessions:rename` | `id, title` | `void` | 手动改名（自动命名走 `ensureTitle`） |
| `chat:send` | `sessionId, text` | `void`（立即返回） | `AgentRunner.send()`，结果走事件流 |
| `chat:abort` | `sessionId` | `void` | 触发 `AbortController` |
| `browser:get-state` | — | `BrowserState` | 渲染进程初始化时拉一次 |
| `browser:available-backends` | — | `BackendOption[]` | 设置面板的下拉项 |
| `browser:command` | `BrowserCommand` | `void` | 地址栏/标签栏/前进后退等 UI 动作 |

### 2.2 单向事件（`send`）

| 通道 | 方向 | 载荷 | 说明 |
| --- | --- | --- | --- |
| `browser:attach` | 渲染 → 主 | `tabId, guestId` | `<webview>` 挂载完成后回传自己的 `webContents.id` |
| `browser:bounds` | 渲染 → 主 | `Rect` | 浏览器面板视口矩形，供原生后端定位 |
| `browser:state` | 主 → 渲染 | `BrowserState` | 任何标签变化都会推一次完整快照 |
| `chat:event` | 主 → 渲染 | `ChatStreamEvent` | 见 2.3 |

### 2.3 `ChatStreamEvent` 的六种消息

```ts
{ type: 'message',       sessionId, message }   // 新增或整体替换一条消息（按 id upsert）
{ type: 'delta',         sessionId, messageId, text } // 追加到某条 assistant 消息
{ type: 'status',        sessionId, status }    // { phase: idle|thinking|tools, text }
{ type: 'session-title', sessionId, title }     // 自动改名
{ type: 'error',         sessionId, error }     // 请求失败
{ type: 'done',          sessionId }            // 本轮结束（无论成功、失败还是中止）
```

**为什么既有 `message` 又有 `delta`？**
流式文字用 `delta` 逐字追加，避免每个 token 都重发整条消息；
但工具调用、工具结果、最终正文都必须是"确定的完整快照"，用 `message` 整条替换，正确处理时序竞争。

## 3. 安全边界

`registerIpcHandlers` 里每个 handler 都先过一道校验：

```ts
const trusted = (event) => {
  const window = getWindow()
  return !!window && !window.isDestroyed() && event.sender.id === window.webContents.id
}
```

- 只有**主窗口的渲染进程**能调用任何通道。
- `<webview>` 里的页面即使能执行 JS，也没有 `window.api`（preload 只注入主窗口），调不到任何通道。
- `app:open-external` 只接受 `http(s)`，避免 `file://` 或自定义协议被滥用。
- 事件通道（`browser:attach/bounds`）同样校验发送方。

## 4. preload 暴露面

`src/preload/index.ts` 用 `contextBridge.exposeInMainWorld('api', api)`，`api` 的结构由 `shared/types.ts` 的
`RendererApi` 接口约束，编译期就能发现"渲染进程调了不存在的方法"。

```ts
window.api.app.info()
window.api.settings.save(next)
window.api.chat.send(sessionId, text)
window.api.chat.onEvent(cb)        // 返回取消订阅函数
window.api.browser.onState(cb)
window.api.browser.command({ type: 'reload' })
window.api.browser.attach(tabId, guestId)   // 由 WebviewHost 内部调用
```

约定：
- **每个方法都要有明确的参数类型**，不要传对象"万能包"。
- 订阅方法必须返回 `unsubscribe`，避免组件卸载后泄漏监听。
- 不要在 preload 里做业务判断（比如"没标签就建一个"），那属于主进程。

## 5. 数据模型

定义在 `src/shared/types.ts`，主进程与渲染进程共用同一份。

```ts
Session      { id, title, createdAt, updatedAt, messages: ChatMessage[] }
ChatMessage  { id, role, content, toolCalls?, toolCallId?, toolName?, createdAt, error? }
BrowserTabInfo { id, url, title, faviconUrl, loading, canGoBack, canGoForward, ready, error }
BrowserState { backend, tabs, activeTabId, statusText }
```

几个容易忽略的约定：

| 字段 | 约定 |
| --- | --- |
| `ChatMessage.role === 'tool'` | 不单独渲染成气泡，而是按 `toolCallId` 配对到 assistant 的 tool_calls 卡片上 |
| `ChatMessage.error` | 用于标记"这条是失败/中止提示"，`buildMessages()` 会跳过空的失败消息，避免污染上下文 |
| `BrowserTabInfo.ready` | `webContents` 已绑定才算 true；webview 后端在 `dom-ready` 之后才为 true |
| `BrowserState.statusText` | 鼠标悬停链接时的 URL（来自 `update-target-url`），显示在浏览器状态栏 |

## 6. 持久化

所有数据都在 Electron 的 `userData` 目录（设置面板里会显示完整路径）：

| 文件 | 内容 | 写入时机 |
| --- | --- | --- |
| `settings.json` | `{ llm: {...}, browser: {...} }` | 用户点"保存"时 |
| `settings.json.bak` | 同上，上一份的快照 | 每次保存后紧接着复制 |
| `sessions.json` | `{ sessions: Session[] }` | 任何消息变更后 **400ms 防抖**，以及每轮对话结束时 `flush()` |

> **目录名**：`%APPDATA%\BrowserPilot`。目录名来自 `app.getName()`，而 Electron 优先读
> `package.json` 的 `productName`（`BrowserPilot`），所以开发态与安装版是**同一个 profile**
> ——这点常被误判成"重装后配置丢了"。启动日志会打印真实路径，排查时以它为准：
>
> ```
> [config] userData = C:\Users\<you>\AppData\Roaming\BrowserPilot
> [config] settings = C:\Users\<you>\AppData\Roaming\BrowserPilot\settings.json
> ```
>
> **项目改名的迁移**：更早的版本项目名为 `my-agent-app`，目录是 `%APPDATA%\my-agent-app`。
> 首次启动新版本时，`configureUserData()` 会把旧目录里的 `settings.json`、
> `settings.json.bak`、`sessions.json` 复制过来（目标已存在则不覆盖），并打日志：
>
> ```
> [config] 已从旧 profile 迁移：settings.json, settings.json.bak, sessions.json
> ```
>
> 只迁这三样，不迁 Chromium 缓存（`Partitions/` 里的 webview 登录态等）——搬整个 profile 风险更大。

### 6.1 配置丢失与恢复

- **卸载/重装不会删配置**：NSIS 配置为 `deleteAppDataOnUninstall: false`（实测：静默安装 → 静默卸载后
  `settings.json` 仍在）。
- **每次保存都会留一份 `.bak`**；启动时若 `settings.json` 不见了而 `.bak` 还在，会用备份自动还原，
  并在日志里打一条 `[settings] settings.json 缺失，已从 ... 还原`。
- 想彻底重置：删掉 `settings.json` **和** `settings.json.bak`（以及 `sessions.json`）。
- 想换一个干净 profile 做实验（自动化、多实例），不要删真实目录，用环境变量：

  ```powershell
  $env:MY_AGENT_USER_DATA = "$env:TEMP\bp-profile-test"
  node_modules\electron\dist\electron.exe .
  ```

### 6.1 `JsonFileStore`

`src/main/util/JsonFileStore.ts` 解决三个问题：

1. **原子写**：先写 `xxx.tmp` 再 `rename`，断电不会留下半个 JSON。
2. **容错读**：文件不存在 / JSON 损坏 → 返回默认值，而不是让应用起不来。
3. **深合并**：老版本 `settings.json` 缺少新字段（例如后来加的 `browser.homeUrl`）时，自动补默认值。

```ts
const store = new JsonFileStore<AppSettings>(filePath, DEFAULT_SETTINGS)
const settings = await store.read()   // 深合并默认值
await store.write(next)               // tmp + rename
```

### 6.2 `SessionStore` 为什么防抖

流式对话里 `appendMessage` 会随每个工具调用发生，但**不会**每个 token 都调用（delta 只在内存里累加，
流结束后才 append 一次完整消息）。真正的高频点是"一次对话 10 个工具调用"，防抖把 10 次写盘压成 1 次。

`flush()` 在 `AgentRunner` 的 `finally` 里被调用，保证"用户看到 done 时数据已经落盘"。

## 7. 状态同步模型

**唯一真相在主进程**，渲染进程是只读镜像：

```
用户操作 ──► window.api.* ──► 主进程改状态 ──► 推事件 ──► zustand set() ──► React 重渲染
```

由此带来的两条规则：

1. **不要在渲染进程里"乐观更新"业务状态**。例如用户发消息后不要自己 push 一条 user 消息，
   等主进程 emit `{type:'message'}`（实测延迟 < 5ms，观感一致）。
2. **浏览器状态整包推送**。`BrowserState` 很小（每标签 < 10 个字段），整包推送比做 diff 更简单也更不容易出错。

唯一在渲染进程里维护的本地状态是：地址栏输入草稿、输入框文字、弹窗开关、卡片展开状态。

## 8. 新增一个 IPC 接口的步骤

1. `shared/channels.ts` 加通道名。
2. `shared/types.ts` 加请求/响应类型，并在 `RendererApi` 里声明方法。
3. `src/main/ipc/registerIpcHandlers.ts` 加 `handle(...)`/`ipcMain.on(...)`，记得走 `trusted()`。
4. `src/preload/index.ts` 实现转发。
5. 渲染进程直接 `window.api.xxx()`，无需改类型声明（`env.d.ts` 已经从 `RendererApi` 取类型）。

> 事件类（主 → 渲染）同理：`channels.ts` 加名字，`preload` 里用 `subscribe()` 包装，渲染进程 `onXxx(cb)`。
