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

**决策**：`settings.json` 存配置，会话按"一个会话一个文件"存在 `sessions\<id>.json`；写盘用"临时文件 + rename"保证原子性，消息变更 400ms 防抖，只重写变化过的会话。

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

### ADR-7 · 单轮按预算停止，而不是固定步数

**决策**：一条用户消息算一轮，本轮有 token / 时长 / 步数兜底三份预算（存 `settings.agent`），任一用尽就停止，并在会话里说明停在哪。

- `maxTokens = 30,000,000`：累计 prompt + completion；模型报告 `usage` 时用 `usage`，否则按文本估算（中文 ≈ 0.6 token/字）。每步重发全量历史，消耗随步数近似平方增长——3M ≈ 55 步，30M ≈ 170–180 步（贴吧发帖实测）
- `maxDurationMs = 20 分钟`：略高于 token 预算的典型耗时，让 token 先成为瓶颈
- `maxSteps = 400`：兜底，防"每步几乎不花 token"的死循环

**理由**：固定步数和任务难度无关。早期是 40 步，实际案例里两次贴吧发帖都在 40 步被截断，而累计消耗只有 5 万 token 左右——仅占 1M 上下文的 5%。真正该管的是成本和时间，不是步数；上下文窗口只决定"单次请求能看多少"，替代不了运行预算。改成 3M 后同一任务仍在 55 步、图片上传前后被截断（307.8 万 / 300 万），所以默认值提高到 30M（约 3 倍步数）。

**后果**：
- ✅ 简单任务快速收尾，长任务能多跑，成本仍有上界；
- ✅ 设置面板可调，不同模型（1M flash / pro）可以给不同预算；
- ❌ 没有 `usage` 时 token 数是估算，与账单有偏差；
- ❌ 预算放宽后，模型可能把预算耗在无效探索上——所以 system prompt 增加了"连续 2 次无进展就停下汇报"的规则。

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

### ADR-11 · 下载自动保存到"下载"目录，只有"另存为"弹对话框

**背景**：页面里的下载链接（附件、导出按钮）需要给用户反馈。两个 UX 问题：要不要弹保存对话框？进度/完成提示放在哪、留多久？

**决策**：
1. **不弹对话框**，直接保存到系统"下载"目录（Chrome 的默认行为），重名自动加 ` (1)`；
   只有浮层菜单里的"另存为…"会弹 `dialog.showSaveDialog`（对已完成文件复制一份）。
2. 进度不放常驻横幅，而是**工具栏上的一个小图标**：圆环即进度条（多任务按合计计算），
   完成后整圈变绿 **6 秒**并显示 ✓，失败变红 8 秒后恢复；数量用角标显示。
3. 悬浮图标显示当前任务摘要；**点击才展开浮层列表**（打开 / 位置 / 另存为… / 取消 / 继续 / 移除）。
   浮层覆盖页面、不占布局；完成项保留在本次会话的列表里，取消项 3 秒后自动移除，失败项保留。

**理由**：
- 代理驱动的浏览器里，模态保存框会卡住整条自动化链路，而且用户往往不在电脑前；
- 常驻下载栏（Chrome 的 shelf）会挤占网页高度、引起后端重排；小图标 + 浮层把"常驻成本"降到一个 28px 按钮；
- 完成提示"看一眼就够"，用一个会自己恢复的圆环比一个要手动关的横幅更轻；失败需要人介入，所以在列表里保留。

**后果**：
- ✅ 不下载时零占位；下载中进度、数量、速度一眼可见；点击后所有操作都在一个浮层里；
- ❌ 用户无法在下载前改文件名/选目录——需要时用"另存为…"；若想改回下载前弹框，删掉 `item.setSavePath(...)` 即可；
- ❌ `WebContentsView` 后端的原生视图会盖住浮层（与设置弹窗同样的已知限制），默认 `webview` 后端不受影响。

### ADR-12 · 需要用户参与的任务不设状态机，靠"结束本轮 + 历史重放"；上传走 CDP

**背景**：完整任务经常被登录墙、验证码、扫码、系统文件选择框打断。早期想法是给会话加一个 `waiting_for_user` 状态，恢复时再续跑。

**决策**：
1. **不引入"暂停/恢复"状态机**：模型不再调用工具就结束本轮（`run()` 在 `toolCalls.length === 0` 时返回）；
   用户回复是普通的新 `send()`，`buildMessages()` 重放整段历史（含之前的工具调用与结果），
   加上刷新后的 system prompt，模型自然从断点继续。
2. **提示词规定交还控制权的格式**：先做完能做的 → 说清"卡点 + 请用户做什么 + 完成后回复什么" → 结束本轮；
   用户回复后必须先观察页面再继续，不从头重做。
3. **文件上传用 DevTools 协议而不是页面脚本**：JS 不能给 file input 赋值，
   `PageAutomation.upload()` 用 `Runtime.evaluate` + `DOM.setFileInputFiles` 完成；
   隐藏的 file input 保留在快照里（标记 `hidden`），点击 file input 会被拒绝以免弹出系统文件框。
   失败时把错误作为工具结果返回，模型据此请用户手动上传。动态 input / 点击后弹出的 chooser
   由 ADR-13 的拦截器接管。

**理由**：
- 会话历史本身就是完整状态，另设状态机只会多一份"内存状态 vs 消息历史"的一致性问题；
- 代理不该碰密码/验证码，但"用户操作 → 用户回复 → agent 继续"是最自然的交互，不需要新 API；
- CDP 上传对 webview / WebContentsView 一致有效，且能处理隐藏输入框。

**后果**：
- ✅ 登录、扫码、人工上传、支付确认都能用同一套流程衔接；
- ✅ 不需要为"恢复"做序列化，应用重启后历史仍在，继续对话即可；
- ❌ 提示词是行为约束，不是强制保证——模型仍可能忘记交还控制权，需要靠提示词迭代与回归测试。
  （文件选择框已由 ADR-13 从"需要用户参与"里移除。）

### ADR-13 · 文件选择框由应用接管，而不是让 agent "猜"或让用户手动操作

**背景**：2026-12 的一次真实任务（贴吧发帖带图）暴露了一个感知盲区：
agent 点击"图片"按钮后，页面动态创建 file input 并弹出**系统文件对话框**。
对话框是 Chromium 进程之外的原生窗口，agent 只能看到 DOM 没变化，于是判断"点击没反应"；
用户在弹出的框里选了图片，agent 也完全不知道，最后把图片丢了。
根因不是"上传工具不好用"，而是 **file chooser 这个副作用不在 agent 的感知范围内**。

**决策**：
1. 每个 guest `webContents` 绑定后，用 `webContents.debugger` 开启
   `Page.setInterceptFileChooserDialog({enabled:true})`：原生框不再出现。
2. `Page.fileChooserOpened` 升级为一等事件：写入 `BrowserState.fileChooser`，
   并出现在 `browser_state` / `browser_snapshot` / `browser_click` 的工具结果里。
3. 三条出口，全部可观测：
   - agent 已知路径 → `browser_upload(path)`（省略 ref）→ `DOM.setFileInputFiles({backendNodeId})`；
   - 用户来选 → 应用自己的 `dialog.showOpenDialog`（按 `accept` 过滤）→ 同样附加；
   - 取消 → `DOM.setFileInputFiles({files: [], backendNodeId})` 释放 chooser。
4. 用户选择后 `AgentRunner.notifyUserFileChosen()` 往会话追加一条 `[应用事件]` 并自动起一轮；
   `browser_file_choose` 则给 agent 一个同步的"让用户选"入口。
5. 没有 `backendNodeId` 的 chooser（File System Access API）标记 `fillable=false`，
   UI 隐藏"选择文件…"，提示用户在页面内手动选择——不假装能代填。

**理由**：
- 原生对话框天然在 DOM/文本感知之外；不拦截就只能靠"页面有没有变化"反推，必然误判。
- 拦截后，"有没有弹出选择框、接受什么类型、是否还在等待"都变成结构化状态，agent 不需要看见系统窗口。
- 应用自己拥有对话框 → 选中路径已知 → 可以自动附加并主动通知，用户不用再描述"我选了哪张图"。

**后果**：
- ✅ 动态创建的 input、隐藏 input、跨域 iframe 里的 input（只要点击能触发 chooser）都能自动填入；
- ✅ 用户选完自动续跑，少一次"已上传"的往返；UI 有明确横幅告诉用户现在该做什么；
- ❌ 需要常驻一个 debugger 连接；DevTools 或另一个 CDP 客户端占用时会退化为原生框
  （记录 warning，工具仍会提示用户手动处理）；
- ❌ Electron 41 的 Chromium 没有 `Page.handleFileChooser`，取消只能靠空 `setFileInputFiles`；
- ❌ 自动续跑会在用户选择后立刻请求模型；若用户只是顺手传个文件，也会多一轮模型调用（可后续加设置开关）。

### ADR-14 · 点击必须可观测：报告落点与页面反应，纯图标控件必须能被看见

**背景**：2026-12-10 的贴吧删帖任务连续失败 3 次，同样的动作、同样的结论。PC 帖子页的"···"是
`div(32×32) > svg(24×24) > use(17×3)`，几何中心正好落在 `<use>` 那条 3px 的线上；贴吧组件在
`document` 上挂了守卫 `if (e.target.classList[0] !== 'ellipsis') 关闭菜单`，而 `<use>` 没有 class，
于是菜单"打开即被关掉"。删除项其实一直在：组件状态里 `permissionList` 就是
`[{name:'评论权限'},{name:'删除', action:'delete'}]`，脚本里也有确认弹窗和删除接口。
但 agent 看到的是"点了没反应"，于是把失败升级成"网页端已下线删帖"，把任务推回用户。

根因有三层，都不在页面本身：

1. **工具只回报 `clicked`**，不告诉模型"按在了哪个节点上"和"页面有没有反应"，而这两件事决定了
   下一步该"换个落点"还是"换个入口"；
2. **快照看不见纯图标控件**：`.more-action` 没有 text / label / role，class 也不在按钮词表里，
   被 `cursor:pointer` 兜底的过滤器丢掉，模型连"该点哪"都不知道；
3. **提示词在教模型放弃**："连续 2 次没前进就停止试错并汇报""确认没有入口就直接给结论"，
   正好把前两层的不确定性固化成"站点不支持"。

**决策**：

1. `browser_click` 改走 `pagePickPoint`：先算中心点，`elementFromPoint` 命中测试；中心落在无 class 的
   SVG 叶子（`use/path/rect/…`）或 <5px 的节点上时，在元素内试候选点，选一个命中"有身份"节点的；
   结果里写明 `moved off centre — the centre landed on a decorative node (<use>)`。
2. 派发前 `pageWatchStart` 装 `MutationObserver`，派发后 250ms 用 `pageWatchRead` 汇总 mutation 数、
   url/title 变化、新增文本。`changed=false` 时工具结果直接打印 `NO VISIBLE CHANGE` + 落点 + 下一步建议。
3. 快照把 `<svg><use href="#x">` 的符号名作为 `icon` 输出（`icon=#ellipsis`），并丢掉与图标容器重复的
   `<svg>` 镜像，让"图标按钮"在模型眼里和文字按钮一样可见。
4. 提示词改成"失败先换命中点 → 换入口 → 读脚本/接口"，只有"必须用户本人完成"才交还控制权，
   且禁止把"我没找到"写成"站点不支持"（要断言得有可验证证据）。

**理由**：

- "clicked 但没反应"是 agent 最贵的歧义：它无法区分"点歪了"和"功能不存在"，而两者的后续动作完全相反；
- 落点是可观测的，`elementFromPoint` 几行代码就能说清，成本远低于让模型去猜；
- 现代前端把按钮做成 `div > svg > use`，没有可读文本；不补这一步，模型对这类控件是"结构性失明"。

**后果**：

- ✅ 贴吧 PC 删帖入口重新可达：实测点击自动偏移 10px，菜单弹出，工具回报
  `page reacted (3 DOM mutation(s), new text "评论权限 删除")`；
- ✅ 所有"点了没反应"变成一句可读的事实，模型能自我纠正，不再把工具缺陷当站点结论；
- ✅ 顺带修掉后台标签页 `requestAnimationFrame` 被节流导致的点击卡住（`nextFrame` 现在 50ms 封顶）；
- ❌ 每次点击多约 250ms 的观察窗口；
- ❌ 导航型点击（提交/确认）在新页面上读不到 effect，只剩 tab url 变化（后续可补 `navigated` 标记）；
- ❌ 候选点仍可能全部不理想，此时保留中心点并如实报告"落点是 X"，不做静默假设。

### ADR-15 · 视口由 agent 控制（缩放），而不是靠"换手机版站点"

**背景**：面板宽度由用户的窗口布局决定（浏览器面板常只有 644 CSS px）。贴吧删帖任务里，
agent 两次把这个宽度当成"删除入口不存在"的原因，最后改走 `/mo/` 手机版。实测 644px 下
PC 页的 `permissionList` 里一直有 `删除`，菜单也能打开——真正原因是命中点（见 ADR-14）。
但"视口不可控"依然是真实缺口：响应式站点在该宽度下会合法地裁掉桌面控件。

**决策**：

1. 新增工具 `browser_zoom`（读 / 设 0.25–3），底层 `webContents.setZoomFactor`；
   `browser_state` / `browser_snapshot` 输出 `viewport WxH CSS px` 与 `zoom`。
2. `PageAutomation` 派发鼠标事件前把坐标从 CSS px 换算成 DIP：`getBoundingClientRect` 是
   CSS px，`sendInputEvent` 是 DIP，页面缩放把两者拉开；不换算就会"缩放后点击静默偏移"。
3. 提示词：入口被窄视口裁掉时**先缩放**再看，不再用手机版站点绕过布局；操作完 `factor=1` 恢复。

**理由**：缩放保持同一 URL、同一 DOM、同一语义，是"恢复桌面布局"；换手机版等于换了一个产品面
（功能更少、接口不同），属于换目标而不是解决问题。

**后果**：
- ✅ 实测 67% 时视口 644→961 CSS px，且同一套点击仍然准确（工具回报 `page reacted` + 菜单出现）；
- ❌ Chromium 的页面缩放是 per-site 的：换站点会回到 100%，agent 需要知道这一点；
- ❌ 不能模拟 devicePixelRatio / 移动端 UA（那要 CDP `Emulation.*`，未做）；
- ❌ agent 忘记恢复时，用户看到的页面仍是缩放状态（提示词要求恢复，但没有强制回滚）。

### ADR-16 · 工具调用必须有边界：超时、可取消、默认拒绝权限

**背景**：`AgentRunner` 只在两次工具之间检查 abort，`ToolRegistry.invoke` 没有超时。
一次 `executeJavaScript` 在后台标签页因 rAF 节流挂了 120 秒（实测），整轮就卡在那里，
用户点"停止"也没用。页面弹 `alert()` 会阻塞渲染进程，工具同样永远不返回。
另外 Electron 默认**批准**权限请求——对一个被 agent 驱动的浏览器，等于允许页面自己开麦克风。

**决策**：

1. `ToolRegistry` 给每次调用 60 秒预算（`defineTool(..., { timeoutMs })` 可覆盖）；
   超时返回可行动的文本（"页面可能被对话框/脚本阻塞" + 下一步），而不是静默等待。
2. abort 信号传进 `invoke`：中止时抛 `AbortError` 结束整轮，而不是伪装成一条工具结果。
3. `hardenBrowserSession`：默认拒绝一切权限请求，只放行 `clipboard-sanitized-write` 与 `fullscreen`；
   拒绝时打日志。

**后果**：
- ✅ 单次挂死不再拖死整轮；"停止"能立即生效；相机/麦克风/定位/通知不再被静默授予；
- ❌ 超时的 promise 仍在后台运行（没有把取消传播到页面里的调用）；
- ❌ 仍没有 JS 对话框拦截（`alert/confirm/prompt` 依然会阻塞，需要 CDP `Page.javascriptDialogOpening`）；
- ❌ 模型请求本身没有超时（只有用户中止），长尾请求仍可能长时间占住一轮。

### ADR-17 · 更新检查直读 GitHub Release，不引入 electron-updater

**背景**：需要"有新版就提示，用户可选下载"，而发布流程本来就会把三平台安装包挂到 GitHub Release。
`electron-updater` 能做自动下载/安装与差分更新，但要求 `publish` 配置、签名、以及与 Release 同步的
版本 feed；它会静默替换正在运行的程序，对一个还在快速迭代的桌面应用风险偏高。

**决策**：

1. 主进程直接请求 GitHub `/releases/latest`，比较 `tag_name` 与 `app.getVersion()`；
2. 只做**提示 + 下载安装包 + 启动安装程序**，不静默安装；下载复用浏览器分区的 `session.downloadURL`，
   进度/取消/保存目录沿用 `DownloadService`；
3. 下载完成计算文件 MD5 并连同路径写入 `update.json`；下次启动检查到同一版本时，文件存在且 MD5 一致
   就直接提示安装，避免重复下载；MD5 不一致（或文件缺失）则删除缓存、重新下载；
4. 启动路径不 await 网络：窗口创建后延后 1.2 秒再异步检查，失败只记状态、不弹错误框；
5. "不再提示"按版本持久化在独立的 `update.json`，不写 `settings.json`（避免与渲染进程保存覆盖）；
6. 版本比较手写 SemVer（`version.ts`），不新增运行时依赖。

**后果**：

- ✅ 版本号与下载链接只有一个事实来源（GitHub Release），发版流程不用改；运行时零新增依赖；
- ✅ 用户始终自己决定是否安装，不会被静默升级；
- ✅ 同一个版本的安装包只下载一次；安装前还会再校验 MD5；
- ❌ 没有差分下载与静默安装，每次是全量安装包；
- ❌ 匿名 GitHub API 限流为 60 次/小时/IP。按"每次启动最多一次 + 手动检查"设计，正常使用不会触发；
- ❌ 提示依赖仓库公开可读；私有仓库需要 `MY_AGENT_GITHUB_TOKEN`（发布版不应内置 token）。

## B. FAQ
**Q1：模型说"已经打开了页面"，但右边没变化？**
大概率是工具调用失败了但模型没看结果。展开那张工具卡片看 `error`。常见原因：
URL 不被允许（只放行 http/https）、页面加载超时、标签被并发关闭。

**Q2：为什么有的按钮点不动？**
五类原因：
1. 元素在 **iframe** 里——当前快照不跨 iframe（路线图里有）；
2. 元素在 **Shadow DOM** 里——`querySelectorAll` 找不到（开放 shadow root 已覆盖，闭合的不行）；
3. 元素尺寸为 0（靠伪元素撑起来的"假按钮"）——被可见性过滤掉了；
4. **几何中心落在绘制节点上**（`div > svg > use` 的图标按钮，中心正好是那根 3px 的线）——
   站点若按 `e.target` 分支，行为会和点外层元素完全不同；`browser_click` 会自动偏移并写明
   `moved off centre`，看这条就知道是不是这个原因；
5. 站点自己就没渲染这个入口（条件分支为 false）——此时点不动是正常的，先用 `browser_eval`
   读组件状态，不要用"找不到"推断"不支持"。

排查方式：看 `browser_click` 结果里的落点与 `NO VISIBLE CHANGE`；必要时用 CDP 对着那个 webview
`eval` 一下 `getBoundingClientRect()` 与 `document.elementFromPoint(x, y)`。

**Q3：能让智能体操作主窗口自己的界面吗？**
不能，而且是**结构性**不能：
工具只走 `BrowserService`，它只认后端里注册过的标签；`attachGuest()` 还会校验 `hostWebContents`
必须是主窗口，主窗口自己的 `webContents` 没有这个字段，永远对不上。

**Q4：支持多窗口吗？**
当前是单窗口单实例（`requestSingleInstanceLock`）。多窗口需要把 `BrowserService` 与 `MainWindow`
的对应关系改成"每窗口一套"，改动集中在 `Application` 与 `BrowserService`。

**Q5：会话/设置存在哪？怎么清空？**
`userData` 目录：开发态与安装版都是 `%APPDATA%\BrowserPilot`（由 `package.json` 的 `productName` 决定）。
其中 `settings.json` 在根上，会话在 `sessions\`（一会话一文件），网页缓存/Cookie 在 `web_cache\`。
设置面板"关于"里会显示这三个完整路径。删目录即重置；卸载时 `deleteAppDataOnUninstall: false`，所以卸载不会删。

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
不会。配置在 `userData`（`%APPDATA%\BrowserPilot\settings.json`），卸载器不删（`deleteAppDataOnUninstall: false`，已实测）；开发态与安装版还是同一个目录。
真正会清空它的只有两件事：手动删了 `%APPDATA%\BrowserPilot`，或用了清理工具。
现在的兜底：每次保存写一份 `settings.json.bak`，启动时主文件缺失会自动还原；启动日志会打印真实路径和 `sessions` / `web cache` 目录。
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
| **step** | 一次"模型请求 + 工具执行"的循环；单轮由预算（token / 时长 / 步数兜底）决定何时停止 |
| **hand-off** | 需要用户参与时 agent 结束本轮、等用户完成后回复再从历史断点继续的交互方式 |
| **CDP** | Chrome DevTools Protocol，用于调试/驱动页面，文件上传也走它 |
| **userData** | Electron 的应用数据目录（根下是 `settings.json`，子目录 `sessions\` 存会话、`web_cache\` 存网页缓存与 Cookie） |
