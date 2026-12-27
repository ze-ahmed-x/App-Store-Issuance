import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig(({ mode }) => ({
  // `vite build --mode preview` makes one HTML file with sample data, for a look
  // at the app in any browser.
  plugins: [react(), ...(mode === 'preview' ? [viteSingleFile()] : [])],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '0.0.0.0' },
  // Tablets that are never online keep the web view they shipped with.
  build: { target: ['chrome90', 'safari15'], outDir: mode === 'preview' ? 'dist-preview' : 'dist' },
}));
