import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiPort = Number(process.env.API_PORT || 4000);
const apiTarget = process.env.VITE_PROXY_TARGET || `http://127.0.0.1:${apiPort}`;
const webPort = Number(process.env.WEB_PORT || 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: [
      'yjs',
      'y-protocols',
      'lib0',
      '@tiptap/core',
      '@tiptap/pm',
      '@tiptap/y-tiptap',
      'prosemirror-state',
      'prosemirror-view',
      'prosemirror-model',
      'prosemirror-transform'
    ]
  },
  optimizeDeps: {
    include: ['yjs', 'y-protocols/awareness', 'lib0/encoding', 'lib0/decoding']
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('lowlight') || id.includes('highlight.js')) return 'vendor-highlight';
          if (
            id.includes('@tiptap') ||
            id.includes('prosemirror') ||
            id.includes('/yjs/') ||
            id.includes('\\yjs\\') ||
            id.includes('y-protocols') ||
            id.includes('/lib0/') ||
            id.includes('\\lib0\\')
          ) {
            return 'vendor-tiptap';
          }
          if (id.includes('@dnd-kit')) return 'vendor-dnd';
          if (id.includes('@tanstack')) return 'vendor-query';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('react-router') || id.includes('react-dom') || id.includes('/react/') || id.includes('\\react\\') || id.includes('zustand')) {
            return 'vendor-react';
          }
          return undefined;
        }
      }
    }
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true
      },
      '/health': {
        target: apiTarget,
        changeOrigin: true
      },
      '/openapi.json': {
        target: apiTarget,
        changeOrigin: true
      },
      '/mcp': {
        target: apiTarget,
        changeOrigin: true
      },
      '/ws': {
        target: apiTarget.replace(/^http/, 'ws'),
        ws: true,
        configure: (proxy) => {
          proxy.on('error', (_err, _req, res) => {
            if (res && !('writeHead' in res) && typeof res.destroy === 'function') {
              res.destroy();
            }
          });
          proxy.on('proxyReqWs', (_proxyReq, _req, socket) => {
            socket.on('error', () => {
              // Ignore aborted client sockets during navigation or teardown
            });
          });
        }
      }
    }
  }
});
