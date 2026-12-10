#!/usr/bin/env node
/**
 * 极简 CDP 客户端，用来在开发期检查/驱动正在运行的 App。
 *
 *   pnpm cdp list
 *   pnpm cdp eval "document.title" --url=example
 *   pnpm cdp shot ./tmp/shot.png --url=example
 *
 * 端口默认 9333，可用 --port 或环境变量 CDP_PORT 覆盖。
 * 目标是 CDP 的 /json/list 里的一条记录：主窗口渲染进程是 type=page，
 * 每个 <webview> 标签页也会作为独立 target 出现（url 指向其页面）。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const USAGE = `用法:
  node scripts/cdp.mjs list [--port 9333]
  node scripts/cdp.mjs eval "<表达式>" [--file <脚本.js>] [--type page|webview] [--url <匹配串>]
  node scripts/cdp.mjs shot <输出文件.png> [--type page|webview] [--url <匹配串>] [--target <序号>]

选项:
  --port <n>       CDP 端口（默认 9333 / 环境变量 CDP_PORT）
  --type <t>       按 target 类型选：page = 应用 UI，webview = 右侧浏览器标签页
  --file <p>       从文件读取表达式（复杂多行脚本用这个，避免命令行转义）
  --url <s>        按 url/title 子串选择目标
  --target <n>     按 /json/list 下标选择目标

默认目标 = 第一个 type=page（也就是应用自己的界面）。
`

const argv = process.argv.slice(2)
const command = argv[0]

function readOption(name, fallback = undefined) {
  const index = argv.findIndex((arg) => arg === `--${name}`)
  if (index >= 0 && argv[index + 1]) return argv[index + 1]
  const inline = argv.find((arg) => arg.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  return fallback
}

const port = Number(readOption('port', process.env.CDP_PORT ?? 9333))
const filterUrl = readOption('url')
const filterType = readOption('type')
const filterIndex = readOption('target')
const scriptFile = readOption('file')
const skipNext = new Set()
for (let i = 0; i < argv.length; i += 1) {
  if (['--port', '--url', '--type', '--target', '--file'].includes(argv[i])) skipNext.add(i + 1)
}
const positional = argv.filter((arg, index) => index > 0 && !arg.startsWith('--') && !skipNext.has(index))

if (!command || command === 'help' || command === '--help') {
  console.log(USAGE)
  process.exit(command ? 0 : 1)
}

const endpoint = `http://127.0.0.1:${port}`

async function listTargets() {
  let response
  try {
    response = await fetch(`${endpoint}/json/list`)
  } catch {
    throw new Error(
      `连不上 CDP ${endpoint}：请确认应用正在运行（pnpm dev 默认开启 9333），或用 --port 指定端口。`
    )
  }
  if (!response.ok) throw new Error(`CDP ${endpoint} 返回 ${response.status}`)
  return response.json()
}

function pickTarget(targets) {
  if (filterIndex !== undefined) {
    const target = targets[Number(filterIndex)]
    if (!target) throw new Error(`没有下标为 ${filterIndex} 的目标`)
    return target
  }

  const matches = targets.filter((item) => {
    const byType = filterType ? item.type === filterType : true
    const byUrl = filterUrl
      ? (item.url ?? '').includes(filterUrl) || (item.title ?? '').includes(filterUrl)
      : true
    return byType && byUrl
  })

  if (filterType || filterUrl) {
    const target = matches.find((item) => item.webSocketDebuggerUrl)
    if (!target) {
      throw new Error(
        `没有匹配（type=${filterType ?? '*'} url=${filterUrl ?? '*'}）的目标，先运行 list 看看`
      )
    }
    return target
  }

  const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
  if (!page) throw new Error('没有可调试的 page 目标')
  return page
}

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', () => rejectOpen(new Error('CDP WebSocket 连接失败')), {
      once: true
    })
  })

  let nextId = 0
  const pending = new Map()

  socket.addEventListener('message', (event) => {
    const data = JSON.parse(event.data)
    const entry = pending.get(data.id)
    if (!entry) return
    pending.delete(data.id)
    if (data.error) entry.reject(new Error(`${data.error.message} (${data.error.code})`))
    else entry.resolve(data.result)
  })

  const call = (method, params = {}) =>
    new Promise((resolveCall, rejectCall) => {
      const id = ++nextId
      pending.set(id, { resolve: resolveCall, reject: rejectCall })
      socket.send(JSON.stringify({ id, method, params }))
    })

  return { call, close: () => socket.close() }
}

async function main() {
  if (command === 'list') {
    const targets = await listTargets()
    const rows = targets.map((target, index) => ({
      index,
      type: target.type,
      title: target.title,
      url: target.url,
      attached: target.attached
    }))
    console.table(rows)
    return
  }

  if (command === 'eval') {
    const expression = scriptFile ? await readFile(scriptFile, 'utf8') : positional[0]
    if (!expression) throw new Error('缺少表达式参数（或 --file）')
    const target = pickTarget(await listTargets())
    const { call, close } = await connect(target)
    try {
      const result = await call('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
      })
      if (result.exceptionDetails) {
        console.error(JSON.stringify(result.exceptionDetails, null, 2))
        process.exitCode = 1
        return
      }
      const value = result.result?.value
      console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
    } finally {
      close()
    }
    return
  }

  if (command === 'shot') {
    const out = positional[0]
    if (!out) throw new Error('缺少输出文件参数')
    const target = pickTarget(await listTargets())
    const { call, close } = await connect(target)
    try {
      const shot = await call('Page.captureScreenshot', { format: 'png' })
      const filePath = resolve(out)
      await mkdir(dirname(filePath), { recursive: true })
      await writeFile(filePath, Buffer.from(shot.data, 'base64'))
      console.log(`已保存 ${filePath}`)
    } finally {
      close()
    }
    return
  }

  console.error(`未知命令 "${command}"\n\n${USAGE}`)
  process.exit(1)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
