import { app } from 'electron'

/** Port of the development Chrome DevTools Protocol endpoint. */
export const DEFAULT_CDP_PORT = 9333

export interface CdpOptions {
  /** Override `app.isPackaged` (useful in tests). */
  packaged?: boolean
  /** Override the port (defaults to `CDP_PORT` / `REMOTE_DEBUGGING_PORT`, then 9333). */
  port?: number
}

/**
 * Exposes a CDP endpoint so external tooling — including an LLM agent writing
 * code for this app — can inspect and drive the renderer and every `<webview>`
 * guest (`http://127.0.0.1:9333/json/list`).
 *
 * 策略：**只在开发态（未打包）开启**。打包版硬关闭，环境变量也无法打开——
 * 一个开着 CDP 的发布版等于把"控制应用 + 读写它正在浏览的页面"交给本机任意进程。
 * 必须早于 `app.ready` 调用（appendSwitch 的硬性要求）。
 */
export function enableCdp(options: CdpOptions = {}): number | null {
  const port = resolveCdpPort(options)
  if (port === null) return null

  app.commandLine.appendSwitch('remote-debugging-port', String(port))
  // Chromium >= 111 rejects CDP WebSocket handshakes that carry an Origin header.
  app.commandLine.appendSwitch('remote-allow-origins', '*')
  return port
}

/**
 * 打包态一律返回 null；开发态返回 9333 或 `CDP_PORT` 指定的端口，
 * 把 `CDP_PORT` 设成非数字（如 `off`）即可在本机关掉调试端点。
 */
export function resolveCdpPort(options: CdpOptions = {}): number | null {
  const packaged = options.packaged ?? app.isPackaged

  // 发布版：无条件关闭，与环境变量无关。
  if (packaged) return null

  const fromEnv = process.env['CDP_PORT'] ?? process.env['REMOTE_DEBUGGING_PORT']
  const requested = options.port ?? (fromEnv ? Number(fromEnv) : null)
  const port = requested ?? DEFAULT_CDP_PORT

  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return port
}
