//! Native Quadton rendering pipeline: HTML, CSS, layout, paint and pixels.
//! The native desktop shell and the WebAssembly demo call the same code.

use std::collections::BTreeMap;

use quadton_css::{compute_style_tree, Rgba, StyleOptions};
use quadton_dom::Document;
use quadton_html::parse_html;
use quadton_layout::{layout_document, BoxId, LayoutOptions, LayoutResult};
use quadton_paint::{paint_layout, PaintCommand, PaintOptions};
use quadton_render::{rasterize, RenderOptions as RasterOptions};
use quadton_text::measure;

const MAX_DIMENSION: u32 = 4096;

#[derive(Debug, Clone, Default)]
pub struct RenderOptions {
    pub extra_css: String,
    pub width: u32,
    pub height: u32,
    pub scroll_y: f64,
    pub find_query: Option<String>,
    pub active_match: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct LinkRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub href: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FindMatch {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct RenderResult {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub content_height: f64,
    pub command_count: usize,
    pub title: String,
    pub links: Vec<LinkRect>,
    pub find_count: usize,
    pub find_index: Option<usize>,
    pub find_y: Option<f64>,
}

fn clamp_size(value: u32) -> u32 {
    value.clamp(1, MAX_DIMENSION)
}

fn normalize_title(raw: String) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn layout_doc(doc: &Document, extra_css: &str, width: u32, height: u32) -> Option<LayoutResult> {
    let mut options = StyleOptions::new(width as f64, height as f64);
    if !extra_css.trim().is_empty() {
        options.extra_css.push(extra_css.to_string());
    }
    let styles = compute_style_tree(doc, &options);
    layout_document(
        doc,
        &styles,
        &LayoutOptions {
            viewport_width: width as f64,
            viewport_height: height as f64,
        },
    )
}

fn box_bounds(layout: &LayoutResult, id: BoxId, depth: usize) -> Option<(f64, f64, f64, f64)> {
    if depth > 64 {
        return None;
    }
    let node = &layout.boxes[id];
    if node.width > 0.0 && node.height > 0.0 {
        return Some((node.x, node.y, node.width, node.height));
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut include = |x: f64, y: f64, width: f64, height: f64| {
        if width <= 0.0 || height <= 0.0 {
            return;
        }
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + width);
        max_y = max_y.max(y + height);
    };
    for line in &node.lines {
        for f in &line.fragments {
            include(f.x, f.y, f.width, f.height);
        }
    }
    for child in &node.children {
        if let Some((x, y, width, height)) = box_bounds(layout, *child, depth + 1) {
            include(x, y, width, height);
        }
    }
    if min_x.is_finite() && max_x > min_x && max_y > min_y {
        Some((min_x, min_y, max_x - min_x, max_y - min_y))
    } else {
        None
    }
}

fn collect_links(doc: &Document, layout: &LayoutResult) -> Vec<LinkRect> {
    let mut bounds: BTreeMap<(usize, usize), (f64, f64, f64, f64)> = BTreeMap::new();
    let mut merge = |element: quadton_dom::NodeId, x: f64, y: f64, width: f64, height: f64| {
        if width <= 0.0 || height <= 0.0 {
            return;
        }
        let key = (element.0, 0usize);
        bounds
            .entry(key)
            .and_modify(|rect| {
                let min_x = rect.0.min(x);
                let min_y = rect.1.min(y);
                let max_x = (rect.0 + rect.2).max(x + width);
                let max_y = (rect.1 + rect.3).max(y + height);
                *rect = (min_x, min_y, max_x - min_x, max_y - min_y);
            })
            .or_insert((x, y, width, height));
    };
    for (id, node) in layout.boxes.iter().enumerate() {
        if node.tag != "a" {
            continue;
        }
        if let (Some(element), Some((x, y, width, height))) = (node.element, box_bounds(layout, id, 0)) {
            merge(element, x, y, width, height);
        }
    }
    for node in &layout.boxes {
        for line in &node.lines {
            for fragment in &line.fragments {
                if let Some(element) = fragment.anchor {
                    merge(element, fragment.x, fragment.y, fragment.width, fragment.height);
                }
            }
        }
    }
    let mut links = Vec::new();
    for ((node_id, _), (x, y, width, height)) in bounds {
        let element = quadton_dom::NodeId(node_id);
        let Some(href) = doc.get_attr(element, "href") else {
            continue;
        };
        let href = href.trim();
        if href.is_empty() || href.starts_with('#') || href.to_ascii_lowercase().starts_with("javascript:") {
            continue;
        }
        links.push(LinkRect {
            x,
            y,
            width,
            height,
            href: href.to_string(),
        });
    }
    links
}

fn find_ranges(text: &str, query: &str, lower_query: &str) -> Vec<(usize, usize)> {
    if query.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let lower = text.to_lowercase();
    if lower.len() == text.len() {
        let mut ranges = Vec::new();
        let mut cursor = 0usize;
        while cursor < lower.len() {
            let Some(offset) = lower[cursor..].find(lower_query) else {
                break;
            };
            let start = cursor + offset;
            let end = start + lower_query.len();
            ranges.push((start, end));
            cursor = end.max(start + 1);
        }
        return ranges;
    }
    // Fallback for text whose lowercase form changes byte length.
    text.match_indices(query)
        .map(|(start, matched)| (start, start + matched.len()))
        .collect()
}

fn collect_matches(layout: &LayoutResult, query: &str) -> Vec<FindMatch> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let lower_query = trimmed.to_lowercase();
    let mut matches = Vec::new();
    for node in &layout.boxes {
        for line in &node.lines {
            for f in &line.fragments {
                if f.text.is_empty() {
                    continue;
                }
                for (start, end) in find_ranges(&f.text, trimmed, &lower_query) {
                    if start >= end
                        || end > f.text.len()
                        || !f.text.is_char_boundary(start)
                        || !f.text.is_char_boundary(end)
                    {
                        continue;
                    }
                    let before = measure(&f.text[..start], f.font.size, f.font.bold());
                    let width = measure(&f.text[start..end], f.font.size, f.font.bold()).max(1.0);
                    matches.push(FindMatch {
                        x: f.x + before,
                        y: f.y,
                        width,
                        height: f.height.max(f.font.size * 1.1),
                    });
                }
            }
        }
    }
    matches
}

/// Render an HTML document to RGBA pixels and return page geometry, links and find state.
pub fn render_document(html: &str, options: &RenderOptions) -> Option<RenderResult> {
    let doc = parse_html(html);
    render_document_node(&doc, options)
}

/// Render an existing DOM document. Page scripts mutate this tree in place.
pub fn render_document_node(doc: &Document, options: &RenderOptions) -> Option<RenderResult> {
    let width = clamp_size(options.width);
    let height = clamp_size(options.height);
    let scroll_y = if options.scroll_y.is_finite() {
        options.scroll_y.max(0.0)
    } else {
        0.0
    };
    let layout = layout_doc(doc, &options.extra_css, width, height)?;
    let title = normalize_title(doc.title());
    let links = collect_links(doc, &layout);
    let content_height = layout.content_height.max(height as f64);

    let query = options
        .find_query
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty());
    let matches = query.map(|q| collect_matches(&layout, q)).unwrap_or_default();
    let find_count = matches.len();
    let find_index = if find_count > 0 {
        Some(options.active_match.unwrap_or(0) % find_count)
    } else {
        None
    };
    let find_y = find_index.map(|index| matches[index].y);

    let mut commands = paint_layout(&layout, &PaintOptions { scroll_y });
    for (index, m) in matches.iter().enumerate() {
        let color = if Some(index) == find_index {
            Rgba {
                r: 255,
                g: 186,
                b: 0,
                a: 0.72,
            }
        } else {
            Rgba {
                r: 255,
                g: 224,
                b: 82,
                a: 0.46,
            }
        };
        commands.push(PaintCommand::FillRect {
            x: m.x,
            y: m.y,
            w: m.width,
            h: m.height,
            color,
            radii: Some([3.0; 4]),
        });
    }
    let command_count = commands.len();
    let canvas = rasterize(&commands, width, height, RasterOptions { scroll_y });
    Some(RenderResult {
        pixels: canvas.into_pixels(),
        width,
        height,
        content_height,
        command_count,
        title,
        links,
        find_count,
        find_index,
        find_y,
    })
}

/// Find all text matches without rasterizing pixels. Used by the shell to
/// choose the active match and scroll it into view before painting.
pub fn find_matches(html: &str, extra_css: &str, width: u32, height: u32, query: &str) -> Vec<FindMatch> {
    let doc = parse_html(html);
    find_matches_in_document(&doc, extra_css, width, height, query)
}

/// Find text matches in an existing DOM document.
pub fn find_matches_in_document(
    doc: &Document,
    extra_css: &str,
    width: u32,
    height: u32,
    query: &str,
) -> Vec<FindMatch> {
    let width = clamp_size(width);
    let height = clamp_size(height);
    if query.trim().is_empty() {
        return Vec::new();
    }
    let Some(layout) = layout_doc(doc, extra_css, width, height) else {
        return Vec::new();
    };
    collect_matches(&layout, query)
}

/// Return the deepest element under a page-space point. Used by the shell to
/// send mouse clicks to page scripts.
pub fn element_at(doc: &Document, options: &RenderOptions, x: f64, y: f64) -> Option<quadton_dom::NodeId> {
    let width = clamp_size(options.width);
    let height = clamp_size(options.height);
    let layout = layout_doc(doc, &options.extra_css, width, height)?;
    let mut best: Option<(f64, quadton_dom::NodeId)> = None;
    for (id, node) in layout.boxes.iter().enumerate() {
        let Some(element) = node.element else {
            continue;
        };
        let tag = doc.tag_name(element).unwrap_or("");
        if tag == "html" || tag == "body" {
            continue;
        }
        let Some((bx, by, bw, bh)) = box_bounds(&layout, id, 0) else {
            continue;
        };
        if x < bx || x > bx + bw || y < by || y > by + bh {
            continue;
        }
        let area = bw * bh;
        if best.is_none_or(|(best_area, _)| area <= best_area) {
            best = Some((area, element));
        }
    }
    best.map(|(_, element)| element)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(width: u32, height: u32) -> RenderOptions {
        RenderOptions {
            width,
            height,
            ..RenderOptions::default()
        }
    }

    #[test]
    fn renders_and_extracts_title_and_links() {
        let html = "<html><head><title>  Quadton   Test Page </title></head><body style=\"margin:0\"><h1>Hello</h1><a href=\"/docs\">Read the docs</a></body></html>";
        let result = render_document(html, &options(320, 180)).expect("render");
        assert_eq!(result.title, "Quadton Test Page");
        assert_eq!(result.width, 320);
        assert_eq!(result.height, 180);
        assert_eq!(result.pixels.len(), 320 * 180 * 4);
        assert_eq!(result.links.len(), 1);
        assert_eq!(result.links[0].href, "/docs");
        assert!(result.links[0].width > 0.0);
        assert!(result.links[0].height > 0.0);
        assert_eq!(result.find_count, 0);
    }

    #[test]
    fn finds_text_and_draws_highlight_pixels() {
        let html =
            "<body style=\"margin:10px;color:#111;font-size:24px\"><p>Rust engine tests Rust</p></body>";
        let plain = render_document(html, &options(500, 140)).expect("render");
        assert_eq!(plain.find_count, 0);

        let matches = find_matches(html, "", 500, 140, "rust");
        assert_eq!(matches.len(), 2);
        assert!(matches[0].width > 0.0);

        let mut opts = options(500, 140);
        opts.find_query = Some("rust".into());
        opts.active_match = Some(1);
        let highlighted = render_document(html, &opts).expect("render");
        assert_eq!(highlighted.find_count, 2);
        assert_eq!(highlighted.find_index, Some(1));
        assert!(highlighted.find_y.is_some());
        assert!(highlighted.command_count > plain.command_count);
        assert_ne!(highlighted.pixels, plain.pixels);
    }

    #[test]
    fn renders_and_hit_tests_mutated_document() {
        let mut doc = parse_html("<body style=\"margin:0\"><div id=\"box\" style=\"width:100px;height:40px;background:#cccccc\"></div></body>");
        let opts = options(200, 100);
        let before = render_document_node(&doc, &opts).expect("render");
        let box_id = doc.get_element_by_id("box").unwrap();
        doc.set_attr(box_id, "style", "width:100px;height:40px;background:#ff0000");
        let after = render_document_node(&doc, &opts).expect("render");
        assert_ne!(before.pixels, after.pixels);
        assert_eq!(element_at(&doc, &opts, 50.0, 20.0), Some(box_id));
        assert_eq!(element_at(&doc, &opts, 150.0, 20.0), None);
    }

    #[test]
    fn empty_or_missing_query_has_no_find_state() {
        let html = "<body><p>Alpha Beta</p></body>";
        let mut opts = options(300, 120);
        opts.find_query = Some("   ".into());
        let result = render_document(html, &opts).expect("render");
        assert_eq!(result.find_count, 0);
        assert_eq!(result.find_index, None);
        assert!(find_matches(html, "", 300, 120, "zzz").is_empty());
    }
}
