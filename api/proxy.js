// Vercel serverless function: GET /api/proxy?url=...
// Shares all validation and fetching logic with the local Node server.

import { createProxyHandler } from '../server/proxy-core.mjs';

const handler = createProxyHandler({
  allowedOrigins: (process.env.QUADTON_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
});

export default async function proxy(req, res) {
  return handler(req, res);
}
