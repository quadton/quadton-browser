import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ESM module shared with the Node server and Vercel function
import { createProxyHandler } from '../../server/proxy-core.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const proxy = createProxyHandler();

export default defineConfig({
  resolve: {
    alias: {
      '@quadton/engine': path.resolve(dir, '../engine/src/index.ts'),
    },
  },
  plugins: [
    {
      name: 'quadton-dev-proxy',
      configureServer(server) {
        // Serve /api/proxy during `npm run dev` with the same locked-down handler.
        server.middlewares.use('/api/proxy', (req, res, next) => {
          if (!req.url || !req.url.includes('url=')) {
            next();
            return;
          }
          void proxy(req, res);
        });
        server.middlewares.use('/api/health', (_req, res) => {
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, service: 'quadton-browser-dev' }));
        });
      },
    },
  ],
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    reportCompressedSize: true,
  },
  server: { host: '0.0.0.0', port: 5173, strictPort: true },
  preview: { host: '0.0.0.0', port: 4173 },
});
