import { access, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { AppSettings } from '@shared/types'
import { JsonFileStore } from '../util/JsonFileStore'

/**
 * Persists `settings.json` in the user data directory.
 *
 * 每次保存都会顺带写一份 `settings.json.bak`；启动时如果主文件不见了（误删、
 * 装/卸顺序异常、清理工具），会用备份还原——模型配置不该因为一次文件丢失就消失。
 */
export class SettingsStore {
  private readonly store: JsonFileStore<AppSettings>
  private readonly backupPath: string
  private cache: AppSettings

  constructor(baseDir = app.getPath('userData')) {
    this.store = new JsonFileStore<AppSettings>(join(baseDir, 'settings.json'), DEFAULT_SETTINGS)
    this.backupPath = `${this.store.filePath}.bak`
    this.cache = DEFAULT_SETTINGS
  }

  get path(): string {
    return this.store.filePath
  }

  get backup(): string {
    return this.backupPath
  }

  async load(): Promise<AppSettings> {
    const restored = await this.restoreBackupIfMissing()
    this.cache = await this.store.read()
    if (restored) {
      console.warn(`[settings] settings.json 缺失，已从 ${this.backupPath} 还原`)
    }
    return this.cache
  }

  get(): AppSettings {
    return this.cache
  }

  async save(next: AppSettings): Promise<AppSettings> {
    this.cache = next
    await this.store.write(next)
    // 备份失败不影响保存本身（例如磁盘满），只是少了兜底。
    await copyFile(this.store.filePath, this.backupPath).catch(() => undefined)
    return this.cache
  }

  private async restoreBackupIfMissing(): Promise<boolean> {
    if (await exists(this.store.filePath)) return false
    if (!(await exists(this.backupPath))) return false
    await copyFile(this.backupPath, this.store.filePath).catch(() => undefined)
    return exists(this.store.filePath)
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
