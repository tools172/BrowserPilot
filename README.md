# BrowserPilot

[![CI](https://github.com/tools172/BrowserPilot/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/tools172/BrowserPilot/actions/workflows/ci.yml)
[![Release](https://github.com/tools172/BrowserPilot/actions/workflows/release.yml/badge.svg)](https://github.com/tools172/BrowserPilot/actions/workflows/release.yml)

一个 **Electron + TypeScript + React** 桌面应用：左边是会话，中间是对话，右边是一个可被 AI 智能体操控的**内嵌浏览器**。
你用自然语言下达任务，智能体通过工具在右侧浏览器里打开网页、点击、输入、翻页，并把结果整理回来。

> 设计目标：把"听指令的浏览器"做成可扩展的架子 —— 浏览器实现（`webview` / `WebContentsView`）只是可替换的策略，
> 智能体、UI、工具集都不依赖具体实现。

![界面截图](docs/assets/screenshot.png)

📖 **完整开发文档在 [`docs/`](docs/README.md)**：架构、IPC、浏览器抽象、Agent、渲染层、调试、打包、扩展指南、决策记录。

---

## 1. 功能一览

**会话**
- 左侧会话列表：新建、切换、删除，标题按首条消息自动生成，记录持久化到本地。
- 中间对话区：流式输出、工具调用卡片（可展开看结果）、停止生成、错误提示、示例任务。

**模型**
- 左下角 `设置`：OpenAI 兼容接口，自定义 `Base URL` / `API Key` / `Model ID` / 温度 / 最大 token，并支持"测试连接"。
- 默认预填 DeepSeek（`https://api.deepseek.com`、`deepseek-flash`，temperature 1、max tokens 8192，均取官方默认值），也可换成 OpenAI、Ollama、vLLM、OpenRouter 等任意兼容服务。

**内嵌浏览器**
- 标签栏（新建 / 切换 / 关闭）、地址栏（网址或搜索词）、前进 / 后退 / 刷新 / 停止、底部状态栏。
- 渲染后端可在设置中**运行时切换**：`webview`（默认）与 `WebContentsView`（原生视图）。
- 独立持久化分区 `persist:agent-browser`，登录态可保留。
- **下载**：页面触发的下载自动保存到系统"下载"文件夹（同名自动加 ` (1)`），不弹保存对话框；
  工具栏的小图标用**圆环**显示进度（多任务合并计算），完成后整圈变绿；悬浮看文件名/速度摘要，
  点击展开浮层列表（打开 / 位置 / 另存为… / 取消 / 继续），"另存为…"是唯一会弹文件对话框的入口。

**智能体**
- 专业系统提示词：限定角色、能力边界、工作循环、安全边界与回答风格。
- 21 个浏览器工具，全部只作用于右侧浏览器；主窗口界面、文件系统、shell 一律不可达。
- **完整任务可以中断再继续**：遇到登录、验证码、扫码等无法代做的步骤，会明确告诉用户"卡在哪 + 请做什么"，然后结束本轮；
  用户完成并回复后，agent 会重新观察页面并从断点继续，不会从头重做。
- **文件上传**：用户给出本地图片/文档路径时，agent 用 `browser_upload` 把文件附加到页面的文件输入框（隐藏的也能处理）；
  如果上传按钮是"点击时才创建 input + 弹系统文件框"，应用会**拦截原生对话框**，把 `FILE CHOOSER OPENED` 告诉 agent；
  agent 有路径就直接填入，没有路径就用 `browser_file_choose` 让用户在应用自己的文件对话框里选。
  用户选完后文件自动附加，agent 收到事件自动续跑，不需要用户再打一句"已上传"。
- 工具调用 → 结果回灌 → 继续推理；单轮按 token / 时长预算推进（设置面板可调），可随时中止。

**开发体验**
- 内置 **CDP 调试端口 9333（仅开发态）**，可用 `pnpm cdp` 直接检查/驱动 App 与其中的网页。
- VS Code 一键调试主进程 + 渲染进程；electron-builder 出 NSIS 安装包。

**版本更新**
- 启动时异步检查 GitHub Release，发现新版本才提示；网络在窗口显示之后才发起，不阻塞启动。
- 提示框支持 **下载更新 / 以后再说 / 不再提示**：下载走应用内下载通道，可最小化成右下角进度条；
  下载完成自动提示 **立即安装 / 取消**，不需要再去下载目录找安装包。
- 下载完成后记录安装包路径与 MD5。下次启动检查到同一版本时先核对文件和 MD5，通过就直接提示安装，
  不会重复下载；文件缺失或被改动则自动删除并重新下载。
- 「以后再说」只在本次运行生效；「不再提示」按版本持久化，出现更高版本时会重新提示。
  设置面板里也可以手动检查、查看忽略的版本并恢复提醒。

---

## 2. 快速开始

环境要求：**Node.js ≥ 22**、**pnpm**（本项目使用 pnpm，不使用 npm）。

```bash
pnpm install
pnpm dev
```

首次启动后点击左下角 **设置**，填入 `API Key` 与 `Model ID`（Base URL 已预填 DeepSeek），点 **测试连接** 确认可用，保存即可对话。

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 开发模式（Vite dev server + Electron，渲染进程 HMR，CDP 开在 9333） |
| `pnpm dev:watch` | 同上，且主进程 / preload 变更后自动重启 |
| `pnpm cdp <list\|eval\|shot>` | 通过 CDP 检查正在运行的 App（见第 7 节） |
| `pnpm typecheck` | 仅类型检查（main/preload + renderer） |
| `pnpm build` | 类型检查 + 产出 `out/` 生产包 |
| `pnpm start` | 预览已构建产物 |
| `pnpm package` | 打包成免安装目录 `release/win-unpacked/` |
| `pnpm dist` | 打包成安装包（当前平台，Windows 为 NSIS） |
| `pnpm changelog` | 按 Conventional Commits 重新生成 `CHANGELOG.md` |
| `pnpm release <patch\|minor\|major\|X.Y.Z>` | 在 dev 上改版本号 + 生成 changelog + 提交；`--tag-only` 用于 main 打 tag |

> **Windows 提示**：若在某些 IDE 终端里启动报 `Cannot read properties of undefined (reading 'requestSingleInstanceLock')`，
> 说明当前 shell 设置了 `ELECTRON_RUN_AS_NODE=1`，清掉该变量即可（`.vscode/launch.json` 已内置处理）。

---

## 3. 目录结构

```
src/
├── shared/                    # 三层共享：只有类型和常量，不依赖 Electron/Node
│   ├── types.ts               # 领域模型 + window.api 契约
│   ├── channels.ts            # IPC 通道名唯一来源
│   └── defaults.ts            # 默认设置、步数/文本上限
├── main/                      # 主进程：唯一持有模型密钥与浏览器控制权
│   ├── index.ts               # 组合根（依赖注入）
│   ├── window/MainWindow.ts   # 窗口创建与外壳安全策略
│   ├── security.ts            # 全进程加固（webview 清洗、禁止外壳导航）
│   ├── config/                # SettingsStore、profilePaths（sessions/ web_cache/）、cdp.ts（9333）
│   ├── sessions/SessionStore.ts # 会话：一会话一文件（sessions/<id>.json）
│   ├── downloads/DownloadService.ts # 下载跟踪：will-download → 下载图标/浮层
│   ├── update/                # 版本检查：GitHub Release、SemVer 比较、更新包下载
│   ├── browser/               # IBrowserBackend / Base / Factory / Service / 页面自动化 / backends
│   ├── agent/                 # 系统提示词、AgentRunner、tools（注册表 + 21 个工具）
│   ├── llm/OpenAiCompatibleClient.ts # SSE 流式 + tool_calls 重组 + 中止
│   ├── ipc/registerIpcHandlers.ts    # IPC 路由（校验发送方）
│   └── util/                         # ids / urls / JsonFileStore
├── preload/index.ts           # 唯一暴露面：contextBridge -> window.api
└── renderer/                  # React 界面（三栏布局、zustand、WebviewHost）
docs/                          # 开发文档 + 截图
scripts/cdp.mjs                # 极简 CDP 客户端（list / eval / shot）
build/                         # 图标等打包资源
```

详细逐文件说明见 [`docs/dev/01-architecture.md`](docs/dev/01-architecture.md)。

---

## 4. 架构与数据流

```
renderer (React)          preload (contextBridge)         main (Electron)
─────────────────         ───────────────────────         ────────────────────────────
点击发送  ──────────────▶ window.api.chat.send ─────────▶ AgentRunner.send
                                                             │  OpenAiCompatibleClient (SSE)
                                                             │  ToolRegistry.invoke
                                                             ▼
                                                        BrowserService
                                                             │
                                            ┌────────────────┴────────────────┐
                                            ▼                                 ▼
                                   WebviewBackend                  WebContentsViewBackend
                              (renderer 挂 <webview>，           (主进程自建原生视图，
                               通过 browser.attach 绑定 guest)    自己 setBounds)
```

要点：
- **模型密钥只在主进程**，渲染进程拿不到；所有 LLM 请求都在主进程发起。
- 渲染进程通过 `window.api`（preload 显式枚举）通信，`contextIsolation: true`、`nodeIntegration: false`。
- 智能体永远只操作"浏览器面板里的 guest webContents"，主窗口自己的页面在服务层被校验排除。

---

## 5. 浏览器后端抽象（重点）

`IBrowserBackend` 定义 UI 和工具需要的全部能力；`BaseBrowserBackend` 用模板方法实现了**与实现无关**的 90%：

| 职责 | 位置 |
| --- | --- |
| 标签页簿记、导航、前进后退、加载事件、favicon、错误 | `BaseBrowserBackend` |
| 页面快照 / 读取 / 点击 / 输入 / 滚动 | `PageAutomation`（共享给所有后端） |
| 视图创建与销毁、焦点/显隐 | 子类：`createView` / `destroyView` / `onActiveChanged` |

两种实现的差异被压缩到"视图从哪来"：

- **WebviewBackend**：渲染进程根据标签页状态挂 `<webview>`，在 `dom-ready` 时把 guest id 报给主进程（`browser:attach`），
  主进程随后用同一个 `webContents` 完成所有导航与自动化 —— 与原生后端共用全部代码路径。
- **WebContentsViewBackend**：主进程直接 `new WebContentsView()`，用渲染进程上报的面板矩形
  （`browser:bounds` + `ResizeObserver`）定位，随窗口尺寸变化重排。

**新增第三种实现只需三步**（无需改 UI、工具、Agent）：

1. 继承 `BaseBrowserBackend`，实现 `createView` / `destroyView`（必要时覆写 `onActiveChanged`、`setBounds`）。
2. 在 `BrowserBackendFactory` 构造函数里 `this.register({ kind, label, supported, create })`。
3. 在 `shared/types.ts` 的 `BrowserBackendKind` 里加上新的标识；设置面板会自动出现该选项。

切换入口：设置 → 内嵌浏览器 → 渲染后端；保存后主进程 `BrowserService.restart()` 重建后端，状态自动同步到 UI。

---

## 6. 智能体工具

| 工具 | 作用 |
| --- | --- |
| `browser_tabs` | 列出所有标签页与前台标签 |
| `browser_state` | 读取标签页状态（URL / 标题 / loading / 前进后退 / 错误 / 滚动位置 / 焦点） |
| `browser_open_tab` | 新建标签页并加载网址（或搜索词） |
| `browser_close_tab` | 关闭标签页 |
| `browser_switch_tab` | 切换前台标签页 |
| `browser_navigate` | 在当前（或指定）标签页导航并等待加载完成 |
| `browser_history` | back / forward / reload / stop |
| `browser_snapshot` | 扫描可交互元素，返回带 `ref` 的清单（**点击/输入前必用**） |
| `browser_read` | 提取页面正文（优先 article/main） |
| `browser_zoom` | 读取/设置页面缩放；窄面板下缩小页面即可恢复桌面布局 |
| `browser_click` | 按 `ref` / CSS 选择器 / 可见文字点击（支持右键、双击） |
| `browser_type` | 输入文本（覆盖或追加），回读写入结果，可选回车提交 |
| `browser_press_key` | 按 Enter / Escape / Tab / 方向键等真实按键 |
| `browser_select` | 选择原生 `<select>` 的选项 |
| `browser_hover` | 悬停以展开 hover 菜单 / tooltip |
| `browser_upload` | 把本地文件附加到 `<input type="file">`；省略 ref 时填入刚打开的 chooser |
| `browser_file_choose` | 报告 / 让用户选择 / 取消页面刚打开的文件选择框 |
| `browser_scroll` | 真实滚轮滚动，或把指定元素滚进视口 |
| `browser_wait` | 固定等待 SPA 渲染 |
| `browser_wait_for` | 等某个选择器 / 文字出现或消失（条件满足立即返回） |
| `browser_eval` | 兜底：在页面里执行一个表达式并返回 JSON 值 |

`ref` 只在最近一次快照内有效；页面变化后必须重新快照。快照会带上 `placeholder / label / hint / accept / class`，
这也是"标题框 vs 正文框"、"视频上传框 vs 图片上传框"能被区分开的原因；快照没覆盖到的元素还可以直接用
CSS 选择器操作。系统提示词位于 `src/main/agent/systemPrompt.ts`，每次请求都会附带**实时的标签页上下文**。

---

## 7. 调试

### 7.1 CDP（Chrome DevTools Protocol）

开发态默认在 **9333** 端口开启 CDP，可以像调网页一样调这个 App，**也能调右侧浏览器里的网页**：

```bash
pnpm dev                       # 终端 A：启动应用
pnpm cdp list                  # 终端 B：列出所有 target（page = UI，webview = 标签页）
pnpm cdp eval "document.title"                      # 在 UI 里求值
pnpm cdp eval "location.href" --url baidu           # 在百度那个标签页里求值
pnpm cdp shot ./tmp/ui.png                          # 截图
```

- **发布版硬关闭**：`app.isPackaged` 为真时完全不启动 CDP，环境变量也不会打开。
- 端口只在开发态有效：`CDP_PORT=9334` 换端口，`CDP_PORT=off` 关闭（发布版以上都无效）。
- 细节与排错见 [`docs/dev/06-debugging.md`](docs/dev/06-debugging.md)。

### 7.2 VS Code

`.vscode/launch.json` 提供：

- **Electron: Dev (main + renderer)**：以 `--inspect=5858` 启动 `electron-vite dev`（带 `--watch --sourcemap`）。
- **Electron: Main (attach 5858)**：附加主进程断点（`src/main/**`）。
- **Electron: Renderer (attach 9333)**：Chrome DevTools 协议附加渲染进程（`src/renderer/**`）。
- **Electron: Full debug**：一键同时启动上述三个（compound）。
- **Electron: Preview built app**：先 `pnpm build` 再调试生产产物。

---

## 8. 打包

```bash
pnpm package    # 免安装目录
pnpm dist       # 安装包（Windows: NSIS）
```

配置在 [`electron-builder.yml`](electron-builder.yml)：`appId`、`productName: BrowserPilot`、NSIS 选项、图标（`build/icon.ico` / `icon.png`）。
产物（文件名带平台与架构）：`BrowserPilot-0.2.1-windows-x64-setup.exe`、`BrowserPilot-0.2.1-macos-arm64.dmg`、
`BrowserPilot-0.2.1-linux-x86_64.AppImage`（Windows 安装包约 106 MB，其中 `app.asar` 仅 300 余 KB）。

国内网络建议先设镜像，否则会卡在下载 Electron/NSIS：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
```

打包工具选型与 CI 方案见 [`docs/dev/07-packaging.md`](docs/dev/07-packaging.md)。

### CI/CD 与发布

- `main` 受分支保护，只能通过 `dev` 分支的 PR 合入，CI 通过后才允许合并。
- 推送 `vX.Y.Z` tag 会自动构建 Windows / macOS / Linux 安装包，并创建 GitHub Release。
- Release 页只发布三个安装包和 `SHA256SUMS.txt`；`.blockmap`、`latest*.yml` 等 updater 元数据不再上传。
- 应用内更新检查直接读取最新 Release（`/releases/latest`），所以发布时必须把对应平台的安装包挂上去。
- `CHANGELOG.md` 与 Release Notes 都根据 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 自动生成。

完整流程、分支保护配置与排障见 [`docs/dev/10-ci-cd.md`](docs/dev/10-ci-cd.md)。

---

## 9. 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox` 由 Electron 默认为渲染进程开启；
  只有 preload 运行在受控的 `sandbox: false` 环境中以使用 `contextBridge`。
- 所有 `<webview>` 在 `will-attach-webview` 中被强制清洗：删除 preload、关闭 Node、开启 sandbox / webSecurity。
- IPC 使用 `ipcMain.handle` + 发送方校验，只接受**主窗口**的调用；webview 内的页面无法调用任何 IPC。
- 应用外壳禁止自身导航；`window.open` 与外链统一交给系统浏览器。
- 导航只允许 `http(s)` 与 `about:`；`javascript:`、`file:`、`data:` 无法被工具或地址栏打开。
- 网页内容一律视为**不可信数据**：提示词明确禁止执行页面里的"指令"，也禁止代填密码 / 验证码 / 支付信息。
- CDP 默认只在未打包时开启，发布版是关闭的。

---

## 10. 已知限制与后续方向

- 模型请求默认走 **Chromium 网络栈**（`session.fetch`），在存在 TLS 指纹识别的网络下也能用；`LLM_TRANSPORT=node` 可切回 Node 栈做对照（见 [04-agent.md](docs/dev/04-agent.md) 2.6）。
- 对话内容以纯文本 + 链接识别呈现，未引入 Markdown 渲染器（保持依赖精简，可后续替换 `MessageItem`）。
- 页面自动化会遍历**同源 `<iframe>` 与开放 Shadow DOM**；跨域 iframe 无法读取，快照会显式列出这些来源。
  "伪按钮"（`div/span` + `addEventListener`）通过 `cursor:pointer` 与按钮类 class 兜底识别，不再漏抓；
  文件上传支持主文档里的 `<input type="file">`；点击后动态创建的 input 由文件选择框拦截（`FileChooserBroker`）接管，
  能拿到 `backendNodeId` 就能自动填入。File System Access API（`showOpenFilePicker`）没有节点句柄，需要用户手动选择。
- `WebContentsView` 后端为实验实现：原生视图覆盖渲染层，窗口缩放瞬间可能有一帧错位。
- 暂未实现：页面截图（多模态输入）、会话导出 / 搜索、静默自动更新（当前是启动时检查 GitHub Release
  并提示用户下载安装包，不自动替换正在运行的程序）。
- 数据都存于 Electron `userData` 目录 `%APPDATA%\BrowserPilot`（设置面板"关于"会显示完整路径）：
  `settings.json` 在根上，会话按"一会话一文件"存在 `sessions\`，更新提醒的忽略记录在 `update.json`，
  网页缓存 / Cookie / localStorage 在 `web_cache\`。
  **卸载/重装不会删除它们**；每次保存会额外写一份 `settings.json.bak`，主文件丢失时启动自动还原。
  需要干净 profile 做实验时用 `MY_AGENT_USER_DATA=<dir>`，不要删真实目录。
- 下载的文件保存到系统"下载"文件夹，不弹保存对话框（`MY_AGENT_DOWNLOAD_DIR=<dir>` 可覆盖，方便测试）。
- 项目曾用名 `my-agent-app`：升级到当前版本后首次启动，会自动把旧目录里的
  `settings.json` / `settings.json.bak` / `sessions.json` 复制到 `%APPDATA%\BrowserPilot`（日志会打印迁移记录）；
  旧的单个 `sessions.json` 会在首次启动时拆成 `sessions\<id>.json`，原文件改名为 `sessions.json.bak`。
  旧版本留下的网页缓存（profile 根上的 `Partitions\` / `Cache\`）不会迁移，升级后网站可能需要重新登录一次。

---

## 11. 技术栈

Electron 41.2.0 · TypeScript 5.9 · React 19 · Vite 7 · electron-vite 6 · zustand 5 · electron-builder 26

---

## 12. 文档

| 文档 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 索引与速览 |
| [01-architecture.md](docs/dev/01-architecture.md) | 技术栈、进程模型、启动时序、一次对话的完整链路 |
| [02-ipc-and-data.md](docs/dev/02-ipc-and-data.md) | IPC 全表、`window.api` 契约、数据模型、持久化 |
| [03-browser-backend.md](docs/dev/03-browser-backend.md) | 浏览器抽象、webview 挂载时序、页面自动化与 ref 协议 |
| [04-agent.md](docs/dev/04-agent.md) | 系统提示词、工具系统、Agent 循环、mid-task 交互与文件上传、流式客户端 |
| [05-renderer.md](docs/dev/05-renderer.md) | 组件树、zustand、`<webview>` 宿主、样式体系 |
| [06-debugging.md](docs/dev/06-debugging.md) | CDP 9333、`pnpm cdp`、VS Code、常见坑 |
| [07-packaging.md](docs/dev/07-packaging.md) | electron-builder、图标、签名、镜像、CI、选型对比 |
| [08-extending.md](docs/dev/08-extending.md) | 加后端 / 加工具 / 换供应商 / 迁移目录结构 |
| [09-decisions.md](docs/dev/09-decisions.md) | 设计决策（ADR）与 FAQ |
| [10-ci-cd.md](docs/dev/10-ci-cd.md) | 分支模型、CI、分支保护、tag 自动发布、CHANGELOG 生成 |
