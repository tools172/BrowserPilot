import { dialog } from 'electron'
import type { BrowserWindow, FileFilter, WebContents } from 'electron'
import type { FileChooserInfo } from '@shared/types'

/**
 * The page opened a file chooser. `user` means the app itself asked the user
 * (banner / agent tool), `agent` means the agent supplied a known path.
 */
export type FileChooserSource = 'agent' | 'user'

export type FileChooserEvent =
  | { type: 'opened'; tabId: string; info: FileChooserInfo }
  | { type: 'changed'; tabId: string; info: FileChooserInfo }
  | { type: 'accepted'; tabId: string; info: FileChooserInfo; files: string[]; source: FileChooserSource }
  | { type: 'cancelled'; tabId: string; info: FileChooserInfo; source: FileChooserSource }
  | { type: 'cleared'; tabId: string; info: FileChooserInfo }

export interface FileChooserResult {
  ok: boolean
  error?: string
  cancelled?: boolean
  files?: string[]
  info?: FileChooserInfo
}

interface PendingChooser {
  /** Backend node id of the `<input type=file>` that asked (absent for other APIs). */
  backendNodeId?: number
  /** `selectSingle` / `selectMultiple` as reported by Chromium. */
  mode: string
  accept: string
  multiple: boolean
  openedAt: number
}

interface TabBinding {
  tabId: string
  wc: WebContents
  /** True when this broker attached the debugger and therefore must detach it. */
  owned: boolean
  /** True while our listeners are installed and interception is enabled. */
  attached: boolean
  ready: Promise<void>
  pending: PendingChooser | null
  last: { status: 'accepted' | 'cancelled'; files: string[]; at: number } | null
  onMessage: ((event: Electron.Event, method: string, params: unknown, sessionId: string) => void) | null
  onDetach: ((event: Electron.Event, reason: string) => void) | null
}

interface FileChooserOpenedParams {
  frameId?: string
  mode?: string
  backendNodeId?: number
  type?: string
}

/**
 * Intercepts the browser's native file chooser and keeps it in the app instead.
 *
 * Why: a native OS dialog lives outside the page, so an agent cannot see that it
 * opened, what the user selected, or whether the click did anything. With
 * `Page.setInterceptFileChooserDialog` Chromium suppresses the dialog and emits
 * `Page.fileChooserOpened`; the app then either:
 *
 *  - attaches a path the agent already has (`DOM.setFileInputFiles`), or
 *  - shows an app-owned dialog and attaches the user's choice, or
 *  - cancels it.
 *
 * Every branch is observable by both the UI and the agent, and the page still
 * receives a normal `input`/`change` event.
 *
 * Only `<input type=file>` choosers expose a `backendNodeId`. The newer File
 * System Access API (`showOpenFilePicker`) reports a chooser without one; it is
 * surfaced to the user but cannot be filled automatically (see `accept`).
 */
export class FileChooserBroker {
  private readonly bindings = new Map<string, TabBinding>()
  private readonly listeners = new Set<(event: FileChooserEvent) => void>()

  constructor(private readonly hostWindow: BrowserWindow) {}

  subscribe(listener: (event: FileChooserEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /* ---------------------------------------------------------------------- */
  /* Bindings                                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * Starts intercepting file choosers of `wc`. Safe to call more than once with
   * the same web contents; a different one replaces the old binding.
   */
  attach(tabId: string, wc: WebContents): void {
    const existing = this.bindings.get(tabId)
    if (existing?.wc === wc) {
      this.ensureAttached(existing)
      return
    }
    if (existing) this.detach(tabId)

    const binding: TabBinding = {
      tabId,
      wc,
      owned: false,
      attached: false,
      ready: Promise.resolve(),
      pending: null,
      last: null,
      onMessage: null,
      onDetach: null
    }
    this.bindings.set(tabId, binding)
    this.ensureAttached(binding)
  }

  /** Stops intercepting and releases the debugger (if this broker attached it). */
  detach(tabId: string): void {
    const binding = this.bindings.get(tabId)
    if (!binding) return
    this.bindings.delete(tabId)
    this.clearPending(binding)
    this.teardown(binding)
  }

  /** Waits until interception is armed (the click may otherwise race the setup). */
  async prepare(tabId: string): Promise<void> {
    const binding = this.bindings.get(tabId)
    if (!binding) return
    if (!binding.attached && !binding.wc.isDestroyed()) this.ensureAttached(binding)
    await binding.ready
  }

  /** Called by the backend when the page navigates: any pending chooser is gone. */
  clearForNavigation(tabId: string): void {
    const binding = this.bindings.get(tabId)
    if (!binding) return
    this.clearPending(binding)
  }

  dispose(): void {
    this.reset()
    this.listeners.clear()
  }

  /** Drops every tab binding but keeps the event subscription (backend restart). */
  reset(): void {
    for (const tabId of [...this.bindings.keys()]) this.detach(tabId)
  }

  /* ---------------------------------------------------------------------- */
  /* State                                                                  */
  /* ---------------------------------------------------------------------- */

  getPending(tabId: string): FileChooserInfo | null {
    const binding = this.bindings.get(tabId)
    return binding?.pending ? infoOf(binding) : null
  }

  getLast(tabId: string): TabBinding['last'] {
    return this.bindings.get(tabId)?.last ?? null
  }

  /* ---------------------------------------------------------------------- */
  /* Resolve                                                                */
  /* ---------------------------------------------------------------------- */

  /** Attaches the given files to the waiting chooser. */
  async accept(tabId: string, files: string[], source: FileChooserSource): Promise<FileChooserResult> {
    const binding = this.bindings.get(tabId)
    const pending = binding?.pending
    if (!binding || !pending) {
      return { ok: false, error: 'no file chooser is waiting on this tab; click the page upload button first' }
    }
    if (pending.backendNodeId === undefined) {
      return {
        ok: false,
        error:
          'the page requested a file through a browser API that does not expose a file input; ask the user to pick the file manually in the page'
      }
    }
    if (files.length === 0) return this.cancel(tabId, source)

    try {
      await this.prepare(tabId)
      await binding.wc.debugger.sendCommand('DOM.enable')
      await binding.wc.debugger.sendCommand('DOM.setFileInputFiles', {
        files,
        backendNodeId: pending.backendNodeId
      })
    } catch (error) {
      return {
        ok: false,
        error: `automatic file attachment failed (${messageOf(error)}); ask the user to pick the file manually and continue after they confirm`
      }
    }

    const info = infoFrom(tabId, pending)
    binding.pending = null
    binding.last = { status: 'accepted', files: [...files], at: Date.now() }
    this.emit({ type: 'accepted', tabId, info, files: [...files], source })
    return { ok: true, files: [...files], info }
  }

  /** Dismisses the waiting chooser without selecting anything. */
  async cancel(tabId: string, source: FileChooserSource): Promise<FileChooserResult> {
    const binding = this.bindings.get(tabId)
    const pending = binding?.pending
    if (!binding || !pending) {
      return { ok: false, error: 'no file chooser is waiting on this tab' }
    }

    if (pending.backendNodeId !== undefined) {
      try {
        await binding.wc.debugger.sendCommand('DOM.enable')
        // An empty file list is how an intercepted chooser is dismissed; it also
        // releases the next `Page.fileChooserOpened` event.
        await binding.wc.debugger.sendCommand('DOM.setFileInputFiles', {
          files: [],
          backendNodeId: pending.backendNodeId
        })
      } catch (error) {
        console.warn(`[file-chooser] cancel failed for ${tabId}: ${messageOf(error)}`)
      }
    }

    const info = infoFrom(tabId, pending)
    binding.pending = null
    binding.last = { status: 'cancelled', files: [], at: Date.now() }
    this.emit({ type: 'cancelled', tabId, info, source })
    return { ok: true, cancelled: true, info }
  }

  /**
   * Shows an app-owned file dialog for the waiting chooser. The dialog belongs
   * to this process, so the selected paths are known and can be attached in the
   * same call. Returns `cancelled: true` when the user closes it.
   */
  async openForUser(tabId: string): Promise<FileChooserResult> {
    const binding = this.bindings.get(tabId)
    const pending = binding?.pending
    if (!binding || !pending) {
      return { ok: false, error: 'no file chooser is waiting on this tab' }
    }
    if (pending.backendNodeId === undefined) {
      return {
        ok: false,
        error:
          'this chooser cannot be filled automatically (the page used the File System Access API); ask the user to pick the file in the page'
      }
    }

    const options = {
      title: '选择要上传的文件',
      buttonLabel: '上传',
      properties: [
        'openFile' as const,
        ...(pending.multiple ? (['multiSelections'] as const) : [])
      ],
      filters: filtersForAccept(pending.accept)
    }

    let result: Awaited<ReturnType<typeof dialog.showOpenDialog>>
    try {
      result =
        this.hostWindow && !this.hostWindow.isDestroyed()
          ? await dialog.showOpenDialog(this.hostWindow, options)
          : await dialog.showOpenDialog(options)
    } catch (error) {
      return { ok: false, error: `could not open the file dialog: ${messageOf(error)}` }
    }

    if (result.canceled || result.filePaths.length === 0) {
      await this.cancel(tabId, 'user')
      return { ok: false, cancelled: true, info: infoFrom(tabId, pending) }
    }
    return this.accept(tabId, result.filePaths, 'user')
  }

  /* ---------------------------------------------------------------------- */
  /* Debugger plumbing                                                      */
  /* ---------------------------------------------------------------------- */

  private ensureAttached(binding: TabBinding): void {
    if (binding.attached || binding.wc.isDestroyed()) return

    try {
      // A previous debugger session may have detached; drop its stale listeners
      // before installing new ones.
      if (binding.onMessage) {
        binding.wc.debugger.removeListener('message', binding.onMessage)
        binding.onMessage = null
      }
      if (binding.onDetach) {
        binding.wc.debugger.removeListener('detach', binding.onDetach)
        binding.onDetach = null
      }

      if (!binding.wc.debugger.isAttached()) {
        binding.wc.debugger.attach('1.3')
        binding.owned = true
      } else {
        // Someone else (e.g. a temporary upload) owns it; never detach theirs.
        binding.owned = false
      }
      binding.onMessage = (_event, method, params) => {
        if (method !== 'Page.fileChooserOpened') return
        this.handleOpened(binding, (params ?? {}) as FileChooserOpenedParams)
      }
      binding.onDetach = () => {
        binding.attached = false
        binding.owned = false
        this.clearPending(binding)
      }
      binding.wc.debugger.on('message', binding.onMessage)
      binding.wc.debugger.on('detach', binding.onDetach)
      binding.attached = true
      binding.ready = this.enableInterception(binding)
    } catch (error) {
      // DevTools (or another debugger client) may own the target. Degrade to the
      // native dialog; the agent then falls back to asking the user.
      console.warn(`[file-chooser] cannot intercept choosers on ${binding.tabId}: ${messageOf(error)}`)
      binding.attached = false
    }
  }

  private async enableInterception(binding: TabBinding): Promise<void> {
    try {
      await binding.wc.debugger.sendCommand('Page.enable')
      await binding.wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
    } catch (error) {
      // Let the next `prepare()` retry instead of pretending interception works.
      binding.attached = false
      console.warn(`[file-chooser] cannot enable interception on ${binding.tabId}: ${messageOf(error)}`)
    }
  }

  private teardown(binding: TabBinding): void {
    const { wc } = binding
    if (wc.isDestroyed()) return

    try {
      if (binding.onMessage) wc.debugger.removeListener('message', binding.onMessage)
      if (binding.onDetach) wc.debugger.removeListener('detach', binding.onDetach)
    } catch {
      /* the debugger may already be detached */
    }

    if (!binding.attached || !wc.debugger.isAttached()) return
    if (binding.owned) {
      void wc.debugger
        .sendCommand('Page.setInterceptFileChooserDialog', { enabled: false })
        .catch(() => undefined)
        .finally(() => {
          try {
            if (wc.debugger.isAttached()) wc.debugger.detach()
          } catch {
            /* already detached */
          }
        })
    }
  }

  private handleOpened(binding: TabBinding, params: FileChooserOpenedParams): void {
    const backendNodeId = typeof params.backendNodeId === 'number' ? params.backendNodeId : undefined
    const mode = typeof params.mode === 'string' ? params.mode : 'selectSingle'
    const pending: PendingChooser = {
      backendNodeId,
      mode,
      accept: '',
      multiple: mode === 'selectMultiple',
      openedAt: Date.now()
    }

    binding.pending = pending
    binding.last = null
    this.emit({ type: 'opened', tabId: binding.tabId, info: infoFrom(binding.tabId, pending) })

    if (backendNodeId !== undefined) {
      void this.describeInput(binding, pending, backendNodeId)
    }
  }

  /** Reads `accept` / `multiple` so the dialog can show the right filter. */
  private async describeInput(
    binding: TabBinding,
    pending: PendingChooser,
    backendNodeId: number
  ): Promise<void> {
    try {
      await binding.wc.debugger.sendCommand('DOM.enable')
      const described = (await binding.wc.debugger.sendCommand('DOM.describeNode', {
        backendNodeId,
        depth: 0
      })) as { node?: { attributes?: string[] } }
      const attributes = described.node?.attributes ?? []
      if (binding.pending !== pending) return
      pending.accept = attributeValue(attributes, 'accept') ?? ''
      pending.multiple =
        pending.multiple || attributeValue(attributes, 'multiple') !== undefined
      this.emit({ type: 'changed', tabId: binding.tabId, info: infoFrom(binding.tabId, pending) })
    } catch {
      /* attributes are best effort; the chooser still works without them */
    }
  }

  private clearPending(binding: TabBinding): void {
    const pending = binding.pending
    if (!pending) return
    binding.pending = null
    this.emit({ type: 'cleared', tabId: binding.tabId, info: infoFrom(binding.tabId, pending) })
  }

  private emit(event: FileChooserEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

function infoOf(binding: TabBinding): FileChooserInfo {
  return infoFrom(binding.tabId, binding.pending as PendingChooser)
}

function infoFrom(tabId: string, pending: PendingChooser): FileChooserInfo {
  return {
    tabId,
    accept: pending.accept,
    multiple: pending.multiple,
    fillable: pending.backendNodeId !== undefined,
    openedAt: pending.openedAt
  }
}

function attributeValue(attributes: string[], name: string): string | undefined {
  for (let index = 0; index + 1 < attributes.length; index += 2) {
    if (attributes[index] === name) return attributes[index + 1]
  }
  return undefined
}

/**
 * Builds file filters from an input's `accept` attribute. Always appends "all
 * files" so the user is never trapped by a page's incomplete accept list.
 */
function filtersForAccept(accept: string): FileFilter[] {
  const tokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)

  const extensions = new Set<string>()
  for (const token of tokens) {
    if (token.startsWith('.')) {
      extensions.add(token.slice(1))
      continue
    }
    const [type, subtype] = token.split('/')
    if (!subtype || subtype === '*') {
      if (type === 'image') ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'].forEach((ext) => extensions.add(ext))
      if (type === 'video') ['mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv'].forEach((ext) => extensions.add(ext))
      if (type === 'audio') ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].forEach((ext) => extensions.add(ext))
      continue
    }
    extensions.add(subtype === 'jpeg' ? 'jpg' : subtype)
  }

  const filters: FileFilter[] = []
  if (extensions.size > 0) {
    filters.push({ name: '支持的文件', extensions: [...extensions] })
  }
  filters.push({ name: '所有文件', extensions: ['*'] })
  return filters
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
