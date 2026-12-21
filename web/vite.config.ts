import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // MapLibre 6 loads its worker file from next to its own script; pre-bundling moves the script and loses the worker
  optimizeDeps: { exclude: ['maplibre-gl'] },
  server: {
    port: 5173,
    // The browser calls /api/...; Vite forwards it to the Express server, so there are no CORS issues
    proxy: { '/api': 'http://localhost:3001' },
    // Allow importing ../shared (geometry + off-route tracker used by both server and browser)
    fs: { allow: ['..'] },
  },
});
