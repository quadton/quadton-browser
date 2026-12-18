//! Shorthand expansion and property metadata.

use regex::Regex;
use std::sync::OnceLock;

use crate::values::parse_color;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpandedDeclaration {
    pub property: String,
    pub value: String,
}

fn decl(property: &str, value: impl Into<String>) -> ExpandedDeclaration {
    ExpandedDeclaration {
        property: property.to_string(),
        value: value.into(),
    }
}

/// Split a CSS value into top-level whitespace-separated components.
pub fn split_values(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth: i32 = 0;
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in raw.chars() {
        if let Some(q) = quote {
            cur.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            cur.push(ch);
            continue;
        }
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth = (depth - 1).max(0);
        }
        if ch.is_whitespace() && depth == 0 {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_border_style(lower: &str) -> bool {
    matches!(
        lower,
        "none"
            | "hidden"
            | "dotted"
            | "dashed"
            | "solid"
            | "double"
            | "groove"
            | "ridge"
            | "inset"
            | "outset"
    )
}

fn border_width_keyword(lower: &str) -> Option<&'static str> {
    match lower {
        "thin" => Some("1px"),
        "medium" => Some("3px"),
        "thick" => Some("5px"),
        _ => None,
    }
}

fn is_global_keyword(lower: &str) -> bool {
    matches!(lower, "inherit" | "initial" | "unset" | "revert")
}

fn box_sides(prop: &str, values: &[String]) -> Option<Vec<ExpandedDeclaration>> {
    if values.is_empty() || values.len() > 4 {
        return None;
    }
    let t = &values[0];
    let (r, b, l) = match values.len() {
        1 => (t, t, t),
        2 => (&values[1], t, &values[1]),
        3 => (&values[1], &values[2], &values[1]),
        _ => (&values[1], &values[2], &values[3]),
    };
    if prop.is_empty() {
        return Some(vec![
            decl("top", t.clone()),
            decl("right", r.clone()),
            decl("bottom", b.clone()),
            decl("left", l.clone()),
        ]);
    }
    Some(vec![
        decl(&format!("{prop}-top"), t.clone()),
        decl(&format!("{prop}-right"), r.clone()),
        decl(&format!("{prop}-bottom"), b.clone()),
        decl(&format!("{prop}-left"), l.clone()),
    ])
}

fn is_length_like(lower: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|pt|pc|in|cm|mm|q|%|vw|vh|vmin|vmax|ch|ex)?)$")
            .unwrap()
    });
    let calc = (lower.starts_with("calc(")
        || lower.starts_with("min(")
        || lower.starts_with("max(")
        || lower.starts_with("clamp("))
        && lower.ends_with(')');
    calc || re.is_match(lower)
}

fn parse_border_shorthand(side: Option<&str>, values: &[String]) -> Option<Vec<ExpandedDeclaration>> {
    let mut width = "medium".to_string();
    let mut style = "none".to_string();
    let mut color = "currentcolor".to_string();
    let (mut widths, mut styles, mut colors) = (0, 0, 0);
    for v in values {
        let lower = v.to_ascii_lowercase();
        if is_border_style(&lower) {
            style = lower;
            styles += 1;
        } else if let Some(w) = border_width_keyword(&lower) {
            width = w.to_string();
            widths += 1;
        } else if is_length_like(&lower) && !lower.is_empty() {
            width = lower;
            widths += 1;
        } else if parse_color(v, None, "light").is_some() || lower == "currentcolor" {
            color = v.clone();
            colors += 1;
        } else {
            return None;
        }
    }
    if widths > 1 || styles > 1 || colors > 1 {
        return None;
    }
    let target: Vec<&str> = side
        .map(|s| vec![s])
        .unwrap_or_else(|| vec!["top", "right", "bottom", "left"]);
    let mut out = Vec::new();
    for s in target {
        out.push(decl(&format!("border-{s}-width"), width.clone()));
        out.push(decl(&format!("border-{s}-style"), style.clone()));
        out.push(decl(&format!("border-{s}-color"), color.clone()));
    }
    Some(out)
}

fn expand_background(values: &[String]) -> Vec<ExpandedDeclaration> {
    let mut color = "transparent".to_string();
    let mut image = "none".to_string();
    let mut repeat = "repeat".to_string();
    let mut position = "0% 0%".to_string();
    let mut size = "auto".to_string();
    let mut color_seen = false;
    let mut image_seen = false;
    let mut pos_parts: Vec<String> = Vec::new();
    let positions = ["left", "right", "top", "bottom", "center"];
    static NUM_POS: OnceLock<Regex> = OnceLock::new();
    let num_pos = NUM_POS.get_or_init(|| Regex::new(r"^[+-]?[\d.]+(%|px|em|rem|vw|vh)?$").unwrap());
    for v in values {
        let lower = v.to_ascii_lowercase();
        if lower == "none" {
            image = "none".into();
            image_seen = true;
        } else if lower.starts_with("url(") || lower.contains("gradient(") {
            if !image_seen {
                image = v.clone();
            }
            image_seen = true;
        } else if ["repeat", "repeat-x", "repeat-y", "no-repeat"].contains(&lower.as_str()) {
            repeat = lower;
        } else if positions.contains(&lower.as_str()) || num_pos.is_match(&lower) {
            if pos_parts.len() < 2 {
                pos_parts.push(lower);
            }
        } else if lower == "cover" || lower == "contain" {
            size = lower;
        } else if [
            "scroll",
            "fixed",
            "local",
            "border-box",
            "padding-box",
            "content-box",
        ]
        .contains(&lower.as_str())
        {
            // accepted and ignored
        } else if !color_seen && parse_color(v, None, "light").is_some() {
            color = v.clone();
            color_seen = true;
        }
    }
    if pos_parts.len() == 1 {
        pos_parts.push("center".into());
    }
    if pos_parts.len() == 2 {
        if pos_parts[0] == "top" || pos_parts[0] == "bottom" {
            pos_parts.swap(0, 1);
        }
        if pos_parts[1] == "left" || pos_parts[1] == "right" {
            pos_parts.swap(0, 1);
        }
        position = format!("{} {}", pos_parts[0], pos_parts[1]);
    }
    vec![
        decl("background-color", color),
        decl("background-image", image),
        decl("background-repeat", repeat),
        decl("background-position", position),
        decl("background-size", size),
    ]
}

fn expand_font(values: &[String]) -> Vec<ExpandedDeclaration> {
    let mut style = "normal".to_string();
    let mut variant = "normal".to_string();
    let mut weight = "normal".to_string();
    let mut size = String::new();
    let mut line_height = "normal".to_string();
    let mut family = String::new();
    let size_keywords = [
        "xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "smaller", "larger",
    ];
    static SIZE_RE: OnceLock<Regex> = OnceLock::new();
    let size_re = SIZE_RE.get_or_init(|| Regex::new(r"^[\d.]+(px|pt|em|rem|%|vw|vh|ex|ch)$").unwrap());
    static WEIGHT_RE: OnceLock<Regex> = OnceLock::new();
    let weight_re = WEIGHT_RE.get_or_init(|| Regex::new(r"^[1-9]00$").unwrap());
    let mut i = 0;
    while i < values.len() {
        let v = &values[i];
        let lower = v.to_ascii_lowercase();
        if lower == "italic" || lower == "oblique" {
            style = lower.clone();
            i += 1;
            continue;
        }
        if lower == "small-caps" {
            variant = "small-caps".to_string();
            i += 1;
            continue;
        }
        if matches!(lower.as_str(), "bold" | "bolder" | "lighter") || weight_re.is_match(&lower) {
            weight = lower.clone();
            i += 1;
            continue;
        }
        let size_part = lower.split('/').next().unwrap_or("");
        let is_size = size_keywords.contains(&size_part)
            || size_re.is_match(size_part)
            || size_part.starts_with("calc(");
        if is_size {
            let mut candidate = v.clone();
            let mut next = i + 1;
            while candidate.matches('(').count() > candidate.matches(')').count() && next < values.len() {
                candidate.push(' ');
                candidate.push_str(&values[next]);
                next += 1;
            }
            if let Some(slash) = candidate.rfind('/') {
                let after = &candidate[slash + 1..];
                if !after.starts_with(')') {
                    size = candidate[..slash].to_string();
                    line_height = after.to_string();
                } else {
                    size = candidate;
                }
            } else {
                size = candidate;
            }
            family = values[next..].join(" ");
            break;
        }
        i += 1;
    }
    if size.is_empty() {
        return Vec::new();
    }
    vec![
        decl("font-style", style),
        decl("font-variant", variant),
        decl("font-weight", weight),
        decl("font-size", size),
        decl("line-height", line_height),
        decl(
            "font-family",
            if family.is_empty() {
                "sans-serif".to_string()
            } else {
                family
            },
        ),
    ]
}

fn expand_flex(values: &[String]) -> Vec<ExpandedDeclaration> {
    static NUM: OnceLock<Regex> = OnceLock::new();
    let num = NUM.get_or_init(|| Regex::new(r"^[\d.]+$").unwrap());
    match values.len() {
        1 => {
            let v = values[0].to_ascii_lowercase();
            match v.as_str() {
                "none" => vec![
                    decl("flex-grow", "0"),
                    decl("flex-shrink", "0"),
                    decl("flex-basis", "auto"),
                ],
                "auto" => vec![
                    decl("flex-grow", "1"),
                    decl("flex-shrink", "1"),
                    decl("flex-basis", "auto"),
                ],
                "initial" => vec![
                    decl("flex-grow", "0"),
                    decl("flex-shrink", "1"),
                    decl("flex-basis", "auto"),
                ],
                _ if num.is_match(&v) => vec![
                    decl("flex-grow", v),
                    decl("flex-shrink", "1"),
                    decl("flex-basis", "0%"),
                ],
                _ => vec![
                    decl("flex-grow", "1"),
                    decl("flex-shrink", "1"),
                    decl("flex-basis", values[0].clone()),
                ],
            }
        }
        2 => {
            if num.is_match(&values[0]) && num.is_match(&values[1]) {
                vec![
                    decl("flex-grow", values[0].clone()),
                    decl("flex-shrink", values[1].clone()),
                    decl("flex-basis", "0%"),
                ]
            } else {
                vec![
                    decl("flex-grow", values[0].clone()),
                    decl("flex-shrink", "1"),
                    decl("flex-basis", values[1].clone()),
                ]
            }
        }
        3 => vec![
            decl("flex-grow", values[0].clone()),
            decl("flex-shrink", values[1].clone()),
            decl("flex-basis", values[2].clone()),
        ],
        _ => Vec::new(),
    }
}

pub fn shorthand_longhands(property: &str) -> Option<&'static [&'static str]> {
    Some(match property {
        "margin" => &["margin-top", "margin-right", "margin-bottom", "margin-left"],
        "padding" => &["padding-top", "padding-right", "padding-bottom", "padding-left"],
        "border-width" => &[
            "border-top-width",
            "border-right-width",
            "border-bottom-width",
            "border-left-width",
        ],
        "border-style" => &[
            "border-top-style",
            "border-right-style",
            "border-bottom-style",
            "border-left-style",
        ],
        "border-color" => &[
            "border-top-color",
            "border-right-color",
            "border-bottom-color",
            "border-left-color",
        ],
        "border" => &[
            "border-top-width",
            "border-right-width",
            "border-bottom-width",
            "border-left-width",
            "border-top-style",
            "border-right-style",
            "border-bottom-style",
            "border-left-style",
            "border-top-color",
            "border-right-color",
            "border-bottom-color",
            "border-left-color",
        ],
        "border-radius" => &[
            "border-top-left-radius",
            "border-top-right-radius",
            "border-bottom-right-radius",
            "border-bottom-left-radius",
        ],
        "background" => &[
            "background-color",
            "background-image",
            "background-repeat",
            "background-position",
            "background-size",
        ],
        "font" => &[
            "font-style",
            "font-variant",
            "font-weight",
            "font-size",
            "line-height",
            "font-family",
        ],
        "flex" => &["flex-grow", "flex-shrink", "flex-basis"],
        "gap" | "grid-gap" => &["row-gap", "column-gap"],
        "overflow" => &["overflow-x", "overflow-y"],
        "list-style" => &["list-style-type", "list-style-position", "list-style-image"],
        "text-decoration" => &["text-decoration-line", "text-decoration-color"],
        "inset" => &["top", "right", "bottom", "left"],
        "inline-size" => &["width"],
        "block-size" => &["height"],
        "min-inline-size" => &["min-width"],
        "min-block-size" => &["min-height"],
        "max-inline-size" => &["max-width"],
        "max-block-size" => &["max-height"],
        "margin-inline" => &["margin-left", "margin-right"],
        "margin-block" => &["margin-top", "margin-bottom"],
        "padding-inline" => &["padding-left", "padding-right"],
        "padding-block" => &["padding-top", "padding-bottom"],
        "inset-inline" => &["left", "right"],
        "inset-block" => &["top", "bottom"],
        "border-inline-start" => &["border-left-width", "border-left-style", "border-left-color"],
        "border-inline-end" => &["border-right-width", "border-right-style", "border-right-color"],
        "border-block-start" => &["border-top-width", "border-top-style", "border-top-color"],
        "border-block-end" => &[
            "border-bottom-width",
            "border-bottom-style",
            "border-bottom-color",
        ],
        "grid-template" => &["grid-template-rows", "grid-template-columns"],
        _ => return None,
    })
}

/// Expand a declaration into longhand property/value pairs.
/// Unknown properties pass through unchanged.
pub fn expand_declaration(property_raw: &str, value_raw: &str) -> Vec<ExpandedDeclaration> {
    let trimmed_prop = property_raw.trim();
    let value = value_raw.trim();
    if trimmed_prop.is_empty() || value.is_empty() {
        return Vec::new();
    }
    if trimmed_prop.starts_with("--") {
        return vec![decl(trimmed_prop, value)];
    }
    let property = trimmed_prop.to_ascii_lowercase();
    let lower = value.to_ascii_lowercase();
    if is_global_keyword(&lower) {
        if let Some(affected) = shorthand_longhands(&property) {
            return affected.iter().map(|p| decl(p, lower.clone())).collect();
        }
        return vec![decl(&property, lower)];
    }
    let values = split_values(value);
    let names = ["top", "right", "bottom", "left"];
    let single = |p: &str, _v: &str| vec![decl(p, value.to_string())];
    match property.as_str() {
        "margin" | "padding" => box_sides(&property, &values).unwrap_or_else(|| vec![decl(&property, value)]),
        "inset" => box_sides("", &values).unwrap_or_default(),
        "border-width" | "border-style" | "border-color" => {
            let suffix = property.split('-').nth(1).unwrap_or("");
            let sides = box_sides("", &values).unwrap_or_default();
            sides
                .into_iter()
                .enumerate()
                .map(|(i, d)| decl(&format!("border-{}-{}", names[i], suffix), d.value))
                .collect()
        }
        "border" => parse_border_shorthand(None, &values).unwrap_or_else(|| vec![decl(&property, value)]),
        "border-top" | "border-right" | "border-bottom" | "border-left" => {
            let side = property.split('-').nth(1);
            parse_border_shorthand(side, &values).unwrap_or_else(|| vec![decl(&property, value)])
        }
        "border-radius" => {
            let horizontal = split_values(value.split('/').next().unwrap_or(""));
            if horizontal.is_empty() || horizontal.len() > 4 {
                return Vec::new();
            }
            let tl = &horizontal[0];
            let (tr, br, bl) = match horizontal.len() {
                1 => (tl, tl, tl),
                2 => (&horizontal[1], tl, &horizontal[1]),
                3 => (&horizontal[1], &horizontal[2], &horizontal[1]),
                _ => (&horizontal[1], &horizontal[2], &horizontal[3]),
            };
            vec![
                decl("border-top-left-radius", tl.clone()),
                decl("border-top-right-radius", tr.clone()),
                decl("border-bottom-right-radius", br.clone()),
                decl("border-bottom-left-radius", bl.clone()),
            ]
        }
        "background" => expand_background(&values),
        "background-position" => {
            if values.len() == 1 {
                let v = &values[0];
                if v.eq_ignore_ascii_case("top") || v.eq_ignore_ascii_case("bottom") {
                    vec![decl("background-position", format!("center {v}"))]
                } else {
                    vec![decl("background-position", format!("{v} center"))]
                }
            } else {
                vec![decl(
                    "background-position",
                    values[..2.min(values.len())].join(" "),
                )]
            }
        }
        "font" => expand_font(&values),
        "flex" => expand_flex(&values),
        "flex-flow" => {
            let mut out = Vec::new();
            for v in &values {
                let lv = v.to_ascii_lowercase();
                if ["row", "row-reverse", "column", "column-reverse"].contains(&lv.as_str()) {
                    out.push(decl("flex-direction", lv));
                } else if ["nowrap", "wrap", "wrap-reverse"].contains(&lv.as_str()) {
                    out.push(decl("flex-wrap", lv));
                }
            }
            out
        }
        "gap" | "grid-gap" => match values.len() {
            1 => vec![
                decl("row-gap", values[0].clone()),
                decl("column-gap", values[0].clone()),
            ],
            2 => vec![
                decl("row-gap", values[0].clone()),
                decl("column-gap", values[1].clone()),
            ],
            _ => Vec::new(),
        },
        "grid-template" => {
            let mut slash = None;
            let mut depth = 0i32;
            let mut quote: Option<char> = None;
            for (i, ch) in value.char_indices() {
                if let Some(q) = quote {
                    if ch == q {
                        quote = None;
                    }
                } else if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                } else if ch == '(' {
                    depth += 1;
                } else if ch == ')' {
                    depth = (depth - 1).max(0);
                } else if ch == '/' && depth == 0 {
                    slash = Some(i);
                    break;
                }
            }
            if let Some(at) = slash {
                let rows = value[..at].trim();
                let cols = value[at + 1..].trim();
                vec![
                    decl("grid-template-rows", if rows.is_empty() { "none" } else { rows }),
                    decl(
                        "grid-template-columns",
                        if cols.is_empty() { "none" } else { cols },
                    ),
                ]
            } else if lower == "none" {
                vec![
                    decl("grid-template-rows", "none"),
                    decl("grid-template-columns", "none"),
                ]
            } else {
                Vec::new()
            }
        }
        "inline-size" => vec![decl("width", value)],
        "block-size" => vec![decl("height", value)],
        "min-inline-size" => vec![decl("min-width", value)],
        "min-block-size" => vec![decl("min-height", value)],
        "max-inline-size" => vec![decl("max-width", value)],
        "max-block-size" => vec![decl("max-height", value)],
        "margin-inline-start" => vec![decl("margin-left", value)],
        "margin-inline-end" => vec![decl("margin-right", value)],
        "margin-block-start" => vec![decl("margin-top", value)],
        "margin-block-end" => vec![decl("margin-bottom", value)],
        "margin-inline" | "margin-block" | "padding-inline" | "padding-block" | "inset-inline"
        | "inset-block" => {
            let (a_prop, b_prop) = match property.as_str() {
                "margin-inline" => ("margin-left", "margin-right"),
                "margin-block" => ("margin-top", "margin-bottom"),
                "padding-inline" => ("padding-left", "padding-right"),
                "padding-block" => ("padding-top", "padding-bottom"),
                "inset-inline" => ("left", "right"),
                _ => ("top", "bottom"),
            };
            if values.is_empty() {
                return Vec::new();
            }
            let a = values[0].clone();
            let b = values.get(1).cloned().unwrap_or_else(|| a.clone());
            vec![decl(a_prop, a), decl(b_prop, b)]
        }
        "padding-inline-start" => vec![decl("padding-left", value)],
        "padding-inline-end" => vec![decl("padding-right", value)],
        "padding-block-start" => vec![decl("padding-top", value)],
        "padding-block-end" => vec![decl("padding-bottom", value)],
        "inset-inline-start" => vec![decl("left", value)],
        "inset-inline-end" => vec![decl("right", value)],
        "inset-block-start" => vec![decl("top", value)],
        "inset-block-end" => vec![decl("bottom", value)],
        "border-inline-start" => parse_border_shorthand(Some("left"), &values).unwrap_or_default(),
        "border-inline-end" => parse_border_shorthand(Some("right"), &values).unwrap_or_default(),
        "border-block-start" => parse_border_shorthand(Some("top"), &values).unwrap_or_default(),
        "border-block-end" => parse_border_shorthand(Some("bottom"), &values).unwrap_or_default(),
        "border-inline-start-width" => vec![decl("border-left-width", value)],
        "border-inline-end-width" => vec![decl("border-right-width", value)],
        "border-block-start-width" => vec![decl("border-top-width", value)],
        "border-block-end-width" => vec![decl("border-bottom-width", value)],
        "border-inline-start-color" => vec![decl("border-left-color", value)],
        "border-inline-end-color" => vec![decl("border-right-color", value)],
        "border-block-start-color" => vec![decl("border-top-color", value)],
        "border-block-end-color" => vec![decl("border-bottom-color", value)],
        "grid-column" | "grid-row" => vec![decl(&property, values.join(" "))],
        "overflow" => {
            let x = values.first().cloned().unwrap_or_default();
            let y = values.get(1).cloned().unwrap_or_else(|| x.clone());
            vec![decl("overflow-x", x), decl("overflow-y", y)]
        }
        "list-style" => {
            let mut ty = "disc".to_string();
            let mut pos = "outside".to_string();
            let mut img = "none".to_string();
            for v in &values {
                let lv = v.to_ascii_lowercase();
                if lv == "inside" || lv == "outside" {
                    pos = lv;
                } else if lv == "none" {
                    if ty == "disc" {
                        ty = "none".into();
                    } else {
                        img = "none".into();
                    }
                } else if lv.starts_with("url(") {
                    img = v.clone();
                } else {
                    ty = lv;
                }
            }
            vec![
                decl("list-style-type", ty),
                decl("list-style-position", pos),
                decl("list-style-image", img),
            ]
        }
        "text-decoration" => {
            let mut line = "none".to_string();
            let mut color = "currentcolor".to_string();
            for v in &values {
                let lv = v.to_ascii_lowercase();
                if ["none", "underline", "overline", "line-through"].contains(&lv.as_str()) {
                    line = lv;
                } else if lv == "currentcolor" || parse_color(v, None, "light").is_some() {
                    color = v.clone();
                }
            }
            vec![
                decl("text-decoration-line", line),
                decl("text-decoration-color", color),
            ]
        }
        "outline" => match parse_border_shorthand(None, &values) {
            Some(r) => r
                .into_iter()
                .filter(|d| d.property.starts_with("border-top-"))
                .map(|d| decl(&d.property.replace("border-top-", "outline-"), d.value))
                .collect(),
            None => Vec::new(),
        },
        "place-items" | "place-content" => {
            let (a_prop, b_prop) = if property == "place-items" {
                ("align-items", "justify-items")
            } else {
                ("align-content", "justify-content")
            };
            let a = values.first().cloned().unwrap_or_default();
            let b = values.get(1).cloned().unwrap_or_else(|| a.clone());
            vec![decl(a_prop, a), decl(b_prop, b)]
        }
        "border-collapse" => vec![decl("border-collapse", lower)],
        _ => single(&property, value),
    }
}

pub fn is_inherited(property: &str) -> bool {
    matches!(
        property,
        "color"
            | "font-family"
            | "font-size"
            | "font-weight"
            | "font-style"
            | "font-variant"
            | "line-height"
            | "text-align"
            | "text-indent"
            | "text-transform"
            | "text-shadow"
            | "letter-spacing"
            | "word-spacing"
            | "white-space"
            | "word-break"
            | "overflow-wrap"
            | "direction"
            | "visibility"
            | "list-style-type"
            | "list-style-position"
            | "list-style-image"
            | "border-collapse"
            | "border-spacing"
            | "caption-side"
            | "quotes"
            | "cursor"
            | "pointer-events"
            | "tab-size"
            | "hyphens"
    )
}

/// Initial values for longhand properties used by the engine.
pub fn initial_value(property: &str) -> Option<&'static str> {
    Some(match property {
        "display" => "inline",
        "position" => "static",
        "float" => "none",
        "clear" => "none",
        "box-sizing" => "content-box",
        "width" => "auto",
        "height" => "auto",
        "min-width" => "auto",
        "min-height" => "auto",
        "max-width" => "none",
        "max-height" => "none",
        "top" | "right" | "bottom" | "left" => "auto",
        "z-index" => "auto",
        "margin" => "0",
        "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => "0",
        "padding" => "0",
        "padding-top" | "padding-right" | "padding-bottom" | "padding-left" => "0",
        "border-top-width" | "border-right-width" | "border-bottom-width" | "border-left-width" => "medium",
        "border-top-style" | "border-right-style" | "border-bottom-style" | "border-left-style" => "none",
        "border-top-color" | "border-right-color" | "border-bottom-color" | "border-left-color" => {
            "currentcolor"
        }
        "border-top-left-radius"
        | "border-top-right-radius"
        | "border-bottom-right-radius"
        | "border-bottom-left-radius" => "0",
        "outline-width" => "medium",
        "outline-style" => "none",
        "outline-color" => "currentcolor",
        "background-color" => "transparent",
        "background-image" => "none",
        "background-repeat" => "repeat",
        "background-position" => "0% 0%",
        "background-size" => "auto",
        "mask-image" => "none",
        "-webkit-mask-image" => "none",
        "mask-size" => "auto",
        "mask-repeat" => "repeat",
        "mask-position" => "0% 0%",
        "color" => "rgb(0, 0, 0)",
        "font-family" => "sans-serif",
        "font-size" => "16px",
        "font-weight" => "400",
        "font-style" => "normal",
        "font-variant" => "normal",
        "line-height" => "normal",
        "text-align" => "left",
        "text-decoration-line" => "none",
        "text-decoration-color" => "currentcolor",
        "text-indent" => "0",
        "text-transform" => "none",
        "letter-spacing" => "normal",
        "word-spacing" => "normal",
        "white-space" => "normal",
        "word-break" => "normal",
        "overflow-wrap" => "normal",
        "vertical-align" => "baseline",
        "overflow" => "visible",
        "overflow-x" | "overflow-y" => "visible",
        "visibility" => "visible",
        "opacity" => "1",
        "aspect-ratio" => "auto",
        "container-type" => "normal",
        "container-name" => "none",
        "fill" => "black",
        "stroke" => "none",
        "stroke-width" => "1",
        "fill-rule" => "nonzero",
        "z-index-auto" => "auto",
        "flex-direction" => "row",
        "flex-wrap" => "nowrap",
        "justify-content" => "flex-start",
        "align-items" => "stretch",
        "align-content" => "stretch",
        "align-self" => "auto",
        "justify-items" => "stretch",
        "flex-grow" => "0",
        "flex-shrink" => "1",
        "flex-basis" => "auto",
        "order" => "0",
        "row-gap" | "column-gap" => "0",
        "list-style-type" => "disc",
        "list-style-position" => "outside",
        "list-style-image" => "none",
        "grid-template-columns" | "grid-template-rows" | "grid-template-areas" => "none",
        "grid-area" | "grid-column" | "grid-row" => "auto",
        "grid-auto-flow" => "row",
        "grid-auto-rows" | "grid-auto-columns" => "auto",
        "border-collapse" => "separate",
        "border-spacing" => "0",
        "caption-side" => "top",
        "table-layout" => "auto",
        "outline-offset" => "0",
        "text-overflow" => "clip",
        "cursor" => "auto",
        "content" => "normal",
        "pointer-events" => "auto",
        "box-shadow" => "none",
        "text-shadow" => "none",
        "object-fit" => "fill",
        "direction" => "ltr",
        _ => return None,
    })
}

pub fn is_known_property(property: &str) -> bool {
    !matches!(property, "z-index-auto" | "margin" | "padding" | "overflow")
        && initial_value(property).is_some()
}

/// Keys iterated by the cascade, in the same order as the v1 engine.
pub fn initial_properties() -> Vec<&'static str> {
    let mut out = vec![
        "display",
        "position",
        "float",
        "clear",
        "box-sizing",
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
        "z-index",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "border-top-width",
        "border-right-width",
        "border-bottom-width",
        "border-left-width",
        "border-top-style",
        "border-right-style",
        "border-bottom-style",
        "border-left-style",
        "border-top-color",
        "border-right-color",
        "border-bottom-color",
        "border-left-color",
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
        "outline-width",
        "outline-style",
        "outline-color",
        "background-color",
        "background-image",
        "background-repeat",
        "background-position",
        "background-size",
        "mask-image",
        "-webkit-mask-image",
        "mask-size",
        "mask-repeat",
        "mask-position",
    ];
    for p in [
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "font-variant",
        "line-height",
        "text-align",
        "text-decoration-line",
        "text-decoration-color",
        "text-indent",
        "text-transform",
        "letter-spacing",
        "word-spacing",
        "white-space",
        "word-break",
        "overflow-wrap",
        "vertical-align",
        "overflow-x",
        "overflow-y",
        "visibility",
        "opacity",
        "aspect-ratio",
        "container-type",
        "container-name",
        "fill",
        "stroke",
        "stroke-width",
        "fill-rule",
        "flex-direction",
        "flex-wrap",
        "justify-content",
        "align-items",
        "align-content",
        "align-self",
        "justify-items",
        "flex-grow",
        "flex-shrink",
        "flex-basis",
        "order",
        "row-gap",
        "column-gap",
        "list-style-type",
        "list-style-position",
        "list-style-image",
        "grid-template-columns",
        "grid-template-rows",
        "grid-template-areas",
        "grid-area",
        "grid-auto-flow",
        "grid-auto-rows",
        "grid-auto-columns",
        "grid-column",
        "grid-row",
        "border-collapse",
        "border-spacing",
        "caption-side",
        "table-layout",
        "outline-offset",
        "text-overflow",
        "cursor",
        "content",
        "pointer-events",
        "box-shadow",
        "text-shadow",
        "object-fit",
        "direction",
    ] {
        out.push(p);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(pairs: Vec<ExpandedDeclaration>) -> Vec<String> {
        pairs.into_iter().map(|d| d.value).collect()
    }

    #[test]
    fn expands_box_border_and_radius_shorthands() {
        assert_eq!(
            values(expand_declaration("margin", "1px 2px")),
            ["1px", "2px", "1px", "2px"]
        );
        assert_eq!(
            values(expand_declaration("padding", "1px 2px 3px")),
            ["1px", "2px", "3px", "2px"]
        );
        assert_eq!(
            expand_declaration("padding", "1px 2px 3px 4px")
                .iter()
                .map(|d| d.property.clone())
                .collect::<Vec<_>>(),
            ["padding-top", "padding-right", "padding-bottom", "padding-left"]
        );
        assert_eq!(expand_declaration("padding", "1px 2px 3px 4px 5px").len(), 1);
        let b = expand_declaration("border", "2px solid red");
        assert_eq!(b.len(), 12);
        assert_eq!(
            b.iter().find(|d| d.property == "border-top-width").unwrap().value,
            "2px"
        );
        assert_eq!(
            b.iter()
                .find(|d| d.property == "border-left-style")
                .unwrap()
                .value,
            "solid"
        );
        assert_eq!(
            b.iter()
                .find(|d| d.property == "border-bottom-color")
                .unwrap()
                .value,
            "red"
        );
        let bt = expand_declaration("border-top", "thin dashed #00f");
        assert_eq!(bt.len(), 3);
        assert_eq!(
            bt[0],
            ExpandedDeclaration {
                property: "border-top-width".into(),
                value: "1px".into()
            }
        );
        assert_eq!(
            values(expand_declaration("border-radius", "4px 8px")),
            ["4px", "8px", "4px", "8px"]
        );
        let o = expand_declaration("outline", "1px solid black");
        assert_eq!(
            o.iter().map(|d| d.property.clone()).collect::<Vec<_>>(),
            ["outline-width", "outline-style", "outline-color"]
        );
    }

    #[test]
    fn expands_background_font_and_other_shorthands() {
        let bg = expand_declaration("background", "#fff url(a.png) no-repeat center");
        let get = |p: &str| bg.iter().find(|d| d.property == p).unwrap().value.clone();
        assert_eq!(get("background-color"), "#fff");
        assert_eq!(get("background-image"), "url(a.png)");
        assert_eq!(get("background-repeat"), "no-repeat");
        assert_eq!(get("background-position"), "center center");
        let font = expand_declaration("font", "italic bold 16px/1.5 \"Inter\", sans-serif");
        let get = |p: &str| font.iter().find(|d| d.property == p).unwrap().value.clone();
        assert_eq!(get("font-style"), "italic");
        assert_eq!(get("font-weight"), "bold");
        assert_eq!(get("font-size"), "16px");
        assert_eq!(get("line-height"), "1.5");
        assert_eq!(get("font-family"), "\"Inter\", sans-serif");
        assert!(expand_declaration("font", "nonsense").is_empty());
        assert_eq!(values(expand_declaration("flex", "1")), ["1", "1", "0%"]);
        assert_eq!(values(expand_declaration("flex", "none")), ["0", "0", "auto"]);
        assert_eq!(
            values(expand_declaration("flex", "2 0 100px")),
            ["2", "0", "100px"]
        );
        assert_eq!(values(expand_declaration("gap", "4px 8px")), ["4px", "8px"]);
        assert_eq!(
            expand_declaration("overflow", "hidden")
                .iter()
                .map(|d| d.property.clone())
                .collect::<Vec<_>>(),
            ["overflow-x", "overflow-y"]
        );
        let ls = expand_declaration("list-style", "square inside");
        assert_eq!(
            ls[0],
            ExpandedDeclaration {
                property: "list-style-type".into(),
                value: "square".into()
            }
        );
        assert_eq!(
            ls[1],
            ExpandedDeclaration {
                property: "list-style-position".into(),
                value: "inside".into()
            }
        );
        let td = expand_declaration("text-decoration", "underline red");
        assert_eq!(td[0].value, "underline");
        assert_eq!(td[1].value, "red");
    }

    #[test]
    fn propagates_global_keywords_and_custom_properties() {
        let r = expand_declaration("margin", "inherit");
        assert!(r.iter().all(|d| d.value == "inherit"));
        assert_eq!(r.len(), 4);
        assert_eq!(
            expand_declaration("--brand", "  #FBD020 "),
            vec![ExpandedDeclaration {
                property: "--brand".into(),
                value: "#FBD020".into()
            }]
        );
    }
}
