import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app } from 'electron'

/** 迁移时只搬这三样：配置、配置备份、会话。缓存/分区不搬。 */
const MIGRATED_FILES = ['settings.json', 'settings.json.bak', 'sessions.json']

/** 历史项目名对应的 userData 目录（%APPDATA% 下）。 */
const LEGACY_PROFILE_DIRS = ['my-agent-app']

export interface UserDataSetup {
  dir: string
  /** 从旧 profile 迁移过来的文件名，便于启动日志说明。 */
  migrated: string[]
}

/**
 * 解析 userData 目录，并处理两件事：
 *
 * 1. `MY_AGENT_USER_DATA=<dir>` 覆盖整个 profile（自动化脚本/多实例实验用，
 *    避免污染真实用户的 `settings.json`、`sessions.json`）。
 * 2. 项目改名后目录从 `my-agent-app` 变成 `BrowserPilot`，首次启动把旧目录里的
 *    配置与会话复制过来（目标已存在则不覆盖）。
 *
 * 必须在任何 `app.getPath('userData')` 调用之前执行（本项目在模块顶层调用）。
 */
export function configureUserData(): UserDataSetup {
  const override = process.env['MY_AGENT_USER_DATA']?.trim()
  if (override) {
    mkdirSync(override, { recursive: true })
    app.setPath('userData', override)
    return { dir: app.getPath('userData'), migrated: [] }
  }

  const dir = app.getPath('userData')
  return { dir, migrated: migrateLegacyProfile(dir) }
}

/** 把旧项目名下的配置/会话复制到当前目录；返回实际迁移的文件名。 */
export function migrateLegacyProfile(currentDir: string): string[] {
  const appData = app.getPath('appData')
  const migrated: string[] = []

  for (const legacyName of LEGACY_PROFILE_DIRS) {
    const legacyDir = join(appData, legacyName)
    if (resolve(legacyDir).toLowerCase() === resolve(currentDir).toLowerCase()) continue
    if (!existsSync(legacyDir)) continue

    mkdirSync(currentDir, { recursive: true })
    for (const file of MIGRATED_FILES) {
      const from = join(legacyDir, file)
      const to = join(currentDir, file)
      if (!existsSync(from) || existsSync(to)) continue
      try {
        copyFileSync(from, to)
        migrated.push(file)
      } catch {
        /* 迁移失败不影响启动，老目录保持原样 */
      }
    }
  }

  return migrated
}
