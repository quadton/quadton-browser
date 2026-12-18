//! CSS stylesheet and declaration parser with error recovery.

use regex::Regex;
use std::sync::OnceLock;

use crate::properties::expand_declaration;
use crate::selectors::{parse_selector_list, SelectorList};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CssDeclaration {
    pub property: String,
    pub value: String,
    pub important: bool,
}

#[derive(Debug, Clone)]
pub struct StyleRule {
    pub selector_text: String,
    pub selectors: SelectorList,
    pub declarations: Vec<CssDeclaration>,
    pub order: i32,
}

#[derive(Debug, Clone)]
pub struct MediaRule {
    pub query: String,
    pub rules: Vec<CssRule>,
}

#[derive(Debug, Clone)]
pub struct OtherRule {
    pub name: String,
    pub prelude: String,
}

#[derive(Debug, Clone)]
pub enum CssRule {
    Style(StyleRule),
    Media(MediaRule),
    Other(OtherRule),
}

#[derive(Debug, Clone, Default)]
pub struct MediaEnv {
    pub width: f64,
    pub height: f64,
    pub prefers_color_scheme: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedStylesheet {
    pub rules: Vec<CssRule>,
    pub next_order: i32,
}

/// Remove comments while respecting strings.
pub fn strip_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let chars: Vec<char> = css.chars().collect();
    let mut i = 0;
    let mut quote: Option<char> = None;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            out.push(ch);
            if ch == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && chars.get(i + 1) == Some(&'*') {
            let mut j = i + 2;
            while j + 1 < chars.len() && !(chars[j] == '*' && chars[j + 1] == '/') {
                j += 1;
            }
            i = if j + 1 < chars.len() { j + 2 } else { chars.len() };
            out.push(' ');
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

/// Find the character index of the matching close brace for the '{' at `open`.
fn find_block_end(chars: &[char], open: usize) -> usize {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut i = open;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            if ch == '\\' {
                i += 1;
            } else if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            i += 1;
            continue;
        }
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return i;
            }
        }
        i += 1;
    }
    chars.len()
}

fn split_declarations(block: &str) -> Vec<String> {
    let mut pieces = Vec::new();
    let chars: Vec<char> = block.chars().collect();
    let mut cur = String::new();
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            cur.push(ch);
            if ch == '\\' && i + 1 < chars.len() {
                i += 1;
                cur.push(chars[i]);
            } else if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            cur.push(ch);
        } else if ch == '(' || ch == '{' || ch == '[' {
            depth += 1;
            cur.push(ch);
        } else if ch == ')' || ch == '}' || ch == ']' {
            depth = (depth - 1).max(0);
            cur.push(ch);
        } else if ch == ';' && depth == 0 {
            pieces.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    if !cur.trim().is_empty() {
        pieces.push(cur);
    }
    pieces
}

fn find_top_level_colon(text: &str) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut iter = text.char_indices().peekable();
    while let Some((i, ch)) = iter.next() {
        if let Some(q) = quote {
            if ch == '\\' {
                iter.next();
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch == '(' || ch == '[' {
            depth += 1;
        } else if ch == ')' || ch == ']' {
            depth = (depth - 1).max(0);
        } else if ch == ':' && depth == 0 {
            return Some(i);
        }
    }
    None
}

/// Parse a declaration list (rule blocks and inline style attributes).
pub fn parse_declaration_list(block: &str) -> Vec<CssDeclaration> {
    let mut out = Vec::new();
    static IMPORTANT: OnceLock<Regex> = OnceLock::new();
    let important_re = IMPORTANT.get_or_init(|| Regex::new(r"(?i)!\s*important\s*$").unwrap());
    for piece in split_declarations(&strip_comments(block)) {
        let Some(colon) = find_top_level_colon(&piece) else {
            continue;
        };
        let name = piece[..colon].trim();
        let mut value = piece[colon + 1..].trim().to_string();
        if name.is_empty() || value.is_empty() {
            continue;
        }
        let mut important = false;
        if let Some(m) = important_re.find(&value) {
            important = true;
            let at = m.start();
            value = value[..at].trim().to_string();
        }
        if value.is_empty() {
            continue;
        }
        for d in expand_declaration(name, &value) {
            if !d.property.is_empty() && !d.value.is_empty() {
                out.push(CssDeclaration {
                    property: d.property,
                    value: d.value,
                    important,
                });
            }
        }
    }
    out
}

fn parse_rules(chars: &[char], counter: &mut i32, depth: usize) -> Vec<CssRule> {
    let mut rules = Vec::new();
    let n = chars.len();
    let mut i = 0;
    while i < n {
        while i < n && (chars[i].is_whitespace() || chars[i] == ';') {
            i += 1;
        }
        if i >= n {
            break;
        }
        if chars[i] == '}' {
            i += 1;
            continue;
        }
        if chars[i] == '@' {
            let mut j = i + 1;
            while j < n && (chars[j].is_ascii_alphanumeric() || chars[j] == '_' || chars[j] == '-') {
                j += 1;
            }
            let name: String = chars[i + 1..j].iter().collect::<String>().to_ascii_lowercase();
            let mut k = j;
            let mut quote: Option<char> = None;
            let mut paren = 0i32;
            while k < n {
                let ch = chars[k];
                if let Some(q) = quote {
                    if ch == '\\' {
                        k += 1;
                    } else if ch == q {
                        quote = None;
                    }
                } else if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                } else if ch == '(' {
                    paren += 1;
                } else if ch == ')' {
                    paren = (paren - 1).max(0);
                } else if paren == 0 && (ch == '{' || ch == ';') {
                    break;
                }
                k += 1;
            }
            let prelude: String = chars[j..k.min(n)].iter().collect::<String>().trim().to_string();
            if k >= n || chars[k] == ';' {
                if !name.is_empty() {
                    rules.push(CssRule::Other(OtherRule { name, prelude }));
                } else if k >= n {
                    break;
                }
                i = k + 1;
                continue;
            }
            let close = find_block_end(chars, k);
            let block: String = chars[k + 1..close.min(n)].iter().collect();
            if name == "media" && depth < 6 {
                rules.push(CssRule::Media(MediaRule {
                    query: prelude,
                    rules: parse_rules(&block.chars().collect::<Vec<_>>(), counter, depth + 1),
                }));
            } else if (name == "supports" || name == "layer") && depth < 6 {
                rules.push(CssRule::Media(MediaRule {
                    query: String::new(),
                    rules: parse_rules(&block.chars().collect::<Vec<_>>(), counter, depth + 1),
                }));
            } else if name == "container" && depth < 6 {
                let trimmed = prelude.trim();
                let cond = if let Some(first) = trimmed.split_whitespace().next() {
                    if !first.starts_with('(') {
                        trimmed[first.len()..].trim().to_string()
                    } else {
                        trimmed.to_string()
                    }
                } else {
                    trimmed.to_string()
                };
                rules.push(CssRule::Media(MediaRule {
                    query: cond,
                    rules: parse_rules(&block.chars().collect::<Vec<_>>(), counter, depth + 1),
                }));
            } else {
                rules.push(CssRule::Other(OtherRule { name, prelude }));
            }
            i = close + 1;
            continue;
        }
        // Qualified rule: prelude up to '{'.
        let mut k = i;
        let mut quote: Option<char> = None;
        while k < n {
            let ch = chars[k];
            if let Some(q) = quote {
                if ch == '\\' {
                    k += 1;
                } else if ch == q {
                    quote = None;
                }
            } else if ch == '"' || ch == '\'' {
                quote = Some(ch);
            } else if ch == '{' {
                break;
            }
            k += 1;
        }
        if k >= n {
            break;
        }
        let prelude: String = chars[i..k].iter().collect::<String>().trim().to_string();
        let close = find_block_end(chars, k);
        let block: String = chars[k + 1..close.min(n)].iter().collect();
        i = close + 1;
        let selectors = parse_selector_list(&prelude);
        if selectors.is_empty() {
            continue;
        }
        let declarations = parse_declaration_list(&block);
        let order = *counter;
        *counter += 1;
        rules.push(CssRule::Style(StyleRule {
            selector_text: prelude,
            selectors,
            declarations,
            order,
        }));
    }
    rules
}

/// Parse a full stylesheet.
pub fn parse_css(css: &str, start_order: i32) -> ParsedStylesheet {
    let stripped = strip_comments(css);
    let chars: Vec<char> = stripped.chars().collect();
    let mut counter = start_order;
    let rules = parse_rules(&chars, &mut counter, 0);
    ParsedStylesheet {
        rules,
        next_order: counter,
    }
}

/// Evaluate a media query list against the environment.
pub fn media_matches(query_raw: &str, env: &MediaEnv) -> bool {
    let query = query_raw.trim();
    if query.is_empty() {
        return true;
    }
    query.split(',').any(|q| eval_media_query(q.trim(), env))
}

fn eval_media_query(q: &str, env: &MediaEnv) -> bool {
    if q.is_empty() {
        return false;
    }
    static NOT: OnceLock<Regex> = OnceLock::new();
    let not_re = NOT.get_or_init(|| Regex::new(r"(?i)^not\s+").unwrap());
    static ONLY: OnceLock<Regex> = OnceLock::new();
    let only_re = ONLY.get_or_init(|| Regex::new(r"(?i)^only\s+").unwrap());
    static TYPE: OnceLock<Regex> = OnceLock::new();
    let type_re = TYPE.get_or_init(|| Regex::new(r"(?i)^(all|screen|print|speech)\b").unwrap());
    static AND: OnceLock<Regex> = OnceLock::new();
    let and_re = AND.get_or_init(|| Regex::new(r"(?i)^and\s+").unwrap());
    static SPLIT_AND: OnceLock<Regex> = OnceLock::new();
    let split_and = SPLIT_AND.get_or_init(|| Regex::new(r"(?i)\s+and\s+").unwrap());

    let mut negate = false;
    let mut s = q.trim().to_string();
    if let Some(m) = not_re.find(&s) {
        negate = true;
        s = s[m.end()..].to_string();
    } else if let Some(m) = only_re.find(&s) {
        s = s[m.end()..].to_string();
    }
    let mut result = true;
    if let Some(m) = type_re.find(&s) {
        let media_type = m.as_str().to_ascii_lowercase();
        result = media_type == "all" || media_type == "screen";
        s = s[m.end()..].trim().to_string();
        if let Some(a) = and_re.find(&s) {
            s = s[a.end()..].trim().to_string();
        }
    }
    if !s.is_empty() {
        for part in split_and.split(&s) {
            let mut expr = part.trim();
            if let Some(stripped) = expr.strip_prefix('(') {
                expr = stripped;
            }
            if let Some(stripped) = expr.strip_suffix(')') {
                expr = stripped;
            }
            let expr = expr.trim();
            if !expr.is_empty() && !eval_feature(expr, env) {
                result = false;
                break;
            }
        }
    }
    if negate {
        !result
    } else {
        result
    }
}

fn parse_media_length(raw: &str, env: &MediaEnv) -> Option<f64> {
    let mut s = raw.trim().to_string();
    static CALC: OnceLock<Regex> = OnceLock::new();
    let calc_re = CALC.get_or_init(|| Regex::new(r"(?i)^calc\s*\(").unwrap());
    if calc_re.is_match(&s) && s.ends_with(')') {
        if let (Some(open), Some(_)) = (s.find('('), s.rfind(')')) {
            s = s[open + 1..s.len() - 1].to_string();
        }
    }
    static UNIT: OnceLock<Regex> = OnceLock::new();
    let unit_re = UNIT.get_or_init(|| Regex::new(r"(?i)^(\d*\.?\d+)(px|rem|em|vw|vh|vmin|vmax)?").unwrap());
    let mut i = 0usize;
    let v = parse_media_expr(&s, unit_re, &mut i, env)?;
    while i < s.len() && s.as_bytes()[i].is_ascii_whitespace() {
        i += 1;
    }
    if i == s.len() {
        Some(v)
    } else {
        None
    }
}

fn parse_media_factor(s: &str, unit_re: &Regex, i: &mut usize, env: &MediaEnv) -> Option<f64> {
    let bytes = s.as_bytes();
    while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
        *i += 1;
    }
    if *i >= bytes.len() {
        return None;
    }
    if bytes[*i] == b'(' {
        *i += 1;
        let v = parse_media_expr(s, unit_re, i, env)?;
        while *i < bytes.len() && bytes[*i].is_ascii_whitespace() {
            *i += 1;
        }
        if bytes.get(*i) != Some(&b')') {
            return None;
        }
        *i += 1;
        return Some(v);
    }
    if bytes[*i] == b'-' {
        *i += 1;
        return parse_media_factor(s, unit_re, i, env).map(|v| -v);
    }
    let m = unit_re.find(&s[*i..])?;
    *i += m.as_str().len();
    let caps = unit_re.captures(m.as_str())?;
    let n: f64 = caps.get(1)?.as_str().parse().ok()?;
    let unit = caps
        .get(2)
        .map(|m| m.as_str().to_ascii_lowercase())
        .unwrap_or_default();
    Some(match unit.as_str() {
        "rem" | "em" => n * 16.0,
        "vw" => (n / 100.0) * env.width,
        "vh" => (n / 100.0) * env.height,
        "vmin" => (n / 100.0) * env.width.min(env.height),
        "vmax" => (n / 100.0) * env.width.max(env.height),
        _ => n,
    })
}

fn parse_media_expr(s: &str, unit_re: &Regex, i: &mut usize, env: &MediaEnv) -> Option<f64> {
    let mut v = parse_media_term(s, unit_re, i, env)?;
    loop {
        while *i < s.len() && s.as_bytes()[*i].is_ascii_whitespace() {
            *i += 1;
        }
        let op = s.as_bytes().get(*i).copied();
        if op != Some(b'+') && op != Some(b'-') {
            break;
        }
        *i += 1;
        let r = parse_media_term(s, unit_re, i, env)?;
        v = if op == Some(b'+') { v + r } else { v - r };
    }
    Some(v)
}

fn parse_media_term(s: &str, unit_re: &Regex, i: &mut usize, env: &MediaEnv) -> Option<f64> {
    let mut v = parse_media_factor(s, unit_re, i, env)?;
    loop {
        while *i < s.len() && s.as_bytes()[*i].is_ascii_whitespace() {
            *i += 1;
        }
        let op = s.as_bytes().get(*i).copied();
        if op != Some(b'*') && op != Some(b'/') {
            break;
        }
        *i += 1;
        let r = parse_media_factor(s, unit_re, i, env)?;
        v = if op == Some(b'*') { v * r } else { v / r };
    }
    Some(v)
}

fn eval_dim(dim: &str, env: &MediaEnv) -> f64 {
    if dim.eq_ignore_ascii_case("width") {
        env.width
    } else {
        env.height
    }
}

fn eval_feature(expr: &str, env: &MediaEnv) -> bool {
    static RANGE: OnceLock<Regex> = OnceLock::new();
    let range_re = RANGE.get_or_init(|| Regex::new(r"(?i)^(width|height)\s*(<=|>=|<|>)\s*(.+)$").unwrap());
    if let Some(c) = range_re.captures(expr) {
        let val = eval_dim(c.get(1).unwrap().as_str(), env);
        if let Some(target) = parse_media_length(c.get(3).unwrap().as_str(), env) {
            return match c.get(2).unwrap().as_str() {
                "<=" => val <= target,
                ">=" => val >= target,
                "<" => val < target,
                ">" => val > target,
                _ => false,
            };
        }
        return false;
    }
    static REV: OnceLock<Regex> = OnceLock::new();
    let rev_re = REV.get_or_init(|| Regex::new(r"(?i)^(.+?)\s*(<=|>=|<|>)\s*(width|height)$").unwrap());
    if let Some(c) = rev_re.captures(expr) {
        let val = eval_dim(c.get(3).unwrap().as_str(), env);
        if let Some(target) = parse_media_length(c.get(1).unwrap().as_str(), env) {
            return match c.get(2).unwrap().as_str() {
                "<=" => target <= val,
                ">=" => target >= val,
                "<" => target < val,
                ">" => target > val,
                _ => false,
            };
        }
        return false;
    }
    let (name, value) = match expr.find(':') {
        Some(at) => (
            expr[..at].trim().to_ascii_lowercase(),
            expr[at + 1..].trim().to_ascii_lowercase(),
        ),
        None => (expr.trim().to_ascii_lowercase(), String::new()),
    };
    let dim_value = || parse_media_length(&value, env);
    match name.as_str() {
        "min-width" => dim_value().is_some_and(|v| env.width >= v),
        "max-width" => dim_value().is_some_and(|v| env.width <= v),
        "width" => dim_value().is_some_and(|v| env.width == v),
        "min-height" => dim_value().is_some_and(|v| env.height >= v),
        "max-height" => dim_value().is_some_and(|v| env.height <= v),
        "height" => dim_value().is_some_and(|v| env.height == v),
        "orientation" => {
            if value == "portrait" {
                env.height >= env.width
            } else if value == "landscape" {
                env.width > env.height
            } else {
                false
            }
        }
        "prefers-color-scheme" => env.prefers_color_scheme.as_deref().unwrap_or("light") == value,
        "prefers-reduced-motion" => value == "no-preference",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rules_media_and_skips_other_at_rules() {
        let css = r#"
      @import url(x.css);
      @font-face { font-family: X; src: url(x.woff2); }
      h1, .title { color: red; margin: 0 auto !important; }
      @media (max-width: 600px) { h1 { font-size: 20px; } }
      .broken { color: ; width 10px; }
      div::before { content: "x"; }
    "#;
        let parsed = parse_css(css, 0);
        let styles: Vec<&StyleRule> = parsed
            .rules
            .iter()
            .filter_map(|r| match r {
                CssRule::Style(s) => Some(s),
                _ => None,
            })
            .collect();
        assert_eq!(styles.len(), 2);
        assert_eq!(styles[0].selector_text, "h1, .title");
        let imp = styles[0]
            .declarations
            .iter()
            .find(|d| d.property == "margin-top")
            .unwrap();
        assert_eq!(imp.value, "0");
        assert!(imp.important);
        assert!(styles[1].declarations.is_empty());
        let media = parsed.rules.iter().find_map(|r| match r {
            CssRule::Media(m) => Some(m),
            _ => None,
        });
        // The @import and @font-face are other rules; @media should be present.
        let media = media.unwrap();
        assert_eq!(media.query, "(max-width: 600px)");
        assert_eq!(media.rules.len(), 1);
        assert!(matches!(&parsed.rules[0], CssRule::Other(o) if o.name == "import"));
    }

    #[test]
    fn handles_unclosed_and_garbage_css() {
        let parsed = parse_css(".a { color: red; } .b { color: blue; ", 0);
        assert_eq!(parsed.rules.len(), 2);
        assert_eq!(parse_css("} } .c { width: 1px } }", 0).rules.len(), 1);
        assert!(parse_css("just some text without braces", 0).rules.is_empty());
        assert_eq!(
            parse_css(".a { color: red; } .b { color: blue; }", 10).next_order,
            12
        );
    }

    #[test]
    fn parses_inline_declarations() {
        let decls = parse_declaration_list("color: red; background: #fff; broken; width: 10px !important");
        assert_eq!(decls.iter().find(|d| d.property == "color").unwrap().value, "red");
        assert_eq!(
            decls
                .iter()
                .find(|d| d.property == "background-color")
                .unwrap()
                .value,
            "#fff"
        );
        let width = decls.iter().find(|d| d.property == "width").unwrap();
        assert_eq!(width.value, "10px");
        assert!(width.important);
        assert_eq!(parse_declaration_list("content: \"a;b\"; color: blue").len(), 2);
    }

    #[test]
    fn evaluates_media_queries() {
        let m = MediaEnv {
            width: 1000.0,
            height: 800.0,
            prefers_color_scheme: None,
        };
        assert!(media_matches("screen", &m));
        assert!(!media_matches("print", &m));
        assert!(!media_matches("(max-width: 800px)", &m));
        assert!(media_matches("(max-width: 1200px)", &m));
        assert!(media_matches("(min-width: 1000px) and (max-width: 1400px)", &m));
        assert!(media_matches("screen and (min-height: 700px)", &m));
        assert!(media_matches("not print", &m));
        assert!(media_matches("(width >= 900px)", &m));
        assert!(!media_matches("(height < 700px)", &m));
        assert!(!media_matches("(prefers-color-scheme: dark)", &m));
        let dark = MediaEnv {
            prefers_color_scheme: Some("dark".into()),
            ..m.clone()
        };
        assert!(media_matches("(prefers-color-scheme: dark)", &dark));
        assert!(media_matches("(orientation: landscape)", &m));
        assert!(media_matches("(min-width: 40em)", &m));
        assert!(media_matches("", &m));
        assert!(!media_matches("(unknown-feature: 1), (max-width: 500px)", &m));
        assert!(media_matches("(unknown-feature: 1), (max-width: 1200px)", &m));
    }
}
