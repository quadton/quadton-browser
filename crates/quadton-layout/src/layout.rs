//! Block, inline, flex and table layout.

use quadton_css::LengthContext;
use quadton_css::{evaluate_length, Style};
use quadton_dom::NodeId;

use crate::build::white_space_mode;
use crate::{
    font_spec, line_height_px, BoxId, BoxNode, BoxType, EdgeInsets, FontSpec, LayoutOptions, LayoutResult,
    Line, PositionMode, ReplacedKind, TextFragment,
};

#[derive(Debug, Clone, Copy, Default)]
struct Edges {
    margin: EdgeInsets,
    border: EdgeInsets,
    padding: EdgeInsets,
    margin_auto: [bool; 4],
}

impl Edges {
    fn chrome_x(&self) -> f64 {
        self.border.left + self.border.right + self.padding.left + self.padding.right
    }
    fn chrome_y(&self) -> f64 {
        self.border.top + self.border.bottom + self.padding.top + self.padding.bottom
    }
}

fn context(style: &Style, basis: Option<f64>, vw: f64, vh: f64) -> LengthContext {
    let fs = style
        .get("font-size")
        .trim()
        .trim_end_matches("px")
        .parse::<f64>()
        .ok()
        .unwrap_or(16.0);
    LengthContext {
        font_size: fs,
        root_font_size: 16.0,
        viewport_width: vw,
        viewport_height: vh,
        percent_base: basis,
        container_width: Some(vw),
        container_height: Some(vh),
    }
}

fn len_px(style: &Style, prop: &str, basis: Option<f64>, vw: f64, vh: f64) -> Option<f64> {
    let raw = style.get(prop);
    let r = raw.trim();
    if r.is_empty()
        || matches!(
            r.to_ascii_lowercase().as_str(),
            "auto" | "none" | "normal" | "content" | "min-content" | "max-content" | "fit-content"
        )
    {
        return None;
    }
    evaluate_length(r, context(style, basis, vw, vh)).filter(|v| v.is_finite())
}

fn num(style: &Style, prop: &str, fallback: f64) -> f64 {
    let raw = style.get(prop);
    let r = raw.trim();
    if r.is_empty() {
        return fallback;
    }
    if let Ok(v) = r.parse::<f64>() {
        return if v.is_finite() { v } else { fallback };
    }
    evaluate_length(r, context(style, None, 1000.0, 800.0)).unwrap_or(fallback)
}

fn border_width(style: &Style, side: &str) -> f64 {
    let st = style.get(&format!("border-{side}-style"));
    if st.is_empty() || st == "none" || st == "hidden" {
        return 0.0;
    }
    len_px(style, &format!("border-{side}-width"), None, 1000.0, 800.0)
        .unwrap_or(0.0)
        .max(0.0)
}

fn edges_for(style: &Style, cb_w: f64, vw: f64, vh: f64) -> Edges {
    let mut edges = Edges::default();
    let sides = ["top", "right", "bottom", "left"];
    for (i, side) in sides.iter().enumerate() {
        let raw_m = style.get(&format!("margin-{side}"));
        let auto = raw_m.trim().eq_ignore_ascii_case("auto");
        edges.margin_auto[i] = auto;
        let m = if auto {
            0.0
        } else {
            len_px(style, &format!("margin-{side}"), Some(cb_w), vw, vh).unwrap_or(0.0)
        };
        let p = len_px(style, &format!("padding-{side}"), Some(cb_w), vw, vh)
            .unwrap_or(0.0)
            .max(0.0);
        let b = border_width(style, side);
        match i {
            0 => {
                edges.margin.top = m;
                edges.padding.top = p;
                edges.border.top = b;
            }
            1 => {
                edges.margin.right = m;
                edges.padding.right = p;
                edges.border.right = b;
            }
            2 => {
                edges.margin.bottom = m;
                edges.padding.bottom = p;
                edges.border.bottom = b;
            }
            _ => {
                edges.margin.left = m;
                edges.padding.left = p;
                edges.border.left = b;
            }
        }
    }
    edges
}

#[derive(Clone)]
struct InlinePiece {
    text: Option<String>,
    box_id: Option<BoxId>,
    style: Style,
    font: FontSpec,
    width: f64,
    height: f64,
    rel_x: f64,
    is_space: bool,
    anchor: Option<NodeId>,
}

struct InlineLineState {
    pieces: Vec<InlinePiece>,
    pen_x: f64,
    pending_space: f64,
    line_text_height: f64,
    line_atomic_height: f64,
    line_top: f64,
    cursor_y: f64,
    any_line: bool,
}

struct Pending {
    box_id: BoxId,
    static_x: f64,
    static_y: f64,
    cb: Option<BoxId>,
}

struct Engine {
    boxes: Vec<BoxNode>,
    vw: f64,
    vh: f64,
    abs: Vec<Pending>,
    fixed: Vec<Pending>,
    positioned: Vec<BoxId>,
}

pub fn run_layout(root: BoxId, boxes: Vec<BoxNode>, options: &LayoutOptions) -> LayoutResult {
    let mut engine = Engine {
        boxes,
        vw: options.viewport_width.max(1.0),
        vh: options.viewport_height.max(1.0),
        abs: Vec::new(),
        fixed: Vec::new(),
        positioned: Vec::new(),
    };
    let root_style = engine.boxes[root].style.clone();
    let root_edges = edges_for(&root_style, engine.vw, engine.vw, engine.vh);
    engine.layout_block_box(
        root,
        0.0,
        engine.vw,
        Some(engine.vh),
        None,
        None,
        -root_edges.margin.top,
        None,
        false,
    );
    engine.resolve_pending();
    let content_height = engine
        .boxes
        .get(root)
        .map(|b| b.y + b.height)
        .unwrap_or(engine.vh)
        .max(engine.vh);
    LayoutResult {
        root,
        boxes: engine.boxes,
        positioned: engine.positioned,
        viewport_width: engine.vw,
        viewport_height: engine.vh,
        content_width: engine.vw,
        content_height,
    }
}

impl Engine {
    fn style(&self, id: BoxId) -> Style {
        self.boxes[id].style.clone()
    }

    fn compute_edges(&mut self, id: BoxId, cb_w: f64) -> Edges {
        let style = self.style(id);
        let edges = edges_for(&style, cb_w, self.vw, self.vh);
        let node = &mut self.boxes[id];
        node.margin = edges.margin;
        node.border = edges.border;
        node.padding = edges.padding;
        node.margin_auto = edges.margin_auto;
        edges
    }

    fn shift_box(&mut self, id: BoxId, dx: f64, dy: f64) {
        if dx == 0.0 && dy == 0.0 {
            return;
        }
        let children: Vec<BoxId>;
        {
            let node = &mut self.boxes[id];
            node.x += dx;
            node.y += dy;
            node.cx += dx;
            node.cy += dy;
            for line in &mut node.lines {
                line.x += dx;
                line.y += dy;
                for f in &mut line.fragments {
                    f.x += dx;
                    f.y += dy;
                    f.baseline += dy;
                }
            }
            children = node.children.clone();
        }
        for child in children {
            self.shift_box(child, dx, dy);
        }
    }

    fn relative_offset(&self, id: BoxId, cb_w: f64, cb_h: Option<f64>) -> (f64, f64) {
        let style = self.style(id);
        if self.boxes[id].position != PositionMode::Relative {
            return (0.0, 0.0);
        }
        let left = len_px(&style, "left", Some(cb_w), self.vw, self.vh);
        let right = len_px(&style, "right", Some(cb_w), self.vw, self.vh);
        let top = len_px(&style, "top", cb_h, self.vw, self.vh);
        let bottom = len_px(&style, "bottom", cb_h, self.vw, self.vh);
        let dx = match (left, right) {
            (Some(l), _) => l,
            (None, Some(r)) => -r,
            _ => 0.0,
        };
        let dy = match (top, bottom) {
            (Some(t), _) => t,
            (None, Some(b)) => -b,
            _ => 0.0,
        };
        (dx, dy)
    }

    fn intrinsic_replaced_size(&self, id: BoxId) -> (f64, f64) {
        let node = &self.boxes[id];
        let Some(r) = &node.replaced else {
            return (0.0, 0.0);
        };
        match r.kind {
            ReplacedKind::Image => {
                if r.alt.eq_ignore_ascii_case("svg") {
                    return (node.attr_width.unwrap_or(160.0), node.attr_height.unwrap_or(90.0));
                }
                let w = node.attr_width.unwrap_or(160.0).max(1.0);
                let h = node
                    .attr_height
                    .unwrap_or(if node.attr_width.is_some() {
                        w * 0.625
                    } else {
                        100.0
                    })
                    .max(1.0);
                (w, h)
            }
            ReplacedKind::Input => {
                let control = r.control_type.as_str();
                if control == "checkbox" || control == "radio" {
                    (13.0, 13.0)
                } else if matches!(control, "submit" | "button" | "reset") {
                    (80.0, 24.0)
                } else {
                    (node.attr_width.unwrap_or(177.0), 22.0)
                }
            }
            ReplacedKind::Textarea => (node.attr_width.unwrap_or(168.0), node.attr_height.unwrap_or(44.0)),
            ReplacedKind::Select => (node.attr_width.unwrap_or(100.0), 24.0),
            ReplacedKind::Button => (0.0, 0.0),
        }
    }

    fn max_content_width(&self, id: BoxId, depth: usize) -> f64 {
        if depth > 6 {
            return 0.0;
        }
        let node = &self.boxes[id];
        if node.box_type == BoxType::Text {
            let text = node.text.as_deref().unwrap_or("");
            let font = font_spec(&node.style);
            let mode = white_space_mode(&node.style);
            if mode == "pre" || mode == "nowrap" {
                return font.measure(&text.replace('\n', " "));
            }
            return text
                .split_whitespace()
                .map(|w| font.measure(w))
                .fold(0.0, f64::max);
        }
        if node.box_type == BoxType::Break {
            return 0.0;
        }
        if node.replaced.is_some() {
            let (w, _) = self.intrinsic_replaced_size(id);
            return w;
        }
        let display = node.display.clone();
        if matches!(display.as_str(), "flex" | "inline-flex") {
            let mut total = 0.0;
            let gap = num(&node.style, "column-gap", num(&node.style, "gap", 0.0));
            let mut count = 0;
            for child in &node.children {
                if matches!(
                    self.boxes[*child].position,
                    PositionMode::Absolute | PositionMode::Fixed
                ) || self.boxes[*child].box_type == BoxType::Break
                {
                    continue;
                }
                if count > 0 {
                    total += gap.max(0.0);
                }
                total += self.max_content_width(*child, depth + 1);
                count += 1;
            }
            return total;
        }
        let children = node.children.clone();
        let mut block_max = 0.0_f64;
        let mut inline_sum = 0.0_f64;
        let mut has_block = false;
        for child in children {
            let c = &self.boxes[child];
            if matches!(c.box_type, BoxType::Text | BoxType::Inline) {
                inline_sum += self.max_content_width(child, depth + 1);
            } else if c.box_type == BoxType::Atomic {
                if has_block {
                    block_max = block_max.max(inline_sum);
                    inline_sum = 0.0;
                    has_block = false;
                }
                inline_sum += self.max_content_width(child, depth + 1)
                    + self.boxes[child].margin.left
                    + self.boxes[child].margin.right;
            } else {
                if inline_sum > 0.0 {
                    block_max = block_max.max(inline_sum);
                    inline_sum = 0.0;
                }
                has_block = true;
                block_max = block_max.max(self.max_content_width(child, depth + 1));
            }
        }
        block_max.max(inline_sum)
    }

    /// Lay out a block-level or atomic box. `origin_y` is the containing block y
    /// before this box's top margin is added. `forced_w`/`forced_h` are border-box sizes.
    #[allow(clippy::too_many_arguments)]
    fn layout_block_box(
        &mut self,
        id: BoxId,
        cb_x: f64,
        cb_w: f64,
        cb_h: Option<f64>,
        forced_w: Option<f64>,
        forced_h: Option<f64>,
        origin_y: f64,
        positioned_cb: Option<BoxId>,
        shrink: bool,
    ) {
        let style = self.style(id);
        let edges = self.compute_edges(id, cb_w);
        let chrome_x = edges.chrome_x();
        let chrome_y = edges.chrome_y();
        let border_box = style.is("box-sizing", "border-box");
        let replaced = self.boxes[id].replaced.clone();
        let box_type = self.boxes[id].box_type;
        let display = self.boxes[id].display.clone();

        let mut explicit_w = len_px(&style, "width", Some(cb_w), self.vw, self.vh);
        if explicit_w.is_none() && replaced.is_some() && box_type == BoxType::Atomic {
            let (nat_w, _) = self.intrinsic_replaced_size(id);
            if nat_w > 0.0 {
                explicit_w = Some(nat_w);
            }
        }
        let is_replaced = replaced
            .as_ref()
            .map(|r| r.kind != ReplacedKind::Button)
            .unwrap_or(false);

        let mut border_w = if let Some(w) = forced_w {
            w
        } else if let Some(w) = explicit_w {
            if border_box {
                w
            } else {
                w + chrome_x
            }
        } else if shrink || is_replaced {
            self.max_content_width(id, 0) + chrome_x
        } else {
            (cb_w - edges.margin.left - edges.margin.right).max(chrome_x)
        };

        // Width bounds.
        if let Some(max_raw) = len_px(&style, "max-width", Some(cb_w), self.vw, self.vh) {
            let max_border = if border_box { max_raw } else { max_raw + chrome_x };
            border_w = border_w.min(max_border);
        }
        if let Some(min_raw) = len_px(&style, "min-width", Some(cb_w), self.vw, self.vh) {
            let min_border = if border_box { min_raw } else { min_raw + chrome_x };
            border_w = border_w.max(min_border);
        }
        border_w = border_w.max(chrome_x).max(0.0);
        if shrink && forced_w.is_none() && explicit_w.is_none() && !is_replaced {
            border_w = border_w.min(cb_w.max(chrome_x));
        }

        // Auto horizontal margins centre a fixed-width block.
        let mut margin_left = edges.margin.left;
        if (edges.margin_auto[3] || edges.margin_auto[1]) && (forced_w.is_some() || explicit_w.is_some()) {
            let leftover = (cb_w - border_w - margin_left - edges.margin.right).max(0.0);
            match (edges.margin_auto[3], edges.margin_auto[1]) {
                (true, true) => margin_left += leftover / 2.0,
                (true, false) => margin_left += leftover,
                _ => {}
            }
        }

        let x = cb_x + margin_left;
        let y = origin_y + edges.margin.top;
        let content_w = (border_w - chrome_x).max(0.0);
        {
            let node = &mut self.boxes[id];
            node.x = x;
            node.y = y;
            node.width = border_w;
            node.cx = x + edges.border.left + edges.padding.left;
            node.cy = y + edges.border.top + edges.padding.top;
            node.cw = content_w;
            node.ch = 0.0;
        }

        if is_replaced {
            let (nat_w, nat_h) = self.intrinsic_replaced_size(id);
            let style_h = len_px(&style, "height", cb_h, self.vw, self.vh);
            let mut border_h = if let Some(h) = forced_h {
                h.max(chrome_y)
            } else if let Some(h) = style_h {
                if border_box {
                    h.max(chrome_y)
                } else {
                    h + chrome_y
                }
            } else {
                let content_h = if nat_w > 0.0 && nat_h > 0.0 {
                    if matches!(replaced.as_ref().map(|r| &r.kind), Some(ReplacedKind::Image)) {
                        nat_h * (content_w / nat_w)
                    } else {
                        nat_h
                    }
                } else {
                    nat_h
                };
                content_h + chrome_y
            };
            if let Some(max_raw) = len_px(&style, "max-height", cb_h, self.vw, self.vh) {
                let max_border = if border_box { max_raw } else { max_raw + chrome_y };
                border_h = border_h.min(max_border);
            }
            if let Some(min_raw) = len_px(&style, "min-height", cb_h, self.vw, self.vh) {
                let min_border = if border_box { min_raw } else { min_raw + chrome_y };
                border_h = border_h.max(min_border);
            }
            border_h = border_h.max(chrome_y).max(0.0);
            let node = &mut self.boxes[id];
            node.height = border_h;
            node.ch = (border_h - chrome_y).max(0.0);
            return;
        }

        let self_cb = if self.boxes[id].position != PositionMode::Static {
            Some(id)
        } else {
            positioned_cb
        };
        let content_h = if matches!(display.as_str(), "flex" | "inline-flex") {
            self.layout_flex(id, self.boxes[id].cx, self.boxes[id].cy, content_w, cb_h, self_cb)
        } else if display == "table" {
            self.layout_table(id, self.boxes[id].cx, self.boxes[id].cy, content_w, cb_h, self_cb)
        } else {
            self.layout_block_flow(id, self.boxes[id].cx, self.boxes[id].cy, content_w, cb_h, self_cb)
        };

        let style_h = len_px(&style, "height", cb_h, self.vw, self.vh);
        let mut measured = content_h;
        if let Some(h) = forced_h {
            measured = (h - chrome_y).max(0.0);
        } else if let Some(h) = style_h {
            measured = if border_box {
                (h - chrome_y).max(0.0)
            } else {
                h.max(0.0)
            };
        }
        if let Some(max_raw) = len_px(&style, "max-height", cb_h, self.vw, self.vh) {
            let max_content = if border_box { max_raw - chrome_y } else { max_raw };
            measured = measured.min(max_content);
        }
        if let Some(min_raw) = len_px(&style, "min-height", cb_h, self.vw, self.vh) {
            let min_content = if border_box { min_raw - chrome_y } else { min_raw };
            measured = measured.max(min_content);
        }
        measured = measured.max(0.0);
        let node = &mut self.boxes[id];
        node.ch = measured;
        node.height = measured + chrome_y;
    }

    fn flush_abs_pending(&mut self, child: BoxId, static_x: f64, static_y: f64, cb: Option<BoxId>) {
        let position = self.boxes[child].position;
        let pending = Pending {
            box_id: child,
            static_x,
            static_y,
            cb,
        };
        if position == PositionMode::Fixed {
            self.fixed.push(pending);
        } else {
            self.abs.push(pending);
        }
    }

    fn layout_block_flow(
        &mut self,
        id: BoxId,
        content_x: f64,
        content_y: f64,
        content_w: f64,
        cb_h: Option<f64>,
        positioned_cb: Option<BoxId>,
    ) -> f64 {
        let children = self.boxes[id].children.clone();
        let mut cursor_y = content_y;
        let mut prev_mb = 0.0_f64;
        let mut has_prev = false;
        let mut inline_run: Vec<BoxId> = Vec::new();
        let mut list_index = 0usize;

        for child in children {
            let child_type = self.boxes[child].box_type;
            let position = self.boxes[child].position;
            if position == PositionMode::Absolute || position == PositionMode::Fixed {
                self.flush_abs_pending(child, content_x, cursor_y, positioned_cb);
                continue;
            }
            let is_block = child_type == BoxType::Block;
            if !is_block {
                inline_run.push(child);
                continue;
            }
            if !inline_run.is_empty() {
                let h = self.layout_inline_run(id, &inline_run, content_x, cursor_y, content_w);
                if h > 0.0 {
                    cursor_y += h;
                }
                inline_run.clear();
                prev_mb = 0.0;
                has_prev = false;
            }
            let style = self.style(child);
            let edges = edges_for(&style, content_w, self.vw, self.vh);
            let mt = edges.margin.top;
            let mb = edges.margin.bottom;
            let gap = if has_prev { prev_mb.max(mt) } else { mt };
            if self.boxes[child].display == "list-item" {
                list_index += 1;
                let marker_type = {
                    let t = self.boxes[child].style.get("list-style-type");
                    if t.is_empty() {
                        "disc".into()
                    } else {
                        t
                    }
                };
                self.boxes[child].list_item = Some((list_index, marker_type));
            }
            self.layout_block_box(
                child,
                content_x,
                content_w,
                cb_h,
                None,
                None,
                cursor_y + gap - mt,
                positioned_cb,
                false,
            );
            let bottom = self.boxes[child].y + self.boxes[child].height;
            let (dx, dy) = self.relative_offset(child, content_w, cb_h);
            self.shift_box(child, dx, dy);
            cursor_y = bottom;
            prev_mb = mb;
            has_prev = true;
        }
        if !inline_run.is_empty() {
            let h = self.layout_inline_run(id, &inline_run, content_x, cursor_y, content_w);
            if h > 0.0 {
                cursor_y += h;
            }
        }
        (cursor_y - content_y).max(0.0)
    }

    fn layout_atomic_inline(
        &mut self,
        id: BoxId,
        cb_x: f64,
        cb_w: f64,
        cb_h: Option<f64>,
        y: f64,
        positioned_cb: Option<BoxId>,
    ) -> (f64, f64) {
        // Lay out with auto width first; shrink-to-fit uses max-content width.
        self.layout_block_box(id, cb_x, cb_w, cb_h, None, None, y, positioned_cb, true);
        let node = &self.boxes[id];
        let outer_w = node.width + node.margin.left + node.margin.right;
        let outer_h = node.height + node.margin.top + node.margin.bottom;
        (outer_w, outer_h)
    }

    #[allow(clippy::too_many_arguments)]
    fn layout_inline_run(
        &mut self,
        container: BoxId,
        run: &[BoxId],
        content_x: f64,
        start_y: f64,
        max_width: f64,
    ) -> f64 {
        let container_style = self.style(container);
        let container_font = font_spec(&container_style);
        let container_lh = line_height_px(&container_style, &container_font);
        let text_align = container_style.get("text-align").to_ascii_lowercase();

        #[derive(Clone)]
        enum InlineItem {
            Word {
                text: String,
                style: Style,
                font: FontSpec,
                allow_wrap: bool,
                anchor: Option<NodeId>,
            },
            Space {
                font: FontSpec,
            },
            Break,
            Atomic(BoxId),
        }

        fn push_text_items(
            items: &mut Vec<InlineItem>,
            text: &str,
            style: &Style,
            font: &FontSpec,
            mode: &str,
            anchor: Option<NodeId>,
        ) {
            let allow_wrap = mode != "nowrap" && mode != "pre";
            if mode == "pre" || mode == "pre-wrap" {
                let mut first = true;
                for segment in text.split('\n') {
                    if !first {
                        items.push(InlineItem::Break);
                    }
                    first = false;
                    let mut word = String::new();
                    for ch in segment.chars() {
                        if ch == ' ' || ch == '\t' {
                            if !word.is_empty() {
                                items.push(InlineItem::Word {
                                    text: std::mem::take(&mut word),
                                    style: style.clone(),
                                    font: font.clone(),
                                    allow_wrap,
                                    anchor,
                                });
                            }
                            items.push(InlineItem::Space { font: font.clone() });
                        } else {
                            word.push(ch);
                        }
                    }
                    if !word.is_empty() {
                        items.push(InlineItem::Word {
                            text: word,
                            style: style.clone(),
                            font: font.clone(),
                            allow_wrap,
                            anchor,
                        });
                    }
                }
                return;
            }
            let mut word = String::new();
            for ch in text.chars() {
                if ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' {
                    if !word.is_empty() {
                        items.push(InlineItem::Word {
                            text: std::mem::take(&mut word),
                            style: style.clone(),
                            font: font.clone(),
                            allow_wrap,
                            anchor,
                        });
                    }
                    items.push(InlineItem::Space { font: font.clone() });
                } else {
                    word.push(ch);
                }
            }
            if !word.is_empty() {
                items.push(InlineItem::Word {
                    text: word,
                    style: style.clone(),
                    font: font.clone(),
                    allow_wrap,
                    anchor,
                });
            }
        }

        fn flatten(engine: &Engine, ids: &[BoxId], anchor: Option<NodeId>, items: &mut Vec<InlineItem>) {
            for id in ids {
                let node = &engine.boxes[*id];
                match node.box_type {
                    BoxType::Text => {
                        let text = node.text.clone().unwrap_or_default();
                        if !text.is_empty() {
                            let font = font_spec(&node.style);
                            let mode = white_space_mode(&node.style).to_string();
                            push_text_items(items, &text, &node.style, &font, &mode, anchor);
                        }
                    }
                    BoxType::Break => items.push(InlineItem::Break),
                    BoxType::Atomic => items.push(InlineItem::Atomic(*id)),
                    BoxType::Inline | BoxType::Block => {
                        let child_anchor = if node.tag == "a" {
                            node.element.or(anchor)
                        } else {
                            anchor
                        };
                        let children = node.children.clone();
                        flatten(engine, &children, child_anchor, items);
                    }
                }
            }
        }

        let mut items = Vec::new();
        flatten(self, run, None, &mut items);

        let mut state = InlineLineState {
            pieces: Vec::new(),
            pen_x: 0.0,
            pending_space: 0.0,
            line_text_height: container_lh,
            line_atomic_height: 0.0,
            line_top: start_y,
            cursor_y: start_y,
            any_line: false,
        };

        for item in items {
            match item {
                InlineItem::Space { font } => {
                    if state.pen_x > 0.0 {
                        state.pending_space += quadton_text::advance(' ', font.size, font.bold());
                    }
                }
                InlineItem::Break => {
                    let produced = self.flush_inline_line(
                        container,
                        &mut state,
                        content_x,
                        max_width,
                        &text_align,
                        container_lh,
                        container_font.size,
                        false,
                    );
                    if !produced {
                        state.cursor_y += container_lh;
                        state.line_top = state.cursor_y;
                        state.any_line = true;
                    }
                    state.line_text_height = container_lh;
                }
                InlineItem::Atomic(box_id) => {
                    let style = self.style(box_id);
                    let edges = edges_for(&style, max_width, self.vw, self.vh);
                    let reserve = edges.margin.left + edges.margin.right;
                    let explicit = len_px(&style, "width", Some(max_width), self.vw, self.vh);
                    let border_box = style.is("box-sizing", "border-box");
                    let preview_w = if let Some(w) = explicit {
                        if border_box {
                            w
                        } else {
                            w + edges.chrome_x()
                        }
                    } else if let Some(r) = &self.boxes[box_id].replaced {
                        if r.kind != ReplacedKind::Button {
                            let (w, _) = self.intrinsic_replaced_size(box_id);
                            w + edges.chrome_x()
                        } else {
                            self.max_content_width(box_id, 0) + edges.chrome_x()
                        }
                    } else {
                        self.max_content_width(box_id, 0) + edges.chrome_x()
                    };
                    let total_w = preview_w + reserve;
                    if state.pen_x > 0.0 && state.pen_x + state.pending_space + total_w > max_width {
                        self.flush_inline_line(
                            container,
                            &mut state,
                            content_x,
                            max_width,
                            &text_align,
                            container_lh,
                            container_font.size,
                            false,
                        );
                    }
                    let space_w = if state.pen_x > 0.0 {
                        state.pending_space
                    } else {
                        0.0
                    };
                    state.pen_x += space_w;
                    state.pending_space = 0.0;
                    let rel_x = state.pen_x + edges.margin.left;
                    let (_, outer_h) = self.layout_atomic_inline(
                        box_id,
                        content_x + rel_x,
                        max_width,
                        None,
                        state.line_top,
                        None,
                    );
                    state.line_atomic_height = state.line_atomic_height.max(outer_h);
                    state.pieces.push(InlinePiece {
                        text: None,
                        box_id: Some(box_id),
                        style,
                        font: FontSpec::default(),
                        width: preview_w + reserve,
                        height: outer_h,
                        rel_x,
                        is_space: false,
                        anchor: None,
                    });
                    state.pen_x += preview_w + reserve;
                }
                InlineItem::Word {
                    text,
                    style,
                    font,
                    allow_wrap,
                    anchor,
                } => {
                    let lh = line_height_px(&style, &font);
                    let mut remaining = text.as_str();
                    while !remaining.is_empty() {
                        let leading = if state.pen_x > 0.0 {
                            state.pending_space
                        } else {
                            0.0
                        };
                        let w = font.measure(remaining);
                        if allow_wrap && state.pen_x > 0.0 && state.pen_x + leading + w > max_width {
                            self.flush_inline_line(
                                container,
                                &mut state,
                                content_x,
                                max_width,
                                &text_align,
                                container_lh,
                                container_font.size,
                                false,
                            );
                        }
                        let space_w = if state.pen_x > 0.0 {
                            state.pending_space
                        } else {
                            0.0
                        };
                        let avail = (max_width - state.pen_x - space_w).max(1.0);
                        let w = font.measure(remaining);
                        if allow_wrap
                            && w > avail
                            && remaining.chars().count() > 1
                            && state.pen_x + space_w < max_width
                        {
                            let mut cut = 0usize;
                            let mut acc = 0.0_f64;
                            for (idx, ch) in remaining.char_indices() {
                                let cw = quadton_text::advance(ch, font.size, font.bold());
                                if acc + cw > avail && idx > 0 {
                                    break;
                                }
                                acc += cw;
                                cut = idx + ch.len_utf8();
                            }
                            if cut == 0 {
                                cut = remaining
                                    .chars()
                                    .next()
                                    .map(|c| c.len_utf8())
                                    .unwrap_or(remaining.len());
                            }
                            let (head, tail) = remaining.split_at(cut);
                            state.pen_x += space_w;
                            state.pending_space = 0.0;
                            state.pieces.push(InlinePiece {
                                text: Some(head.to_string()),
                                box_id: None,
                                style: style.clone(),
                                font: font.clone(),
                                width: font.measure(head),
                                height: font.size * 1.1,
                                rel_x: state.pen_x,
                                is_space: false,
                                anchor,
                            });
                            state.pen_x += font.measure(head);
                            state.line_text_height = state.line_text_height.max(lh);
                            remaining = tail;
                            if !remaining.is_empty() {
                                self.flush_inline_line(
                                    container,
                                    &mut state,
                                    content_x,
                                    max_width,
                                    &text_align,
                                    container_lh,
                                    container_font.size,
                                    false,
                                );
                            }
                            continue;
                        }
                        state.pen_x += space_w;
                        state.pending_space = 0.0;
                        let w = font.measure(remaining);
                        state.pieces.push(InlinePiece {
                            text: Some(remaining.to_string()),
                            box_id: None,
                            style: style.clone(),
                            font: font.clone(),
                            width: w,
                            height: font.size * 1.1,
                            rel_x: state.pen_x,
                            is_space: false,
                            anchor,
                        });
                        state.pen_x += w;
                        state.line_text_height = state.line_text_height.max(lh);
                        state.any_line = true;
                        break;
                    }
                }
            }
        }
        if !state.pieces.is_empty() {
            self.flush_inline_line(
                container,
                &mut state,
                content_x,
                max_width,
                &text_align,
                container_lh,
                container_font.size,
                false,
            );
        }
        (state.cursor_y - start_y).max(0.0)
    }

    #[allow(clippy::too_many_arguments)]
    fn flush_inline_line(
        &mut self,
        container: BoxId,
        state: &mut InlineLineState,
        content_x: f64,
        max_width: f64,
        text_align: &str,
        container_lh: f64,
        container_font_size: f64,
        force: bool,
    ) -> bool {
        let has_content = state.pieces.iter().any(|p| !p.is_space);
        if !has_content && !force {
            state.pen_x = 0.0;
            state.pending_space = 0.0;
            state.pieces.clear();
            state.line_text_height = container_lh;
            state.line_atomic_height = 0.0;
            return false;
        }
        let text_ascent = state
            .pieces
            .iter()
            .filter(|p| !p.is_space && p.text.is_some())
            .map(|p| p.font.size * 0.82)
            .fold(container_font_size * 0.82, f64::max);
        let text_descent = state
            .pieces
            .iter()
            .filter(|p| !p.is_space && p.text.is_some())
            .map(|p| p.font.size * 0.22)
            .fold(container_font_size * 0.22, f64::max);
        let line_h = (text_ascent + text_descent)
            .max(state.line_text_height)
            .max(state.line_atomic_height)
            .max(1.0);
        let baseline = state.line_top + text_ascent;
        let line_w = state.pen_x.max(0.0);
        let offset = match text_align {
            "center" => ((max_width - line_w) / 2.0).max(0.0),
            "right" | "end" => (max_width - line_w).max(0.0),
            _ => 0.0,
        };
        let mut fragments: Vec<TextFragment> = Vec::new();
        let mut atomic_targets: Vec<(BoxId, f64, f64)> = Vec::new();
        for piece in state.pieces.drain(..) {
            if piece.is_space {
                continue;
            }
            if let Some(box_id) = piece.box_id {
                let target_x = content_x + offset + piece.rel_x;
                let target_y = state.line_top + ((line_h - piece.height) / 2.0).max(0.0);
                atomic_targets.push((box_id, target_x, target_y));
            } else if let Some(text) = piece.text {
                let decoration = piece.style.get("text-decoration-line").to_ascii_lowercase();
                let underline = decoration.contains("underline");
                let line_through = decoration.contains("line-through");
                let x = content_x + offset + piece.rel_x;
                let f = &piece.font;
                fragments.push(TextFragment {
                    text,
                    x,
                    y: baseline - f.size * 0.8,
                    width: piece.width,
                    height: f.size * 1.15,
                    baseline,
                    style: piece.style.clone(),
                    font: piece.font.clone(),
                    underline,
                    line_through,
                    anchor: piece.anchor,
                });
            }
        }
        let line_abs = Line {
            x: content_x,
            y: state.line_top,
            width: line_w,
            height: line_h,
            fragments,
        };
        self.boxes[container].lines.push(line_abs);
        for (box_id, target_x, target_y) in atomic_targets {
            let bx = self.boxes[box_id].x;
            let by = self.boxes[box_id].y;
            self.shift_box(box_id, target_x - bx, target_y - by);
        }
        state.cursor_y = state.line_top + line_h;
        state.line_top = state.cursor_y;
        state.line_text_height = container_lh;
        state.line_atomic_height = 0.0;
        state.pen_x = 0.0;
        state.pending_space = 0.0;
        state.any_line = true;
        true
    }

    fn flex_base_border_width(&mut self, id: BoxId, content_w: f64) -> f64 {
        let style = self.style(id);
        let edges = edges_for(&style, content_w, self.vw, self.vh);
        let chrome = edges.chrome_x();
        let border_box = style.is("box-sizing", "border-box");
        let basis = len_px(&style, "flex-basis", Some(content_w), self.vw, self.vh);
        if let Some(b) = basis {
            return if border_box { b } else { b + chrome }.max(chrome);
        }
        let width = len_px(&style, "width", Some(content_w), self.vw, self.vh);
        if let Some(w) = width {
            return if border_box { w } else { w + chrome }.max(chrome);
        }
        let (nat_w, _) = self.intrinsic_replaced_size(id);
        if nat_w > 0.0 {
            return nat_w + chrome;
        }
        let intrinsic = self.max_content_width(id, 0);
        // Keep auto flex items inside the container width; flex shrink handles the rest.
        intrinsic.min(content_w.max(40.0)) + chrome
    }

    fn layout_flex(
        &mut self,
        id: BoxId,
        content_x: f64,
        content_y: f64,
        content_w: f64,
        cb_h: Option<f64>,
        positioned_cb: Option<BoxId>,
    ) -> f64 {
        let style = self.style(id);
        let direction = style.get("flex-direction").to_ascii_lowercase();
        let is_column = direction.starts_with("column");
        let reverse = direction.ends_with("reverse");
        let wrap = style.get("flex-wrap").to_ascii_lowercase();
        let wrap_on = wrap == "wrap" || wrap == "wrap-reverse";
        let row_gap = len_px(&style, "row-gap", Some(content_w), self.vw, self.vh).unwrap_or(0.0);
        let column_gap = len_px(&style, "column-gap", Some(content_w), self.vw, self.vh).unwrap_or(row_gap);
        let align_items = style.get("align-items").to_ascii_lowercase();
        let justify = style.get("justify-content").to_ascii_lowercase();

        let mut items: Vec<BoxId> = Vec::new();
        let children = self.boxes[id].children.clone();
        for child in children {
            let pos = self.boxes[child].position;
            if pos == PositionMode::Absolute || pos == PositionMode::Fixed {
                self.flush_abs_pending(child, content_x, content_y, positioned_cb);
            } else {
                items.push(child);
            }
        }
        if reverse {
            items.reverse();
        }
        if items.is_empty() {
            return 0.0;
        }

        if is_column {
            let mut cursor_y = content_y;
            for (idx, item) in items.iter().enumerate() {
                let s = self.style(*item);
                let edges = edges_for(&s, content_w, self.vw, self.vh);
                let align = s.get("align-self").to_ascii_lowercase();
                let stretch = (align.is_empty() || align == "auto" || align == "stretch")
                    && (align_items.is_empty() || align_items == "stretch" || align_items == "normal");
                let forced_w = if stretch && len_px(&s, "width", Some(content_w), self.vw, self.vh).is_none()
                {
                    Some((content_w - edges.margin.left - edges.margin.right).max(edges.chrome_x()))
                } else {
                    None
                };
                if idx > 0 {
                    cursor_y += row_gap.max(0.0);
                }
                self.layout_block_box(
                    *item,
                    content_x,
                    content_w,
                    cb_h,
                    forced_w,
                    None,
                    cursor_y - edges.margin.top,
                    positioned_cb,
                    true,
                );
                let bottom = self.boxes[*item].y + self.boxes[*item].height;
                let (dx, dy) = self.relative_offset(*item, content_w, cb_h);
                self.shift_box(*item, dx, dy);
                cursor_y = bottom;
            }
            return (cursor_y - content_y).max(0.0);
        }

        // Row layout with wrapping.
        struct BaseItem {
            id: BoxId,
            base: f64,
            margin_l: f64,
            margin_r: f64,
            grow: f64,
            shrink: f64,
        }
        let mut bases: Vec<BaseItem> = Vec::new();
        for item in &items {
            let s = self.style(*item);
            let edges = edges_for(&s, content_w, self.vw, self.vh);
            let base = self.flex_base_border_width(*item, content_w);
            let grow = s.get("flex-grow").trim().parse::<f64>().unwrap_or(0.0).max(0.0);
            let shrink = s.get("flex-shrink").trim().parse::<f64>().unwrap_or(1.0).max(0.0);
            bases.push(BaseItem {
                id: *item,
                base,
                margin_l: edges.margin.left,
                margin_r: edges.margin.right,
                grow,
                shrink,
            });
        }

        let mut lines: Vec<Vec<BaseItem>> = Vec::new();
        let mut current: Vec<BaseItem> = Vec::new();
        let mut current_w = 0.0_f64;
        let gap = column_gap.max(0.0);
        for b in bases {
            let outer = b.base + b.margin_l + b.margin_r;
            let add = if current.is_empty() { outer } else { gap + outer };
            if wrap_on && !current.is_empty() && current_w + add > content_w + 0.01 {
                lines.push(current);
                current = Vec::new();
                current.push(b);
                current_w = outer;
            } else {
                current_w += add;
                current.push(b);
            }
        }
        if !current.is_empty() {
            lines.push(current);
        }

        let mut cursor_y = content_y;
        for (line_index, line) in lines.iter().enumerate() {
            if line_index > 0 {
                cursor_y += row_gap.max(0.0);
            }
            let line_top = cursor_y;
            // Remaining item geometry was mutated during sizing below; use a local copy.
            let n = line.len();
            let total_base: f64 = line.iter().map(|b| b.base).sum();
            let total_margin: f64 = line.iter().map(|b| b.margin_l + b.margin_r).sum();
            let gaps = gap * (n.saturating_sub(1)) as f64;
            let free = content_w - total_base - total_margin - gaps;
            let mut final_widths: Vec<f64> = line.iter().map(|b| b.base).collect();
            if free > 0.0 {
                let total_grow: f64 = line.iter().map(|b| b.grow).sum();
                if total_grow > 0.0 {
                    for (i, b) in line.iter().enumerate() {
                        final_widths[i] += free * (b.grow / total_grow);
                    }
                }
            } else if free < 0.0 {
                let total_shrink: f64 = line
                    .iter()
                    .enumerate()
                    .map(|(i, b)| b.shrink * final_widths[i].max(1.0))
                    .sum();
                if total_shrink > 0.0 {
                    for (i, b) in line.iter().enumerate() {
                        let factor = b.shrink * final_widths[i].max(1.0) / total_shrink;
                        final_widths[i] = (final_widths[i] + free * factor).max(1.0);
                    }
                }
            }
            let remaining = content_w - final_widths.iter().sum::<f64>() - total_margin - gaps;
            let total_grow: f64 = line.iter().map(|b| b.grow).sum();
            let effective_free = if free > 0.0 && total_grow > 0.0 {
                0.0
            } else {
                remaining
            };
            let (start_offset, extra_gap) = match justify.as_str() {
                "center" => ((effective_free / 2.0).max(0.0), 0.0),
                "flex-end" | "end" | "right" => (effective_free.max(0.0), 0.0),
                "space-between" if n > 1 && effective_free > 0.0 => (0.0, effective_free / (n - 1) as f64),
                "space-around" if effective_free > 0.0 => {
                    let each = effective_free / n as f64;
                    (each / 2.0, each)
                }
                "space-evenly" if effective_free > 0.0 => {
                    let each = effective_free / (n + 1) as f64;
                    (each, each)
                }
                _ => (0.0, 0.0),
            };

            let mut pen_x = content_x + start_offset;
            let mut placed: Vec<(BoxId, f64, f64)> = Vec::new(); // id, outer height, margin top/bottom
            for (i, b) in line.iter().enumerate() {
                let s = self.style(b.id);
                let edges = edges_for(&s, content_w, self.vw, self.vh);
                self.layout_block_box(
                    b.id,
                    pen_x,
                    content_w,
                    cb_h,
                    Some(final_widths[i]),
                    None,
                    line_top - edges.margin.top,
                    positioned_cb,
                    true,
                );
                let h = self.boxes[b.id].height;
                placed.push((b.id, h, edges.margin.top + edges.margin.bottom));
                let node = &self.boxes[b.id];
                pen_x = node.x + node.width + node.margin.right + gap + extra_gap;
            }
            let mut line_h = placed
                .iter()
                .map(|(_, h, margins)| h + margins)
                .fold(0.0_f64, f64::max);
            if line_h <= 0.0 {
                line_h = self.boxes[id]
                    .style
                    .get("font-size")
                    .parse::<f64>()
                    .unwrap_or(16.0)
                    * 1.2;
            }
            // Stretch auto-height items to the flex line height.
            if align_items == "stretch" || align_items.is_empty() || align_items == "normal" {
                for (item_id, h, margins) in placed.clone() {
                    let s = self.style(item_id);
                    if len_px(&s, "height", cb_h, self.vw, self.vh).is_none() && h + margins < line_h - 0.01 {
                        let edges = edges_for(&s, content_w, self.vw, self.vh);
                        let target_border = (line_h - margins).max(edges.chrome_y());
                        let current_x = self.boxes[item_id].x;
                        let current_y = self.boxes[item_id].y;
                        self.layout_block_box(
                            item_id,
                            current_x - edges.margin.left,
                            content_w,
                            cb_h,
                            Some(self.boxes[item_id].width),
                            Some(target_border),
                            current_y - edges.margin.top,
                            positioned_cb,
                            true,
                        );
                    }
                }
            }
            // Cross-axis alignment.
            for (item_id, h, margins) in placed {
                let s = self.style(item_id);
                let align_self = s.get("align-self").to_ascii_lowercase();
                let align = if align_self.is_empty() || align_self == "auto" {
                    align_items.as_str()
                } else {
                    align_self.as_str()
                };
                let outer_h = h + margins;
                let dy = match align {
                    "center" => ((line_h - outer_h) / 2.0).max(0.0),
                    "flex-end" | "end" => (line_h - outer_h).max(0.0),
                    _ => 0.0,
                };
                if dy > 0.0 {
                    self.shift_box(item_id, 0.0, dy);
                }
                let (dx, rdy) = self.relative_offset(item_id, content_w, cb_h);
                self.shift_box(item_id, dx, rdy);
            }
            cursor_y = line_top + line_h;
        }
        (cursor_y - content_y).max(0.0)
    }

    fn layout_table(
        &mut self,
        id: BoxId,
        content_x: f64,
        content_y: f64,
        content_w: f64,
        cb_h: Option<f64>,
        positioned_cb: Option<BoxId>,
    ) -> f64 {
        fn collect_rows(engine: &Engine, id: BoxId, out: &mut Vec<Vec<BoxId>>) {
            let children = engine.boxes[id].children.clone();
            for child in children {
                let node = &engine.boxes[child];
                let tag = node.tag.as_str();
                let display = node.display.as_str();
                if display == "table-row" || tag == "tr" {
                    let cells: Vec<BoxId> = node
                        .children
                        .iter()
                        .copied()
                        .filter(|c| {
                            let cn = &engine.boxes[*c];
                            cn.display == "table-cell" || cn.tag == "td" || cn.tag == "th"
                        })
                        .collect();
                    if !cells.is_empty() {
                        out.push(cells);
                    }
                } else if matches!(
                    display,
                    "table-row-group"
                        | "table-header-group"
                        | "table-footer-group"
                        | "table-caption"
                        | "block"
                ) || matches!(tag, "thead" | "tbody" | "tfoot")
                {
                    collect_rows(engine, child, out);
                }
            }
        }

        let mut rows: Vec<Vec<BoxId>> = Vec::new();
        collect_rows(self, id, &mut rows);
        if rows.is_empty() {
            return self.layout_block_flow(id, content_x, content_y, content_w, cb_h, positioned_cb);
        }
        let cols = rows.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
        let style = self.style(id);
        let explicit_w = len_px(&style, "width", Some(content_w), self.vw, self.vh);
        let table_w = explicit_w
            .map(|w| {
                if style.is("box-sizing", "border-box") {
                    w
                } else {
                    w + 0.0
                }
            })
            .unwrap_or(content_w)
            .min(content_w)
            .max(1.0);

        let mut natural = vec![0.0_f64; cols];
        for row in &rows {
            for (c, cell) in row.iter().enumerate() {
                let s = self.style(*cell);
                let edges = edges_for(&s, table_w, self.vw, self.vh);
                let w = self.max_content_width(*cell, 0) + edges.chrome_x();
                if c < cols {
                    natural[c] = natural[c].max(w);
                }
            }
        }
        let sum_nat: f64 = natural.iter().sum();
        let col_w: Vec<f64> = if sum_nat <= table_w {
            let each = (table_w - sum_nat) / cols as f64;
            natural.iter().map(|w| w + each).collect()
        } else {
            natural.iter().map(|w| (w / sum_nat * table_w).max(1.0)).collect()
        };

        let mut cursor_y = content_y;
        for row in &rows {
            let mut pen_x = content_x;
            let mut cells: Vec<(BoxId, f64)> = Vec::new();
            let mut row_h = 0.0_f64;
            for (c, cell) in row.iter().enumerate() {
                let w = col_w.get(c).copied().unwrap_or(table_w / cols as f64);
                let s = self.style(*cell);
                let edges = edges_for(&s, table_w, self.vw, self.vh);
                self.layout_block_box(
                    *cell,
                    pen_x - edges.margin.left,
                    table_w,
                    cb_h,
                    Some(w),
                    None,
                    cursor_y - edges.margin.top,
                    positioned_cb,
                    true,
                );
                row_h = row_h.max(self.boxes[*cell].height + edges.margin.top + edges.margin.bottom);
                pen_x += w;
                cells.push((*cell, w));
            }
            for (cell, w) in cells {
                let s = self.style(cell);
                let edges = edges_for(&s, table_w, self.vw, self.vh);
                if self.boxes[cell].height + edges.margin.top + edges.margin.bottom < row_h - 0.01 {
                    let target = (row_h - edges.margin.top - edges.margin.bottom).max(edges.chrome_y());
                    let node = &self.boxes[cell];
                    let (x, y, cur_w) = (node.x, node.y, node.width);
                    self.layout_block_box(
                        cell,
                        x - edges.margin.left,
                        table_w,
                        cb_h,
                        Some(cur_w.min(w)),
                        Some(target),
                        y - edges.margin.top,
                        positioned_cb,
                        true,
                    );
                }
                let (dx, dy) = self.relative_offset(cell, table_w, cb_h);
                self.shift_box(cell, dx, dy);
            }
            cursor_y += row_h;
        }
        (cursor_y - content_y).max(0.0)
    }

    fn resolve_pending(&mut self) {
        let mut guard = 0usize;
        while !self.abs.is_empty() || !self.fixed.is_empty() {
            guard += 1;
            if guard > 10000 {
                break;
            }
            let pending = if !self.abs.is_empty() {
                self.abs.remove(0)
            } else {
                self.fixed.remove(0)
            };
            let box_id = pending.box_id;
            let is_fixed = self.boxes[box_id].position == PositionMode::Fixed;
            let (cb_x, cb_y, cb_w, cb_h) = if is_fixed {
                (0.0, 0.0, self.vw, Some(self.vh))
            } else if let Some(cb) = pending.cb {
                let cb_box = &self.boxes[cb];
                (cb_box.x, cb_box.y, cb_box.width, Some(cb_box.height))
            } else {
                (0.0, 0.0, self.vw, Some(self.vh))
            };
            let style = self.style(box_id);
            let edges = edges_for(&style, cb_w, self.vw, self.vh);
            let left = len_px(&style, "left", Some(cb_w), self.vw, self.vh);
            let right = len_px(&style, "right", Some(cb_w), self.vw, self.vh);
            let top = len_px(&style, "top", cb_h, self.vw, self.vh);
            let bottom = len_px(&style, "bottom", cb_h, self.vw, self.vh);
            let explicit_w = len_px(&style, "width", Some(cb_w), self.vw, self.vh);
            let explicit_h = len_px(&style, "height", cb_h, self.vw, self.vh);
            let forced_w = if explicit_w.is_none() {
                if let (Some(l), Some(r)) = (left, right) {
                    Some((cb_w - l - r - edges.margin.left - edges.margin.right).max(edges.chrome_x()))
                } else {
                    None
                }
            } else {
                None
            };
            let forced_h = if explicit_h.is_none() {
                if let (Some(t), Some(b)) = (top, bottom) {
                    cb_h.map(|h| (h - t - b - edges.margin.top - edges.margin.bottom).max(edges.chrome_y()))
                } else {
                    None
                }
            } else {
                None
            };
            let shrink = forced_w.is_none() && explicit_w.is_none() && left.is_none() && right.is_none();
            self.layout_block_box(
                box_id,
                cb_x,
                cb_w,
                cb_h,
                forced_w,
                forced_h,
                cb_y - edges.margin.top,
                pending.cb,
                shrink,
            );
            let node = &self.boxes[box_id];
            let width = node.width;
            let height = node.height;
            let ml = edges.margin.left;
            let mr = edges.margin.right;
            let target_x = if let Some(l) = left {
                cb_x + l + ml
            } else if let Some(r) = right {
                cb_x + cb_w - r - width - mr
            } else {
                pending.static_x
            };
            let target_y = if let Some(t) = top {
                cb_y + t + edges.margin.top
            } else if let Some(b) = bottom {
                if let Some(ch) = cb_h {
                    cb_y + ch - b - height - edges.margin.bottom
                } else {
                    pending.static_y
                }
            } else {
                pending.static_y
            };
            let dx = target_x - self.boxes[box_id].x;
            let dy = target_y - self.boxes[box_id].y;
            self.shift_box(box_id, dx, dy);
            self.positioned.push(box_id);
        }
        // Stable z-index order: sorted ascending, with auto/0 in source order.
        let boxes = &self.boxes;
        self.positioned.sort_by_key(|id| boxes[*id].z_index.unwrap_or(0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout_document;
    use quadton_css::{compute_style_tree, StyleOptions};
    use quadton_html::parse_html;

    fn layout(html: &str, width: f64, height: f64) -> LayoutResult {
        let doc = parse_html(html);
        let styles = compute_style_tree(&doc, &StyleOptions::new(width, height));
        layout_document(
            &doc,
            &styles,
            &LayoutOptions {
                viewport_width: width,
                viewport_height: height,
            },
        )
        .unwrap()
    }

    #[test]
    fn lays_out_block_widths_and_backgrounds() {
        let out = layout(
            "<html><body style=\"margin:0\"><div style=\"width:200px;height:40px;background:#ff0000\">Hi</div></body></html>",
            800.0,
            600.0,
        );
        let div = out.boxes.iter().find(|b| b.tag == "div").expect("div box");
        assert_eq!(div.width, 200.0);
        assert_eq!(div.height, 40.0);
        assert_eq!(div.x, 0.0);
        assert_eq!(div.y, 0.0);
    }

    #[test]
    fn wraps_inline_text_into_lines() {
        let out = layout(
            "<body style=\"margin:0;font-size:16px\"><p style=\"width:120px;margin:0\">one two three four five six seven eight nine ten</p></body>",
            800.0,
            600.0,
        );
        let p = out.boxes.iter().find(|b| b.tag == "p").unwrap();
        assert!(
            p.lines.len() >= 3,
            "expected wrapped lines, got {}",
            p.lines.len()
        );
        assert!(p.lines.iter().all(|l| l.width <= 121.0));
        assert!(out.content_height > 20.0);
    }

    #[test]
    fn flex_row_distributes_grow_and_stretches() {
        let out = layout(
            "<body style=\"margin:0\"><div style=\"display:flex;width:400px\"><div style=\"flex:1;height:30px\"></div><div style=\"flex:1;height:30px\"></div></div></body>",
            800.0,
            600.0,
        );
        let divs: Vec<_> = out
            .boxes
            .iter()
            .filter(|b| b.tag == "div" && b.children.is_empty() && b.height > 0.0)
            .collect();
        assert_eq!(divs.len(), 2);
        assert!((divs[0].width - 200.0).abs() < 0.5, "w0={}", divs[0].width);
        assert!((divs[1].x - 200.0).abs() < 0.5, "x1={}", divs[1].x);
    }

    #[test]
    fn table_cells_get_columns_and_rows() {
        let out = layout(
            "<body style=\"margin:0\"><table style=\"width:300px\"><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table></body>",
            800.0,
            600.0,
        );
        let cells: Vec<_> = out.boxes.iter().filter(|b| b.display == "table-cell").collect();
        assert_eq!(cells.len(), 4);
        assert!(cells[0].width > 40.0);
        assert!(cells[2].y > cells[0].y);
    }

    #[test]
    fn absolute_box_uses_position_offsets() {
        let out = layout(
            "<body style=\"margin:0\"><div style=\"position:relative;width:300px;height:200px;background:#eee\"><div style=\"position:absolute;top:10px;right:20px;width:50px;height:20px;background:#f00\"></div></div></body>",
            800.0,
            600.0,
        );
        let positioned = out
            .positioned
            .iter()
            .map(|id| &out.boxes[*id])
            .find(|b| b.width == 50.0)
            .expect("absolute child");
        // right: 20 -> x = 300 - 20 - 50 = 230 relative to positioned parent at x=0
        assert!((positioned.x - 230.0).abs() < 0.5, "x={}", positioned.x);
        assert!((positioned.y - 10.0).abs() < 0.5, "y={}", positioned.y);
    }

    #[test]
    fn relative_offset_moves_box_without_affecting_flow() {
        let out = layout(
            "<body style=\"margin:0\"><div style=\"height:20px\"></div><div style=\"position:relative;top:5px;left:7px;height:20px\"></div><div style=\"height:20px\"></div></body>",
            800.0,
            600.0,
        );
        let divs: Vec<_> = out.boxes.iter().filter(|b| b.tag == "div").collect();
        assert!((divs[1].x - 7.0).abs() < 0.5);
        assert!((divs[1].y - 25.0).abs() < 0.5);
        assert!((divs[2].y - 40.0).abs() < 0.5);
    }
}
