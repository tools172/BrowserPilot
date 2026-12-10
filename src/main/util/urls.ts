const SEARCH_ENDPOINT = 'https://www.baidu.com/s?wd='

/**
 * Turns whatever the user (or the agent) typed into a navigable URL:
 * full URLs pass through, bare domains get `https://`, anything else becomes a
 * search query. Only http(s) and `about:` URLs are ever produced.
 *
 * 注意顺序：主机名判断必须放在"拒绝其它协议"之前，否则 `localhost:3000`、
 * `example.com:8080` 会被误判成 `localhost:` / `example.com:` 协议而进搜索。
 */
export function normalizeNavigationTarget(input: string, homeUrl: string): string {
  const raw = input.trim()
  if (!raw) return homeUrl

  if (/^about:blank$/i.test(raw)) return 'about:blank'

  if (/^https?:\/\//i.test(raw)) return raw

  const looksLikeHost =
    /^localhost(:\d+)?(\/|$)/i.test(raw) ||
    /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(raw) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(raw)
  if (looksLikeHost) return `https://${raw}`

  // 其它协议（javascript: / file: / data: ...）一律当作搜索词，绝不执行。
  return SEARCH_ENDPOINT + encodeURIComponent(raw)
}

/** Guard used before handing a URL to a guest web contents. */
export function isAllowedUrl(url: string): boolean {
  return /^(https?|about):/i.test(url)
}
