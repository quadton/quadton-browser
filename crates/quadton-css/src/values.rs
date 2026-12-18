//! CSS value parsing: colours, lengths, calc()/min()/max()/clamp().

use std::sync::OnceLock;

use regex::Regex;

use crate::colors_data::NAMED_COLORS;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: f64,
}

pub const WHITE: Rgba = Rgba {
    r: 255,
    g: 255,
    b: 255,
    a: 1.0,
};
pub const BLACK: Rgba = Rgba {
    r: 0,
    g: 0,
    b: 0,
    a: 1.0,
};

fn clamp(v: f64, min: f64, max: f64) -> f64 {
    v.min(max).max(min)
}

fn js_parse_float(raw: &str) -> f64 {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?").unwrap());
    let t = raw.trim();
    re.find(t)
        .and_then(|m| m.as_str().parse::<f64>().ok())
        .unwrap_or(f64::NAN)
}

fn hue_to_rgb(p: f64, q: f64, mut t: f64) -> f64 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 1.0 / 2.0 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

pub fn hsl_to_rgb(h: f64, s: f64, l: f64) -> [u8; 3] {
    let hh = (((h % 360.0) + 360.0) % 360.0) / 360.0;
    let ss = clamp(s, 0.0, 1.0);
    let ll = clamp(l, 0.0, 1.0);
    if ss == 0.0 {
        let v = (ll * 255.0).round() as u8;
        return [v, v, v];
    }
    let q = if ll < 0.5 {
        ll * (1.0 + ss)
    } else {
        ll + ss - ll * ss
    };
    let p = 2.0 * ll - q;
    [
        (hue_to_rgb(p, q, hh + 1.0 / 3.0) * 255.0).round() as u8,
        (hue_to_rgb(p, q, hh) * 255.0).round() as u8,
        (hue_to_rgb(p, q, hh - 1.0 / 3.0) * 255.0).round() as u8,
    ]
}

fn parse_hex(hex: &str) -> Option<Rgba> {
    let h = hex.strip_prefix('#').unwrap_or(hex);
    if h.is_empty() || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |s: &str| u8::from_str_radix(s, 16).ok();
    match h.len() {
        3 | 4 => {
            let r = byte(&h[0..1].repeat(2))?;
            let g = byte(&h[1..2].repeat(2))?;
            let b = byte(&h[2..3].repeat(2))?;
            let a = if h.len() == 4 {
                byte(&h[3..4].repeat(2))? as f64 / 255.0
            } else {
                1.0
            };
            Some(Rgba { r, g, b, a })
        }
        6 | 8 => {
            let r = byte(&h[0..2])?;
            let g = byte(&h[2..4])?;
            let b = byte(&h[4..6])?;
            let a = if h.len() == 8 {
                byte(&h[6..8])? as f64 / 255.0
            } else {
                1.0
            };
            Some(Rgba { r, g, b, a })
        }
        _ => None,
    }
}

fn lookup_named(name: &str) -> Option<&'static str> {
    NAMED_COLORS
        .binary_search_by(|(key, _)| key.cmp(&name))
        .ok()
        .map(|idx| NAMED_COLORS[idx].1)
}

/// Split on a single-character separator at parenthesis depth zero.
pub(crate) fn split_top_level(input: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth: i32 = 0;
    let mut cur = String::new();
    for ch in input.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if ch == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    out.push(cur);
    out
}

fn split_args(inner: &str) -> (Vec<String>, Option<String>) {
    let trimmed = inner.trim();
    if trimmed.contains(',') {
        let parts: Vec<String> = trimmed.split(',').map(|s| s.trim().to_string()).collect();
        let alpha = parts.get(3).cloned();
        return (parts.into_iter().take(3).collect(), alpha);
    }
    let mut halves = trimmed.split('/');
    let main = halves.next().unwrap_or("").trim();
    let alpha = halves.next().map(|s| s.trim().to_string());
    let mut parts = Vec::new();
    let mut depth: i32 = 0;
    let mut cur = String::new();
    for ch in main.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if ch.is_whitespace() && depth == 0 {
            if !cur.is_empty() {
                parts.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    (parts.into_iter().take(3).collect(), alpha)
}

fn parse_alpha(raw: Option<&str>) -> f64 {
    let Some(raw) = raw else { return 1.0 };
    let t = raw.trim();
    if t.is_empty() {
        return 1.0;
    }
    if let Some(pct) = t.strip_suffix('%') {
        return clamp(js_parse_float(pct) / 100.0, 0.0, 1.0);
    }
    let v = js_parse_float(t);
    if v.is_nan() {
        1.0
    } else {
        clamp(v, 0.0, 1.0)
    }
}

fn parse_hue(raw: &str) -> f64 {
    let t = raw.trim().to_ascii_lowercase();
    let v = js_parse_float(&t);
    if t.ends_with("rad") {
        (v * 180.0) / std::f64::consts::PI
    } else if t.ends_with("grad") {
        v * 0.9
    } else if t.ends_with("turn") {
        v * 360.0
    } else {
        v
    }
}

fn parse_channel(raw: &str) -> u8 {
    let t = raw.trim();
    let v = if let Some(pct) = t.strip_suffix('%') {
        clamp((js_parse_float(pct) / 100.0 * 255.0).round(), 0.0, 255.0)
    } else {
        clamp(js_parse_float(t).round(), 0.0, 255.0)
    };
    v as u8
}

/// Parse a CSS color. Returns None when the value is not a colour.
pub fn parse_color(input: &str, current_color: Option<Rgba>, scheme: &str) -> Option<Rgba> {
    let s = input.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    if s == "currentcolor" {
        return Some(current_color.unwrap_or(BLACK));
    }
    if s.starts_with("light-dark(") && s.ends_with(')') {
        let args = split_top_level(&s[11..s.len() - 1], ',');
        if args.len() < 2 {
            return parse_color(
                args.first().map(String::as_str).unwrap_or(""),
                current_color,
                scheme,
            );
        }
        return parse_color(
            if scheme == "dark" { &args[1] } else { &args[0] },
            current_color,
            scheme,
        );
    }
    if s == "transparent" {
        return Some(Rgba {
            r: 0,
            g: 0,
            b: 0,
            a: 0.0,
        });
    }
    if s.starts_with('#') {
        return parse_hex(&s);
    }
    if let Some(hex) = lookup_named(&s) {
        if hex != "currentcolor" {
            return parse_hex(hex);
        }
    }
    static FN: OnceLock<Regex> = OnceLock::new();
    let re = FN.get_or_init(|| Regex::new(r"^(rgba?|hsla?)\(([^)]*)\)$").unwrap());
    let caps = re.captures(&s)?;
    let name = caps.get(1).unwrap().as_str();
    let inner = caps.get(2).unwrap().as_str();
    let (parts, alpha) = split_args(inner);
    if parts.len() < 3 {
        return None;
    }
    if name.starts_with("rgb") {
        return Some(Rgba {
            r: parse_channel(&parts[0]),
            g: parse_channel(&parts[1]),
            b: parse_channel(&parts[2]),
            a: parse_alpha(alpha.as_deref()),
        });
    }
    let h = parse_hue(&parts[0]);
    let sat = js_parse_float(parts[1].trim_end_matches('%')) / 100.0;
    let l = js_parse_float(parts[2].trim_end_matches('%')) / 100.0;
    let [r, g, b] = hsl_to_rgb(h, sat, l);
    Some(Rgba {
        r,
        g,
        b,
        a: parse_alpha(alpha.as_deref()),
    })
}

pub fn color_to_css(c: Rgba) -> String {
    if c.a >= 1.0 {
        format!("rgb({}, {}, {})", c.r, c.g, c.b)
    } else {
        let alpha = (c.a * 1000.0).round() / 1000.0;
        format!("rgba({}, {}, {}, {})", c.r, c.g, c.b, alpha)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct LengthContext {
    pub font_size: f64,
    pub root_font_size: f64,
    pub viewport_width: f64,
    pub viewport_height: f64,
    /// Base for percentages. None means percentages cannot resolve.
    pub percent_base: Option<f64>,
    pub container_width: Option<f64>,
    pub container_height: Option<f64>,
}

fn unit_factor(unit: &str) -> Option<f64> {
    Some(match unit {
        "px" => 1.0,
        "pt" => 4.0 / 3.0,
        "pc" => 16.0,
        "in" => 96.0,
        "cm" => 96.0 / 2.54,
        "mm" => 96.0 / 25.4,
        "q" => 96.0 / 101.6,
        _ => return None,
    })
}

/// Resolve a single length token (no calc) to px, or None if not a length.
pub fn resolve_length(raw: &str, ctx: LengthContext) -> Option<f64> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    if s == "0" {
        return Some(0.0);
    }
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q|em|rem|%|vw|vh|vmin|vmax|ch|ex|cqw|cqh|cqi|cqb|cqmin|cqmax)$")
            .unwrap()
    });
    let caps = re.captures(&s)?;
    let value: f64 = caps.get(1)?.as_str().parse().ok()?;
    let unit = caps.get(2)?.as_str();
    if let Some(factor) = unit_factor(unit) {
        return Some(value * factor);
    }
    let cw = ctx.container_width.unwrap_or(ctx.viewport_width);
    let ch = ctx.container_height.unwrap_or(ctx.viewport_height);
    Some(match unit {
        "em" => value * ctx.font_size,
        "rem" => value * ctx.root_font_size,
        "ch" => value * ctx.font_size * 0.6,
        "ex" => value * ctx.font_size * 0.52,
        "%" => (value / 100.0) * ctx.percent_base?,
        "vw" => (value / 100.0) * ctx.viewport_width,
        "vh" => (value / 100.0) * ctx.viewport_height,
        "vmin" => (value / 100.0) * ctx.viewport_width.min(ctx.viewport_height),
        "vmax" => (value / 100.0) * ctx.viewport_width.max(ctx.viewport_height),
        "cqw" | "cqi" => (value / 100.0) * cw,
        "cqh" | "cqb" => (value / 100.0) * ch,
        "cqmin" => (value / 100.0) * cw.min(ch),
        "cqmax" => (value / 100.0) * cw.max(ch),
        _ => return None,
    })
}

pub fn is_percent(raw: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^[+-]?(?:\d+\.?\d*|\.\d+)%$").unwrap());
    re.is_match(raw.trim())
}

/// Evaluate a length expression that may contain calc(), min(), max() or clamp().
pub fn evaluate_length(raw: &str, ctx: LengthContext) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("calc(") && s.ends_with(')') {
        return eval_calc(&s[5..s.len() - 1], ctx);
    }
    if (lower.starts_with("min(") || lower.starts_with("max(")) && s.ends_with(')') {
        let args: Vec<Option<f64>> = split_top_level(&s[4..s.len() - 1], ',')
            .iter()
            .map(|a| evaluate_length(a, ctx))
            .collect();
        if args.iter().any(Option::is_none) {
            return None;
        }
        let vals: Vec<f64> = args.into_iter().flatten().collect();
        if lower.starts_with("min(") {
            return vals.into_iter().reduce(f64::min);
        }
        return vals.into_iter().reduce(f64::max);
    }
    if lower.starts_with("clamp(") && s.ends_with(')') {
        let args: Vec<Option<f64>> = split_top_level(&s[6..s.len() - 1], ',')
            .iter()
            .map(|a| evaluate_length(a, ctx))
            .collect();
        if args.iter().any(Option::is_none) || args.len() < 3 {
            return None;
        }
        let lo = args[0]?;
        let val = args[1]?;
        let hi = args[2]?;
        return Some(lo.max(val.min(hi)));
    }
    resolve_length(s, ctx)
}

fn eval_calc(expr: &str, ctx: LengthContext) -> Option<f64> {
    let s = expr;
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let skip_ws = |i: &mut usize| {
        while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
            *i += 1;
        }
    };

    fn parse_expr(s: &str, bytes: &[u8], i: &mut usize, ctx: LengthContext) -> Option<f64> {
        let mut left = parse_term(s, bytes, i, ctx)?;
        loop {
            while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
                *i += 1;
            }
            let ch = bytes.get(*i).copied();
            if ch == Some(b'+') || ch == Some(b'-') {
                *i += 1;
                let right = parse_term(s, bytes, i, ctx)?;
                left = if ch == Some(b'+') {
                    left + right
                } else {
                    left - right
                };
            } else {
                break;
            }
        }
        Some(left)
    }

    fn parse_term(s: &str, bytes: &[u8], i: &mut usize, ctx: LengthContext) -> Option<f64> {
        let mut left = parse_factor(s, bytes, i, ctx)?;
        loop {
            while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
                *i += 1;
            }
            let ch = bytes.get(*i).copied();
            if ch == Some(b'*') || ch == Some(b'/') {
                *i += 1;
                let right = parse_factor(s, bytes, i, ctx)?;
                if ch == Some(b'/') && right == 0.0 {
                    return None;
                }
                left = if ch == Some(b'*') {
                    left * right
                } else {
                    left / right
                };
            } else {
                break;
            }
        }
        Some(left)
    }

    fn parse_factor(s: &str, bytes: &[u8], i: &mut usize, ctx: LengthContext) -> Option<f64> {
        while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
            *i += 1;
        }
        if bytes.get(*i) == Some(&b'(') {
            *i += 1;
            let v = parse_expr(s, bytes, i, ctx)?;
            while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
                *i += 1;
            }
            if bytes.get(*i) != Some(&b')') {
                return None;
            }
            *i += 1;
            return Some(v);
        }
        let rest = &s[*i..];
        let lower = rest.to_ascii_lowercase();
        let fn_name = ["calc(", "min(", "max(", "clamp("]
            .iter()
            .find(|name| lower.starts_with(**name));
        if let Some(name) = fn_name {
            let start = *i;
            let mut depth = 0i32;
            let mut j = start + name.len() - 1;
            while j < bytes.len() {
                if bytes[j] == b'(' {
                    depth += 1;
                } else if bytes[j] == b')' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                j += 1;
            }
            if j >= bytes.len() {
                return None;
            }
            let sub = &s[start..=j];
            *i = j + 1;
            return evaluate_length(sub, ctx);
        }
        static NUM: OnceLock<Regex> = OnceLock::new();
        let re = NUM.get_or_init(|| {
            Regex::new(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(px|pt|pc|in|cm|mm|q|em|rem|%|vw|vh|vmin|vmax|ch|ex|cqw|cqh|cqi|cqb|cqmin|cqmax)?").unwrap()
        });
        let m = re.find(rest)?;
        *i += m.as_str().len();
        if m.as_str()
            .chars()
            .last()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '%')
        {
            resolve_length(m.as_str(), ctx)
        } else {
            m.as_str().parse::<f64>().ok()
        }
    }

    let result = parse_expr(s, bytes, &mut i, ctx)?;
    skip_ws(&mut i);
    if i == bytes.len() {
        Some(result)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> LengthContext {
        LengthContext {
            font_size: 20.0,
            root_font_size: 16.0,
            viewport_width: 1000.0,
            viewport_height: 500.0,
            percent_base: Some(400.0),
            container_width: None,
            container_height: None,
        }
    }

    #[test]
    fn parses_colours() {
        let c = |s: &str| parse_color(s, None, "light").unwrap();
        assert_eq!(
            c("#f00"),
            Rgba {
                r: 255,
                g: 0,
                b: 0,
                a: 1.0
            }
        );
        let eight = c("#ff000080");
        assert_eq!((eight.r, eight.g, eight.b), (255, 0, 0));
        assert!((eight.a - 128.0 / 255.0).abs() < 1e-12);
        assert_eq!(
            c("rgb(10, 20, 30)"),
            Rgba {
                r: 10,
                g: 20,
                b: 30,
                a: 1.0
            }
        );
        assert_eq!(
            c("rgba(10,20,30,0.5)"),
            Rgba {
                r: 10,
                g: 20,
                b: 30,
                a: 0.5
            }
        );
        assert_eq!(
            c("rgb(10 20 30 / 50%)"),
            Rgba {
                r: 10,
                g: 20,
                b: 30,
                a: 0.5
            }
        );
        assert_eq!(
            c("hsl(0, 100%, 50%)"),
            Rgba {
                r: 255,
                g: 0,
                b: 0,
                a: 1.0
            }
        );
        assert_eq!(
            c("hsl(120 100% 25%)"),
            Rgba {
                r: 0,
                g: 128,
                b: 0,
                a: 1.0
            }
        );
        assert_eq!(
            c("rebeccapurple"),
            Rgba {
                r: 102,
                g: 51,
                b: 153,
                a: 1.0
            }
        );
        assert_eq!(
            c("transparent"),
            Rgba {
                r: 0,
                g: 0,
                b: 0,
                a: 0.0
            }
        );
        assert_eq!(
            parse_color(
                "currentColor",
                Some(Rgba {
                    r: 1,
                    g: 2,
                    b: 3,
                    a: 1.0
                }),
                "light"
            )
            .unwrap(),
            Rgba {
                r: 1,
                g: 2,
                b: 3,
                a: 1.0
            }
        );
        assert!(parse_color("notacolor", None, "light").is_none());
        assert_eq!(
            color_to_css(Rgba {
                r: 1,
                g: 2,
                b: 3,
                a: 0.5
            }),
            "rgba(1, 2, 3, 0.5)"
        );
        assert_eq!(
            color_to_css(Rgba {
                r: 1,
                g: 2,
                b: 3,
                a: 1.0
            }),
            "rgb(1, 2, 3)"
        );
    }

    #[test]
    fn resolves_lengths_and_math() {
        let c = ctx();
        assert_eq!(evaluate_length("10px", c), Some(10.0));
        assert_eq!(evaluate_length("2em", c), Some(40.0));
        assert_eq!(evaluate_length("2rem", c), Some(32.0));
        assert_eq!(evaluate_length("50%", c), Some(200.0));
        assert_eq!(evaluate_length("10vw", c), Some(100.0));
        assert_eq!(evaluate_length("10vh", c), Some(50.0));
        assert_eq!(evaluate_length("5vmin", c), Some(25.0));
        assert_eq!(evaluate_length("5vmax", c), Some(50.0));
        assert!((evaluate_length("12pt", c).unwrap() - 16.0).abs() < 1e-9);
        assert_eq!(evaluate_length("calc(100% - 2 * 10px)", c), Some(380.0));
        assert_eq!(evaluate_length("calc((100% - 40px) / 2)", c), Some(180.0));
        assert_eq!(evaluate_length("min(10px, 2em)", c), Some(10.0));
        assert_eq!(evaluate_length("max(10px, 2em)", c), Some(40.0));
        assert_eq!(evaluate_length("clamp(10px, 100px, 2em)", c), Some(40.0));
        assert_eq!(evaluate_length("calc(10vw + 1em)", c), Some(120.0));
        assert_eq!(evaluate_length("auto", c), None);
        assert_eq!(evaluate_length("calc(10px + )", c), None);
        let mut no_pct = c;
        no_pct.percent_base = None;
        assert_eq!(evaluate_length("50%", no_pct), None);
    }
}
