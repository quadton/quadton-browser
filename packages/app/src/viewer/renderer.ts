// Canvas backend for the Quadton engine: executes PaintCommand lists.

import type { PaintCommand, RGBA, ImageResource } from '@quadton/engine';

export function rgba(c: RGBA): string {
  const a = c.a >= 1 ? 1 : Math.max(0, c.a);
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${a})`;
}

export function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radii?: [number, number, number, number]): void {
  ctx.beginPath();
  if (!radii) {
    ctx.rect(x, y, w, h);
    return;
  }
  const [tl, tr, br, bl] = radii.map((r) => Math.max(0, Math.min(r, w / 2, h / 2))) as [number, number, number, number];
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

type Drawable = CanvasImageSource & { width?: number; height?: number };

function imageSize(res: ImageResource): { w: number; h: number } {
  const d = res.data as Drawable | undefined;
  const w = (d && (d as HTMLImageElement).naturalWidth) || (d && d.width) || res.width || 1;
  const h = (d && (d as HTMLImageElement).naturalHeight) || (d && d.height) || res.height || 1;
  return { w: Math.max(1, w), h: Math.max(1, h) };
}

function drawImageCommand(ctx: CanvasRenderingContext2D, cmd: Extract<PaintCommand, { op: 'drawImage' }>, images: Record<string, ImageResource>): void {
  const res = images[cmd.src];
  const data = res?.data as Drawable | undefined;
  if (!res || !data) return;
  if (cmd.w <= 0 || cmd.h <= 0) return;
  ctx.save();
  if (cmd.radii) {
    roundRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radii);
    ctx.clip();
  }
  try {
    if (cmd.fit === 'cover') {
      const { w, h } = imageSize(res);
      const scale = Math.max(cmd.w / w, cmd.h / h);
      const sw = cmd.w / scale;
      const sh = cmd.h / scale;
      const sx = (w - sw) / 2;
      const sy = (h - sh) / 2;
      ctx.drawImage(data, sx, sy, sw, sh, cmd.x, cmd.y, cmd.w, cmd.h);
    } else if (cmd.fit === 'contain') {
      const { w, h } = imageSize(res);
      const scale = Math.min(cmd.w / w, cmd.h / h);
      const dw = w * scale;
      const dh = h * scale;
      ctx.drawImage(data, cmd.x + (cmd.w - dw) / 2, cmd.y + (cmd.h - dh) / 2, dw, dh);
    } else {
      ctx.drawImage(data, cmd.x, cmd.y, cmd.w, cmd.h);
    }
  } catch {
    // A broken image must never break the frame.
  }
  ctx.restore();
}

const maskTintCache = new WeakMap<object, Map<string, HTMLCanvasElement>>();

function tintedMask(res: ImageResource, color: RGBA): HTMLCanvasElement | null {
  const data = res.data as Drawable | undefined;
  if (!data) return null;
  const key = `${Math.round(color.r)},${Math.round(color.g)},${Math.round(color.b)},${color.a}`;
  let byColor = maskTintCache.get(res);
  if (!byColor) {
    byColor = new Map();
    maskTintCache.set(res, byColor);
  }
  const cached = byColor.get(key);
  if (cached) return cached;
  const { w, h } = imageSize(res);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w));
  canvas.height = Math.max(1, Math.ceil(h));
  const c = canvas.getContext('2d');
  if (!c) return null;
  try {
    c.drawImage(data, 0, 0, canvas.width, canvas.height);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = rgba(color);
    c.fillRect(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
  byColor.set(key, canvas);
  return canvas;
}

function drawMaskCommand(ctx: CanvasRenderingContext2D, cmd: Extract<PaintCommand, { op: 'drawMask' }>, images: Record<string, ImageResource>): void {
  const res = images[cmd.src];
  if (!res || cmd.w <= 0 || cmd.h <= 0) return;
  const tinted = tintedMask(res, cmd.color);
  if (!tinted) return;
  ctx.save();
  if (cmd.radii) {
    roundRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radii);
    ctx.clip();
  }
  try {
    if (cmd.fit === 'fill') {
      ctx.drawImage(tinted, cmd.x, cmd.y, cmd.w, cmd.h);
    } else {
      const { w, h } = imageSize(res);
      const scale = cmd.fit === 'cover' ? Math.max(cmd.w / w, cmd.h / h) : Math.min(cmd.w / w, cmd.h / h);
      const dw = w * scale;
      const dh = h * scale;
      ctx.drawImage(tinted, cmd.x + (cmd.w - dw) / 2, cmd.y + (cmd.h - dh) / 2, dw, dh);
    }
  } catch {
    // A broken mask must never break the frame.
  }
  ctx.restore();
}

/**
 * Execute paint commands. The caller sets the base transform (device pixel ratio
 * and zoom) and translates by -scrollY before calling. pushTransform/popTransform
 * are used by the engine for fixed-position boxes.
 */
export function executeCommands(ctx: CanvasRenderingContext2D, commands: PaintCommand[], images: Record<string, ImageResource>): void {
  for (const cmd of commands) {
    switch (cmd.op) {
      case 'fillRect': {
        if (cmd.w <= 0 || cmd.h <= 0) continue;
        ctx.fillStyle = rgba(cmd.color);
        if (cmd.radii) {
          roundRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radii);
          ctx.fill();
        } else {
          ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
        }
        break;
      }
      case 'linearGradient': {
        if (cmd.w <= 0 || cmd.h <= 0) continue;
        const rad = (cmd.angle * Math.PI) / 180;
        const dx = Math.sin(rad);
        const dy = -Math.cos(rad);
        const cx = cmd.x + cmd.w / 2;
        const cy = cmd.y + cmd.h / 2;
        const half = (Math.abs(cmd.w * dx) + Math.abs(cmd.h * dy)) / 2;
        const grad = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
        for (const stop of cmd.stops) {
          try {
            grad.addColorStop(Math.max(0, Math.min(1, stop.offset)), rgba(stop.color));
          } catch {
            // ignore invalid stop
          }
        }
        ctx.fillStyle = grad;
        if (cmd.radii) {
          roundRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radii);
          ctx.fill();
        } else {
          ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
        }
        break;
      }
      case 'pushOpacity': {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, (ctx.globalAlpha || 1) * cmd.opacity));
        break;
      }
      case 'popOpacity': {
        ctx.restore();
        break;
      }
      case 'drawText': {
        if (!cmd.text) continue;
        ctx.font = cmd.font;
        ctx.fillStyle = rgba(cmd.color);
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillText(cmd.text, cmd.x, cmd.y);
        break;
      }
      case 'drawImage':
        drawImageCommand(ctx, cmd, images);
        break;
      case 'drawMask':
        drawMaskCommand(ctx, cmd, images);
        break;
      case 'drawSvg': {
        if (cmd.w <= 0 || cmd.h <= 0) break;
        const vb = cmd.viewBox;
        const vw = vb[2] > 0 ? vb[2] : 1;
        const vh = vb[3] > 0 ? vb[3] : 1;
        ctx.save();
        ctx.translate(cmd.x, cmd.y);
        ctx.scale(cmd.w / vw, cmd.h / vh);
        ctx.translate(-vb[0], -vb[1]);
        for (const sh of cmd.shapes) {
          let path: Path2D;
          try {
            path = new Path2D(sh.d);
          } catch {
            continue;
          }
          if (sh.fill) {
            ctx.fillStyle = rgba(sh.fill);
            ctx.fill(path, sh.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
          }
          if (sh.stroke && (sh.strokeWidth ?? 1) > 0) {
            ctx.strokeStyle = rgba(sh.stroke);
            ctx.lineWidth = sh.strokeWidth ?? 1;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.stroke(path);
          }
        }
        ctx.restore();
        break;
      }
      case 'clip': {
        ctx.save();
        roundRectPath(ctx, cmd.x, cmd.y, cmd.w, cmd.h, cmd.radii);
        ctx.clip();
        break;
      }
      case 'restore':
        ctx.restore();
        break;
      case 'pushTransform':
        ctx.save();
        ctx.translate(cmd.dx, cmd.dy);
        break;
      case 'popTransform':
        ctx.restore();
        break;
      default:
        break;
    }
  }
}

let measureCtx: CanvasRenderingContext2D | null = null;

/** Measure text with the browser font stack using an offscreen canvas. */
export function measureTextCanvas(text: string, font: string): number {
  if (!measureCtx) {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    measureCtx = c.getContext('2d');
  }
  if (!measureCtx) return text.length * 8;
  try {
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  } catch {
    return text.length * 8;
  }
}
