//! Build the box tree from a styled DOM.

use std::collections::HashMap;

use quadton_css::Style;
use quadton_dom::{Document, NodeId, NodeKind};

use crate::{BoxId, BoxNode, BoxType, ReplacedInfo, ReplacedKind};

const SKIP_TAGS: &[&str] = &[
    "head", "title", "meta", "link", "style", "script", "template", "base",
];

const BLOCK_DISPLAYS: &[&str] = &["block", "flex", "grid", "table", "list-item", "flow-root"];

pub fn white_space_mode(style: &Style) -> &'static str {
    match style.get("white-space").to_ascii_lowercase().as_str() {
        "pre" => "pre",
        "pre-wrap" | "break-spaces" => "pre-wrap",
        "nowrap" => "nowrap",
        _ => "normal",
    }
}

pub fn transform_text(text: &str, style: &Style) -> String {
    match style.get("text-transform").to_ascii_lowercase().as_str() {
        "uppercase" => text.to_uppercase(),
        "lowercase" => text.to_lowercase(),
        other if other.starts_with("capitalize") => text
            .split(' ')
            .map(|word| {
                let mut chars = word.chars();
                match chars.next() {
                    Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                    None => String::new(),
                }
            })
            .collect::<Vec<_>>()
            .join(" "),
        _ => text.to_string(),
    }
}

pub fn collapse_text(text: &str, mode: &str) -> String {
    if mode == "pre" || mode == "pre-wrap" {
        return text.replace("\r\n", "\n").replace('\r', "\n");
    }
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for ch in text.chars() {
        if ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\u{000c}' {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(ch);
            in_space = false;
        }
    }
    out
}

fn replaced_info(doc: &Document, el: NodeId, tag: &str) -> Option<ReplacedInfo> {
    match tag {
        "img" => Some(ReplacedInfo {
            kind: ReplacedKind::Image,
            src: doc
                .get_attr(el, "src")
                .or_else(|| doc.get_attr(el, "data-src"))
                .or_else(|| doc.get_attr(el, "data-original"))
                .unwrap_or("")
                .to_string(),
            alt: doc.get_attr(el, "alt").unwrap_or("").to_string(),
            value: String::new(),
            placeholder: String::new(),
            control_type: "image".into(),
            checked: false,
            disabled: false,
        }),
        "svg" | "canvas" | "video" | "audio" | "iframe" => Some(ReplacedInfo {
            kind: ReplacedKind::Image,
            src: String::new(),
            alt: doc.get_attr(el, "alt").unwrap_or(tag).to_string(),
            value: String::new(),
            placeholder: String::new(),
            control_type: "image".into(),
            checked: false,
            disabled: false,
        }),
        "input" => {
            let control_type = doc.get_attr(el, "type").unwrap_or("text").to_ascii_lowercase();
            if control_type == "hidden" {
                return None;
            }
            Some(ReplacedInfo {
                kind: ReplacedKind::Input,
                src: String::new(),
                alt: String::new(),
                value: doc.get_attr(el, "value").unwrap_or("").to_string(),
                placeholder: doc.get_attr(el, "placeholder").unwrap_or("").to_string(),
                control_type,
                checked: doc.has_attr(el, "checked"),
                disabled: doc.has_attr(el, "disabled"),
            })
        }
        "textarea" => Some(ReplacedInfo {
            kind: ReplacedKind::Textarea,
            src: String::new(),
            alt: String::new(),
            value: doc.text_content(el),
            placeholder: doc.get_attr(el, "placeholder").unwrap_or("").to_string(),
            control_type: "textarea".into(),
            checked: false,
            disabled: doc.has_attr(el, "disabled"),
        }),
        "select" => {
            let options = doc.elements(el);
            let selected = options
                .iter()
                .find(|id| doc.tag_name(**id) == Some("option") && doc.has_attr(**id, "selected"))
                .or_else(|| options.iter().find(|id| doc.tag_name(**id) == Some("option")));
            Some(ReplacedInfo {
                kind: ReplacedKind::Select,
                src: String::new(),
                alt: String::new(),
                value: selected
                    .map(|id| doc.text_content(*id).trim().to_string())
                    .unwrap_or_default(),
                placeholder: String::new(),
                control_type: "select".into(),
                checked: false,
                disabled: doc.has_attr(el, "disabled"),
            })
        }
        _ => None,
    }
}

fn has_block_level_child(doc: &Document, el: NodeId, styles: &HashMap<NodeId, Style>, depth: usize) -> bool {
    if depth > 4 {
        return false;
    }
    for child in doc.element_children(el) {
        let Some(style) = styles.get(&child) else {
            continue;
        };
        let display = style.get("display");
        if display == "none" {
            continue;
        }
        if BLOCK_DISPLAYS.contains(&display.as_str()) {
            return true;
        }
        if display == "contents" && has_block_level_child(doc, child, styles, depth + 1) {
            return true;
        }
    }
    false
}

struct Builder<'a> {
    doc: &'a Document,
    styles: &'a HashMap<NodeId, Style>,
    boxes: Vec<BoxNode>,
}

impl<'a> Builder<'a> {
    fn alloc(&mut self, mut node: BoxNode) -> BoxId {
        let id = self.boxes.len();
        node.parent = None;
        self.boxes.push(node);
        id
    }

    fn add_element_children(&mut self, el: NodeId, parent_id: BoxId) {
        let Some(parent_style) = self.styles.get(&el).cloned() else {
            return;
        };
        let mode = white_space_mode(&parent_style);
        let display = parent_style.get("display");
        let flex_or_grid = matches!(display.as_str(), "flex" | "inline-flex" | "grid" | "inline-grid");
        let child_ids: Vec<NodeId> = self.doc.children(el).to_vec();
        for child in child_ids {
            match self.doc.node_kind(child) {
                NodeKind::Text(data) => {
                    let text = transform_text(&collapse_text(data, mode), &parent_style);
                    if text.is_empty() || (flex_or_grid && text.trim().is_empty()) {
                        continue;
                    }
                    let mut text_box =
                        BoxNode::new(BoxType::Text, parent_style.clone(), Some(el), String::new());
                    let has_text = !text.trim().is_empty();
                    text_box.text = Some(text);
                    text_box.display = "inline".into();
                    text_box.position = quadton_layout_position_static();
                    if flex_or_grid && has_text {
                        let mut anon_style = parent_style.clone();
                        anon_style.values.insert("display".into(), "block".into());
                        anon_style.values.insert("position".into(), "static".into());
                        let mut anon = BoxNode::new(BoxType::Block, anon_style, None, String::new());
                        anon.display = "block".into();
                        let text_id = self.alloc(text_box);
                        let anon_id = self.alloc(anon);
                        self.boxes[text_id].parent = Some(anon_id);
                        self.boxes[anon_id].children.push(text_id);
                        self.boxes[anon_id].parent = Some(parent_id);
                        self.boxes[parent_id].children.push(anon_id);
                    } else {
                        let text_id = self.alloc(text_box);
                        self.boxes[text_id].parent = Some(parent_id);
                        self.boxes[parent_id].children.push(text_id);
                    }
                }
                NodeKind::Element { .. } => {
                    if let Some(child_box) = self.build_element(child, Some(parent_id)) {
                        self.boxes[child_box].parent = Some(parent_id);
                        self.boxes[parent_id].children.push(child_box);
                    }
                }
                _ => {}
            }
        }
    }

    fn build_element(&mut self, el: NodeId, parent: Option<BoxId>) -> Option<BoxId> {
        let tag = self.doc.tag_name(el).unwrap_or("").to_ascii_lowercase();
        if SKIP_TAGS.contains(&tag.as_str()) {
            return None;
        }
        let style = self.styles.get(&el)?.clone();
        if style.get("display") == "none" {
            return None;
        }
        if tag == "input" {
            let control_type = self
                .doc
                .get_attr(el, "type")
                .unwrap_or("text")
                .to_ascii_lowercase();
            if control_type == "hidden" {
                return None;
            }
        }
        let replaced = replaced_info(self.doc, el, &tag);
        let display = style.get("display");
        let box_type = if tag == "br" {
            BoxType::Break
        } else if replaced.is_some()
            || matches!(
                display.as_str(),
                "inline-block" | "inline-flex" | "inline-table" | "inline-grid"
            )
        {
            BoxType::Atomic
        } else if matches!(display.as_str(), "inline" | "contents") {
            if has_block_level_child(self.doc, el, self.styles, 0) {
                BoxType::Block
            } else {
                BoxType::Inline
            }
        } else {
            BoxType::Block
        };

        let mut node = BoxNode::new(box_type, style, Some(el), tag.clone());
        if box_type == BoxType::Block && display == "inline" {
            node.display = "block".into();
        }
        if box_type == BoxType::Break {
            node.display = "inline".into();
        }
        node.replaced = replaced;
        node.attr_width = self
            .doc
            .get_attr(el, "width")
            .and_then(|v| v.trim().parse::<f64>().ok());
        node.attr_height = self
            .doc
            .get_attr(el, "height")
            .and_then(|v| v.trim().parse::<f64>().ok());
        let id = self.alloc(node);
        if box_type == BoxType::Break {
            return Some(id);
        }
        if let Some(info) = self.boxes[id].replaced.clone() {
            // Replaced elements are leaves, except buttons which keep their label children.
            if info.kind != ReplacedKind::Button {
                return Some(id);
            }
        }
        self.add_element_children(el, id);
        let _ = parent;
        Some(id)
    }
}

fn quadton_layout_position_static() -> crate::PositionMode {
    crate::PositionMode::Static
}

pub fn build_box_tree(doc: &Document, styles: &HashMap<NodeId, Style>) -> Option<BoxId> {
    let root_el = doc.document_element()?;
    let root_style = styles.get(&root_el)?.clone();
    if root_style.get("display") == "none" {
        return None;
    }
    let mut builder = Builder {
        doc,
        styles,
        boxes: Vec::new(),
    };
    let mut root = BoxNode::new(BoxType::Block, root_style.clone(), Some(root_el), "html".into());
    root.display = root_style.get("display");
    let root_id = builder.alloc(root);
    builder.add_element_children(root_el, root_id);
    Some(root_id)
}

/// Build a box tree and return the arena plus root id (used by tests).
pub fn build_arena(doc: &Document, styles: &HashMap<NodeId, Style>) -> Option<(BoxId, Vec<BoxNode>)> {
    let root_el = doc.document_element()?;
    let root_style = styles.get(&root_el)?.clone();
    if root_style.get("display") == "none" {
        return None;
    }
    let mut builder = Builder {
        doc,
        styles,
        boxes: Vec::new(),
    };
    let mut root = BoxNode::new(BoxType::Block, root_style.clone(), Some(root_el), "html".into());
    root.display = root_style.get("display");
    let root_id = builder.alloc(root);
    builder.add_element_children(root_el, root_id);
    let boxes = builder.boxes;
    Some((root_id, boxes))
}
