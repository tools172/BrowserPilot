import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@main': resolve(__dirname, 'src/main'),
  '@renderer': resolve(__dirname, 'src/renderer/src')
}

export default defineConfig({
  main: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: { alias },
    // 显式绑 127.0.0.1：Node 在 Windows 上把 localhost 优先解析成 ::1，
    // Vite 只监听 IPv6 时 Electron/Chromium 连 127.0.0.1 会 ERR_CONNECTION_REFUSED，
    // 开发态窗口就会白屏（F5 调试同样受影响）。
    server: { host: '127.0.0.1', port: 5173 },
    build: { minify: 'esbuild' },
    plugins: [react()]
  }
})
