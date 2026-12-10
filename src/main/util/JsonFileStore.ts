import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * Tiny atomic JSON store: read merges the parsed file over `defaults`, writes go
 * to a temp file first so a crash never leaves a half-written file behind.
 */
export class JsonFileStore<T extends object> {
  constructor(
    readonly filePath: string,
    private readonly defaults: T
  ) {}

  async read(): Promise<T> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      return deepMerge(this.defaults, JSON.parse(raw) as Partial<T>)
    } catch {
      return deepMerge(this.defaults, {})
    }
  }

  async write(value: T): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmp, this.filePath)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : (patch as T))
  }
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlainObject(value) ? deepMerge((base as Record<string, unknown>)[key], value) : value
  }
  return out as T
}
