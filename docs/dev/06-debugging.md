# 06 · 调试与 CDP

项目内置了一个 **Chrome DevTools Protocol 端点**（默认端口 **9333**），目的是让"改代码的人/模型"
可以像调网页一样调这个 App：取值、断言、截图、连 DevTools 断点。

## 1. 它是什么

`src/main/config/cdp.ts`：

```ts
export const DEFAULT_CDP_PORT = 9333

export function enableCdp(options = {}): number | null {
  const port = resolveCdpPort(options)
  if (port === null) return null
  app.commandLine.appendSwitch('remote-debugging-port', String(port))
  // Chromium >= 111 会拒绝带 Origin 头的 CDP 握手，工具类客户端常带
  app.commandLine.appendSwitch('remote-allow-origins', '*')
  return port
}
```

在 `Application` 构造时调用（必须早于 `app.ready`），启动日志会打印：

```
[cdp] DevTools Protocol listening on 127.0.0.1:9333
```

### 1.1 开关策略

| 场景 | 是否开启 | 说明 |
| --- | --- | --- |
| 开发态（`pnpm dev` / `pnpm start` / `electron .`，未打包） | **开**，9333 | 可用 `CDP_PORT=9334` 换端口，`CDP_PORT=off` 关闭 |
| 打包后（安装版 / `pnpm package` 产物） | **关，且无法开启** | 环境变量也不生效 |

设计理由：CDP 意味着**本机任何进程都能控制这个 App**（读取页面、执行 JS、甚至代填表单）。
开发期它是生产力工具，生产期它是攻击面，所以发布版直接硬关闭——
判断依据只有 `app.isPackaged`，不读任何环境变量，避免"打包时随手设了个 CDP_PORT 就漏出去了"。

要在发布产物上排查问题，两条路：

```bash
# 1) 用未打包的 electron 跑同一份 out/（= 开发态，CDP 可用）
node_modules/.bin/electron .

# 2) 临时改 src/main/config/cdp.ts 重新打包（只在本机验证，不要提交）
```

设置面板 → 关于 里会显示当前实际端口，方便确认"到底开没开"。

## 2. 能看到什么

打开 <http://127.0.0.1:9333/json/list> 会看到两类 target：

```json
[
  { "type": "webview", "title": "百度一下，你就知道", "url": "https://www.baidu.com/" },
  { "type": "page",    "title": "BrowserPilot",
    "url": "file:///.../out/renderer/index.html" }
]
```

| target | 是什么 | 能干什么 |
| --- | --- | --- |
| `page` | 应用外壳（React UI） | 改 store、读 DOM、截图、性能分析 |
| `webview` | 右侧浏览器里的每一个标签页 | 检查页面结构、模拟点击、读控制台（**和真实用户看到的完全一致**） |

这正是"让大模型直接调试前端页面"的关键：**同一个端口既能看 UI，也能看被嵌入的网页**。

## 3. 命令行小工具

`scripts/cdp.mjs`（无第三方依赖，用 Node 22 自带的 `fetch` + `WebSocket`）：

```bash
pnpm cdp list                                  # 列出所有 target
pnpm cdp eval "document.title"                 # 在 UI 里求值
pnpm cdp eval "location.href" --url baidu      # 按 url/title 子串选中 webview
pnpm cdp eval "document.querySelectorAll('.tab').length" --type page
pnpm cdp shot ./tmp/ui.png                     # 截图（自动建目录）
pnpm cdp eval "1+1" --port 9334                # 指定端口
```

选项：

| 选项 | 说明 |
| --- | --- |
| `--type <page\|webview>` | 按类型选：`page` = 应用 UI，`webview` = 右侧浏览器标签页 |
| `--file <路径>` | 从文件读表达式（多行脚本/复杂断言用），例：`pnpm cdp eval --file .\\tmp\\check.js` |
| `--url <子串>` | 按 `url`/`title` 匹配目标（最常用：`--url example` 选某个标签页） |
| `--target <序号>` | 按 `/json/list` 的下标选（下标会变，脚本里建议用 `--url`） |
| `--port <n>` | 指定端口，默认 `9333` 或环境变量 `CDP_PORT` |

求值默认 `awaitPromise: true` + `returnByValue: true`，所以可以直接写：

```bash
pnpm cdp eval "window.api.settings.get()"
pnpm cdp eval "new Promise(r => setTimeout(() => r(document.readyState), 500))"
```

## 4. 典型工作流

### 4.1 改完 UI 立刻验证

```bash
pnpm dev                      # 终端 A
pnpm cdp shot ./tmp/after.png # 终端 B
pnpm cdp eval "document.querySelector('.chat-hint').textContent"
```

比"肉眼盯着窗口找"快，而且截图可以直接贴进 PR。

### 4.2 断言 Agent 真的动了页面

```bash
pnpm cdp eval "location.href" --url example
# "https://example.com/"
pnpm cdp eval "document.title" --url example
# "Example Domain"
```

### 4.3 复现"某个按钮点不动"

1. `pnpm cdp list` 找到那个标签页的 target；
2. `--url <域名>` 对着它 eval，检查元素是否可见（`getBoundingClientRect()`）；
3. 对比 `browser_snapshot` 的输出——如果快照里没有它，多半被 `pageSnapshot` 的可见性过滤掉了。

### 4.4 主进程（Agent 循环）调试

CDP 只管渲染进程。主进程用 Node inspector：

```bash
# 方式一：VS Code（推荐）—— 直接 F5 选 "Electron: Dev (main + renderer)"
# 方式二：手动
node_modules/.bin/electron-vite dev --watch --sourcemap --inspect=5858
# 然后 chrome://inspect 或 VS Code "Electron: Main (attach 5858)"
```

## 5. VS Code 配置对应关系

`.vscode/launch.json`：

| 配置 | 作用 | 端口 |
| --- | --- | --- |
| `Electron: Dev (main + renderer)` | 用 `electron-vite dev` 起应用，带 `--inspect`（主进程可断点） | 主 5858 / CDP 9333 |
| `Electron: Main (attach 5858)` | 附加主进程，`src/main/**` 可断点 | 5858 |
| `Electron: Renderer (attach 9333)` | 用 chrome 调试器附加 UI | 9333 |
| `Electron: Preview built app` | 先 build 再调生产产物 | 5859 / 9333 |
| `Electron: Full debug` | 三合一 compound | — |

> 这些配置都带了 `"ELECTRON_RUN_AS_NODE": null`，用于清掉某些 IDE 终端里继承的这个变量，
> 否则 Electron 会以纯 Node 身份运行，报 `Cannot read properties of undefined (reading 'requestSingleInstanceLock')`。

## 6. 常见坑（都是真实踩过的）

### 6.1 应用启动后立刻退出，退出码 0，无窗口无日志

**第一嫌疑：环境里带着 `ELECTRON_RUN_AS_NODE=1`。** 这时 Electron 以纯 Node 身份运行，
不初始化 app，进程直接以 0 退出（打包版甚至不会创建 userData 目录）。
某些 IDE / 代理工具会把它注入终端环境；本项目 `.vscode/launch.json` 已显式清除它。

```powershell
Write-Host $env:ELECTRON_RUN_AS_NODE   # 有输出就先清掉
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

**第二嫌疑：单实例锁被强杀进程残留。** 确认没有别的实例在跑时，清掉 userData 再试：

```powershell
Get-Process BrowserPilot, electron -ErrorAction SilentlyContinue | Stop-Process -Force
Remove-Item "$env:APPDATA\BrowserPilot" -Recurse -Force
```

自动化脚本建议：`Remove-Item Env:ELECTRON_RUN_AS_NODE`，并用 `MY_AGENT_USER_DATA` 指向临时目录。

### 6.2 `ELECTRON_RUN_AS_NODE=1` 的报错形态

除了 6.1 的"静默退出"，它还表现为 `Cannot read properties of undefined (reading 'requestSingleInstanceLock')`
或 `Cannot read properties of undefined (reading 'getPath')`——因为 `require('electron').app` 不存在。
临时解决：`Remove-Item Env:ELECTRON_RUN_AS_NODE`；长期解决：写进 launch.json（已做）。

### 6.3 端口被占用

9333 被别的进程占了，Electron 会静默改用随机端口（日志里 `DevTools listening on ws://...:xxxxx`）。
`pnpm cdp list` 连不上就换 `--port`，或先 `Get-NetTCPConnection -LocalPort 9333` 查占用。

### 6.4 CSP 把远程脚本挡住

`src/renderer/index.html` 的 meta CSP 限制 `script-src 'self'`、`img-src 'self' data: https:`。
如果你新增了远程字体/图标，需要同步放行，否则控制台会报 `Refused to load ...`。

### 6.5 发布版没有 CDP 是"设计如此"，不是 bug

打包后 9333 一定连不上，即使显式设了 `CDP_PORT`——发布版是硬关闭的。
如果误以为"打包版也能 CDP 调试"而去连，会得到 `Connection refused`，别去改端口，改法见 1.1 节的两条路。

### 6.6 测试/自动化不要动真实 profile

所有数据都在 `userData` 里：`settings.json` 在根上，会话在 `sessions\`（一会话一文件），网页缓存/Cookie 在 `web_cache\`。
写脚本清目录前先确认路径，或直接换 profile：

```powershell
$env:MY_AGENT_USER_DATA = "$env:TEMP\bp-profile-test"   # 独立的 userData
node_modules\electron\dist\electron.exe .
```

`MY_AGENT_USER_DATA` 只影响当前进程，不会改用户真实配置；卸载/重装本身也不会删配置
（详见 `07-packaging.md` 与 `02-ipc-and-data.md` 6.1）。
### 6.7 调用模型立刻失败（`fetch failed` / `ECONNRESET`）

如果"测试连接"立刻报错（几毫秒），而浏览器能打开同一个网站，多半是网络在做 **TLS 指纹**拦截：

```powershell
# 当前传输层（启动日志里也有）
LLM_TRANSPORT=chromium pnpm dev     # 默认
LLM_TRANSPORT=node     pnpm dev     # 对照：Node 的 TLS 栈
```

判断依据：TCP 能连（`Test-NetConnection api.deepseek.com -Port 443` 为 True），
但 Node 侧 TLS 握手被 RST，而 Chromium 侧正常。详见 `04-agent.md` 2.6 节的实测数据。

如果两种栈都超时（连 TCP 都不通），那是网络直接封了目标域名，只能走代理。

### 6.8 F5 / `pnpm dev` 启动后窗口空白（`ERR_CONNECTION_REFUSED`）

**现象**：VS Code 按 F5（或 `pnpm dev`）后 Electron 窗口空白，终端 / 调试控制台出现：

```
Failed to load URL: http://localhost:5173/ with error: ERR_CONNECTION_REFUSED
UnhandledPromiseRejectionWarning: Error: ERR_CONNECTION_REFUSED
```

**原因**：Node 17+ 在 Windows 上会把 `localhost` 优先解析成 `::1`，Vite 默认 `host: 'localhost'`
可能只绑定 IPv6 回环；Electron/Chromium 去连 `127.0.0.1` 时被拒绝。

**修复**：`electron.vite.config.ts` 的 renderer 段显式绑定 IPv4：

```ts
renderer: {
  server: { host: '127.0.0.1', port: 5173 },
  // ...
}
```

这样 `ELECTRON_RENDERER_URL` 也会是 `http://127.0.0.1:5173/`。另外 `MainWindow.load()`
对 dev server 做了 12 次 × 500ms 的重试，避免"Electron 比 Vite 早几百毫秒"的偶发白屏；
最终失败会打 `[window] renderer failed to load:`，而不是抛未处理的 Promise。

排查命令：

```powershell
Get-NetTCPConnection -State Listen -LocalPort 5173   # 期望 127.0.0.1，不是 ::1
Invoke-WebRequest http://127.0.0.1:5173/ -UseBasicParsing | Select-Object StatusCode
```

## 7. 排错决策表

| 现象 | 先看 | 多半是 |
| --- | --- | --- |
| 窗口空白 | DevTools Console（Ctrl+Shift+I） | 渲染进程异常 / CSP / preload 路径错 |
| F5 / `pnpm dev` 后窗口空白，终端 `ERR_CONNECTION_REFUSED` | 5173 监听的是 `127.0.0.1` 还是 `::1` | dev server 绑到了 IPv6，见 6.8 |
| 右侧浏览器不出现 | `pnpm cdp list` 有没有 `webview` target | 分区/`webviewTag` 未开 / attach 没触发 |
| 工具调用报 "browser is not ready yet" | 主进程日志 | 后端还在启动，或切换后端时正在重启 |
| 模型不回话 | 网络面板没有，因为请求在主进程 | 看主进程 stdout 的 `HTTP xxx` 错误 |
| 点不动按钮 | `browser_snapshot` 输出里有没有它 | 元素不可见/在 iframe 里（当前不支持跨 iframe） |
