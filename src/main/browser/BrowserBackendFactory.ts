import type { BrowserBackendKind } from '@shared/types'
import type { IBrowserBackend } from './IBrowserBackend'
import { WebContentsViewBackend } from './backends/WebContentsViewBackend'
import { WebviewBackend } from './backends/WebviewBackend'

export interface BackendRegistration {
  kind: BrowserBackendKind
  label: string
  supported: boolean
  create: () => IBrowserBackend
}

/**
 * Backend registry (factory + strategy selection).
 *
 * Adding a third implementation means registering it in the constructor — no
 * caller changes. The requested kind comes from the persisted settings, which
 * is what makes the switch a runtime decision.
 */
export class BrowserBackendFactory {
  private readonly registry = new Map<BrowserBackendKind, BackendRegistration>()

  constructor() {
    this.register({
      kind: 'webview',
      label: 'webview (default)',
      supported: true,
      create: () => new WebviewBackend()
    })
    this.register({
      kind: 'webcontentsview',
      label: 'WebContentsView (native)',
      supported: WebContentsViewBackend.isSupported(),
      create: () => new WebContentsViewBackend()
    })
  }

  register(registration: BackendRegistration): void {
    this.registry.set(registration.kind, registration)
  }

  list(): BackendRegistration[] {
    return [...this.registry.values()]
  }

  /** Falls back to the first supported backend when `kind` is unavailable. */
  create(kind: BrowserBackendKind): { backend: IBrowserBackend; requested: BrowserBackendKind } {
    const requested = this.registry.get(kind)
    if (requested?.supported) return { backend: requested.create(), requested: kind }

    const fallback = [...this.registry.values()].find((entry) => entry.supported)
    if (!fallback) throw new Error('no browser backend is available on this platform')
    return { backend: fallback.create(), requested: kind }
  }
}
