// Collect Tauri bundle outputs from a release build into release-assets/ with
// stable, space-free asset names. Exits non-zero if a platform produced no
// installer, so the release workflow fails instead of publishing a partial set.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const bundleRoot = path.join(root, 'target', 'release', 'bundle');
const outDir = path.join(root, 'release-assets');
const allowed = ['.deb', '.rpm', '.AppImage', '.msi', '.exe', '.dmg', '.app.tar.gz'];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) entries.push(...walk(full));
    else entries.push(full);
  }
  return entries;
}

function isAsset(file) {
  const name = path.basename(file);
  if (!/^Quadton Browser_/i.test(name)) return false;
  if (name.endsWith('.sig')) return false;
  return allowed.some((ext) => name.endsWith(ext));
}

function cleanName(file) {
  let name = path.basename(file);
  if (name.endsWith('.app.tar.gz')) name = name.slice(0, -'.app.tar.gz'.length) + '.app.tar.gz';
  name = name.replace(/^Quadton Browser_/i, 'quadton-browser_').replace(/\s+/g, '-');
  return name;
}

const assets = walk(bundleRoot).filter(isAsset);
if (assets.length === 0) {
  console.error(`No Tauri bundle assets found under ${bundleRoot}`);
  process.exit(1);
}
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const seen = new Set();
for (const file of assets) {
  const name = cleanName(file);
  if (seen.has(name)) {
    console.error(`Duplicate release asset name: ${name}`);
    process.exit(1);
  }
  seen.add(name);
  fs.copyFileSync(file, path.join(outDir, name));
  console.log(`${path.relative(root, file)} -> release-assets/${name} (${fs.statSync(file).size} bytes)`);
}
if (seen.size === 0) {
  console.error('No release assets were staged.');
  process.exit(1);
}
