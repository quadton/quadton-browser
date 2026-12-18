//! CSS tokenizer (CSS Syntax Level 3, practical subset).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CssTokenType {
    Ident,
    Function,
    AtKeyword,
    Hash,
    String,
    BadString,
    Url,
    Number,
    Percentage,
    Dimension,
    Whitespace,
    Colon,
    Semicolon,
    Comma,
    LBracket,
    RBracket,
    LParen,
    RParen,
    LBrace,
    RBrace,
    Delim,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CssToken {
    pub kind: CssTokenType,
    pub value: String,
    pub numeric: Option<f64>,
    pub unit: Option<String>,
    pub start: usize,
    pub end: usize,
}

impl CssToken {
    fn new(kind: CssTokenType, value: impl Into<String>, start: usize, end: usize) -> Self {
        Self {
            kind,
            value: value.into(),
            numeric: None,
            unit: None,
            start,
            end,
        }
    }
}

fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | b'\x0c')
}
fn is_digit(b: u8) -> bool {
    b.is_ascii_digit()
}
fn is_hex(b: u8) -> bool {
    b.is_ascii_hexdigit()
}
fn is_name_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}
fn is_name_char(b: u8) -> bool {
    is_name_start(b) || is_digit(b) || b == b'-'
}

struct Scanner<'a> {
    input: &'a str,
    bytes: &'a [u8],
    i: usize,
}

impl<'a> Scanner<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.i).copied()
    }
    fn peek_at(&self, at: usize) -> Option<u8> {
        self.bytes.get(at).copied()
    }

    fn push_char(&mut self, out: &mut String) {
        if let Some(ch) = self.input[self.i..].chars().next() {
            out.push(ch);
            self.i += ch.len_utf8();
        }
    }

    fn read_escape(&mut self) -> char {
        // self.i points at '\\'
        self.i += 1;
        if self.i >= self.bytes.len() {
            return '\u{FFFD}';
        }
        if is_hex(self.bytes[self.i]) {
            let mut hex = String::new();
            let mut count = 0;
            while self.i < self.bytes.len() && count < 6 && is_hex(self.bytes[self.i]) {
                hex.push(self.bytes[self.i] as char);
                self.i += 1;
                count += 1;
            }
            if let Some(&b) = self.bytes.get(self.i) {
                if is_ws(b) {
                    self.i += 1;
                }
            }
            let code = u32::from_str_radix(&hex, 16).unwrap_or(0xFFFD);
            if code > 0 && code <= 0x10FFFF {
                char::from_u32(code).unwrap_or('\u{FFFD}')
            } else {
                '\u{FFFD}'
            }
        } else {
            let mut s = String::new();
            self.push_char(&mut s);
            s.chars().next().unwrap_or('\u{FFFD}')
        }
    }

    fn read_name(&mut self) -> String {
        let mut out = String::new();
        while self.i < self.bytes.len() {
            let c = self.bytes[self.i];
            if is_name_char(c) {
                if c.is_ascii() {
                    out.push(c as char);
                    self.i += 1;
                } else {
                    self.push_char(&mut out);
                }
            } else if c == b'\\' {
                let next = self.peek_at(self.i + 1);
                if next.is_some() && next != Some(b'\n') {
                    out.push(self.read_escape());
                } else {
                    break;
                }
            } else {
                break;
            }
        }
        out
    }

    fn starts_ident(&self, at: usize) -> bool {
        let c = self.peek_at(at);
        match c {
            Some(b) if is_name_start(b) => true,
            Some(b'-') => {
                let c1 = self.peek_at(at + 1);
                match c1 {
                    Some(b) if is_name_start(b) || b == b'-' => true,
                    Some(b'\\') => {
                        self.peek_at(at + 2).is_some_and(|b| b != b'\n') || self.peek_at(at + 2).is_none()
                    }
                    _ => false,
                }
            }
            Some(b'\\') => self.peek_at(at + 1).is_some() && self.peek_at(at + 1) != Some(b'\n'),
            _ => false,
        }
    }

    fn starts_number(&self, at: usize) -> bool {
        match self.peek_at(at) {
            Some(b) if is_digit(b) => true,
            Some(b'.') => self.peek_at(at + 1).is_some_and(is_digit),
            Some(b'+') | Some(b'-') => {
                self.peek_at(at + 1).is_some_and(is_digit)
                    || (self.peek_at(at + 1) == Some(b'.') && self.peek_at(at + 2).is_some_and(is_digit))
            }
            _ => false,
        }
    }

    fn read_number(&mut self) -> (f64, String) {
        let start = self.i;
        if matches!(self.peek(), Some(b'+') | Some(b'-')) {
            self.i += 1;
        }
        while self.peek().is_some_and(is_digit) {
            self.i += 1;
        }
        if self.peek() == Some(b'.') && self.peek_at(self.i + 1).is_some_and(is_digit) {
            self.i += 1;
            while self.peek().is_some_and(is_digit) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            let n1 = self.peek_at(self.i + 1);
            let exp_ok = n1.is_some_and(is_digit)
                || (matches!(n1, Some(b'+') | Some(b'-')) && self.peek_at(self.i + 2).is_some_and(is_digit));
            if exp_ok {
                self.i += 1;
                if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                    self.i += 1;
                }
                while self.peek().is_some_and(is_digit) {
                    self.i += 1;
                }
            }
        }
        let raw = self.input[start..self.i].to_string();
        let value = raw.parse::<f64>().unwrap_or(f64::NAN);
        (value, raw)
    }
}

pub fn tokenize_css(input: &str) -> Vec<CssToken> {
    let mut s = Scanner {
        input,
        bytes: input.as_bytes(),
        i: 0,
    };
    let n = s.bytes.len();
    let mut tokens = Vec::new();
    while s.i < n {
        let start = s.i;
        let c = s.bytes[s.i];
        if is_ws(c) {
            while s.i < n && is_ws(s.bytes[s.i]) {
                s.i += 1;
            }
            tokens.push(CssToken::new(CssTokenType::Whitespace, " ", start, s.i));
            continue;
        }
        if c == b'/' && s.peek_at(s.i + 1) == Some(b'*') {
            s.i = input[s.i + 2..]
                .find("*/")
                .map(|rel| s.i + 2 + rel + 2)
                .unwrap_or(n);
            continue;
        }
        if c == b'"' || c == b'\'' {
            let quote = c;
            s.i += 1;
            let mut value = String::new();
            let mut bad = false;
            while s.i < n {
                let ch = s.bytes[s.i];
                if ch == quote {
                    s.i += 1;
                    break;
                }
                if ch == b'\n' && !bad {
                    bad = true;
                    break;
                }
                if ch == b'\\' {
                    if s.peek_at(s.i + 1) == Some(b'\n') {
                        s.i += 2;
                        continue;
                    }
                    value.push(s.read_escape());
                    continue;
                }
                s.push_char(&mut value);
            }
            tokens.push(CssToken::new(
                if bad {
                    CssTokenType::BadString
                } else {
                    CssTokenType::String
                },
                value,
                start,
                s.i,
            ));
            continue;
        }
        if c == b'#' {
            let next = s.peek_at(s.i + 1);
            let starts_name = next.is_some_and(is_name_char)
                || (next == Some(b'\\') && s.peek_at(s.i + 2).is_some_and(|b| b != b'\n'));
            if starts_name {
                s.i += 1;
                let value = s.read_name();
                tokens.push(CssToken::new(CssTokenType::Hash, value, start, s.i));
            } else {
                s.i += 1;
                tokens.push(CssToken::new(CssTokenType::Delim, "#", start, s.i));
            }
            continue;
        }
        if c == b'@' {
            if s.starts_ident(s.i + 1) {
                s.i += 1;
                let value = s.read_name();
                tokens.push(CssToken::new(CssTokenType::AtKeyword, value, start, s.i));
            } else {
                s.i += 1;
                tokens.push(CssToken::new(CssTokenType::Delim, "@", start, s.i));
            }
            continue;
        }
        if s.starts_number(s.i) {
            let (value, raw) = s.read_number();
            if s.starts_ident(s.i) {
                let unit = s.read_name();
                let mut tok = CssToken::new(CssTokenType::Dimension, format!("{raw}{unit}"), start, s.i);
                tok.numeric = Some(value);
                tok.unit = Some(unit.to_ascii_lowercase());
                tokens.push(tok);
            } else if s.peek() == Some(b'%') {
                s.i += 1;
                let mut tok = CssToken::new(CssTokenType::Percentage, format!("{raw}%"), start, s.i);
                tok.numeric = Some(value);
                tok.unit = Some("%".into());
                tokens.push(tok);
            } else {
                let mut tok = CssToken::new(CssTokenType::Number, raw, start, s.i);
                tok.numeric = Some(value);
                tokens.push(tok);
            }
            continue;
        }
        if s.starts_ident(s.i) || (c == b'\\' && s.i + 1 < n && s.bytes[s.i + 1] != b'\n') {
            let value = s.read_name();
            if s.peek() == Some(b'(') {
                s.i += 1;
                if value.eq_ignore_ascii_case("url") {
                    let mut j = s.i;
                    while j < n && is_ws(s.bytes[j]) {
                        j += 1;
                    }
                    if j < n && s.bytes[j] != b'"' && s.bytes[j] != b'\'' {
                        let mut url = String::new();
                        while j < n && s.bytes[j] != b')' {
                            if s.bytes[j] == b'\\' {
                                s.i = j;
                                url.push(s.read_escape());
                                j = s.i;
                                continue;
                            }
                            if s.bytes[j].is_ascii() {
                                url.push(s.bytes[j] as char);
                                j += 1;
                            } else {
                                let ch = s.input[j..].chars().next().unwrap();
                                url.push(ch);
                                j += ch.len_utf8();
                            }
                        }
                        s.i = if j < n { j + 1 } else { n };
                        tokens.push(CssToken::new(CssTokenType::Url, url.trim(), start, s.i));
                        continue;
                    }
                }
                tokens.push(CssToken::new(CssTokenType::Function, value, start, s.i));
                continue;
            }
            tokens.push(CssToken::new(CssTokenType::Ident, value, start, s.i));
            continue;
        }
        s.i += 1;
        let kind = match c {
            b':' => CssTokenType::Colon,
            b';' => CssTokenType::Semicolon,
            b',' => CssTokenType::Comma,
            b'[' => CssTokenType::LBracket,
            b']' => CssTokenType::RBracket,
            b'(' => CssTokenType::LParen,
            b')' => CssTokenType::RParen,
            b'{' => CssTokenType::LBrace,
            b'}' => CssTokenType::RBrace,
            _ => CssTokenType::Delim,
        };
        tokens.push(CssToken::new(kind, &input[start..s.i], start, s.i));
    }
    tokens
}

/// Convert tokens back to text (used for declaration values).
pub fn tokens_to_string(tokens: &[CssToken]) -> String {
    let mut out = String::new();
    let mut prev: Option<CssTokenType> = None;
    for t in tokens {
        let text = match t.kind {
            CssTokenType::Hash => format!("#{}", t.value),
            CssTokenType::AtKeyword => format!("@{}", t.value),
            CssTokenType::Function => format!("{}(", t.value),
            CssTokenType::Url => format!("url({})", t.value),
            CssTokenType::String => format!("\"{}\"", t.value.replace('\\', "\\\\").replace('"', "\\\"")),
            _ => t.value.clone(),
        };
        if matches!(
            (prev, t.kind),
            (Some(CssTokenType::Ident), CssTokenType::Ident)
                | (Some(CssTokenType::Ident), CssTokenType::Function)
        ) {
            out.push(' ');
        }
        out.push_str(&text);
        prev = Some(t.kind);
    }
    out.trim().to_string()
}

pub fn strip_whitespace(tokens: &[CssToken]) -> Vec<CssToken> {
    tokens
        .iter()
        .filter(|t| t.kind != CssTokenType::Whitespace)
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizes_identifiers_numbers_and_functions() {
        let tokens = tokenize_css(
            "a.b#c > d { width: calc(100% - 2 * 10px); color: #ff0000; background: url(x.png); font: 14px \"Inter\", sans-serif; }",
        );
        let find = |kind| tokens.iter().find(|t| t.kind == kind);
        assert_eq!(find(CssTokenType::Hash).unwrap().value, "c");
        assert_eq!(find(CssTokenType::Function).unwrap().value, "calc");
        assert_eq!(find(CssTokenType::Percentage).unwrap().numeric, Some(100.0));
        assert_eq!(find(CssTokenType::Dimension).unwrap().unit.as_deref(), Some("px"));
        assert_eq!(find(CssTokenType::Url).unwrap().value, "x.png");
        assert_eq!(find(CssTokenType::String).unwrap().value, "Inter");
        assert!(!tokens.iter().any(|t| t.kind == CssTokenType::AtKeyword));
    }

    #[test]
    fn skips_comments_handles_escapes_and_bad_strings() {
        let tokens = tokenize_css("/* c */ .a\\:b { width: 10px; } @media screen { } \"unterminated\nx");
        assert_eq!(
            tokens
                .iter()
                .find(|t| t.kind != CssTokenType::Whitespace)
                .unwrap()
                .kind,
            CssTokenType::Delim
        );
        assert!(tokens
            .iter()
            .any(|t| t.kind == CssTokenType::Ident && t.value == "a:b"));
        assert!(tokens
            .iter()
            .any(|t| t.kind == CssTokenType::AtKeyword && t.value == "media"));
        assert!(tokens.iter().any(|t| t.kind == CssTokenType::BadString));
    }

    #[test]
    fn quoted_url_stays_a_function() {
        let tokens = tokenize_css("a { background: url(\"a b.png\") }");
        assert!(tokens
            .iter()
            .any(|t| t.kind == CssTokenType::Function && t.value == "url"));
        assert!(tokens
            .iter()
            .any(|t| t.kind == CssTokenType::String && t.value == "a b.png"));
    }
}
