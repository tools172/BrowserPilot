import type { AppSettings } from './types'

export const DEFAULT_HOME_URL = 'https://www.baidu.com'

/**
 * Persisted session partition used by every browser tab (both backends) and by
 * the settings maintenance actions. The app shell keeps the default partition,
 * so clearing site data here can never touch the UI itself.
 */
export const BROWSER_PARTITION = 'persist:agent-browser'

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    // 官方示例：POST https://api.deepseek.com/chat/completions（客户端会自动补路径）
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    // 官方当前只有两个可选 model id：deepseek-flash（V4.1-Flash）/ deepseek-v4-pro
    modelId: 'deepseek-flash',
    // 官方默认值（提示：思考模式下该参数不生效，见 httpTransport/OpenAiCompatibleClient 注释）
    temperature: 1,
    // 非思考模式的官方默认输出上限（思考模式默认 64K，本项目默认关闭思考模式）
    maxTokens: 8192
  },
  browser: {
    backend: 'webview',
    homeUrl: DEFAULT_HOME_URL
  }
}

/** Hard cap on tool-calling iterations inside a single user turn. */
export const MAX_AGENT_STEPS = 24

/** Max characters returned by the page reading tools. */
export const MAX_PAGE_TEXT = 12_000
