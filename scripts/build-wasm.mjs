#!/usr/bin/env node
// Builds the Rust engine for wasm32-unknown-unknown and copies the module into
// packages/app/public/wasm so Vite and Vercel serve it with the demo.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = ['build', '-p', 'quadton-wasm', '--target', 'wasm32-unknown-unknown', '--release'];
const result = spawnSync('cargo', args, { cwd: root, stdio: 'inherit', env: process.env });
if (result.error) {
  console.error('Could not run cargo. Install Rust (https://rustup.rs) and add the wasm32-unknown-unknown target:');
  console.error('  rustup target add wasm32-unknown-unknown');
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

const built = path.join(root, 'target/wasm32-unknown-unknown/release/quadton_wasm.wasm');
const dest = path.join(root, 'packages/app/public/wasm/quadton_engine.wasm');
if (!fs.existsSync(built)) {
  console.error(`WASM output was not found at ${built}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(built, dest);
const size = fs.statSync(dest).size;
if (size < 64 * 1024) {
  console.error(`WASM output is unexpectedly small (${size} bytes)`);
  process.exit(1);
}
console.log(`Built ${path.relative(root, dest)} (${(size / 1024 / 1024).toFixed(2)} MB)`);
