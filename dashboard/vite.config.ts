import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// `npm run dev` serves the app with hot reload and sends the data and source
// requests to bin/dashboard, which must be running (default port 8765).
const api = `http://127.0.0.1:${process.env.DASHBOARD_PORT || 8765}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: { host: '127.0.0.1', proxy: { '/api': api, '/map': api } },
  build: { outDir: 'dist', emptyOutDir: true },
});
