import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2020' },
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
