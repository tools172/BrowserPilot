/** Single source of truth for IPC channel names (main <-> preload <-> renderer). */
export const IPC = {
  app: {
    info: 'app:info',
    openExternal: 'app:open-external'
  },
  settings: {
    get: 'settings:get',
    save: 'settings:save',
    probeLlm: 'settings:probe-llm'
  },
  sessions: {
    list: 'sessions:list',
    get: 'sessions:get',
    create: 'sessions:create',
    remove: 'sessions:remove',
    rename: 'sessions:rename'
  },
  chat: {
    send: 'chat:send',
    abort: 'chat:abort',
    event: 'chat:event'
  },
  browser: {
    getState: 'browser:get-state',
    availableBackends: 'browser:available-backends',
    command: 'browser:command',
    /** Renderer -> main: clear cache / cookies / all site data of the browser partition. */
    clearData: 'browser:clear-data',
    /** Renderer -> main: a `<webview>` mounted and exposed its webContents id. */
    attach: 'browser:attach',
    /** Renderer -> main: the panel moved/resized (consumed by native backends). */
    bounds: 'browser:bounds',
    /** Renderer -> main: let the user pick a file for a waiting chooser. */
    chooseFile: 'browser:choose-file',
    /** Renderer -> main: dismiss a waiting chooser. */
    cancelFileChooser: 'browser:cancel-file-chooser',
    state: 'browser:state'
  },
  downloads: {
    list: 'downloads:list',
    cancel: 'downloads:cancel',
    resume: 'downloads:resume',
    open: 'downloads:open',
    showInFolder: 'downloads:show-in-folder',
    saveAs: 'downloads:save-as',
    openFolder: 'downloads:open-folder',
    dismiss: 'downloads:dismiss',
    /** Main -> renderer: full download list after any change. */
    changed: 'downloads:changed'
  },
  update: {
    getState: 'update:get-state',
    check: 'update:check',
    download: 'update:download',
    cancelDownload: 'update:cancel-download',
    later: 'update:later',
    ignore: 'update:ignore',
    resetIgnore: 'update:reset-ignore',
    openRelease: 'update:open-release',
    install: 'update:install',
    /** Main -> renderer: full update state after any change. */
    changed: 'update:state'
  }
} as const
