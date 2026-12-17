#!/usr/bin/env node
// Local Quadton Browser server: serves the built app and the /api/proxy endpoint.
// Usage: npm run proxy   (build first with `npm run build`)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProxyHandler } from './proxy-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'packages', 'app', 'dist');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

const proxyHandler = createProxyHandler({
  allowedOrigins: (process.env.QUADTON_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': String(data.length),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/proxy') {
    await proxyHandler(req, res);
    return;
  }
  if (url.pathname === '/api/health') {
    const body = JSON.stringify({ ok: true, service: 'quadton-browser', version: '1.0.0-alpha.1' });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
    return;
  }
  if (!fs.existsSync(distDir)) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('The app is not built yet. Run "npm run build" first.');
    return;
  }
  // Static files with an SPA fallback to index.html.
  const safePath = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(distDir, safePath);
  if (!file.startsWith(distDir)) file = path.join(distDir, 'index.html');
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) file = path.join(distDir, 'index.html');
  sendFile(res, file);
});

server.listen(port, host, () => {
  console.log(`Quadton Browser server listening on http://localhost:${port}`);
  console.log('  App:    /');
  console.log('  Proxy:  /api/proxy?url=https://example.com/');
  console.log('  Health: /api/health');
});
