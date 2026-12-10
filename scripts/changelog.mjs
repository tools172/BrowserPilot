#!/usr/bin/env node
/**
 * 根据 Conventional Commits 自动生成 CHANGELOG.md 与 Release Notes。
 *
 * 提交信息约定（type 决定归入哪一节）：
 *   feat(ui): add a splitter        -> 新功能
 *   fix(agent): stop on budget      -> 问题修复
 *   feat!: rename the ipc channel   -> 破坏性变更（! 或 body 里的 BREAKING CHANGE:）
 *
 * 用法：
 *   node scripts/changelog.mjs                                预览到 stdout
 *   node scripts/changelog.mjs --write                        写入 CHANGELOG.md
 *   node scripts/changelog.mjs --check                        校验 CHANGELOG.md 是否最新
 *   node scripts/changelog.mjs --version v0.2.0 --notes       生成某个 tag 的 Release Notes
 *   node scripts/changelog.mjs --version v0.2.0 --notes --output notes.md
 *
 * 说明：
 *   - 只依赖 git，不引入任何第三方包；CI 里不需要额外安装工具。
 *   - 已发布的版本按 tag 切分；tag 之后的提交归入 Unreleased。
 *   - 约定式提交之外的提交归入"其他变更"，不会丢。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHANGELOG_PATH = resolve(ROOT, 'CHANGELOG.md')

/** 生成文件的固定头部（不含版本段，方便 --check 精确比对）。 */
const HEADER = `# Changelog

本项目所有值得注意的变更都记录在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

本文件由 \`pnpm changelog\` 根据 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 自动生成，请勿手工编辑。
`

/** 各类提交在 CHANGELOG 里的顺序与标题。 */
const SECTIONS = [
  ['feat', '新功能'],
  ['fix', '问题修复'],
  ['security', '安全'],
  ['perf', '性能优化'],
  ['refactor', '重构'],
  ['docs', '文档'],
  ['build', '构建'],
  ['ci', '持续集成'],
  ['test', '测试'],
  ['style', '代码样式'],
  ['revert', '回滚'],
  ['chore', '杂项']
]
const KNOWN_TYPES = new Set(SECTIONS.map(([type]) => type))
/** 这些类型只用于内部维护，不进入 CHANGELOG（破坏性变更仍会出现在最前面）。 */
const HIDDEN_TYPES = new Set(['chore'])

const CONVENTIONAL = /^(?<type>[a-zA-Z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?:\s*(?<title>.+)$/

const USAGE = `用法:
  node scripts/changelog.mjs [--write | --check]
  node scripts/changelog.mjs --version <vX.Y.Z> --notes [--output <文件>]

选项:
  --write            重新生成并写入 CHANGELOG.md
  --check            CHANGELOG.md 与提交历史不一致时以退出码 1 结束
  --version <tag>    指定 tag（可写 v0.2.0 或 0.2.0），用于 --notes
  --notes            只输出该 tag 的 Release Notes
  --output <文件>    把输出写入文件（默认 stdout）
  -h, --help         显示本帮助
`

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: allowFail ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    if (allowFail) return ''
    const stderr = error.stderr ? String(error.stderr).trim() : ''
    throw new Error(`git ${args.join(' ')} 失败${stderr ? `：${stderr}` : ''}`)
  }
}

function gitOk(args) {
  try {
    execFileSync('git', args, { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** GitHub 上的 owner/repo；本地从 origin 推断，CI 里用 GITHUB_REPOSITORY。 */
function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY
  const remote = git(['remote', 'get-url', 'origin'], { allowFail: true }).trim()
  const cleaned = remote.replace(/\.git$/, '')
  const match = /github\.com[:/]([^/]+)\/([^/]+)$/.exec(cleaned)
  return match ? `${match[1]}/${match[2]}` : null
}

function parseSemver(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(tag)
  if (!match) return null
  return {
    raw: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

/** SemVer 2.0 优先级比较；返回 <0 / 0 / >0。 */
function compareSemver(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  const left = a.prerelease
  const right = b.prerelease
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1

  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i += 1) {
    const x = left[i]
    const y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y)
      continue
    }
    if (xNumeric) return -1
    if (yNumeric) return 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 版本从旧到新排序。 */
function loadTags() {
  const names = git(['tag', '--list', 'v*'])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const tags = []
  for (const name of names) {
    const semver = parseSemver(name)
    if (!semver) continue
    const sha = git(['rev-list', '-n', '1', name]).trim()
    const date = git(['log', '-1', '--format=%cs', name]).trim()
    tags.push({ name, version: semver.raw, semver, sha, date })
  }
  tags.sort((a, b) => compareSemver(a.semver, b.semver))
  return tags
}

function parseCommitRecord(raw) {
  const records = raw.split('\x1e')
  const commits = []
  for (const record of records) {
    const line = record.trim()
    if (!line) continue
    const [sha, shortSha, date, subject, ...bodyParts] = line.split('\x1f')
    const body = bodyParts.join('\x1f').trim()
    commits.push({ sha, shortSha, date, subject: (subject ?? '').trim(), body })
  }
  return commits
}

function parseCommit({ sha, shortSha, date, subject, body }) {
  const match = CONVENTIONAL.exec(subject)
  const type = match ? match.groups.type.toLowerCase() : 'other'
  const scope = match && match.groups.scope ? match.groups.scope.trim() : ''
  const title = match ? match.groups.title.trim() : subject
  const breakingNote = extractBreakingNote(body)
  const breaking = Boolean((match && match.groups.bang) || breakingNote)
  return { sha, shortSha, date, type, scope, title, body, breaking, breakingNote }
}

function extractBreakingNote(body) {
  if (!body) return ''
  const match = /BREAKING[ -]CHANGE:\s*([\s\S]+)/.exec(body)
  return match ? match[1].trim() : ''
}

/** 取某个区间的提交（区间为空则取全部历史），按 git log 默认顺序（新到旧）。 */
function loadCommits(range) {
  const args = ['log', '--no-merges', '--pretty=format:%H%x1f%h%x1f%cs%x1f%s%x1f%b%x1e']
  if (range) args.push(range)
  return parseCommitRecord(git(args)).map(parseCommit)
}

function commitLink(commit, slug) {
  return slug
    ? `[${commit.shortSha}](https://github.com/${slug}/commit/${commit.sha})`
    : commit.shortSha
}

function entryLine(commit, slug, useBreakingNote = false) {
  const scope = commit.scope ? `**${commit.scope}**: ` : ''
  const title = useBreakingNote && commit.breakingNote ? commit.breakingNote.replace(/\s+/g, ' ').trim() : commit.title
  return `- ${scope}${title} (${commitLink(commit, slug)})`
}

/** 把一个版本的提交渲染成若干 ### 小节。 */
function renderSections(commits, slug) {
  const lines = []
  const breaking = commits.filter((commit) => commit.breaking)
  if (breaking.length > 0) {
    lines.push('### ⚠ 破坏性变更', '')
    for (const commit of breaking) lines.push(entryLine(commit, slug, true))
    lines.push('')
  }

  for (const [type, heading] of SECTIONS) {
    if (HIDDEN_TYPES.has(type)) continue
    const group = commits.filter((commit) => commit.type === type)
    if (group.length === 0) continue
    lines.push(`### ${heading}`, '')
    for (const commit of group) lines.push(entryLine(commit, slug))
    lines.push('')
  }

  const others = commits.filter(
    (commit) => !KNOWN_TYPES.has(commit.type) && !HIDDEN_TYPES.has(commit.type)
  )
  if (others.length > 0) {
    lines.push('### 其他变更', '')
    for (const commit of others) lines.push(entryLine(commit, slug))
    lines.push('')
  }

  return lines
}

function renderUnreleased(commits, slug) {
  const lines = ['## [Unreleased]', '']
  const body = renderSections(commits, slug)
  if (body.length === 0) lines.push('_暂无未发布变更。_', '')
  else lines.push(...body)
  return lines
}

function renderReleasedTag(tag, previousTag, commits, slug) {
  const lines = [`## [${tag.version}] - ${tag.date}`, '']
  if (slug && previousTag) {
    lines.push(
      `[对比 ${previousTag.name}...${tag.name}](https://github.com/${slug}/compare/${previousTag.name}...${tag.name})`,
      ''
    )
  }
  const body = renderSections(commits, slug)
  if (body.length === 0) lines.push('_本次发布没有需要记录的变更。_', '')
  else lines.push(...body)
  return lines
}

/** 生成完整 CHANGELOG.md 文本。 */
export function buildChangelog() {
  const slug = repoSlug()
  const tags = loadTags()
  const latestTag = tags.length > 0 ? tags[tags.length - 1] : null

  const lines = [`${HEADER.trimEnd()}`, '']
  lines.push(...renderUnreleased(loadCommits(latestTag ? `${latestTag.name}..HEAD` : ''), slug))

  for (let index = tags.length - 1; index >= 0; index -= 1) {
    const tag = tags[index]
    const previousTag = index > 0 ? tags[index - 1] : null
    const range = previousTag ? `${previousTag.name}..${tag.name}` : tag.sha
    lines.push(...renderReleasedTag(tag, previousTag, loadCommits(range), slug))
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

/** 生成某个 tag 的 Release Notes（用于 GitHub Release 正文）。 */
export function buildReleaseNotes(versionTag) {
  const slug = repoSlug()
  const tags = loadTags()
  const wanted = versionTag.startsWith('v') ? versionTag : `v${versionTag}`
  const target = tags.find((tag) => tag.name === wanted)
  if (!target) {
    throw new Error(`找不到 tag ${wanted}，已有：${tags.map((tag) => tag.name).join(', ') || '(无)'}`)
  }

  const index = tags.indexOf(target)
  let previousTag = null
  for (let i = index - 1; i >= 0; i -= 1) {
    if (gitOk(['merge-base', '--is-ancestor', tags[i].sha, target.sha])) {
      previousTag = tags[i]
      break
    }
  }

  const commits = loadCommits(previousTag ? `${previousTag.name}..${target.name}` : target.sha)
  const lines = []
  const body = renderSections(commits, slug)
  if (body.length === 0) lines.push('_本次发布没有需要记录的变更。_')
  else lines.push(...body)

  if (slug && previousTag) {
    lines.push(
      `**完整变更**：[${previousTag.name}...${target.name}](https://github.com/${slug}/compare/${previousTag.name}...${target.name})`
    )
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** 重新生成并写入 CHANGELOG.md，返回内容。 */
export function writeChangelog() {
  const content = buildChangelog()
  writeFileSync(CHANGELOG_PATH, content, 'utf8')
  return content
}

function readCurrentChangelog() {
  try {
    return readFileSync(CHANGELOG_PATH, 'utf8')
  } catch {
    return null
  }
}

function parseArgs(argv) {
  const options = { write: false, check: false, notes: false, version: null, output: null, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--write') options.write = true
    else if (arg === '--check') options.check = true
    else if (arg === '--notes') options.notes = true
    else if (arg === '--version') options.version = argv[(i += 1)]
    else if (arg.startsWith('--version=')) options.version = arg.slice('--version='.length)
    else if (arg === '--output') options.output = argv[(i += 1)]
    else if (arg.startsWith('--output=')) options.output = arg.slice('--output='.length)
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`未知参数：${arg}`)
  }
  if ((options.write ? 1 : 0) + (options.check ? 1 : 0) > 1) {
    throw new Error('--write 与 --check 不能同时使用')
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return
  }

  if (options.notes) {
    if (!options.version) throw new Error('--notes 需要配合 --version <tag> 使用')
    const notes = buildReleaseNotes(options.version)
    if (options.output) {
      const target = resolve(options.output)
      writeFileSync(target, notes, 'utf8')
      console.log(`已写入 ${relative(ROOT, target) || target}`)
    } else {
      process.stdout.write(notes)
    }
    return
  }

  if (options.write) {
    writeChangelog()
    console.log(`已更新 ${relative(ROOT, CHANGELOG_PATH)}`)
    return
  }

  if (options.check) {
    const expected = buildChangelog()
    const current = readCurrentChangelog()
    if (current !== expected) {
      console.error('CHANGELOG.md 与提交历史不一致，请运行 `pnpm changelog` 后提交。')
      process.exitCode = 1
      return
    }
    console.log('CHANGELOG.md 已是最新。')
    return
  }

  process.stdout.write(buildChangelog())
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
