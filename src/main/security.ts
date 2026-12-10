import { app, shell } from 'electron'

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
