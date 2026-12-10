import { app, shell } from 'electron'
import type { Session } from 'electron'

/**
 * Process-wide hardening.
 *
 * The renderer may only mount `<webview>` guests that we control: node
 * integration and preload scripts are stripped from every attached webview, and
 * `window.open` from the app shell is pushed to the system browser.
 */
export function applySecurityPolicies(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (_event, webPreferences) => {
      delete (webPreferences as Record<string, unknown>).preload
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      webPreferences.webSecurity = true
      webPreferences.allowRunningInsecureContent = false
    })

    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })
}

/**
 * Permissions the embedded browser may grant silently.
 *
 * Everything else — camera, microphone, geolocation, notifications, MIDI,
 * clipboard read, HID/serial/USB, screen capture — is denied. Electron's default
 * is to **approve** permission requests, which is unacceptable for a browser an
 * agent drives: a page could otherwise open the microphone by itself.
 */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen'])

export function hardenBrowserSession(target: Session): void {
  target.setPermissionRequestHandler((_contents, permission, callback) => {
    const allowed = ALLOWED_PERMISSIONS.has(permission)
    if (!allowed) console.warn(`[security] denied permission request: ${permission}`)
    callback(allowed)
  })

  target.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission))

  target.setDevicePermissionHandler(() => false)
}
