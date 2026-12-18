//! Software rasterizer: draws paint commands into a straight RGBA8 buffer.
//! It uses no platform graphics APIs, so native and wasm builds produce the same pixels.

use quadton_css::Rgba;
use quadton_paint::{GradientStop, PaintCommand, Radii};
use quadton_text::{glyph, BASE_SIZE};

#[derive(Debug, Clone, Copy, Default)]
pub struct RenderOptions {
    pub scroll_y: f64,
}

#[derive(Debug, Clone)]
struct Clip {
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    radii: Option<(Radii, f64, f64, f64, f64)>,
}

pub struct Canvas {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    scroll_y: f64,
    dx: f64,
    dy: f64,
    opacity: f64,
    opacity_stack: Vec<f64>,
    transform_stack: Vec<(f64, f64)>,
    clip_stack: Vec<Clip>,
    commands_drawn: usize,
}

fn clamp01(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}

fn round_rect_coverage(px: f64, py: f64, x: f64, y: f64, w: f64, h: f64, radii: Radii) -> f64 {
    if w <= 0.0 || h <= 0.0 {
        return 0.0;
    }
    let cx = x + w / 2.0;
    let cy = y + h / 2.0;
    let hx = w / 2.0;
    let hy = h / 2.0;
    // Use corner-specific radius by quadrant.
    let r = if px < cx && py < cy {
        radii[0]
    } else if px >= cx && py < cy {
        radii[1]
    } else if px >= cx && py >= cy {
        radii[2]
    } else {
        radii[3]
    }
    .min(hx)
    .min(hy)
    .max(0.0);
    let ex = (px - cx).abs() - (hx - r);
    let ey = (py - cy).abs() - (hy - r);
    let dist = (ex.max(0.0).powi(2) + ey.max(0.0).powi(2)).sqrt() + ex.max(ey).min(0.0) - r;
    clamp01(0.5 - dist)
}

fn rect_overlap(px: f64, py: f64, x: f64, y: f64, w: f64, h: f64) -> f64 {
    let ox = ((px + 1.0).min(x + w) - px.max(x)).max(0.0);
    let oy = ((py + 1.0).min(y + h) - py.max(y)).max(0.0);
    ox * oy
}

fn rect_coverage(px: f64, py: f64, x: f64, y: f64, w: f64, h: f64, radii: Option<Radii>) -> f64 {
    match radii {
        None => rect_overlap(px, py, x, y, w, h),
        Some(r) => round_rect_coverage(px + 0.5, py + 0.5, x, y, w, h, r),
    }
}

impl Canvas {
    pub fn new(width: u32, height: u32, options: RenderOptions) -> Self {
        let len = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        Self {
            width,
            height,
            pixels: vec![255u8; len],
            scroll_y: options.scroll_y,
            dx: 0.0,
            dy: 0.0,
            opacity: 1.0,
            opacity_stack: Vec::new(),
            transform_stack: Vec::new(),
            clip_stack: Vec::new(),
            commands_drawn: 0,
        }
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    pub fn into_pixels(self) -> Vec<u8> {
        self.pixels
    }

    pub fn commands_drawn(&self) -> usize {
        self.commands_drawn
    }

    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let i = ((y * self.width + x) as usize) * 4;
        Some([
            self.pixels[i],
            self.pixels[i + 1],
            self.pixels[i + 2],
            self.pixels[i + 3],
        ])
    }

    fn current_clip(&self) -> Clip {
        self.clip_stack.last().cloned().unwrap_or(Clip {
            x0: 0.0,
            y0: self.scroll_y,
            x1: self.width as f64,
            y1: self.scroll_y + self.height as f64,
            radii: None,
        })
    }

    fn blend(&mut self, px: i32, py: i32, color: Rgba, coverage: f64) {
        if px < 0 || py < 0 || px >= self.width as i32 || py >= self.height as i32 {
            return;
        }
        let clip = self.current_clip();
        let cx = px as f64 + 0.5;
        let cy = py as f64 + 0.5 + self.scroll_y;
        if cx < clip.x0 || cx > clip.x1 || cy < clip.y0 || cy > clip.y1 {
            return;
        }
        let mut cov = coverage;
        if let Some((radii, x, y, w, h)) = clip.radii {
            cov *= round_rect_coverage(cx, cy, x, y, w, h, radii);
        }
        let sa = clamp01(color.a) * self.opacity * cov;
        if sa <= 0.0 {
            return;
        }
        let idx = ((py as u32 * self.width + px as u32) as usize) * 4;
        let da = self.pixels[idx + 3] as f64 / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 0.0 {
            return;
        }
        let sr = color.r as f64 / 255.0;
        let sg = color.g as f64 / 255.0;
        let sb = color.b as f64 / 255.0;
        for (k, s) in [(0usize, sr), (1, sg), (2, sb)] {
            let d = self.pixels[idx + k] as f64 / 255.0;
            let out = (s * sa + d * da * (1.0 - sa)) / out_a;
            self.pixels[idx + k] = (clamp01(out) * 255.0 + 0.5) as u8;
        }
        self.pixels[idx + 3] = (clamp01(out_a) * 255.0 + 0.5) as u8;
    }

    fn fill_rect_impl(
        &mut self,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        radii: Option<Radii>,
        mut color_at: impl FnMut(f64, f64) -> Rgba,
    ) {
        if w <= 0.0 || h <= 0.0 || !x.is_finite() || !y.is_finite() {
            return;
        }
        let page_x = x + self.dx;
        let page_y = y + self.dy;
        let clip = self.current_clip();
        let min_x = (page_x.max(clip.x0)).floor() as i32;
        let max_x = ((page_x + w).min(clip.x1)).ceil() as i32;
        let min_y = (page_y.max(clip.y0)).floor() as i32;
        let max_y = ((page_y + h).min(clip.y1)).ceil() as i32;
        let sy = self.scroll_y;
        for py in min_y..max_y {
            for px in min_x..max_x {
                let fx = px as f64;
                let fy = py as f64;
                let cov = rect_coverage(fx, fy, page_x, page_y, w, h, radii);
                if cov <= 0.0 {
                    continue;
                }
                // Raster coordinates are screen coordinates.
                let screen_x = px;
                let screen_y = (fy - sy) as i32;
                let color = color_at((fx + 0.5 - page_x) / w, (fy + 0.5 - page_y) / h);
                self.blend(screen_x, screen_y, color, cov);
            }
        }
    }

    fn sample_stops(stops: &[GradientStop], t: f64) -> Rgba {
        if stops.is_empty() {
            return Rgba {
                r: 0,
                g: 0,
                b: 0,
                a: 0.0,
            };
        }
        let t = t.clamp(0.0, 1.0);
        if t <= stops[0].offset {
            return stops[0].color;
        }
        for win in stops.windows(2) {
            let a = &win[0];
            let b = &win[1];
            if t <= b.offset {
                let span = (b.offset - a.offset).max(1e-6);
                let k = ((t - a.offset) / span).clamp(0.0, 1.0);
                return Rgba {
                    r: (a.color.r as f64 + (b.color.r as f64 - a.color.r as f64) * k).round() as u8,
                    g: (a.color.g as f64 + (b.color.g as f64 - a.color.g as f64) * k).round() as u8,
                    b: (a.color.b as f64 + (b.color.b as f64 - a.color.b as f64) * k).round() as u8,
                    a: a.color.a + (b.color.a - a.color.a) * k,
                };
            }
        }
        stops[stops.len() - 1].color
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_glyph(
        &mut self,
        ch: char,
        x: f64,
        baseline: f64,
        size: f64,
        bold: bool,
        italic: bool,
        color: Rgba,
    ) {
        let g = glyph(ch);
        if g.height == 0 || g.width == 0 {
            return;
        }
        let scale = size / BASE_SIZE;
        if scale <= 0.0 {
            return;
        }
        let gx0 = x + self.dx + g.left as f64 * scale;
        let gy0 = baseline + self.dy + g.top as f64 * scale;
        let gw = g.width as f64 * scale;
        let gh = g.height as f64 * scale;
        let clip = self.current_clip();
        let min_x = (gx0.max(clip.x0)).floor() as i32 - 1;
        let max_x = ((gx0 + gw).min(clip.x1)).ceil() as i32 + 1;
        let min_y = (gy0.max(clip.y0)).floor() as i32 - 1;
        let max_y = ((gy0 + gh).min(clip.y1)).ceil() as i32 + 1;
        let bold_extra = if bold { (size * 0.035).max(0.4) } else { 0.0 };
        for py in min_y..max_y {
            for px in min_x..max_x {
                let mut hits = 0.0;
                for sub_y in 0..3 {
                    for sub_x in 0..3 {
                        let fx = px as f64 + (sub_x as f64 + 0.5) / 3.0;
                        let fy = py as f64 + (sub_y as f64 + 0.5) / 3.0;
                        let rel_y = fy - (baseline + self.dy);
                        let slant_dx = if italic { -rel_y * 0.18 } else { 0.0 };
                        let mut checked = false;
                        let bold_steps = if bold_extra > 0.0 { 1 } else { 0 };
                        for k in 0..=bold_steps {
                            let xx = fx - gx0 - slant_dx - (k as f64) * bold_extra;
                            let yy = fy - gy0;
                            let u = xx / scale;
                            let v = yy / scale;
                            if u >= 0.0 && v >= 0.0 {
                                let iu = u.floor() as usize;
                                let iv = v.floor() as usize;
                                if iu < g.width as usize && iv < g.height as usize {
                                    let row = g.rows.get(iv).copied().unwrap_or(0);
                                    let bit = if iu < 32 { (row >> iu) & 1 } else { 0 };
                                    if bit != 0 {
                                        checked = true;
                                        break;
                                    }
                                }
                            }
                        }
                        if checked {
                            hits += 1.0;
                        }
                    }
                }
                let cov = hits / 9.0;
                if cov > 0.0 {
                    let screen_y = (py as f64 - self.scroll_y) as i32;
                    self.blend(px, screen_y, color, cov);
                }
            }
        }
    }

    pub fn execute(&mut self, commands: &[PaintCommand]) {
        for cmd in commands {
            self.commands_drawn += 1;
            match cmd {
                PaintCommand::FillRect {
                    x,
                    y,
                    w,
                    h,
                    color,
                    radii,
                } => {
                    let c = *color;
                    self.fill_rect_impl(*x, *y, *w, *h, *radii, |_, _| c);
                }
                PaintCommand::LinearGradient {
                    x,
                    y,
                    w,
                    h,
                    angle,
                    stops,
                    radii,
                } => {
                    let rad = angle.to_radians();
                    let vx = rad.sin();
                    let vy = -rad.cos();
                    let len = ((w * vx).abs() + (h * vy).abs()).max(1e-6);
                    let cx = x + w / 2.0;
                    let cy = y + h / 2.0;
                    self.fill_rect_impl(*x, *y, *w, *h, *radii, |u, v| {
                        let px = x + u * w;
                        let py = y + v * h;
                        let t = ((px - cx) * vx + (py - cy) * vy) / len + 0.5;
                        Self::sample_stops(stops, t)
                    });
                }
                PaintCommand::PushOpacity { opacity } => {
                    self.opacity_stack.push(self.opacity);
                    self.opacity *= clamp01(*opacity);
                }
                PaintCommand::PopOpacity => {
                    if let Some(prev) = self.opacity_stack.pop() {
                        self.opacity = prev;
                    }
                }
                PaintCommand::PushTransform { dx, dy } => {
                    self.transform_stack.push((self.dx, self.dy));
                    self.dx += *dx;
                    self.dy += *dy;
                }
                PaintCommand::PopTransform => {
                    if let Some((dx, dy)) = self.transform_stack.pop() {
                        self.dx = dx;
                        self.dy = dy;
                    }
                }
                PaintCommand::Clip { x, y, w, h, radii } => {
                    let px = x + self.dx;
                    let py = y + self.dy;
                    let prev = self.current_clip();
                    let x0 = px.max(prev.x0);
                    let y0 = py.max(prev.y0);
                    let x1 = (px + w).min(prev.x1);
                    let y1 = (py + h).min(prev.y1);
                    if x1 < px || y1 < py {
                        self.clip_stack.push(Clip {
                            x0: 1.0,
                            y0: 1.0,
                            x1: 0.0,
                            y1: 0.0,
                            radii: None,
                        });
                    } else {
                        let rounded = radii.map(|r| (r, px, py, *w, *h));
                        let radius_override = match (prev.radii, rounded) {
                            (None, r) => r,
                            (Some(p), Some(_)) => Some(p),
                            (Some(p), None) => Some(p),
                        };
                        self.clip_stack.push(Clip {
                            x0,
                            y0,
                            x1,
                            y1,
                            radii: radius_override
                                .filter(|_| x0 == px && y0 == py && x1 == px + w && y1 == py + h),
                        });
                    }
                }
                PaintCommand::Restore => {
                    self.clip_stack.pop();
                }
                PaintCommand::DrawText {
                    x,
                    y,
                    text,
                    font,
                    color,
                    ..
                } => {
                    let mut pen_x = *x;
                    let bold = font.weight >= 600;
                    for ch in text.chars() {
                        if !ch.is_whitespace() {
                            self.draw_glyph(ch, pen_x, *y, font.size, bold, font.italic, *color);
                        }
                        pen_x += quadton_text::advance(ch, font.size, bold);
                    }
                }
            }
        }
    }
}

pub fn rasterize(commands: &[PaintCommand], width: u32, height: u32, options: RenderOptions) -> Canvas {
    let mut canvas = Canvas::new(width, height, options);
    canvas.execute(commands);
    canvas
}

#[cfg(test)]
mod tests {
    use super::*;
    use quadton_css::{compute_style_tree, StyleOptions};
    use quadton_html::parse_html;
    use quadton_layout::{layout_document, LayoutOptions};
    use quadton_paint::{paint_layout, PaintOptions};

    fn render(html: &str, width: u32, height: u32, scroll_y: f64) -> Canvas {
        let doc = parse_html(html);
        let styles = compute_style_tree(&doc, &StyleOptions::new(width as f64, height as f64));
        let layout = layout_document(
            &doc,
            &styles,
            &LayoutOptions {
                viewport_width: width as f64,
                viewport_height: height as f64,
            },
        )
        .unwrap();
        let cmds = paint_layout(&layout, &PaintOptions { scroll_y });
        rasterize(&cmds, width, height, RenderOptions { scroll_y })
    }

    #[test]
    fn fills_a_solid_rectangle() {
        let c = render(
            "<body style=\"margin:0;background:#ffffff\"><div style=\"width:80px;height:40px;background:#ff0000\"></div></body>",
            100,
            60,
            0.0,
        );
        assert_eq!(c.pixel(10, 10), Some([255, 0, 0, 255]));
        assert_eq!(c.pixel(95, 50), Some([255, 255, 255, 255]));
    }

    #[test]
    fn antialiases_rounded_corners() {
        let c = render(
            "<body style=\"margin:0\"><div style=\"width:80px;height:80px;border-radius:40px;background:#0000ff\"></div></body>",
            100,
            100,
            0.0,
        );
        let corner = c.pixel(1, 1).unwrap();
        assert!(corner[2] > 200 || corner[0] == 255);
        assert_eq!(c.pixel(40, 40), Some([0, 0, 255, 255]));
        assert_eq!(c.pixel(0, 0), Some([255, 255, 255, 255]));
    }

    #[test]
    fn blends_gradients_horizontally() {
        let c = render(
            "<body style=\"margin:0\"><div style=\"width:100px;height:20px;background-image:linear-gradient(90deg,#ff0000,#0000ff)\"></div></body>",
            100,
            30,
            0.0,
        );
        let left = c.pixel(2, 10).unwrap();
        let right = c.pixel(97, 10).unwrap();
        assert!(left[0] > 200 && left[2] < 40);
        assert!(right[2] > 200 && right[0] < 40);
    }

    #[test]
    fn clip_restrict_draws_and_opacity_blends() {
        let c = render(
            "<body style=\"margin:0\"><div style=\"width:40px;height:40px;overflow:hidden\"><div style=\"width:80px;height:40px;background:#ff0000\"></div></div><div style=\"width:40px;height:40px;background:#000000;opacity:.5\"></div></body>",
            100,
            60,
            0.0,
        );
        assert_eq!(c.pixel(70, 20), Some([255, 255, 255, 255]));
        let blended = c.pixel(10, 50).unwrap();
        assert!(blended[0] > 100 && blended[0] < 160);
    }

    #[test]
    fn draws_glyph_pixels_in_text_color() {
        let c = render(
            "<body style=\"margin:0;color:#ff0000;font-size:32px\"><div>Hello</div></body>",
            120,
            60,
            0.0,
        );
        let mut red = 0;
        for y in 0..50 {
            for x in 0..120 {
                if let Some(p) = c.pixel(x, y) {
                    if p[0] > 200 && p[1] < 120 && p[2] < 120 {
                        red += 1;
                    }
                }
            }
        }
        assert!(red > 20, "expected red glyph pixels, got {red}");
    }

    #[test]
    fn fixed_boxes_stay_put_when_scrolled() {
        let c = render(
            "<body style=\"margin:0\"><div style=\"height:200px;background:#eeeeee\"></div><div style=\"position:fixed;top:0;left:0;width:30px;height:30px;background:#00ff00\"></div></body>",
            60,
            42,
            120.0,
        );
        assert_eq!(c.pixel(10, 10), Some([0, 255, 0, 255]));
    }

    #[test]
    fn wasm_abi_rasterizes_a_page() {
        let c = render(
            "<body style=\"margin:0;background:#f5f5f7\"><h1 style=\"margin:8px;color:#1d1d1f\">Quadton</h1><p style=\"margin:8px\">Rust engine pixels.</p></body>",
            320,
            180,
            0.0,
        );
        assert_eq!(c.pixels().len(), 320 * 180 * 4);
        let dark = c
            .pixels()
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| p[0] < 100)
            .count();
        assert!(dark > 80);
    }
}
