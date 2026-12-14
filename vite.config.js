import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2020',
    // index.html = 手機畫面；car.html = Android Auto 車機畫面 / 背景語音引擎
    rollupOptions: { input: { main: resolve(__dirname, 'index.html'), car: resolve(__dirname, 'car.html') } },
  },
  server: {
    host: true,
    // 瀏覽器開發時代理高公局資料（App 內則由原生 HTTP 直連）
    proxy: {
      '/freeway': {
        target: process.env.FREEWAY_TARGET || 'https://tisvcloud.freeway.gov.tw',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/freeway/, ''),
      },
    },
  },
});
