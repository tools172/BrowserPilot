/** Tolerant argument readers: models sometimes send numbers/booleans as strings. */

export function readString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = readString(args, key)
  if (value === undefined || value.trim() === '') {
    throw new Error(`missing required argument "${key}"`)
  }
  return value
}

export function readNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

export function readBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (/^(true|1|yes)$/i.test(value)) return true
    if (/^(false|0|no)$/i.test(value)) return false
  }
  return undefined
}

export function truncate(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > max ? `${single.slice(0, max - 1)}…` : single
}
