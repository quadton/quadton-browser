// Build the box tree from a styled DOM.

import { ELEMENT_NODE, QDocument, QElement, TEXT_NODE } from '../dom';
import { Style } from '../css/cascade';
import { Box, makeEdge, SvgData, SvgShape } from './types';

// Scripts never run, so <noscript> fallbacks are the closest thing to page content.
const SKIP_TAGS = new Set(['head', 'title', 'meta', 'link', 'style', 'script', 'template', 'base']);


// ---------------------------------------------------------------------------
// Inline SVG icons
// ---------------------------------------------------------------------------

interface SvgInherit {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillRule: string;
  opacity: number;
}

const SVG_SKIP = new Set(['defs', 'clippath', 'mask', 'title', 'desc', 'metadata', 'use', 'lineargradient', 'radialgradient', 'stop', 'style', 'script', 'symbol', 'pattern', 'filter']);

function svgNumbers(raw: string | null | undefined): number[] {
  if (!raw) return [];
  const out: number[] = [];
  const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) out.push(parseFloat(m[0]));
  return out;
}

function svgPaintValue(el: QElement, styles: Map<QElement, Style>, prop: 'fill' | 'stroke' | 'stroke-width' | 'fill-rule', fallback: string): string {
  const s = styles.get(el);
  const css = (s?.get(prop) ?? '').trim().toLowerCase();
  const attr = (el.getAttribute(prop) ?? '').trim().toLowerCase();
  if (prop === 'fill') {
    if (css && css !== 'black') return css;
    return attr || css || fallback;
  }
  if (prop === 'stroke') {
    if (css && css !== 'none') return css;
    return attr || css || fallback;
  }
  if (prop === 'stroke-width') {
    if (css && css !== '1') return css;
    return attr || css || fallback;
  }
  if (css && css !== 'nonzero') return css;
  return attr || css || fallback;
}

function roundedRectD(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): string {
  if (w <= 0 || h <= 0) return '';
  const rx = Math.min(Math.max(0, rxIn), w / 2);
  const ry = Math.min(Math.max(0, ryIn || rxIn), h / 2);
  if (rx <= 0 || ry <= 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
}

function collectSvgShapes(el: QElement, styles: Map<QElement, Style>, inherited: SvgInherit, out: SvgShape[]): void {
  const tag = (el.tagName || '').toLowerCase();
  if (SVG_SKIP.has(tag)) return;
  const fill = svgPaintValue(el, styles, 'fill', inherited.fill);
  const stroke = svgPaintValue(el, styles, 'stroke', inherited.stroke);
  const swRaw = svgPaintValue(el, styles, 'stroke-width', String(inherited.strokeWidth));
  const swParsed = parseFloat(swRaw);
  const strokeWidth = Number.isFinite(swParsed) ? swParsed : inherited.strokeWidth;
  const fillRule = svgPaintValue(el, styles, 'fill-rule', inherited.fillRule);
  const opRaw = el.getAttribute('opacity');
  const opAttr = opRaw != null ? parseFloat(opRaw) : NaN;
  const opCss = parseFloat(styles.get(el)?.get('opacity') ?? '');
  const opacity = (Number.isFinite(opCss) ? opCss : 1) * (Number.isFinite(opAttr) ? opAttr : 1) * inherited.opacity;
  const cur: SvgInherit = { fill, stroke, strokeWidth, fillRule, opacity };
  const num = (name: string, def = 0): number => {
    const v = parseFloat(el.getAttribute(name) ?? '');
    return Number.isFinite(v) ? v : def;
  };
  let d = '';
  if (tag === 'path') {
    d = el.getAttribute('d') ?? '';
  } else if (tag === 'rect') {
    d = roundedRectD(num('x'), num('y'), num('width'), num('height'), num('rx'), num('ry'));
  } else if (tag === 'circle') {
    const cx = num('cx'), cy = num('cy'), r = num('r');
    if (r > 0) d = `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;
  } else if (tag === 'ellipse') {
    const cx = num('cx'), cy = num('cy'), rx = num('rx'), ry = num('ry');
    if (rx > 0 && ry > 0) d = `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
  } else if (tag === 'line') {
    d = `M${num('x1')} ${num('y1')}L${num('x2')} ${num('y2')}`;
  } else if (tag === 'polygon' || tag === 'polyline') {
    const pts = svgNumbers(el.getAttribute('points'));
    if (pts.length >= 4) {
      d = `M${pts[0]} ${pts[1]}`;
      for (let i = 2; i + 1 < pts.length; i += 2) d += `L${pts[i]} ${pts[i + 1]}`;
      if (tag === 'polygon') d += 'Z';
    }
  }
  if (d && d.trim()) {
    out.push({ d: d.trim(), fill, stroke, strokeWidth, fillRule, opacity });
  }
  for (const child of el.children) collectSvgShapes(child, styles, cur, out);
}

function parseSvg(el: QElement, styles: Map<QElement, Style>): SvgData {
  const vb = svgNumbers(el.getAttribute('viewBox'));
  const wAttr = parseFloat(el.getAttribute('width') ?? '');
  const hAttr = parseFloat(el.getAttribute('height') ?? '');
  let viewBox: [number, number, number, number];
  if (vb.length >= 4 && vb[2] > 0 && vb[3] > 0) viewBox = [vb[0], vb[1], vb[2], vb[3]];
  else viewBox = [0, 0, Number.isFinite(wAttr) && wAttr > 0 ? wAttr : 16, Number.isFinite(hAttr) && hAttr > 0 ? hAttr : 16];
  const root: SvgInherit = {
    fill: svgPaintValue(el, styles, 'fill', 'black'),
    stroke: svgPaintValue(el, styles, 'stroke', 'none'),
    strokeWidth: (() => { const v = parseFloat(svgPaintValue(el, styles, 'stroke-width', '1')); return Number.isFinite(v) ? v : 1; })(),
    fillRule: svgPaintValue(el, styles, 'fill-rule', 'nonzero'),
    opacity: 1,
  };
  const shapes: SvgShape[] = [];
  for (const child of el.children) collectSvgShapes(child, styles, root, shapes);
  return { viewBox, shapes };
}

export function replacedInfoFor(el: QElement): Box['replaced'] | null {
  switch (el.tagName) {
    case 'img':
      return {
        kind: 'image',
        src: el.getAttribute('src') ?? el.getAttribute('data-src') ?? el.getAttribute('data-original') ?? '',
        alt: el.getAttribute('alt') ?? '',
      };
    case 'input': {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      return {
        kind: 'input',
        controlType: type,
        value: el.getAttribute('value') ?? '',
        placeholder: el.getAttribute('placeholder') ?? '',
        checked: el.hasAttribute('checked'),
        disabled: el.hasAttribute('disabled'),
      };
    }
    case 'textarea':
      return { kind: 'textarea', value: el.textContent, placeholder: el.getAttribute('placeholder') ?? '', disabled: el.hasAttribute('disabled') };
    case 'select': {
      const options = el.querySelectorAll('option');
      const selected = options.find((o) => o.hasAttribute('selected')) ?? options[0];
      return { kind: 'select', value: selected ? selected.textContent.trim() : '', disabled: el.hasAttribute('disabled') };
    }
    case 'button':
      return { kind: 'button', disabled: el.hasAttribute('disabled') };
    case 'svg':
      return { kind: 'image', src: '', alt: '' };
    case 'canvas':
    case 'video':
    case 'audio':
    case 'iframe':
      return { kind: 'image', src: el.getAttribute('src') ?? '', alt: el.getAttribute('alt') ?? el.tagName };
    default:
      return null;
  }
}

function transformText(text: string, style: Style): string {
  const t = style.get('text-transform');
  if (t === 'uppercase') return text.toUpperCase();
  if (t === 'lowercase') return text.toLowerCase();
  if (t === 'capitalize') return text.replace(/(^|\s)(\S)/g, (_m, a: string, b: string) => a + b.toUpperCase());
  return text;
}

export function whiteSpaceMode(style: Style): 'normal' | 'nowrap' | 'pre' | 'pre-wrap' {
  const ws = style.get('white-space');
  if (ws === 'pre') return 'pre';
  if (ws === 'pre-wrap' || ws === 'break-spaces') return 'pre-wrap';
  if (ws === 'nowrap') return 'nowrap';
  return 'normal';
}

function collapseText(text: string, mode: string): string {
  if (mode === 'pre' || mode === 'pre-wrap') return text.replace(/\r\n?/g, '\n');
  return text.replace(/[\t\n\f\r ]+/g, ' ');
}

export function makeBox(type: Box['type'], style: Style, element: QElement | null = null): Box {
  const posRaw = style.get('position');
  const position = posRaw === 'relative' || posRaw === 'absolute' || posRaw === 'fixed' ? posRaw : 'static';
  const z = style.get('z-index');
  return {
    type,
    display: style.get('display') || 'inline',
    element,
    style,
    children: [],
    lines: [],
    parent: null,
    x: 0, y: 0, width: 0, height: 0,
    cx: 0, cy: 0, cw: 0, ch: 0,
    margin: makeEdge(), border: makeEdge(), padding: makeEdge(),
    marginAuto: { top: false, right: false, bottom: false, left: false },
    position,
    zIndex: z !== 'auto' && /^[+-]?\d+$/.test(z) ? parseInt(z, 10) : null,
  };
}

const BLOCK_LEVEL_DISPLAYS = new Set(['block', 'flex', 'grid', 'table', 'list-item', 'flow-root']);

function hasBlockLevelChild(el: QElement, styles: Map<QElement, Style>, depth = 0): boolean {
  if (depth > 4) return false;
  for (const child of el.children) {
    const s = styles.get(child);
    if (!s) continue;
    const d = s.get('display');
    if (d === 'none') continue;
    if (BLOCK_LEVEL_DISPLAYS.has(d)) return true;
    if (d === 'contents' && hasBlockLevelChild(child, styles, depth + 1)) return true;
  }
  return false;
}

function addElementChildren(el: QElement, parentBox: Box, styles: Map<QElement, Style>): void {
  const style = styles.get(el);
  if (!style) return;
  const mode = whiteSpaceMode(style);
  const parentDisplay = style.get('display') || '';
  const isFlexOrGrid = parentDisplay === 'flex' || parentDisplay === 'inline-flex' || parentDisplay === 'grid' || parentDisplay === 'inline-grid';
  for (const child of el.childNodes) {
    if (child.nodeType === TEXT_NODE) {
      let text = (child as unknown as { data: string }).data;
      text = transformText(collapseText(text, mode), style);
      if (text === '') continue;
      if (isFlexOrGrid && !text.trim()) continue;
      const textBox = makeBox('text', style, el);
      textBox.text = text;
      textBox.display = 'inline';
      // Anonymous text boxes never carry positioning; that belongs to elements.
      textBox.position = 'static';
      if (isFlexOrGrid) {
        // Direct text in a flex/grid container becomes an anonymous block item.
        const anonStyle = new Style({
          ...style.values,
          display: 'block',
          position: 'static',
          float: 'none',
          width: 'auto',
          height: 'auto',
          'min-width': 'auto',
          'max-width': 'none',
          margin: '0',
          'margin-top': '0', 'margin-right': '0', 'margin-bottom': '0', 'margin-left': '0',
          padding: '0',
          'padding-top': '0', 'padding-right': '0', 'padding-bottom': '0', 'padding-left': '0',
          'border-top-width': '0', 'border-right-width': '0', 'border-bottom-width': '0', 'border-left-width': '0',
          'border-top-style': 'none', 'border-right-style': 'none', 'border-bottom-style': 'none', 'border-left-style': 'none',
          'flex-grow': '0', 'flex-shrink': '1', 'flex-basis': 'auto',
        }, style.custom);
        const anon = makeBox('block', anonStyle, null);
        anon.display = 'block';
        anon.position = 'static';
        anon.parent = parentBox;
        textBox.parent = anon;
        anon.children.push(textBox);
        parentBox.children.push(anon);
      } else {
        textBox.parent = parentBox;
        parentBox.children.push(textBox);
      }
    } else if (child.nodeType === ELEMENT_NODE) {
      const childBox = buildBoxForElement(child as QElement, styles, parentBox);
      if (childBox) {
        childBox.parent = parentBox;
        parentBox.children.push(childBox);
      }
    }
  }
}

/**
 * Build a box tree for an element. `styles` holds the computed style of every element.
 * Returns null when the element is not rendered.
 */
export function buildBoxForElement(el: QElement, styles: Map<QElement, Style>, parent: Box | null): Box | null {
  if (SKIP_TAGS.has(el.tagName)) return null;
  if (el.tagName === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') return null;
  const style = styles.get(el);
  if (!style) return null;
  const display = style.get('display');
  if (display === 'none') return null;
  const replaced = replacedInfoFor(el);
  if (replaced && el.tagName === 'svg') replaced.svg = parseSvg(el, styles);
  if (replaced && replaced.kind === 'input' && replaced.placeholder && el.getAttribute('id')) {
    const id = el.getAttribute('id');
    const doc = el.ownerDocument;
    if (doc) {
      for (const label of doc.querySelectorAll('label[for]')) {
        if (label.getAttribute('for') !== id) continue;
        const ls = styles.get(label);
        const pos = ls?.get('position') || '';
        if ((pos === 'absolute' || pos === 'fixed') && label.textContent.trim()) {
          replaced.hidePlaceholder = true;
          break;
        }
      }
    }
  }
  let type: Box['type'];
  if (el.tagName === 'br') type = 'break';
  else if (replaced) type = 'atomic';
  else if (display === 'inline-block' || display === 'inline-flex' || display === 'inline-table' || display === 'inline-grid') type = 'atomic';
  else if (display === 'inline' || display === 'contents') type = 'inline';
  else type = 'block';

  // Unknown elements (for example custom elements) default to display:inline in the UA sheet.
  // When they wrap block content, blockify them so their children are laid out as blocks
  // instead of being flattened into the parent's inline run.
  if (type === 'inline' && hasBlockLevelChild(el, styles)) {
    type = 'block';
  }

  const box = makeBox(type, style, el);
  box.display = type === 'block' && display === 'inline' ? 'block' : display;
  if (replaced) box.replaced = replaced;
  box.parent = parent;
  if (type === 'break') {
    box.display = 'inline';
    return box;
  }
  // Replaced elements (images, inputs) have no children; inline-block-like
  // containers (inline-block, inline-flex, button) lay out their content normally.
  if (type === 'atomic' && replaced && replaced.kind !== 'button') return box;

  addElementChildren(el, box, styles);
  return box;
}

/** Build the full box tree for a document. */
export function buildBoxTree(doc: QDocument, styles: Map<QElement, Style>): Box | null {
  const rootEl = doc.documentElement;
  if (!rootEl) return null;
  const rootStyle = styles.get(rootEl);
  if (!rootStyle) return null;
  if (rootStyle.get('display') === 'none') return null;
  const root = makeBox('block', rootStyle, rootEl);
  root.display = rootStyle.get('display');
  addElementChildren(rootEl, root, styles);
  return root;
}
