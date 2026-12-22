import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const serverTarget = process.env.CLI_MANAGER_SERVER_URL || 'http://127.0.0.1:3001';
const websocketTarget = serverTarget.replace(/^http/, 'ws');

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: serverTarget,
        changeOrigin: false,
      },
      '/ws': {
        target: websocketTarget,
        changeOrigin: false,
        ws: true,
      },
    },
  },
});
