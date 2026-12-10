import { session } from 'electron'

export type LlmTransportKind = 'chromium' | 'node'

/**
 * LLM 请求的传输层。
 *
 * 为什么默认用 Chromium 网络栈而不是 Node 的 `fetch`/`https`：
 * 部分网络环境会对 TLS ClientHello 做指纹识别（企业网关/运营商 DPI），
 * Electron 里 Node 侧用的是 BoringSSL + Node 的默认配置，实测会被直接 RST；
 * 而 Chromium 网络栈的握手能通过。`session.fetch` 走的就是 Chromium，且支持
 * 流式响应与 AbortSignal，可以直接替换 Node 的 fetch。
 *
 * 用 `LLM_TRANSPORT=node` 可以强制走 Node 栈（对比排查用）。
 */
export function resolveTransportKind(): LlmTransportKind {
  const requested = (process.env['LLM_TRANSPORT'] ?? '').trim().toLowerCase()
  if (requested === 'node' || requested === 'chromium') return requested
  return 'chromium'
}

let llmSession: Electron.Session | null = null

/** 独立分区：不持久化 cookie，也不和 webview 的分区混在一起。 */
function getChromiumSession(): Electron.Session | null {
  if (llmSession) return llmSession
  try {
    llmSession = session.fromPartition('llm-transport')
    return llmSession
  } catch {
    // app 还没 ready（例如单测直接调用了 client），退回 Node 栈。
    return null
  }
}

/** `fetch` 的等价物，按 `LLM_TRANSPORT` 选择网络栈。 */
export async function llmFetch(input: string, init: RequestInit): Promise<Response> {
  if (resolveTransportKind() === 'node') return fetch(input, init)

  const chromium = getChromiumSession()
  if (!chromium) return fetch(input, init)

  return chromium.fetch(input, { ...init, credentials: 'omit' })
}
