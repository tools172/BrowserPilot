/**
 * 语义化版本比较（SemVer 2.0 的核心子集）。
 *
 * 更新检查只需要回答一个问题："GitHub 上这个 Release 比运行中的版本新吗？"
 * 引入 `semver` 依赖不值得，所以这里手写 30 行，覆盖：
 *
 * - 可选 `v` 前缀（GitHub tag 通常是 `v0.2.0`）；
 * - 缺省的 minor / patch（`1.2` → `1.2.0`）；
 * - 预发布版本（`0.2.0-beta.1`）按 SemVer 规则**小于**同版本正式版；
 * - 忽略 `+build` 元数据。
 *
 * 解析失败时返回 `null`；`compareVersions` 对非法输入返回 0（视为相同），
 * 让调用方在"看不懂版本号"时保持安静，而不是把一个坏 tag 当成新版本弹窗。
 */

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  /** 空数组表示正式版。 */
  prerelease: string[]
}

const VERSION_PATTERN =
  /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(input: string): ParsedVersion | null {
  const match = VERSION_PATTERN.exec(input.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

/** 返回 -1 / 0 / 1；任一版本非法时返回 0。 */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  return compareParsed(a, b)
}

/** 去掉 `v` 前缀并规范化成 `major.minor.patch[-prerelease]`；非法时返回 null。 */
export function normalizeVersion(raw: string): string | null {
  const parsed = parseVersion(raw)
  if (!parsed) return null
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  return parsed.prerelease.length > 0 ? `${base}-${parsed.prerelease.join('.')}` : base
}

function compareParsed(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  return comparePrerelease(a.prerelease, b.prerelease)
}

function comparePrerelease(a: string[], b: string[]): number {
  // 正式版 > 预发布版。
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1

  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const result = compareIdentifier(a[index] as string, b[index] as string)
    if (result !== 0) return result
  }
  if (a.length === b.length) return 0
  // 前缀更短的一方更小：1.0.0-alpha < 1.0.0-alpha.1。
  return a.length < b.length ? -1 : 1
}

function compareIdentifier(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) {
    const left = Number(a)
    const right = Number(b)
    if (left === right) return 0
    return left > right ? 1 : -1
  }
  // 数字标识符永远小于字母标识符。
  if (aNumeric) return -1
  if (bNumeric) return 1
  if (a === b) return 0
  return a > b ? 1 : -1
}
