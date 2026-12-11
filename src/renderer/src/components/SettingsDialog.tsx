import { useEffect, useState } from 'react'
import type { AppSettings, BrowserDataScope, LlmProbeResult, UpdateState } from '@shared/types'
import { useAppStore } from '../store/appStore'

const CLEAR_LABELS: Record<BrowserDataScope, string> = {
  cache: '已清空缓存',
  cookies: '已清空 Cookie',
  all: '已清空全部站点数据（缓存、Cookie、本地存储）'
}

/** Number input → non-negative integer; empty or invalid becomes 0 (= 不限). */
function toCount(raw: string): number {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

export function SettingsDialog() {
  const open = useAppStore((state) => state.settingsOpen)
  const settings = useAppStore((state) => state.settings)
  const backends = useAppStore((state) => state.backends)
  const info = useAppStore((state) => state.info)
  const update = useAppStore((state) => state.update)
  const setOpen = useAppStore((state) => state.setSettingsOpen)
  const save = useAppStore((state) => state.saveSettings)
  const checkForUpdates = useAppStore((state) => state.checkForUpdates)
  const resetUpdateIgnore = useAppStore((state) => state.resetUpdateIgnore)
  const openUpdateRelease = useAppStore((state) => state.openUpdateRelease)

  const [draft, setDraft] = useState<AppSettings | null>(null)
  const [probing, setProbing] = useState(false)
  const [probe, setProbe] = useState<LlmProbeResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [clearing, setClearing] = useState<BrowserDataScope | null>(null)
  const [clearNotice, setClearNotice] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!open || !settings) return
    setDraft(structuredClone(settings))
    setProbe(null)
    setSaved(false)
    setClearing(null)
    setClearNotice(null)
  }, [open, settings])

  if (!open || !draft) return null

  const patchLlm = (patch: Partial<AppSettings['llm']>): void =>
    setDraft({ ...draft, llm: { ...draft.llm, ...patch } })

  const patchBrowser = (patch: Partial<AppSettings['browser']>): void =>
    setDraft({ ...draft, browser: { ...draft.browser, ...patch } })

  const patchAgent = (patch: Partial<AppSettings['agent']>): void =>
    setDraft({ ...draft, agent: { ...draft.agent, ...patch } })

  const testConnection = async (): Promise<void> => {
    setProbing(true)
    setProbe(null)
    try {
      setProbe(await window.api.settings.probeLlm(draft.llm))
    } finally {
      setProbing(false)
    }
  }

  const persist = async (): Promise<void> => {
    setSaving(true)
    try {
      await save(draft)
      // 先给一个明确的"已保存"反馈再关闭，避免用户以为没生效。
      setSaved(true)
      await new Promise((resolve) => setTimeout(resolve, 550))
      setOpen(false)
    } finally {
      setSaving(false)
    }
  }

  /** 清理动作立即生效，不等「保存」——它改的是磁盘/会话，不是配置项。 */
  const clearBrowserData = async (scope: BrowserDataScope): Promise<void> => {
    setClearing(scope)
    setClearNotice(null)
    try {
      await window.api.browser.clearData(scope)
      setClearNotice({ ok: true, text: CLEAR_LABELS[scope] })
    } catch (error) {
      setClearNotice({
        ok: false,
        text: `清理失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setClearing(null)
    }
  }

  // 点击遮罩不关闭：只有「✕ / 保存 / 取消」三条显式路径，避免误触丢失正在编辑的配置。
  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-label="设置">
        <header className="dialog-header">
          <h2>设置</h2>
          <button type="button" className="dialog-close" title="关闭" onClick={() => setOpen(false)}>
            ✕
          </button>
        </header>

        <div className="dialog-body">
          <section className="field-group">
            <h3>模型（OpenAI 兼容接口）</h3>
            <label className="field">
              <span>Base URL</span>
              <input
                value={draft.llm.baseUrl}
                placeholder="https://api.deepseek.com"
                onChange={(event) => patchLlm({ baseUrl: event.target.value })}
              />
            </label>
            <label className="field">
              <span>API Key</span>
              <input
                type="password"
                value={draft.llm.apiKey}
                placeholder="sk-..."
                autoComplete="off"
                onChange={(event) => patchLlm({ apiKey: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Model ID</span>
              <input
                value={draft.llm.modelId}
                placeholder="deepseek-flash"
                onChange={(event) => patchLlm({ modelId: event.target.value })}
              />
            </label>
            <div className="field-row">
              <label className="field">
                <span>Temperature</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  value={draft.llm.temperature}
                  onChange={(event) => patchLlm({ temperature: Number(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>Max tokens</span>
                <input
                  type="number"
                  min="1"
                  max="393216"
                  step="1024"
                  value={draft.llm.maxTokens}
                  onChange={(event) => patchLlm({ maxTokens: Number(event.target.value) })}
                />
              </label>
            </div>
            <p className="field-hint">
              DeepSeek：Base URL 用 <code>https://api.deepseek.com</code>，模型 <code>deepseek-flash</code> 或{' '}
              <code>deepseek-v4-pro</code>；temperature 官方默认 1（0–2），max tokens 范围 1–393216（默认 8192，
              思考模式默认 65536）。本应用默认给 DeepSeek 发 <code>thinking: disabled</code>：思考模式更慢，且会让
              temperature 失效。
            </p>

            <div className="probe-row">
              <button type="button" className="ghost-button" disabled={probing} onClick={() => void testConnection()}>
                {probing ? '测试中…' : '测试连接'}
              </button>
              {probe && (
                <span className={`probe-result${probe.ok ? ' is-ok' : ' is-bad'}`}>
                  {probe.ok ? `✓ ${probe.message}` : `✕ ${probe.message}`}
                </span>
              )}
            </div>
          </section>

          <section className="field-group">
            <h3>Agent 单轮预算</h3>
            <div className="field-row">
              <label className="field">
                <span>Token 预算</span>
                <input
                  type="number"
                  min="0"
                  step="100000"
                  value={draft.agent.maxTokens}
                  onChange={(event) => patchAgent({ maxTokens: toCount(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>时长（分钟）</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={Math.round(draft.agent.maxDurationMs / 60_000)}
                  onChange={(event) => patchAgent({ maxDurationMs: toCount(event.target.value) * 60_000 })}
                />
              </label>
              <label className="field">
                <span>步数兜底</span>
                <input
                  type="number"
                  min="0"
                  step="50"
                  value={draft.agent.maxSteps}
                  onChange={(event) => patchAgent({ maxSteps: toCount(event.target.value) })}
                />
              </label>
            </div>
            <p className="field-hint">
              一条用户消息算一轮，共享这三份预算：任一用尽就停下并说明停在哪个上限，发下一条消息后重新计数。0 表示不限。
              token 数是按文本估算的（中文约 0.6 token/字），用于控制成本与上下文，不是账单；步数兜底默认
              400，用来防死循环。
            </p>
          </section>

          <section className="field-group">
            <h3>浏览器</h3>
            <label className="field">
              <span>渲染后端</span>
              <select
                value={draft.browser.backend}
                onChange={(event) =>
                  patchBrowser({ backend: event.target.value as AppSettings['browser']['backend'] })
                }
              >
                {backends.map((backend) => (
                  <option key={backend.kind} value={backend.kind} disabled={!backend.supported}>
                    {backend.label}
                    {backend.supported ? '' : '（不可用）'}
                  </option>
                ))}
              </select>
            </label>
            <p className="field-hint">切换后立即重建浏览器面板；两种后端共用同一套 agent 工具。</p>

            <label className="field">
              <span>主页</span>
              <input
                value={draft.browser.homeUrl}
                placeholder="https://www.baidu.com"
                onChange={(event) => patchBrowser({ homeUrl: event.target.value })}
              />
            </label>
            <p className="field-hint">新建标签页、以及右上角 ＋ 时打开这个地址。</p>

            <h4 className="field-subhead">站点数据</h4>
            <p className="field-hint">
              只清理内嵌浏览器的存储分区（<code>persist:agent-browser</code>），不会影响应用本身与左侧会话。
              已打开的页面需要刷新后才生效；此操作立即执行，不必点「保存」。
            </p>
            <div className="button-row">
              {(['cache', 'cookies', 'all'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  className="ghost-button"
                  disabled={clearing !== null}
                  onClick={() => void clearBrowserData(scope)}
                >
                  {clearing === scope
                    ? '清理中…'
                    : scope === 'cache'
                      ? '清空缓存'
                      : scope === 'cookies'
                        ? '清空 Cookie'
                        : '清空全部站点数据'}
                </button>
              ))}
            </div>
            {clearNotice && (
              <p className={`field-hint${clearNotice.ok ? ' is-ok' : ' is-bad'}`}>{clearNotice.text}</p>
            )}
          </section>

          <section className="field-group">
            <h3>更新</h3>
            <div className="probe-row">
              <button
                type="button"
                className="ghost-button"
                disabled={update?.status === 'checking'}
                onClick={() => void checkForUpdates()}
              >
                {update?.status === 'checking' ? '检查中…' : '检查更新'}
              </button>
              <span className={`probe-result${updateTone(update)}`}>{describeUpdate(update)}</span>
            </div>
            {update?.ignoredVersion && (
              <p className="field-hint">
                已忽略 v{update.ignoredVersion} 的更新提醒（出现更高版本时会重新提示）。
                <button type="button" className="update-link" onClick={() => void resetUpdateIgnore()}>
                  恢复提醒
                </button>
              </p>
            )}
            {update?.update && (
              <button type="button" className="update-link" onClick={openUpdateRelease}>
                在 GitHub 查看 v{update.update.version} 的发布说明
              </button>
            )}
            <p className="field-hint">
              {update?.autoCheckEnabled
                ? '启动时会自动检查 GitHub Release，异步进行，不阻塞窗口显示。'
                : '开发态默认关闭启动检查（打包版自动开启），MY_AGENT_UPDATE_CHECK=1 可开启；这里的手动检查始终可用。'}
            </p>
          </section>

          {info && (
            <section className="field-group meta">
              <h3>关于</h3>
              <p>
                版本 {info.version} · Electron {info.electron} · {info.platform}
              </p>
              {info.cdpPort !== null && (
                <p>
                  调试端口 {info.cdpPort}（CDP，可用 <code>pnpm cdp list</code> 查看目标）
                </p>
              )}
              <p className="config-path">配置文件：{info.configPath}</p>
              <p className="config-path">会话目录：{info.sessionsPath}</p>
              <p className="config-path">网页缓存：{info.cachePath}</p>
            </section>
          )}
        </div>

        <footer className="dialog-footer">
          <button type="button" className="ghost-button" onClick={() => setOpen(false)}>
            取消
          </button>
          <button type="button" className="primary-button" disabled={saving} onClick={() => void persist()}>
            {saving ? '保存中…' : saved ? '✓ 已保存' : '保存'}
          </button>
        </footer>
      </div>
    </div>
  )
}

function describeUpdate(state: UpdateState | null): string {
  if (!state) return '尚未检查'
  switch (state.status) {
    case 'idle':
      return '尚未检查'
    case 'checking':
      return '正在检查…'
    case 'up-to-date':
      return '✓ 已是最新版本'
    case 'available':
      return `发现新版本 v${state.update?.version ?? ''}`
    case 'ignored':
      return `已忽略 v${state.update?.version ?? state.ignoredVersion ?? ''}`
    case 'later':
      return `v${state.update?.version ?? ''} 已推迟到下次启动提示`
    case 'downloading':
      return `正在下载 v${state.update?.version ?? ''}…`
    case 'verifying':
      return `正在校验 v${state.update?.version ?? ''} 安装包…`
    case 'downloaded':
      return `✓ v${state.update?.version ?? ''} 安装包已下载，可安装`
    case 'error':
      return `✕ ${state.error ?? '检查失败'}`
    default:
      return ''
  }
}

function updateTone(state: UpdateState | null): string {
  if (!state) return ''
  if (state.status === 'error') return ' is-bad'
  if (state.status === 'up-to-date' || state.status === 'downloaded') return ' is-ok'
  return ''
}
