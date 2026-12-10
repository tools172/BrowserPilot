import { mkdirSync } from 'node:fs'
import { app } from 'electron'

/**
 * Resolves the user data directory and allows a throwaway profile:
 *
 * - `MY_AGENT_USER_DATA=<dir>` overrides it. 自动化脚本/多实例实验请务必用它，
 *   否则会把真实用户的 `settings.json`、`sessions.json` 一起清掉。
 *
 * 必须在任何 `app.getPath('userData')` 调用之前执行（本项目在模块顶层调用）。
 */
export function configureUserData(): string {
  const override = process.env['MY_AGENT_USER_DATA']?.trim()
  if (override) {
    mkdirSync(override, { recursive: true })
    app.setPath('userData', override)
  }
  return app.getPath('userData')
}
