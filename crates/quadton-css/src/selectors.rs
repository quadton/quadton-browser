//! CSS selector parsing and matching.

use quadton_dom::{Document, NodeId, NodeKind, DOCUMENT_NODE};

use crate::tokenizer::{tokenize_css, CssToken, CssTokenType};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttrOp {
    Eq,
    Includes,
    Dash,
    Prefix,
    Suffix,
    Substring,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttrSelector {
    pub name: String,
    pub op: Option<AttrOp>,
    pub value: Option<String>,
    pub case_insensitive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PseudoSelector {
    pub name: String,
    pub arg: Option<String>,
    pub selectors: Option<SelectorList>,
    pub nth: Option<(i32, i32)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CompoundSelector {
    pub tag: Option<String>,
    pub id: Option<String>,
    pub ids: Vec<String>,
    pub classes: Vec<String>,
    pub attrs: Vec<AttrSelector>,
    pub pseudos: Vec<PseudoSelector>,
    pub pseudo_element: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Combinator {
    Descendant,
    Child,
    Adjacent,
    Sibling,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComplexSelector {
    pub compounds: Vec<CompoundSelector>,
    /// `combinators[i]` sits between `compounds[i]` and `compounds[i + 1]`.
    pub combinators: Vec<Combinator>,
    pub specificity: [i32; 3],
    pub pseudo_element: Option<String>,
}

pub type SelectorList = Vec<ComplexSelector>;

const PSEUDO_ELEMENTS: &[&str] = &[
    "before",
    "after",
    "first-line",
    "first-letter",
    "selection",
    "placeholder",
    "marker",
    "backdrop",
];
const LEGACY_PSEUDO_ELEMENTS: &[&str] = &["before", "after", "first-line", "first-letter"];
const NEVER_MATCH: &[&str] = &[
    "hover",
    "active",
    "focus",
    "focus-visible",
    "focus-within",
    "visited",
    "target",
    "target-within",
    "fullscreen",
    "playing",
    "paused",
    "indeterminate",
];
const KNOWN_PSEUDOS: &[&str] = &[
    "root",
    "empty",
    "first-child",
    "last-child",
    "only-child",
    "first-of-type",
    "last-of-type",
    "only-of-type",
    "checked",
    "disabled",
    "enabled",
    "link",
    "any-link",
    "required",
    "optional",
    "not",
    "is",
    "where",
    "matches",
    "any",
    "scope",
];

struct SelectorParser {
    tokens: Vec<CssToken>,
    i: usize,
}

impl SelectorParser {
    fn new(tokens: Vec<CssToken>) -> Self {
        Self { tokens, i: 0 }
    }

    fn peek(&self) -> Option<&CssToken> {
        self.tokens.get(self.i)
    }
    fn next(&mut self) -> Option<CssToken> {
        let t = self.tokens.get(self.i).cloned();
        if t.is_some() {
            self.i += 1;
        }
        t
    }
    fn skip_ws(&mut self) -> bool {
        let mut skipped = false;
        while self.peek().is_some_and(|t| t.kind == CssTokenType::Whitespace) {
            self.i += 1;
            skipped = true;
        }
        skipped
    }

    fn parse_list(&mut self, stop_at_close_paren: bool) -> Result<SelectorList, ()> {
        let mut list = Vec::new();
        self.skip_ws();
        if self.peek().is_some_and(|t| t.kind == CssTokenType::Comma)
            || (self.peek().is_none() && !stop_at_close_paren)
        {
            return Err(());
        }
        while self.peek().is_some() {
            if let Some(sel) = self.parse_complex(stop_at_close_paren)? {
                list.push(sel);
            }
            self.skip_ws();
            if self.peek().is_some_and(|t| t.kind == CssTokenType::Comma) {
                self.i += 1;
                self.skip_ws();
                continue;
            }
            break;
        }
        if self.peek().is_some() {
            return Err(());
        }
        Ok(list)
    }

    fn parse_complex(&mut self, stop_at_close_paren: bool) -> Result<Option<ComplexSelector>, ()> {
        self.skip_ws();
        let Some(first) = self.parse_compound()? else {
            return Ok(None);
        };
        if first.pseudo_element.is_some() {
            self.skip_to_end(stop_at_close_paren);
            return Ok(None);
        }
        let mut compounds = vec![first];
        let mut combinators = Vec::new();
        let mut pseudo_element = None;
        loop {
            let had_ws = self.skip_ws();
            let Some(t) = self.peek().cloned() else { break };
            if t.kind == CssTokenType::Comma || (stop_at_close_paren && t.kind == CssTokenType::RParen) {
                break;
            }
            let comb = if t.kind == CssTokenType::Delim && matches!(t.value.as_str(), ">" | "+" | "~") {
                self.i += 1;
                self.skip_ws();
                match t.value.as_str() {
                    ">" => Combinator::Child,
                    "+" => Combinator::Adjacent,
                    _ => Combinator::Sibling,
                }
            } else if had_ws {
                Combinator::Descendant
            } else {
                return Err(());
            };
            let Some(compound) = self.parse_compound()? else {
                return Err(());
            };
            if compound.pseudo_element.is_some() {
                pseudo_element = compound.pseudo_element.clone();
                self.skip_to_end(stop_at_close_paren);
                break;
            }
            compounds.push(compound);
            combinators.push(comb);
        }
        if pseudo_element.is_some() {
            return Ok(None);
        }
        let specificity = compute_specificity(&compounds);
        Ok(Some(ComplexSelector {
            compounds,
            combinators,
            specificity,
            pseudo_element: None,
        }))
    }

    fn skip_to_end(&mut self, stop_at_close_paren: bool) {
        let mut depth = 0i32;
        while let Some(t) = self.peek() {
            match t.kind {
                CssTokenType::LParen | CssTokenType::Function => depth += 1,
                CssTokenType::RParen => {
                    if depth == 0 && stop_at_close_paren {
                        break;
                    }
                    depth = (depth - 1).max(0);
                }
                CssTokenType::Comma if depth == 0 => break,
                _ => {}
            }
            self.i += 1;
        }
    }

    fn parse_compound(&mut self) -> Result<Option<CompoundSelector>, ()> {
        let mut c = CompoundSelector::default();
        let mut any = false;
        let mut pseudo_element: Option<String> = None;
        while let Some(t) = self.peek().cloned() {
            if t.kind == CssTokenType::Ident {
                if any {
                    break;
                }
                self.i += 1;
                c.tag = Some(t.value.to_ascii_lowercase());
                any = true;
            } else if t.kind == CssTokenType::Delim && t.value == "*" && !any {
                self.i += 1;
                c.tag = Some("*".into());
                any = true;
            } else if t.kind == CssTokenType::Hash {
                self.i += 1;
                if c.id.is_none() {
                    c.id = Some(t.value.clone());
                }
                c.ids.push(t.value);
                any = true;
            } else if t.kind == CssTokenType::Delim && t.value == "." {
                self.i += 1;
                let name = self.next().ok_or(())?;
                if name.kind != CssTokenType::Ident {
                    return Err(());
                }
                c.classes.push(name.value);
                any = true;
            } else if t.kind == CssTokenType::LBracket {
                self.i += 1;
                self.skip_ws();
                let name_tok = self.next().ok_or(())?;
                if name_tok.kind != CssTokenType::Ident {
                    return Err(());
                }
                let mut attr = AttrSelector {
                    name: name_tok.value.to_ascii_lowercase(),
                    op: None,
                    value: None,
                    case_insensitive: false,
                };
                self.skip_ws();
                if let Some(op) = self.peek().cloned() {
                    if op.kind == CssTokenType::Delim
                        && ["=", "~", "|", "^", "$", "*"].contains(&op.value.as_str())
                    {
                        self.i += 1;
                        let mut oper = op.value;
                        if oper != "=" {
                            let eq = self.next().ok_or(())?;
                            if eq.kind != CssTokenType::Delim || eq.value != "=" {
                                return Err(());
                            }
                            oper.push('=');
                        }
                        attr.op = Some(match oper.as_str() {
                            "=" => AttrOp::Eq,
                            "~=" => AttrOp::Includes,
                            "|=" => AttrOp::Dash,
                            "^=" => AttrOp::Prefix,
                            "$=" => AttrOp::Suffix,
                            _ => AttrOp::Substring,
                        });
                        self.skip_ws();
                        let val = self.next().ok_or(())?;
                        if ![CssTokenType::Ident, CssTokenType::String, CssTokenType::Number]
                            .contains(&val.kind)
                        {
                            return Err(());
                        }
                        attr.value = Some(val.value);
                        self.skip_ws();
                        if let Some(flag) = self.peek().cloned() {
                            if flag.kind == CssTokenType::Ident
                                && (flag.value.eq_ignore_ascii_case("i")
                                    || flag.value.eq_ignore_ascii_case("s"))
                            {
                                attr.case_insensitive = flag.value.eq_ignore_ascii_case("i");
                                self.i += 1;
                                self.skip_ws();
                            }
                        }
                    }
                }
                let close = self.next().ok_or(())?;
                if close.kind != CssTokenType::RBracket {
                    return Err(());
                }
                c.attrs.push(attr);
                any = true;
            } else if t.kind == CssTokenType::Colon {
                self.i += 1;
                let mut double_colon = false;
                if self.peek().is_some_and(|x| x.kind == CssTokenType::Colon) {
                    double_colon = true;
                    self.i += 1;
                }
                let name_tok = self.next().ok_or(())?;
                if name_tok.kind != CssTokenType::Ident && name_tok.kind != CssTokenType::Function {
                    return Err(());
                }
                let name = name_tok.value.to_ascii_lowercase();
                let mut arg: Option<String> = None;
                let mut arg_selectors: Option<SelectorList> = None;
                if name_tok.kind == CssTokenType::Function {
                    let start = self.i;
                    let mut depth = 0i32;
                    while let Some(tt) = self.peek() {
                        if tt.kind == CssTokenType::LParen || tt.kind == CssTokenType::Function {
                            depth += 1;
                        } else if tt.kind == CssTokenType::RParen {
                            if depth == 0 {
                                break;
                            }
                            depth -= 1;
                        }
                        self.i += 1;
                    }
                    let close = self.next().ok_or(())?;
                    if close.kind != CssTokenType::RParen {
                        return Err(());
                    }
                    let raw: String = self.tokens[start..self.i - 1]
                        .iter()
                        .map(|x| match x.kind {
                            CssTokenType::Hash => format!("#{}", x.value),
                            CssTokenType::Function => format!("{}(", x.value),
                            CssTokenType::String => format!("\"{}\"", x.value),
                            _ => x.value.clone(),
                        })
                        .collect();
                    let arg_value = raw.trim().to_string();
                    if matches!(name.as_str(), "not" | "is" | "where" | "matches" | "any" | "has") {
                        let mut parse_arg = arg_value.clone();
                        if name == "has" {
                            let trimmed = arg_value.trim();
                            if trimmed.starts_with('>')
                                || trimmed.starts_with('+')
                                || trimmed.starts_with('~')
                            {
                                parse_arg = trimmed[1..].trim().to_string();
                            }
                        }
                        if !parse_arg.is_empty() {
                            arg_selectors = Some(parse_selector_list(&parse_arg));
                        }
                    }
                    arg = Some(arg_value);
                }
                if double_colon || LEGACY_PSEUDO_ELEMENTS.contains(&name.as_str()) {
                    if !PSEUDO_ELEMENTS.contains(&name.as_str()) {
                        return Err(());
                    }
                    pseudo_element = Some(name);
                    any = true;
                    break;
                }
                let mut pseudo = PseudoSelector {
                    name: name.clone(),
                    arg: arg.clone(),
                    selectors: arg_selectors,
                    nth: None,
                };
                if matches!(
                    name.as_str(),
                    "nth-child" | "nth-last-child" | "nth-of-type" | "nth-last-of-type"
                ) {
                    pseudo.nth = Some(parse_nth(arg.as_deref().unwrap_or("")).ok_or(())?);
                } else if !KNOWN_PSEUDOS.contains(&name.as_str()) && !NEVER_MATCH.contains(&name.as_str()) {
                    pseudo.name = name;
                }
                c.pseudos.push(pseudo);
                any = true;
            } else {
                break;
            }
        }
        if !any {
            return Ok(None);
        }
        if pseudo_element.is_some() {
            c.pseudo_element = pseudo_element;
        }
        Ok(Some(c))
    }
}

fn compute_specificity(compounds: &[CompoundSelector]) -> [i32; 3] {
    let mut a = 0;
    let mut b = 0;
    let mut c = 0;
    for comp in compounds {
        a += comp.ids.len() as i32;
        b += (comp.classes.len() + comp.attrs.len()) as i32;
        if comp.tag.as_deref().is_some_and(|t| t != "*") {
            c += 1;
        }
        for p in &comp.pseudos {
            if p.name == "where" {
                continue;
            }
            if matches!(p.name.as_str(), "not" | "is" | "matches" | "any" | "has") {
                if let Some(subs) = &p.selectors {
                    let mut best = [0, 0, 0];
                    for s in subs {
                        if compare_specificity(s.specificity, best) > 0 {
                            best = s.specificity;
                        }
                    }
                    a += best[0];
                    b += best[1];
                    c += best[2];
                } else {
                    b += 1;
                }
            } else {
                b += 1;
            }
        }
    }
    [a, b, c]
}

pub fn compare_specificity(x: [i32; 3], y: [i32; 3]) -> i32 {
    if x[0] != y[0] {
        return x[0] - y[0];
    }
    if x[1] != y[1] {
        return x[1] - y[1];
    }
    x[2] - y[2]
}

/// Parse "an+b" / "odd" / "even" / "3" / "2n+1" / "-n+3".
pub fn parse_nth(arg: &str) -> Option<(i32, i32)> {
    let s: String = arg
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    if s == "odd" {
        return Some((2, 1));
    }
    if s == "even" {
        return Some((2, 0));
    }
    if let Ok(n) = s.parse::<i32>() {
        if s.chars().all(|c| c.is_ascii_digit() || c == '+' || c == '-') {
            return Some((0, n));
        }
    }
    let n_at = s.find('n')?;
    let a_part = &s[..n_at];
    let b_part = &s[n_at + 1..];
    let a = match a_part {
        "" | "+" => 1,
        "-" => -1,
        other => other.parse::<i32>().ok()?,
    };
    let b = if b_part.is_empty() {
        0
    } else {
        if !(b_part.starts_with('+') || b_part.starts_with('-')) {
            return None;
        }
        b_part.parse::<i32>().ok()?
    };
    Some((a, b))
}

fn nth_matches(nth: (i32, i32), index: i32) -> bool {
    let (a, b) = nth;
    if a == 0 {
        return index == b;
    }
    let diff = index - b;
    diff % a == 0 && diff / a >= 0
}

fn matches_attr(doc: &Document, el: NodeId, sel: &AttrSelector) -> bool {
    let Some(raw) = doc.get_attr(el, &sel.name) else {
        return false;
    };
    let Some(op) = sel.op else { return true };
    let mut actual = raw.to_string();
    let mut wanted = sel.value.clone().unwrap_or_default();
    if sel.case_insensitive {
        actual = actual.to_ascii_lowercase();
        wanted = wanted.to_ascii_lowercase();
    }
    match op {
        AttrOp::Eq => actual == wanted,
        AttrOp::Includes => !wanted.is_empty() && actual.split_whitespace().any(|p| p == wanted),
        AttrOp::Dash => actual == wanted || actual.starts_with(&format!("{wanted}-")),
        AttrOp::Prefix => !wanted.is_empty() && actual.starts_with(&wanted),
        AttrOp::Suffix => !wanted.is_empty() && actual.ends_with(&wanted),
        AttrOp::Substring => !wanted.is_empty() && actual.contains(&wanted),
    }
}

fn prev_count(doc: &Document, mut el: NodeId) -> i32 {
    let mut n = 0;
    while let Some(s) = doc.previous_element_sibling(el) {
        n += 1;
        el = s;
    }
    n
}

fn next_count(doc: &Document, mut el: NodeId) -> i32 {
    let mut n = 0;
    while let Some(s) = doc.next_element_sibling(el) {
        n += 1;
        el = s;
    }
    n
}

fn matches_pseudo(doc: &Document, el: NodeId, p: &PseudoSelector) -> bool {
    let name = p.name.as_str();
    if NEVER_MATCH.contains(&name) {
        return false;
    }
    match name {
        "root" => doc
            .parent(el)
            .is_some_and(|parent| doc.node_type(parent) == DOCUMENT_NODE),
        "scope" => true,
        "empty" => doc.children(el).iter().all(|&c| match doc.node_kind(c) {
            NodeKind::Element { .. } => false,
            NodeKind::Text(data) => data.is_empty(),
            _ => true,
        }),
        "first-child" => doc.previous_element_sibling(el).is_none(),
        "last-child" => doc.next_element_sibling(el).is_none(),
        "only-child" => doc.previous_element_sibling(el).is_none() && doc.next_element_sibling(el).is_none(),
        "first-of-type" => doc
            .previous_element_sibling(el)
            .is_none_or(|sib| doc.tag_name(sib) != doc.tag_name(el)),
        "last-of-type" => doc
            .next_element_sibling(el)
            .is_none_or(|sib| doc.tag_name(sib) != doc.tag_name(el)),
        "only-of-type" => {
            let prev_same = doc
                .previous_element_sibling(el)
                .is_some_and(|sib| doc.tag_name(sib) == doc.tag_name(el));
            let next_same = doc
                .next_element_sibling(el)
                .is_some_and(|sib| doc.tag_name(sib) == doc.tag_name(el));
            !prev_same && !next_same
        }
        "nth-child" => p.nth.is_some_and(|nth| nth_matches(nth, prev_count(doc, el) + 1)),
        "nth-last-child" => p.nth.is_some_and(|nth| nth_matches(nth, next_count(doc, el) + 1)),
        "nth-of-type" => {
            let Some(nth) = p.nth else { return false };
            let mut pos = 1;
            let mut s = doc.previous_element_sibling(el);
            while let Some(sib) = s {
                if doc.tag_name(sib) == doc.tag_name(el) {
                    pos += 1;
                }
                s = doc.previous_element_sibling(sib);
            }
            nth_matches(nth, pos)
        }
        "nth-last-of-type" => {
            let Some(nth) = p.nth else { return false };
            let mut pos = 1;
            let mut s = doc.next_element_sibling(el);
            while let Some(sib) = s {
                if doc.tag_name(sib) == doc.tag_name(el) {
                    pos += 1;
                }
                s = doc.next_element_sibling(sib);
            }
            nth_matches(nth, pos)
        }
        "not" => p.selectors.as_ref().is_some_and(|sels| {
            !sels
                .iter()
                .any(|s| match_complex(doc, el, s, s.compounds.len() - 1))
        }),
        "is" | "matches" | "any" | "where" => p.selectors.as_ref().is_some_and(|sels| {
            sels.iter()
                .any(|s| match_complex(doc, el, s, s.compounds.len() - 1))
        }),
        "has" => {
            let Some(sels) = &p.selectors else { return false };
            let matches_one = |node: NodeId| {
                sels.iter()
                    .any(|s| match_complex(doc, node, s, s.compounds.len() - 1))
            };
            let rel = p.arg.as_deref().unwrap_or("").trim().chars().next();
            match rel {
                Some('>') => doc.element_children(el).into_iter().any(matches_one),
                Some('+') => doc.next_element_sibling(el).is_some_and(matches_one),
                Some('~') => {
                    let mut sib = doc.next_element_sibling(el);
                    while let Some(s) = sib {
                        if matches_one(s) {
                            return true;
                        }
                        sib = doc.next_element_sibling(s);
                    }
                    false
                }
                _ => doc.elements(el).into_iter().any(matches_one),
            }
        }
        "checked" => doc.has_attr(el, "checked") || doc.has_attr(el, "selected"),
        "disabled" => doc.has_attr(el, "disabled"),
        "enabled" => !doc.has_attr(el, "disabled"),
        "required" => doc.has_attr(el, "required"),
        "optional" => !doc.has_attr(el, "required"),
        "link" | "any-link" => matches!(doc.tag_name(el), Some("a" | "area")) && doc.has_attr(el, "href"),
        _ => false,
    }
}

fn matches_compound(doc: &Document, el: NodeId, c: &CompoundSelector) -> bool {
    if let Some(tag) = &c.tag {
        if tag != "*" && doc.tag_name(el) != Some(tag.as_str()) {
            return false;
        }
    }
    if let Some(id) = &c.id {
        if doc.id_attr(el) != id {
            return false;
        }
    }
    if !c.classes.is_empty() {
        let list = doc.class_list(el);
        if !c.classes.iter().all(|cls| list.iter().any(|x| x == cls)) {
            return false;
        }
    }
    for attr in &c.attrs {
        if !matches_attr(doc, el, attr) {
            return false;
        }
    }
    for p in &c.pseudos {
        if !matches_pseudo(doc, el, p) {
            return false;
        }
    }
    true
}

fn match_complex(doc: &Document, el: NodeId, sel: &ComplexSelector, idx: usize) -> bool {
    if !matches_compound(doc, el, &sel.compounds[idx]) {
        return false;
    }
    if idx == 0 {
        return true;
    }
    match sel.combinators[idx - 1] {
        Combinator::Child => doc
            .parent_element(el)
            .is_some_and(|p| match_complex(doc, p, sel, idx - 1)),
        Combinator::Descendant => {
            let mut p = doc.parent_element(el);
            while let Some(parent) = p {
                if match_complex(doc, parent, sel, idx - 1) {
                    return true;
                }
                p = doc.parent_element(parent);
            }
            false
        }
        Combinator::Adjacent => doc
            .previous_element_sibling(el)
            .is_some_and(|sib| match_complex(doc, sib, sel, idx - 1)),
        Combinator::Sibling => {
            let mut sib = doc.previous_element_sibling(el);
            while let Some(s) = sib {
                if match_complex(doc, s, sel, idx - 1) {
                    return true;
                }
                sib = doc.previous_element_sibling(s);
            }
            false
        }
    }
}

/// Parse a selector list. Invalid selectors are dropped.
pub fn parse_selector_list(selector: &str) -> SelectorList {
    let tokens = tokenize_css(selector);
    let mut groups: Vec<Vec<CssToken>> = vec![Vec::new()];
    let mut depth = 0i32;
    for t in tokens {
        match t.kind {
            CssTokenType::LParen | CssTokenType::Function | CssTokenType::LBracket => depth += 1,
            CssTokenType::RParen | CssTokenType::RBracket => depth = (depth - 1).max(0),
            _ => {}
        }
        if t.kind == CssTokenType::Comma && depth == 0 {
            groups.push(Vec::new());
            continue;
        }
        groups.last_mut().unwrap().push(t);
    }
    let mut result = Vec::new();
    for group in groups {
        if !group.iter().any(|t| t.kind != CssTokenType::Whitespace) {
            continue;
        }
        let mut parser = SelectorParser::new(group);
        if let Ok(sub) = parser.parse_list(false) {
            result.extend(sub);
        }
    }
    result
}

pub fn parse_selector(selector: &str) -> Option<ComplexSelector> {
    parse_selector_list(selector).into_iter().next()
}

pub fn matches_selector_list(doc: &Document, el: NodeId, list: &SelectorList) -> bool {
    list.iter()
        .any(|sel| !sel.compounds.is_empty() && match_complex(doc, el, sel, sel.compounds.len() - 1))
}

/// Returns the highest specificity among selectors in `list` that match.
pub fn match_specificity(doc: &Document, el: NodeId, list: &SelectorList) -> Option<[i32; 3]> {
    let mut best: Option<[i32; 3]> = None;
    for sel in list {
        if !sel.compounds.is_empty()
            && match_complex(doc, el, sel, sel.compounds.len() - 1)
            && best.is_none_or(|b| compare_specificity(sel.specificity, b) > 0)
        {
            best = Some(sel.specificity);
        }
    }
    best
}

pub fn matches(doc: &Document, el: NodeId, selector: &str) -> bool {
    matches_selector_list(doc, el, &parse_selector_list(selector))
}

/// Query descendants of `root` that match `selector`.
pub fn query_selector_all(doc: &Document, root: NodeId, selector: &str) -> Vec<NodeId> {
    let list = parse_selector_list(selector);
    if list.is_empty() {
        return Vec::new();
    }
    doc.elements(root)
        .into_iter()
        .filter(|&el| matches_selector_list(doc, el, &list))
        .collect()
}

pub fn query_selector(doc: &Document, root: NodeId, selector: &str) -> Option<NodeId> {
    let list = parse_selector_list(selector);
    if list.is_empty() {
        return None;
    }
    doc.elements(root)
        .into_iter()
        .find(|&el| matches_selector_list(doc, el, &list))
}

/// Match an element against a parsed list, exposed for the cascade.
pub fn element_matches(doc: &Document, el: NodeId, sel: &ComplexSelector) -> bool {
    !sel.compounds.is_empty() && match_complex(doc, el, sel, sel.compounds.len() - 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use quadton_html::parse_html;

    fn ids(doc: &Document, html: &str, selector: &str) -> Vec<NodeId> {
        let _ = html;
        query_selector_all(doc, doc.root(), selector)
    }

    fn doc() -> Document {
        parse_html(
            r#"<div id="root" class="app dark">
      <ul class="list">
        <li class="item first" data-kind="a b">one</li>
        <li class="item" data-kind="ab">two</li>
        <li class="item last" lang="en-US">three</li>
      </ul>
      <p class="text"><a href="https://example.com/page.html" title="Hello">link</a></p>
      <input type="checkbox" checked disabled>
      <span></span>
    </div>"#,
        )
    }

    #[test]
    fn simple_compounds_and_combinators() {
        let d = doc();
        assert_eq!(parse_selector_list("div").len(), 1);
        assert_eq!(ids(&d, "", "li.item").len(), 3);
        assert_eq!(ids(&d, "", "#root.dark").len(), 1);
        assert_eq!(ids(&d, "", ".item.last").len(), 1);
        assert!(ids(&d, "", "*").len() > 8);
        assert_eq!(ids(&d, "", "ul > li").len(), 3);
        assert_eq!(ids(&d, "", "div li").len(), 3);
        assert_eq!(ids(&d, "", "li + li").len(), 2);
        assert_eq!(ids(&d, "", "li.first ~ li").len(), 2);
        assert_eq!(ids(&d, "", "p a").len(), 1);
        assert_eq!(ids(&d, "", "ul > p").len(), 0);
    }

    #[test]
    fn attribute_selectors() {
        let d = doc();
        assert_eq!(ids(&d, "", "a[href]").len(), 1);
        assert_eq!(ids(&d, "", r#"a[href^="https"]"#).len(), 1);
        assert_eq!(ids(&d, "", r#"a[href$=".html"]"#).len(), 1);
        assert_eq!(ids(&d, "", r#"a[title="hello" i]"#).len(), 1);
        assert_eq!(ids(&d, "", r#"li[data-kind~="b"]"#).len(), 1);
        assert_eq!(ids(&d, "", r#"li[lang|="en"]"#).len(), 1);
        assert_eq!(ids(&d, "", r#"li[data-kind*="b"]"#).len(), 2);
        assert_eq!(ids(&d, "", r#"a[href="nope"]"#).len(), 0);
    }

    #[test]
    fn structural_and_state_pseudos() {
        let d = doc();
        for (sel, n) in [
            ("li:first-child", 1),
            ("li:last-child", 1),
            ("li:nth-child(2)", 1),
            ("li:nth-child(odd)", 2),
            ("li:nth-child(2n)", 1),
            ("li:nth-last-child(1)", 1),
            ("li:nth-child(3n+1)", 1),
            ("li:not(.first)", 2),
            ("li:is(.first, .last)", 2),
            ("li:where(.first)", 1),
            ("p:first-of-type", 1),
            ("input:checked", 1),
            ("input:disabled", 1),
            ("a:any-link", 1),
            ("span:empty", 1),
            ("html:root", 1),
            ("li:hover", 0),
            ("li:only-child", 0),
            ("head:only-of-type", 1),
        ] {
            assert_eq!(ids(&d, "", sel).len(), n, "{sel}");
        }
    }

    #[test]
    fn drops_pseudo_elements_and_invalid_selectors() {
        assert!(parse_selector_list("div::before").is_empty());
        assert!(parse_selector_list("p:after").is_empty());
        assert!(parse_selector_list("p:first-line").is_empty());
        assert_eq!(parse_selector_list("p:hover").len(), 1);
        assert_eq!(parse_selector_list("..bad, p").len(), 1);
        assert!(parse_selector_list("").is_empty());
        assert_eq!(parse_selector_list("p:nth-child(2n+1)").len(), 1);
        assert!(parse_selector_list("p:nth-child(bad)").is_empty());
        assert_eq!(parse_nth("odd"), Some((2, 1)));
        assert_eq!(parse_nth("even"), Some((2, 0)));
        assert_eq!(parse_nth("3"), Some((0, 3)));
        assert_eq!(parse_nth("-n+3"), Some((-1, 3)));
        assert_eq!(parse_nth("nonsense"), None);
    }

    #[test]
    fn specificity() {
        let spec = |s: &str| parse_selector_list(s)[0].specificity;
        assert_eq!(spec("#id .c p"), [1, 1, 1]);
        assert_eq!(spec("ul li a"), [0, 0, 3]);
        assert_eq!(spec("a[href]"), [0, 1, 1]);
        assert_eq!(spec("*"), [0, 0, 0]);
        assert_eq!(spec(":not(#x)"), [1, 0, 0]);
        assert_eq!(spec(":where(#x)"), [0, 0, 0]);
        assert_eq!(spec("li:nth-child(2n)"), [0, 1, 1]);
        assert!(compare_specificity([1, 0, 0], [0, 9, 9]) > 0);
        assert_eq!(compare_specificity([0, 1, 1], [0, 1, 1]), 0);
    }

    #[test]
    fn dom_style_helper_matches_closest() {
        let d = doc();
        let a = query_selector(&d, d.root(), "a").unwrap();
        assert!(matches(&d, a, "p > a[href]"));
        // closest: walk ancestors including self.
        let closest_wrap = |sel: &str| {
            let mut cur = Some(a);
            while let Some(el) = cur {
                if matches(&d, el, sel) {
                    return Some(el);
                }
                cur = d.parent_element(el);
            }
            None
        };
        assert!(closest_wrap(".wrap").is_none());
        assert!(closest_wrap("p.text").is_some());
    }
}
