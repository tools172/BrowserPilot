#!/usr/bin/env node
/**
 * 版本发布辅助脚本。
 *
 * 典型流程（main 受保护，只能通过 PR 合入）：
 *   1. 在 dev 上：pnpm release minor        # 改版本号 + 重新生成 CHANGELOG + 提交
 *   2. git push origin dev，然后开 dev -> main 的 PR，等 CI 通过后合并
 *   3. 切到最新 main：pnpm release --tag-only   # 打 annotated tag（例如 v0.2.0）
 *   4. git push origin v0.2.0                 # 触发 Release 工作流，自动构建并发布
 *
 * 用法：
 *   node scripts/release.mjs <patch|minor|major|X.Y.Z> [--dry-run] [--push]
 *   node scripts/release.mjs --tag-only [--dry-run] [--push]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildChangelog, writeChangelog } from './changelog.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_PATH = resolve(ROOT, 'package.json')

const USAGE = `用法:
  pnpm release <patch|minor|major|X.Y.Z> [--dry-run] [--push]
  pnpm release --tag-only [--dry-run] [--push]

说明:
  默认流程          修改 package.json 版本号 -> 重新生成 CHANGELOG.md -> 提交到当前分支
                    （要求当前在 dev 分支、工作区干净）
  --tag-only        在 main 上为当前 package.json 版本创建 annotated tag vX.Y.Z
  --dry-run         只打印将要做的修改，不写文件、不提交、不建 tag
  --push            提交后自动 git push（tag-only 时推送 tag）

发布的完整流程见 docs/dev/10-ci-cd.md。
`

function fail(message) {
  console.error(`✖ ${message}`)
  process.exit(1)
}

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    }).trimEnd()
  } catch (error) {
    if (allowFail) return ''
    const stderr = error.stderr ? String(error.stderr).trim() : ''
    throw new Error(`git ${args.join(' ')} 失败${stderr ? `：${stderr}` : ''}`)
  }
}

function currentBranch() {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'])
}

function ensureClean() {
  const dirty = git(['status', '--porcelain'])
  if (dirty) {
    fail(`工作区不干净，先提交或 stash：\n${dirty}`)
  }
}

function parseArgs(argv) {
  const options = { bump: null, tagOnly: false, dryRun: false, push: false, help: false }
  for (const arg of argv) {
    if (arg === '--tag-only') options.tagOnly = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--push') options.push = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('-')) fail(`未知参数：${arg}`)
    else if (options.bump) fail(`多余的参数：${arg}`)
    else options.bump = arg
  }
  return options
}

function resolveNextVersion(current, bump) {
  if (!bump) fail('缺少版本参数：patch / minor / major / X.Y.Z')
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(bump)) return bump

  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current)
  if (!match) fail(`当前版本号不是 X.Y.Z 形式：${current}`)
  const [major, minor, patch] = match.slice(1).map(Number)

  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  return fail(`无法识别的版本参数：${bump}`)
}

function writeVersion(version) {
  const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
  pkg.version = version
  writeFileSync(PACKAGE_PATH, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
}

function tagOnly(options) {
  const branch = currentBranch()
  if (branch !== 'main') {
    fail(`打 tag 只允许在 main 上进行（当前：${branch}）。请先合并 dev -> main 的 PR，再切到 main。`)
  }
  ensureClean()

  const { version } = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
  const tag = `v${version}`
  if (git(['tag', '--list', tag])) fail(`tag ${tag} 已存在`)

  if (options.dryRun) {
    console.log(`[dry-run] 将创建 annotated tag ${tag}`)
    return
  }

  git(['tag', '-a', tag, '-m', `BrowserPilot ${tag}`])
  console.log(`✔ 已创建 tag ${tag}`)

  if (options.push) {
    git(['push', 'origin', tag])
    console.log(`✔ 已推送 ${tag}，Release 工作流将自动构建并发布`)
  } else {
    console.log(`下一步：git push origin ${tag}`)
  }
}

function bumpVersion(options) {
  const branch = currentBranch()
  if (branch !== 'dev') {
    fail(`版本号变更请在 dev 分支执行（当前：${branch}）。合并 PR 后到 main 上只需 --tag-only。`)
  }
  ensureClean()

  const pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'))
  const next = resolveNextVersion(pkg.version, options.bump)

  if (options.dryRun) {
    console.log(`[dry-run] 版本：${pkg.version} -> ${next}`)
    console.log(`[dry-run] 将重新生成 CHANGELOG.md 并提交 chore(release): v${next}`)
    console.log(`[dry-run] CHANGELOG 预览（前 20 行）：`)
    console.log(buildChangelog().split('\n').slice(0, 20).join('\n'))
    return
  }

  writeVersion(next)
  writeChangelog()

  git(['add', 'package.json', 'CHANGELOG.md'])
  git(['commit', '-m', `chore(release): v${next}`])
  console.log(`✔ 已提交 chore(release): v${next}`)

  if (options.push) {
    git(['push', 'origin', 'dev'])
    console.log('✔ 已推送 dev')
  }

  console.log(`
下一步：
  1. git push origin dev
  2. 打开 dev -> main 的 PR，等待 CI 通过后合并
  3. git checkout main && git pull
  4. pnpm release --tag-only
  5. git push origin v${next}
`)
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return
  }
  if (options.tagOnly) {
    if (options.bump) fail('--tag-only 不接受版本参数（使用 package.json 里的版本）')
    tagOnly(options)
    return
  }
  bumpVersion(options)
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  try {
    main()
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}
