# 开发文档索引

> 这份文档面向"要改这个项目的人"（包括未来的你，以及被叫来改代码的 AI）。
> 目标是：**看完能回答"某个功能到底在哪个文件里、为什么这么写、改它要动哪里"**，而不只是知道怎么启动。

## 从哪里开始

| 你想… | 先看 |
| --- | --- |
| 5 分钟搞清楚这项目在干什么 | [01-architecture.md](dev/01-architecture.md) |
| 加一个 IPC 接口 / 改数据存储 | [02-ipc-and-data.md](dev/02-ipc-and-data.md) |
| 改浏览器行为（标签页、导航、点击） | [03-browser-backend.md](dev/03-browser-backend.md) |
| 改提示词 / 加工具 / 换模型 | [04-agent.md](dev/04-agent.md) |
| 改界面、加组件 | [05-renderer.md](dev/05-renderer.md) |
| 连 CDP 调试、下断点 | [06-debugging.md](dev/06-debugging.md) |
| 出安装包、接签名、上 CI | [07-packaging.md](dev/07-packaging.md) |
| 加一种浏览器实现 / 迁移目录结构 | [08-extending.md](dev/08-extending.md) |
| 想知道"为什么不用 X" | [09-decisions.md](dev/09-decisions.md) |
| 改 CI、配分支保护、发版 | [10-ci-cd.md](dev/10-ci-cd.md) |

## 文档清单

| 文件 | 内容 |
| --- | --- |
| [01-architecture.md](dev/01-architecture.md) | 技术栈、进程模型、目录结构、启动时序、一次对话的完整链路 |
| [02-ipc-and-data.md](dev/02-ipc-and-data.md) | IPC 通道全表、`window.api` 契约、数据模型、持久化与状态同步 |
| [03-browser-backend.md](dev/03-browser-backend.md) | `IBrowserBackend` 抽象、webview 挂载时序、事件流、页面自动化与 ref 协议、文件选择框拦截、WebContentsView、下载 |
| [04-agent.md](dev/04-agent.md) | 系统提示词、工具注册表、21 个工具、Agent 循环、OpenAI 兼容流式客户端 |
| [05-renderer.md](dev/05-renderer.md) | 组件树、zustand store、消息渲染、`<webview>` 宿主、样式体系 |
| [06-debugging.md](dev/06-debugging.md) | CDP 9333 的设计与用法、`scripts/cdp.mjs`、VS Code 调试、常见坑 |
| [07-packaging.md](dev/07-packaging.md) | electron-builder 配置、产物、图标、签名、镜像、CI、打包工具选型 |
| [08-extending.md](dev/08-extending.md) | 加后端、加工具、换供应商、加截图、迁移 `frontend/` 的方案 |
| [09-decisions.md](dev/09-decisions.md) | 设计决策记录（ADR）与 FAQ |
| [10-ci-cd.md](dev/10-ci-cd.md) | 分支模型与分支保护、CI 工作流、tag 自动发布、CHANGELOG 生成与排障 |

## 一分钟速览

- **形态**：Electron 桌面应用，单窗口三栏（会话 / 对话 / 内嵌浏览器）。
- **智能体在哪跑**：**主进程**。渲染进程只有 UI，模型密钥、HTTP 请求、工具执行都在主进程。
- **浏览器怎么被控制**：主进程通过 `webContents.executeJavaScript()` 在 guest 页面里跑"快照/点击/输入/滚动"脚本；
  文件上传与文件选择框走 `webContents.debugger`（`DOM.setFileInputFiles` + `Page.fileChooserOpened`）。
- **两种浏览器实现**：`webview`（默认，渲染进程挂标签）与 `WebContentsView`（原生视图），运行时切换。
- **模型调用**：OpenAI 兼容 `/chat/completions`，手写 SSE 解析，不依赖任何 SDK。
- **调试**：开发态自带 CDP，端口 **9333**，可以像调网页一样调 App 和里面的网页。
