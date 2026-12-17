#!/usr/bin/env node
// Generate Quadton brand assets: SVG icons, wordmarks, banners and PNG app icons.
// PNGs are rasterised from the same geometry as the SVG, with 4x supersampling,
// using only Node built-ins (zlib + fs). No image libraries needed.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YELLOW = '#FBD020';
const DARK = '#1C1C1E';
const LIGHT_BG = '#F5F5F7';
const SKY = '#5AC8FA';

// Geometry in a 1024x1024 viewBox.
const CX = 512;
const CY = 340;
const R_OUT = 278;
const R_IN = 162;
const GAP1_DEG = 228; // upper-left gap
const GAP1_HALF = 6.5;
const GAP2_DEG = 36; // lower-right gap where the stem joins
const GAP2_HALF = 5.5;
const STEM = [[640, 340], [780, 340], [780, 952], [640, 878]];

function insideIcon(x, y) {
  // Stem polygon
  let inside = false;
  for (let i = 0, j = STEM.length - 1; i < STEM.length; j = i++) {
    const [xi, yi] = STEM[i];
    const [xj, yj] = STEM[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return true;
  const dx = x - CX;
  const dy = y - CY;
  const r = Math.hypot(dx, dy);
  if (r < R_IN || r > R_OUT) return false;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const near = (target, half) => {
    let d = Math.abs(angle - target);
    if (d > 180) d = 360 - d;
    return d < half;
  };
  if (near(GAP1_DEG, GAP1_HALF) || near(GAP2_DEG, GAP2_HALF)) return false;
  return true;
}

// ---- PNG encoder ----------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function rasterIcon(size, r = 251, g = 208, b = 32, pad = 0.06) {
  const out = Buffer.alloc(size * size * 4);
  const ss = 4;
  const scale = (size * (1 - pad * 2)) / 1024;
  const offset = size * pad;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = ((x + (sx + 0.5) / ss - offset) / scale);
          const py = ((y + (sy + 0.5) / ss - offset) / scale);
          if (insideIcon(px, py)) hits++;
        }
      }
      const a = hits / (ss * ss);
      const i = (y * size + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, size, out);
}

// ---- SVG assets -----------------------------------------------------------

const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="Quadton">
  <defs>
    <mask id="gaps">
      <rect width="1024" height="1024" fill="#fff"/>
      <rect x="${CX - 30}" y="${CY - 420}" width="60" height="840" fill="#000" transform="rotate(${GAP1_DEG - 90} ${CX} ${CY})"/>
      <rect x="${CX - 28}" y="${CY - 420}" width="56" height="840" fill="#000" transform="rotate(${GAP2_DEG - 90} ${CX} ${CY})"/>
    </mask>
  </defs>
  <g fill="${YELLOW}" mask="url(#gaps)">
    <circle cx="${CX}" cy="${CY}" r="${(R_OUT + R_IN) / 2}" fill="none" stroke="${YELLOW}" stroke-width="${R_OUT - R_IN}"/>
    <polygon points="${STEM.map((p) => p.join(',')).join(' ')}"/>
  </g>
</svg>
`;

const wordmarkWidth = 1580;
const wordmarkHeight = 400;

function wordmarkSvg(textColor, bg) {
  const bgRect = bg ? `<rect width="${wordmarkWidth}" height="${wordmarkHeight}" fill="${bg}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${wordmarkWidth} ${wordmarkHeight}" role="img" aria-label="Quadton">
  ${bgRect}
  <g transform="translate(24 20) scale(0.36)">
    <g transform="translate(-60 -30)">
      <circle cx="${CX}" cy="${CY}" r="${(R_OUT + R_IN) / 2}" fill="none" stroke="${YELLOW}" stroke-width="${R_OUT - R_IN}" mask="url(#wm-mask)"/>
      <polygon points="${STEM.map((p) => p.join(',')).join(' ')}" fill="${YELLOW}"/>
    </g>
    <defs>
      <mask id="wm-mask">
        <rect x="-200" y="-200" width="1400" height="1400" fill="#fff"/>
        <rect x="${CX - 30}" y="${CY - 420}" width="60" height="840" fill="#000" transform="rotate(${GAP1_DEG - 90} ${CX} ${CY})"/>
        <rect x="${CX - 28}" y="${CY - 420}" width="56" height="840" fill="#000" transform="rotate(${GAP2_DEG - 90} ${CX} ${CY})"/>
      </mask>
    </defs>
  </g>
  <text x="392" y="262" font-family="Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif" font-size="212" font-weight="800" letter-spacing="-6" fill="${textColor}">quadton</text>
</svg>
`;
}

function bannerSvg(dark) {
  const bg = dark ? '#1C1C1E' : LIGHT_BG;
  const fg = dark ? '#F5F5F7' : '#1D1D1F';
  const sub = dark ? '#A1A1AA' : '#6E6E73';
  const accent = dark ? YELLOW : SKY;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 640" role="img" aria-label="Quadton Browser">
  <defs>
    <linearGradient id="glow" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${accent}" stop-opacity="${dark ? 0.22 : 0.18}"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </linearGradient>
    <mask id="b-mask">
      <rect x="-200" y="-200" width="1400" height="1400" fill="#fff"/>
      <rect x="${CX - 30}" y="${CY - 420}" width="60" height="840" fill="#000" transform="rotate(${GAP1_DEG - 90} ${CX} ${CY})"/>
      <rect x="${CX - 28}" y="${CY - 420}" width="56" height="840" fill="#000" transform="rotate(${GAP2_DEG - 90} ${CX} ${CY})"/>
    </mask>
  </defs>
  <rect width="1600" height="640" fill="${bg}"/>
  <rect width="1600" height="640" fill="url(#glow)"/>
  <g transform="translate(110 120) scale(0.46)">
    <circle cx="${CX}" cy="${CY}" r="${(R_OUT + R_IN) / 2}" fill="none" stroke="${YELLOW}" stroke-width="${R_OUT - R_IN}" mask="url(#b-mask)"/>
    <polygon points="${STEM.map((p) => p.join(',')).join(' ')}" fill="${YELLOW}"/>
  </g>
  <text x="650" y="300" font-family="Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif" font-size="150" font-weight="800" letter-spacing="-4" fill="${fg}">quadton</text>
  <text x="654" y="378" font-family="Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif" font-size="46" font-weight="600" letter-spacing="2" fill="${accent}">BROWSER</text>
  <text x="654" y="452" font-family="Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif" font-size="30" font-weight="400" fill="${sub}">Private by design. Rendered by Quadton.</text>
  <text x="654" y="520" font-family="'SF Mono', ui-monospace, Menlo, Consolas, monospace" font-size="22" fill="${sub}">v1.0 alpha</text>
</svg>
`;
}

// ---- Write everything -----------------------------------------------------

const outDirs = [path.join(root, 'brand'), path.join(root, 'packages', 'app', 'public', 'brand')];
const files = {
  'icon.svg': iconSvg,
  'wordmark.svg': wordmarkSvg(YELLOW, null),
  'wordmark-light.svg': wordmarkSvg('#1D1D1F', null),
  'banner-light.svg': bannerSvg(false),
  'banner-dark.svg': bannerSvg(true),
  'icon-512.png': rasterIcon(512),
  'icon-192.png': rasterIcon(192),
  'icon-180.png': rasterIcon(180),
  'icon-32.png': rasterIcon(32),
  'favicon.ico.png': rasterIcon(48),
};
for (const dir of outDirs) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), data);
  }
}
console.log(`Wrote ${Object.keys(files).length} brand files to brand/ and packages/app/public/brand/`);
