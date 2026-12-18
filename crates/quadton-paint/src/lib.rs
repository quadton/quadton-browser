//! Paint: turn a layout tree into a flat list of drawing commands.
//! Commands are backend-agnostic and consumed by the software rasterizer.

use quadton_css::{parse_color, Rgba, Style, BLACK, WHITE};
use quadton_layout::{
    font_spec, BoxId, BoxNode, BoxType, FontSpec, LayoutResult, PositionMode, ReplacedKind,
};

pub type Radii = [f64; 4];

#[derive(Debug, Clone)]
pub struct GradientStop {
    pub offset: f64,
    pub color: Rgba,
}

#[derive(Debug, Clone)]
pub enum PaintCommand {
    FillRect {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        color: Rgba,
        radii: Option<Radii>,
    },
    LinearGradient {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        angle: f64,
        stops: Vec<GradientStop>,
        radii: Option<Radii>,
    },
    PushOpacity {
        opacity: f64,
    },
    PopOpacity,
    DrawText {
        x: f64,
        y: f64,
        text: String,
        font: FontSpec,
        color: Rgba,
        underline: bool,
        line_through: bool,
    },
    Clip {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        radii: Option<Radii>,
    },
    Restore,
    PushTransform {
        dx: f64,
        dy: f64,
    },
    PopTransform,
}

#[derive(Debug, Clone, Default)]
pub struct PaintOptions {
    pub scroll_y: f64,
}

fn radii_of(style: &Style, basis: f64) -> Option<Radii> {
    let props = [
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
    ];
    let mut vals = [0.0_f64; 4];
    for (i, prop) in props.iter().enumerate() {
        let raw = style.get(prop);
        let r = raw.trim();
        if let Some(pct) = r.strip_suffix('%') {
            let n = pct.trim().parse::<f64>().unwrap_or(0.0);
            vals[i] = (n / 100.0) * basis;
        } else {
            let n = r.trim_end_matches("px").parse::<f64>().unwrap_or(0.0);
            vals[i] = if n.is_finite() { n } else { 0.0 };
        }
    }
    if vals.iter().all(|v| *v <= 0.0) {
        return None;
    }
    let max_radius = basis / 2.0;
    vals = vals.map(|v| v.max(0.0).min(max_radius));
    if vals.iter().all(|v| *v <= 0.0) {
        None
    } else {
        Some(vals)
    }
}

fn is_transparent(c: Rgba) -> bool {
    c.a <= 0.0
}

fn style_color(style: &Style, prop: &str) -> Rgba {
    let current = style.get_color("color");
    parse_color(&style.get(prop), Some(current), "light").unwrap_or(Rgba {
        r: 0,
        g: 0,
        b: 0,
        a: 0.0,
    })
}

fn text_color(style: &Style) -> Rgba {
    style.get_color("color")
}

fn border_color(style: &Style, side: &str) -> Rgba {
    let raw = style.get(&format!("border-{side}-color"));
    let current = style.get_color("color");
    parse_color(&raw, Some(current), "light").unwrap_or(BLACK)
}

fn border_width(style: &Style, side: &str) -> f64 {
    let st = style.get(&format!("border-{side}-style"));
    if st.is_empty() || st == "none" || st == "hidden" {
        return 0.0;
    }
    style
        .get(&format!("border-{side}-width"))
        .trim()
        .trim_end_matches("px")
        .parse::<f64>()
        .ok()
        .filter(|v| *v > 0.0 && v.is_finite())
        .unwrap_or(0.0)
}

fn split_top_level(input: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut cur = String::new();
    for ch in input.chars() {
        match ch {
            '(' => {
                depth += 1;
                cur.push(ch);
            }
            ')' => {
                depth = (depth - 1).max(0);
                cur.push(ch);
            }
            c if c == sep && depth == 0 => {
                out.push(std::mem::take(&mut cur));
            }
            _ => cur.push(ch),
        }
    }
    out.push(cur);
    out
}

fn split_ws_parens(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut cur = String::new();
    for ch in input.chars() {
        match ch {
            '(' => {
                depth += 1;
                cur.push(ch);
            }
            ')' => {
                depth = (depth - 1).max(0);
                cur.push(ch);
            }
            c if c.is_whitespace() && depth == 0 => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub fn parse_linear_gradient(raw: &str) -> Option<(f64, Vec<GradientStop>)> {
    let lower = raw.to_ascii_lowercase();
    let start = lower.find("linear-gradient(")?;
    let end = raw.rfind(')')?;
    if end <= start {
        return None;
    }
    let inner = &raw[start + "linear-gradient(".len()..end];
    let parts: Vec<String> = split_top_level(inner, ',')
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() < 2 {
        return None;
    }
    let mut angle = 180.0;
    let mut first_stop = 0usize;
    let first = parts[0].to_ascii_lowercase();
    if let Some(v) = first.strip_suffix("deg") {
        angle = v.trim().parse::<f64>().ok()?;
        first_stop = 1;
    } else if let Some(v) = first.strip_suffix("turn") {
        angle = v.trim().parse::<f64>().ok()? * 360.0;
        first_stop = 1;
    } else if let Some(v) = first.strip_suffix("rad") {
        angle = v.trim().parse::<f64>().ok()? * 180.0 / std::f64::consts::PI;
        first_stop = 1;
    } else if let Some(dir) = first.strip_prefix("to ") {
        angle = match (dir.contains("right"), dir.contains("bottom")) {
            (true, true) => 135.0,
            (false, true) => 225.0,
            (true, false) if dir.contains("top") => 45.0,
            (false, false) if dir.contains("top") && dir.contains("left") => 315.0,
            (true, false) => 90.0,
            (false, false) if dir.contains("left") => 270.0,
            (false, false) if dir.contains("top") => 0.0,
            _ => 180.0,
        };
        first_stop = 1;
    }
    let mut raw_stops: Vec<(Option<f64>, Rgba)> = Vec::new();
    for part in &parts[first_stop..] {
        let tokens = split_ws_parens(part);
        let mut color: Option<Rgba> = None;
        let mut offset: Option<f64> = None;
        for tok in tokens {
            if color.is_none() {
                if let Some(c) = parse_color(&tok, None, "light") {
                    color = Some(c);
                    continue;
                }
            }
            let t = tok.trim();
            if let Some(pct) = t.strip_suffix('%') {
                if let Ok(v) = pct.parse::<f64>() {
                    offset = Some((v / 100.0).clamp(0.0, 1.0));
                }
            }
        }
        if let Some(c) = color {
            raw_stops.push((offset, c));
        }
    }
    if raw_stops.is_empty() {
        return None;
    }
    if raw_stops.len() == 1 {
        let first_color = raw_stops[0].1;
        raw_stops.push((Some(1.0), first_color));
    }
    if raw_stops[0].0.is_none() {
        raw_stops[0].0 = Some(0.0);
    }
    let last_idx = raw_stops.len() - 1;
    if raw_stops[last_idx].0.is_none() {
        raw_stops[last_idx].0 = Some(1.0);
    }
    let mut prev = 0.0;
    let mut stops = Vec::new();
    for i in 0..raw_stops.len() {
        let offset = if let Some(o) = raw_stops[i].0 {
            prev = o;
            o
        } else {
            let next = (i + 1..raw_stops.len())
                .find_map(|j| raw_stops[j].0)
                .unwrap_or(prev);
            let interpolated = prev + (next - prev) * ((i - 1) as f64 / 2.0).min(1.0);
            prev = interpolated;
            interpolated
        };
        stops.push(GradientStop {
            offset,
            color: raw_stops[i].1,
        });
    }
    Some((angle, stops))
}

fn parse_box_shadow(style: &Style) -> Option<(f64, f64, f64, Rgba)> {
    let raw = style.get("box-shadow");
    let r = raw.trim();
    if r.is_empty() || r == "none" {
        return None;
    }
    let first = split_top_level(r, ',').into_iter().next()?;
    let mut nums = Vec::new();
    let mut color: Option<Rgba> = None;
    for tok in split_ws_parens(&first) {
        if tok.eq_ignore_ascii_case("inset") {
            continue;
        }
        if color.is_none() {
            if let Some(c) = parse_color(&tok, None, "light") {
                color = Some(c);
                continue;
            }
        }
        let t = tok.trim().trim_end_matches("px");
        if let Ok(v) = t.parse::<f64>() {
            nums.push(v);
        }
    }
    if nums.len() < 2 {
        return None;
    }
    Some((
        nums[0],
        nums[1],
        nums.get(3).copied().unwrap_or(0.0),
        color.unwrap_or(Rgba {
            r: 0,
            g: 0,
            b: 0,
            a: 0.18,
        }),
    ))
}

fn paint_frame(commands: &mut Vec<PaintCommand>, x: f64, y: f64, w: f64, h: f64, style: &Style) {
    if w <= 0.0 || h <= 0.0 {
        return;
    }
    let radii = radii_of(style, w.min(h));
    let bg = style_color(style, "background-color");
    let bg_raw = style.get("background-image");
    let grad = parse_linear_gradient(&bg_raw);
    if let Some((sx, sy, spread, color)) = parse_box_shadow(style) {
        if color.a > 0.0 {
            commands.push(PaintCommand::FillRect {
                x: x + sx - spread,
                y: y + sy - spread,
                w: w + spread * 2.0,
                h: h + spread * 2.0,
                color,
                radii: radii.map(|r| r.map(|v| (v + spread).max(0.0))),
            });
        }
    }
    let bw = [
        border_width(style, "top"),
        border_width(style, "right"),
        border_width(style, "bottom"),
        border_width(style, "left"),
    ];
    let has_border = bw.iter().any(|v| *v > 0.0);
    if radii.is_some() && has_border {
        let outer = border_color(style, "top");
        commands.push(PaintCommand::FillRect {
            x,
            y,
            w,
            h,
            color: outer,
            radii,
        });
        let ix = bw[3];
        let iy = bw[0];
        let iw = (w - bw[1] - bw[3]).max(0.0);
        let ih = (h - bw[0] - bw[2]).max(0.0);
        if let Some(r) = radii {
            let inner_radii = [
                (r[0] - bw[3]).max(0.0),
                (r[1] - bw[1]).max(0.0),
                (r[2] - bw[1]).max(0.0),
                (r[3] - bw[3]).max(0.0),
            ];
            if !is_transparent(bg) && iw > 0.0 && ih > 0.0 {
                commands.push(PaintCommand::FillRect {
                    x: x + ix,
                    y: y + iy,
                    w: iw,
                    h: ih,
                    color: bg,
                    radii: Some(inner_radii),
                });
            }
            if let Some((angle, stops)) = grad {
                if iw > 0.0 && ih > 0.0 {
                    commands.push(PaintCommand::LinearGradient {
                        x: x + ix,
                        y: y + iy,
                        w: iw,
                        h: ih,
                        angle,
                        stops,
                        radii: Some(inner_radii),
                    });
                }
            }
        }
        return;
    }
    if !is_transparent(bg) {
        commands.push(PaintCommand::FillRect {
            x,
            y,
            w,
            h,
            color: bg,
            radii,
        });
    }
    if let Some((angle, stops)) = grad {
        commands.push(PaintCommand::LinearGradient {
            x,
            y,
            w,
            h,
            angle,
            stops,
            radii,
        });
    }
    if has_border {
        if bw[0] > 0.0 {
            commands.push(PaintCommand::FillRect {
                x,
                y,
                w,
                h: bw[0],
                color: border_color(style, "top"),
                radii: None,
            });
        }
        if bw[2] > 0.0 {
            commands.push(PaintCommand::FillRect {
                x,
                y: y + h - bw[2],
                w,
                h: bw[2],
                color: border_color(style, "bottom"),
                radii: None,
            });
        }
        if bw[3] > 0.0 {
            commands.push(PaintCommand::FillRect {
                x,
                y,
                w: bw[3],
                h,
                color: border_color(style, "left"),
                radii: None,
            });
        }
        if bw[1] > 0.0 {
            commands.push(PaintCommand::FillRect {
                x: x + w - bw[1],
                y,
                w: bw[1],
                h,
                color: border_color(style, "right"),
                radii: None,
            });
        }
    }
}

fn draw_control_text(
    commands: &mut Vec<PaintCommand>,
    box_node: &BoxNode,
    text: &str,
    color: Rgba,
    muted: bool,
) {
    if text.is_empty() {
        return;
    }
    let style = &box_node.style;
    let font = FontSpec {
        size: 13.33,
        weight: 400,
        italic: false,
        family: style.get("font-family"),
    };
    commands.push(PaintCommand::Clip {
        x: box_node.x + box_node.border.left,
        y: box_node.y + box_node.border.top,
        w: (box_node.width - box_node.border.left - box_node.border.right).max(0.0),
        h: (box_node.height - box_node.border.top - box_node.border.bottom).max(0.0),
        radii: None,
    });
    let text_color = if muted {
        Rgba {
            r: 130,
            g: 130,
            b: 140,
            a: 1.0,
        }
    } else {
        color
    };
    let lines: Vec<&str> = text.split('\n').collect();
    let line_h = 18.0;
    let pad_l = box_node.padding.left + box_node.border.left + 5.0;
    for (i, line) in lines.iter().enumerate() {
        let baseline = if box_node
            .replaced
            .as_ref()
            .map(|r| r.kind == ReplacedKind::Textarea)
            .unwrap_or(false)
        {
            box_node.y + box_node.border.top + box_node.padding.top + 12.0 + i as f64 * line_h
        } else {
            box_node.y + (box_node.height / 2.0 + 4.5).min(box_node.height - 2.0) + i as f64 * line_h
        };
        if baseline > box_node.y + box_node.height {
            break;
        }
        commands.push(PaintCommand::DrawText {
            x: box_node.x + pad_l,
            y: baseline,
            text: (*line).to_string(),
            font: font.clone(),
            color: text_color,
            underline: false,
            line_through: false,
        });
    }
    commands.push(PaintCommand::Restore);
}

fn paint_replaced(commands: &mut Vec<PaintCommand>, box_node: &BoxNode) {
    let Some(r) = &box_node.replaced else {
        return;
    };
    let (x, y, w, h) = (box_node.cx, box_node.cy, box_node.cw, box_node.ch);
    match r.kind {
        ReplacedKind::Image => {
            if w <= 0.0 || h <= 0.0 {
                return;
            }
            let placeholder = Rgba {
                r: 233,
                g: 235,
                b: 240,
                a: 1.0,
            };
            let edge = Rgba {
                r: 205,
                g: 208,
                b: 216,
                a: 1.0,
            };
            let before = commands.len();
            commands.push(PaintCommand::FillRect {
                x,
                y,
                w,
                h,
                color: placeholder,
                radii: None,
            });
            commands.push(PaintCommand::FillRect {
                x,
                y,
                w,
                h: 1.0,
                color: edge,
                radii: None,
            });
            commands.push(PaintCommand::FillRect {
                x,
                y: y + h - 1.0,
                w,
                h: 1.0,
                color: edge,
                radii: None,
            });
            if let Some(PaintCommand::FillRect { color, .. }) = commands.get_mut(before) {
                let bg = style_color(&box_node.style, "background-color");
                if !is_transparent(bg) {
                    *color = bg;
                }
            }
            let label = if r.alt.trim().is_empty() {
                "Image"
            } else {
                r.alt.trim()
            };
            let font = FontSpec {
                size: 12.0,
                weight: 400,
                italic: false,
                family: "sans-serif".into(),
            };
            if w > 30.0 && h > 20.0 {
                let max_chars = (((w - 12.0) / (font.size * 0.52)).max(1.0)) as usize;
                let shown: String = if label.chars().count() > max_chars {
                    let mut s: String = label.chars().take(max_chars.saturating_sub(1)).collect();
                    s.push('\u{2026}');
                    s
                } else {
                    label.to_string()
                };
                let text_w = font.measure(&shown);
                commands.push(PaintCommand::DrawText {
                    x: x + ((w - text_w) / 2.0).max(6.0),
                    y: y + h / 2.0 + 4.0,
                    text: shown,
                    font,
                    color: Rgba {
                        r: 118,
                        g: 122,
                        b: 135,
                        a: 1.0,
                    },
                    underline: false,
                    line_through: false,
                });
            }
        }
        ReplacedKind::Input => {
            let control = r.control_type.as_str();
            let current = text_color(&box_node.style);
            let color = if current.a > 0.0 {
                current
            } else {
                Rgba {
                    r: 26,
                    g: 26,
                    b: 30,
                    a: 1.0,
                }
            };
            if control == "checkbox" || control == "radio" {
                let (cw, ch) = (box_node.cw.max(13.0), box_node.ch.max(13.0));
                let white = WHITE;
                if control == "radio" {
                    commands.push(PaintCommand::FillRect {
                        x,
                        y,
                        w: cw,
                        h: ch,
                        color: white,
                        radii: Some([cw / 2.0; 4]),
                    });
                    commands.push(PaintCommand::FillRect {
                        x,
                        y,
                        w: cw,
                        h: 1.5,
                        color: Rgba {
                            r: 110,
                            g: 110,
                            b: 120,
                            a: 1.0,
                        },
                        radii: Some([cw / 2.0; 4]),
                    });
                    if r.checked {
                        commands.push(PaintCommand::FillRect {
                            x: x + 3.5,
                            y: y + 3.5,
                            w: cw - 7.0,
                            h: ch - 7.0,
                            color: Rgba {
                                r: 10,
                                g: 110,
                                b: 200,
                                a: 1.0,
                            },
                            radii: Some([cw; 4]),
                        });
                    }
                } else {
                    commands.push(PaintCommand::FillRect {
                        x,
                        y,
                        w: cw,
                        h: ch,
                        color: if r.checked {
                            Rgba {
                                r: 10,
                                g: 110,
                                b: 200,
                                a: 1.0,
                            }
                        } else {
                            white
                        },
                        radii: Some([2.0; 4]),
                    });
                    if r.checked {
                        commands.push(PaintCommand::FillRect {
                            x: x + 3.0,
                            y: y + 6.0,
                            w: 4.0,
                            h: 1.8,
                            color: WHITE,
                            radii: None,
                        });
                    }
                }
                return;
            }
            if matches!(control, "submit" | "button" | "reset") {
                let label = if !r.value.is_empty() {
                    r.value.clone()
                } else if control == "submit" {
                    "Submit".into()
                } else if control == "reset" {
                    "Reset".into()
                } else {
                    "Button".into()
                };
                let font = FontSpec {
                    size: 13.33,
                    weight: 400,
                    italic: false,
                    family: "sans-serif".into(),
                };
                let width = font.measure(&label);
                commands.push(PaintCommand::DrawText {
                    x: box_node.x + box_node.width / 2.0 - width / 2.0,
                    y: box_node.y + box_node.height / 2.0 + 4.5,
                    text: label,
                    font,
                    color,
                    underline: false,
                    line_through: false,
                });
                return;
            }
            if control == "hidden" {
                return;
            }
            let shown = if !r.value.is_empty() {
                r.value.clone()
            } else {
                String::new()
            };
            if !shown.is_empty() {
                draw_control_text(commands, box_node, &shown, color, false);
            } else if !r.placeholder.is_empty() {
                draw_control_text(commands, box_node, &r.placeholder, color, true);
            }
        }
        ReplacedKind::Textarea => {
            let current = text_color(&box_node.style);
            let color = if current.a > 0.0 {
                current
            } else {
                Rgba {
                    r: 26,
                    g: 26,
                    b: 30,
                    a: 1.0,
                }
            };
            if !r.value.is_empty() {
                draw_control_text(commands, box_node, &r.value, color, false);
            } else if !r.placeholder.is_empty() {
                draw_control_text(commands, box_node, &r.placeholder, color, true);
            }
        }
        ReplacedKind::Select => {
            let current = text_color(&box_node.style);
            let color = if current.a > 0.0 {
                current
            } else {
                Rgba {
                    r: 26,
                    g: 26,
                    b: 30,
                    a: 1.0,
                }
            };
            draw_control_text(commands, box_node, &r.value, color, false);
            commands.push(PaintCommand::DrawText {
                x: box_node.x + box_node.width - box_node.border.right - 14.0,
                y: box_node.y + box_node.height / 2.0 + 4.0,
                text: "\u{25be}".into(),
                font: FontSpec {
                    size: 10.0,
                    weight: 400,
                    italic: false,
                    family: "sans-serif".into(),
                },
                color: Rgba {
                    r: 90,
                    g: 94,
                    b: 104,
                    a: 1.0,
                },
                underline: false,
                line_through: false,
            });
        }
        ReplacedKind::Button => {}
    }
}

fn paint_box(commands: &mut Vec<PaintCommand>, boxes: &[BoxNode], id: BoxId) {
    let node = &boxes[id];
    let raw_opacity = node.style.get("opacity").trim().parse::<f64>().unwrap_or(1.0);
    if raw_opacity.is_finite() && raw_opacity < 1.0 {
        commands.push(PaintCommand::PushOpacity {
            opacity: raw_opacity.max(0.0),
        });
        paint_box_inner(commands, boxes, id);
        commands.push(PaintCommand::PopOpacity);
    } else {
        paint_box_inner(commands, boxes, id);
    }
}

fn paint_box_inner(commands: &mut Vec<PaintCommand>, boxes: &[BoxNode], id: BoxId) {
    let node = &boxes[id];
    let hidden = node.style.get("visibility") == "hidden";
    if matches!(node.box_type, BoxType::Block | BoxType::Atomic) && !hidden {
        paint_frame(commands, node.x, node.y, node.width, node.height, &node.style);
    }
    if let Some((index, marker_type)) = &node.list_item {
        let marker = list_marker_text(marker_type, *index);
        if !marker.is_empty() {
            let font = font_spec(&node.style);
            let color = text_color(&node.style);
            let w = font.measure(&marker);
            let x = node.x - w - 7.0;
            let baseline = node
                .lines
                .first()
                .map(|l| {
                    l.fragments
                        .first()
                        .map(|f| f.baseline)
                        .unwrap_or(l.y + font.size * 0.8)
                })
                .unwrap_or(node.y + node.border.top + node.padding.top + font.size * 0.8);
            commands.push(PaintCommand::DrawText {
                x,
                y: baseline,
                text: marker,
                font,
                color,
                underline: false,
                line_through: false,
            });
        }
    }
    let overflow_x = node.style.get("overflow-x").to_ascii_lowercase();
    let overflow_y = node.style.get("overflow-y").to_ascii_lowercase();
    let clips = matches!(node.box_type, BoxType::Block | BoxType::Inline)
        && (matches!(overflow_x.as_str(), "hidden" | "auto" | "scroll" | "clip")
            || matches!(overflow_y.as_str(), "hidden" | "auto" | "scroll" | "clip"))
        && node.width > 0.0
        && node.height > 0.0;
    if clips {
        commands.push(PaintCommand::Clip {
            x: node.x,
            y: node.y,
            w: node.width,
            h: node.height,
            radii: radii_of(&node.style, node.width.min(node.height)),
        });
    }
    if !hidden {
        for line in &node.lines {
            for f in &line.fragments {
                if f.style.get("visibility") == "hidden" {
                    continue;
                }
                let color = text_color(&f.style);
                let decoration_color = {
                    let current = color;
                    parse_color(&f.style.get("text-decoration-color"), Some(current), "light")
                        .unwrap_or(color)
                };
                let thickness = (f.font.size / 14.0).max(1.0);
                if f.underline {
                    let uy = f.baseline + (f.font.size * 0.09).max(1.5);
                    commands.push(PaintCommand::FillRect {
                        x: f.x,
                        y: uy,
                        w: f.width,
                        h: thickness,
                        color: decoration_color,
                        radii: None,
                    });
                }
                if f.line_through {
                    let ty = f.baseline - f.font.size * 0.3;
                    commands.push(PaintCommand::FillRect {
                        x: f.x,
                        y: ty,
                        w: f.width,
                        h: thickness,
                        color: decoration_color,
                        radii: None,
                    });
                }
                commands.push(PaintCommand::DrawText {
                    x: f.x,
                    y: f.baseline,
                    text: f.text.clone(),
                    font: f.font.clone(),
                    color,
                    underline: false,
                    line_through: false,
                });
            }
        }
    }
    if node.box_type == BoxType::Atomic && !hidden {
        paint_replaced(commands, node);
    }
    let children: Vec<BoxId> = node
        .children
        .iter()
        .copied()
        .filter(|cid| {
            let c = &boxes[*cid];
            c.position != PositionMode::Absolute && c.position != PositionMode::Fixed
        })
        .collect();
    for child in children {
        let c = &boxes[child];
        match c.box_type {
            BoxType::Block | BoxType::Atomic => paint_box(commands, boxes, child),
            BoxType::Inline => paint_inline_children(commands, boxes, child),
            BoxType::Text | BoxType::Break => {}
        }
    }
    if clips {
        commands.push(PaintCommand::Restore);
    }
}

fn paint_inline_children(commands: &mut Vec<PaintCommand>, boxes: &[BoxNode], id: BoxId) {
    let children = boxes[id].children.clone();
    for child in children {
        let c = &boxes[child];
        match c.box_type {
            BoxType::Block | BoxType::Atomic => paint_box(commands, boxes, child),
            BoxType::Inline => paint_inline_children(commands, boxes, child),
            BoxType::Text | BoxType::Break => {}
        }
    }
}

fn list_marker_text(marker_type: &str, index: usize) -> String {
    match marker_type {
        "none" => String::new(),
        "disc" => "\u{2022}".into(),
        "circle" => "\u{25e6}".into(),
        "square" => "\u{25aa}".into(),
        "decimal" | "decimal-leading-zero" => {
            if marker_type == "decimal-leading-zero" && index < 10 {
                format!("0{index}.")
            } else {
                format!("{index}.")
            }
        }
        "lower-alpha" | "lower-latin" => {
            let c = (b'a' + ((index.saturating_sub(1) % 26) as u8)) as char;
            format!("{c}.")
        }
        "upper-alpha" | "upper-latin" => {
            let c = (b'A' + ((index.saturating_sub(1) % 26) as u8)) as char;
            format!("{c}.")
        }
        _ => "\u{2022}".into(),
    }
}

fn body_background(layout: &LayoutResult) -> Rgba {
    let root = &layout.boxes[layout.root];
    let root_bg = style_color(&root.style, "background-color");
    if !is_transparent(root_bg) {
        return root_bg;
    }
    fn find_body(boxes: &[BoxNode], id: BoxId) -> Option<Rgba> {
        for child in &boxes[id].children {
            let c = &boxes[*child];
            if c.tag == "body" {
                let bg = style_color(&c.style, "background-color");
                if !is_transparent(bg) {
                    return Some(bg);
                }
            }
            if c.box_type == BoxType::Block {
                if let Some(found) = find_body(boxes, *child) {
                    return Some(found);
                }
            }
        }
        None
    }
    find_body(&layout.boxes, layout.root).unwrap_or(WHITE)
}

pub fn paint_layout(layout: &LayoutResult, options: &PaintOptions) -> Vec<PaintCommand> {
    let mut commands = Vec::new();
    let bg = body_background(layout);
    commands.push(PaintCommand::FillRect {
        x: 0.0,
        y: 0.0,
        w: layout.viewport_width,
        h: layout.content_height.max(layout.viewport_height),
        color: bg,
        radii: None,
    });
    paint_box(&mut commands, &layout.boxes, layout.root);
    let mut positioned = layout.positioned.clone();
    positioned.sort_by_key(|id| layout.boxes[*id].z_index.unwrap_or(0));
    for id in positioned {
        let node = &layout.boxes[id];
        if node.position == PositionMode::Fixed {
            commands.push(PaintCommand::PushTransform {
                dx: 0.0,
                dy: options.scroll_y,
            });
            paint_box(&mut commands, &layout.boxes, id);
            commands.push(PaintCommand::PopTransform);
        } else {
            paint_box(&mut commands, &layout.boxes, id);
        }
    }
    commands
}

pub fn count_commands(commands: &[PaintCommand]) -> usize {
    commands.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use quadton_css::{compute_style_tree, StyleOptions};
    use quadton_html::parse_html;
    use quadton_layout::{layout_document, LayoutOptions};

    fn render(html: &str) -> Vec<PaintCommand> {
        let doc = parse_html(html);
        let styles = compute_style_tree(&doc, &StyleOptions::new(800.0, 600.0));
        let layout = layout_document(
            &doc,
            &styles,
            &LayoutOptions {
                viewport_width: 800.0,
                viewport_height: 600.0,
            },
        )
        .unwrap();
        paint_layout(&layout, &PaintOptions::default())
    }

    fn fills(commands: &[PaintCommand]) -> Vec<(f64, f64, f64, f64, Rgba, Option<Radii>)> {
        commands
            .iter()
            .filter_map(|c| match c {
                PaintCommand::FillRect {
                    x,
                    y,
                    w,
                    h,
                    color,
                    radii,
                } => Some((*x, *y, *w, *h, *color, *radii)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn paints_viewport_background_and_box_borders() {
        let cmds = render(
            "<body style=\"margin:0;background:#f5f5f7\"><div style=\"width:100px;height:50px;background:#5ac8fa;border:2px solid #000\"></div></body>",
        );
        let f = fills(&cmds);
        assert!(f[0].4.r == 245 && f[0].4.g == 245 && f[0].4.b == 247);
        assert!(f
            .iter()
            .any(|x| x.4.r == 90 && x.4.g == 200 && x.4.b == 250 && x.2 == 104.0 && x.3 == 54.0));
        assert!(f
            .iter()
            .any(|x| x.3 == 2.0 && x.4.r == 0 && x.4.g == 0 && x.4.b == 0));
    }

    #[test]
    fn parses_gradients_and_shadows() {
        let cmds = render(
            "<body style=\"margin:0\"><div style=\"width:100px;height:40px;background-image:linear-gradient(90deg,#ff0000,#0000ff);box-shadow:0 2px 0 rgba(0,0,0,.2)\"></div></body>",
        );
        assert!(cmds
            .iter()
            .any(|c| matches!(c, PaintCommand::LinearGradient { stops, .. } if stops.len() == 2)));
        assert!(fills(&cmds).iter().any(|x| x.4.a < 0.5));
    }

    #[test]
    fn emits_opacity_and_clip_and_text_commands() {
        let cmds = render(
            "<body style=\"margin:0;color:#123456\"><div style=\"width:120px;height:40px;opacity:.5;overflow:hidden\"><p style=\"margin:0;text-decoration:underline\">Hello</p></div></body>",
        );
        assert!(cmds.iter().any(|c| matches!(c, PaintCommand::PushOpacity { .. })));
        assert!(cmds.iter().any(|c| matches!(c, PaintCommand::Clip { .. })));
        assert!(cmds
            .iter()
            .any(|c| matches!(c, PaintCommand::DrawText { text, .. } if text == "Hello")));
        assert!(cmds.iter().any(|c| matches!(c, PaintCommand::Restore)));
    }

    #[test]
    fn paints_positioned_boxes_after_normal_flow() {
        let cmds = render(
            "<body style=\"margin:0\"><div><span>Flow text</span><div style=\"position:absolute;top:10px;left:10px;width:20px;height:20px;background:#ff0000\"></div></div></body>",
        );
        let red_index = cmds.iter().position(|c| matches!(c, PaintCommand::FillRect { color, .. } if color.r == 255 && color.g == 0 && color.b == 0)).unwrap();
        let text_index = cmds
            .iter()
            .position(|c| matches!(c, PaintCommand::DrawText { text, .. } if text == "Flow"))
            .unwrap();
        assert!(red_index > text_index);
    }
}
