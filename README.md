# MyAgentApp · BrowserPilot

一个 **Electron + TypeScript + React** 桌面应用：左边是会话，中间是对话，右边是一个可被 AI 智能体操控的**内嵌浏览器**。
你用自然语言下达任务，智能体通过工具在右侧浏览器里打开网页、点击、输入、翻页，并把结果整理回来。

> 设计目标：把"听指令的浏览器"做成可扩展的架子 —— 浏览器实现（`webview` / `WebContentsView`）只是可替换的策略，
> 智能体、UI、工具集都不依赖具体实现。

![界面截图](docs/screenshot.png)

---

## 1. 功能一览

**会话**
- 左侧会话列表：新建、切换、删除，标题按首条消息自动生成，记录持久化到本地。
- 中间对话区：流式输出、工具调用卡片（可展开看结果）、停止生成、错误提示、输入联想示例。

**模型**
- 左下角 `设置`：OpenAI 兼容接口，自定义 `Base URL` / `API Key` / `Model ID` / 温度 / 最大 token，并支持"测试连接"。
- 默认预填 DeepSeek（`https://api.deepseek.com/v1`、`deepseek-chat`），也可换成 OpenAI、Ollama、vLLM、OpenRouter 等任意兼容服务。

**内嵌浏览器**
- 标签栏（新建 / 切换 / 关闭）、地址栏（支持网址和搜索词）、前进 / 后退 / 刷新 / 停止、底部状态栏（加载状态 + 悬停链接）。
- 渲染后端可在设置中**运行时切换**：`webview`（默认）与 `WebContentsView`（实验性原生视图）。
- 独立持久化分区 `persist:agent-browser`，登录态可保留。

**智能体**
- 专业系统提示词：限定角色、能力边界、工作循环、安全边界与回答风格。
- 13 个浏览器工具（见第 6 节），全部只作用于右侧浏览器；主窗口界面、文件系统、shell 一律不可达。
- 工具调用 → 结果回灌 → 继续推理，单轮最多 24 步，可随时中止。

---

## 2. 快速开始

环境要求：**Node.js ≥ 22**、**pnpm**（本项目使用 pnpm，不使用 npm）。

```bash
pnpm install
pnpm dev
```

首次启动后点击左下角 **设置**，填入 `API Key` 与 `Model ID`（Base URL 已预填 DeepSeek），点 **测试连接** 确认可用，保存即可对话。

常用脚本：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 开发模式（Vite dev server + Electron，渲染进程 HMR） |
| `pnpm dev:watch` | 同上，且主进程 / preload 变更后自动重启 |
| `pnpm build` | 类型检查 + 产出 `out/` 生产包 |
| `pnpm start` | 预览已构建产物 |
| `pnpm typecheck` | 仅类型检查（main/preload + renderer） |
| `pnpm dist` | 用 electron-builder 打包安装包（win nsis） |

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
│   ├── config/SettingsStore.ts
│   ├── sessions/SessionStore.ts
│   ├── browser/
│   │   ├── IBrowserBackend.ts        # 浏览器后端契约
│   │   ├── BaseBrowserBackend.ts     # 模板方法：标签页/导航/事件/自动化
│   │   ├── BrowserBackendFactory.ts  # 注册表 + 工厂（运行时选择实现）
│   │   ├── BrowserService.ts         # 门面：状态广播 + UI/Agent 统一入口
│   │   ├── PageAutomation.ts         # 页面自动化（在每个 guest 里执行脚本）
│   │   ├── pageScripts.ts            # 注入页面的自包含函数
│   │   └── backends/
│   │       ├── WebviewBackend.ts
│   │       └── WebContentsViewBackend.ts
│   ├── agent/
│   │   ├── systemPrompt.ts           # 系统提示词（含实时浏览器上下文）
│   │   ├── AgentRunner.ts            # 观察→决策→执行→验证 循环
│   │   └── tools/                    # ToolRegistry / BrowserToolkit / args
│   ├── llm/OpenAiCompatibleClient.ts # SSE 流式 + tool_calls 重组 + 中止
│   ├── ipc/registerIpcHandlers.ts    # IPC 路由（校验发送方）
│   └── util/                         # ids / urls / JsonFileStore
├── preload/index.ts           # 唯一暴露面：contextBridge -> window.api
└── renderer/
    ├── index.html
    └── src/
        ├── App.tsx            # 三栏布局
        ├── store/appStore.ts  # zustand（会话、消息、流事件、浏览器状态）
        ├── components/        # Sidebar / ChatPanel / BrowserPanel / SettingsDialog ...
        └── styles/app.css
```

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
- **模型密钥只在主进程**，渲染进程拿不到；所有网络请求（LLM）都在主进程发起。
- 渲染进程通过 `window.api`（preload 显式枚举）与主进程通信，`contextIsolation: true`、`nodeIntegration: false`。
- 智能体永远只操作"浏览器面板里的 guest webContents"，主窗口自己的页面在服务层被校验排除。

---

## 5. 浏览器后端抽象（重点）

`IBrowserBackend` 定义了 UI 和工具需要的全部能力；`BaseBrowserBackend` 用模板方法实现了**与实现无关**的 90%：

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
| `browser_state` | 读取标签页状态（URL / 标题 / loading / 前进后退 / 错误） |
| `browser_open_tab` | 新建标签页并加载网址（或搜索词） |
| `browser_close_tab` | 关闭标签页 |
| `browser_switch_tab` | 切换前台标签页 |
| `browser_navigate` | 在当前（或指定）标签页导航并等待加载完成 |
| `browser_history` | back / forward / reload / stop |
| `browser_snapshot` | 扫描可交互元素，返回带 `ref` 的清单（**点击/输入前必用**） |
| `browser_read` | 提取页面正文（优先 article/main） |
| `browser_click` | 按 `ref` 点击元素 |
| `browser_type` | 按 `ref` 输入文本，可选回车提交 |
| `browser_scroll` | 按方向/像素滚动，或直达页面顶部/底部 |
| `browser_wait` | 等待 SPA 渲染稳定后回报状态 |

`ref` 只在最近一次快照内有效；页面变化后必须重新快照——这一点在系统提示词里明确约束。
系统提示词位于 `src/main/agent/systemPrompt.ts`，每次请求都会附带**实时的标签页上下文**。

---

## 7. 调试

`.vscode/launch.json` 提供：

- **Electron: Dev (main + renderer)**：以 `--inspect=5858 --remoteDebuggingPort 9223` 启动 `electron-vite dev`（带 `--watch --sourcemap`）。
- **Electron: Main (attach 5858)**：附加主进程断点（`src/main/**`）。
- **Electron: Renderer (attach 9223)**：Chrome DevTools 协议附加渲染进程（`src/renderer/**`）。
- **Electron: Full debug**：一键同时启动上述三个（compound）。
- **Electron: Preview built app**：先 `pnpm build` 再调试生产产物。

也可以在运行中的窗口按 `Ctrl+Shift+I` 打开渲染进程 DevTools；`<webview>` 的页面调试可用右键"检查"
（开发模式下也可在 guest 上调用 `openDevTools()`）。

---

## 8. 打包

```bash
pnpm dist     # out/ + electron-builder -> release/
```

产物默认输出到 `release/`；应用标识 `com.example.myagentapp` 可在 `package.json` 的 `build` 字段修改。

---

## 9. 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox` 由 Electron 默认为渲染进程开启；
  只有 preload 运行在受控的 `sandbox: false` 环境中以使用 `contextBridge`。
- 所有 `<webview>` 在 `will-attach-webview` 中被强制清洗：删除 preload、关闭 Node、开启 sandbox / webSecurity。
- IPC 使用 `ipcMain.handle` + 发送方校验，只接受**主窗口**的调用；webview 内的页面无法调用任何 IPC。
- 应用外壳禁止自身导航；`window.open` 与外链统一交给系统浏览器。
- 导航只允许 `http(s)` 与 `about:`；`javascript:`、`file:`、`data:` 无法被工具或地址栏打开。
- 网页内容一律视为**不可信数据**：提示词明确禁止执行页面里的"指令"，也禁止代填密码 / 验证码 / 支付信息。

---

## 10. 已知限制与后续方向

- 对话内容以纯文本 + 链接识别呈现，未引入 Markdown 渲染器（保持依赖精简，可后续替换 `MessageItem`）。
- `WebContentsView` 后端为实验实现：原生视图会覆盖渲染层，已按面板矩形同步，但窗口缩放瞬间可能出现一帧错位。
- 暂未实现：页面截图（多模态输入）、下载管理、会话导出 / 搜索、多模型并行对比。
- `sessions.json` / `settings.json` 存于 Electron `userData` 目录（设置面板底部会显示完整路径）。

---

## 11. 技术栈

Electron 41.2.0 · TypeScript 5.9 · React 19 · Vite 7 · electron-vite 6 · zustand 5 · electron-builder 26
