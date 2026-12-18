// Layout data types shared by the layout, paint and app layers.

import { QElement } from '../dom';
import { Style } from '../css/cascade';

export interface Edge {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type BoxType = 'block' | 'inline' | 'atomic' | 'text' | 'break';

export interface TextFragment {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Baseline y in page coordinates. */
  baseline: number;
  style: Style;
  box: Box;
  element: QElement | null;
  marker?: boolean;
  underline?: boolean;
  lineThrough?: boolean;
}

export interface InlineRect {
  box: Box;
  style: Style;
  element: QElement | null;
  x: number;
  y: number;
  width: number;
  height: number;
  isFirst: boolean;
  isLast: boolean;
}

export interface Line {
  x: number;
  y: number;
  width: number;
  height: number;
  fragments: TextFragment[];
  inlineRects: InlineRect[];
}

export interface SvgShape {
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fillRule?: string;
  opacity?: number;
}

export interface SvgData {
  viewBox: [number, number, number, number];
  shapes: SvgShape[];
}

export interface ReplacedInfo {
  kind: 'image' | 'input' | 'textarea' | 'select' | 'button';
  src?: string;
  alt?: string;
  value?: string;
  controlType?: string;
  checked?: boolean;
  placeholder?: string;
  disabled?: boolean;
  svg?: SvgData;
  hidePlaceholder?: boolean;
}

export interface Box {
  type: BoxType;
  /** Computed display value for element boxes. */
  display: string;
  element: QElement | null;
  style: Style;
  children: Box[];
  lines: Line[];
  parent: Box | null;
  /** Border box in page coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Content box in page coordinates. */
  cx: number;
  cy: number;
  cw: number;
  ch: number;
  margin: Edge;
  border: Edge;
  padding: Edge;
  marginAuto: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  position: 'static' | 'relative' | 'absolute' | 'fixed';
  zIndex: number | null;
  text?: string;
  replaced?: ReplacedInfo;
  listItem?: { index: number; type: string };
  /** True when this block's measured height came from an explicit value. */
  explicitHeight?: boolean;
}

export interface ImageResource {
  width: number;
  height: number;
  /** Opaque handle for the paint backend (ImageBitmap, HTMLImageElement, etc.). */
  data?: unknown;
}

export interface LayoutOptions {
  viewportWidth: number;
  viewportHeight: number;
  measureText?: (text: string, font: string) => number;
  images?: Record<string, ImageResource>;
}

export interface LayoutResult {
  root: Box;
  viewportWidth: number;
  viewportHeight: number;
  contentHeight: number;
  contentWidth: number;
  /** All laid out element/atomic boxes, for hit testing and lookups. */
  boxes: Box[];
  /** Boxes with position absolute/fixed, in paint order. */
  positioned: Box[];
  boxForElement: Map<QElement, Box>;
}

export function makeEdge(): Edge {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function fontSizePx(style: Style): number {
  const v = parseFloat(style.get('font-size'));
  return Number.isFinite(v) && v >= 0 ? v : 16;
}

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong', '-apple-system', 'blinkmacsystemfont']);

/** Quote multi-word family names so the canvas font parser accepts the list. */
export function normalizeFontFamily(family: string): string {
  const parts = family.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return 'sans-serif';
  return parts
    .map((p) => {
      if (/^["']/.test(p)) return p.replace(/^["']|["']$/g, '"');
      const bare = p.replace(/^["']|["']$/g, '');
      if (GENERIC_FAMILIES.has(bare.toLowerCase())) return bare;
      if (/\s/.test(bare)) return `"${bare}"`;
      return bare;
    })
    .join(', ');
}

export function fontString(style: Style): string {
  const stylePart = style.is('font-style', 'italic') || style.is('font-style', 'oblique') ? 'italic ' : '';
  const weight = style.get('font-weight') || '400';
  const size = style.get('font-size') || '16px';
  const family = normalizeFontFamily(style.get('font-family') || 'sans-serif');
  return `${stylePart}${weight} ${size} ${family}`;
}

export function lineHeightPx(style: Style): number {
  const fs = fontSizePx(style);
  const raw = (style.get('line-height') || 'normal').trim();
  if (raw === 'normal') return fs * 1.2;
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) {
    const mult = parseFloat(raw);
    return mult > 0 ? mult * fs : fs * 1.2;
  }
  const px = parseFloat(raw);
  return Number.isFinite(px) && px >= 0 ? px : fs * 1.2;
}

/**
 * Deterministic text measurement used when the host does not supply one.
 * Approximates proportional font metrics well enough for layout tests.
 */
export function defaultMeasureText(text: string, _font: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(_font);
  const size = m ? parseFloat(m[1]) : 16;
  let units = 0;
  for (const ch of text) {
    if (ch === ' ') units += 0.28;
    else if (/[iljtf.,;:'"!|]/.test(ch)) units += 0.3;
    else if (/[mwMW]/.test(ch)) units += 0.85;
    else if (/[A-Z]/.test(ch)) units += 0.68;
    else if (/[0-9]/.test(ch)) units += 0.56;
    else if (/[\u2e80-\uffff]/.test(ch)) units += 1;
    else units += 0.53;
  }
  return units * size;
}

export interface LineMetrics {
  ascent: number;
  descent: number;
  height: number;
}

export function lineMetrics(style: Style): LineMetrics {
  const fs = fontSizePx(style);
  const lh = Math.max(lineHeightPx(style), fs);
  const ascent = fs * 0.8;
  const descent = fs * 0.2;
  return { ascent, descent, height: lh };
}

export const INLINE_DISPLAYS = new Set(['inline', 'inline-block', 'inline-flex', 'inline-table', 'inline-grid', 'contents']);
