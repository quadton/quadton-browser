//! Layout data types shared by paint and the rasterizer.

pub mod build;
pub mod layout;

use quadton_css::Style;
use quadton_dom::NodeId;

pub type BoxId = usize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoxType {
    Block,
    Inline,
    Atomic,
    Text,
    Break,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PositionMode {
    Static,
    Relative,
    Absolute,
    Fixed,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct EdgeInsets {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplacedKind {
    Image,
    Input,
    Textarea,
    Select,
    Button,
}

#[derive(Debug, Clone)]
pub struct ReplacedInfo {
    pub kind: ReplacedKind,
    pub src: String,
    pub alt: String,
    pub value: String,
    pub placeholder: String,
    pub control_type: String,
    pub checked: bool,
    pub disabled: bool,
}

#[derive(Debug, Clone)]
pub struct FontSpec {
    pub size: f64,
    pub weight: u16,
    pub italic: bool,
    pub family: String,
}

impl Default for FontSpec {
    fn default() -> Self {
        Self {
            size: 16.0,
            weight: 400,
            italic: false,
            family: "sans-serif".into(),
        }
    }
}

impl FontSpec {
    pub fn bold(&self) -> bool {
        self.weight >= 600
    }

    pub fn measure(&self, text: &str) -> f64 {
        quadton_text::measure(text, self.size, self.bold())
    }

    pub fn css_string(&self) -> String {
        let style = if self.italic { "italic " } else { "" };
        format!("{}{} {}px {}", style, self.weight, self.size, self.family)
    }
}

#[derive(Debug, Clone)]
pub struct TextFragment {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub baseline: f64,
    pub style: Style,
    pub font: FontSpec,
    pub underline: bool,
    pub line_through: bool,
    /// Nearest enclosing `<a>` element, used by the engine to build link hit boxes.
    pub anchor: Option<NodeId>,
}

#[derive(Debug, Clone, Default)]
pub struct Line {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub fragments: Vec<TextFragment>,
}

#[derive(Debug, Clone)]
pub struct BoxNode {
    pub box_type: BoxType,
    pub display: String,
    pub element: Option<NodeId>,
    pub tag: String,
    pub style: Style,
    pub children: Vec<BoxId>,
    pub parent: Option<BoxId>,
    pub lines: Vec<Line>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub cx: f64,
    pub cy: f64,
    pub cw: f64,
    pub ch: f64,
    pub margin: EdgeInsets,
    pub border: EdgeInsets,
    pub padding: EdgeInsets,
    pub margin_auto: [bool; 4],
    pub position: PositionMode,
    pub z_index: Option<i32>,
    pub text: Option<String>,
    pub replaced: Option<ReplacedInfo>,
    pub list_item: Option<(usize, String)>,
    pub attr_width: Option<f64>,
    pub attr_height: Option<f64>,
}

impl BoxNode {
    pub fn new(box_type: BoxType, style: Style, element: Option<NodeId>, tag: String) -> Self {
        let position = match style.get("position").to_ascii_lowercase().as_str() {
            "relative" => PositionMode::Relative,
            "absolute" => PositionMode::Absolute,
            "fixed" => PositionMode::Fixed,
            _ => PositionMode::Static,
        };
        let z_index = style.get("z-index").trim().parse::<i32>().ok();
        let display = style.get("display");
        Self {
            box_type,
            display,
            element,
            tag,
            style,
            children: Vec::new(),
            parent: None,
            lines: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
            cx: 0.0,
            cy: 0.0,
            cw: 0.0,
            ch: 0.0,
            margin: EdgeInsets::default(),
            border: EdgeInsets::default(),
            padding: EdgeInsets::default(),
            margin_auto: [false; 4],
            position,
            z_index,
            text: None,
            replaced: None,
            list_item: None,
            attr_width: None,
            attr_height: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LayoutResult {
    pub root: BoxId,
    pub boxes: Vec<BoxNode>,
    pub positioned: Vec<BoxId>,
    pub viewport_width: f64,
    pub viewport_height: f64,
    pub content_width: f64,
    pub content_height: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct LayoutOptions {
    pub viewport_width: f64,
    pub viewport_height: f64,
}

impl Default for LayoutOptions {
    fn default() -> Self {
        Self {
            viewport_width: 1280.0,
            viewport_height: 800.0,
        }
    }
}

/// Build a box tree, lay it out and return the flat arena result.
pub fn layout_document(
    doc: &quadton_dom::Document,
    styles: &std::collections::HashMap<NodeId, Style>,
    options: &LayoutOptions,
) -> Option<LayoutResult> {
    let (root, boxes) = build::build_arena(doc, styles)?;
    Some(layout::run_layout(root, boxes, options))
}

/// Font spec resolved from a computed style.
pub fn font_spec(style: &Style) -> FontSpec {
    let size = style
        .get("font-size")
        .trim()
        .trim_end_matches("px")
        .parse::<f64>()
        .ok()
        .filter(|v| *v >= 0.0 && v.is_finite())
        .unwrap_or(16.0);
    let weight = style.get("font-weight").trim().parse::<u16>().unwrap_or(400);
    let italic = matches!(
        style.get("font-style").to_ascii_lowercase().as_str(),
        "italic" | "oblique"
    );
    let family = {
        let raw = style.get("font-family");
        if raw.trim().is_empty() {
            "sans-serif".into()
        } else {
            raw.trim().to_string()
        }
    };
    FontSpec {
        size,
        weight,
        italic,
        family,
    }
}

/// Line height in CSS pixels from a computed style.
pub fn line_height_px(style: &Style, font: &FontSpec) -> f64 {
    let raw = style.get("line-height");
    let raw = raw.trim();
    if raw.is_empty() || raw == "normal" {
        return font.size * 1.2;
    }
    if let Ok(mult) = raw.parse::<f64>() {
        if mult > 0.0 {
            return mult * font.size;
        }
    }
    let px = raw.trim_end_matches("px").parse::<f64>().unwrap_or(-1.0);
    if px >= 0.0 {
        px
    } else {
        font.size * 1.2
    }
}
