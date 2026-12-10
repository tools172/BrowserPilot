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
 * Policy: open by default for unpackaged (development) runs, closed for packaged
 * builds unless `CDP_PORT` is set explicitly. Must be called before `app.ready`.
 */
export function enableCdp(options: CdpOptions = {}): number | null {
  const port = resolveCdpPort(options)
  if (port === null) return null

  app.commandLine.appendSwitch('remote-debugging-port', String(port))
  // Chromium >= 111 rejects CDP WebSocket handshakes that carry an Origin header.
  app.commandLine.appendSwitch('remote-allow-origins', '*')
  return port
}

export function resolveCdpPort(options: CdpOptions = {}): number | null {
  const fromEnv = process.env['CDP_PORT'] ?? process.env['REMOTE_DEBUGGING_PORT']
  const requested = options.port ?? (fromEnv ? Number(fromEnv) : null)
  const packaged = options.packaged ?? app.isPackaged

  if (packaged && (requested === null || Number.isNaN(requested))) return null

  const port = requested ?? DEFAULT_CDP_PORT
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return port
}
