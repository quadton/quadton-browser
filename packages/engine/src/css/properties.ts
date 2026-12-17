// Shorthand expansion and property metadata.

import { parseColor } from './values';

export interface ExpandedDeclaration {
  property: string;
  value: string;
}

/** Split a CSS value into top-level whitespace-separated components. */
export function splitValues(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      cur += ch;
      if (ch === quote && raw[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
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

const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
const BORDER_WIDTH_KEYWORDS: Record<string, string> = { thin: '1px', medium: '3px', thick: '5px' };
const GLOBAL_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert']);

function boxSides(prop: string, values: string[]): ExpandedDeclaration[] | null {
  if (values.length < 1 || values.length > 4) return null;
  const [t, r = t, b = t, l = r] = values.length === 3 ? [values[0], values[1], values[2], values[1]] : values;
  return [
    { property: `${prop}-top`, value: t },
    { property: `${prop}-right`, value: r },
    { property: `${prop}-bottom`, value: b },
    { property: `${prop}-left`, value: l },
  ];
}

function parseBorderShorthand(side: string, values: string[]): ExpandedDeclaration[] | null {
  let width = 'medium';
  let style = 'none';
  let color = 'currentcolor';
  let widths = 0;
  let styles = 0;
  let colors = 0;
  for (const v of values) {
    const lower = v.toLowerCase();
    if (BORDER_STYLES.has(lower)) {
      style = lower;
      styles++;
    } else if (lower in BORDER_WIDTH_KEYWORDS) {
      width = BORDER_WIDTH_KEYWORDS[lower];
      widths++;
    } else if (/^[+-]?[\d.]+(px|em|rem|pt|%|vw|vh)?$/.test(lower) && lower !== '') {
      width = lower;
      widths++;
    } else if (parseColor(v)) {
      color = v;
      colors++;
    } else if (lower === 'currentcolor') {
      color = v;
      colors++;
    } else {
      return null;
    }
  }
  if (widths > 1 || styles > 1 || colors > 1) return null;
  const target = side ? [side] : ['top', 'right', 'bottom', 'left'];
  const out: ExpandedDeclaration[] = [];
  for (const s of target) {
    out.push({ property: `border-${s}-width`, value: width });
    out.push({ property: `border-${s}-style`, value: style });
    out.push({ property: `border-${s}-color`, value: color });
  }
  return out;
}

function expandBackground(values: string[]): ExpandedDeclaration[] {
  const out: ExpandedDeclaration[] = [
    { property: 'background-color', value: 'transparent' },
    { property: 'background-image', value: 'none' },
    { property: 'background-repeat', value: 'repeat' },
    { property: 'background-position', value: '0% 0%' },
  ];
  let colorSeen = false;
  let imageSeen = false;
  let posParts: string[] = [];
  const positions = new Set(['left', 'right', 'top', 'bottom', 'center']);
  for (const v of values) {
    const lower = v.toLowerCase();
    if (lower === 'none') {
      out[1] = { property: 'background-image', value: 'none' };
      imageSeen = true;
    } else if (lower.startsWith('url(')) {
      if (!imageSeen) out[1] = { property: 'background-image', value: v };
      imageSeen = true;
    } else if (lower.includes('gradient(')) {
      if (!imageSeen) out[1] = { property: 'background-image', value: v };
      imageSeen = true;
    } else if (['repeat', 'repeat-x', 'repeat-y', 'no-repeat'].includes(lower)) {
      out[2] = { property: 'background-repeat', value: lower };
    } else if (positions.has(lower) || /^[+-]?[\d.]+(%|px|em|rem|vw|vh)?$/.test(lower)) {
      // A bare number is not a position in the shorthand but is harmless here.
      if (posParts.length < 2) posParts.push(lower);
    } else if (lower === 'scroll' || lower === 'fixed' || lower === 'local' || lower === 'border-box' || lower === 'padding-box' || lower === 'content-box' || lower === 'cover' || lower === 'contain') {
      // Accepted and ignored in v1.
    } else if (!colorSeen && parseColor(v)) {
      out[0] = { property: 'background-color', value: v };
      colorSeen = true;
    }
  }
  if (posParts.length === 1) posParts.push(posParts[0] === 'top' || posParts[0] === 'bottom' ? 'center' : 'center');
  if (posParts.length === 2) {
    if (posParts[0] === 'top' || posParts[0] === 'bottom') posParts = [posParts[1], posParts[0]];
    if (posParts[1] === 'left' || posParts[1] === 'right') posParts = [posParts[1], posParts[0]];
    out[3] = { property: 'background-position', value: `${posParts[0]} ${posParts[1]}` };
  }
  return out;
}

function expandFont(values: string[]): ExpandedDeclaration[] {
  // [style] [variant] [weight] size[/line-height] family
  let style = 'normal';
  let variant = 'normal';
  let weight = 'normal';
  let size = '';
  let lineHeight = 'normal';
  let family = '';
  const sizeKeywords = new Set(['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'smaller', 'larger']);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const lower = v.toLowerCase();
    if (lower === 'italic' || lower === 'oblique') {
      style = lower;
      continue;
    }
    if (lower === 'small-caps') {
      variant = lower;
      continue;
    }
    if (lower === 'bold' || lower === 'bolder' || lower === 'lighter' || /^[1-9]00$/.test(lower)) {
      weight = lower;
      continue;
    }
    const sizePart = lower.split('/')[0];
    const isSize = sizeKeywords.has(sizePart) || /^[\d.]+(px|pt|em|rem|%|vw|vh|ex|ch)$/.test(sizePart) || sizePart.startsWith('calc(');
    if (isSize) {
      // Rejoin a calc(...) that may have been split at spaces.
      let candidate = v;
      let next = i + 1;
      while (candidate.includes('(') && (candidate.match(/\(/g)?.length ?? 0) > (candidate.match(/\)/g)?.length ?? 0) && next < values.length) {
        candidate += ' ' + values[next++];
      }
      const slash = candidate.lastIndexOf('/');
      if (slash > 0 && !candidate.slice(slash + 1).startsWith(')')) {
        size = candidate.slice(0, slash);
        lineHeight = candidate.slice(slash + 1);
      } else {
        size = candidate;
      }
      family = values.slice(next).join(' ');
      break;
    }
  }
  if (!size) {
    // Invalid font shorthand: ignore it entirely.
    return [];
  }
  return [
    { property: 'font-style', value: style },
    { property: 'font-variant', value: variant },
    { property: 'font-weight', value: weight },
    { property: 'font-size', value: size },
    { property: 'line-height', value: lineHeight },
    { property: 'font-family', value: family || 'sans-serif' },
  ];
}

function expandFlex(values: string[]): ExpandedDeclaration[] {
  if (values.length === 1) {
    const v = values[0].toLowerCase();
    if (v === 'none') return [{ property: 'flex-grow', value: '0' }, { property: 'flex-shrink', value: '0' }, { property: 'flex-basis', value: 'auto' }];
    if (v === 'auto') return [{ property: 'flex-grow', value: '1' }, { property: 'flex-shrink', value: '1' }, { property: 'flex-basis', value: 'auto' }];
    if (v === 'initial') return [{ property: 'flex-grow', value: '0' }, { property: 'flex-shrink', value: '1' }, { property: 'flex-basis', value: 'auto' }];
    if (/^[\d.]+$/.test(v)) return [{ property: 'flex-grow', value: v }, { property: 'flex-shrink', value: '1' }, { property: 'flex-basis', value: '0%' }];
    return [{ property: 'flex-grow', value: '1' }, { property: 'flex-shrink', value: '1' }, { property: 'flex-basis', value: values[0] }];
  }
  if (values.length === 2) {
    if (/^[\d.]+$/.test(values[0]) && /^[\d.]+$/.test(values[1])) {
      return [{ property: 'flex-grow', value: values[0] }, { property: 'flex-shrink', value: values[1] }, { property: 'flex-basis', value: '0%' }];
    }
    return [{ property: 'flex-grow', value: values[0] }, { property: 'flex-shrink', value: '1' }, { property: 'flex-basis', value: values[1] }];
  }
  if (values.length === 3) {
    return [{ property: 'flex-grow', value: values[0] }, { property: 'flex-shrink', value: values[1] }, { property: 'flex-basis', value: values[2] }];
  }
  return [];
}

/**
 * Expand a declaration into longhand property/value pairs.
 * Unknown properties pass through unchanged.
 */
export function expandDeclaration(propertyRaw: string, valueRaw: string): ExpandedDeclaration[] {
  const trimmedProp = propertyRaw.trim();
  const value = valueRaw.trim();
  if (!trimmedProp || value === '') return [];
  // Custom property names are case-sensitive.
  if (trimmedProp.startsWith('--')) return [{ property: trimmedProp, value }];
  const property = trimmedProp.toLowerCase();
  const lower = value.toLowerCase();
  if (GLOBAL_KEYWORDS.has(lower)) {
    // Global keywords on shorthands apply to every longhand.
    const affected = SHORTHAND_LONGHANDS[property];
    if (affected) return affected.map((p) => ({ property: p, value: lower }));
    return [{ property, value: lower }];
  }
  const values = splitValues(value);
  switch (property) {
    case 'margin':
    case 'padding': {
      const r = boxSides(property, values);
      return r ?? [{ property, value }];
    }
    case 'inset': {
      const r = boxSides('', values);
      if (!r) return [];
      const names = ['top', 'right', 'bottom', 'left'];
      return r.map((d, i) => ({ property: names[i], value: d.value }));
    }
    case 'border-width':
    case 'border-style':
    case 'border-color': {
      const suffix = property.split('-')[1];
      const r = boxSides('', values);
      if (!r) return [];
      const names = ['top', 'right', 'bottom', 'left'];
      return r.map((d, i) => ({ property: `border-${names[i]}-${suffix}`, value: d.value }));
    }
    case 'border': {
      const r = parseBorderShorthand('', values);
      return r ?? [{ property, value }];
    }
    case 'border-top':
    case 'border-right':
    case 'border-bottom':
    case 'border-left': {
      const side = property.split('-')[1];
      const r = parseBorderShorthand(side, values);
      return r ?? [{ property, value }];
    }
    case 'border-radius': {
      // Elliptical radii use '/'; v1 keeps the horizontal radii only.
      const horizontal = splitValues(value.split('/')[0]);
      if (horizontal.length < 1 || horizontal.length > 4) return [];
      const [tl, tr = tl, br = tl, bl = tr] = horizontal.length === 3 ? [horizontal[0], horizontal[1], horizontal[2], horizontal[1]] : horizontal;
      return [
        { property: 'border-top-left-radius', value: tl },
        { property: 'border-top-right-radius', value: tr },
        { property: 'border-bottom-right-radius', value: br },
        { property: 'border-bottom-left-radius', value: bl },
      ];
    }
    case 'background':
      return expandBackground(values);
    case 'background-position': {
      if (values.length === 1) {
        const v = values[0];
        return [{ property, value: v === 'top' || v === 'bottom' ? `center ${v}` : `${v} center` }];
      }
      return [{ property, value: values.slice(0, 2).join(' ') }];
    }
    case 'font':
      return expandFont(values);
    case 'flex':
      return expandFlex(values);
    case 'flex-flow': {
      const out: ExpandedDeclaration[] = [];
      for (const v of values) {
        const lowerV = v.toLowerCase();
        if (['row', 'row-reverse', 'column', 'column-reverse'].includes(lowerV)) out.push({ property: 'flex-direction', value: lowerV });
        else if (['nowrap', 'wrap', 'wrap-reverse'].includes(lowerV)) out.push({ property: 'flex-wrap', value: lowerV });
      }
      return out;
    }
    case 'gap':
    case 'grid-gap': {
      if (values.length === 1) return [{ property: 'row-gap', value: values[0] }, { property: 'column-gap', value: values[0] }];
      if (values.length === 2) return [{ property: 'row-gap', value: values[0] }, { property: 'column-gap', value: values[1] }];
      return [];
    }
    case 'grid-template': {
      // Only grid-template-columns is used by the engine; keep it when given.
      return [{ property: 'grid-template-columns', value: values[0] ?? 'none' }];
    }
    case 'grid-column':
    case 'grid-row': {
      return [{ property, value: values.join(' ') }];
    }
    case 'overflow': {
      const [x, y = x] = values;
      return [{ property: 'overflow-x', value: x }, { property: 'overflow-y', value: y }];
    }
    case 'list-style': {
      const out: ExpandedDeclaration[] = [
        { property: 'list-style-type', value: 'disc' },
        { property: 'list-style-position', value: 'outside' },
        { property: 'list-style-image', value: 'none' },
      ];
      for (const v of values) {
        const lv = v.toLowerCase();
        if (lv === 'inside' || lv === 'outside') out[1] = { property: 'list-style-position', value: lv };
        else if (lv === 'none') {
          if (out[0].value === 'disc') out[0] = { property: 'list-style-type', value: 'none' };
          else out[2] = { property: 'list-style-image', value: 'none' };
        } else if (lv.startsWith('url(')) out[2] = { property: 'list-style-image', value: v };
        else out[0] = { property: 'list-style-type', value: lv };
      }
      return out;
    }
    case 'text-decoration': {
      const out: ExpandedDeclaration[] = [
        { property: 'text-decoration-line', value: 'none' },
        { property: 'text-decoration-color', value: 'currentcolor' },
      ];
      for (const v of values) {
        const lv = v.toLowerCase();
        if (['none', 'underline', 'overline', 'line-through'].includes(lv)) out[0] = { property: 'text-decoration-line', value: lv };
        else if (lv === 'currentcolor' || parseColor(v)) out[1] = { property: 'text-decoration-color', value: v };
      }
      return out;
    }
    case 'outline': {
      const r = parseBorderShorthand('', values);
      if (!r) return [];
      return r.filter((d) => d.property.startsWith('border-top-')).map((d) => ({ property: d.property.replace('border-top-', 'outline-'), value: d.value }));
    }
    case 'place-items': {
      const [align, justify = align] = values;
      return [{ property: 'align-items', value: align }, { property: 'justify-items', value: justify }];
    }
    case 'place-content': {
      const [align, justify = align] = values;
      return [{ property: 'align-content', value: align }, { property: 'justify-content', value: justify }];
    }
    case 'border-collapse':
      return [{ property: 'border-collapse', value: lower }];
    default:
      return [{ property, value }];
  }
}

export const SHORTHAND_LONGHANDS: Record<string, string[]> = {
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
  'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
  'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  border: ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  background: ['background-color', 'background-image', 'background-repeat', 'background-position'],
  font: ['font-style', 'font-variant', 'font-weight', 'font-size', 'line-height', 'font-family'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  gap: ['row-gap', 'column-gap'],
  'grid-gap': ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  'list-style': ['list-style-type', 'list-style-position', 'list-style-image'],
  'text-decoration': ['text-decoration-line', 'text-decoration-color'],
  inset: ['top', 'right', 'bottom', 'left'],
};

/** Properties that inherit by default. */
export const INHERITED_PROPERTIES = new Set([
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'line-height',
  'text-align', 'text-indent', 'text-transform', 'text-shadow', 'letter-spacing', 'word-spacing',
  'white-space', 'word-break', 'overflow-wrap', 'direction', 'visibility', 'list-style-type',
  'list-style-position', 'list-style-image', 'border-collapse', 'border-spacing', 'caption-side',
  'quotes', 'cursor', 'pointer-events', 'tab-size', 'hyphens',
]);

/** Initial values for longhand properties used by the engine. */
export const INITIAL_VALUES: Record<string, string> = {
  display: 'inline',
  position: 'static',
  float: 'none',
  clear: 'none',
  'box-sizing': 'content-box',
  width: 'auto',
  height: 'auto',
  'min-width': 'auto',
  'min-height': 'auto',
  'max-width': 'none',
  'max-height': 'none',
  top: 'auto', right: 'auto', bottom: 'auto', left: 'auto',
  'z-index': 'auto',
  margin: '0',
  'margin-top': '0', 'margin-right': '0', 'margin-bottom': '0', 'margin-left': '0',
  padding: '0',
  'padding-top': '0', 'padding-right': '0', 'padding-bottom': '0', 'padding-left': '0',
  'border-top-width': 'medium', 'border-right-width': 'medium', 'border-bottom-width': 'medium', 'border-left-width': 'medium',
  'border-top-style': 'none', 'border-right-style': 'none', 'border-bottom-style': 'none', 'border-left-style': 'none',
  'border-top-color': 'currentcolor', 'border-right-color': 'currentcolor', 'border-bottom-color': 'currentcolor', 'border-left-color': 'currentcolor',
  'border-top-left-radius': '0', 'border-top-right-radius': '0', 'border-bottom-right-radius': '0', 'border-bottom-left-radius': '0',
  'outline-width': 'medium', 'outline-style': 'none', 'outline-color': 'currentcolor',
  'background-color': 'transparent',
  'background-image': 'none',
  'background-repeat': 'repeat',
  'background-position': '0% 0%',
  color: 'rgb(0, 0, 0)',
  'font-family': 'sans-serif',
  'font-size': '16px',
  'font-weight': '400',
  'font-style': 'normal',
  'font-variant': 'normal',
  'line-height': 'normal',
  'text-align': 'left',
  'text-decoration-line': 'none',
  'text-decoration-color': 'currentcolor',
  'text-indent': '0',
  'text-transform': 'none',
  'letter-spacing': 'normal',
  'word-spacing': 'normal',
  'white-space': 'normal',
  'word-break': 'normal',
  'overflow-wrap': 'normal',
  'vertical-align': 'baseline',
  overflow: 'visible',
  'overflow-x': 'visible',
  'overflow-y': 'visible',
  visibility: 'visible',
  opacity: '1',
  'z-index-auto': 'auto',
  // Flex
  'flex-direction': 'row',
  'flex-wrap': 'nowrap',
  'justify-content': 'flex-start',
  'align-items': 'stretch',
  'align-content': 'stretch',
  'align-self': 'auto',
  'justify-items': 'stretch',
  'flex-grow': '0',
  'flex-shrink': '1',
  'flex-basis': 'auto',
  order: '0',
  'row-gap': '0',
  'column-gap': '0',
  // Lists
  'list-style-type': 'disc',
  'list-style-position': 'outside',
  'list-style-image': 'none',
  // Grid
  'grid-template-columns': 'none',
  'grid-template-rows': 'none',
  'grid-auto-flow': 'row',
  'grid-auto-rows': 'auto',
  'grid-auto-columns': 'auto',
  'grid-column': 'auto',
  'grid-row': 'auto',
  // Tables
  'border-collapse': 'separate',
  'border-spacing': '0',
  'caption-side': 'top',
  'table-layout': 'auto',
  'outline-offset': '0',
  'text-overflow': 'clip',
  // Misc
  cursor: 'auto',
  content: 'normal',
  'pointer-events': 'auto',
  'box-shadow': 'none',
  'text-shadow': 'none',
  'object-fit': 'fill',
  direction: 'ltr',
};

/** Properties stored in the computed style. Everything else is ignored. */
export const KNOWN_PROPERTIES = new Set(Object.keys(INITIAL_VALUES).filter((k) => k !== 'z-index-auto' && k !== 'margin' && k !== 'padding' && k !== 'overflow'));
