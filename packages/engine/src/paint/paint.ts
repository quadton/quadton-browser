// Paint: turn a layout tree into a flat list of drawing commands.
// The commands are backend-agnostic; the browser app executes them on a canvas.

import { Style } from '../css/cascade';
import { RGBA, parseColor, BLACK, WHITE } from '../css/values';
import { Box, LayoutResult, fontString, fontSizePx, lineHeightPx } from '../layout/types';

export type Radii = [number, number, number, number];

export type PaintCommand =
  | { op: 'fillRect'; x: number; y: number; w: number; h: number; color: RGBA; radii?: Radii }
  | { op: 'linearGradient'; x: number; y: number; w: number; h: number; angle: number; stops: { offset: number; color: RGBA }[]; radii?: Radii }
  | { op: 'pushOpacity'; opacity: number }
  | { op: 'popOpacity' }
  | { op: 'drawText'; x: number; y: number; text: string; font: string; color: RGBA; underline?: boolean; lineThrough?: boolean }
  | { op: 'drawImage'; src: string; x: number; y: number; w: number; h: number; radii?: Radii; fit?: 'fill' | 'contain' | 'cover' }
  | { op: 'drawMask'; src: string; x: number; y: number; w: number; h: number; color: RGBA; radii?: Radii; fit?: 'fill' | 'contain' | 'cover' }
  | {
      op: 'drawSvg';
      x: number;
      y: number;
      w: number;
      h: number;
      viewBox: [number, number, number, number];
      shapes: { d: string; fill?: RGBA; stroke?: RGBA; strokeWidth?: number; fillRule?: string }[];
    }
  | { op: 'clip'; x: number; y: number; w: number; h: number; radii?: Radii }
  | { op: 'restore' }
  | { op: 'pushTransform'; dx: number; dy: number }
  | { op: 'popTransform' };

export interface PaintOptions {
  scrollY?: number;
  /** Highlight rectangles in page coordinates (find in page). */
  highlights?: { x: number; y: number; width: number; height: number; active?: boolean }[];
  /** Colour used when a box has no background (canvas clear). */
  defaultBackground?: RGBA;
}

function radiiOf(style: Style, basis: number): Radii | null {
  const vals = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'].map((p) => {
    const raw = (style.get(p) || '0').trim();
    if (raw.endsWith('%')) return (parseFloat(raw) / 100) * basis;
    const v = parseFloat(raw);
    return Number.isFinite(v) ? v : 0;
  });
  if (vals.every((v) => v <= 0)) return null;
  const max = Math.max(0, Math.min(...vals.map((v) => v)));
  if (max <= 0) return null;
  return vals.map((v) => Math.min(v, basis / 2)) as Radii;
}

function isTransparent(c: RGBA): boolean {
  return c.a <= 0;
}

function urlFromCssImage(raw: string): string | null {
  if (!raw || raw === 'none') return null;
  const m = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i.exec(raw);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? '').trim() || null;
}

function bgImageUrl(style: Style): string | null {
  return urlFromCssImage(style.get('background-image') || 'none');
}

function maskImageUrl(style: Style): string | null {
  return urlFromCssImage(style.get('mask-image') || 'none') ?? urlFromCssImage(style.get('-webkit-mask-image') || 'none');
}

function splitTopLevelParens(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function splitWsParens(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Parse a basic CSS linear-gradient() into an angle and colour stops. */
export function parseLinearGradient(raw: string): { angle: number; stops: { offset: number; color: RGBA }[] } | null {
  const m = /linear-gradient\(([\s\S]*)\)/i.exec(raw || '');
  if (!m) return null;
  const parts = splitTopLevelParens(m[1], ',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let angle = 180;
  let start = 0;
  const first = parts[0].toLowerCase();
  const deg = /^(-?[\d.]+)deg$/.exec(first);
  const turn = /^(-?[\d.]+)turn$/.exec(first);
  const rad = /^(-?[\d.]+)rad$/.exec(first);
  if (deg) {
    angle = parseFloat(deg[1]);
    start = 1;
  } else if (turn) {
    angle = parseFloat(turn[1]) * 360;
    start = 1;
  } else if (rad) {
    angle = (parseFloat(rad[1]) * 180) / Math.PI;
    start = 1;
  } else if (first.startsWith('to ')) {
    const dir = first.slice(3);
    if (dir.includes('right') && dir.includes('bottom')) angle = 135;
    else if (dir.includes('left') && dir.includes('bottom')) angle = 225;
    else if (dir.includes('right') && dir.includes('top')) angle = 45;
    else if (dir.includes('left') && dir.includes('top')) angle = 315;
    else if (dir.includes('right')) angle = 90;
    else if (dir.includes('left')) angle = 270;
    else if (dir.includes('top')) angle = 0;
    else angle = 180;
    start = 1;
  }
  const stops: { offset: number | null; color: RGBA }[] = [];
  for (let i = start; i < parts.length; i++) {
    const tokens = splitWsParens(parts[i]);
    let color: RGBA | null = null;
    let offset: number | null = null;
    for (const tok of tokens) {
      const c = parseColor(tok);
      if (c && !color) {
        color = c;
        continue;
      }
      if (/^-?[\d.]+%$/.test(tok)) offset = Math.max(0, Math.min(1, parseFloat(tok) / 100));
      else if (/^-?[\d.]+px$/.test(tok)) offset = -2; // px stops are not supported here
    }
    if (!color) continue;
    stops.push({ offset, color });
  }
  if (!stops.length) return null;
  if (stops.length === 1) stops.push({ offset: 1, color: stops[0].color });
  if (stops[0].offset == null || stops[0].offset === -2) stops[0].offset = 0;
  const last = stops[stops.length - 1];
  if (last.offset == null || last.offset === -2) last.offset = 1;
  let prev = 0;
  const offsets = stops.map((s, i) => {
    if (s.offset != null && s.offset >= 0) {
      prev = s.offset;
      return s.offset;
    }
    // Interpolate to the next explicit stop below.
    for (let j = i + 1; j < stops.length; j++) {
      const next = stops[j].offset;
      if (next != null && next >= 0) return prev + ((next - prev) * (j - i)) / (j - i);
    }
    return prev;
  });
  return { angle, stops: stops.map((s, i) => ({ offset: offsets[i], color: s.color })) };
}

/** Parse the first shadow of box-shadow. Blur is ignored by the command list. */
export function parseBoxShadow(style: Style): { x: number; y: number; spread: number; color: RGBA } | null {
  const raw = (style.get('box-shadow') || 'none').trim();
  if (!raw || raw === 'none') return null;
  const first = splitTopLevelParens(raw, ',')[0];
  const nums: number[] = [];
  let color: RGBA | null = null;
  for (const tok of splitWsParens(first)) {
    if (tok.toLowerCase() === 'inset') continue;
    const c = parseColor(tok);
    if (c) {
      color = c;
      continue;
    }
    const px = /^(-?[\d.]+)(px)?$/.exec(tok);
    if (px) nums.push(parseFloat(px[1]));
  }
  if (nums.length < 2) return null;
  return { x: nums[0], y: nums[1], spread: nums[3] ?? 0, color: color ?? { r: 0, g: 0, b: 0, a: 0.18 } };
}

function borderColor(style: Style, side: string): RGBA {
  return parseColor(style.get(`border-${side}-color`) || 'currentcolor', style.getColor('color')) ?? BLACK;
}

function borderWidth(style: Style, side: string): number {
  const st = style.get(`border-${side}-style`);
  if (!st || st === 'none' || st === 'hidden') return 0;
  const v = parseFloat(style.get(`border-${side}-width`));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function paintFrame(commands: PaintCommand[], x: number, y: number, w: number, h: number, style: Style): void {
  if (w <= 0 || h <= 0) return;
  const radii = radiiOf(style, Math.min(w, h));
  const mask = maskImageUrl(style);
  const rawBg = style.getColor('background-color');
  // For mask icons the background colour is the icon tint, not a filled box.
  const bg = mask ? { r: 0, g: 0, b: 0, a: 0 } : rawBg;
  const maskColor = !isTransparent(rawBg) ? rawBg : style.getColor('color');
  const bgRaw = style.get('background-image') || 'none';
  const img = mask ? null : bgImageUrl(style);
  const imgFit: 'contain' | 'cover' = img && /^data:image\/svg|\.svg(?:\?|$)|format=original/i.test(img) ? 'contain' : 'cover';
  const grad = parseLinearGradient(bgRaw);
  const shadow = parseBoxShadow(style);
  if (shadow && shadow.color.a > 0) {
    const cmd: PaintCommand = {
      op: 'fillRect',
      x: x + shadow.x - shadow.spread,
      y: y + shadow.y - shadow.spread,
      w: w + shadow.spread * 2,
      h: h + shadow.spread * 2,
      color: shadow.color,
    };
    if (radii) cmd.radii = radii.map((r) => Math.max(0, r + shadow.spread)) as Radii;
    commands.push(cmd);
  }
  const bw = {
    top: borderWidth(style, 'top'), right: borderWidth(style, 'right'), bottom: borderWidth(style, 'bottom'), left: borderWidth(style, 'left'),
  };
  const hasBorder = bw.top > 0 || bw.right > 0 || bw.bottom > 0 || bw.left > 0;
  if (radii && hasBorder) {
    // Rounded borders: fill the rounded outer shape with the top border colour,
    // then paint the background inset by the border widths.
    const outer = borderColor(style, 'top');
    commands.push({ op: 'fillRect', x, y, w, h, color: outer, radii });
    const ix = bw.left;
    const iy = bw.top;
    const iw = Math.max(0, w - bw.left - bw.right);
    const ih = Math.max(0, h - bw.top - bw.bottom);
    const innerRadii: Radii = radii.map((r, i) => Math.max(0, r - (i === 0 || i === 3 ? bw.left : bw.right))) as Radii;
    if (!isTransparent(bg) && iw > 0 && ih > 0) {
      commands.push({ op: 'fillRect', x: x + ix, y: y + iy, w: iw, h: ih, color: bg, radii: innerRadii });
    }
    if (grad && iw > 0 && ih > 0) commands.push({ op: 'linearGradient', x: x + ix, y: y + iy, w: iw, h: ih, angle: grad.angle, stops: grad.stops, radii: innerRadii });
    if (img && iw > 0 && ih > 0) commands.push({ op: 'drawImage', src: img, x: x + ix, y: y + iy, w: iw, h: ih, radii: innerRadii, fit: imgFit });
    if (mask && iw > 0 && ih > 0) commands.push({ op: 'drawMask', src: mask, x: x + ix, y: y + iy, w: iw, h: ih, color: maskColor, radii: innerRadii, fit: 'contain' });
    return;
  }
  if (!isTransparent(bg)) {
    const cmd: PaintCommand = { op: 'fillRect', x, y, w, h, color: bg };
    if (radii) cmd.radii = radii;
    commands.push(cmd);
  }
  if (grad) {
    const cmd: PaintCommand = { op: 'linearGradient', x, y, w, h, angle: grad.angle, stops: grad.stops };
    if (radii) cmd.radii = radii;
    commands.push(cmd);
  }
  if (img) {
    const cmd: PaintCommand = { op: 'drawImage', src: img, x, y, w, h, fit: imgFit };
    if (radii) cmd.radii = radii;
    commands.push(cmd);
  }
  if (mask) {
    const cmd: PaintCommand = { op: 'drawMask', src: mask, x, y, w, h, color: maskColor, fit: 'contain' };
    if (radii) cmd.radii = radii;
    commands.push(cmd);
  }
  if (hasBorder) {
    if (bw.top > 0) commands.push({ op: 'fillRect', x, y, w, h: bw.top, color: borderColor(style, 'top') });
    if (bw.bottom > 0) commands.push({ op: 'fillRect', x, y: y + h - bw.bottom, w, h: bw.bottom, color: borderColor(style, 'bottom') });
    if (bw.left > 0) commands.push({ op: 'fillRect', x, y, w: bw.left, h, color: borderColor(style, 'left') });
    if (bw.right > 0) commands.push({ op: 'fillRect', x: x + w - bw.right, y, w: bw.right, h, color: borderColor(style, 'right') });
  }
}

function drawControlText(commands: PaintCommand[], box: Box, text: string, color: RGBA, muted: boolean): void {
  if (!text) return;
  const style = box.style;
  const fs = 13.33;
  const lineH = 18;
  const padL = box.padding.left + box.border.left + 5;
  const clipX = box.x + box.border.left;
  const clipW = box.width - box.border.left - box.border.right;
  commands.push({ op: 'clip', x: box.x, y: box.y, w: box.width, h: box.height });
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const baseline = box.y + box.border.top + box.padding.top + (box.replaced?.kind === 'textarea' ? 12 : Math.min(box.height / 2 + 4.5, box.height - 2)) + i * lineH;
    if (baseline > box.y + box.height) break;
    commands.push({ op: 'drawText', x: box.x + padL, y: baseline, text: lines[i], font: `13.33px ${style.get('font-family') || 'sans-serif'}`, color: muted ? { r: 130, g: 130, b: 140, a: 1 } : color });
  }
  commands.push({ op: 'restore' });
  void clipX;
  void clipW;
  void fs;
}

function paintReplaced(commands: PaintCommand[], box: Box, images: Record<string, { width: number; height: number; data?: unknown }>): void {
  const r = box.replaced;
  if (!r) return;
  if (r.kind === 'image') {
    const res = images[r.src ?? ''];
    // Content box of the replaced element.
    const x = box.cx;
    const y = box.cy;
    const w = box.cw;
    const h = box.ch;
    if (w <= 0 || h <= 0) return;
    if (r.svg && r.svg.shapes.length) {
      const current = box.style.getColor('color');
      const shapes = r.svg.shapes.map((sh) => {
        const opacity = sh.opacity ?? 1;
        let fill: RGBA | undefined;
        if (sh.fill && sh.fill !== 'none') {
          const c = parseColor(sh.fill, current);
          if (c) fill = { ...c, a: c.a * opacity };
        }
        let stroke: RGBA | undefined;
        if (sh.stroke && sh.stroke !== 'none') {
          const c = parseColor(sh.stroke, current);
          if (c) stroke = { ...c, a: c.a * opacity };
        }
        return { d: sh.d, fill, stroke, strokeWidth: sh.strokeWidth, fillRule: sh.fillRule };
      });
      commands.push({ op: 'drawSvg', x, y, w, h, viewBox: r.svg.viewBox, shapes });
      return;
    }
    if (r.svg) return;
    if (res) {
      const fitRaw = (box.style.get('object-fit') || 'fill').toLowerCase();
      const fit = fitRaw === 'contain' ? 'contain' : fitRaw === 'cover' ? 'cover' : 'fill';
      commands.push({ op: 'drawImage', src: r.src ?? '', x, y, w, h, fit });
    } else {
      commands.push({ op: 'fillRect', x, y, w, h, color: { r: 233, g: 235, b: 240, a: 1 } });
      commands.push({ op: 'fillRect', x, y, w, h: 1, color: { r: 205, g: 208, b: 216, a: 1 } });
      commands.push({ op: 'fillRect', x, y: y + h - 1, w, h: 1, color: { r: 205, g: 208, b: 216, a: 1 } });
      const label = r.alt || 'Image';
      const font = '12px sans-serif';
      const textW = Math.min(w - 12, label.length * 6.4);
      if (w > 30 && h > 20 && textW > 0) {
        const shown = label.length * 6.4 > w - 12 ? label.slice(0, Math.max(1, Math.floor((w - 12) / 6.4))) + '\u2026' : label;
        commands.push({ op: 'drawText', x: x + Math.max(6, (w - textW) / 2), y: y + h / 2 + 4, text: shown, font, color: { r: 118, g: 122, b: 135, a: 1 } });
      }
    }
    return;
  }
  if (r.kind === 'input') {
    const type = r.controlType ?? 'text';
    const cssColor = box.style.getColor('color');
    const color = cssColor.a > 0 ? cssColor : { r: 26, g: 26, b: 30, a: 1 };
    if (type === 'checkbox' || type === 'radio') {
      const x = box.cx;
      const y = box.cy;
      const w = box.cw;
      const h = box.ch;
      if (type === 'radio') {
        commands.push({ op: 'fillRect', x, y, w, h, color: { r: 255, g: 255, b: 255, a: 1 }, radii: [w / 2, w / 2, w / 2, w / 2] });
        commands.push({ op: 'fillRect', x, y, w, h: 1.5, color: { r: 110, g: 110, b: 120, a: 1 }, radii: [w / 2, w / 2, w / 2, w / 2] });
        if (r.checked) commands.push({ op: 'fillRect', x: x + 3.5, y: y + 3.5, w: w - 7, h: h - 7, color: { r: 10, g: 110, b: 200, a: 1 }, radii: [w, w, w, w] });
      } else {
        commands.push({ op: 'fillRect', x, y, w, h, color: r.checked ? { r: 10, g: 110, b: 200, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }, radii: [2, 2, 2, 2] });
        commands.push({ op: 'fillRect', x, y, w, h: 1, color: { r: 110, g: 110, b: 120, a: 1 }, radii: [2, 2, 2, 2] });
        if (r.checked) {
          commands.push({ op: 'fillRect', x: x + 3, y: y + 6, w: 4, h: 1.8, color: WHITE });
          commands.push({ op: 'fillRect', x: x + 5.5, y: y + 7, w: 5.5, h: 1.8, color: WHITE });
        }
      }
      return;
    }
    if (type === 'submit' || type === 'button' || type === 'reset') {
      const label = r.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : 'Button');
      commands.push({ op: 'drawText', x: box.x + box.width / 2 - (label.length * 3.5), y: box.y + box.height / 2 + 4.5, text: label, font: '13.33px sans-serif', color });
      return;
    }
    if (type === 'hidden') return;
    const shown = type === 'password' ? '\u2022'.repeat((r.value ?? '').length) : (r.value || '');
    if (shown) drawControlText(commands, box, shown, color, false);
    else if (r.placeholder && !r.hidePlaceholder) drawControlText(commands, box, r.placeholder, color, true);
    return;
  }
  if (r.kind === 'textarea') {
    const cssColor = box.style.getColor('color');
    const color = cssColor.a > 0 ? cssColor : { r: 26, g: 26, b: 30, a: 1 };
    if (r.value) drawControlText(commands, box, r.value, color, false);
    else if (r.placeholder) drawControlText(commands, box, r.placeholder, color, true);
    return;
  }
  if (r.kind === 'select') {
    const cssColor = box.style.getColor('color');
    const color = cssColor.a > 0 ? cssColor : { r: 26, g: 26, b: 30, a: 1 };
    drawControlText(commands, box, r.value ?? '', color, false);
    // Chevron
    const ax = box.x + box.width - box.border.right - 14;
    const ay = box.y + box.height / 2 - 2;
    commands.push({ op: 'drawText', x: ax, y: ay + 6, text: '\u25be', font: '10px sans-serif', color: { r: 90, g: 94, b: 104, a: 1 } });
  }
}

function paintBox(commands: PaintCommand[], box: Box, images: PaintOptions & { images?: Record<string, { width: number; height: number; data?: unknown }> }): void {
  const rawOpacity = parseFloat(box.style?.get('opacity') ?? '1');
  if (Number.isFinite(rawOpacity) && rawOpacity < 1) {
    commands.push({ op: 'pushOpacity', opacity: Math.max(0, rawOpacity) });
    paintBoxInner(commands, box, images);
    commands.push({ op: 'popOpacity' });
    return;
  }
  paintBoxInner(commands, box, images);
}

function paintBoxInner(commands: PaintCommand[], box: Box, images: PaintOptions & { images?: Record<string, { width: number; height: number; data?: unknown }> }): void {
  const imgs = images.images ?? {};
  const hidden = box.style?.get('visibility') === 'hidden';
  if (box.type === 'block' && !hidden) {
    paintFrame(commands, box.x, box.y, box.width, box.height, box.style);
  }
  const ovx = box.style?.get('overflow-x') ?? 'visible';
  const clips = (box.type === 'block' || box.type === 'inline') && (ovx === 'hidden' || ovx === 'auto' || ovx === 'scroll' || ovx === 'clip') && box.width > 0 && box.height > 0;
  if (clips) commands.push({ op: 'clip', x: box.x, y: box.y, w: box.width, h: box.height });
  // Inline frames of inline elements (background/borders).
  for (const line of box.lines) {
    if (!hidden) {
      for (const rect of line.inlineRects) {
        paintFrame(commands, rect.x, rect.y, rect.width, rect.height, rect.style);
      }
    }
    for (const f of line.fragments) {
      if (f.style.get('visibility') === 'hidden') continue;
      const font = fontString(f.style);
      const color = f.style.getColor('color');
      if (f.underline) {
        const uy = f.baseline + Math.max(1.5, fontSizePx(f.style) * 0.09);
        commands.push({ op: 'fillRect', x: f.x, y: uy, w: f.width, h: Math.max(1, fontSizePx(f.style) / 14), color: parseColor(f.style.get('text-decoration-color') || 'currentcolor', color) ?? color });
      }
      if (f.lineThrough) {
        const ty = f.baseline - fontSizePx(f.style) * 0.3;
        commands.push({ op: 'fillRect', x: f.x, y: ty, w: f.width, h: Math.max(1, fontSizePx(f.style) / 14), color: parseColor(f.style.get('text-decoration-color') || 'currentcolor', color) ?? color });
      }
      commands.push({ op: 'drawText', x: f.x, y: f.baseline, text: f.text, font, color });
    }
  }
  if (box.type === 'atomic' && !hidden) {
    // Inline-blocks, buttons, controls and images: frame first, then replaced content.
    paintFrame(commands, box.x, box.y, box.width, box.height, box.style);
    if (box.replaced) paintReplaced(commands, box, imgs);
  }
  if (box.type === 'block' || box.type === 'inline' || (box.type === 'atomic' && (!box.replaced || box.replaced.kind === 'button'))) {
    for (const child of box.children) {
      if (child.position === 'absolute' || child.position === 'fixed') continue;
      if (child.type === 'inline') paintBox(commands, child, images);
      else if (child.type !== 'text' && child.type !== 'break') paintBox(commands, child, images);
    }
  }
  if (clips) commands.push({ op: 'restore' });
}

function bodyBackgroundColor(layout: LayoutResult): RGBA {
  const root = layout.root;
  const rootBg = root.style?.getColor('background-color') ?? { r: 0, g: 0, b: 0, a: 0 };
  if (!isTransparent(rootBg)) return rootBg;
  // Look for the body box (first block child of html).
  const findBody = (b: Box): Style | null => {
    for (const c of b.children) {
      if (c.element?.tagName === 'body') return c.style;
      if (c.type === 'block') {
        const inner = findBody(c);
        if (inner) return inner;
      }
    }
    return null;
  };
  const bodyStyle = findBody(root);
  const bodyBg = bodyStyle?.getColor('background-color');
  return bodyBg && !isTransparent(bodyBg) ? bodyBg : WHITE;
}

/** Generate paint commands for a layout result. */
export function paintLayout(layout: LayoutResult, opts: PaintOptions & { images?: Record<string, { width: number; height: number; data?: unknown }> } = {}): PaintCommand[] {
  const commands: PaintCommand[] = [];
  // Viewport background: html background, else body background, else white.
  const bg = bodyBackgroundColor(layout);
  commands.push({ op: 'fillRect', x: 0, y: 0, w: layout.viewportWidth, h: Math.max(layout.viewportHeight, layout.contentHeight), color: bg });
  paintBox(commands, layout.root, opts);
  // Positioned boxes in z-index order.
  for (const p of layout.positioned) {
    if (p.position === 'fixed') {
      commands.push({ op: 'pushTransform', dx: 0, dy: opts.scrollY ?? 0 });
      paintBox(commands, p, opts);
      commands.push({ op: 'popTransform' });
    } else {
      paintBox(commands, p, opts);
    }
  }
  // Find-in-page highlights.
  if (opts.highlights) {
    for (const h of opts.highlights) {
      commands.push({
        op: 'fillRect',
        x: h.x, y: h.y, w: h.width, h: h.height,
        color: h.active ? { r: 255, g: 159, b: 10, a: 0.55 } : { r: 255, g: 214, b: 10, a: 0.4 },
        radii: [2, 2, 2, 2],
      });
    }
  }
  return commands;
}

/** Number of drawing primitives, useful for benchmarks and tests. */
export function countCommands(commands: PaintCommand[]): number {
  return commands.length;
}
