import { defineConfig } from 'vite'

// 渲染层只产出静态文件，由 Electron 的 app:// 协议加载；开发时用 vite dev server。
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome130',
  },
  server: {
    host: '127.0.0.1',
    port: 5199,
    strictPort: true,
  },
})
