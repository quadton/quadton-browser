// Layout engine: block flow, inline formatting, flexbox, tables, positioned boxes.

import { QDocument, QElement } from '../dom';
import { Style } from '../css/cascade';
import {
  Box,
  ImageResource,
  InlineRect,
  LayoutOptions,
  LayoutResult,
  Line,
  TextFragment,
  defaultMeasureText,
  fontString,
  fontSizePx,
  lineHeightPx,
  lineMetrics,
} from './types';
import { buildBoxTree, whiteSpaceMode } from './build';
import { evaluateLength } from '../css/values';

interface Ctx {
  measure: (text: string, font: string) => number;
  images: Record<string, ImageResource>;
  vw: number;
  vh: number;
  allBoxes: Box[];
  positioned: Box[];
  boxForElement: Map<QElement, Box>;
  absStack: PendingAbs[][];
  fixedPending: PendingAbs[];
  rootBox: Box | null;
  floats: FloatBox[];
}

interface FloatBox {
  side: 'left' | 'right';
  x: number;
  width: number;
  bottom: number;
}

interface PendingAbs {
  box: Box;
  staticX: number;
  staticY: number;
}

interface CB {
  x: number;
  y: number;
  width: number;
  height: number | null;
}

interface BlockOpts {
  forcedWidth?: number;
  forcedHeight?: number;
  shrinkToFit?: boolean;
  listMarker?: { index: number; type: string };
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

/** Resolve a computed style length to px. Percentages use `basis`; null means auto/none. */
let activeContainerW: number | null = null;
let activeContainerH: number | null = null;

function aspectRatioOf(style: Style): number | null {
  const raw = (style.get('aspect-ratio') ?? '').trim().toLowerCase();
  if (!raw || raw === 'auto') return null;
  const parts = raw.split('/').map((p) => parseFloat(p.trim()));
  if (parts.length === 1 && Number.isFinite(parts[0]) && parts[0] > 0) return parts[0];
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0 && parts[1] > 0) return parts[0] / parts[1];
  return null;
}

function len(style: Style, prop: string, basis: number | null): number | null {
  const raw = (style.get(prop) ?? '').trim();
  if (!raw || raw === 'auto' || raw === 'none' || raw === 'normal' || raw === 'content' || raw === 'min-content' || raw === 'max-content') return null;
  if (raw.endsWith('%')) {
    if (basis == null) return null;
    const v = parseFloat(raw);
    return Number.isFinite(v) ? (v / 100) * basis : null;
  }
  if (/[a-z]\(/i.test(raw)) {
    // calc()/min()/max()/clamp() kept unresolved at cascade time because it contains %.
    return evaluateLength(raw, {
      fontSize: fontSizePx(style),
      rootFontSize: 16,
      viewportWidth: 0,
      viewportHeight: 0,
      percentBase: basis,
      containerWidth: activeContainerW,
      containerHeight: activeContainerH,
    });
  }
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : null;
}

function borderWidthOf(style: Style, side: string): number {
  const st = style.get(`border-${side}-style`);
  if (!st || st === 'none' || st === 'hidden') return 0;
  const v = parseFloat(style.get(`border-${side}-width`));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function computeEdges(box: Box, cbWidth: number): void {
  const s = box.style;
  const m = box.margin;
  const p = box.padding;
  const b = box.border;
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const rawM = (s.get(`margin-${side}`) ?? '').trim();
    box.marginAuto[side] = rawM === 'auto';
    m[side] = rawM === 'auto' ? 0 : len(s, `margin-${side}`, cbWidth) ?? 0;
    p[side] = Math.max(0, len(s, `padding-${side}`, cbWidth) ?? 0);
    b[side] = borderWidthOf(s, side);
  }
}

function chromeX(box: Box): number {
  return box.border.left + box.border.right + box.padding.left + box.padding.right;
}
function chromeY(box: Box): number {
  return box.border.top + box.border.bottom + box.padding.top + box.padding.bottom;
}

function isBorderBox(style: Style): boolean {
  return style.is('box-sizing', 'border-box');
}

function applyWidthBounds(box: Box, borderW: number, cbWidth: number): number {
  const s = box.style;
  const cx = chromeX(box);
  const toBorder = (v: number) => (isBorderBox(s) ? v : v + cx);
  const minRaw = len(s, 'min-width', cbWidth);
  const maxRaw = len(s, 'max-width', cbWidth);
  let w = borderW;
  if (maxRaw != null) w = Math.min(w, toBorder(maxRaw));
  if (minRaw != null) w = Math.max(w, toBorder(minRaw));
  return Math.max(w, cx);
}

function resolveHeightBounds(box: Box, contentH: number, cbHeight: number | null): number {
  const s = box.style;
  const cy = chromeY(box);
  const toContent = (v: number) => (isBorderBox(s) ? v - cy : v);
  let h = contentH;
  const maxRaw = len(s, 'max-height', cbHeight);
  const minRaw = len(s, 'min-height', cbHeight);
  if (maxRaw != null) h = Math.min(h, toContent(maxRaw));
  if (minRaw != null) h = Math.max(h, toContent(minRaw));
  return Math.max(0, h);
}

function isBlockLevel(box: Box): boolean {
  return box.type === 'block';
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

export function shiftBox(box: Box, dx: number, dy: number): void {
  box.x += dx;
  box.y += dy;
  box.cx += dx;
  box.cy += dy;
  for (const line of box.lines) {
    line.x += dx;
    line.y += dy;
    for (const f of line.fragments) {
      f.x += dx;
      f.y += dy;
      f.baseline += dy;
    }
    for (const r of line.inlineRects) {
      r.x += dx;
      r.y += dy;
    }
  }
  for (const c of box.children) shiftBox(c, dx, dy);
}

/** Shift the contents of a box (lines, children) but not its own frame. */
function shiftContents(box: Box, dx: number, dy: number): void {
  for (const line of box.lines) {
    line.x += dx;
    line.y += dy;
    for (const f of line.fragments) {
      f.x += dx;
      f.y += dy;
      f.baseline += dy;
    }
    for (const r of line.inlineRects) {
      r.x += dx;
      r.y += dy;
    }
  }
  for (const c of box.children) shiftBox(c, dx, dy);
}

function register(ctx: Ctx, box: Box): void {
  if (!ctx.allBoxes.includes(box)) ctx.allBoxes.push(box);
  if (box.element && box.type !== 'text' && box.type !== 'break' && !ctx.boxForElement.has(box.element)) ctx.boxForElement.set(box.element, box);
}

// ---------------------------------------------------------------------------
// Intrinsic sizing
// ---------------------------------------------------------------------------

function imageNaturalSize(box: Box, ctx: Ctx): { width: number; height: number } {
  const r = box.replaced;
  if (!r) return { width: 0, height: 0 };
  if (r.kind === 'image') {
    if (r.svg) {
      const vb = r.svg.viewBox;
      return { width: vb[2] > 0 ? vb[2] : 16, height: vb[3] > 0 ? vb[3] : 16 };
    }
    const src = r.src ?? '';
    const res = ctx.images[src];
    if (res) return { width: res.width, height: res.height };
    const w = parseFloat(box.element?.getAttribute('width') ?? '');
    const h = parseFloat(box.element?.getAttribute('height') ?? '');
    return { width: Number.isFinite(w) ? w : 0, height: Number.isFinite(h) ? h : 0 };
  }
  if (r.kind === 'input') {
    const type = r.controlType ?? 'text';
    if (type === 'checkbox' || type === 'radio') return { width: 13, height: 13 };
    if (type === 'hidden') return { width: 0, height: 0 };
    const wAttr = parseFloat(box.element?.getAttribute('size') ?? '');
    const w = parseFloat(box.element?.getAttribute('width') ?? '');
    return { width: Number.isFinite(w) ? w : Number.isFinite(wAttr) ? wAttr * 8 + 8 : 177, height: 22 };
  }
  if (r.kind === 'textarea') {
    const cols = parseFloat(box.element?.getAttribute('cols') ?? '') || 20;
    const rows = parseFloat(box.element?.getAttribute('rows') ?? '') || 2;
    return { width: cols * 8 + 8, height: rows * 18 + 8 };
  }
  if (r.kind === 'select') {
    const label = r.value ?? '';
    return { width: Math.max(80, ctx.measure(label, '13px sans-serif') + 32), height: 24 };
  }
  return { width: 0, height: 0 };
}

function intrinsicWidths(box: Box, ctx: Ctx): { min: number; max: number } {
  const s = box.style;
  // Explicit fixed widths make the intrinsic width that value; percentages do not.
  const specW = len(s, 'width', null);
  if (box.replaced && box.replaced.kind !== 'button') {
    const nat = imageNaturalSize(box, ctx);
    let w = nat.width;
    if (specW != null) w = specW;
    return { min: w, max: w };
  }
  if (box.type === 'text') {
    const text = box.text ?? '';
    const font = fontString(s);
    const max = ctx.measure(text.replace(/\s+/g, ' ').trim(), font);
    let min = 0;
    if (whiteSpaceMode(s) === 'nowrap' || whiteSpaceMode(s) === 'pre') min = max;
    else for (const word of text.split(/\s+/)) if (word) min = Math.max(min, ctx.measure(word, font));
    return { min, max };
  }
  if (box.type === 'break') return { min: 0, max: 0 };
  const disp0 = s.get('display');
  if (!box.replaced && (disp0 === 'flex' || disp0 === 'inline-flex')) {
    const dir = s.get('flex-direction') || 'row';
    const gap = Math.max(0, len(s, 'column-gap', 0) ?? 0);
    let max = 0;
    let min = 0;
    let count = 0;
    for (const c of box.children) {
      if (c.position === 'absolute' || c.position === 'fixed') continue;
      const inner = intrinsicWidths(c, ctx);
      const edges = edgeSumFor(c, ctx);
      // Percentage widths cannot be resolved against an intrinsic basis; ignore them here.
      const cSpec = len(c.style, 'width', null);
      const extra = edges.h;
      if (dir.startsWith('column')) {
        max = Math.max(max, (cSpec ?? inner.max) + extra);
        min = Math.max(min, inner.min + extra);
      } else {
        max += (cSpec ?? inner.max) + extra;
        min += (cSpec ?? inner.min) + extra;
        count++;
      }
    }
    if (!dir.startsWith('column') && count > 1) {
      max += gap * (count - 1);
      min += gap * (count - 1);
    }
    if (specW != null) return { min: specW, max: specW };
    return { min, max };
  }
  let max = 0;
  let min = 0;
  let inlineMaxSum = 0;
  let inlineMinSum = 0;
  const flushInline = () => {
    max = Math.max(max, inlineMaxSum);
    min = Math.max(min, inlineMinSum);
    inlineMaxSum = 0;
    inlineMinSum = 0;
  };
  for (const c of box.children) {
    if (c.position === 'absolute' || c.position === 'fixed') continue;
    const inner = intrinsicWidths(c, ctx);
    const edges = edgeSumFor(c, ctx);
    const extra = edges.h;
    if (isBlockLevel(c) && c.display !== 'inline-block' && c.display !== 'inline-flex' && c.display !== 'inline-table') {
      flushInline();
      const wSpec = len(c.style, 'width', null);
      max = Math.max(max, (wSpec != null ? wSpec : inner.max) + extra);
      min = Math.max(min, inner.min + extra);
    } else {
      inlineMaxSum += (c.type === 'text' ? inner.max : inner.max + extra);
      inlineMinSum += (c.type === 'text' ? inner.min : inner.min + extra);
    }
  }
  flushInline();
  if (specW != null) return { min: specW, max: specW };
  return { min, max };
}

/** Lightweight edge sum without mutating the box (used during intrinsic measurement). */
function edgeSumFor(box: Box, ctx: Ctx): { h: number; v: number } {
  const s = box.style;
  let h = 0;
  let v = 0;
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const m = len(s, `margin-${side}`, 0) ?? 0;
    const p = Math.max(0, len(s, `padding-${side}`, 0) ?? 0);
    const b = borderWidthOf(s, side);
    h += side === 'left' || side === 'right' ? m + p + b : 0;
    v += side === 'top' || side === 'bottom' ? m + p + b : 0;
  }
  return { h, v };
}

// ---------------------------------------------------------------------------
// Block layout
// ---------------------------------------------------------------------------

function layoutBlockBox(box: Box, cb: CB, ctx: Ctx, opts: BlockOpts = {}): void {
  const s = box.style;
  // A box can be laid out more than once (flex/grid measurement and final pass);
  // clear its previous inline lines so text is not duplicated on every pass.
  box.lines.length = 0;
  if (box.replaced && box.replaced.kind !== 'button') {
    // Replaced boxes (images, inputs, inline SVG) keep their intrinsic aspect ratio
    // when they are flex or grid items, not just when they sit in an inline run.
    computeEdges(box, cb.width);
    layoutAtomic(box, ctx, cb.width);
    if (opts.forcedWidth != null && opts.forcedWidth > 0 && Math.abs(opts.forcedWidth - box.width) > 0.01) {
      const cx = chromeX(box);
      const cy = chromeY(box);
      const ratio = box.cw > 0 ? box.ch / box.cw : 0;
      box.width = opts.forcedWidth;
      box.cw = Math.max(0, box.width - cx);
      if (s.get('height') === 'auto' && ratio > 0) {
        box.ch = box.cw * ratio;
        box.height = box.ch + cy;
      }
      box.cx = box.x + box.border.left + box.padding.left;
    }
    box.x = cb.x + box.margin.left;
    box.y = cb.y + box.margin.top;
    if (box.position === 'relative') {
      const off = relativeOffset(box, cb.width, cb.height);
      shiftBox(box, off.dx, off.dy);
    }
    return;
  }
  computeEdges(box, cb.width);
  const cx = chromeX(box);
  const cy = chromeY(box);
  const isPositioned = box.position !== 'static';

  // --- width ---
  const specW = len(s, 'width', cb.width);
  let autoWidth = false;
  let borderW: number;
  if (opts.forcedWidth != null) {
    borderW = opts.forcedWidth;
  } else if (specW != null) {
    borderW = isBorderBox(s) ? specW : specW + cx;
  } else if (opts.shrinkToFit) {
    const intrinsic = intrinsicWidths(box, ctx);
    const avail = Math.max(0, cb.width - box.margin.left - box.margin.right);
    borderW = Math.max(intrinsic.min + cx, Math.min(intrinsic.max + cx, avail));
  } else {
    autoWidth = true;
    borderW = Math.max(cx, cb.width - box.margin.left - box.margin.right);
  }
  if (!opts.shrinkToFit) borderW = applyWidthBounds(box, borderW, cb.width);
  else {
    const minRaw = len(s, 'min-width', cb.width);
    const maxRaw = len(s, 'max-width', cb.width);
    if (maxRaw != null) borderW = Math.min(borderW, isBorderBox(s) ? maxRaw : maxRaw + cx);
    if (minRaw != null) borderW = Math.max(borderW, isBorderBox(s) ? minRaw : minRaw + cx);
  }

  // --- horizontal auto margins ---
  if (!autoWidth) {
    const free = cb.width - borderW - box.margin.left - box.margin.right;
    if (free > 0) {
      if (box.marginAuto.left && box.marginAuto.right) {
        box.margin.left += free / 2;
        box.margin.right += free / 2;
      } else if (box.marginAuto.left) box.margin.left += free;
      else if (box.marginAuto.right) box.margin.right += free;
    }
  }

  box.x = cb.x + box.margin.left;
  box.y = cb.y + box.margin.top;
  box.width = borderW;
  box.cx = box.x + box.border.left + box.padding.left;
  box.cy = box.y + box.border.top + box.padding.top;
  box.cw = Math.max(0, borderW - cx);

  // --- explicit height ---
  let contentH: number | null = null;
  let aspectH: number | null = null;
  if (opts.forcedHeight != null) {
    contentH = Math.max(0, opts.forcedHeight - cy);
  } else {
    const specH = len(s, 'height', cb.height);
    if (specH != null) contentH = Math.max(0, isBorderBox(s) ? specH - cy : specH);
    else {
      const ar = aspectRatioOf(s);
      if (ar != null && box.cw > 0) {
        contentH = box.cw / ar;
        aspectH = contentH;
      }
    }
  }
  box.explicitHeight = contentH != null;
  box.ch = contentH ?? 0;

  // Container queries: descendants resolve cqw/cqh against this box.
  const prevCW = activeContainerW;
  const prevCH = activeContainerH;
  const containerType = (s.get('container-type') || 'normal').toLowerCase();
  if (containerType === 'size' || containerType === 'inline-size') {
    activeContainerW = box.cw;
    activeContainerH = containerType === 'size' ? (contentH ?? 0) : null;
  }

  // --- content layout ---
  const positionedHere = isPositioned || box === ctx.rootBox;
  if (positionedHere) ctx.absStack.push([]);
  const display = s.get('display');
  let autoContentH = 0;
  if (display === 'flex' || display === 'inline-flex') autoContentH = layoutFlex(box, ctx, contentH, cb);
  else if (display === 'grid' || display === 'inline-grid') autoContentH = layoutGrid(box, ctx, contentH, cb);
  else if (display === 'table' || display === 'inline-table') autoContentH = layoutTable(box, ctx);
  else autoContentH = layoutBlockFlow(box, ctx, contentH, opts.listMarker);
  activeContainerW = prevCW;
  activeContainerH = prevCH;
  const ownPending: PendingAbs[] = positionedHere ? ctx.absStack.pop()! : [];

  let finalContentH = resolveHeightBounds(box, contentH ?? autoContentH, cb.height);
  if (aspectH != null) finalContentH = Math.max(finalContentH, autoContentH);
  box.ch = finalContentH;
  box.height = finalContentH + cy;

  register(ctx, box);

  // Absolutely positioned descendants whose containing block is this box.
  if (positionedHere) {
    const absCB: CB = {
      x: box.x + box.border.left,
      y: box.y + box.border.top,
      width: box.width - box.border.left - box.border.right,
      height: box.height - box.border.top - box.border.bottom,
    };
    for (const p of ownPending) layoutAbsolute(p, absCB, ctx);
  }
}

function relativeOffset(box: Box, cbWidth: number, cbHeight: number | null): { dx: number; dy: number } {
  if (box.position !== 'relative') return { dx: 0, dy: 0 };
  const s = box.style;
  const l = len(s, 'left', cbWidth);
  const r = len(s, 'right', cbWidth);
  const t = len(s, 'top', cbHeight);
  const b = len(s, 'bottom', cbHeight);
  return { dx: l ?? (r != null ? -r : 0), dy: t ?? (b != null ? -b : 0) };
}

function floatInsetsAt(ctx: Ctx, x: number, width: number, y: number): { left: number; right: number } {
  let left = 0;
  let right = 0;
  ctx.floats = ctx.floats.filter((f) => f.bottom > y + 0.01);
  for (const f of ctx.floats) {
    if (f.side === 'left') {
      if (f.x < x + width) left = Math.max(left, f.x + f.width - x);
    } else if (f.x + f.width > x) {
      right = Math.max(right, x + width - f.x);
    }
  }
  return { left: Math.max(0, left), right: Math.max(0, right) };
}

/** Lay out a floated box and place it at the current line, recording its exclusion area. */
function placeFloat(child: Box, contentX: number, contentW: number, cursorY: number, cbHeight: number | null, ctx: Ctx): void {
  const side: 'left' | 'right' = child.style.get('float') === 'right' ? 'right' : 'left';
  computeEdges(child, contentW);
  if (child.type === 'atomic' || child.replaced) {
    layoutAtomic(child, ctx, Math.max(0, contentW - child.margin.left - child.margin.right));
  } else {
    layoutBlockBox(child, { x: contentX, y: cursorY, width: contentW, height: cbHeight }, ctx, { shrinkToFit: true });
  }
  let borderX: number;
  if (side === 'left') {
    borderX = contentX + child.margin.left;
    for (const f of ctx.floats) {
      if (f.bottom > cursorY + 0.01 && f.side === 'left') borderX = Math.max(borderX, f.x + f.width + child.margin.left);
    }
  } else {
    borderX = contentX + contentW - child.margin.right - child.width;
    for (const f of ctx.floats) {
      if (f.bottom > cursorY + 0.01 && f.side === 'right') borderX = Math.min(borderX, f.x - child.margin.right - child.width);
    }
  }
  shiftBox(child, borderX - child.x, cursorY + child.margin.top - child.y);
  ctx.floats.push({
    side,
    x: child.x - child.margin.left,
    width: child.width + child.margin.left + child.margin.right,
    bottom: child.y + child.height + child.margin.bottom,
  });
}

function layoutBlockFlow(box: Box, ctx: Ctx, cbHeight: number | null, initialMarker?: { index: number; type: string }): number {
  const contentX = box.cx;
  const contentY = box.cy;
  const contentW = box.cw;
  let cursorY = contentY;
  let prevMarginBottom = 0;
  let hasPrev = false;
  let inlineRun: Box[] = [];
  let listIndex = 0;
  let listMarker: { index: number; type: string } | null = initialMarker ?? null;

  const flushInline = (): void => {
    if (!inlineRun.length) return;
    const insets = floatInsetsAt(ctx, contentX, contentW, cursorY);
    const avail = Math.max(1, contentW - insets.left - insets.right);
    const flow = layoutInlineRun(box, inlineRun, contentX + insets.left, cursorY, avail, ctx, listMarker);
    if (flow.height > 0 || flow.lines > 0) cursorY = flow.bottom;
    prevMarginBottom = 0;
    hasPrev = false;
    inlineRun = [];
    listMarker = null;
  };

  for (const child of box.children) {
    const position = child.position;
    if (child.type === 'block' && !isBlockLevel(child)) {
      // Non-block element boxes are inline by construction; treat defensively as block.
      child.type = 'block';
    }
    const floatSide = child.style.get('float');
    const isFloat = (floatSide === 'left' || floatSide === 'right') && position === 'static';
    if (!isBlockLevel(child)) {
      if (position === 'absolute') {
        ctx.absStack[ctx.absStack.length - 1]?.push({ box: child, staticX: contentX, staticY: cursorY });
        continue;
      }
      if (position === 'fixed') {
        ctx.fixedPending.push({ box: child, staticX: contentX, staticY: cursorY });
        continue;
      }
      if (isFloat) {
        flushInline();
        placeFloat(child, contentX, contentW, cursorY, cbHeight, ctx);
        continue;
      }
      inlineRun.push(child);
      continue;
    }
    // Block-level child
    if (position === 'absolute') {
      flushInline();
      ctx.absStack[ctx.absStack.length - 1]?.push({ box: child, staticX: contentX, staticY: cursorY });
      continue;
    }
    if (position === 'fixed') {
      flushInline();
      ctx.fixedPending.push({ box: child, staticX: contentX, staticY: cursorY });
      continue;
    }
    if (isFloat) {
      flushInline();
      placeFloat(child, contentX, contentW, cursorY, cbHeight, ctx);
      continue;
    }
    // clear: move below active floats on the requested side.
    const clear = child.style.get('clear') || 'none';
    if (clear !== 'none' && ctx.floats.length) {
      let clearY = cursorY;
      for (const f of ctx.floats) {
        if (f.bottom > clearY && (clear === 'both' || clear === f.side)) clearY = f.bottom;
      }
      if (clearY > cursorY) {
        flushInline();
        cursorY = Math.max(cursorY, clearY);
      }
    }
    flushInline();
    computeEdges(child, contentW);
    const mt = child.margin.top;
    const mb = child.margin.bottom;
    const gap = hasPrev ? Math.max(prevMarginBottom, mt) : mt;
    let marker: { index: number; type: string } | undefined;
    if (child.display === 'list-item') {
      listIndex++;
      marker = { index: listIndex, type: box.style.get('list-style-type') };
    }
    layoutBlockBox(child, { x: contentX, y: cursorY + gap - mt, width: contentW, height: cbHeight }, ctx, marker ? { listMarker: marker } : {});
    const flowBottom = child.y + child.height;
    const rel = relativeOffset(child, contentW, cbHeight);
    if (rel.dx || rel.dy) shiftBox(child, rel.dx, rel.dy);
    cursorY = flowBottom;
    prevMarginBottom = mb;
    hasPrev = true;
  }
  flushInline();
  return Math.max(0, cursorY - contentY);
}

// ---------------------------------------------------------------------------
// Inline formatting
// ---------------------------------------------------------------------------

interface InlineSource {
  kind: 'text' | 'atomic' | 'break' | 'inline-start' | 'inline-end';
  box: Box;
  text?: string;
  chain: Box[];
}

function collectInlineSources(children: Box[], chain: Box[], out: InlineSource[]): void {
  for (const child of children) {
    if (child.type === 'text') {
      out.push({ kind: 'text', box: child, text: child.text ?? '', chain: [...chain] });
    } else if (child.type === 'break') {
      out.push({ kind: 'break', box: child, chain: [...chain] });
    } else if (child.type === 'atomic') {
      out.push({ kind: 'atomic', box: child, chain: [...chain] });
    } else if (child.type === 'inline') {
      const inner = [...chain, child];
      out.push({ kind: 'inline-start', box: child, chain: inner });
      collectInlineSources(child.children, inner, out);
      out.push({ kind: 'inline-end', box: child, chain: inner });
    } else {
      // Block inside inline: treat its inline children as part of the run.
      collectInlineSources(child.children, [...chain], out);
    }
  }
}

interface PlacedText {
  kind: 'text';
  text: string;
  x: number;
  width: number;
  style: Style;
  box: Box;
  element: QElement | null;
  chain: Box[];
}

interface PlacedAtomic {
  kind: 'atomic';
  box: Box;
  x: number;
  outerW: number;
  outerH: number;
  style: Style;
  element: QElement | null;
  chain: Box[];
}

interface PlacedMarker {
  kind: 'marker';
  text: string;
  x: number;
  width: number;
  style: Style;
  box: Box;
  element: QElement | null;
}

type Placed = PlacedText | PlacedAtomic | PlacedMarker;

interface RawLine {
  entries: Placed[];
  penX: number;
  minHeight: number;
  lineWidth: number;
}

function listMarkerText(type: string, index: number): string {
  switch (type) {
    case 'none':
      return '';
    case 'disc':
      return '\u2022';
    case 'circle':
      return '\u25e6';
    case 'square':
      return '\u25aa';
    case 'decimal':
    case 'decimal-leading-zero':
      return `${index}.`;
    case 'lower-alpha':
    case 'lower-latin':
      return String.fromCharCode(96 + ((index - 1) % 26) + 1) + (index > 26 ? String(Math.floor((index - 1) / 26)) : '') + '.';
    case 'upper-alpha':
    case 'upper-latin':
      return String.fromCharCode(64 + ((index - 1) % 26) + 1) + (index > 26 ? String(Math.floor((index - 1) / 26)) : '') + '.';
    case 'lower-roman':
      return toRoman(index).toLowerCase() + '.';
    case 'upper-roman':
      return toRoman(index) + '.';
    default:
      return '\u2022';
  }
}

function toRoman(n: number): string {
  const map: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  let v = Math.max(1, n);
  for (const [num, sym] of map) {
    while (v >= num) {
      out += sym;
      v -= num;
    }
  }
  return out;
}

function layoutInlineRun(
  container: Box,
  run: Box[],
  contentX: number,
  startY: number,
  maxWidth: number,
  ctx: Ctx,
  listMarker: { index: number; type: string } | null,
): { bottom: number; height: number; lines: number } {
  const sources: InlineSource[] = [];
  collectInlineSources(run, [], sources);
  const lines: RawLine[] = [];
  let cur: RawLine = { entries: [], penX: 0, minHeight: lineMetrics(container.style).height, lineWidth: 0 };
  let pendingSpace = 0;
  let atLineStart = true;
  let anyLine = false;
  const createdLines: Line[] = [];

  const pushLine = (minHeightHint?: number): void => {
    if (minHeightHint != null) cur.minHeight = Math.max(cur.minHeight, minHeightHint);
    lines.push(cur);
    anyLine = true;
    cur = { entries: [], penX: 0, minHeight: lineMetrics(container.style).height, lineWidth: 0 };
    pendingSpace = 0;
    atLineStart = true;
  };

  // Optional list marker on the first line.
  if (listMarker && listMarker.type !== 'none') {
    const text = listMarkerText(listMarker.type, listMarker.index);
    if (text) {
      const style = container.style;
      const font = fontString(style);
      const w = ctx.measure(text, font);
      const inside = style.is('list-style-position', 'inside');
      const markerX = inside ? 0 : -(w + 7);
      cur.entries.push({ kind: 'marker', text, x: markerX, width: w, style, box: container, element: container.element });
      if (inside) {
        cur.penX = w + 7;
        atLineStart = true;
      }
    }
  }

  const placeText = (text: string, style: Style, box: Box, chain: Box[], element: QElement | null, mode: string): void => {
    const font = fontString(style);
    // Preformatted text keeps every space as written and never wraps.
    if (mode === 'pre') {
      const w = ctx.measure(text, font);
      cur.entries.push({ kind: 'text', text, x: cur.penX, width: w, style, box, element, chain });
      cur.penX += w;
      cur.lineWidth = Math.max(cur.lineWidth, cur.penX);
      pendingSpace = 0;
      atLineStart = false;
      return;
    }
    const words = text.match(/\S+/g);
    const spaceW = ctx.measure(' ', font);
    if (!words) {
      if (mode === 'pre' || mode === 'pre-wrap') {
        // Keep runs of spaces in preformatted text.
        for (let i = 0; i < text.length; i++) pendingSpace += ctx.measure(text[i], font);
      } else if (!atLineStart) pendingSpace += spaceW;
      return;
    }
    // Leading whitespace becomes a pending space when it follows other inline content.
    if (!atLineStart && /^\s/.test(text)) pendingSpace += spaceW;
    const canBreakWord = /break-word|anywhere|break-all/.test(`${style.get('overflow-wrap')} ${style.get('word-break')}`);
    let wordIndex = 0;
    for (const word of words) {
      if (wordIndex++ > 0) pendingSpace += spaceW;
      let pieces = [word];
      let wordW = ctx.measure(word, font);
      if (canBreakWord && wordW > maxWidth) {
        pieces = [];
        let chunk = '';
        let chunkW = 0;
        for (const ch of word) {
          const cw = ctx.measure(ch, font);
          if (chunk && chunkW + cw > maxWidth) {
            pieces.push(chunk);
            chunk = ch;
            chunkW = cw;
          } else {
            chunk += ch;
            chunkW += cw;
          }
        }
        if (chunk) pieces.push(chunk);
        wordW = ctx.measure(pieces[0], font);
      }
      for (const piece of pieces) {
        const pw = ctx.measure(piece, font);
        const space = atLineStart ? 0 : pendingSpace;
        const wrap = mode !== 'nowrap' && mode !== 'pre' && !atLineStart && cur.penX + space + pw > maxWidth + 0.01;
        if (wrap) {
          pushLine();
        }
        const before = atLineStart ? 0 : pendingSpace;
        const x = cur.penX + before;
        const last = cur.entries[cur.entries.length - 1];
        if (last && last.kind === 'text' && last.box === box && last.style === style && Math.abs(last.x + last.width + before - x) < 0.01 && before >= 0) {
          last.text += (before > 0 ? ' ' : '') + piece;
          last.width += before + pw;
        } else {
          cur.entries.push({ kind: 'text', text: piece, x, width: pw, style, box, element, chain });
        }
        cur.penX = x + pw;
        cur.lineWidth = Math.max(cur.lineWidth, cur.penX);
        pendingSpace = 0;
        atLineStart = false;
      }
    }
    // Trailing whitespace separates this text from the next inline box.
    if (mode !== 'pre' && /\s$/.test(text) && !atLineStart) pendingSpace += spaceW;
  };

  for (const src of sources) {
    if (src.kind === 'break') {
      pushLine(lineHeightPx(src.box.style));
      continue;
    }
    if (src.kind === 'inline-start' || src.kind === 'inline-end') {
      // Horizontal margin, padding and border on inline boxes take space in the run.
      computeEdges(src.box, maxWidth);
      const b = src.box;
      const advance = src.kind === 'inline-start'
        ? b.margin.left + b.padding.left + b.border.left
        : b.padding.right + b.border.right + b.margin.right;
      if (advance > 0) {
        cur.penX += advance;
        cur.lineWidth = Math.max(cur.lineWidth, cur.penX);
      }
      continue;
    }
    if (src.kind === 'atomic') {
      layoutAtomic(src.box, ctx, maxWidth);
      const b = src.box;
      const outerW = b.margin.left + b.width + b.margin.right;
      const outerH = b.margin.top + b.height + b.margin.bottom;
      const space = atLineStart ? 0 : pendingSpace;
      if (!atLineStart && cur.penX + space + outerW > maxWidth + 0.01 && src.box.style.get('white-space') !== 'nowrap') {
        pushLine();
      }
      const before = atLineStart ? 0 : pendingSpace;
      const x = cur.penX + before;
      cur.entries.push({ kind: 'atomic', box: b, x, outerW, outerH, style: b.style, element: b.element, chain: src.chain });
      cur.penX = x + outerW;
      cur.lineWidth = Math.max(cur.lineWidth, cur.penX);
      pendingSpace = 0;
      atLineStart = false;
      continue;
    }
    // Text source
    const style = src.box.style;
    const mode = whiteSpaceMode(style);
    const element = src.box.element;
    const chain = src.chain;
    const text = src.text ?? '';
    if (mode === 'pre' || mode === 'pre-wrap') {
      const parts = text.split('\n');
      parts.forEach((part, idx) => {
        if (idx > 0) pushLine(lineHeightPx(style));
        if (!part) return;
        if (mode === 'pre-wrap') {
          // Tokenize into words and spaces; allow wrapping between words.
          const tokens = part.match(/ +|\S+/g) ?? [];
          for (const tok of tokens) {
            if (/^ +$/.test(tok)) {
              for (const ch of tok) {
                const cw = ctx.measure(ch, fontString(style));
                if (!atLineStart && cur.penX + pendingSpace + cw > maxWidth + 0.01) pushLine();
                pendingSpace += cw;
              }
            } else {
              placeText(tok, style, src.box, chain, element, 'pre-wrap');
            }
          }
        } else {
          placeText(part, style, src.box, chain, element, 'pre');
        }
      });
    } else {
      placeText(text, style, src.box, chain, element, mode);
    }
  }

  // Flush the last line if it has content, or if the run produced nothing at all (empty block lines).
  if (cur.entries.length > 0) {
    lines.push(cur);
    anyLine = true;
  }
  if (!anyLine) {
    return { bottom: startY, height: 0, lines: 0 };
  }

  // ---- Finalize raw lines into positioned lines ----
  const rawAlign = container.style.get('text-align') || 'left';
  const tag = container.element?.tagName?.toUpperCase();
  const textAlign = rawAlign === '-webkit-center' ? (tag === 'TD' || tag === 'TH' ? 'left' : 'center') : rawAlign;
  let y = startY;
  for (const raw of lines) {
    let lineH = raw.minHeight;
    let textAscent = 0;
    let textDescent = 0;
    let atomicAscent = 0;
    for (const e of raw.entries) {
      if (e.kind === 'text' || e.kind === 'marker') {
        const fs = fontSizePx(e.style);
        lineH = Math.max(lineH, lineHeightPx(e.style));
        textAscent = Math.max(textAscent, fs * 0.8);
        textDescent = Math.max(textDescent, fs * 0.2);
      } else if (e.kind === 'atomic') {
        lineH = Math.max(lineH, e.outerH);
        const va = e.box.style.get('vertical-align') || 'baseline';
        if (va === 'baseline' || /px$/.test(va)) atomicAscent = Math.max(atomicAscent, e.outerH);
      }
    }
    const ascent = Math.max(textAscent, atomicAscent);
    lineH = Math.max(lineH, ascent + textDescent);
    const lineW = raw.lineWidth;
    let ox = 0;
    if (textAlign === 'center') ox = Math.max(0, (maxWidth - lineW) / 2);
    else if (textAlign === 'right' || textAlign === 'end') ox = Math.max(0, maxWidth - lineW);
    if (raw.entries.length === 0) {
      createdLines.push({ x: contentX, y, width: 0, height: lineH, fragments: [], inlineRects: [] });
      y += lineH;
      continue;
    }
    // Baseline sits ascent px above the leading edge, with half-leading on top.
    const baseline = y + Math.max(0, (lineH - ascent - textDescent) / 2) + ascent;
    const fragments: TextFragment[] = [];
    const inlineRects: InlineRect[] = [];
    const inlineExtents = new Map<Box, { x0: number; x1: number; chain: Box[] }>();
    const touchInline = (entryX: number, entryW: number, chain: Box[]) => {
      for (const anc of chain) {
        const left = contentX + ox + entryX;
        const right = left + entryW;
        const ext = inlineExtents.get(anc);
        if (!ext) inlineExtents.set(anc, { x0: left, x1: right, chain });
        else {
          ext.x0 = Math.min(ext.x0, left);
          ext.x1 = Math.max(ext.x1, right);
        }
      }
    };
    for (const e of raw.entries) {
      if (e.kind === 'text') {
        const fs = fontSizePx(e.style);
        const asc = fs * 0.8;
        const desc = fs * 0.2;
        let underline = false;
        let lineThrough = false;
        for (const st of [e.style, ...e.chain.map((c) => c.style)]) {
          const line = st.get('text-decoration-line');
          if (line.includes('underline')) underline = true;
          if (line.includes('line-through')) lineThrough = true;
        }
        const fx = contentX + ox + e.x;
        fragments.push({
          text: e.text,
          x: fx,
          y: baseline - asc,
          width: e.width,
          height: asc + desc,
          baseline,
          style: e.style,
          box: e.box,
          element: e.element,
          underline,
          lineThrough,
        });
        touchInline(e.x, e.width, e.chain);
      } else if (e.kind === 'atomic') {
        const b = e.box;
        const va = b.style.get('vertical-align') || 'baseline';
        let borderY: number;
        if (va === 'middle') borderY = y + (lineH - e.outerH) / 2 + b.margin.top;
        else if (va === 'top' || va === 'text-top') borderY = y + b.margin.top;
        else if (va === 'bottom' || va === 'text-bottom') borderY = y + lineH - b.margin.bottom - b.height;
        else if (/px$/.test(va)) borderY = baseline - parseFloat(va) - b.margin.bottom - b.height;
        else borderY = baseline - b.margin.bottom - b.height;
        const targetX = contentX + ox + e.x + b.margin.left;
        shiftBox(b, targetX - b.x, borderY - b.y);
        touchInline(e.x, e.outerW, e.chain);
      } else {
        // List marker
        const fs = fontSizePx(e.style);
        const asc = fs * 0.8;
        fragments.push({
          text: e.text,
          x: contentX + e.x,
          y: baseline - asc,
          width: e.width,
          height: fs,
          baseline,
          style: e.style,
          box: e.box,
          element: e.element,
          marker: true,
        });
      }
    }
    for (const [anc, ext] of inlineExtents) {
      const st = anc.style;
      if (
        st.get('background-color') === 'transparent' &&
        chromeX(anc) === 0 &&
        st.get('border-top-left-radius') === '0'
      ) {
        // Still record when an inline has a background set through any other means.
        if (st.get('background-image') === 'none') continue;
      }
      const pl = len(st, 'padding-left', maxWidth) ?? 0;
      const pr = len(st, 'padding-right', maxWidth) ?? 0;
      inlineRects.push({
        box: anc,
        style: st,
        element: anc.element,
        x: ext.x0 - pl - anc.border.left,
        y,
        width: ext.x1 - ext.x0 + pl + pr + anc.border.left + anc.border.right,
        height: lineH,
        isFirst: true,
        isLast: true,
      });
    }
    // Inline backgrounds paint behind text: sort so outer (earlier in chain) paints first.
    createdLines.push({ x: contentX, y, width: lineW, height: lineH, fragments, inlineRects });
    y += lineH;
  }

  // Ensure marker-only lines exist for empty list items.
  if (listMarker && createdLines.length === 0) {
    const text = listMarkerText(listMarker.type, listMarker.index);
    if (text) {
      const style = container.style;
      const fs = fontSizePx(style);
      const lh = lineHeightPx(style);
      const font = fontString(style);
      const w = ctx.measure(text, font);
      const inside = style.is('list-style-position', 'inside');
      const baseline = y + Math.max(0, (lh - fs) / 2) + fs * 0.8;
      createdLines.push({
        x: contentX,
        y,
        width: w,
        height: lh,
        fragments: [{
          text, x: contentX + (inside ? 0 : -(w + 6)), y: baseline - fs * 0.8, width: w, height: fs, baseline,
          style, box: container, element: container.element, marker: true,
        }],
        inlineRects: [],
      });
      y += lh;
    }
  }

  container.lines.push(...createdLines);
  return { bottom: y, height: y - startY, lines: createdLines.length };
}

// ---------------------------------------------------------------------------
// Atomic (replaced / inline-block) layout
// ---------------------------------------------------------------------------

/** Lay out an inline-level atomic box with its border box at (0, 0). */
function layoutAtomic(box: Box, ctx: Ctx, cbWidth: number): void {
  const s = box.style;
  // Inline-block style containers go through the block algorithm.
  if (!box.replaced || box.replaced.kind === 'button') {
    computeEdges(box, cbWidth);
    layoutBlockBox(box, { x: -box.margin.left, y: -box.margin.top, width: cbWidth, height: null }, ctx, { shrinkToFit: true });
    return;
  }
  computeEdges(box, cbWidth);
  const cx = chromeX(box);
  const cy = chromeY(box);
  const nat = imageNaturalSize(box, ctx);
  const attrW = parseFloat(box.element?.getAttribute('width') ?? '');
  const attrH = parseFloat(box.element?.getAttribute('height') ?? '');
  const cssW = len(s, 'width', cbWidth);
  const cssH = len(s, 'height', null);
  const hasAttrW = Number.isFinite(attrW) && attrW > 0;
  const hasAttrH = Number.isFinite(attrH) && attrH > 0;
  const wHint = cssW ?? (hasAttrW ? attrW : null);
  const hHint = cssH ?? (hasAttrH ? attrH : null);
  const ratio = nat.width > 0 && nat.height > 0 ? nat.height / nat.width : null;
  let borderW: number;
  if (cssW != null) borderW = isBorderBox(s) ? cssW : cssW + cx;
  else if (wHint != null) borderW = wHint + cx;
  else if (hHint != null && ratio != null) borderW = hHint / ratio + cx;
  else borderW = nat.width + cx;
  // Bounds (HTML width attributes are content widths, not max-width constrained until here).
  {
    const minRaw = len(s, 'min-width', cbWidth);
    const maxRaw = len(s, 'max-width', cbWidth);
    if (maxRaw != null) borderW = Math.min(borderW, isBorderBox(s) ? maxRaw : maxRaw + cx);
    if (minRaw != null) borderW = Math.max(borderW, isBorderBox(s) ? minRaw : minRaw + cx);
  }
  borderW = Math.max(borderW, cx);
  const contentW = Math.max(0, borderW - cx);
  let contentH: number;
  if (hHint != null) contentH = Math.max(0, isBorderBox(s) && cssH != null ? hHint - cy : hHint);
  else if (ratio != null) contentH = contentW * ratio;
  else contentH = nat.height > 0 ? nat.height : contentW * 0.5;
  // min/max height
  const minH = len(s, 'min-height', null);
  const maxH = len(s, 'max-height', null);
  if (maxH != null) contentH = Math.min(contentH, isBorderBox(s) ? maxH - cy : maxH);
  if (minH != null) contentH = Math.max(contentH, isBorderBox(s) ? minH - cy : minH);
  contentH = Math.max(0, contentH);

  box.x = 0;
  box.y = 0;
  box.width = borderW;
  box.height = contentH + cy;
  box.cx = box.border.left + box.padding.left;
  box.cy = box.border.top + box.padding.top;
  box.cw = contentW;
  box.ch = contentH;
  // The inline formatter places the border box at the pen position.
  register(ctx, box);
}

// ---------------------------------------------------------------------------
// Flexbox
// ---------------------------------------------------------------------------

function justifyOffsets(mode: string, free: number, count: number): { start: number; gap: number } {
  if (count <= 0) return { start: 0, gap: 0 };
  switch (mode) {
    case 'center':
      return { start: free / 2, gap: 0 };
    case 'flex-end':
    case 'end':
    case 'right':
      return { start: free, gap: 0 };
    case 'space-between':
      return count > 1 ? { start: 0, gap: free / (count - 1) } : { start: 0, gap: 0 };
    case 'space-around':
      return count > 1 ? { start: free / count / 2, gap: free / count } : { start: free / 2, gap: 0 };
    case 'space-evenly':
      return { start: free / (count + 1), gap: free / (count + 1) };
    default:
      return { start: 0, gap: 0 };
  }
}

function layoutFlex(box: Box, ctx: Ctx, definiteContentH: number | null, cb: CB): number {
  const s = box.style;
  const dir = s.get('flex-direction') || 'row';
  const isRow = dir === 'row' || dir === 'row-reverse';
  const isReverse = dir === 'row-reverse' || dir === 'column-reverse';
  const wrap = s.get('flex-wrap') === 'wrap' || s.get('flex-wrap') === 'wrap-reverse';
  const rowGap = Math.max(0, len(s, 'row-gap', box.cw) ?? 0);
  const colGap = Math.max(0, len(s, 'column-gap', box.cw) ?? 0);
  const justifyContent = s.get('justify-content') || 'flex-start';
  const alignItems = s.get('align-items') || 'stretch';
  const alignContent = s.get('align-content') || 'stretch';
  const contentX = box.cx;
  const contentY = box.cy;
  const contentW = box.cw;
  const definiteH = definiteContentH ?? null;

  // Items in order (absolute children are collected for positioned layout).
  const items = box.children
    .filter((c) => {
      if (c.position === 'absolute') {
        ctx.absStack[ctx.absStack.length - 1]?.push({ box: c, staticX: contentX, staticY: contentY });
        return false;
      }
      if (c.position === 'fixed') {
        ctx.fixedPending.push({ box: c, staticX: contentX, staticY: contentY });
        return false;
      }
      if (c.type === 'break') return false;
      if (c.type === 'text' && !(c.text || '').trim()) return false;
      return true;
    })
    .map((c, i) => ({ box: c, index: i, order: parseInt(c.style.get('order') || '0', 10) || 0 }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((x) => x.box);

  if (!items.length) {
    return 0;
  }

  if (isRow) {
    // ---- Row direction ----
    const bases: number[] = [];
    for (const item of items) {
      computeEdges(item, contentW);
      const st = item.style;
      const basisRaw = st.get('flex-basis');
      const basis = basisRaw !== 'auto' && basisRaw !== 'content' ? len(st, 'flex-basis', contentW) : null;
      const specW = len(st, 'width', contentW);
      let borderW: number;
      if (basis != null) borderW = isBorderBox(st) ? basis : basis + chromeX(item);
      else if (specW != null) borderW = isBorderBox(st) ? specW : specW + chromeX(item);
      else {
        const intr = intrinsicWidths(item, ctx);
        borderW = intr.max + chromeX(item);
      }
      if (specW != null && basis == null) borderW = isBorderBox(st) ? specW : specW + chromeX(item);
      borderW = applyWidthBounds(item, borderW, contentW);
      bases.push(borderW);
    }
    // Group into lines.
    const linesItems: number[][] = [[]];
    let lineUsed = 0;
    for (let i = 0; i < items.length; i++) {
      const outer = bases[i] + items[i].margin.left + items[i].margin.right;
      const add = linesItems[linesItems.length - 1].length ? outer + colGap : outer;
      if (wrap && linesItems[linesItems.length - 1].length > 0 && lineUsed + add > contentW + 0.01) {
        linesItems.push([i]);
        lineUsed = outer;
      } else {
        linesItems[linesItems.length - 1].push(i);
        lineUsed += add;
      }
    }
    // Resolve flexible lengths per line.
    const finalMain = new Array<number>(items.length).fill(0);
    for (const lineIdxs of linesItems) {
      const n = lineIdxs.length;
      const gaps = colGap * Math.max(0, n - 1);
      let used = gaps;
      let totalGrow = 0;
      let totalShrinkWeighted = 0;
      for (const i of lineIdxs) {
        used += finalMainBase(items[i], bases[i]);
        totalGrow += Math.max(0, items[i].style.getNumber('flex-grow', 0));
        totalShrinkWeighted += Math.max(0, items[i].style.getNumber('flex-shrink', 1)) * bases[i];
      }
      const free = contentW - used;
      for (const i of lineIdxs) {
        let size = finalMainBase(items[i], bases[i]);
        if (free > 0.001 && totalGrow > 0) {
          size += (free * Math.max(0, items[i].style.getNumber('flex-grow', 0))) / totalGrow;
        } else if (free < -0.001 && totalShrinkWeighted > 0) {
          const shrink = Math.max(0, items[i].style.getNumber('flex-shrink', 1));
          size = Math.max(chromeX(items[i]), size + (free * shrink * bases[i]) / totalShrinkWeighted);
        }
        finalMain[i] = applyWidthBounds(items[i], size, contentW);
      }
    }
    // Lay out each item at its final main size to get cross sizes.
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      layoutBlockBox(item, { x: -item.margin.left, y: -item.margin.top, width: contentW, height: definiteH }, ctx, { forcedWidth: finalMain[i] });
    }
    // Line cross sizes.
    const lineCross: number[] = linesItems.map((idxs) => {
      let cross = 0;
      for (const i of idxs) {
        const it = items[i];
        cross = Math.max(cross, it.margin.top + it.height + it.margin.bottom);
      }
      return cross;
    });
    // Align-content distributes extra cross space when the container height is definite.
    let crossStart = 0;
    let crossBetween = rowGap;
    if (definiteH != null) {
      const totalCross = lineCross.reduce((a, b) => a + b, 0) + rowGap * (lineCross.length - 1);
      const freeCross = definiteH - totalCross;
      if (freeCross > 0) {
        if (alignContent === 'stretch') {
          for (let l = 0; l < lineCross.length; l++) lineCross[l] += freeCross / lineCross.length;
        } else {
          const off = justifyOffsets(alignContent, freeCross, lineCross.length);
          crossStart = off.start;
          crossBetween = rowGap + off.gap;
        }
      }
    }
    let lineTop = contentY + crossStart;
    for (let l = 0; l < linesItems.length; l++) {
      const idxs = linesItems[l];
      const cross = lineCross[l];
      const n = idxs.length;
      let usedFinal = colGap * Math.max(0, n - 1);
      for (const i of idxs) usedFinal += finalMain[i] + items[i].margin.left + items[i].margin.right;
      const freeMain = contentW - usedFinal;
      const off = justifyOffsets(justifyContent, freeMain, n);
      let x = contentX + off.start;
      for (let k = 0; k < n; k++) {
        const i = isReverse ? idxs[n - 1 - k] : idxs[k];
        const item = items[i];
        const st = item.style;
        const align = st.get('align-self') !== 'auto' ? st.get('align-self') : alignItems;
        const outerH = item.margin.top + item.height + item.margin.bottom;
        const autoH = !item.explicitHeight;
        if (align === 'stretch' && autoH && cross - item.margin.top - item.margin.bottom - chromeY(item) != item.ch) {
          const targetCh = Math.max(0, cross - item.margin.top - item.margin.bottom - chromeY(item));
          if (Math.abs(targetCh - item.ch) > 0.01) {
            // Re-layout with stretched height (keeping width).
            layoutBlockBox(item, { x: -item.margin.left, y: -item.margin.top, width: contentW, height: definiteH }, ctx, { forcedWidth: finalMain[i], forcedHeight: targetCh + chromeY(item) });
          }
        }
        let borderY: number;
        if (align === 'stretch') borderY = lineTop + item.margin.top;
        else if (align === 'flex-end' || align === 'end') borderY = lineTop + cross - item.margin.bottom - item.height;
        else if (align === 'center') borderY = lineTop + item.margin.top + (cross - outerH) / 2;
        else borderY = lineTop + item.margin.top;
        const targetX = x + item.margin.left;
        shiftBox(item, targetX - item.x, borderY - item.y);
        x += item.margin.left + finalMain[i] + item.margin.right + colGap + off.gap;
      }
      lineTop += cross + crossBetween;
    }
    const autoH = lineCross.reduce((a, b) => a + b, 0) + rowGap * (lineCross.length - 1);
    return definiteH ?? autoH;
  }

  // ---- Column direction ----
  // Cross size (width) is resolved first; heights become the main size.
  const widths: number[] = [];
  for (const item of items) {
    computeEdges(item, contentW);
    const st = item.style;
    const specW = len(st, 'width', contentW);
    let borderW: number;
    if (specW != null) borderW = isBorderBox(st) ? specW : specW + chromeX(item);
    else {
      const align = st.get('align-self') !== 'auto' ? st.get('align-self') : alignItems;
      if (align === 'stretch') borderW = Math.max(chromeX(item), contentW - item.margin.left - item.margin.right);
      else {
        const intr = intrinsicWidths(item, ctx);
        borderW = Math.min(intr.max + chromeX(item), Math.max(chromeX(item), contentW - item.margin.left - item.margin.right));
      }
    }
    borderW = applyWidthBounds(item, borderW, contentW);
    widths.push(borderW);
  }
  // Natural heights at the final widths.
  const naturalH: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    layoutBlockBox(item, { x: -item.margin.left, y: -item.margin.top, width: contentW, height: definiteH }, ctx, { forcedWidth: widths[i] });
    naturalH.push(item.height);
  }
  // Main sizes.
  const mainSizes: number[] = [];
  let usedMain = rowGap * Math.max(0, items.length - 1);
  let totalGrow = 0;
  let totalShrinkWeighted = 0;
  for (let i = 0; i < items.length; i++) {
    const st = items[i].style;
    const basisRaw = st.get('flex-basis');
    const basis = basisRaw !== 'auto' && basisRaw !== 'content' ? len(st, 'flex-basis', definiteH) : null;
    const specH = len(st, 'height', definiteH);
    let borderH: number;
    if (basis != null) borderH = isBorderBox(st) ? basis : basis + chromeY(items[i]);
    else if (specH != null) borderH = isBorderBox(st) ? specH : specH + chromeY(items[i]);
    else borderH = naturalH[i];
    mainSizes.push(borderH);
    usedMain += borderH + items[i].margin.top + items[i].margin.bottom;
    totalGrow += Math.max(0, st.getNumber('flex-grow', 0));
    totalShrinkWeighted += Math.max(0, st.getNumber('flex-shrink', 1)) * borderH;
  }
  if (definiteH != null) {
    const free = definiteH - usedMain;
    for (let i = 0; i < items.length; i++) {
      const st = items[i].style;
      if (free > 0.001 && totalGrow > 0) mainSizes[i] += (free * Math.max(0, st.getNumber('flex-grow', 0))) / totalGrow;
      else if (free < -0.001 && totalShrinkWeighted > 0) {
        const shrink = Math.max(0, st.getNumber('flex-shrink', 1));
        mainSizes[i] = Math.max(chromeY(items[i]), mainSizes[i] + (free * shrink * mainSizes[i]) / totalShrinkWeighted);
      }
    }
  }
  const usedFinal = mainSizes.reduce((a, b, i) => a + b + items[i].margin.top + items[i].margin.bottom, 0) + rowGap * Math.max(0, items.length - 1);
  const free = (definiteH ?? usedFinal) - usedFinal;
  const off = justifyOffsets(justifyContent, free, items.length);
  let y = contentY + off.start;
  for (let k = 0; k < items.length; k++) {
    const i = isReverse ? items.length - 1 - k : k;
    const item = items[i];
    const st = item.style;
    layoutBlockBox(
      item,
      { x: -item.margin.left, y: -item.margin.top, width: contentW, height: definiteH },
      ctx,
      { forcedWidth: widths[i], forcedHeight: mainSizes[i] },
    );
    const align = st.get('align-self') !== 'auto' ? st.get('align-self') : alignItems;
    const outerW = item.margin.left + widths[i] + item.margin.right;
    let targetX: number;
    if (align === 'center') targetX = contentX + item.margin.left + (contentW - outerW) / 2;
    else if (align === 'flex-end' || align === 'end') targetX = contentX + contentW - item.margin.right - widths[i];
    else targetX = contentX + item.margin.left;
    const targetY = y + item.margin.top;
    shiftBox(item, targetX - item.x, targetY - item.y);
    y += item.margin.top + mainSizes[i] + item.margin.bottom + rowGap + off.gap;
  }
  void cb;
  return definiteH ?? y - contentY - off.gap - rowGap;
}

/** Base main size (used to avoid double-applying width bounds). */
function finalMainBase(item: Box, base: number): number {
  void item;
  return base;
}

// ---------------------------------------------------------------------------
// Grid (basic column tracks)
// ---------------------------------------------------------------------------

function splitGridTracks(raw: string): string[] {
  const s = (raw || '').trim();
  if (!s || s === 'none') return [];
  const tokens: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) tokens.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) tokens.push(cur);
  const out: string[] = [];
  for (const tok of tokens) {
    const rep = /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/i.exec(tok);
    if (rep) {
      const n = Math.min(24, parseInt(rep[1], 10) || 1);
      for (let k = 0; k < n; k++) out.push(rep[2].trim());
    } else out.push(tok);
  }
  return out.slice(0, 12);
}

function parseGridAreas(raw: string): string[][] {
  const rows: string[][] = [];
  const re = /["']([^"']*)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const cells = m[1].trim().split(/\s+/).filter(Boolean);
    if (cells.length) rows.push(cells.map((c) => (c === '.' || c === '...' ? '' : c)));
  }
  return rows;
}

function gridAreaBounds(areas: string[][], name: string): { r: number; c: number; rs: number; cs: number } | null {
  let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
  for (let r = 0; r < areas.length; r++) {
    for (let c = 0; c < areas[r].length; c++) {
      if (areas[r][c] === name) {
        r0 = Math.min(r0, r); c0 = Math.min(c0, c);
        r1 = Math.max(r1, r); c1 = Math.max(c1, c);
      }
    }
  }
  if (r1 < 0) return null;
  return { r: r0, c: c0, rs: r1 - r0 + 1, cs: c1 - c0 + 1 };
}

function layoutGrid(box: Box, ctx: Ctx, definiteContentH: number | null, cb: CB): number {
  const s = box.style;
  const contentX = box.cx;
  const contentY = box.cy;
  const contentW = box.cw;
  const colGap = Math.max(0, len(s, 'column-gap', contentW) ?? 0);
  const rowGap = Math.max(0, len(s, 'row-gap', contentW) ?? 0);
  const areas = parseGridAreas(s.get('grid-template-areas') || '');
  const areaCols = areas.reduce((n, row) => Math.max(n, row.length), 0);
  const tracks = splitGridTracks(s.get('grid-template-columns') || 'none');
  const templates = tracks.length ? tracks : ['1fr'];
  const cols = Math.max(templates.length, areaCols, 1);
  while (templates.length < cols) templates.push('1fr');
  const items = box.children.filter((c) => {
    if (c.position === 'absolute') {
      ctx.absStack[ctx.absStack.length - 1]?.push({ box: c, staticX: contentX, staticY: contentY });
      return false;
    }
    if (c.position === 'fixed') {
      ctx.fixedPending.push({ box: c, staticX: contentX, staticY: contentY });
      return false;
    }
    if (c.type === 'break') return false;
    if (c.type === 'text' && !(c.text || '').trim()) return false;
    return true;
  });
  if (!items.length) return 0;

  // grid-auto-flow: column with no explicit column template: lay items out side by side.
  const autoFlow = (s.get('grid-auto-flow') || 'row').toLowerCase();
  const templateCols = (s.get('grid-template-columns') || 'none').trim();
  if (autoFlow.includes('column') && (templateCols === 'none' || templateCols === '') && !areas.length) {
    let x = contentX;
    let maxH = 0;
    for (const item of items) {
      computeEdges(item, contentW);
      const intr = intrinsicWidths(item, ctx).max + chromeX(item);
      const w = applyWidthBounds(item, Math.min(intr, contentW), contentW);
      layoutBlockBox(item, { x: 0, y: 0, width: contentW, height: null }, ctx, { forcedWidth: w });
      shiftBox(item, x + item.margin.left - item.x, contentY + item.margin.top - item.y);
      maxH = Math.max(maxH, item.margin.top + item.height + item.margin.bottom);
      x += w + item.margin.left + item.margin.right + colGap;
    }
    return maxH;
  }

  interface Place { item: Box; r: number; c: number; rs: number; cs: number; explicit: boolean }
  const places: Place[] = [];
  const occupied = new Set<string>();
  const mark = (p: Place) => {
    for (let r = p.r; r < p.r + p.rs; r++) for (let c = p.c; c < p.c + p.cs; c++) occupied.add(`${r},${c}`);
  };
  const parseSpan = (raw: string, lineCount: number): { start: number | null; span: number } => {
    const v = raw.trim().toLowerCase();
    if (!v || v === 'auto') return { start: null, span: 1 };
    const parts = v.split('/').map((x) => x.trim());
    let start: number | null = null;
    let end: number | null = null;
    let span = 1;
    for (const part of parts) {
      if (!part || part === 'auto') continue;
      const sp = /^span\s+(\d+)/.exec(part);
      if (sp) { span = Math.max(1, parseInt(sp[1], 10)); continue; }
      if (/^-?\d+$/.test(part)) {
        const n = parseInt(part, 10);
        const line = n < 0 ? Math.max(1, lineCount + 1 + n) : n;
        if (start == null) start = Math.max(0, line - 1);
        else end = Math.max(1, line - 1);
      }
    }
    if (end != null && start != null) span = Math.max(1, end - start);
    return { start, span };
  };
  for (const item of items) {
    const ga = (item.style.get('grid-area') || 'auto').trim();
    let p: Place | null = null;
    if (ga && ga !== 'auto') {
      if (/^[a-z_-][\w-]*$/i.test(ga) && areas.length) {
        const b = gridAreaBounds(areas, ga);
        if (b) p = { item, ...b, explicit: true };
      } else {
        const parts = ga.split('/').map((x) => x.trim());
        const num = (x: string | undefined): number | null => (x && /^\d+$/.test(x) ? parseInt(x, 10) : null);
        if (num(parts[0]) != null) {
          const r0 = Math.max(0, (num(parts[0]) ?? 1) - 1);
          const c0 = Math.max(0, (num(parts[1]) ?? 1) - 1);
          const r1 = num(parts[2]);
          const c1 = num(parts[3]);
          const rs = r1 != null ? Math.max(1, r1 - r0) : 1;
          const cs = c1 != null ? Math.max(1, c1 - c0) : 1;
          p = { item, r: r0, c: c0, rs, cs, explicit: true };
        }
      }
    }
    if (!p) {
      // grid-column / grid-row (auto-placement uses these starts and spans).
      const gc = parseSpan(item.style.get('grid-column') || 'auto', cols);
      const gr = parseSpan(item.style.get('grid-row') || 'auto', 1);
      if (gc.start != null || gr.start != null || gc.span > 1 || gr.span > 1) {
        p = { item, r: gr.start ?? -1, c: gc.start != null ? Math.min(cols - 1, gc.start) : -1, rs: gr.span, cs: Math.min(cols, gc.span), explicit: false };
      }
    }
    if (p) {
      if (p.c >= 0 && p.c + p.cs > cols) p.cs = Math.max(1, cols - p.c);
      if (p.r >= 0 && p.c >= 0) mark(p);
      places.push(p);
    } else {
      places.push({ item, r: -1, c: -1, rs: 1, cs: 1, explicit: false });
    }
  }
  // Auto-place remaining items in row-major order.
  let cursorR = 0;
  let cursorC = 0;
  const areaFree = (r: number, c: number, rs: number, cs: number): boolean => {
    if (c < 0 || c + cs > cols) return false;
    for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs; cc++) if (occupied.has(`${rr},${cc}`)) return false;
    return true;
  };
  for (const p of places) {
    if (p.r >= 0 && p.c >= 0) continue;
    if (p.r >= 0) {
      let found = -1;
      for (let c = 0; c + p.cs <= cols; c++) if (areaFree(p.r, c, p.rs, p.cs)) { found = c; break; }
      if (found < 0) { found = 0; }
      p.c = found;
      mark(p);
      continue;
    }
    if (p.c >= 0) {
      let rr = 0;
      while (!areaFree(rr, p.c, p.rs, p.cs)) rr++;
      p.r = rr;
      mark(p);
      continue;
    }
    for (;;) {
      if (cursorC >= cols) { cursorC = 0; cursorR++; }
      if (areaFree(cursorR, cursorC, p.rs, p.cs)) break;
      cursorC++;
    }
    p.r = cursorR; p.c = cursorC;
    mark(p);
    cursorC += p.cs;
  }

  // Size columns: fixed tracks, intrinsic auto/min-content tracks, then flexible tracks.
  const widths = new Array<number>(cols).fill(0);
  const frs = new Array<number>(cols).fill(0);
  const caps = new Array<number>(cols).fill(0);
  const autoTracks = new Array<boolean>(cols).fill(false);
  const intrinsic = new Array<number>(cols).fill(0);
  let fixed = 0;
  let frTotal = 0;
  let capCount = 0;
  for (let c = 0; c < cols; c++) {
    const t = templates[c].toLowerCase();
    const fr = /^([\d.]+)fr$/.exec(t);
    const minmaxFr = /^minmax\((.*),\s*([\d.]+)fr\s*\)$/.exec(t);
    const minmaxLen = /^minmax\((.*),\s*(.+)\)$/.exec(t);
    if (fr || minmaxFr) {
      const weight = fr ? parseFloat(fr[1]) || 1 : parseFloat(minmaxFr![2]) || 1;
      frs[c] = weight;
      frTotal += weight;
    } else if (minmaxLen) {
      const maxLen = evaluateLength(minmaxLen[2].trim(), { fontSize: fontSizePx(s), rootFontSize: 16, viewportWidth: 0, height: 0, percentBase: contentW } as never);
      if (maxLen != null) {
        caps[c] = Math.max(0, maxLen);
        capCount++;
      } else {
        autoTracks[c] = true;
      }
    } else if (t === 'auto' || t === 'min-content' || t === 'max-content') {
      autoTracks[c] = true;
    } else {
      let w = 0;
      const pct = /^([\d.]+)%$/.exec(t);
      if (pct) w = (parseFloat(pct[1]) / 100) * contentW;
      else {
        const px = evaluateLength(t, { fontSize: fontSizePx(s), rootFontSize: 16, viewportWidth: 0, viewportHeight: 0, percentBase: contentW });
        w = px ?? 0;
      }
      widths[c] = Math.max(0, w);
      fixed += widths[c];
    }
  }
  for (const p of places) {
    if (p.cs !== 1 || !autoTracks[p.c]) continue;
    const t = (templates[p.c] || '').toLowerCase();
    const intr = intrinsicWidths(p.item, ctx);
    let w = (t === 'min-content' ? intr.min : intr.max) + chromeX(p.item);
    w = Math.max(0, Math.min(w, contentW));
    intrinsic[p.c] = Math.max(intrinsic[p.c], w);
  }
  for (let c = 0; c < cols; c++) {
    if (autoTracks[c]) {
      let w = intrinsic[c];
      // No item in this track: share the remaining space with other auto tracks.
      if (w === 0 && places.every((p) => p.c !== c)) w = contentW / cols;
      widths[c] = w;
      fixed += w;
    }
  }
  const totalGaps = colGap * Math.max(0, cols - 1);
  let remaining = Math.max(0, contentW - fixed - totalGaps);
  const totalFlex = frTotal + capCount;
  if (totalFlex > 0) {
    if (capCount > 0) {
      for (let c = 0; c < cols; c++) {
        if (caps[c] > 0) {
          const share = frTotal > 0 ? (remaining / totalFlex) : (remaining / capCount);
          const w = Math.min(caps[c], share);
          widths[c] = w;
          remaining -= w;
        }
      }
    }
    if (frTotal > 0) {
      for (let c = 0; c < cols; c++) {
        if (frs[c] > 0) widths[c] = (frs[c] / frTotal) * remaining;
      }
    } else if (remaining > 0) {
      // Give capped tracks any leftover space up to their caps.
      let grew = true;
      while (grew && remaining > 0.5) {
        grew = false;
        for (let c = 0; c < cols && remaining > 0.5; c++) {
          if (caps[c] > widths[c]) {
            const add = Math.min(caps[c] - widths[c], remaining);
            widths[c] += add;
            remaining -= add;
            grew = true;
          }
        }
      }
    }
  }
  const colX: number[] = [];
  let acc = contentX;
  for (let c = 0; c < cols; c++) {
    colX[c] = acc;
    acc += widths[c] + colGap;
  }
  const rowCount = Math.max(1, places.reduce((n, p) => Math.max(n, p.r + p.rs), 0), areas.length);
  const rowH = new Array<number>(rowCount).fill(0);
  const rowSpecs = splitGridTracks(s.get('grid-template-rows') || 'none');
  for (let r = 0; r < rowCount; r++) {
    const t = (rowSpecs[r] || '').toLowerCase();
    if (t && !/^(auto|min-content|max-content|1fr|.*fr|minmax\\(.*\\))$/.test(t)) {
      const px = evaluateLength(t, { fontSize: fontSizePx(s), rootFontSize: 16, viewportWidth: 0, rootFontSize2: 0 } as never);
      if (px != null) rowH[r] = Math.max(0, px);
    }
  }
  // Lay each item out at its column span width to get its height.
  for (const p of places) {
    let w = 0;
    for (let k = p.c; k < Math.min(cols, p.c + p.cs); k++) w += widths[k] + (k > p.c ? colGap : 0);
    computeEdges(p.item, contentW);
    layoutBlockBox(p.item, { x: 0, y: 0, width: contentW, height: null }, ctx, { forcedWidth: w });
    const outerH = p.item.margin.top + p.item.height + p.item.margin.bottom;
    if (p.rs === 1) {
      rowH[p.r] = Math.max(rowH[p.r], outerH);
    } else {
      let have = rowGap * (p.rs - 1);
      for (let r = p.r; r < p.r + p.rs && r < rowCount; r++) have += rowH[r];
      if (outerH > have) {
        const last = Math.min(rowCount - 1, p.r + p.rs - 1);
        rowH[last] += outerH - have;
      }
    }
  }
  const rowY: number[] = [];
  let yy = contentY;
  for (let r = 0; r < rowCount; r++) {
    rowY[r] = yy;
    yy += rowH[r] + rowGap;
  }
  for (const p of places) {
    const item = p.item;
    let w = 0;
    for (let k = p.c; k < Math.min(cols, p.c + p.cs); k++) w += widths[k] + (k > p.c ? colGap : 0);
    const targetX = colX[p.c] + item.margin.left;
    const targetY = rowY[p.r] + item.margin.top;
    shiftBox(item, targetX - item.x, targetY - item.y);
    void w;
  }
  let total = 0;
  for (let r = 0; r < rowCount; r++) total += rowH[r] + (r > 0 ? rowGap : 0);
  void definiteContentH;
  void cb;
  return total;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function layoutTable(table: Box, ctx: Ctx): number {
  const s = table.style;
  const collapse = s.is('border-collapse', 'collapse');
  const spacing = collapse ? 0 : Math.max(0, len(s, 'border-spacing', null) ?? 0);
  const contentX = table.cx;
  const contentY = table.cy;
  const tableW = table.cw;

  interface RowEntry {
    rowBox: Box;
    groupBox: Box | null;
    cells: Box[];
  }
  const rows: RowEntry[] = [];
  const groups: { box: Box; rows: RowEntry[] }[] = [];

  for (const child of table.children) {
    if (child.position === 'absolute') {
      ctx.absStack[ctx.absStack.length - 1]?.push({ box: child, staticX: contentX, staticY: contentY });
      continue;
    }
    if (child.position === 'fixed') {
      ctx.fixedPending.push({ box: child, staticX: contentX, staticY: contentY });
      continue;
    }
    const d = child.style.get('display');
    if (d === 'table-row') {
      rows.push({ rowBox: child, groupBox: null, cells: child.children.filter((c) => c.style.get('display') === 'table-cell') });
    } else if (d === 'table-row-group' || d === 'table-header-group' || d === 'table-footer-group') {
      const group: { box: Box; rows: RowEntry[] } = { box: child, rows: [] };
      for (const gc of child.children) {
        if (gc.style.get('display') === 'table-row') {
          const entry: RowEntry = { rowBox: gc, groupBox: child, cells: gc.children.filter((c) => c.style.get('display') === 'table-cell') };
          rows.push(entry);
          group.rows.push(entry);
        }
      }
      groups.push(group);
    }
    // Captions and stray content are ignored in v1 table layout.
  }

  // Order rows so header groups come first and footer groups last.
  const groupOrder = (b: Box | null): number => {
    if (!b) return 1;
    const d = b.style.get('display');
    if (d === 'table-header-group') return 0;
    if (d === 'table-footer-group') return 2;
    return 1;
  };
  rows.sort((a, b) => groupOrder(a.groupBox) - groupOrder(b.groupBox));

  const colCount = rows.reduce((max, r) => Math.max(max, r.cells.reduce((n, c) => n + Math.max(1, parseInt(c.element?.getAttribute('colspan') ?? '1', 10) || 1), 0)), 0);
  if (colCount === 0) return spacing * 2;

  // Column widths: honour specified widths, then auto-size the remaining
  // columns from cell min/max content widths (CSS auto table layout).
  const colWidths = new Array<number>(colCount).fill(0);
  const specified = new Array<number>(colCount).fill(0);
  const colMin = new Array<number>(colCount).fill(0);
  const colMax = new Array<number>(colCount).fill(0);
  for (const r of rows) {
    let col = 0;
    for (const cell of r.cells) {
      const span = Math.max(1, parseInt(cell.element?.getAttribute('colspan') ?? '1', 10) || 1);
      const cw = len(cell.style, 'width', tableW);
      if (span === 1) {
        if (cw != null) {
          const border = isBorderBox(cell.style) ? cw : cw + edgeSumFor(cell, ctx).h;
          specified[col] = Math.max(specified[col], border);
        }
        const intr = intrinsicWidths(cell, ctx);
        const edges = edgeSumFor(cell, ctx).h;
        colMin[col] = Math.max(colMin[col], Math.min(intr.min + edges, Math.max(tableW, 0)));
        colMax[col] = Math.max(colMax[col], Math.min(intr.max + edges, Math.max(tableW, 0)));
      }
      col += span;
    }
  }
  for (let c = 0; c < colCount; c++) if (colMax[c] < colMin[c]) colMax[c] = colMin[c];
  const totalSpacing = spacing * (colCount + 1);
  const available = Math.max(0, tableW - totalSpacing);
  const fixedSum = specified.reduce((a, b) => a + b, 0);
  const autoCols: number[] = [];
  for (let c = 0; c < colCount; c++) if (specified[c] <= 0) autoCols.push(c);
  if (autoCols.length === 0) {
    for (let c = 0; c < colCount; c++) colWidths[c] = fixedSum > 0 ? (specified[c] / fixedSum) * available : available / colCount;
  } else {
    for (let c = 0; c < colCount; c++) colWidths[c] = specified[c] > 0 ? specified[c] : colMin[c];
    const autoAvailable = Math.max(0, available - fixedSum);
    const sumMin = autoCols.reduce((a, c) => a + colMin[c], 0);
    if (sumMin >= autoAvailable) {
      // Not enough room for min content widths: shrink auto columns proportionally.
      for (const c of autoCols) colWidths[c] = sumMin > 0 ? (colMin[c] / sumMin) * autoAvailable : autoAvailable / autoCols.length;
    } else {
      let extra = autoAvailable - sumMin;
      const needs = autoCols.map((c) => Math.max(0, colMax[c] - colMin[c]));
      const totalNeed = needs.reduce((a, b) => a + b, 0);
      if (totalNeed > 0) {
        const give = Math.min(extra, totalNeed);
        autoCols.forEach((c, i) => {
          colWidths[c] += totalNeed > 0 ? (give * needs[i]) / totalNeed : 0;
        });
        extra -= give;
      }
      if (extra > 0 && len(s, 'width', tableW) != null) {
        for (const c of autoCols) colWidths[c] += extra / autoCols.length;
      }
    }
    // If specified + min still overflows the table, shrink everything proportionally.
    const sum = colWidths.reduce((a, b) => a + b, 0);
    if (sum > available + 0.5 && sum > 0) {
      const k = available / sum;
      for (let c = 0; c < colCount; c++) colWidths[c] *= k;
    }
  }

  let y = contentY + spacing;
  const rowRects: { y: number; height: number }[] = [];
  for (const r of rows) {
    const rowBox = r.rowBox;
    let x = contentX + spacing;
    let col = 0;
    let rowH = 0;
    const laid: { cell: Box; x: number; width: number }[] = [];
    for (const cell of r.cells) {
      const span = Math.max(1, parseInt(cell.element?.getAttribute('colspan') ?? '1', 10) || 1);
      let cellW = 0;
      for (let c = col; c < Math.min(colCount, col + span); c++) cellW += colWidths[c];
      cellW += spacing * (span - 1);
      computeEdges(cell, tableW);
      layoutBlockBox(cell, { x: x - cell.margin.left, y: -cell.margin.top, width: tableW, height: null }, ctx, { forcedWidth: cellW });
      laid.push({ cell, x, width: cellW });
      rowH = Math.max(rowH, cell.height);
      x += cellW + spacing;
      col += span;
    }
    // Equalise cell heights and align their content vertically.
    for (const { cell, x: cellX } of laid) {
      const st = cell.style;
      const va = st.get('vertical-align') || 'middle';
      const extra = rowH - cell.height;
      if (extra > 0) {
        let delta = 0;
        if (va === 'middle') delta = extra / 2;
        else if (va === 'bottom') delta = extra;
        if (delta > 0) shiftContents(cell, 0, delta);
        cell.height = rowH;
        cell.ch = Math.max(0, rowH - chromeY(cell));
      }
      shiftBox(cell, 0, y - cell.y);
      void cellX;
    }
    // Position the row box.
    rowBox.x = contentX;
    rowBox.y = y;
    rowBox.width = tableW;
    rowBox.height = rowH;
    rowBox.cx = contentX;
    rowBox.cy = y;
    rowBox.cw = tableW;
    rowBox.ch = rowH;
    register(ctx, rowBox);
    rowRects.push({ y, height: rowH });
    y += rowH + spacing;
  }
  // Position row groups around their rows.
  for (const g of groups) {
    if (!g.rows.length) continue;
    let top = Infinity;
    let bottom = -Infinity;
    for (const r of g.rows) {
      top = Math.min(top, r.rowBox.y);
      bottom = Math.max(bottom, r.rowBox.y + r.rowBox.height);
    }
    const gb = g.box;
    gb.x = contentX;
    gb.y = top;
    gb.width = tableW;
    gb.height = Math.max(0, bottom - top);
    gb.cx = contentX;
    gb.cy = top;
    gb.cw = tableW;
    gb.ch = gb.height;
    register(ctx, gb);
  }
  return Math.max(0, y - contentY - (rows.length ? spacing : -spacing));
}

// ---------------------------------------------------------------------------
// Positioned boxes
// ---------------------------------------------------------------------------

function layoutAbsolute(p: PendingAbs, cb: CB, ctx: Ctx): void {
  const box = p.box;
  const s = box.style;
  computeEdges(box, cb.width);
  const cx = chromeX(box);
  const cy = chromeY(box);
  const left = len(s, 'left', cb.width);
  const right = len(s, 'right', cb.width);
  const top = len(s, 'top', cb.height);
  const bottom = len(s, 'bottom', cb.height);
  const specW = len(s, 'width', cb.width);
  const specH = len(s, 'height', cb.height);

  let forcedWidth: number;
  if (specW != null) forcedWidth = isBorderBox(s) ? specW : specW + cx;
  else if (left != null && right != null) forcedWidth = Math.max(cx, cb.width - left - right - box.margin.left - box.margin.right);
  else {
    const intr = intrinsicWidths(box, ctx);
    const avail = Math.max(0, cb.width - box.margin.left - box.margin.right - (left ?? 0) - (right ?? 0));
    forcedWidth = Math.max(intr.min + cx, Math.min(intr.max + cx, avail));
  }
  forcedWidth = applyWidthBounds(box, forcedWidth, cb.width);

  let forcedHeight: number | undefined;
  if (specH != null) forcedHeight = isBorderBox(s) ? specH : specH + cy;
  else if (top != null && bottom != null && cb.height != null) forcedHeight = Math.max(cy, cb.height - top - bottom - box.margin.top - box.margin.bottom);

  // Lay out at origin first, then move into place.
  layoutBlockBox(box, { x: -box.margin.left, y: -box.margin.top, width: cb.width, height: cb.height }, ctx, { forcedWidth, forcedHeight });
  let borderX: number;
  if (left != null) borderX = cb.x + left + box.margin.left;
  else if (right != null) borderX = cb.x + cb.width - right - box.margin.right - box.width;
  else borderX = p.staticX + box.margin.left;
  let borderY: number;
  if (top != null) borderY = cb.y + top + box.margin.top;
  else if (bottom != null && cb.height != null) borderY = cb.y + cb.height - bottom - box.margin.bottom - box.height;
  else borderY = p.staticY + box.margin.top;
  shiftBox(box, borderX - box.x, borderY - box.y);
  const rel = relativeOffset(box, cb.width, cb.height);
  if (rel.dx || rel.dy) shiftBox(box, rel.dx, rel.dy);
  ctx.positioned.push(box);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Lay out a styled document synchronously. */
export function layoutDocument(doc: QDocument, styles: Map<QElement, Style>, opts: LayoutOptions): LayoutResult {
  return layoutTree(doc, styles, opts);
}

function layoutTree(doc: QDocument, styles: Map<QElement, Style>, opts: LayoutOptions): LayoutResult {
  const vw = opts.viewportWidth;
  const vh = opts.viewportHeight;
  const ctx: Ctx = {
    measure: opts.measureText ?? defaultMeasureText,
    images: opts.images ?? {},
    vw,
    vh,
    allBoxes: [],
    positioned: [],
    boxForElement: new Map(),
    absStack: [],
    fixedPending: [],
    rootBox: null,
    floats: [],
  };
  const root = buildBoxTree(doc, styles);
  const empty: LayoutResult = {
    root: root ?? {
      type: 'block', display: 'block', element: null, style: null as unknown as Style, children: [], lines: [], parent: null,
      x: 0, y: 0, width: vw, height: 0, cx: 0, cy: 0, cw: vw, ch: 0,
      margin: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 },
      padding: { top: 0, right: 0, bottom: 0, left: 0 }, marginAuto: { top: false, right: false, bottom: false, left: false },
      position: 'static', zIndex: null,
    },
    viewportWidth: vw,
    viewportHeight: vh,
    contentHeight: 0,
    contentWidth: vw,
    boxes: [],
    positioned: [],
    boxForElement: new Map(),
  };
  if (!root) return empty;
  ctx.rootBox = root;
  // The root element fills the viewport width.
  layoutBlockBox(root, { x: 0, y: 0, width: vw, height: vh }, ctx, { forcedWidth: vw });
  // Fixed positioned boxes use the viewport as their containing block.
  const fixedCB: CB = { x: 0, y: 0, width: vw, height: vh };
  for (const p of ctx.fixedPending) layoutAbsolute(p, fixedCB, ctx);
  // Paint order for positioned boxes: by z-index (stable), non-negative after in-flow.
  const positioned = ctx.positioned
    .map((b, i) => ({ b, i }))
    .sort((a, b) => (a.b.zIndex ?? 0) - (b.b.zIndex ?? 0) || a.i - b.i)
    .map((x) => x.b);
  let contentHeight = root.height;
  for (const b of ctx.allBoxes) {
    if (b.position !== 'fixed') contentHeight = Math.max(contentHeight, b.y + b.height);
  }
  return {
    root,
    viewportWidth: vw,
    viewportHeight: vh,
    contentHeight: Math.max(contentHeight, vh),
    contentWidth: vw,
    boxes: ctx.allBoxes,
    positioned,
    boxForElement: ctx.boxForElement,
  };
}
