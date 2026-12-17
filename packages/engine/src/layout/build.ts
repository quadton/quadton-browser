// Build the box tree from a styled DOM.

import { ELEMENT_NODE, QDocument, QElement, TEXT_NODE } from '../dom';
import { Style } from '../css/cascade';
import { Box, makeEdge } from './types';

// Scripts never run, so <noscript> fallbacks are the closest thing to page content.
const SKIP_TAGS = new Set(['head', 'title', 'meta', 'link', 'style', 'script', 'template', 'base']);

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
  for (const child of el.childNodes) {
    if (child.nodeType === TEXT_NODE) {
      let text = (child as unknown as { data: string }).data;
      text = transformText(collapseText(text, mode), style);
      if (text === '') continue;
      const textBox = makeBox('text', style, el);
      textBox.text = text;
      textBox.display = 'inline';
      // Anonymous text boxes never carry positioning; that belongs to elements.
      textBox.position = 'static';
      textBox.parent = parentBox;
      parentBox.children.push(textBox);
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
  const style = styles.get(el);
  if (!style) return null;
  const display = style.get('display');
  if (display === 'none') return null;
  const replaced = replacedInfoFor(el);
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
