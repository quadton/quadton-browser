//! Incremental HTML tokenizer with error recovery.

use crate::entities::decode_entities;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Token {
    Doctype {
        name: String,
    },
    StartTag {
        name: String,
        attrs: Vec<(String, String)>,
        self_closing: bool,
    },
    EndTag {
        name: String,
    },
    Text {
        data: String,
    },
    Comment {
        data: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenizerError {
    AlreadyEnded,
}

impl std::fmt::Display for TokenizerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Tokenizer already ended")
    }
}

impl std::error::Error for TokenizerError {}

pub fn is_void_element(name: &str) -> bool {
    matches!(
        name,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

pub fn is_raw_text_element(name: &str) -> bool {
    matches!(
        name,
        "script" | "style" | "xmp" | "iframe" | "noembed" | "noframes" | "noscript"
    )
}

pub fn is_rcdata_element(name: &str) -> bool {
    matches!(name, "title" | "textarea")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RawMode {
    RawText,
    Rcdata,
    Plaintext,
}

fn is_ws(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | b'\x0c' | b' ' | b'\r')
}

fn is_tag_name_char(b: u8) -> bool {
    !is_ws(b) && b != b'/' && b != b'>'
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn append_text(tokens: &mut Vec<Token>, data: &str) {
    if data.is_empty() {
        return;
    }
    if let Some(Token::Text { data: last }) = tokens.last_mut() {
        last.push_str(data);
    } else {
        tokens.push(Token::Text {
            data: data.to_string(),
        });
    }
}

#[derive(Debug, Default)]
pub struct HTMLTokenizer {
    buffer: String,
    pos: usize,
    raw_tag: Option<String>,
    raw_mode: Option<RawMode>,
    finished: bool,
}

impl HTMLTokenizer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn in_raw_text(&self) -> Option<&str> {
        self.raw_tag.as_deref()
    }

    /// Tokenize a complete string at once.
    pub fn tokenize(input: &str) -> Vec<Token> {
        let mut t = Self::new();
        let mut out = t.write(input).unwrap_or_default();
        out.extend(t.end());
        out
    }

    /// Tokenize a chunk. Incomplete trailing markup is kept for the next call.
    pub fn write(&mut self, chunk: &str) -> Result<Vec<Token>, TokenizerError> {
        if self.finished {
            return Err(TokenizerError::AlreadyEnded);
        }
        let mut buffer = self.buffer[self.pos..].to_string();
        buffer.push_str(chunk);
        self.buffer = buffer;
        self.pos = 0;
        Ok(self.scan(false))
    }

    /// Flush remaining input and emit EOF-recovered tokens.
    pub fn end(&mut self) -> Vec<Token> {
        if self.finished {
            return Vec::new();
        }
        self.finished = true;
        self.scan(true)
    }

    fn scan(&mut self, final_chunk: bool) -> Vec<Token> {
        let mut tokens: Vec<Token> = Vec::new();
        let buf = self.buffer.clone();
        let bytes = buf.as_bytes();
        let mut pos = self.pos;

        if self.raw_mode == Some(RawMode::Plaintext) {
            if pos < bytes.len() {
                let text = decode_entities(&buf[pos..], false);
                append_text(&mut tokens, &text);
                pos = bytes.len();
            }
            self.pos = pos;
            return tokens;
        }

        if let (Some(tag), Some(mode)) = (self.raw_tag.clone(), self.raw_mode) {
            let lower = buf.to_ascii_lowercase();
            let needle = format!("</{}", tag);
            let mut found: Option<usize> = None;
            let mut search = pos;
            while let Some(rel) = lower[search..].find(&needle) {
                let at = search + rel;
                let after = at + needle.len();
                let ok = after >= bytes.len()
                    || is_ws(bytes[after])
                    || bytes[after] == b'/'
                    || bytes[after] == b'>';
                if ok {
                    found = Some(at);
                    break;
                }
                search = at + 2;
            }
            let Some(end_at) = found else {
                let rest = &buf[pos..];
                let keep = if final_chunk {
                    0
                } else {
                    rest.len().min(tag.len() + 3)
                };
                let mut emit_end = floor_char_boundary(rest, rest.len().saturating_sub(keep));
                if !final_chunk && mode == RawMode::Rcdata && emit_end > 0 {
                    let seg = &rest[..emit_end];
                    if let Some(amp) = seg.rfind('&') {
                        if !seg[amp..].contains(';') && seg.len() - amp <= 12 {
                            emit_end = floor_char_boundary(seg, amp);
                        }
                    }
                }
                let data = &rest[..emit_end];
                let text = if mode == RawMode::Rcdata {
                    decode_entities(data, false)
                } else {
                    data.to_string()
                };
                append_text(&mut tokens, &text);
                pos += emit_end;
                if final_chunk {
                    self.raw_tag = None;
                    self.raw_mode = None;
                }
                self.pos = pos;
                return tokens;
            };
            if end_at > pos {
                let data = &buf[pos..end_at];
                let text = if mode == RawMode::Rcdata {
                    decode_entities(data, false)
                } else {
                    data.to_string()
                };
                append_text(&mut tokens, &text);
            }
            pos = end_at;
            self.raw_tag = None;
            self.raw_mode = None;
        }

        while pos < bytes.len() {
            let Some(rel_lt) = buf[pos..].find('<') else {
                if final_chunk {
                    append_text(&mut tokens, &decode_entities(&buf[pos..], false));
                    pos = bytes.len();
                } else {
                    let slice = &buf[pos..];
                    let mut end = bytes.len();
                    if let Some(amp_rel) = slice.rfind('&') {
                        let amp = pos + amp_rel;
                        if bytes.len() - amp <= 12 && !buf[amp..].contains(';') {
                            end = amp;
                        }
                    }
                    if end > pos {
                        append_text(&mut tokens, &decode_entities(&buf[pos..end], false));
                    }
                    pos = end;
                }
                break;
            };
            let lt = pos + rel_lt;
            if lt > pos {
                let slice = &buf[pos..lt];
                let mut text = slice;
                let mut hold_from = lt;
                if !final_chunk {
                    if let Some(amp_rel) = slice.rfind('&') {
                        let amp = pos + amp_rel;
                        if !slice[amp_rel..].contains(';') && slice.len() - amp_rel <= 12 {
                            text = &slice[..amp_rel];
                            hold_from = amp;
                        }
                    }
                }
                if !text.is_empty() {
                    append_text(&mut tokens, &decode_entities(text, false));
                }
                pos = hold_from;
                if hold_from != lt {
                    break;
                }
            }
            let next = bytes.get(pos + 1).copied();
            let Some(next) = next else {
                if final_chunk {
                    append_text(&mut tokens, "<");
                    pos += 1;
                }
                break;
            };
            if next == b'!' {
                if buf[pos..].starts_with("<!--") {
                    if let Some(rel_end) = buf[pos + 4..].find("-->") {
                        let end = pos + 4 + rel_end;
                        let mut data = buf[pos + 4..end].to_string();
                        if data.starts_with('>') || data.starts_with("->") {
                            data.clear();
                        }
                        tokens.push(Token::Comment { data });
                        pos = end + 3;
                        continue;
                    }
                    if !final_chunk {
                        break;
                    }
                    tokens.push(Token::Comment {
                        data: buf[pos + 4..].to_string(),
                    });
                    pos = bytes.len();
                    break;
                }
                if buf[pos..].len() >= 9 && buf[pos..pos + 9].eq_ignore_ascii_case("<!doctype") {
                    if let Some(rel_end) = buf[pos + 9..].find('>') {
                        let end = pos + 9 + rel_end;
                        let body = buf[pos + 9..end].trim();
                        let name = body.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
                        tokens.push(Token::Doctype { name });
                        pos = end + 1;
                        continue;
                    }
                    if !final_chunk {
                        break;
                    }
                    pos = bytes.len();
                    break;
                }
                if let Some(rel_end) = buf[pos + 2..].find('>') {
                    let end = pos + 2 + rel_end;
                    tokens.push(Token::Comment {
                        data: buf[pos + 2..end].to_string(),
                    });
                    pos = end + 1;
                    continue;
                }
                if !final_chunk {
                    break;
                }
                tokens.push(Token::Comment {
                    data: buf[pos + 2..].to_string(),
                });
                pos = bytes.len();
                break;
            }
            if next == b'?' {
                if let Some(rel_end) = buf[pos + 2..].find('>') {
                    let end = pos + 2 + rel_end;
                    tokens.push(Token::Comment {
                        data: buf[pos + 2..end].to_string(),
                    });
                    pos = end + 1;
                    continue;
                }
                if !final_chunk {
                    break;
                }
                tokens.push(Token::Comment {
                    data: buf[pos + 2..].to_string(),
                });
                pos = bytes.len();
                break;
            }
            if next == b'/' {
                let Some(&c) = bytes.get(pos + 2) else {
                    if !final_chunk {
                        break;
                    }
                    append_text(&mut tokens, "</");
                    pos = bytes.len();
                    break;
                };
                if c == b'>' {
                    pos += 3;
                    continue;
                }
                if !c.is_ascii_alphabetic() {
                    if let Some(rel_end) = buf[pos + 2..].find('>') {
                        let end = pos + 2 + rel_end;
                        tokens.push(Token::Comment {
                            data: buf[pos + 2..end].to_string(),
                        });
                        pos = end + 1;
                        continue;
                    }
                    if !final_chunk {
                        break;
                    }
                    tokens.push(Token::Comment {
                        data: buf[pos + 2..].to_string(),
                    });
                    pos = bytes.len();
                    break;
                }
                let mut i = pos + 2;
                while i < bytes.len() && is_tag_name_char(bytes[i]) {
                    i += 1;
                }
                let name = buf[pos + 2..i].to_ascii_lowercase();
                let Some(rel_gt) = buf[i..].find('>') else {
                    if !final_chunk {
                        break;
                    }
                    pos = bytes.len();
                    break;
                };
                tokens.push(Token::EndTag { name });
                pos = i + rel_gt + 1;
                continue;
            }
            if next.is_ascii_alphabetic() {
                let tag_start = pos;
                let mut i = pos + 1;
                while i < bytes.len() && is_tag_name_char(bytes[i]) {
                    i += 1;
                }
                if i >= bytes.len() && !final_chunk {
                    break;
                }
                let name = buf[tag_start + 1..i].to_ascii_lowercase();
                let mut attrs: Vec<(String, String)> = Vec::new();
                let mut self_closing = false;
                let mut complete = false;
                let mut end_pos = i;
                while i < bytes.len() {
                    while i < bytes.len() && is_ws(bytes[i]) {
                        i += 1;
                    }
                    if i >= bytes.len() {
                        break;
                    }
                    let ch = bytes[i];
                    if ch == b'>' {
                        complete = true;
                        end_pos = i + 1;
                        break;
                    }
                    if ch == b'/' {
                        if bytes.get(i + 1) == Some(&b'>') {
                            self_closing = true;
                            complete = true;
                            end_pos = i + 2;
                            break;
                        }
                        i += 1;
                        continue;
                    }
                    let name_start = i;
                    while i < bytes.len()
                        && !is_ws(bytes[i])
                        && bytes[i] != b'='
                        && bytes[i] != b'>'
                        && bytes[i] != b'/'
                    {
                        i += 1;
                    }
                    let attr_name = buf[name_start..i].to_ascii_lowercase();
                    while i < bytes.len() && is_ws(bytes[i]) {
                        i += 1;
                    }
                    let mut value = String::new();
                    if bytes.get(i) == Some(&b'=') {
                        i += 1;
                        while i < bytes.len() && is_ws(bytes[i]) {
                            i += 1;
                        }
                        if i >= bytes.len() {
                            break;
                        }
                        let q = bytes[i];
                        if q == b'"' || q == b'\'' {
                            if let Some(rel_close) = buf[i + 1..].find(q as char) {
                                let close = i + 1 + rel_close;
                                value = buf[i + 1..close].to_string();
                                i = close + 1;
                            } else {
                                break;
                            }
                        } else {
                            let vs = i;
                            while i < bytes.len() && !is_ws(bytes[i]) && bytes[i] != b'>' {
                                i += 1;
                            }
                            value = buf[vs..i].to_string();
                        }
                    }
                    if !attr_name.is_empty() && !attrs.iter().any(|(k, _)| k == &attr_name) {
                        attrs.push((attr_name, decode_entities(&value, true)));
                    }
                }
                if !complete {
                    if !final_chunk {
                        break;
                    }
                    pos = bytes.len();
                    break;
                }
                tokens.push(Token::StartTag {
                    name: name.clone(),
                    attrs,
                    self_closing,
                });
                pos = end_pos;
                if !self_closing && is_raw_text_element(&name) {
                    self.raw_tag = Some(name);
                    self.raw_mode = Some(RawMode::RawText);
                    break;
                }
                if !self_closing && is_rcdata_element(&name) {
                    self.raw_tag = Some(name);
                    self.raw_mode = Some(RawMode::Rcdata);
                    break;
                }
                if name == "plaintext" {
                    self.raw_tag = Some("plaintext".to_string());
                    self.raw_mode = Some(RawMode::Plaintext);
                    break;
                }
                continue;
            }
            // A lone '<' that does not start markup is text.
            append_text(&mut tokens, "<");
            pos += 1;
        }

        self.pos = pos;
        if self.raw_mode.is_some() && self.pos < bytes.len() {
            tokens.extend(self.scan(final_chunk));
        }
        tokens
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(html: &str) -> Vec<String> {
        HTMLTokenizer::tokenize(html)
            .into_iter()
            .map(|t| match t {
                Token::Text { data } => data,
                Token::StartTag { name, .. } => format!("<startTag:{name}>"),
                Token::EndTag { name } => format!("<endTag:{name}>"),
                Token::Comment { data } => format!("<comment:{data}>"),
                Token::Doctype { name } => format!("<doctype:{name}>"),
            })
            .collect()
    }

    #[test]
    fn tags_attributes_and_text() {
        let tokens =
            HTMLTokenizer::tokenize(r#"<div class="a" id=b data-x='1' disabled>Hello &amp; bye</div>"#);
        assert_eq!(
            tokens[0],
            Token::StartTag {
                name: "div".into(),
                attrs: vec![
                    ("class".into(), "a".into()),
                    ("id".into(), "b".into()),
                    ("data-x".into(), "1".into()),
                    ("disabled".into(), "".into())
                ],
                self_closing: false
            }
        );
        assert_eq!(
            tokens[1],
            Token::Text {
                data: "Hello & bye".into()
            }
        );
        assert_eq!(tokens[2], Token::EndTag { name: "div".into() });
    }

    #[test]
    fn duplicate_attributes_and_self_closing() {
        let tokens = HTMLTokenizer::tokenize(r#"<img src="a.png" src="b.png" alt=pic />"#);
        assert_eq!(
            tokens[0],
            Token::StartTag {
                name: "img".into(),
                attrs: vec![("src".into(), "a.png".into()), ("alt".into(), "pic".into())],
                self_closing: true
            }
        );
    }

    #[test]
    fn raw_text_and_rcdata() {
        let tokens = HTMLTokenizer::tokenize(
            r#"<style>a > b { content: "<div>"; }</style><script>if (a < b && c > d) x();</script>"#,
        );
        assert!(matches!(&tokens[0], Token::StartTag { name, .. } if name == "style"));
        assert_eq!(
            tokens[1],
            Token::Text {
                data: r#"a > b { content: "<div>"; }"#.into()
            }
        );
        assert_eq!(tokens[2], Token::EndTag { name: "style".into() });
        assert!(matches!(&tokens[3], Token::StartTag { name, .. } if name == "script"));
        assert_eq!(
            tokens[4],
            Token::Text {
                data: "if (a < b && c > d) x();".into()
            }
        );
        let t = HTMLTokenizer::tokenize("<title>A &amp; B <b>not a tag</b></title>");
        assert_eq!(
            t[1],
            Token::Text {
                data: "A & B <b>not a tag</b>".into()
            }
        );
        assert_eq!(t[2], Token::EndTag { name: "title".into() });
    }

    #[test]
    fn comments_doctype_and_bogus_markup() {
        let t = HTMLTokenizer::tokenize("<!DOCTYPE html><!-- hello --><!bogus><?pi x?></>x");
        assert_eq!(t[0], Token::Doctype { name: "html".into() });
        assert_eq!(
            t[1],
            Token::Comment {
                data: " hello ".into()
            }
        );
        assert_eq!(t[2], Token::Comment { data: "bogus".into() });
        assert_eq!(t[3], Token::Comment { data: "pi x?".into() });
        assert_eq!(t[4], Token::Text { data: "x".into() });
        assert_eq!(
            HTMLTokenizer::tokenize("a<!-- open"),
            vec![
                Token::Text { data: "a".into() },
                Token::Comment { data: " open".into() }
            ]
        );
        assert_eq!(
            HTMLTokenizer::tokenize("ok<div class=\"x"),
            vec![Token::Text { data: "ok".into() }]
        );
        assert_eq!(texts("1 < 2 and 3 <4").concat(), "1 < 2 and 3 <4");
    }

    fn merge_text(tokens: &[Token]) -> Vec<Token> {
        let mut out: Vec<Token> = Vec::new();
        for tok in tokens {
            if let Token::Text { data } = tok {
                if let Some(Token::Text { data: last }) = out.last_mut() {
                    last.push_str(data);
                    continue;
                }
            }
            out.push(tok.clone());
        }
        out
    }

    #[test]
    fn chunked_input_matches_whole_input() {
        let html = r#"<!doctype html><p class="x">Hello &amp; <b>world</b><style>p { color: red; }</style><title>T &amp; T</title><!--c-->tail</p>"#;
        let whole = merge_text(&HTMLTokenizer::tokenize(html));
        for size in [1usize, 2, 3, 7, 13] {
            let mut t = HTMLTokenizer::new();
            let mut out = Vec::new();
            let mut i = 0;
            while i < html.len() {
                let end = floor_char_boundary(html, (i + size).min(html.len()));
                out.extend(t.write(&html[i..end]).unwrap());
                i = end;
            }
            out.extend(t.end());
            assert_eq!(merge_text(&out), whole, "chunk size {size}");
        }
    }

    #[test]
    fn write_after_end_fails() {
        let mut t = HTMLTokenizer::new();
        let _ = t.end();
        assert_eq!(t.write("x"), Err(TokenizerError::AlreadyEnded));
        assert!(t.end().is_empty());
    }
}
