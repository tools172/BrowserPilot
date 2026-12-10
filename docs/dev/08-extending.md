# 08 · 扩展指南

## 1. 新增一种浏览器后端

假设要做 `BrowserView`（旧 API）或某个自定义 WebContents 容器。

**第 1 步**：`shared/types.ts`

```ts
export type BrowserBackendKind = 'webview' | 'webcontentsview' | 'mybackend'
```

**第 2 步**：新建 `src/main/browser/backends/MyBackend.ts`

```ts
export class MyBackend extends BaseBrowserBackend {
  readonly kind = 'mybackend' as const
  static isSupported(): boolean { return true }

  protected async createView(tab: ManagedTab): Promise<void> {
    // 1) 创建视图并挂到窗口（或通知渲染进程挂）
    // 2) 拿到 webContents 后立刻 this.attachWebContents(tab.id, wc)
    // 3) 触发首次导航：await wc.loadURL(tab.url)
  }

  protected async destroyView(tab: ManagedTab): Promise<void> {
    // 释放原生资源；必须容忍"已经没了"的情况
  }

  // 可选：切换前台标签时显隐、面板尺寸变化时重排
  protected override onActiveChanged(tab: ManagedTab): void {}
  override setBounds(rect: Rect): void { super.setBounds(rect); /* 重排 */ }
}
```

**第 3 步**：`BrowserBackendFactory` 里注册

```ts
this.register({
  kind: 'mybackend',
  label: 'My backend',
  supported: MyBackend.isSupported(),
  create: () => new MyBackend()
})
```

**第 4 步（仅当视图需要由渲染进程挂载时）**：如果和 webview 一样由渲染进程创建，
让 `WebviewHost` 在 `browser.backend === 'mybackend'` 时也渲染 `<webview>`（或新的宿主组件），
并在 `dom-ready` 里调 `api.browser.attach()`。

**不需要改**：`BrowserService`、`BrowserToolkit`、`AgentRunner`、系统提示词、所有 UI 组件。
设置面板会自动多出一个选项，因为选项来自 `browser.availableBackends()`。

## 2. 新增一个工具

以"页内查找"为例，三处改动：

```ts
// 1) pageScripts.ts —— 自包含的页面脚本
export function pageFind(text: string): unknown {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  // ...找到第一个命中的文本节点，scrollIntoView，返回坐标
}

// 2) PageAutomation.ts —— 包一层
find(text: string) {
  return this.run(`(${pageFind.toString()})(${JSON.stringify(text)})`)
}

// 3) BrowserService.ts —— 门面
async findInPage(text: string, tabId?: string) {
  const page = await this.requireBackend().getAutomation(this.resolveTabId(tabId))
  return page.find(text)
}

// 4) BrowserToolkit.ts —— 给模型看
this.findTool(),

private findTool(): AgentTool {
  return defineTool(
    'browser_find',
    'Find text on the page and scroll to the first match.',
    objectSchema({ text: { type: 'string' }, tab_id: TAB_ID }, ['text']),
    async (args) => {
      const result = await this.browser.findInPage(requireString(args, 'text'), readString(args, 'tab_id'))
      return result.found ? `found, scrolled to y=${result.y}` : 'not found'
    }
  )
}
```

注意：

- 工具描述要写"什么时候用它"，而不只是"它是什么"——这直接决定模型选工具的准确率；
- 返回文本要短，并且尽量带"当前状态"（URL / 位置 / 数量），减少后续追问；
- 失败时返回错误文本（`isError: true`）而不是抛异常，让模型自己纠正。

## 3. 换模型供应商

只要兼容 OpenAI Chat Completions，改设置即可，不需要改代码：

| 供应商 | Base URL | 备注 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com` | 默认预填，模型 `deepseek-flash`（或 `deepseek-v4-pro`） |
| OpenAI | `https://api.openai.com/v1` | — |
| Ollama（本地） | `http://127.0.0.1:11434/v1` | `apiKey` 随便填，模型名如 `qwen2.5:14b` |
| vLLM / LM Studio | `http://127.0.0.1:8000/v1` | 需要模型支持 tool calling |
| OpenRouter | `https://openrouter.ai/api/v1` | 模型名带前缀，如 `anthropic/claude-sonnet-4` |

需要改代码的情况：

- 服务要求额外请求头（如 `HTTP-Referer`）→ `OpenAiCompatibleClient.headers()`；
- 服务用非标准字段（如 `max_completion_tokens`）→ 请求体构造；
- 服务不支持 `tools` → 需要退化成"用 JSON 文本协议让模型输出工具调用"，工作量较大，不建议。

## 4. 加"页面截图"（多模态）

现在的链路只有文本，加截图要动三处：

1. `PageAutomation.capture()` → `wc.capturePage()` → `NativeImage.toPNG()` → base64；
2. 工具返回 `image/png` 的 data URL，并在 `ChatMessage` 上增加 `attachments?: { mime, data }[]`；
3. `buildMessages()` 把附件转成 OpenAI 的 `content: [{type:'text'},{type:'image_url'}]`；
   渲染端在气泡里 `<img src={dataUrl}>`。

注意 token 成本：一张 1280×800 截图按 500–1500 token 计，建议默认关闭、按需触发。

## 5. 数据存储升级

给 `ChatMessage` 加字段是安全的（JSON 存的是整对象，旧数据只是缺字段）。
但给 `Session` 改**结构**（例如把 messages 拆成 events）需要迁移：

```ts
// SessionStore.load()
for (const raw of data.sessions ?? []) {
  this.sessions.set(raw.id, migrateSession(raw))   // 兼容旧结构
}
```

因为 `JsonFileStore.read()` 会深合并默认值，加配置项不需要迁移代码。

## 6. 目录结构：`src/renderer` 还是根目录 `frontend/`？

这是社区里常被问的问题，结论先给：**这个项目继续用 `src/renderer`**。

### 6.1 两种布局的实际差异

| | `src/{main,preload,renderer}`（当前） | `frontend/` + `backend/` |
| --- | --- | --- |
| 来源 | **electron-vite / electron-forge 官方模板**的约定 | Web 全栈项目 / monorepo 的习惯 |
| 构建工具 | 一个 `electron.vite.config.ts`，三份 config 并列 | 通常要两套构建配置（前端一套、Electron 一套） |
| 类型共享 | `src/shared` 直接被三层 import，一套 tsconfig 引用即可 | 要么复制类型，要么建 workspace 包 |
| 入口识别 | electron-vite 默认找 `src/renderer/index.html` | 需要显式配置 `renderer.build.rollupOptions.input` |
| 心智负担 | "一个应用，三个执行环境" | "一个前端 + 一个后端"，更像 Web 项目 |
| 何时更合适 | 前端只在 Electron 里跑 | 前端要**独立部署到浏览器**，或要被别的项目复用 |

### 6.2 判断标准（一句话）

> **前端会不会脱离 Electron 单独存在？**
> 不会 → `src/renderer`；会（要做 Web 版）→ 拆成 `apps/web` + `apps/desktop` 的 monorepo，而不是简单把目录改名。

只把 `src/renderer` 改名成 `frontend/`，除了满足审美，会立刻带来三件麻烦事：
多一份构建配置、多一次路径别名调整、`shared` 类型要么复制要么变成 workspace 包。

### 6.3 如果确实要拆（保留退路）

推荐 monorepo 形态（而不是平铺 `frontend/`）：

```
apps/
├─ desktop/            # electron 主进程 + preload + electron.vite.config
│  └─ src/{main,preload}
└─ web/                # 纯 Web 前端（可选）
packages/
└─ shared/             # 类型、channels、纯函数（无 Electron 依赖）
```

迁移步骤：

1. `pnpm-workspace.yaml` 增加 `packages: ['apps/*', 'packages/*']`；
2. `src/shared` → `packages/shared`（`package.json` + `exports`），三层改为依赖包名；
3. `src/renderer` → `apps/web/src`，`src/main`+`src/preload` → `apps/desktop/src`；
4. `electron.vite.config.ts` 的 `renderer.root` 指向 `apps/web`，`build.outDir` 指向 `apps/desktop/out/renderer`；
5. 把 `window.api` 换成"适配层"，Web 版注入 HTTP 实现——这是唯一真正的工作量所在。

**建议**：等真的要出 Web 版时再拆。现在这套布局就是 electron-vite 官方模板的默认结构，
换掉它不会让代码更好懂，只会让构建更难懂。

## 7. 测试策略（建议）

当前验证靠"真实进程 + CDP"，这已经比多数 Electron 项目强，但还缺自动化：

| 层 | 建议工具 | 测什么 |
| --- | --- | --- |
| 纯函数（url 归一化、SSE 解析、tool 参数解析） | `vitest` | 不需要 Electron，跑得快 |
| 浏览器契约 | `vitest` + 假 `webContents` | `BaseBrowserBackend` 的事件/状态同步 |
| 端到端 | `playwright` 的 Electron 支持，或 CDP 脚本 | "发一句话 → 工具调用 → 页面变化" |

现成的 CDP 脚本（`scripts/cdp.mjs`）已经可以当 e2e 的骨架用，见 `06-debugging.md`。

## 8. 路线图（按收益排序）

1. **Markdown 渲染** —— 模型输出代码块/表格时体验提升明显，改一个函数即可；
2. **页面截图（多模态）** —— "看看这个页面长什么样"是最自然的用户诉求；
3. **会话搜索 / 导出** —— 会话多了以后必需；
4. **标签页休眠** —— 解决多标签内存压力；
5. **自动更新** —— `electron-updater` + blockmap，安装包已经准备好了；
6. **prompt 注入防护** —— 现在的防护是"提示词里声明"，可以再加"页面文本标记为不可信来源"的结构化手段；
7. **多模型并行对比** —— 同一句话发给两个模型，看谁的工具调用更靠谱。
