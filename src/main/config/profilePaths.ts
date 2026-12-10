import { join } from 'node:path'

/**
 * Layout of the app profile (Electron `userData`, `%APPDATA%\BrowserPilot`):
 *
 * ```
 * BrowserPilot\
 * ├─ settings.json / settings.json.bak   # 模型与浏览器配置
 * ├─ sessions\                           # 会话数据：一个会话一个 JSON 文件
 * │  └─ s_<uuid>.json
 * └─ web_cache\                          # 网页侧 Chromium 数据：HTTP 缓存、Cookie、localStorage…
 *    └─ Partitions\agent-browser\         # 内嵌浏览器使用的持久化分区
 * ```
 *
 * `web_cache` 是 Electron 的 `sessionData` 目录（见 `configureUserData()`）；
 * 它必须在 `app.ready` 之前设置好，否则 Chromium 已经把数据写到默认位置了。
 */

/** 网页侧数据目录名（Electron `sessionData`）。 */
export const WEB_CACHE_DIR_NAME = 'web_cache'

/** 会话目录名，`SessionStore` 在里面按会话 id 存 JSON。 */
export const SESSIONS_DIR_NAME = 'sessions'

export function webCacheDir(profileDir: string): string {
  return join(profileDir, WEB_CACHE_DIR_NAME)
}

export function sessionsDir(profileDir: string): string {
  return join(profileDir, SESSIONS_DIR_NAME)
}
