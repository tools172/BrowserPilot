# 07 · 打包与发布

## 1. 命令

```bash
pnpm build      # 类型检查 + 三份产物到 out/
pnpm package    # build + 生成免安装目录 release/win-unpacked/
pnpm dist       # build + 生成安装包（当前平台）
pnpm dist:win   # 指定只出 Windows 包
```

首次执行会下载 Electron 运行时与 NSIS 工具链（见第 5 节镜像配置）。

## 2. 配置：`electron-builder.yml`

```yaml
appId: com.browserpilot.app
productName: BrowserPilot
copyright: Copyright © 2026 BrowserPilot

directories:
  output: release
  buildResources: build        # 图标等构建资源

files:                          # asar 里只放运行期需要的东西
  - out/**/*
  - package.json
  - '!**/*.map'
  - '!**/*.ts'

asar: true
npmRebuild: false               # 纯 JS 依赖，没有原生模块要重编

win:
  icon: build/icon.ico
  target: [{ target: nsis, arch: [x64] }]
  artifactName: ${productName}-${version}-${arch}-setup.${ext}

nsis:
  oneClick: false                       # 出向导式安装器，而不是一键装
  perMachine: false                     # 装到当前用户，不需要管理员
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
  createStartMenuShortcut: true
  shortcutName: BrowserPilot
  deleteAppDataOnUninstall: false       # 卸载保留会话/设置

mac:
  icon: build/icon.png
  category: public.app-category.productivity
  target: [dmg]

linux:
  icon: build/icon.png
  target: [AppImage]
  category: Utility
```

几个容易踩的点：

| 配置 | 说明 |
| --- | --- |
| `files` 只写 `out/**/*` | 源码、`docs/`、`scripts/`、`node_modules` 都不进包；asar 只有 ~330KB |
| `npmRebuild: false` | 没有原生依赖，跳过重建能省 30s+，也避免 pnpm 结构被误判 |
| `main` 字段 | 必须指向 `./out/main/index.js`（`package.json`），否则安装后白屏 |
| `productName` | 决定 exe 名、开始菜单名、以及**打包态的 userData 目录名** |
| `perMachine: false` | 安装不需要 UAC；企业内批量部署再改 `true` |

## 3. 产物

```
release/
├─ win-unpacked/                    # 免安装版，双击 BrowserPilot.exe 直接跑
│  ├─ BrowserPilot.exe              # ~222 MB（含 Chromium）
│  └─ resources/app.asar            # ~335 KB（我们的代码）
├─ BrowserPilot-0.2.1-windows-x64-setup.exe  # NSIS 安装包 ~106 MB
└─ BrowserPilot-0.2.1-windows-x64-setup.exe.blockmap  # 本地生成，发布时不上传
```

> `.blockmap` 与 `latest*.yml` 是 `electron-updater` 的差分/版本元数据；本项目没有接入
> `electron-updater`，而是直接读 GitHub Release 做版本检查（见 3.1）。因此这些文件本地仍会生成，
> 但不会出现在 GitHub Release 里；发布页只有三个平台的安装包与 `SHA256SUMS.txt`。

### 3.1 应用内更新检查（GitHub Release）

应用启动后会异步请求 `https://api.github.com/repos/tools172/BrowserPilot/releases/latest`，
比较 `tag_name` 与 `app.getVersion()`，发现新版本时弹窗提示。它**不是**自动更新器：

- 只提示并下载安装包，由用户运行安装包完成升级；不会静默替换正在运行的程序；
- 下载中可最小化成进度条，下载完成自动提示「立即安装 / 取消」；
- 下载完成的安装包路径、大小与 MD5 写入 `update.json`：下次启动检查到同一版本时先核对 MD5，
  通过就跳过下载直接提示安装；文件缺失或被改动则删除缓存、重新下载；
- 版本号与 Release 资产就是唯一事实来源，所以发版必须走 `10-ci-cd.md` 的流程；
- `/releases/latest` 会跳过 draft 与预发布版，因此预发布 tag（`v0.3.0-beta.1`）不会把稳定版用户引到 beta；
- 安装包按 `electron-builder.yml` 的 `artifactName` 命名并匹配：文件名包含
  `windows` / `macos` / `linux` 与架构，扩展名分别是 `.exe` / `.dmg` / `.AppImage`；
  更新检查按扩展名筛选，再按 `x64` / `arm64` 优先挑；匹配不到时按钮退化为"打开发布页"。

检查在窗口显示之后才发起（`UpdateService.startupCheck()` 里延后 1.2 秒且不 `await`），
网络失败只写日志与设置面板状态，不阻塞启动、不弹错误框。开发态默认关闭启动检查，
`MY_AGENT_UPDATE_CHECK=1` 可强制开启；`MY_AGENT_UPDATE_API` 可以指向本地 mock
（返回与 GitHub `/releases/latest` 同构的 JSON）来验证提示与下载流程。

**没有代码签名**意味着 Windows SmartScreen 会提示"未知发布者"、macOS 需要右键打开；
更新提示只负责把安装包交到用户手里，不能消除这些系统提示。

## 4. 图标

`build/icon.ico`（多尺寸 16–256）与 `build/icon.png`（512×512，mac/linux 用）。
当前图标是脚本生成的：圆角渐变底 + 缺口圆环 + 中心点，呼应界面里的 `◎`。

要换成正式图标：直接替换这两个文件即可，electron-builder 会自动写进 exe / dmg / AppImage。
但注意：**窗口标题栏和任务栏图标来自 exe 资源**，而 macOS 的 Dock 图标来自 `icon.png`。

## 5. 网络与镜像（国内环境必看）

Electron 二进制和 NSIS 工具链默认从 GitHub 拉，国内经常超时。设置环境变量即可：

```bash
# Windows PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
pnpm dist
```

缓存位置：

- Electron 运行时：`%LOCALAPPDATA%\electron\Cache`
- electron-builder 工具：`%LOCALAPPDATA%\electron-builder\Cache`

清理缓存后首次打包会重新下载（≈150MB + 20MB）。

## 6. 代码签名

| 平台 | 现状 | 上线前要做 |
| --- | --- | --- |
| Windows | 无证书，`signing is skipped` | 买 OV/EV 证书，配置 `win.certificateFile` + `CSC_KEY_PASSWORD`，并恢复签名 |
| macOS | 无签名 | `mac.identity` + `notarize`（公证），否则用户需要右键打开 |
| Linux | 不需要 | — |

没签名会触发 SmartScreen 的"未知发布者"提示，这是正常的；内部分发可以先接受。

## 7. CI / CD

打包已经接好 GitHub Actions，日常不需要手动跑 `pnpm dist`：

| 工作流 | 触发 | 做什么 |
| --- | --- | --- |
| `ci.yml` | push `dev`、PR 到 `main` | 类型检查、构建、三平台构建、校验 PR 只能来自 `dev` |
| `release.yml` | push `vX.Y.Z` tag | 校验版本与 tag → 三平台打包 → 创建 GitHub Release → 把 CHANGELOG 同步回 `dev` |

本地等价于 CI 的检查：

```bash
pnpm install --frozen-lockfile
pnpm build
```

分支保护、发版步骤、签名密钥与排障见 [10-ci-cd.md](10-ci-cd.md)。

注意两点：

1. **不要在 CI 里跑 GUI 冒烟测试**（无显示器）。要测就用 CDP + xvfb（Linux）或直接跳过。
2. 产物在 `release/`；release 工作流只上传安装包，不会把 `win-unpacked/` 传上去。

## 8. 打包工具选型：我的判断

| 方案 | 优点 | 缺点 | 适合 |
| --- | --- | --- | --- |
| **electron-builder**（当前） | 生态最成熟；NSIS/DMG/AppImage 一行配置；`electron-updater` 增量更新；pnpm 支持好 | 配置项多，报错信息偶尔晦涩；文档偏旧 | **推荐**：桌面分发、要自动更新、要多平台 |
| electron-forge | 官方出品，`make` 抽象干净，Vite/Webpack 模板齐全；publisher 体系优雅 | maker 生态比 builder 小；NSIS 定制不如 builder 灵活 | 团队更看重"官方背书 + 模板化" |
| electrobun | 基于 Bun，启动快、包体小 | 生态很新，Electron API 兼容性有限 | 愿意为体积/启动速度冒险 |
| Tauri | 包体 ~10MB，内存低 | 用的是系统 WebView，**没有 `<webview>` 标签这种"内嵌浏览器"能力**，Chromium 版本随系统漂移 | 不适合本项目（我们的核心就是内嵌 Chromium） |

**结论：这个项目继续用 electron-builder**。理由是这个项目的分发需求（Windows 安装包、将来加自动更新）
正好落在 builder 最成熟的地方；而 Tauri 那种"省体积"的收益，会以失去"可编程的内嵌浏览器"为代价。

如果哪天要做：
- **静默 / 差分自动更新** → 现有 GitHub Release 检查已经覆盖"提示 + 下载安装包"；若要让应用自己
  下载并安装（`electron-updater`），需要加 `publish` 配置、用 `blockmap` 做差分，并决定是否保留
  现在这套检查（两套版本源应二选一，避免同一版本被提示两次）；
- **多平台** → 在 mac/linux 的 CI runner 上跑 `pnpm dist`（不要交叉编译，签名与 dmg 工具链会出问题）；
- **体积优化** → 先用 `asarUnpack` 拆分大文件，再看 `electron-builder` 的 `compression: maximum`，
  最后才考虑换内核。

## 9. 打包后的验证清单

> 发布版**没有 CDP**（见 `09-decisions.md` ADR-8），所以打包产物不能用 `pnpm cdp` 检查。
> 想用 CDP 验证，跑未打包形态：`node_modules/.bin/electron .`（同一份 `out/`，属于开发态）。

```powershell
# 1. 能启动（用干净 userData，避免上次强杀留下的单实例锁）
Remove-Item "$env:APPDATA\BrowserPilot" -Recurse -Force -ErrorAction SilentlyContinue
Start-Process release\win-unpacked\BrowserPilot.exe
Start-Sleep -Seconds 8
Get-Process BrowserPilot                       # 应该活着

# 2. 安全回归：发布版不得暴露调试端口
Get-NetTCPConnection -LocalPort 9333 -State Listen -ErrorAction SilentlyContinue   # 期望：空
# 即使显式设置环境变量也必须打不开：
$env:CDP_PORT="9333"; Start-Process release\win-unpacked\BrowserPilot.exe          # 仍然不监听

# 3. 安装包能装、装完能起
release\BrowserPilot-0.2.1-windows-x64-setup.exe

# 4. 更新检查（可选，用本地 mock 避免依赖真实 Release）
$env:MY_AGENT_UPDATE_CHECK="1"
$env:MY_AGENT_UPDATE_API="http://127.0.0.1:18080/repos/tools172/BrowserPilot/releases/latest"
Start-Process release\win-unpacked\BrowserPilot.exe   # 期望：几秒后弹出「发现新版本」
```

第 1 步的"干净 userData"很重要——如果上一次是强杀的，会残留单实例锁，导致**双击没反应**。
这是本地验证时最常见的假故障（详见 `06-debugging.md` 6.1）。

