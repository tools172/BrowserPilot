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

| 场景 | 默认 | 覆盖方式 |
| --- | --- | --- |
| 开发态（`pnpm dev` / `pnpm start`，未打包） | **开**，9333 | `CDP_PORT=9334 pnpm dev` |
| 打包后（安装版） | **关** | `CDP_PORT=9333 BrowserPilot.exe` 显式开启 |
| 想彻底关掉（开发态） | — | 把 `CDP_PORT` 设成非数字，例如 `CDP_PORT=off` |

设计理由：CDP 意味着**本机任何进程都能控制这个 App**（读取页面、执行 JS）。
开发期它是生产力工具，生产期它是攻击面，所以默认只在未打包时打开。

设置面板 → 关于 里会显示当前实际端口，方便确认"到底开没开"。

## 2. 能看到什么

打开 <http://127.0.0.1:9333/json/list> 会看到两类 target：

```json
[
  { "type": "webview", "title": "百度一下，你就知道", "url": "https://www.baidu.com/" },
  { "type": "page",    "title": "MyAgentApp",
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

**最常见原因是 Chromium 的单实例锁 + 上一次进程被强杀**：
`SingletonLock` 记录了旧 PID，而 PID 已被系统复用，新进程误判"已有实例在跑"，于是安静地 `app.quit()`。

排查/解决：

```powershell
Get-Process BrowserPilot, electron -ErrorAction SilentlyContinue | Stop-Process -Force
Remove-Item "$env:APPDATA\my-agent-app" -Recurse -Force     # 开发态
Remove-Item "$env:APPDATA\BrowserPilot" -Recurse -Force     # 打包后（productName）
```

自动化脚本里最好每次用干净的 userData 启动，别用 `kill -9` 收尾。

### 6.2 `ELECTRON_RUN_AS_NODE=1`

某些 IDE / 代理工具会把它塞进环境变量。表现就是 6.1 里那句 `requestSingleInstanceLock` 报错。
临时解决：`Remove-Item Env:ELECTRON_RUN_AS_NODE`；长期解决：写进 launch.json（已做）。

### 6.3 端口被占用

9333 被别的进程占了，Electron 会静默改用随机端口（日志里 `DevTools listening on ws://...:xxxxx`）。
`pnpm cdp list` 连不上就换 `--port`，或先 `Get-NetTCPConnection -LocalPort 9333` 查占用。

### 6.4 CSP 把远程脚本挡住

`src/renderer/index.html` 的 meta CSP 限制 `script-src 'self'`、`img-src 'self' data: https:`。
如果你新增了远程字体/图标，需要同步放行，否则控制台会报 `Refused to load ...`。

### 6.5 生产环境不要随手开 CDP

打包版默认关闭是有意的。要开就显式传 `CDP_PORT`，并在用完后关掉——开启期间本机任何程序都能读你的页面和会话。

## 7. 排错决策表

| 现象 | 先看 | 多半是 |
| --- | --- | --- |
| 窗口空白 | DevTools Console（Ctrl+Shift+I） | 渲染进程异常 / CSP / preload 路径错 |
| 右侧浏览器不出现 | `pnpm cdp list` 有没有 `webview` target | 分区/`webviewTag` 未开 / attach 没触发 |
| 工具调用报 "browser is not ready yet" | 主进程日志 | 后端还在启动，或切换后端时正在重启 |
| 模型不回话 | 网络面板没有，因为请求在主进程 | 看主进程 stdout 的 `HTTP xxx` 错误 |
| 点不动按钮 | `browser_snapshot` 输出里有没有它 | 元素不可见/在 iframe 里（当前不支持跨 iframe） |
