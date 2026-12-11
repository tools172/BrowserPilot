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
| `app:info` | — | `AppInfo`（版本、Electron 版本、平台、配置路径、会话目录、网页缓存目录、CDP 端口） | `registerIpcHandlers` |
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
| `browser:choose-file` | `tabId?` | `ChooseFileResult` | 为等待中的文件选择框弹应用自己的对话框并附加 |
| `browser:cancel-file-chooser` | `tabId?` | `void` | 取消等待中的文件选择框 |
| `downloads:list` | — | `DownloadInfo[]` | 当前下载列表（初始化时拉一次） |
| `downloads:cancel` | `id` | `void` | 取消进行中的下载 |
| `downloads:resume` | `id` | `void` | 断点续传（仅 `canResume` 的中断项） |
| `downloads:open` | `id` | `void` | 用系统默认程序打开已完成的文件 |
| `downloads:show-in-folder` | `id` | `void` | 在资源管理器中定位文件 |
| `downloads:save-as` | `id` | `void` | 弹保存对话框，把已完成文件另存一份 |
| `downloads:open-folder` | — | `void` | 打开系统"下载"文件夹 |
| `downloads:dismiss` | `id` | `void` | 从下载列表移除（取消项几秒后自动移除） |
| `update:get-state` | — | `UpdateState` | 渲染进程初始化时拉一次，之后靠 `update:state` 事件 |
| `update:check` | — | `UpdateState` | 手动检查（开发态也有效；失败原因在 `state.error`，不弹窗打扰） |
| `update:download` | — | `UpdateState` | 用浏览器分区下载当前平台安装包（`session.downloadURL`），完成后进入 `verifying` 校验 MD5 |
| `update:cancel-download` | — | `void` | 取消进行中的更新下载 |
| `update:later` | — | `void` | 「以后再说」：本次运行不再提示，下次启动重新检查 |
| `update:ignore` | — | `void` | 「不再提示」：把版本写进 `update.json`，更高版本仍会提示 |
| `update:reset-ignore` | — | `void` | 清空忽略记录，恢复提醒（设置面板） |
| `update:open-release` | — | `void` | 系统浏览器打开 GitHub Release 页 |
| `update:install` | — | `void` | 安装前再校验一次 MD5，通过后交给系统启动安装程序 |

### 2.2 单向事件（`send`）

| 通道 | 方向 | 载荷 | 说明 |
| --- | --- | --- | --- |
| `browser:attach` | 渲染 → 主 | `tabId, guestId` | `<webview>` 挂载完成后回传自己的 `webContents.id` |
| `browser:bounds` | 渲染 → 主 | `Rect` | 浏览器面板视口矩形，供原生后端定位 |
| `browser:state` | 主 → 渲染 | `BrowserState` | 任何标签变化都会推一次完整快照 |
| `downloads:changed` | 主 → 渲染 | `DownloadInfo[]` | 下载开始/进度/完成/移除时推完整列表（进度已按 120ms 合并） |
| `update:state` | 主 → 渲染 | `UpdateState` | 检查/下载/忽略状态变化时推完整快照 |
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
window.api.browser.chooseFile(tabId)       // 文件选择框横幅的"选择文件…"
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
BrowserState { backend, tabs, activeTabId, statusText, fileChooser }
FileChooserInfo { tabId, accept, multiple, fillable, openedAt }
UpdateState  { status, currentVersion, latestVersion, update, download, error, checkedAt, ignoredVersion, autoCheckEnabled }
UpdateInfo   { version, tag, releaseUrl, publishedAt, notes, asset }
UpdateAsset  { name, url, size }
UpdateDownload { filename, path, receivedBytes, totalBytes, startedAt, error, md5 }
```

`UpdateState.status` 是更新提示的唯一开关：
`idle → checking → available / up-to-date / ignored / error`，下载时经过
`downloading → verifying（算 MD5）→ downloaded`。`ignored` 表示已经发现新版本但用户选了
「不再提示」（这一版本），`later` 表示「以后再说」（仅本次运行）。
渲染进程不自己判断"该不该弹"，只按状态渲染。

几个容易忽略的约定：

| 字段 | 约定 |
| --- | --- |
| `ChatMessage.role === 'tool'` | 不单独渲染成气泡，而是按 `toolCallId` 配对到 assistant 的 tool_calls 卡片上 |
| `ChatMessage.error` | 用于标记"这条是失败/中止提示"，`buildMessages()` 会跳过空的失败消息，避免污染上下文 |
| `BrowserTabInfo.ready` | `webContents` 已绑定才算 true；webview 后端在 `dom-ready` 之后才为 true |
| `BrowserState.fileChooser` | 当前前台标签是否有一个被拦截、等待文件的 chooser；`fillable=false` 表示页面用了 File System Access API，应用无法代填 |
| `BrowserState.statusText` | 鼠标悬停链接时的 URL（来自 `update-target-url`），显示在浏览器状态栏 |

## 6. 持久化

所有数据都在 Electron 的 `userData` 目录（设置面板里会显示完整路径），并按用途分成子目录：

```
%APPDATA%\BrowserPilot\                  # userData（开发态与安装版同一个 profile）
├─ settings.json / settings.json.bak     # 模型与浏览器配置
├─ update.json                           # 更新提醒：忽略的版本、上次检查时间、已下载安装包（MD5）
├─ sessions\                             # 会话数据：一个会话一个文件
│  └─ s_<uuid>.json                      # 内容就是一个 Session
└─ web_cache\                            # 网页侧 Chromium 数据（Electron sessionData）
   ├─ Cache\ / Code Cache\ / GPUCache\
   ├─ Network\                           # Cookie、网络状态
   ├─ Local Storage\ / Session Storage\
   └─ Partitions\agent-browser\          # 内嵌浏览器的持久化分区
```

| 路径 | 内容 | 写入时机 |
| --- | --- | --- |
| `settings.json` | `{ llm: {...}, browser: {...}, agent: {...} }` | 用户点"保存"时 |
| `settings.json.bak` | 同上，上一份的快照 | 每次保存后紧接着复制 |
| `update.json` | `{ ignoredVersion, lastCheckedAt, installer }` | 用户点「不再提示」、每次检查完成、安装包下载完成并算出 MD5 后 |
| `sessions\<id>.json` | 单个 `Session`（含全部消息） | 任何消息变更后 **400ms 防抖**（只写变化的会话），以及每轮对话结束 / 退出时 `flush()` |
| `web_cache\` | HTTP 缓存、Cookie、localStorage 等 | 由 Chromium 自己管理；设置面板的"清空缓存/Cookie"走 `session.clearCache()` 等 API |

`web_cache` 就是 Electron 的 **`sessionData`** 目录：`configureUserData()` 调用
`app.setPath('sessionData', join(userData, 'web_cache'))`，把网页侧数据从 profile 根收进独立子目录。
这一步**必须在 `app.ready` 之前**完成（`src/main/index.ts` 的模块顶层），否则 Chromium 已经按默认位置
初始化过了。`webview` / `WebContentsView` 共用的分区仍是 `persist:agent-browser`，只是它的落点变成了
`web_cache\Partitions\agent-browser\`。

> **目录名**：`%APPDATA%\BrowserPilot`。目录名来自 `app.getName()`，而 Electron 优先读
> `package.json` 的 `productName`（`BrowserPilot`），所以开发态与安装版是**同一个 profile**
> ——这点常被误判成"重装后配置丢了"。启动日志会打印真实路径，排查时以它为准：
>
> ```
> [config] userData = C:\Users\<you>\AppData\Roaming\BrowserPilot
> [config] settings = C:\Users\<you>\AppData\Roaming\BrowserPilot\settings.json
> [config] sessions = C:\Users\<you>\AppData\Roaming\BrowserPilot\sessions
> [config] web cache = C:\Users\<you>\AppData\Roaming\BrowserPilot\web_cache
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
> **旧会话文件的拆分**：老版本把全部会话写在一个 `sessions.json` 里。`SessionStore.load()` 发现
> `<userData>\sessions.json` 就把它拆成 `sessions\<id>.json`，原文件改名为 `sessions.json.bak` 留底：
>
> ```
> [sessions] 已把 sessions.json 拆成 3 个文件（目录 ...\BrowserPilot\sessions）
> ```
>
> 只迁配置与会话，**不迁 Chromium 缓存**：旧版本留在 profile 根上的 `Partitions\`、`Cache\` 等目录
> 不会被搬进 `web_cache\`，升级后网站登录态需要重新登录一次（旧目录可以直接删）。

### 6.1 配置丢失与恢复

- **卸载/重装不会删配置**：NSIS 配置为 `deleteAppDataOnUninstall: false`（实测：静默安装 → 静默卸载后
  `settings.json` 仍在）。
- **每次保存都会留一份 `.bak`**；启动时若 `settings.json` 不见了而 `.bak` 还在，会用备份自动还原，
  并在日志里打一条 `[settings] settings.json 缺失，已从 ... 还原`。
- 想彻底重置：删掉 `settings.json` **和** `settings.json.bak`（以及 `sessions\` 与 `web_cache\`）。
- 想换一个干净 profile 做实验（自动化、多实例），不要删真实目录，用环境变量：

  ```powershell
  $env:MY_AGENT_USER_DATA = "$env:TEMP\bp-profile-test"
  node_modules\electron\dist\electron.exe .
  ```

  `MY_AGENT_USER_DATA` 同时改变 `sessions\`、`web_cache\` 的落点（都在这一个临时目录下）。

### 6.2 `JsonFileStore`

`src/main/util/JsonFileStore.ts` 解决三个问题（`settings.json` 与 `update.json` 在用；会话已改为一会话一文件，见 6.3）：

1. **原子写**：先写 `xxx.tmp` 再 `rename`，断电不会留下半个 JSON。
2. **容错读**：文件不存在 / JSON 损坏 → 返回默认值，而不是让应用起不来。
3. **深合并**：老版本 `settings.json` 缺少新字段（例如后来加的 `browser.homeUrl`）时，自动补默认值。

```ts
const store = new JsonFileStore<AppSettings>(filePath, DEFAULT_SETTINGS)
const settings = await store.read()   // 深合并默认值
await store.write(next)               // tmp + rename
```

### 6.3 `SessionStore` 为什么防抖

流式对话里 `appendMessage` 会随每个工具调用发生，但**不会**每个 token 都调用（delta 只在内存里累加，
流结束后才 append 一次完整消息）。真正的高频点是"一次对话 10 个工具调用"。

现在一个会话一个文件，`SessionStore` 维护 `dirty` / `removed` 两个集合：一次防抖窗口内只重写
**变化过的会话**，而不是整个 `sessions.json`；删除会话时对应的文件也在同一个窗口里删掉。
写文件同样先写 `<id>.json.tmp` 再 `rename`，崩溃不会留下半个 JSON。

`flush()` 在 `AgentRunner` 的 `finally` 里被调用，保证"用户看到 done 时数据已经落盘"。

### 6.4 `update.json` 与更新检查

`UpdateService`（`src/main/update/UpdateService.ts`）是版本检查与下载的状态机，`update.json` 存三件事：

```json
{
  "ignoredVersion": "0.2.0",
  "lastCheckedAt": 1796965860309,
  "installer": {
    "version": "0.2.0",
    "path": "C:\\Users\\you\\Downloads\\BrowserPilot-0.2.1-windows-x64-setup.exe",
    "filename": "BrowserPilot-0.2.1-windows-x64-setup.exe",
    "size": 106303430,
    "md5": "cdf12f1f0b485a98490ae23dce08d4b9",
    "downloadedAt": 1796967698805
  }
}
```

- **为什么不放进 `settings.json`**：设置由渲染进程编辑、用户点「保存」时整体回写；而更新提示的忽略动作
  发生在启动阶段、由主进程直接写入。两者写同一个文件会互相覆盖，所以单独一个文件、单独一个 Store。
- **检查来源**：`https://api.github.com/repos/tools172/BrowserPilot/releases/latest`
  （`src/main/update/github.ts`）。用 Electron `net.fetch` 走 Chromium 网络栈，跟随系统代理/证书。
  返回的 `tag_name` 就是版本号，`assets` 里按平台/架构挑安装包（Windows `.exe`、macOS `.dmg`、Linux `.AppImage`）。
- **不阻塞启动**：`Application.start()` 在窗口创建并注册 IPC 后才 `void updates.startupCheck()`；
  该方法先读本地 `update.json`，再用 `setTimeout` 延后 1.2s 发请求，结果通过 `update:state` 推给渲染进程。
- **版本比较**：`src/main/update/version.ts` 手写 SemVer 比较（含 `v` 前缀、缺省段、预发布版本），
  不引入 `semver` 依赖；解析失败时返回"相同"，不会把坏 tag 当新版本弹窗。
- **下载与校验**：复用浏览器分区（`persist:agent-browser`）的 `session.downloadURL()`，因此进度、保存目录、
  取消/续传都沿用 `DownloadService`。下载完成的 `done` 事件里进入 `verifying`：流式计算文件 MD5，
  通过后写入 `installer` 并把状态改成 `downloaded`；出错则删文件、清记录、回到 `available`。
- **避免重复下载**：启动检查发现新版本时，如果 `installer.version` 与最新版本一致，会先校验文件是否
  存在、大小与 MD5 是否一致；通过就直接恢复成 `downloaded`（弹「立即安装 / 取消」），不再发下载请求。
  文件缺失、被移动或被改动时删掉缓存并回到 `available`，用户再次下载即可。
- **安装**：`update:install` 会**再校验一次 MD5**（防止下载后被替换/损坏），通过后 `shell.openPath`
  启动安装程序；校验失败会删文件、清 `installer`、回到 `available` 并抛错。
- **提示策略**：只在新版本 > 当前版本时弹；`ignoredVersion` 只忽略**这个版本**（更高版本仍提示）；
  手动检查不受忽略记录限制。检查失败（离线、限流、404）只记在 `UpdateState.error`，启动时不打扰用户。

调试/测试用的环境变量：

| 变量 | 作用 |
| --- | --- |
| `MY_AGENT_UPDATE_CHECK=1` | 强制开启启动自动检查（开发态默认关闭；`=0` 强制关闭） |
| `MY_AGENT_UPDATE_API=<url>` | 覆盖 Release API 地址（可指向返回同构 JSON 的本地 mock） |
| `MY_AGENT_GITHUB_TOKEN=<token>` | 私有仓库或需要更高 API 配额时使用（不要打进发布版） |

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
