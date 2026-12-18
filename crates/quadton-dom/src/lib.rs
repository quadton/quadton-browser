//! Arena DOM for Quadton. Nodes are addressed by copyable [`NodeId`] handles.
//! The crate has no browser or operating-system dependencies.

use std::collections::BTreeMap;

pub const ELEMENT_NODE: u8 = 1;
pub const TEXT_NODE: u8 = 3;
pub const COMMENT_NODE: u8 = 8;
pub const DOCUMENT_NODE: u8 = 9;
pub const DOCUMENT_TYPE_NODE: u8 = 10;

/// Handle to a node in a [`Document`]. Handles stay valid until the document is dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NodeId(pub usize);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeKind {
    Document,
    Element {
        tag: String,
        attrs: BTreeMap<String, String>,
    },
    Text(String),
    Comment(String),
    Doctype {
        name: String,
        public_id: String,
        system_id: String,
    },
}

#[derive(Debug, Clone)]
struct Node {
    parent: Option<NodeId>,
    children: Vec<NodeId>,
    kind: NodeKind,
}

/// A parsed document or a detached tree. Node 0 is always the document node.
#[derive(Debug, Clone)]
pub struct Document {
    nodes: Vec<Node>,
}

impl Default for Document {
    fn default() -> Self {
        Self::new()
    }
}

impl Document {
    pub fn new() -> Self {
        Self {
            nodes: vec![Node {
                parent: None,
                children: Vec::new(),
                kind: NodeKind::Document,
            }],
        }
    }

    pub fn root(&self) -> NodeId {
        NodeId(0)
    }

    fn alloc(&mut self, kind: NodeKind) -> NodeId {
        let id = NodeId(self.nodes.len());
        self.nodes.push(Node {
            parent: None,
            children: Vec::new(),
            kind,
        });
        id
    }

    pub fn create_element(&mut self, tag: &str) -> NodeId {
        self.alloc(NodeKind::Element {
            tag: tag.to_ascii_lowercase(),
            attrs: BTreeMap::new(),
        })
    }

    pub fn create_element_with_attrs(&mut self, tag: &str, attrs: &[(String, String)]) -> NodeId {
        let id = self.create_element(tag);
        if let NodeKind::Element { attrs: map, .. } = &mut self.nodes[id.0].kind {
            for (k, v) in attrs {
                let key = k.to_ascii_lowercase();
                map.entry(key).or_insert_with(|| v.clone());
            }
        }
        id
    }

    pub fn create_text_node(&mut self, data: &str) -> NodeId {
        self.alloc(NodeKind::Text(data.to_string()))
    }

    pub fn create_comment(&mut self, data: &str) -> NodeId {
        self.alloc(NodeKind::Comment(data.to_string()))
    }

    pub fn create_doctype(&mut self, name: &str) -> NodeId {
        self.alloc(NodeKind::Doctype {
            name: name.to_ascii_lowercase(),
            public_id: String::new(),
            system_id: String::new(),
        })
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.len() <= 1
    }

    pub fn node_kind(&self, id: NodeId) -> &NodeKind {
        &self.nodes[id.0].kind
    }

    pub fn node_type(&self, id: NodeId) -> u8 {
        match self.nodes[id.0].kind {
            NodeKind::Document => DOCUMENT_NODE,
            NodeKind::Element { .. } => ELEMENT_NODE,
            NodeKind::Text(_) => TEXT_NODE,
            NodeKind::Comment(_) => COMMENT_NODE,
            NodeKind::Doctype { .. } => DOCUMENT_TYPE_NODE,
        }
    }

    pub fn is_element(&self, id: NodeId) -> bool {
        matches!(self.nodes[id.0].kind, NodeKind::Element { .. })
    }

    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id.0].parent
    }

    pub fn children(&self, id: NodeId) -> &[NodeId] {
        &self.nodes[id.0].children
    }

    pub fn first_child(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id.0].children.first().copied()
    }

    pub fn last_child(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id.0].children.last().copied()
    }

    pub fn element_children(&self, id: NodeId) -> Vec<NodeId> {
        self.nodes[id.0]
            .children
            .iter()
            .copied()
            .filter(|&c| self.is_element(c))
            .collect()
    }

    pub fn parent_element(&self, id: NodeId) -> Option<NodeId> {
        self.parent(id).filter(|&p| self.is_element(p))
    }

    /// All element descendants of `root`, in document order. The root is not included.
    pub fn elements(&self, root: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        self.walk_elements(root, |id| out.push(id));
        out
    }

    pub fn walk_elements<F: FnMut(NodeId)>(&self, root: NodeId, mut visit: F) {
        fn walk<F: FnMut(NodeId)>(doc: &Document, id: NodeId, visit: &mut F) {
            for &child in doc.children(id) {
                if doc.is_element(child) {
                    visit(child);
                    walk(doc, child, visit);
                }
            }
        }
        walk(self, root, &mut visit);
    }

    pub fn contains(&self, ancestor: NodeId, mut other: NodeId) -> bool {
        loop {
            if other == ancestor {
                return true;
            }
            match self.parent(other) {
                Some(p) => other = p,
                None => return false,
            }
        }
    }

    fn detach(&mut self, child: NodeId) {
        if let Some(parent) = self.nodes[child.0].parent.take() {
            self.nodes[parent.0].children.retain(|&c| c != child);
        }
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) -> Result<NodeId, DomError> {
        if child == parent || self.contains(child, parent) {
            return Err(DomError::Hierarchy);
        }
        self.detach(child);
        self.nodes[child.0].parent = Some(parent);
        self.nodes[parent.0].children.push(child);
        Ok(child)
    }

    pub fn insert_before(
        &mut self,
        parent: NodeId,
        child: NodeId,
        reference: Option<NodeId>,
    ) -> Result<NodeId, DomError> {
        let Some(reference) = reference else {
            return self.append_child(parent, child);
        };
        if !self.nodes[parent.0].children.contains(&reference) {
            return Err(DomError::NotFound);
        }
        if child == reference {
            return Ok(child);
        }
        if child == parent {
            return Err(DomError::Hierarchy);
        }
        self.detach(child);
        let at = self.nodes[parent.0]
            .children
            .iter()
            .position(|&c| c == reference)
            .ok_or(DomError::NotFound)?;
        self.nodes[child.0].parent = Some(parent);
        self.nodes[parent.0].children.insert(at, child);
        Ok(child)
    }

    pub fn remove_child(&mut self, parent: NodeId, child: NodeId) -> Result<NodeId, DomError> {
        let idx = self.nodes[parent.0]
            .children
            .iter()
            .position(|&c| c == child)
            .ok_or(DomError::NotFound)?;
        self.nodes[parent.0].children.remove(idx);
        self.nodes[child.0].parent = None;
        Ok(child)
    }

    pub fn remove(&mut self, child: NodeId) {
        if let Some(parent) = self.nodes[child.0].parent {
            let _ = self.remove_child(parent, child);
        }
    }

    pub fn replace_child(
        &mut self,
        parent: NodeId,
        new_child: NodeId,
        old_child: NodeId,
    ) -> Result<NodeId, DomError> {
        self.insert_before(parent, new_child, Some(old_child))?;
        self.remove_child(parent, old_child)
    }

    pub fn is_connected(&self, id: NodeId) -> bool {
        let mut current = id;
        loop {
            if self.node_type(current) == DOCUMENT_NODE {
                return true;
            }
            match self.parent(current) {
                Some(p) => current = p,
                None => return false,
            }
        }
    }

    pub fn previous_sibling(&self, id: NodeId) -> Option<NodeId> {
        let parent = self.parent(id)?;
        let siblings = &self.nodes[parent.0].children;
        let idx = siblings.iter().position(|&c| c == id)?;
        idx.checked_sub(1).map(|i| siblings[i])
    }

    pub fn next_sibling(&self, id: NodeId) -> Option<NodeId> {
        let parent = self.parent(id)?;
        let siblings = &self.nodes[parent.0].children;
        let idx = siblings.iter().position(|&c| c == id)?;
        siblings.get(idx + 1).copied()
    }

    pub fn previous_element_sibling(&self, id: NodeId) -> Option<NodeId> {
        let mut sib = self.previous_sibling(id);
        while let Some(s) = sib {
            if self.is_element(s) {
                return Some(s);
            }
            sib = self.previous_sibling(s);
        }
        None
    }

    pub fn next_element_sibling(&self, id: NodeId) -> Option<NodeId> {
        let mut sib = self.next_sibling(id);
        while let Some(s) = sib {
            if self.is_element(s) {
                return Some(s);
            }
            sib = self.next_sibling(s);
        }
        None
    }

    pub fn tag_name(&self, id: NodeId) -> Option<&str> {
        match &self.nodes[id.0].kind {
            NodeKind::Element { tag, .. } => Some(tag),
            _ => None,
        }
    }

    pub fn attributes(&self, id: NodeId) -> Option<&BTreeMap<String, String>> {
        match &self.nodes[id.0].kind {
            NodeKind::Element { attrs, .. } => Some(attrs),
            _ => None,
        }
    }

    pub fn get_attr(&self, id: NodeId, name: &str) -> Option<&str> {
        self.attributes(id)
            .and_then(|a| a.get(&name.to_ascii_lowercase()))
            .map(String::as_str)
    }

    pub fn has_attr(&self, id: NodeId, name: &str) -> bool {
        self.get_attr(id, name).is_some()
    }

    pub fn set_attr(&mut self, id: NodeId, name: &str, value: &str) {
        if let NodeKind::Element { attrs, .. } = &mut self.nodes[id.0].kind {
            attrs.insert(name.to_ascii_lowercase(), value.to_string());
        }
    }

    pub fn remove_attr(&mut self, id: NodeId, name: &str) {
        if let NodeKind::Element { attrs, .. } = &mut self.nodes[id.0].kind {
            attrs.remove(&name.to_ascii_lowercase());
        }
    }

    pub fn merge_attrs(&mut self, id: NodeId, attrs: &[(String, String)]) {
        if let NodeKind::Element { attrs: map, .. } = &mut self.nodes[id.0].kind {
            for (k, v) in attrs {
                map.entry(k.to_ascii_lowercase()).or_insert_with(|| v.clone());
            }
        }
    }

    pub fn id_attr(&self, id: NodeId) -> &str {
        self.get_attr(id, "id").unwrap_or("")
    }

    pub fn class_name(&self, id: NodeId) -> &str {
        self.get_attr(id, "class").unwrap_or("")
    }

    pub fn class_list(&self, id: NodeId) -> Vec<String> {
        self.class_name(id)
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    }

    pub fn text_content(&self, id: NodeId) -> String {
        match &self.nodes[id.0].kind {
            NodeKind::Text(data) | NodeKind::Comment(data) => data.clone(),
            _ => {
                let mut out = String::new();
                for &child in &self.nodes[id.0].children {
                    if !matches!(self.nodes[child.0].kind, NodeKind::Comment(_)) {
                        out.push_str(&self.text_content(child));
                    }
                }
                out
            }
        }
    }

    /// Append text to an element. Adjacent text nodes are merged, as browsers do.
    pub fn append_text_to_parent(&mut self, parent: NodeId, data: &str) {
        if let Some(last) = self.last_child(parent) {
            if let NodeKind::Text(existing) = &mut self.nodes[last.0].kind {
                existing.push_str(data);
                return;
            }
        }
        let text = self.create_text_node(data);
        let _ = self.append_child(parent, text);
    }

    pub fn set_text_content(&mut self, id: NodeId, value: &str) {
        match &mut self.nodes[id.0].kind {
            NodeKind::Text(data) | NodeKind::Comment(data) => {
                *data = value.to_string();
            }
            _ => {
                let children = std::mem::take(&mut self.nodes[id.0].children);
                for c in children {
                    self.nodes[c.0].parent = None;
                }
                if !value.is_empty() {
                    let text = self.create_text_node(value);
                    let _ = self.append_child(id, text);
                }
            }
        }
    }

    pub fn clone_node(&mut self, id: NodeId, deep: bool) -> NodeId {
        let kind = self.nodes[id.0].kind.clone();
        let clone = self.alloc(kind);
        if deep {
            let children = self.nodes[id.0].children.clone();
            for c in children {
                let child_clone = self.clone_node(c, true);
                let _ = self.append_child(clone, child_clone);
            }
        }
        clone
    }

    pub fn document_element(&self) -> Option<NodeId> {
        self.children(self.root())
            .iter()
            .copied()
            .find(|&c| self.tag_name(c) == Some("html"))
    }

    pub fn head(&self) -> Option<NodeId> {
        let html = self.document_element()?;
        self.element_children(html)
            .into_iter()
            .find(|&c| self.tag_name(c) == Some("head"))
    }

    pub fn body(&self) -> Option<NodeId> {
        let html = self.document_element()?;
        self.element_children(html)
            .into_iter()
            .find(|&c| self.tag_name(c) == Some("body"))
    }

    pub fn title(&self) -> String {
        let mut found = None;
        self.walk_elements(self.root(), |el| {
            if found.is_none() && self.tag_name(el) == Some("title") {
                found = Some(el);
            }
        });
        found
            .map(|el| {
                self.text_content(el)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default()
    }

    pub fn get_element_by_id(&self, id: &str) -> Option<NodeId> {
        let mut found = None;
        self.walk_elements(self.root(), |el| {
            if found.is_none() && self.id_attr(el) == id {
                found = Some(el);
            }
        });
        found
    }

    pub fn get_elements_by_tag_name(&self, root: NodeId, tag: &str) -> Vec<NodeId> {
        let name = tag.to_ascii_lowercase();
        let mut out = Vec::new();
        self.walk_elements(root, |el| {
            if name == "*" || self.tag_name(el) == Some(name.as_str()) {
                out.push(el);
            }
        });
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DomError {
    NotFound,
    Hierarchy,
}

impl std::fmt::Display for DomError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DomError::NotFound => write!(f, "Node is not a child of this node"),
            DomError::Hierarchy => write!(f, "Invalid tree operation"),
        }
    }
}

impl std::error::Error for DomError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_tree_mutation() {
        let mut doc = Document::new();
        let div = doc.create_element("div");
        doc.append_child(doc.root(), div).unwrap();
        let a = doc.create_element("span");
        let b = doc.create_element("span");
        doc.append_child(div, a).unwrap();
        doc.append_child(div, b).unwrap();
        let c = doc.create_element("em");
        doc.insert_before(div, c, Some(b)).unwrap();
        assert_eq!(
            doc.element_children(div)
                .iter()
                .map(|&id| doc.tag_name(id).unwrap())
                .collect::<Vec<_>>(),
            vec!["span", "em", "span"]
        );
        assert_eq!(doc.previous_element_sibling(c), Some(a));
        assert_eq!(doc.next_element_sibling(c), Some(b));
        doc.remove_child(div, c).unwrap();
        assert_eq!(doc.parent(c), None);
        assert!(doc.is_connected(a));
        assert!(!doc.is_connected(c));
        assert!(doc.contains(div, a));
        assert!(!doc.contains(a, div));
    }

    #[test]
    fn rejects_invalid_tree_operations() {
        let mut doc = Document::new();
        let a = doc.create_element("a");
        let b = doc.create_element("b");
        let i = doc.create_element("i");
        assert!(doc.remove_child(a, b).is_err());
        assert!(doc.insert_before(a, b, Some(i)).is_err());
    }

    #[test]
    fn attributes_text_and_clone() {
        let mut doc = Document::new();
        let div = doc.create_element_with_attrs(
            "DIV",
            &[
                ("id".into(), "main".into()),
                ("class".into(), "a  b".into()),
                ("data-x".into(), "1".into()),
            ],
        );
        doc.append_child(doc.root(), div).unwrap();
        let text = doc.create_text_node("hi ");
        doc.append_child(div, text).unwrap();
        let b = doc.create_element("b");
        doc.append_child(div, b).unwrap();
        let there = doc.create_text_node("there");
        doc.append_child(b, there).unwrap();
        assert_eq!(doc.tag_name(div), Some("div"));
        assert_eq!(doc.class_list(div), vec!["a", "b"]);
        assert!(doc.has_attr(div, "DATA-X"));
        doc.set_attr(div, "id", "other");
        assert_eq!(doc.get_element_by_id("main"), None);
        assert_eq!(doc.get_element_by_id("other"), Some(div));
        doc.remove_attr(div, "data-x");
        assert_eq!(doc.get_attr(div, "data-x"), None);
        assert_eq!(doc.text_content(div), "hi there");
        let shallow = doc.clone_node(div, false);
        assert!(doc.children(shallow).is_empty());
        let deep = doc.clone_node(div, true);
        assert_eq!(doc.text_content(deep), "hi there");
        assert_eq!(doc.class_name(deep), "a  b");
        doc.set_text_content(div, "plain");
        assert!(doc.children(div).len() == 1);
        assert_eq!(doc.text_content(div), "plain");
    }
}
