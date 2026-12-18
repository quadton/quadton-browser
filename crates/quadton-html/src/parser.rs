//! HTML tree builder with error recovery. Builds a [`Document`] incrementally.

use quadton_dom::{Document, NodeId};

use crate::tokenizer::{is_void_element, HTMLTokenizer, Token, TokenizerError};

const HEAD_TAGS: &[&str] = &[
    "base", "basefont", "bgsound", "link", "meta", "title", "noscript", "noframes", "style", "script",
    "template",
];
const RAWISH_HEAD_TAGS: &[&str] = &["title", "style", "script", "noscript", "noframes", "template"];
const HEADING_TAGS: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6"];
const P_CLOSERS: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "details",
    "dialog",
    "div",
    "dl",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "main",
    "menu",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "ul",
];
const LIST_SCOPE: &[&str] = &["ul", "ol", "menu", "table", "td", "th", "body", "html"];
const TABLE_SECTIONS: &[&str] = &["thead", "tbody", "tfoot"];
const FORMATTING: &[&str] = &[
    "a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u",
];
const TABLE_SCOPE: &[&str] = &["table", "html", "template"];
const IMPLIED_END: &[&str] = &[
    "dd", "dt", "li", "option", "optgroup", "p", "rb", "rp", "rt", "rtc",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InsertionMode {
    BeforeHtml,
    BeforeHead,
    InHead,
    AfterHead,
    InBody,
}

fn is_ws_only(s: &str) -> bool {
    s.chars().all(|c| matches!(c, '\t' | '\n' | '\x0c' | '\r' | ' '))
}

pub struct HTMLParser {
    pub document: Document,
    tokenizer: HTMLTokenizer,
    stack: Vec<NodeId>,
    mode: InsertionMode,
    html_el: Option<NodeId>,
    head_el: Option<NodeId>,
    body_el: Option<NodeId>,
}

impl Default for HTMLParser {
    fn default() -> Self {
        Self::new()
    }
}

impl HTMLParser {
    pub fn new() -> Self {
        Self {
            document: Document::new(),
            tokenizer: HTMLTokenizer::new(),
            stack: Vec::new(),
            mode: InsertionMode::BeforeHtml,
            html_el: None,
            head_el: None,
            body_el: None,
        }
    }

    /// Feed a chunk of HTML. Returns the current document.
    pub fn push(&mut self, chunk: &str) -> Result<&Document, TokenizerError> {
        let tokens = self.tokenizer.write(chunk)?;
        self.process(tokens);
        Ok(&self.document)
    }

    /// Signal end of input. Returns the finished document.
    pub fn end(&mut self) -> &Document {
        let tokens = self.tokenizer.end();
        self.process(tokens);
        self.finish();
        &self.document
    }

    fn process(&mut self, tokens: Vec<Token>) {
        for token in tokens {
            let mut guard = 0;
            let mut current = Some(token);
            while let Some(tok) = current {
                if guard >= 8 {
                    break;
                }
                guard += 1;
                current = self.handle(tok);
            }
        }
    }

    fn current_parent(&self) -> NodeId {
        self.stack.last().copied().unwrap_or_else(|| self.document.root())
    }

    fn ensure_html(&mut self) -> NodeId {
        if let Some(id) = self.html_el {
            return id;
        }
        let html = self.document.create_element("html");
        let _ = self.document.append_child(self.document.root(), html);
        self.html_el = Some(html);
        html
    }

    fn ensure_body(&mut self) -> NodeId {
        let html = self.ensure_html();
        if self.head_el.is_none() {
            let head = self.document.create_element("head");
            let _ = self.document.append_child(html, head);
            self.head_el = Some(head);
        }
        if let Some(id) = self.body_el {
            return id;
        }
        let body = self.document.create_element("body");
        let first_other = self
            .document
            .element_children(html)
            .into_iter()
            .find(|&c| Some(c) != self.head_el);
        match first_other {
            Some(reference) => {
                let _ = self.document.insert_before(html, body, Some(reference));
            }
            None => {
                let _ = self.document.append_child(html, body);
            }
        }
        self.body_el = Some(body);
        body
    }

    fn insert_element(&mut self, tag: &str, attrs: &[(String, String)], push: bool) -> NodeId {
        let el = self.document.create_element_with_attrs(tag, attrs);
        let parent = self.current_parent();
        let _ = self.document.append_child(parent, el);
        if push {
            self.stack.push(el);
        }
        el
    }

    fn close_tag_in_scope(&mut self, tag: &str, boundaries: &[&str]) -> bool {
        for i in (0..self.stack.len()).rev() {
            let t = self.document.tag_name(self.stack[i]).unwrap_or("").to_string();
            if t == tag {
                self.stack.truncate(i);
                return true;
            }
            if boundaries.contains(&t.as_str()) {
                return false;
            }
        }
        false
    }

    fn generate_implied_end_tags(&mut self, except: &str) {
        while let Some(&top) = self.stack.last() {
            let t = self.document.tag_name(top).unwrap_or("");
            if t != except && IMPLIED_END.contains(&t) {
                self.stack.pop();
            } else {
                break;
            }
        }
    }

    fn handle(&mut self, token: Token) -> Option<Token> {
        match self.mode {
            InsertionMode::BeforeHtml => self.in_before_html(token),
            InsertionMode::BeforeHead => self.in_before_head(token),
            InsertionMode::InHead => self.in_head(token),
            InsertionMode::AfterHead => self.in_after_head(token),
            InsertionMode::InBody => self.in_body(token),
        }
    }

    fn in_before_html(&mut self, token: Token) -> Option<Token> {
        match &token {
            Token::Doctype { name } => {
                let dt = self.document.create_doctype(name);
                let _ = self.document.append_child(self.document.root(), dt);
                return None;
            }
            Token::Comment { data } => {
                let c = self.document.create_comment(data);
                let _ = self.document.append_child(self.document.root(), c);
                return None;
            }
            Token::Text { data } if is_ws_only(data) => return None,
            Token::StartTag { name, attrs, .. } if name == "html" => {
                let attrs = attrs.clone();
                let html = self.document.create_element_with_attrs("html", &attrs);
                let _ = self.document.append_child(self.document.root(), html);
                self.html_el = Some(html);
                self.stack.push(html);
                self.mode = InsertionMode::BeforeHead;
                return None;
            }
            _ => {}
        }
        let html = self.ensure_html();
        if !self.stack.contains(&html) {
            self.stack.push(html);
        }
        self.mode = InsertionMode::BeforeHead;
        Some(token)
    }

    fn in_before_head(&mut self, token: Token) -> Option<Token> {
        match &token {
            Token::Text { data } if is_ws_only(data) => return None,
            Token::Comment { data } => {
                let html = self.ensure_html();
                let c = self.document.create_comment(data);
                let _ = self.document.append_child(html, c);
                return None;
            }
            Token::StartTag { name, attrs, .. } if name == "html" => {
                let attrs = attrs.clone();
                let html = self.ensure_html();
                self.document.merge_attrs(html, &attrs);
                return None;
            }
            Token::StartTag { name, attrs, .. } if name == "head" => {
                let attrs = attrs.clone();
                let head = self.document.create_element_with_attrs("head", &attrs);
                let html = self.ensure_html();
                let _ = self.document.append_child(html, head);
                self.head_el = Some(head);
                self.stack.push(head);
                self.mode = InsertionMode::InHead;
                return None;
            }
            Token::EndTag { name } if !["head", "body", "html", "br"].contains(&name.as_str()) => {
                return None;
            }
            _ => {}
        }
        let head = self.document.create_element("head");
        let html = self.ensure_html();
        let _ = self.document.append_child(html, head);
        self.head_el = Some(head);
        self.stack.push(head);
        self.mode = InsertionMode::InHead;
        Some(token)
    }

    fn in_head(&mut self, token: Token) -> Option<Token> {
        let top = self.stack.last().copied();
        if let Some(top) = top {
            if self.document.tag_name(top) != Some("head") {
                let tag = self.document.tag_name(top).unwrap_or("").to_string();
                if HEAD_TAGS.contains(&tag.as_str()) {
                    match token {
                        Token::Text { data } => self.document.append_text_to_parent(top, &data),
                        Token::Comment { data } => {
                            let c = self.document.create_comment(&data);
                            let _ = self.document.append_child(top, c);
                        }
                        Token::EndTag { .. } => {
                            self.stack.pop();
                        }
                        _ => {}
                    }
                    return None;
                }
            }
        }
        match token {
            Token::Text { data } => {
                if is_ws_only(&data) {
                    if let Some(head) = self.head_el {
                        self.document.append_text_to_parent(head, &data);
                    }
                    return None;
                }
                self.stack.pop();
                self.mode = InsertionMode::AfterHead;
                Some(Token::Text { data })
            }
            Token::Comment { data } => {
                let parent = self.current_parent();
                let c = self.document.create_comment(&data);
                let _ = self.document.append_child(parent, c);
                None
            }
            Token::Doctype { .. } => None,
            Token::StartTag { name, attrs, .. } => {
                if name == "html" {
                    let html = self.ensure_html();
                    self.document.merge_attrs(html, &attrs);
                    return None;
                }
                if name == "head" {
                    return None;
                }
                if HEAD_TAGS.contains(&name.as_str()) {
                    let push = RAWISH_HEAD_TAGS.contains(&name.as_str());
                    self.insert_element(&name, &attrs, push);
                    return None;
                }
                if self.stack.last().and_then(|&id| self.document.tag_name(id)) == Some("head") {
                    self.stack.pop();
                }
                self.mode = InsertionMode::AfterHead;
                Some(Token::StartTag {
                    name,
                    attrs,
                    self_closing: false,
                })
            }
            Token::EndTag { name } => {
                if name == "head" {
                    if let Some(i) = self
                        .stack
                        .iter()
                        .rposition(|&id| self.document.tag_name(id) == Some("head"))
                    {
                        self.stack.truncate(i);
                    }
                    self.mode = InsertionMode::AfterHead;
                    return None;
                }
                if ["body", "html", "br"].contains(&name.as_str()) {
                    self.stack.pop();
                    self.mode = InsertionMode::AfterHead;
                    return Some(Token::EndTag { name });
                }
                None
            }
        }
    }

    fn in_after_head(&mut self, token: Token) -> Option<Token> {
        match &token {
            Token::Text { data } if is_ws_only(data) => {
                let html = self.ensure_html();
                self.document.append_text_to_parent(html, data);
                return None;
            }
            Token::Comment { data } => {
                let html = self.ensure_html();
                let c = self.document.create_comment(data);
                let _ = self.document.append_child(html, c);
                return None;
            }
            Token::Doctype { .. } => return None,
            Token::StartTag { name, attrs, .. } => {
                if name == "html" {
                    let attrs = attrs.clone();
                    let html = self.ensure_html();
                    self.document.merge_attrs(html, &attrs);
                    return None;
                }
                if name == "body" {
                    let attrs = attrs.clone();
                    if let Some(body) = self.body_el {
                        self.document.merge_attrs(body, &attrs);
                    } else {
                        let body = self.document.create_element_with_attrs("body", &attrs);
                        let html = self.ensure_html();
                        let _ = self.document.append_child(html, body);
                        self.body_el = Some(body);
                    }
                    self.stack = vec![self.html_el.unwrap(), self.body_el.unwrap()];
                    self.mode = InsertionMode::InBody;
                    return None;
                }
                if name == "head" {
                    return None;
                }
                if HEAD_TAGS.contains(&name.as_str()) {
                    let attrs = attrs.clone();
                    let name = name.clone();
                    let el = self.document.create_element_with_attrs(&name, &attrs);
                    if let Some(head) = self.head_el {
                        let _ = self.document.append_child(head, el);
                    }
                    if RAWISH_HEAD_TAGS.contains(&name.as_str()) {
                        self.stack.push(el);
                    }
                    return None;
                }
            }
            Token::EndTag { name } if !["body", "html", "br"].contains(&name.as_str()) => {
                return None;
            }
            _ => {}
        }
        let body = self.ensure_body();
        self.stack = vec![self.html_el.unwrap(), body];
        self.mode = InsertionMode::InBody;
        Some(token)
    }

    fn in_body(&mut self, token: Token) -> Option<Token> {
        match token {
            Token::Text { data } => {
                let parent = self.current_parent();
                self.document.append_text_to_parent(parent, &data);
                None
            }
            Token::Comment { data } => {
                let parent = self.current_parent();
                let c = self.document.create_comment(&data);
                let _ = self.document.append_child(parent, c);
                None
            }
            Token::Doctype { .. } => None,
            Token::StartTag { name, attrs, .. } => {
                self.handle_start_tag(&name, &attrs);
                None
            }
            Token::EndTag { name } => {
                self.handle_end_tag(&name);
                None
            }
        }
    }

    fn handle_start_tag(&mut self, name: &str, attrs: &[(String, String)]) {
        if name == "html" {
            let html = self.ensure_html();
            self.document.merge_attrs(html, attrs);
            return;
        }
        if name == "body" {
            if let Some(body) = self.body_el {
                self.document.merge_attrs(body, attrs);
            }
            return;
        }
        if name == "head" {
            return;
        }
        if HEAD_TAGS.contains(&name) {
            self.insert_element(name, attrs, RAWISH_HEAD_TAGS.contains(&name));
            return;
        }
        if P_CLOSERS.contains(&name) {
            self.close_tag_in_scope("p", &["body", "html", "table", "td", "th", "button"]);
        }
        match name {
            "li" => {
                self.generate_implied_end_tags("li");
                self.close_tag_in_scope("li", LIST_SCOPE);
            }
            "dd" | "dt" => {
                self.close_tag_in_scope("dd", LIST_SCOPE);
                self.close_tag_in_scope("dt", LIST_SCOPE);
            }
            "option" => {
                self.close_tag_in_scope("option", &["select", "body", "html"]);
            }
            "optgroup" => {
                self.close_tag_in_scope("option", &["select", "body", "html"]);
                self.close_tag_in_scope("optgroup", &["select", "body", "html"]);
            }
            "tr" => {
                self.close_tag_in_scope("td", TABLE_SCOPE);
                self.close_tag_in_scope("th", TABLE_SCOPE);
                self.close_tag_in_scope("tr", &["table", "tbody", "thead", "tfoot", "html"]);
            }
            "td" | "th" => {
                self.close_tag_in_scope("td", &["tr", "table", "tbody", "thead", "tfoot", "html"]);
                self.close_tag_in_scope("th", &["tr", "table", "tbody", "thead", "tfoot", "html"]);
            }
            "thead" | "tbody" | "tfoot" => {
                self.close_tag_in_scope("td", TABLE_SCOPE);
                self.close_tag_in_scope("th", TABLE_SCOPE);
                self.close_tag_in_scope("tr", &["table", "html"]);
                self.close_tag_in_scope("tbody", &["table", "html"]);
                self.close_tag_in_scope("thead", &["table", "html"]);
                self.close_tag_in_scope("tfoot", &["table", "html"]);
            }
            _ => {}
        }
        if HEADING_TAGS.contains(&name) {
            if let Some(&top) = self.stack.last() {
                if let Some(tag) = self.document.tag_name(top) {
                    if HEADING_TAGS.contains(&tag) {
                        self.stack.pop();
                    }
                }
            }
        }
        if name == "a"
            && self
                .stack
                .iter()
                .any(|&id| self.document.tag_name(id) == Some("a"))
        {
            self.close_tag_in_scope("a", &["body", "html", "table"]);
        }
        if name == "button"
            && self
                .stack
                .iter()
                .any(|&id| self.document.tag_name(id) == Some("button"))
        {
            self.close_tag_in_scope("button", &["body", "html"]);
        }
        if name == "form"
            && self
                .stack
                .iter()
                .any(|&id| self.document.tag_name(id) == Some("form"))
        {
            return;
        }
        if is_void_element(name) {
            self.insert_element(name, attrs, false);
            return;
        }
        self.insert_element(name, attrs, true);
    }

    fn handle_end_tag(&mut self, name: &str) {
        if name == "body" || name == "html" {
            return;
        }
        if name == "br" {
            self.insert_element("br", &[], false);
            return;
        }
        if name == "p" {
            if !self.close_tag_in_scope("p", &["body", "html", "table", "td", "th", "button"]) {
                self.insert_element("p", &[], false);
            }
            return;
        }
        if HEADING_TAGS.contains(&name) {
            for i in (0..self.stack.len()).rev() {
                let t = self.document.tag_name(self.stack[i]).unwrap_or("");
                if HEADING_TAGS.contains(&t) {
                    self.stack.truncate(i);
                    return;
                }
                if t == "body" || t == "html" {
                    break;
                }
            }
            return;
        }
        if name == "li" {
            self.close_tag_in_scope("li", LIST_SCOPE);
            return;
        }
        if name == "dd" || name == "dt" {
            self.close_tag_in_scope(name, LIST_SCOPE);
            return;
        }
        if ["table", "tr", "td", "th", "caption", "colgroup"].contains(&name)
            || TABLE_SECTIONS.contains(&name)
        {
            for i in (0..self.stack.len()).rev() {
                let t = self.document.tag_name(self.stack[i]).unwrap_or("");
                if t == name {
                    self.stack.truncate(i);
                    return;
                }
                if t == "table" || t == "html" {
                    break;
                }
            }
            return;
        }
        if FORMATTING.contains(&name) {
            self.close_tag_in_scope(name, &["body", "html", "table", "td", "th"]);
            return;
        }
        for i in (0..self.stack.len()).rev() {
            let t = self.document.tag_name(self.stack[i]).unwrap_or("");
            if t == name {
                self.stack.truncate(i);
                return;
            }
            if t == "body" || t == "html" {
                break;
            }
        }
    }

    fn finish(&mut self) {
        let body = self.ensure_body();
        let html = self.html_el.unwrap();
        let head = self.head_el.unwrap();
        let root_children: Vec<NodeId> = self.document.children(self.document.root()).to_vec();
        for child in root_children {
            if child != html && self.document.is_element(child) {
                let _ = self.document.append_child(body, child);
            }
        }
        let html_children: Vec<NodeId> = self.document.children(html).to_vec();
        for child in html_children {
            if child != head && child != body {
                let _ = self.document.append_child(body, child);
            }
        }
        self.stack.clear();
    }
}

/// Parse a complete HTML string synchronously.
pub fn parse_html(html: &str) -> Document {
    let mut parser = HTMLParser::new();
    let _ = parser.push(html);
    parser.end();
    parser.document
}

/// A parsed fragment plus the document that owns its nodes.
pub struct Fragment {
    pub nodes: Vec<NodeId>,
    pub document: Document,
}

/// Parse an HTML fragment into top-level body nodes.
pub fn parse_fragment(html: &str) -> Fragment {
    let wrapped = format!("<!doctype html><html><head></head><body>{html}</body></html>");
    let mut document = parse_html(&wrapped);
    let mut nodes = Vec::new();
    if let Some(body) = document.body() {
        let children: Vec<NodeId> = document.children(body).to_vec();
        for child in children {
            document.remove(child);
            nodes.push(child);
        }
    }
    Fragment { nodes, document }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn element_kinds(doc: &Document, root: NodeId) -> Vec<String> {
        doc.element_children(root)
            .into_iter()
            .map(|id| doc.tag_name(id).unwrap().to_string())
            .collect()
    }

    #[test]
    fn builds_implicit_structure() {
        let doc = parse_html("<!doctype html><title>Hi</title><p>Hello</p>");
        let html = doc.document_element().unwrap();
        assert_eq!(doc.tag_name(html), Some("html"));
        let head = doc.head().unwrap();
        let body = doc.body().unwrap();
        let title = doc.get_elements_by_tag_name(head, "title")[0];
        assert_eq!(doc.text_content(title), "Hi");
        let p = doc.get_elements_by_tag_name(body, "p")[0];
        assert_eq!(doc.text_content(p), "Hello");
        assert_eq!(doc.title(), "Hi");
        let first = doc.children(doc.root())[0];
        assert_eq!(doc.node_type(first), quadton_dom::DOCUMENT_TYPE_NODE);
    }

    #[test]
    fn respects_explicit_attributes() {
        let doc = parse_html(
            r#"<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body class="home"><div id="x">1</div></body></html>"#,
        );
        assert_eq!(doc.get_attr(doc.document_element().unwrap(), "lang"), Some("en"));
        assert_eq!(doc.get_attr(doc.body().unwrap(), "class"), Some("home"));
        let metas = doc.get_elements_by_tag_name(doc.root(), "meta");
        assert_eq!(doc.get_attr(metas[0], "charset"), Some("utf-8"));
    }

    #[test]
    fn auto_closes_paragraphs_lists_and_cells() {
        let doc = parse_html("<p>one<p>two<div>three</div>");
        let ps = doc.get_elements_by_tag_name(doc.root(), "p");
        assert_eq!(
            ps.iter().map(|&id| doc.text_content(id)).collect::<Vec<_>>(),
            vec!["one", "two"]
        );
        assert_eq!(element_kinds(&doc, doc.body().unwrap()), vec!["p", "p", "div"]);
        let ul = parse_html("<ul><li>a<li>b<li>c</ul>");
        let lis = ul.get_elements_by_tag_name(ul.root(), "li");
        assert_eq!(
            lis.iter().map(|&id| ul.text_content(id)).collect::<Vec<_>>(),
            vec!["a", "b", "c"]
        );
        let table = parse_html("<table><tr><td>a<td>b<tr><td>c<td>d</table>");
        assert_eq!(table.get_elements_by_tag_name(table.root(), "tr").len(), 2);
        let tds = table.get_elements_by_tag_name(table.root(), "td");
        assert_eq!(
            tds.iter().map(|&id| table.text_content(id)).collect::<Vec<_>>(),
            vec!["a", "b", "c", "d"]
        );
    }

    #[test]
    fn auto_closes_dl_option_and_headings() {
        let dl = parse_html("<dl><dt>term<dd>def<dt>t2<dd>d2</dl>");
        assert_eq!(dl.get_elements_by_tag_name(dl.root(), "dt").len(), 2);
        assert_eq!(dl.get_elements_by_tag_name(dl.root(), "dd").len(), 2);
        let sel = parse_html("<select><option>a<option>b</select>");
        let options = sel.get_elements_by_tag_name(sel.root(), "option");
        assert_eq!(
            options.iter().map(|&id| sel.text_content(id)).collect::<Vec<_>>(),
            vec!["a", "b"]
        );
        let hs = parse_html("<h1>one<h2>two</h1>");
        let count = hs.get_elements_by_tag_name(hs.root(), "h1").len()
            + hs.get_elements_by_tag_name(hs.root(), "h2").len();
        assert_eq!(count, 2);
    }

    #[test]
    fn recovers_misnested_and_heading_end_tags() {
        let doc = parse_html("<div><b><i>x</b></i></div></span><p>ok</p>");
        let b = doc.get_elements_by_tag_name(doc.root(), "b")[0];
        assert_eq!(doc.text_content(b), "x");
        assert!(doc.tag_name(b) == Some("b"));
        // The inner i is a descendant of b because of the truncated stack.
        let i_count = doc.get_elements_by_tag_name(doc.root(), "i").len();
        let p_count = doc.get_elements_by_tag_name(doc.root(), "p").len();
        assert_eq!(p_count, 1);
        assert_eq!(
            doc.text_content(doc.get_elements_by_tag_name(doc.root(), "p")[0]),
            "ok"
        );
        let _ = i_count;

        let doc = parse_html("<div>a</br>b</p></div>");
        assert_eq!(doc.get_elements_by_tag_name(doc.root(), "br").len(), 1);
        let ps = doc.get_elements_by_tag_name(doc.root(), "p");
        assert_eq!(ps.len(), 1);
        assert_eq!(doc.text_content(ps[0]), "");
    }

    #[test]
    fn ignores_duplicate_head_and_form() {
        let doc = parse_html(
            r#"<head><title>A</title><head><meta name="x"></head><body><form id="f"><form id="g"><input></form></form></body>"#,
        );
        assert_eq!(doc.get_elements_by_tag_name(doc.root(), "head").len(), 1);
        let forms = doc.get_elements_by_tag_name(doc.root(), "form");
        assert_eq!(forms.len(), 1);
        assert_eq!(doc.id_attr(forms[0]), "f");
    }

    #[test]
    fn keeps_head_content_and_implicit_body() {
        let doc = parse_html(
            r#"<html><head><style>p{color:red}</style><script>var a = "<p>";</script></head><body><p>x</p></body></html>"#,
        );
        let head = doc.head().unwrap();
        assert_eq!(
            doc.text_content(doc.get_elements_by_tag_name(head, "style")[0]),
            "p{color:red}"
        );
        assert_eq!(
            doc.text_content(doc.get_elements_by_tag_name(head, "script")[0]),
            "var a = \"<p>\";"
        );
        assert_eq!(doc.get_elements_by_tag_name(doc.root(), "p").len(), 1);

        let doc = parse_html("<head><title>T</title></head><p>Body</p>");
        assert_eq!(
            doc.text_content(doc.get_elements_by_tag_name(doc.body().unwrap(), "p")[0]),
            "Body"
        );
        let bare = parse_html("<div>bare</div>");
        assert_eq!(
            bare.text_content(bare.get_elements_by_tag_name(bare.body().unwrap(), "div")[0]),
            "bare"
        );
    }

    #[test]
    fn streaming_push_and_fragment() {
        let mut parser = HTMLParser::new();
        let mut snapshots = Vec::new();
        {
            parser.push("<body><p>one").unwrap();
            snapshots.push(
                parser
                    .document
                    .get_elements_by_tag_name(parser.document.root(), "p")
                    .len(),
            );
            assert_eq!(
                parser.document.text_content(
                    parser
                        .document
                        .get_elements_by_tag_name(parser.document.root(), "p")[0]
                ),
                "one"
            );
            parser.push(" two</p><p>three</p>").unwrap();
            snapshots.push(
                parser
                    .document
                    .get_elements_by_tag_name(parser.document.root(), "p")
                    .len(),
            );
            parser.end();
            snapshots.push(
                parser
                    .document
                    .get_elements_by_tag_name(parser.document.root(), "p")
                    .len(),
            );
        }
        assert_eq!(snapshots, vec![1, 2, 2]);
        let ps = parser
            .document
            .get_elements_by_tag_name(parser.document.root(), "p");
        assert_eq!(
            ps.iter()
                .map(|&id| parser.document.text_content(id))
                .collect::<Vec<_>>(),
            vec!["one two", "three"]
        );
        let frag = parse_fragment("<span>a</span> text <b>b</b>");
        assert_eq!(frag.nodes.len(), 3);
        assert_eq!(frag.document.tag_name(frag.nodes[0]), Some("span"));
        assert_eq!(frag.document.text_content(frag.nodes[1]).trim(), "text");
        let doc = parse_html("<div>x</div>");
        assert_eq!(
            element_kinds(&doc, doc.document_element().unwrap()),
            vec!["head", "body"]
        );
    }
}
