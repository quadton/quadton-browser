// @quadton/engine public API. Pure TypeScript, no DOM/browser dependencies.

export * from './dom';
export * from './entities';
export * from './html/tokenizer';
export * from './html/parser';
export * from './css/tokenizer';
export * from './css/values';
export * from './css/properties';
export * from './css/selectors';
export * from './css/parser';
export * from './css/cascade';
export * from './layout/types';
export * from './layout/build';
export * from './layout/layout';
export * from './paint/paint';
export * from './paint/hit';
export * from './reader';
export * from './session';

import { RenderSession, RenderOutput, RenderOptions } from './session';
import { QDocument } from './dom';
import { LayoutResult, ImageResource, LayoutOptions } from './layout/types';
import { PaintCommand, PaintOptions } from './paint/paint';
import { computeStyleTree, Style, StyleOptions } from './css/cascade';
import { parseHTML } from './html/parser';
import { layoutDocument } from './layout/layout';
import { paintLayout } from './paint/paint';

export interface QuickRenderOptions extends RenderOptions {}

/**
 * Convenience pipeline for hosts that only need layout + paint commands:
 * parse HTML, compute styles, lay out and paint in one synchronous call.
 */
export function renderToCommands(html: string, options: RenderOptions, paintOpts: PaintOptions = {}): { layout: LayoutResult; commands: PaintCommand[]; document: QDocument } {
  const session = new RenderSession(options);
  session.push(html);
  session.finish();
  const out: RenderOutput = session.render(paintOpts);
  return { layout: out.layout, commands: out.commands, document: out.document };
}

/** Layout an existing parsed document (used by tests and hosts with custom pipelines). */
export function layoutHTML(html: string, options: RenderOptions): { document: QDocument; styles: Map<import('./dom').QElement, Style>; layout: LayoutResult } {
  const document = parseHTML(html);
  const styleOpts: StyleOptions = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    prefersColorScheme: options.prefersColorScheme,
    stylesheets: options.stylesheets,
    baseUrl: options.baseUrl,
    extraCss: options.extraCss,
    uaStylesheet: options.uaStylesheet,
  };
  const styles = computeStyleTree(document, styleOpts);
  const layoutOpts: LayoutOptions = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    measureText: options.measureText,
    images: options.images as Record<string, ImageResource> | undefined,
  };
  const layout = layoutDocument(document, styles, layoutOpts);
  return { document, styles, layout };
}

export function paintOnly(layout: LayoutResult, opts: PaintOptions = {}): PaintCommand[] {
  return paintLayout(layout, opts);
}

export const ENGINE_VERSION = '1.0.0-alpha.1';
