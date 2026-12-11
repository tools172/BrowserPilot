import { net } from 'electron'
import type { UpdateAsset, UpdateInfo } from '@shared/types'
import { normalizeVersion } from './version'

/**
 * 版本检查的数据来源：GitHub Releases API。
 *
 * 为什么用 `/releases/latest` 而不是 `electron-updater`？
 * - 发布流程（`.github/workflows/release.yml`）本来就会把安装包挂到 GitHub Release 上，
 *   API 返回的 `tag_name` 就是版本号、`assets` 就是下载链接，不需要额外的 feed 文件；
 * - 后端只有"发版"一个事实来源，不会出现 latest.yml 与 Release 不同步的问题；
 * - 应用不需要随包带 `electron-updater`（它依赖 electron-builder 的 publish 配置与签名）。
 *
 * 用 Chromium 网络栈（`net.fetch`）而不是 Node 的 `fetch`：与应用内浏览器共享代理、
 * 系统证书与 TLS 指纹，公司网络/代理环境下更容易一次成功。
 */

const API_TIMEOUT_MS = 12_000
/** Release 正文可能很长，截断后再进 IPC，避免把几 MB 的文本塞进渲染进程。 */
const MAX_NOTES_LENGTH = 8_000

const DEFAULT_OWNER = 'tools172'
const DEFAULT_REPO = 'BrowserPilot'

interface GitHubAsset {
  name?: string
  browser_download_url?: string
  size?: number
}

export interface GitHubRelease {
  tag_name: string
  name?: string | null
  body?: string | null
  html_url: string
  published_at?: string | null
  prerelease?: boolean
  draft?: boolean
  assets?: GitHubAsset[]
}

/**
 * 覆盖入口（自动化测试 / fork 用）：
 * - `MY_AGENT_UPDATE_API`：完整的 Release API URL，例如本地 mock 的
 *   `http://127.0.0.1:18080/repos/tools172/BrowserPilot/releases/latest`；
 * - `MY_AGENT_GITHUB_TOKEN`：私有仓库或需要更高 API 配额时使用。
 * 发布版不要内置 token：客户端里的 token 必然会被提取。
 */
export function resolveLatestReleaseUrl(): string {
  const override = process.env['MY_AGENT_UPDATE_API']?.trim()
  if (override) return override
  return `https://api.github.com/repos/${DEFAULT_OWNER}/${DEFAULT_REPO}/releases/latest`
}

/** 拉取并做最基本的形状校验；HTTP / 网络 / JSON 错误都转成中文可读信息。 */
export async function fetchLatestRelease(currentVersion: string): Promise<GitHubRelease> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS)

  try {
    const token = process.env['MY_AGENT_GITHUB_TOKEN']?.trim()
    const response = await net.fetch(resolveLatestReleaseUrl(), {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': `BrowserPilot/${currentVersion}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      signal: controller.signal
    })

    if (!response.ok) {
      throw new Error(await describeHttpError(response))
    }

    const payload = (await response.json()) as Partial<GitHubRelease> | null
    if (!payload || typeof payload.tag_name !== 'string' || typeof payload.html_url !== 'string') {
      throw new Error('GitHub 返回的 Release 数据不完整')
    }
    return payload as GitHubRelease
  } catch (error) {
    if (isAbortError(error)) throw new Error('检查更新超时（网络无响应）')
    // HTTP 错误已经转成中文说明；只有 Chromium 的原始网络错误需要再翻译一次。
    if (error instanceof Error && /^(net::|Failed to fetch|fetch failed)/i.test(error.message)) {
      throw new Error(describeNetworkError(error.message))
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** 把 GitHub Release 转成应用内的 `UpdateInfo`（同时给当前平台挑一个安装包）。 */
export function buildUpdateInfo(
  release: GitHubRelease,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): UpdateInfo {
  const version = normalizeVersion(release.tag_name)
  if (!version) throw new Error(`无法解析 Release 版本号：${release.tag_name}`)

  return {
    version,
    tag: release.tag_name,
    releaseUrl: release.html_url,
    publishedAt: release.published_at ?? null,
    notes: truncate(release.body ?? '', MAX_NOTES_LENGTH),
    asset: selectAsset(release.assets ?? [], platform, arch)
  }
}

/**
 * 选择安装包：先按扩展名匹配平台，再优先匹配架构，最后偏好安装版（setup）。
 * 匹配不到时返回 null，UI 会退化成"打开发布页手动下载"。
 */
export function selectAsset(
  assets: GitHubAsset[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): UpdateAsset | null {
  const patterns = PLATFORM_PATTERNS[platform]
  if (!patterns) return null

  const preferredArch = ARCH_PATTERNS[arch]
  const otherArch = OTHER_ARCH_PATTERNS[arch]

  let best: { score: number; asset: UpdateAsset } | null = null

  for (const asset of assets) {
    const name = asset.name?.trim()
    const url = asset.browser_download_url?.trim()
    if (!name || !url) continue

    const patternIndex = patterns.findIndex((pattern) => pattern.test(name))
    if (patternIndex === -1) continue

    let score = 100 - patternIndex * 10
    if (preferredArch?.test(name)) score += 5
    else if (otherArch?.test(name)) score -= 20
    if (platform === 'win32' && /setup/i.test(name)) score += 3

    if (!best || score > best.score) {
      best = {
        score,
        asset: { name, url, size: typeof asset.size === 'number' ? asset.size : 0 }
      }
    }
  }

  return best?.asset ?? null
}

const PLATFORM_PATTERNS: Partial<Record<NodeJS.Platform, RegExp[]>> = {
  // electron-builder 的 NSIS 产物：BrowserPilot-0.2.1-windows-x64-setup.exe
  win32: [/\.exe$/i],
  // macOS 优先 dmg，zip 作为兜底
  darwin: [/\.dmg$/i, /\.zip$/i],
  // Linux 目前只发 AppImage，deb 作为兜底
  linux: [/\.AppImage$/i, /\.deb$/i]
}

const ARCH_PATTERNS: Record<string, RegExp> = {
  x64: /(?:x64|amd64|x86_64)/i,
  arm64: /(?:arm64|aarch64)/i,
  ia32: /(?:ia32|x86|i386)/i
}

const OTHER_ARCH_PATTERNS: Record<string, RegExp> = {
  x64: /(?:arm64|aarch64)/i,
  arm64: /(?:x64|amd64|x86_64)/i,
  ia32: /(?:arm64|aarch64|x64|amd64|x86_64)/i
}

async function describeHttpError(response: Response): Promise<string> {
  const status = response.status
  if (status === 404) return '没有找到可用的 Release（仓库可能未公开，或还没有发布版本）'
  if (status === 403 || status === 429) return 'GitHub API 访问受限或触发限流，请稍后再试'
  if (status >= 500) return `GitHub API 暂时不可用（HTTP ${status}）`

  let detail = ''
  try {
    const payload = (await response.json()) as { message?: unknown }
    if (typeof payload.message === 'string') detail = `：${payload.message.slice(0, 160)}`
  } catch {
    /* 错误响应不是 JSON 时忽略 */
  }
  return `GitHub API 请求失败（HTTP ${status}）${detail}`
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /aborted/i.test(error.message))
}

function describeNetworkError(message: string): string {
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/i.test(message)) {
    return '网络未连接，暂时无法检查更新'
  }
  if (/ERR_NAME_NOT_RESOLVED/i.test(message)) {
    return '无法解析 GitHub 域名，请检查网络或代理设置'
  }
  return '无法连接 GitHub，请检查网络或代理设置'
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}\n\n…（内容过长已截断）` : trimmed
}
