import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// 화면(React + shadcn/ui) 소스는 ui/ 에 있고, 빌드 결과는 renderer/ 로 나간다 (Electron 이 renderer/index.html 을 연다).
export default defineConfig({
  root: fileURLToPath(new URL('./ui', import.meta.url)),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./ui/src', import.meta.url)) },
  },
  build: {
    outDir: fileURLToPath(new URL('./renderer', import.meta.url)),
    emptyOutDir: true,
    target: 'chrome130',
    // CSP(script-src 'self') 를 지키기 위해 인라인 스크립트/모듈 프리로드 폴리필을 쓰지 않는다
    modulePreload: false,
    cssCodeSplit: false,
  },
});
