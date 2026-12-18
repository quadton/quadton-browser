#!/usr/bin/env node
// Generates Quadton Browser PNG and ICO branding assets with no dependencies.
// Usage: node gecko/scripts/gen-branding-assets.mjs gecko/branding/quadton

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const outRoot = path.resolve(process.argv[2] || "gecko/branding/quadton");
const contentDir = path.join(outRoot, "content");

const YELLOW = [255, 215, 64, 255];
const INK = [28, 28, 30, 255];

function roundRect(x, y, left, top, right, bottom, radius) {
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius &&
    x >= left && x <= right && y >= top && y <= bottom;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// The Quadton mark: a yellow rounded square with a dark "q" (ring + tail).
function pointAt(x, y) {
  if (!roundRect(x, y, 4, 4, 60, 60, 14)) return null;
  const ring = Math.abs(Math.hypot(x - 28.5, y - 28.5) - 16) <= 4.6;
  const tail = distToSegment(x, y, 41, 41, 50.5, 50.5) <= 5.2;
  return ring || tail ? INK : YELLOW;
}

function render(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 5 : 4;
  const inv = 1 / ss;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) * inv) / size) * 64;
          const y = ((py + (sy + 0.5) * inv) / size) * 64;
          const c = pointAt(x, y);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a += c[3];
        }
      }
      const n = ss * ss;
      const o = (py * size + px) * 4;
      if (a > 0) {
        const cov = a / (n * 255);
        // Un-premultiply colour so transparent pixels do not darken edges.
        rgba[o] = Math.round(r / (a / 255));
        rgba[o + 1] = Math.round(g / (a / 255));
        rgba[o + 2] = Math.round(b / (a / 255));
        rgba[o + 3] = Math.round(cov * 255);
      }
    }
  }
  return rgba;
}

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
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// 32-bit BGRA bottom-up DIB with an AND mask, wrapped in a BITMAPINFOHEADER.
function encodeDib(size, rgba) {
  const maskRow = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(maskRow * size);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(pixels.length + mask.length, 20);
  for (let y = 0; y < size; y++) {
    const sy = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (sy * size + x) * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
      if (rgba[s + 3] < 16) mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function encodeIco(sizes) {
  const frames = sizes.map((size) => {
    const rgba = render(size);
    // 256px frames use PNG as Windows expects; smaller frames use DIBs for NSIS.
    const data = size >= 256 ? encodePng(size, rgba) : encodeDib(size, rgba);
    return { size, data };
  });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(16 * frames.length);
  let offset = 6 + dir.length;
  frames.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...frames.map((f) => f.data)]);
}

function write(rel, data) {
  const file = path.join(outRoot, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

const pngCache = new Map();
function png(size) {
  if (!pngCache.has(size)) pngCache.set(size, encodePng(size, render(size)));
  return pngCache.get(size);
}

// PNGs referenced by content/jar.mn and branding-common.mozbuild.
for (const size of [16, 22, 24, 32, 48, 64, 128, 256]) {
  write(`default${size}.png`, png(size));
}
write("content/about.png", png(512));
write("content/about-logo.png", png(256));
write("content/about-logo@2x.png", png(512));
write("content/about-logo-private.png", png(256));
write("content/about-logo-private@2x.png", png(512));
write("VisualElements_70.png", png(70));
write("VisualElements_150.png", png(150));
write("PrivateBrowsing_70.png", png(70));
write("PrivateBrowsing_150.png", png(150));

// Windows icons compiled into firefox.exe and used by shortcuts/window classes.
const full = [16, 24, 32, 48, 64, 128, 256];
write("firefox.ico", encodeIco(full));
write("firefox64.ico", encodeIco(full));
write("newtab.ico", encodeIco([16, 32]));
write("newwindow.ico", encodeIco([16, 32]));
write("pbmode.ico", encodeIco([16, 32, 48]));
write("document.ico", encodeIco([16, 32, 48]));
write("document_pdf.ico", encodeIco([16, 32, 48]));
// Used by gecko/installer/quadton-installer.nsi.
write("installer.ico", encodeIco(full));

console.log(`Generated Quadton branding assets in ${outRoot}`);
