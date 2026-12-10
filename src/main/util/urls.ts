const SEARCH_ENDPOINT = 'https://www.bing.com/search?q='

/**
 * Turns whatever the user (or the agent) typed into a navigable URL:
 * full URLs pass through, bare domains get `https://`, anything else becomes a
 * search query. Only http(s) and `about:` URLs are ever produced.
 */
export function normalizeNavigationTarget(input: string, homeUrl: string): string {
  const raw = input.trim()
  if (!raw) return homeUrl

  if (/^about:blank$/i.test(raw)) return 'about:blank'

  if (/^https?:\/\//i.test(raw)) return raw

  // Reject other schemes outright (javascript:, file:, data:, ...).
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return SEARCH_ENDPOINT + encodeURIComponent(raw)
  }

  const looksLikeHost = /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(raw) || /^localhost(:\d+)?(\/.*)?$/i.test(raw)
  if (looksLikeHost) return `https://${raw}`

  return SEARCH_ENDPOINT + encodeURIComponent(raw)
}

/** Guard used before handing a URL to a guest web contents. */
export function isAllowedUrl(url: string): boolean {
  return /^(https?|about):/i.test(url)
}
