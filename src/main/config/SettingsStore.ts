import { join } from 'node:path'
import { app } from 'electron'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { AppSettings } from '@shared/types'
import { JsonFileStore } from '../util/JsonFileStore'

/** Persists `settings.json` in the user data directory. */
export class SettingsStore {
  private readonly store: JsonFileStore<AppSettings>
  private cache: AppSettings

  constructor(baseDir = app.getPath('userData')) {
    this.store = new JsonFileStore<AppSettings>(join(baseDir, 'settings.json'), DEFAULT_SETTINGS)
    this.cache = DEFAULT_SETTINGS
  }

  get path(): string {
    return this.store.filePath
  }

  async load(): Promise<AppSettings> {
    this.cache = await this.store.read()
    return this.cache
  }

  get(): AppSettings {
    return this.cache
  }

  async save(next: AppSettings): Promise<AppSettings> {
    this.cache = next
    await this.store.write(next)
    return this.cache
  }
}
