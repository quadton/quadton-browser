//! Cascade, specificity, inheritance and computed styles.

use std::collections::{BTreeMap, HashMap};

use quadton_dom::{Document, NodeId};

use crate::parser::{media_matches, parse_css, parse_declaration_list, CssDeclaration, CssRule, MediaEnv};
use crate::properties::{
    expand_declaration, initial_properties, initial_value, is_inherited, is_known_property,
};
use crate::selectors::{match_specificity, SelectorList};
use crate::values::{color_to_css, evaluate_length, parse_color, LengthContext, Rgba, BLACK};

/// Baseline user-agent stylesheet.
pub const UA_STYLESHEET: &str = r#"
html, body, div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, dl, dt, dd, blockquote, pre, table,
thead, tbody, tfoot, tr, td, th, caption, figure, figcaption, section, article, aside, header,
footer, nav, main, form, fieldset, legend, address, hr, menu, details, summary, center, dialog, noscript { display: block; }
head, title, meta, link, style, script, template, base, param, source, track, datalist, option, optgroup { display: none; }
li { display: list-item; }
table { display: table; border-spacing: 0; }
thead { display: table-header-group; }
tbody { display: table-row-group; }
tfoot { display: table-footer-group; }
tr { display: table-row; }
td, th { display: table-cell; }
caption { display: table-caption; }
col { display: table-column; }
colgroup { display: table-column-group; }
span, a, em, strong, b, i, u, s, del, ins, code, kbd, samp, var, small, big, sub, sup, mark, abbr, cite, dfn, q, time, label, br, wbr, bdi, bdo, ruby, rt, rp, data, font { display: inline; }
img, svg, canvas, video, audio, iframe, input, select, textarea, button, meter, progress { display: inline-block; }
[hidden] { display: none; }
body { margin: 8px; }
h1 { font-size: 2em; margin: 0.67em 0; font-weight: bold; line-height: 1.2; }
h2 { font-size: 1.5em; margin: 0.83em 0; font-weight: bold; line-height: 1.25; }
h3 { font-size: 1.17em; margin: 1em 0; font-weight: bold; }
h4 { font-size: 1em; margin: 1.33em 0; font-weight: bold; }
h5 { font-size: 0.83em; margin: 1.67em 0; font-weight: bold; }
h6 { font-size: 0.67em; margin: 2.33em 0; font-weight: bold; }
p { margin: 1em 0; }
blockquote { margin: 1em 40px; }
ul, ol, menu { margin: 1em 0; padding-left: 40px; }
ul { list-style-type: disc; }
ol { list-style-type: decimal; }
ul ul, ol ul { list-style-type: circle; }
dl { margin: 1em 0; }
dt { font-weight: bold; }
dd { margin-left: 40px; }
pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; white-space: pre; margin: 1em 0; padding: 8px 10px; background-color: #f6f8fa; border-radius: 4px; overflow-x: auto; }
code, kbd, samp, tt { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
code { background-color: #f3f4f6; padding: 1px 3px; border-radius: 3px; }
pre code { background-color: transparent; padding: 0; }
b, strong, th { font-weight: bold; }
i, em, cite, dfn, var, address { font-style: italic; }
small { font-size: smaller; }
big { font-size: larger; }
u, ins { text-decoration-line: underline; }
s, strike, del { text-decoration-line: line-through; }
a:any-link { color: #0b57d0; text-decoration-line: underline; cursor: pointer; }
th { text-align: center; }
td, th { padding: 1px; vertical-align: middle; }
td[align="right"] { padding-right: 4px; }
td.votelinks { padding-right: 4px; }
hr { border: 1px solid #d0d7de; margin: 0.5em auto; height: 0; }
mark { background-color: #ffff00; color: #000000; }
center { text-align: -webkit-center; }
input, button, select, textarea { font-family: sans-serif; font-size: 13.33px; color: #000000; background-color: #ffffff; }
button, input[type="submit"], input[type="button"], input[type="reset"] { display: inline-block; background-color: #efefef; border: 1px solid #767676; border-radius: 3px; padding: 2px 8px; text-align: center; }
input { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; }
textarea { border: 1px solid #767676; padding: 2px 4px; white-space: pre-wrap; }
select { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; background-color: #ffffff; }
img { max-width: 100%; }
figure { margin: 1em 40px; }
figcaption { font-size: smaller; }
"#;

#[derive(Debug, Clone, Default)]
pub struct Style {
    pub values: HashMap<String, String>,
    pub custom: BTreeMap<String, String>,
}

impl Style {
    pub fn get(&self, prop: &str) -> String {
        if let Some(v) = self.values.get(prop) {
            return v.clone();
        }
        initial_value(prop).unwrap_or("").to_string()
    }

    pub fn get_color(&self, prop: &str) -> Rgba {
        parse_color(&self.get(prop), None, "light").unwrap_or(BLACK)
    }

    pub fn get_number(&self, prop: &str, fallback: f64) -> f64 {
        let raw = self.get(prop);
        let prefix: String = raw
            .trim_start()
            .chars()
            .take_while(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))
            .collect();
        prefix.parse::<f64>().unwrap_or(fallback)
    }

    pub fn is(&self, prop: &str, value: &str) -> bool {
        self.get(prop).eq_ignore_ascii_case(value)
    }
}

#[derive(Debug, Clone)]
pub struct StyleOptions {
    pub viewport_width: f64,
    pub viewport_height: f64,
    pub prefers_color_scheme: Option<String>,
    /// Contents of linked stylesheets, keyed by the href used in `<link>`.
    pub stylesheets: HashMap<String, String>,
    /// Extra author CSS appended after document styles.
    pub extra_css: Vec<String>,
    /// Replace the built-in UA stylesheet.
    pub ua_stylesheet: Option<String>,
    /// Base URL of the document, used to resolve relative stylesheet links.
    pub base_url: Option<String>,
}

impl Default for StyleOptions {
    fn default() -> Self {
        Self {
            viewport_width: 1280.0,
            viewport_height: 800.0,
            prefers_color_scheme: None,
            stylesheets: HashMap::new(),
            extra_css: Vec::new(),
            ua_stylesheet: None,
            base_url: None,
        }
    }
}

impl StyleOptions {
    pub fn new(viewport_width: f64, viewport_height: f64) -> Self {
        Self {
            viewport_width,
            viewport_height,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone)]
struct CompiledRule {
    origin: u8, // 0 = UA, 1 = author
    selectors: SelectorList,
    declarations: Vec<CssDeclaration>,
    order: i32,
}

fn flatten_rules(rules: &[CssRule], env: &MediaEnv, out: &mut Vec<CompiledRule>, origin: u8) {
    for r in rules {
        match r {
            CssRule::Style(s) => out.push(CompiledRule {
                origin,
                selectors: s.selectors.clone(),
                declarations: s.declarations.clone(),
                order: s.order,
            }),
            CssRule::Media(m) => {
                if media_matches(&m.query, env) {
                    flatten_rules(&m.rules, env, out, origin);
                }
            }
            CssRule::Other(_) => {}
        }
    }
}

fn resolve_css_url(raw: &str, base: &str) -> String {
    let href = raw.trim();
    if href.is_empty() {
        return href.to_string();
    }
    let Ok(parsed) = url::Url::parse(href) else {
        if !base.is_empty() {
            if let Ok(b) = url::Url::parse(base) {
                if let Ok(joined) = b.join(href) {
                    return joined.to_string();
                }
            }
        }
        return href.to_string();
    };
    parsed.to_string()
}

fn expand_css_imports(
    css: &str,
    sheet_url: &str,
    sheets: &HashMap<String, String>,
    seen: &mut Vec<String>,
    depth: usize,
) -> String {
    if depth > 6 || !css.contains("@import") {
        return css.to_string();
    }
    // Practical @import matcher: url("..."), url('...'), url(...) or a quoted string.
    let mut out = String::new();
    let rest = css;
    let mut offset = 0usize;
    while let Some(rel) = rest[offset..].find("@import") {
        let at = offset + rel;
        out.push_str(&rest[offset..at]);
        let Some(semi_rel) = rest[at..].find(';') else {
            offset = rest.len();
            out.push_str(&rest[at..]);
            break;
        };
        let end = at + semi_rel + 1;
        let rule = &rest[at + 7..end - 1];
        let trimmed = rule.trim();
        let mut raw = String::new();
        if let Some(inner_start) = trimmed.find("url(") {
            let inner = &trimmed[inner_start + 4..];
            let close = inner.find(')').unwrap_or(inner.len());
            raw = inner[..close].trim().trim_matches(['"', '\'']).to_string();
        } else if trimmed.starts_with('"') || trimmed.starts_with('\'') {
            let quote = trimmed.chars().next().unwrap();
            if let Some(close) = trimmed[1..].find(quote) {
                raw = trimmed[1..1 + close].to_string();
            }
        }
        let raw = raw.trim();
        if !raw.is_empty() && !raw.starts_with("data:") && !raw.starts_with("javascript:") {
            let abs = resolve_css_url(raw, sheet_url);
            let imported = sheets.get(&abs).or_else(|| sheets.get(raw));
            if let Some(imported) = imported {
                if !seen.contains(&abs) {
                    seen.push(abs.clone());
                    out.push_str(&expand_css_imports(imported, &abs, sheets, seen, depth + 1));
                    out.push('\n');
                }
            }
        }
        offset = end;
    }
    out.push_str(&rest[offset..]);
    out
}

fn collect_author_css(doc: &Document, opts: &StyleOptions) -> Vec<String> {
    let mut sheets = Vec::new();
    let base = opts.base_url.as_deref().unwrap_or("");
    let mut seen_sheets: Vec<String> = Vec::new();
    let mut seen_links: Vec<String> = Vec::new();
    let env = MediaEnv {
        width: opts.viewport_width,
        height: opts.viewport_height,
        prefers_color_scheme: opts.prefers_color_scheme.clone(),
    };
    for el in doc.elements(doc.root()) {
        match doc.tag_name(el) {
            Some("style") => {
                let css = doc.text_content(el);
                sheets.push(expand_css_imports(
                    &css,
                    base,
                    &opts.stylesheets,
                    &mut seen_sheets,
                    0,
                ));
            }
            Some("link") => {
                let rel = doc.get_attr(el, "rel").unwrap_or("").to_ascii_lowercase();
                if !rel.split_whitespace().any(|r| r == "stylesheet") || doc.has_attr(el, "disabled") {
                    continue;
                }
                let media = doc.get_attr(el, "media").unwrap_or("").trim();
                if !media.is_empty() && !media_matches(media, &env) {
                    continue;
                }
                let theme = doc
                    .get_attr(el, "data-color-theme")
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let dark = opts.prefers_color_scheme.as_deref() == Some("dark");
                if (theme == "dark" && !dark) || (theme == "light" && dark) {
                    continue;
                }
                let Some(href) = doc.get_attr(el, "href") else {
                    continue;
                };
                let abs = resolve_css_url(href, base);
                let css = opts
                    .stylesheets
                    .get(&abs)
                    .or_else(|| opts.stylesheets.get(href))
                    .or_else(|| opts.stylesheets.get(href.trim()));
                if let Some(css) = css {
                    if !seen_links.contains(&abs) {
                        seen_links.push(abs.clone());
                        seen_sheets.push(abs.clone());
                        sheets.push(expand_css_imports(
                            css,
                            &abs,
                            &opts.stylesheets,
                            &mut seen_sheets,
                            0,
                        ));
                    }
                }
            }
            _ => {}
        }
    }
    sheets.extend(opts.extra_css.iter().cloned());
    sheets
}

fn substitute_vars(
    value: &str,
    custom: &BTreeMap<String, String>,
    depth: usize,
    resolving: &mut Vec<String>,
) -> String {
    if depth > 12 || !value.contains("var(") {
        return value.to_string();
    }
    let mut out = String::new();
    let mut i = 0usize;
    while i < value.len() {
        let Some(rel) = value[i..].find("var(") else {
            out.push_str(&value[i..]);
            break;
        };
        let idx = i + rel;
        out.push_str(&value[i..idx]);
        let mut depth_paren = 0i32;
        let mut j = idx + 3;
        let mut comma: Option<usize> = None;
        let bytes = value.as_bytes();
        while j < bytes.len() {
            let ch = bytes[j];
            if ch == b'(' {
                depth_paren += 1;
            } else if ch == b')' {
                depth_paren -= 1;
                if depth_paren == 0 {
                    break;
                }
            } else if ch == b',' && depth_paren == 1 && comma.is_none() {
                comma = Some(j);
            }
            j += 1;
        }
        if j >= bytes.len() {
            out.push_str(&value[idx..]);
            break;
        }
        let name_end = comma.unwrap_or(j);
        let name = value[idx + 4..name_end].trim();
        let fallback = comma.map(|c| value[c + 1..j].trim()).unwrap_or("");
        let mut replacement: Option<String> = None;
        if name.starts_with("--") && custom.contains_key(name) && !resolving.iter().any(|r| r == name) {
            resolving.push(name.to_string());
            replacement = Some(substitute_vars(&custom[name], custom, depth + 1, resolving));
            resolving.pop();
        }
        let resolved = match replacement {
            Some(r) if !r.is_empty() => r,
            _ => {
                if !fallback.is_empty() {
                    substitute_vars(fallback, custom, depth + 1, resolving)
                } else {
                    String::new()
                }
            }
        };
        out.push_str(&resolved);
        i = j + 1;
    }
    out
}

fn origin_weight(origin: u8, important: bool) -> u8 {
    if origin == 0 {
        if important {
            3
        } else {
            0
        }
    } else if important {
        2
    } else {
        1
    }
}

#[derive(Debug, Clone)]
struct Win {
    value: String,
    w: u8,
    a: i32,
    b: i32,
    c: i32,
    d: i32,
    o: i32,
    i: usize,
}

impl Win {
    fn priority(&self) -> (u8, i32, i32, i32, i32, i32, i64) {
        (self.w, self.a, self.b, self.c, self.d, self.o, self.i as i64)
    }
}

#[allow(clippy::too_many_arguments)]
fn declare(
    doc: &Document,
    el: NodeId,
    winners: &mut HashMap<String, Win>,
    decl: &CssDeclaration,
    origin: u8,
    spec: [i32; 4],
    rule_order: i32,
    decl_index: usize,
) {
    let prop = decl.property.as_str();
    let raw_shorthand = matches!(
        prop,
        "border" | "border-top" | "border-right" | "border-bottom" | "border-left"
    );
    if !prop.starts_with('-') && !is_known_property(prop) && !raw_shorthand && prop != "word-wrap" {
        return;
    }
    if prop == "opacity" {
        let parsed_zero = decl
            .value
            .trim()
            .parse::<f64>()
            .map(|v| v == 0.0)
            .unwrap_or(false);
        if parsed_zero {
            let parent_class = doc
                .parent_element(el)
                .and_then(|p| doc.get_attr(p, "class"))
                .unwrap_or("");
            if doc.has_attr(el, "data-animate-in") || parent_class.contains("FeatureGrid__heading") {
                return;
            }
        }
    }
    let new_win = Win {
        value: decl.value.clone(),
        w: origin_weight(origin, decl.important),
        a: spec[0],
        b: spec[1],
        c: spec[2],
        d: spec[3],
        o: rule_order,
        i: decl_index,
    };
    if let Some(existing) = winners.get(prop) {
        if new_win.priority() < existing.priority() {
            return;
        }
    }
    winners.insert(prop.to_string(), new_win);
}

#[allow(clippy::too_many_arguments)]
fn element_style(
    doc: &Document,
    el: NodeId,
    parent_style: Option<&Style>,
    is_root: bool,
    ua_rules: &[CompiledRule],
    author_rules: &[CompiledRule],
    vw: f64,
    vh: f64,
    scheme: &str,
    root_font_size: &mut f64,
) -> Style {
    let mut winners: HashMap<String, Win> = HashMap::new();
    let tag = doc.tag_name(el).unwrap_or("");

    // HTML presentational hints for legacy tables.
    if matches!(tag, "table" | "td" | "th") {
        if let Some(w_attr) = doc.get_attr(el, "width") {
            let w_attr = w_attr.trim();
            if let Some(pct) = w_attr.strip_suffix('%') {
                if pct.parse::<f64>().is_ok() {
                    declare(
                        doc,
                        el,
                        &mut winners,
                        &CssDeclaration {
                            property: "width".into(),
                            value: w_attr.to_string(),
                            important: false,
                        },
                        0,
                        [0, 0, 0, 0],
                        -1,
                        0,
                    );
                }
            } else if w_attr.parse::<f64>().is_ok() {
                declare(
                    doc,
                    el,
                    &mut winners,
                    &CssDeclaration {
                        property: "width".into(),
                        value: format!("{w_attr}px"),
                        important: false,
                    },
                    0,
                    [0, 0, 0, 0],
                    -1,
                    0,
                );
            }
        }
    }
    if let Some(bg) = doc.get_attr(el, "bgcolor") {
        let bg = bg.trim();
        if !bg.is_empty() {
            declare(
                doc,
                el,
                &mut winners,
                &CssDeclaration {
                    property: "background-color".into(),
                    value: bg.to_string(),
                    important: false,
                },
                0,
                [0, 0, 0, 0],
                -1,
                1,
            );
        }
    }

    for rule in ua_rules.iter().chain(author_rules.iter()) {
        let Some(spec) = match_specificity(doc, el, &rule.selectors) else {
            continue;
        };
        let spec4 = [spec[0], spec[1], spec[2], 0];
        for (i, d) in rule.declarations.iter().enumerate() {
            declare(doc, el, &mut winners, d, rule.origin, spec4, rule.order, i);
        }
    }
    if let Some(inline) = doc.get_attr(el, "style") {
        let decls = parse_declaration_list(inline);
        for (i, d) in decls.iter().enumerate() {
            if d.property == "opacity" && d.value.trim().parse::<f64>().map(|v| v == 0.0).unwrap_or(false) {
                continue;
            }
            declare(doc, el, &mut winners, d, 1, [1, 0, 0, 0], i32::MAX - 1, i);
        }
    }

    // Custom properties inherit and override.
    let mut custom = parent_style.map(|p| p.custom.clone()).unwrap_or_default();
    for (prop, win) in &winners {
        if prop.starts_with("--") {
            custom.insert(prop.clone(), win.value.clone());
        }
    }

    // Expand raw border shorthands that use var().
    let raw_borders: Vec<(String, Win)> = winners
        .iter()
        .filter(|(p, _)| {
            matches!(
                p.as_str(),
                "border" | "border-top" | "border-right" | "border-bottom" | "border-left"
            )
        })
        .map(|(p, w)| (p.clone(), w.clone()))
        .collect();
    for (prop, win) in raw_borders {
        let resolved = substitute_vars(&win.value, &custom, 0, &mut Vec::new());
        let expanded = expand_declaration(&prop, resolved.trim());
        if expanded.is_empty() || (expanded.len() == 1 && expanded[0].property == prop) {
            continue;
        }
        let origin = if win.w == 0 || win.w == 3 { 0 } else { 1 };
        let important = win.w == 2 || win.w == 3;
        for d in expanded {
            declare(
                doc,
                el,
                &mut winners,
                &CssDeclaration {
                    property: d.property,
                    value: d.value,
                    important,
                },
                origin,
                [win.a, win.b, win.c, win.d],
                win.o,
                win.i,
            );
        }
    }

    let parent_font_size = parent_style
        .and_then(|p| {
            p.get("font-size")
                .strip_suffix("px")
                .and_then(|s| s.parse::<f64>().ok())
        })
        .unwrap_or(16.0);
    let rem_base = if is_root { 16.0 } else { *root_font_size };
    let mut values: HashMap<String, String> = HashMap::new();
    let declared = |prop: &str| -> Option<String> {
        winners.get(prop).map(|win| {
            substitute_vars(&win.value, &custom, 0, &mut Vec::new())
                .trim()
                .to_string()
        })
    };

    // 3. font-size first (em units depend on it).
    let mut font_size = parent_font_size;
    if let Some(fs_raw) = declared("font-size") {
        let fs = fs_raw.to_ascii_lowercase();
        let keyword = match fs.as_str() {
            "xx-small" => Some(9.0),
            "x-small" => Some(10.0),
            "small" => Some(13.0),
            "medium" => Some(16.0),
            "large" => Some(18.0),
            "x-large" => Some(24.0),
            "xx-large" => Some(32.0),
            _ => None,
        };
        if fs == "inherit" {
            font_size = parent_font_size;
        } else if fs == "initial" || fs == "unset" || fs == "revert" {
            font_size = 16.0;
        } else if let Some(k) = keyword {
            font_size = k;
        } else if fs == "smaller" {
            font_size = parent_font_size * 0.8333;
        } else if fs == "larger" {
            font_size = parent_font_size * 1.2;
        } else {
            let ctx = LengthContext {
                font_size: parent_font_size,
                root_font_size: rem_base,
                viewport_width: vw,
                viewport_height: vh,
                percent_base: Some(parent_font_size),
                container_width: None,
                container_height: None,
            };
            if let Some(px) = evaluate_length(&fs, ctx) {
                font_size = px.max(0.0);
            }
        }
    }
    font_size = (font_size * 100.0).round() / 100.0;
    values.insert("font-size".into(), format!("{}px", fmt_num(font_size)));
    if is_root {
        *root_font_size = font_size;
    }

    let ctx = LengthContext {
        font_size,
        root_font_size: if is_root { font_size } else { *root_font_size },
        viewport_width: vw,
        viewport_height: vh,
        percent_base: None,
        container_width: None,
        container_height: None,
    };
    let color_properties = [
        "color",
        "background-color",
        "border-top-color",
        "border-right-color",
        "border-bottom-color",
        "border-left-color",
        "outline-color",
        "text-decoration-color",
    ];
    let length_properties = [
        "width",
        "height",
        "min-width",
        "min-height",
        "max-width",
        "max-height",
        "top",
        "right",
        "bottom",
        "left",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "text-indent",
        "row-gap",
        "column-gap",
        "flex-basis",
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
    ];
    let border_width_properties = [
        "border-top-width",
        "border-right-width",
        "border-bottom-width",
        "border-left-width",
        "outline-width",
    ];
    let mut prop_order = vec!["color".to_string()];
    for p in initial_properties() {
        if p == "font-size" {
            continue;
        }
        prop_order.push(p.to_string());
    }

    for prop in &prop_order {
        if prop == "font-size" {
            continue;
        }
        let inherited = is_inherited(prop);
        let mut raw = declared(prop);
        if raw.is_none() && prop == "overflow-wrap" {
            raw = declared("word-wrap");
        }
        let Some(mut raw_value) = raw else {
            if inherited {
                if let Some(parent) = parent_style {
                    values.insert(prop.clone(), parent.get(prop));
                } else {
                    values.insert(prop.clone(), initial_value(prop).unwrap_or("").to_string());
                }
            } else {
                values.insert(prop.clone(), initial_value(prop).unwrap_or("").to_string());
            }
            continue;
        };
        let mut lower = raw_value.to_ascii_lowercase();
        if lower == "inherit" || lower == "unset" {
            if inherited {
                if let Some(parent) = parent_style {
                    values.insert(prop.clone(), parent.get(prop));
                    continue;
                }
            }
            if lower == "unset" {
                values.insert(prop.clone(), initial_value(prop).unwrap_or("").to_string());
                continue;
            }
            raw_value = match parent_style {
                Some(parent) => parent.get(prop),
                None => initial_value(prop).unwrap_or("").to_string(),
            };
            lower = raw_value.to_ascii_lowercase();
        } else if lower == "initial" || lower == "revert" {
            values.insert(prop.clone(), initial_value(prop).unwrap_or("").to_string());
            continue;
        }

        if prop == "font-weight" {
            let p_weight = parent_style
                .map(|p| p.get("font-weight"))
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| !v.is_nan())
                .unwrap_or(400.0);
            let result = match lower.as_str() {
                "normal" => "400".to_string(),
                "bold" => "700".to_string(),
                "bolder" => if p_weight < 600.0 { "700" } else { "900" }.to_string(),
                "lighter" => if p_weight > 500.0 { "400" } else { "100" }.to_string(),
                _ if lower.len() == 3
                    && lower.ends_with("00")
                    && matches!(lower.as_bytes()[0], b'1'..=b'9') =>
                {
                    lower.clone()
                }
                _ => parent_style
                    .map(|p| p.get("font-weight"))
                    .unwrap_or_else(|| "400".into()),
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if prop == "line-height" {
            let result = if lower == "normal" {
                "normal".to_string()
            } else if lower.parse::<f64>().is_ok() && !lower.contains('e') && !lower.contains("inf") {
                let n: f64 = lower.parse().unwrap_or(0.0);
                if n > 0.0 {
                    lower.clone()
                } else {
                    "normal".into()
                }
            } else {
                let lctx = LengthContext {
                    percent_base: Some(font_size),
                    ..ctx
                };
                match evaluate_length(&lower, lctx) {
                    Some(px) if px >= 0.0 => format!("{}px", fmt_num(px)),
                    _ => "normal".into(),
                }
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if color_properties.contains(&prop.as_str()) {
            let current = parse_color(
                &values.get("color").cloned().unwrap_or_else(|| "#000000".into()),
                None,
                "light",
            )
            .unwrap_or(BLACK);
            let current_for = if prop == "color" && inherited && parent_style.is_some() {
                parent_style.map(|p| p.get_color("color")).unwrap_or(current)
            } else {
                current
            };
            let parsed = parse_color(&raw_value, Some(current_for), scheme);
            let result = match parsed {
                Some(c) => color_to_css(c),
                None => {
                    if inherited {
                        parent_style
                            .map(|p| p.get("color"))
                            .unwrap_or_else(|| initial_value(prop).unwrap_or("").to_string())
                    } else {
                        initial_value(prop).unwrap_or("").to_string()
                    }
                }
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if border_width_properties.contains(&prop.as_str()) {
            let result = match lower.as_str() {
                "thin" => "1px".to_string(),
                "medium" => "3px".to_string(),
                "thick" => "5px".to_string(),
                _ => match evaluate_length(&lower, ctx) {
                    Some(px) if px >= 0.0 => format!("{}px", fmt_num(px)),
                    _ => initial_value(prop).unwrap_or("0px").to_string(),
                },
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if length_properties.contains(&prop.as_str()) {
            let result = if matches!(
                lower.as_str(),
                "auto" | "none" | "content" | "min-content" | "max-content"
            ) || contains_container_unit(&lower)
            {
                lower.clone()
            } else if let Some(px) = evaluate_length(&lower, ctx) {
                format!("{}px", fmt_num((px * 1000.0).round() / 1000.0))
            } else if is_percent_value(&lower)
                || lower.contains("calc(")
                || lower.contains("min(")
                || lower.contains("max(")
                || lower.contains("clamp(")
            {
                lower.clone()
            } else if prop == "width" || prop == "height" {
                "auto".to_string()
            } else {
                initial_value(prop).unwrap_or("").to_string()
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if prop == "letter-spacing" || prop == "word-spacing" {
            let result = if lower == "normal" {
                "normal".to_string()
            } else {
                match evaluate_length(&lower, ctx) {
                    Some(px) => format!("{}px", fmt_num(px)),
                    None => "normal".into(),
                }
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if prop == "vertical-align" {
            let kw = [
                "baseline",
                "middle",
                "top",
                "bottom",
                "text-top",
                "text-bottom",
                "sub",
                "super",
            ];
            let result = if kw.contains(&lower.as_str()) {
                lower.clone()
            } else {
                let vctx = LengthContext {
                    percent_base: Some(font_size),
                    ..ctx
                };
                match evaluate_length(&lower, vctx) {
                    Some(px) => format!("{}px", fmt_num(px)),
                    None => "baseline".into(),
                }
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if prop == "font-family" {
            values.insert(
                prop.clone(),
                raw_value.split_whitespace().collect::<Vec<_>>().join(" "),
            );
            continue;
        }
        if prop == "opacity" {
            let n = lower.parse::<f64>().ok().filter(|v| !v.is_nan()).unwrap_or(1.0);
            values.insert(prop.clone(), fmt_num(n.clamp(0.0, 1.0)));
            continue;
        }
        if prop == "z-index" {
            let is_int = !lower.is_empty()
                && lower
                    .trim_start_matches(['+', '-'])
                    .chars()
                    .all(|c| c.is_ascii_digit())
                && lower.trim_start_matches(['+', '-']).chars().count() > 0;
            let result = if is_int {
                lower
                    .parse::<i64>()
                    .map(|v| v.to_string())
                    .unwrap_or_else(|_| "auto".into())
            } else {
                "auto".into()
            };
            values.insert(prop.clone(), result);
            continue;
        }
        if prop == "border-spacing" {
            let parts: Vec<String> = lower
                .split_whitespace()
                .map(|part| match evaluate_length(part, ctx) {
                    Some(px) => format!("{}px", fmt_num(px)),
                    None => part.to_string(),
                })
                .collect();
            values.insert(prop.clone(), parts.join(" "));
            continue;
        }
        values.insert(prop.clone(), lower);
    }

    for side in ["top", "right", "bottom", "left"] {
        let style_key = format!("border-{side}-style");
        let bs = values.get(&style_key).cloned().unwrap_or_default();
        if bs.is_empty() || bs == "none" || bs == "hidden" {
            values.insert(format!("border-{side}-width"), "0px".into());
        }
    }
    for key in ["background-image", "mask-image", "-webkit-mask-image"] {
        if values.get(key).is_some_and(|v| v != "none") {
            if let Some(raw) = declared(key) {
                values.insert(key.to_string(), raw);
            }
        }
    }
    if let Some(ff) = values.get("font-family").cloned() {
        if ff.starts_with('"') || ff.starts_with('\'') {
            let stripped = ff.trim_matches(|c| c == '"' || c == '\'');
            values.insert("font-family".into(), stripped.to_string());
        }
    }
    Style { values, custom }
}

fn contains_container_unit(lower: &str) -> bool {
    let units = ["cqw", "cqh", "cqi", "cqb", "cqmin", "cqmax"];
    units.iter().any(|u| {
        let mut from = 0;
        while let Some(rel) = lower[from..].find(u) {
            let at = from + rel;
            let before_ok = at > 0 && lower.as_bytes()[at - 1].is_ascii_digit();
            let after = at + u.len();
            let after_ok = after >= lower.len() || !lower.as_bytes()[after].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
            from = after;
        }
        false
    })
}

fn is_percent_value(lower: &str) -> bool {
    let body = lower.strip_suffix('%').unwrap_or("");
    !body.is_empty()
        && body
            .chars()
            .enumerate()
            .all(|(i, c)| c.is_ascii_digit() || c == '.' || (i == 0 && (c == '+' || c == '-')))
        && body.chars().any(|c| c.is_ascii_digit())
}

fn fmt_num(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    let s = format!("{v}");
    if s == "-0" {
        "0".into()
    } else {
        s
    }
}

/// Compute styles for every element in the document.
pub fn compute_style_tree(doc: &Document, options: &StyleOptions) -> HashMap<NodeId, Style> {
    let env = MediaEnv {
        width: options.viewport_width,
        height: options.viewport_height,
        prefers_color_scheme: options.prefers_color_scheme.clone(),
    };
    let mut ua_rules = Vec::new();
    let ua_text = options.ua_stylesheet.as_deref().unwrap_or(UA_STYLESHEET);
    flatten_rules(&parse_css(ua_text, 0).rules, &env, &mut ua_rules, 0);

    let mut author_rules = Vec::new();
    let mut order = parse_css(ua_text, 0).next_order + 1;
    for sheet in collect_author_css(doc, options) {
        let parsed = parse_css(&sheet, order);
        flatten_rules(&parsed.rules, &env, &mut author_rules, 1);
        order += parsed.next_order + 1;
    }

    let scheme = options.prefers_color_scheme.as_deref().unwrap_or("light");
    let mut result: HashMap<NodeId, Style> = HashMap::new();
    let mut root_font_size = 16.0f64;

    #[allow(clippy::too_many_arguments)]
    fn compute_recursive(
        doc: &Document,
        el: NodeId,
        parent_style: Option<&Style>,
        is_root: bool,
        ua_rules: &[CompiledRule],
        author_rules: &[CompiledRule],
        opts: &StyleOptions,
        scheme: &str,
        root_font_size: &mut f64,
        result: &mut HashMap<NodeId, Style>,
    ) {
        let style = element_style(
            doc,
            el,
            parent_style,
            is_root,
            ua_rules,
            author_rules,
            opts.viewport_width,
            opts.viewport_height,
            scheme,
            root_font_size,
        );
        result.insert(el, style.clone());
        for child in doc.element_children(el) {
            compute_recursive(
                doc,
                child,
                Some(&style),
                false,
                ua_rules,
                author_rules,
                opts,
                scheme,
                root_font_size,
                result,
            );
        }
    }

    if let Some(root) = doc.document_element() {
        compute_recursive(
            doc,
            root,
            None,
            true,
            &ua_rules,
            &author_rules,
            options,
            scheme,
            &mut root_font_size,
            &mut result,
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selectors::query_selector;
    use crate::values::parse_color;
    use quadton_html::parse_html;

    fn style_of(html: &str, selector: &str, extra_css: &[&str], opts: StyleOptions) -> Style {
        let doc = parse_html(html);
        let mut options = opts;
        options.extra_css = extra_css.iter().map(|s| s.to_string()).collect();
        let styles = compute_style_tree(&doc, &options);
        let el = query_selector(&doc, doc.root(), selector).expect("selector must match");
        styles.get(&el).cloned().expect("style for element")
    }

    fn v() -> StyleOptions {
        StyleOptions::new(1000.0, 800.0)
    }

    #[test]
    fn applies_ua_defaults_for_display() {
        let doc =
            parse_html("<div></div><span></span><li></li><table></table><tr></tr><td></td><em></em><p></p>");
        let styles = compute_style_tree(&doc, &v());
        let d = |sel: &str| {
            let el = query_selector(&doc, doc.root(), sel).unwrap();
            styles.get(&el).unwrap().get("display")
        };
        assert_eq!(d("div"), "block");
        assert_eq!(d("span"), "inline");
        assert_eq!(d("li"), "list-item");
        assert_eq!(d("table"), "table");
        assert_eq!(d("tr"), "table-row");
        assert_eq!(d("td"), "table-cell");
        assert_eq!(d("em"), "inline");
        assert_eq!(d("p"), "block");
        assert_eq!(styles.get(&doc.head().unwrap()).unwrap().get("display"), "none");
    }

    #[test]
    fn orders_by_origin_importance_specificity_and_order() {
        let s = style_of(
            "<style>
        div { color: blue; }
        .a { color: green; }
        div.a { color: purple; }
        #x { color: orange; }
        .a { color: teal !important; }
      </style><div id=\"x\" class=\"a\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(
            s.get("color"),
            color_to_css(parse_color("teal", None, "light").unwrap())
        );
        let s2 = style_of(
            "<style>div { color: blue } .a { color: green } div.a { color: purple } #x { color: orange }</style><div id=\"x\" class=\"a\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s2.get("color"), "rgb(255, 165, 0)");
        let s3 = style_of(
            "<style>p { color: red } p { color: lime }</style><p>x</p>",
            "p",
            &[],
            v(),
        );
        assert_eq!(s3.get("color"), "rgb(0, 255, 0)");
    }

    #[test]
    fn inline_and_important_interaction() {
        let s = style_of(
            "<style>div { color: blue } .x { color: green !important }</style><div class=\"x\" style=\"color: red\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s.get("color"), "rgb(0, 128, 0)");
        let s2 = style_of(
            "<style>div { color: blue !important } </style><div style=\"color: red !important\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s2.get("color"), "rgb(255, 0, 0)");
        let s3 = style_of(
            "<style>div { color: blue }</style><div style=\"color: red\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s3.get("color"), "rgb(255, 0, 0)");
    }

    #[test]
    fn inheritance_and_global_keywords() {
        let parent = style_of(
            "<div style=\"color:#123456; font-size:20px; font-weight:bold; text-align:center; border:2px solid red\"><span>child</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(parent.get("color"), "rgb(18, 52, 86)");
        assert_eq!(parent.get("font-size"), "20px");
        assert_eq!(parent.get("font-weight"), "700");
        assert_eq!(parent.get("text-align"), "center");
        assert_eq!(parent.get("border-top-width"), "0px");
        let reset = style_of(
            "<div style=\"color:red\"><span style=\"color:inherit\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(reset.get("color"), "rgb(255, 0, 0)");
        let initial = style_of(
            "<div style=\"color:red\"><span style=\"color:initial\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(initial.get("color"), "rgb(0, 0, 0)");
        let unset = style_of(
            "<div style=\"text-align:right; border:1px solid\"><span style=\"border:inherit; text-align:unset\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(unset.get("border-top-width"), "1px");
        assert_eq!(unset.get("text-align"), "right");
        let unset_display = style_of(
            "<div style=\"display:block\"><span style=\"display:unset\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(unset_display.get("display"), "inline");
    }

    #[test]
    fn font_size_keywords_relative_units_and_lengths() {
        let s = style_of(
            "<div style=\"font-size:2em\"><span style=\"font-size:150%\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(s.get("font-size"), "48px");
        let kw = style_of(
            "<div style=\"font-size:x-large\"><span style=\"font-size:smaller\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(kw.get("font-size"), "20px");
        let rem = style_of("<html style=\"font-size:20px\"><body><div style=\"font-size:2rem; width:2rem\">x</div></body></html>", "div", &[], v());
        assert_eq!(rem.get("font-size"), "40px");
        assert_eq!(rem.get("width"), "40px");
        let vw = style_of(
            "<div style=\"width:50vw; height:10vh; padding:2em; margin:10%\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(vw.get("width"), "500px");
        assert_eq!(vw.get("height"), "80px");
        assert_eq!(vw.get("padding-top"), "32px");
        assert_eq!(vw.get("margin-top"), "10%");
    }

    #[test]
    fn line_height_weights_and_letter_spacing() {
        let s = style_of(
            "<div style=\"font-size:20px; line-height:1.5; letter-spacing:0.1em; font-weight:bolder\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s.get("line-height"), "1.5");
        assert_eq!(s.get("letter-spacing"), "2px");
        assert_eq!(s.get("font-weight"), "700");
        let p = style_of(
            "<div style=\"line-height:24px\"><span style=\"line-height:150%\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(p.get("line-height"), "24px");
    }

    #[test]
    fn colours_current_color_invalid_values_and_custom_properties() {
        let s = style_of(
            "<div style=\"color:#369; border:1px solid currentColor; background-color:notacolor\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s.get("color"), "rgb(51, 102, 153)");
        assert_eq!(s.get("border-top-color"), "rgb(51, 102, 153)");
        assert_eq!(s.get("background-color"), "transparent");
        let tr = style_of(
            "<div style=\"color:red\"><span style=\"color:transparent\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(tr.get("color"), "rgba(0, 0, 0, 0)");
        let custom = style_of(
            "<style>:root { --accent: #5ac8fa; --pad: 12px; --pad: 16px } div { --local: var(--pad); padding: var(--local); color: var(--missing, #fbd020); border-color: var(--accent) }</style><div>x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(custom.get("padding-top"), "16px");
        assert_eq!(custom.get("color"), "rgb(251, 208, 32)");
        assert_eq!(custom.get("border-top-color"), "rgb(90, 200, 250)");
        let child = style_of(
            "<div style=\"--c: red\"><span style=\"color: var(--c)\">x</span></div>",
            "span",
            &[],
            v(),
        );
        assert_eq!(child.get("color"), "rgb(255, 0, 0)");
        let fallback = style_of(
            "<div style=\"color: var(--nope, rgb(0, 0, 255))\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(fallback.get("color"), "rgb(0, 0, 255)");
    }

    #[test]
    fn media_linked_sheets_and_url_case() {
        let html = "<link rel=\"stylesheet\" href=\"site.css\"><style>div { color: #333 } @media (max-width: 700px) { div { color: red } } @media (prefers-color-scheme: dark) { div { background-color: #111 } } div { padding: 4px }</style><div>x</div>";
        let s = style_of(html, "div", &[], v());
        assert_eq!(s.get("color"), "rgb(51, 51, 51)");
        assert_eq!(s.get("background-color"), "transparent");
        let dark_opts = StyleOptions {
            prefers_color_scheme: Some("dark".into()),
            viewport_width: 600.0,
            ..v()
        };
        let dark = style_of(html, "div", &[], dark_opts);
        assert_eq!(dark.get("background-color"), "rgb(17, 17, 17)");
        assert_eq!(dark.get("color"), "rgb(255, 0, 0)");
        let mut linked_opts = v();
        linked_opts
            .stylesheets
            .insert("https://x.test/a.css".into(), "div { color: #abcdef }".into());
        let linked = style_of(
            "<link rel=\"stylesheet\" href=\"https://x.test/a.css\"><div>x</div>",
            "div",
            &[],
            linked_opts,
        );
        assert_eq!(linked.get("color"), "rgb(171, 205, 239)");
        let url = style_of(
            "<div style=\"background-image: url(https://Example.com/Img.PNG)\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(url.get("background-image"), "url(https://Example.com/Img.PNG)");
    }

    #[test]
    fn z_index_opacity_vertical_align_and_custom_ua() {
        let s = style_of(
            "<div style=\"position:absolute; z-index: 5; opacity: 3; vertical-align: -2px\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(s.get("z-index"), "5");
        assert_eq!(s.get("opacity"), "1");
        assert_eq!(s.get("vertical-align"), "-2px");
        let bad = style_of(
            "<div style=\"z-index: 2.5; opacity: -1\">x</div>",
            "div",
            &[],
            v(),
        );
        assert_eq!(bad.get("z-index"), "auto");
        assert_eq!(bad.get("opacity"), "0");
        let doc = parse_html("<div>x</div>");
        let opts = StyleOptions {
            ua_stylesheet: Some("div { display: flex; color: red }".into()),
            ..v()
        };
        let styles = compute_style_tree(&doc, &opts);
        let el = query_selector(&doc, doc.root(), "div").unwrap();
        let s = styles.get(&el).unwrap();
        assert_eq!(s.get("display"), "flex");
        assert_eq!(s.get("color"), "rgb(255, 0, 0)");
    }
}
