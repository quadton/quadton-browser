// Hit testing and find-in-page over a layout result.

import { QElement } from '../dom';
import { Box, LayoutResult } from '../layout/types';

function isInlineAncestor(box: Box | null): boolean {
  let b = box;
  while (b) {
    if (b.type === 'inline') return true;
    b = b.parent;
  }
  return false;
}

/** Return the deepest element at page coordinates (x, y). */
export function hitTest(layout: LayoutResult, x: number, y: number): QElement | null {
  let found: QElement | null = null;

  const contains = (b: Box): boolean => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;

  const walk = (box: Box): void => {
    if (box.position === 'absolute' || box.position === 'fixed') return;
    if (box.type === 'block' && contains(box) && box.element) found = box.element;
    for (const line of box.lines) {
      for (const rect of line.inlineRects) {
        if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height && rect.element) {
          found = rect.element;
        }
      }
      for (const f of line.fragments) {
        if (x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height) {
          const el = f.element ?? f.box.element;
          if (el) {
            found = el;
            // Prefer the innermost inline element around this text.
            const inline = f.box.type === 'inline' ? f.box : null;
            if (inline?.element) found = inline.element;
          }
        }
      }
    }
    for (const child of box.children) {
      if (child.position === 'absolute' || child.position === 'fixed') continue;
      if (child.type === 'inline') {
        walk(child);
      } else if (child.type === 'atomic' && contains(child)) {
        found = child.element ?? found;
      } else if (child.type === 'block') {
        walk(child);
      }
    }
  };

  walk(layout.root);
  // Positioned boxes paint (and hit) above in-flow content.
  for (const p of layout.positioned) {
    if (p.position === 'fixed') continue;
    if (contains(p)) {
      // Hit inside the positioned subtree, including its own children.
      const inner = hitWithin(p, x, y);
      if (inner) found = inner;
    }
  }
  return found;
}

function hitWithin(box: Box, x: number, y: number): QElement | null {
  if (!(x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height)) {
    // Children may overflow the parent.
    let result: QElement | null = null;
    for (const child of box.children) {
      const hit = hitWithin(child, x, y);
      if (hit) result = hit;
    }
    return result;
  }
  let found: QElement | null = box.element;
  for (const line of box.lines) {
    for (const f of line.fragments) {
      if (x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height) {
        found = f.element ?? f.box.element ?? found;
      }
    }
  }
  for (const child of box.children) {
    if (child.position === 'absolute' || child.position === 'fixed') continue;
    const hit = hitWithin(child, x, y);
    if (hit) found = hit;
  }
  return found;
}

export interface FindMatch {
  index: number;
  box: Box;
  element: QElement | null;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

/** Find text occurrences across laid-out text fragments. */
export function findInLayout(layout: LayoutResult, query: string, caseSensitive = false): FindMatch[] {
  const q = caseSensitive ? query : query.toLowerCase();
  if (!q) return [];
  const matches: FindMatch[] = [];
  const visit = (box: Box): void => {
    for (const line of box.lines) {
      for (const f of line.fragments) {
        const hay = caseSensitive ? f.text : f.text.toLowerCase();
        let from = 0;
        for (;;) {
          const idx = hay.indexOf(q, from);
          if (idx === -1) break;
          const charW = f.text.length > 0 ? f.width / f.text.length : 0;
          matches.push({
            index: matches.length,
            box,
            element: f.element ?? f.box.element,
            x: f.x + idx * charW,
            y: f.y,
            width: q.length * charW,
            height: f.height,
            text: f.text.slice(idx, idx + q.length),
          });
          from = idx + Math.max(1, q.length);
        }
      }
    }
    for (const child of box.children) {
      if (child.position === 'absolute' || child.position === 'fixed') continue;
      visit(child);
    }
  };
  visit(layout.root);
  for (const p of layout.positioned) {
    if (p.parent && p.parent !== layout.root) {
      // Positioned boxes are part of the page flow for find purposes.
    }
    visit(p);
  }
  return matches;
}

/** All visible text lines with element references (used by reader mode/tests). */
export function layoutText(layout: LayoutResult): string {
  const out: string[] = [];
  const visit = (box: Box): void => {
    for (const line of box.lines) {
      let lineText = '';
      for (const f of line.fragments) lineText += f.text;
      if (lineText.trim()) out.push(lineText);
    }
    for (const child of box.children) visit(child);
  };
  visit(layout.root);
  return out.join('\n');
}

void isInlineAncestor;
