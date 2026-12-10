# 09 · 设计决策与 FAQ

记录"为什么这么做"，避免后人（或未来的模型）把有意为之的选择当成 bug 改掉。

## A. 决策记录（ADR）

### ADR-1 · Agent 循环放在主进程

**背景**：也可以在渲染进程里直接 `fetch` 模型接口，再用 `window.api` 操作浏览器。

**决策**：所有模型请求、工具执行、密钥读取都在主进程。

**后果**：
- ✅ 密钥不进渲染进程（渲染进程等同于网页环境，XSS 风险面更大）；
- ✅ 没有 CORS，任意 base URL 都能用；
- ✅ 工具执行和浏览器控制天然同进程，不需要为每个工具设计一次 IPC 往返；
- ❌ 调试 UI 时看不到请求（要去主进程 console），这是用 `06-debugging.md` 里的 inspirer 解决的。

### ADR-2 · 默认 `webview`，`WebContentsView` 作为可选实现

**背景**：两种都能内嵌网页。`WebContentsView` 更"新"，`webview` 曾被官方标注为不推荐。

**决策**：抽象出 `IBrowserBackend`，两者都实现，默认 `webview`，设置里可切换。

**后果**：
- ✅ `webview` 参与 CSS 布局，标签页/地址栏/状态栏的排版最省心，也能用 DevTools 直接看；
- ✅ 保留 `WebContentsView` 路线，将来要"原生层渲染 + 更强隔离"时可无痛切换；
- ❌ 两套实现要一起维护；抽象层多了一层间接调用（性能可忽略）。

**什么时候该切到 `WebContentsView`**：需要渲染进程完全无法触碰网页内容时（更强的隔离），
或需要把浏览器视图嵌到原生控件之间时。

### ADR-3 · 不用 `openai` SDK，裸 `fetch` + 手写 SSE

**背景**：官方 SDK 功能全，但对 base URL 的兼容处理和多层封装让"换成 DeepSeek/Ollama"变得不直观。

**决策**：`OpenAiCompatibleClient` 只做 HTTP POST + SSE 解析，约 250 行。

**后果**：
- ✅ 端点规则、重试、超时、中止、错误体都由我们掌控，排查时只需要读一个文件；
- ✅ 零运行时依赖（`dependencies` 是空的），安装包更小；
- ❌ 协议升级（比如新的 tool 格式）要自己跟；
- ❌ 没有内置的 `stream_options`、`response_format` 等高级参数，需要时得自己加。

### ADR-4 · 持久化用 JSON 文件，不上 SQLite

**背景**：会话多了以后 JSON 全量读写会有成本。

**决策**：`settings.json` + `sessions.json`，写盘用"临时文件 + rename"保证原子性，消息变更 400ms 防抖。

**后果**：
- ✅ 零依赖、可直接用文本编辑器看/改、便于用户备份；
- ✅ 规模上限大概在"几千条消息"，个人使用完全够；
- ❌ 超过 10MB 后每次防抖都要全量序列化，需要换成 NDJSON 追加或 SQLite（`better-sqlite3` 会引入原生模块，打包复杂度上升）。

### ADR-5 · 跨进程状态只做"主进程 → 渲染进程"单向镜像

**决策**：渲染进程不做乐观更新，所有业务状态变更都由主进程推送后更新。

**后果**：
- ✅ 界面与实际数据不会漂移，bug 好定位；
- ❌ 输入框等"纯 UI 状态"必须留在本地（store 里只保留 draft/开关/展开态）。

### ADR-6 · 工具结果返回"给人看的文本"，不返回 JSON

**决策**：例如 `browser_snapshot` 返回 `1. <a> "文字" href=...`，而不是 `[{ref,tag,text,href}]`。

**后果**：
- ✅ 同样信息 token 少 30–50%，模型对"编号列表"的引用也更稳；
- ✅ 天然带上下文（url/title/scroll），模型不必额外调用；
- ❌ 解析回来做程序化断言不方便——所以调试断言走 CDP，而不是解析工具输出。

### ADR-7 · 单轮最多 24 步工具调用

**决策**：`MAX_AGENT_STEPS = 24`，超出后停止并提示"已达上限，请再发一条消息"。

**理由**：正常任务 3–8 步就完成；24 步足够处理"多标签 + 多轮翻页"，
同时能兜住模型陷入死循环（反复点同一个元素）时的成本爆炸。

**调整**：改 `shared/defaults.ts` 即可，不需要动逻辑。

### ADR-8 · CDP 只在开发态开启，发布版硬关闭

**背景**：调试端口能让本机任意进程控制应用（读页面、执行 JS、代填表单），是明确的攻击面。

**决策**：以 `app.isPackaged` 为唯一开关——未打包开 9333，打包后**无条件关闭**，不读任何环境变量。

**为什么不做"环境变量可开"的逃生口**：
发布构建常常在 CI 里跑，环境变量容易残留或被误设；而 CDP 一旦打开，风险是"整台机器上的任意进程都能驱动你的浏览器"。
所以宁可牺牲"在安装版上现场调试"的便利：真要在发布形态下排查，用 `electron .` 跑同一份 `out/`（未打包 = 开发态）。

**后果**：
- ✅ 开发体验拉满（模型/脚本可以直接改页面、截图、断言）；
- ✅ 发布版零调试端口暴露，不依赖发布流程的自觉；
- ❌ 安装版无法现场调试（用未打包方式跑同一份代码替代）；
- ❌ `CDP_PORT` 只在开发态有意义，文档必须写清楚，否则会有人以为"设了就能开"。

### ADR-9 · 前端放 `src/renderer`，不放根目录 `frontend/`

**决策**：沿用 electron-vite 官方模板结构。

**理由与替代方案**：见 `08-extending.md` 第 6 节（含 monorepo 迁移步骤）。

一句话：**前端是否会脱离 Electron 独立部署**——不会就别拆。

### ADR-10 · 默认给 DeepSeek 关闭思考模式

**背景**：DeepSeek 新模型的思考模式**默认开启**（effort = high，官方 Thinking Mode 文档）。而思考模式有两个副作用：
`temperature` 不生效；**带 `tools` 的请求必须把上一轮的 `reasoning_content` 原样回传，否则 400**。

**决策**：模型或 Base URL 匹配 `deepseek` 时，请求体显式追加 `thinking: { "type": "disabled" }`；
其它供应商**不发**这个字段（OpenAI 等会因为未知参数直接 400）。

**后果**：
- ✅ 浏览器自动化是多步工具调用，关掉思考后每步更快、token 更省；
- ✅ `temperature` 真正生效，默认值 1（官方默认）有意义；
- ✅ 不必实现 `reasoning_content` 的采集与回传（否则每个工具回合的第二次请求就 400）；
- ❌ 复杂任务的推理质量不如思考模式；
- ❌ 将来若要开放思考模式，**必须同时实现 `reasoning_content` 透传**（解析 `delta.reasoning_content` → 存进消息 → 下次请求原样带回），这是一笔真实成本，别只把开关打开。
## B. FAQ

**Q1：模型说"已经打开了页面"，但右边没变化？**
大概率是工具调用失败了但模型没看结果。展开那张工具卡片看 `error`。常见原因：
URL 不被允许（只放行 http/https）、页面加载超时、标签被并发关闭。

**Q2：为什么有的按钮点不动？**
三类原因：
1. 元素在 **iframe** 里——当前快照不跨 iframe（路线图里有）；
2. 元素在 **Shadow DOM** 里——`querySelectorAll` 找不到；
3. 元素尺寸为 0（靠伪元素撑起来的"假按钮"）——被可见性过滤掉了。
排查方式：用 CDP 对着那个 webview `eval` 一下 `getBoundingClientRect()`。

**Q3：能让智能体操作主窗口自己的界面吗？**
不能，而且是**结构性**不能：
工具只走 `BrowserService`，它只认后端里注册过的标签；`attachGuest()` 还会校验 `hostWebContents`
必须是主窗口，主窗口自己的 `webContents` 没有这个字段，永远对不上。

**Q4：支持多窗口吗？**
当前是单窗口单实例（`requestSingleInstanceLock`）。多窗口需要把 `BrowserService` 与 `MainWindow`
的对应关系改成"每窗口一套"，改动集中在 `Application` 与 `BrowserService`。

**Q5：会话/设置存在哪？怎么清空？**
`userData` 目录：开发态与安装版都是 `%APPDATA%\BrowserPilot`（由 `package.json` 的 `productName` 决定）。
设置面板"关于"里会显示完整路径。删目录即重置；卸载时 `deleteAppDataOnUninstall: false`，所以卸载不会删。

**Q6：不填 API Key 能用吗？**
能。Ollama / LM Studio 这类本地服务不校验 key，`Base URL` 填 `http://127.0.0.1:11434/v1`，
`Model ID` 填本地模型名即可。前提是该模型支持 tool calling。

**Q7：切换浏览器后端后标签页为什么只剩一个？**
`settings:save` 检测到后端变化会 `browser.restart()`：销毁旧后端（连带关闭所有 guest）→ 用新实现重建。
保留旧标签的 DOM 没有意义（新后端不认识它们），所以只保留首页。

**Q8：安装包为什么 100MB+？**
Electron 自带整个 Chromium。`app.asar` 只有 335KB，剩下都是运行时。
想更小只能换内核（Tauri），但会失去本项目最核心的"可编程内嵌浏览器"。

**Q9：首次启动为什么慢？**
三件事：解压/校验 asar、Chromium 初始化、初始化并加载首页（默认百度）。
可以设 `settings.browser.homeUrl` 为 `about:blank` 或内网首页来加速。

**Q9.5：为什么我重装后模型配置没了？重装会清空吗？**
不会。配置在 `userData`，卸载器不删（`deleteAppDataOnUninstall: false`，已实测）；开发态与安装版还是同一个目录。
真正会清空它的只有两件事：手动删了 `%APPDATA%\BrowserPilot`，或用了清理工具。
现在的兜底：每次保存写一份 `settings.json.bak`，启动时主文件缺失会自动还原；启动日志会打印真实路径。
**Q10：可以让 Agent 并行操作多个标签页吗？**
工具调用是串行执行的（`for` 循环 await），但模型可以在一步里请求多个工具调用，
它们会依次执行。真正的并行需要处理"同一页面被两个动作同时改"的一致性问题，收益不大，暂不做。

## C. 术语表

| 术语 | 含义 |
| --- | --- |
| **backend（后端）** | 浏览器的实现方式：`webview` 或 `webcontentsview` |
| **guest** | `<webview>` 内部承载的那个 `webContents`（也就是被浏览的页面） |
| **tab / 标签页** | 我们自己的抽象，一个 tab 对应一个 guest |
| **host window** | 承载浏览器的那个窗口（也是 UI 所在的窗口） |
| **ref** | 快照里给可交互元素编的号，映射到 DOM 的 `data-agent-ref` |
| **snapshot** | 一次页面结构扫描，产出带 ref 的元素清单 |
| **step** | 一次"模型请求 + 工具执行"的循环，单轮上限 24 |
| **CDP** | Chrome DevTools Protocol，用于调试/驱动页面 |
| **userData** | Electron 的应用数据目录（会话、设置、缓存） |
