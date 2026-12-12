import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    alias: {
      '@yierbubu/plugin-sdk/drawing': fileURLToPath(new URL('./packages/plugin-sdk/src/drawing.ts', import.meta.url)),
      '@yierbubu/plugin-sdk': fileURLToPath(new URL('./packages/plugin-sdk/src/index.ts', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist/frontend',
    rollupOptions: {
      input: ['index.html', 'settings.html', 'pet-menu.html', 'update.html'],
    },
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**', '**/KuroCat/**', '**/study/**'],
    },
  },
});
