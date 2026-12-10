import type { AppSettings } from './types'

export const DEFAULT_HOME_URL = 'https://www.baidu.com'

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    modelId: 'deepseek-chat',
    temperature: 0.3,
    maxTokens: 4096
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
