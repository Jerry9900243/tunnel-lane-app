import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 版本＝打包時間（台灣）：下載網址永遠一樣，靠這個分辨裝的是哪一版
const BUILD = new Date(Date.now() + 8 * 3600e3).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');

export default defineConfig({
  define: { __BUILD__: JSON.stringify(BUILD) },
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
      '/highway': {
        target: 'https://traffic.transportdata.tw/MOTC/v2/Road/Traffic',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/highway/, ''),
      },
      '/freeway': {
        target: process.env.FREEWAY_TARGET || 'https://tisvcloud.freeway.gov.tw',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/freeway/, ''),
      },
    },
  },
});
