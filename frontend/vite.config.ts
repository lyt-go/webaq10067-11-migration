import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { releaseManifest } from './build/release-manifest'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
// 发布到子路径时用 APP_BASE 指定前缀，例如：
//   APP_BASE=/atlas/release-a/ npm run build
// 命令行 --base 仍会覆盖这里的默认值。
export default defineConfig({
  base: process.env.APP_BASE || '/',
  plugins: [vue(), releaseManifest()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    rollupOptions: { input: { app: 'index.html', desk: 'desk.html' } },
    sourcemap: false,
  },
})
