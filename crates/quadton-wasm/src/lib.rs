//! WebAssembly ABI for the Quadton engine. The module uses a plain C ABI
//! so no wasm-bindgen toolchain is required; the Web Worker calls these exports.

use std::sync::Mutex;

use quadton_css::{compute_style_tree, StyleOptions};
use quadton_html::parse_html;
use quadton_layout::{layout_document, LayoutOptions};
use quadton_paint::{paint_layout, PaintOptions};
use quadton_render::{rasterize, RenderOptions};

struct EngineOutput {
    pixels: Vec<u8>,
    width: u32,
    height: u32,
    content_height: f64,
    command_count: usize,
}

static OUTPUT: Mutex<Option<EngineOutput>> = Mutex::new(None);

pub struct RenderResult {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub content_height: f64,
    pub command_count: usize,
}

/// Render an HTML document with optional extra author CSS to RGBA pixels.
pub fn render_document(
    html: &str,
    extra_css: &str,
    width: u32,
    height: u32,
    scroll_y: f64,
) -> Option<RenderResult> {
    let width = width.clamp(1, 4096);
    let height = height.clamp(1, 4096);
    let doc = parse_html(html);
    let mut options = StyleOptions::new(width as f64, height as f64);
    if !extra_css.trim().is_empty() {
        options.extra_css.push(extra_css.to_string());
    }
    let styles = compute_style_tree(&doc, &options);
    let layout = layout_document(
        &doc,
        &styles,
        &LayoutOptions {
            viewport_width: width as f64,
            viewport_height: height as f64,
        },
    )?;
    let content_height = layout.content_height.max(height as f64);
    let commands = paint_layout(
        &layout,
        &PaintOptions {
            scroll_y: scroll_y.max(0.0),
        },
    );
    let command_count = commands.len();
    let canvas = rasterize(
        &commands,
        width,
        height,
        RenderOptions {
            scroll_y: scroll_y.max(0.0),
        },
    );
    Some(RenderResult {
        pixels: canvas.into_pixels(),
        width,
        height,
        content_height,
        command_count,
    })
}

/// Allocate a buffer inside the wasm linear memory for JS to write into.
///
/// # Safety
/// The returned pointer must be released with `qt_free(ptr, size)` using the same size.
#[no_mangle]
pub extern "C" fn qt_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    let mut buf = Vec::<u8>::with_capacity(size);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// Free a buffer allocated by `qt_alloc`.
///
/// # Safety
/// `ptr` and `size` must come from an earlier `qt_alloc(size)` call.
#[no_mangle]
pub unsafe extern "C" fn qt_free(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    drop(Vec::from_raw_parts(ptr, 0, size));
}

/// Render a page. Returns 0 on success, -1 on layout failure.
///
/// # Safety
/// `html_ptr`/`html_len` and `css_ptr`/`css_len` must point to valid UTF-8 buffers.
#[no_mangle]
pub unsafe extern "C" fn qt_render(
    html_ptr: *const u8,
    html_len: usize,
    css_ptr: *const u8,
    css_len: usize,
    width: u32,
    height: u32,
    scroll_y: f64,
) -> i32 {
    let html_bytes = if html_ptr.is_null() || html_len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(html_ptr, html_len)
    };
    let css_bytes = if css_ptr.is_null() || css_len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(css_ptr, css_len)
    };
    let html = String::from_utf8_lossy(html_bytes);
    let css = String::from_utf8_lossy(css_bytes);
    let Some(result) = render_document(&html, &css, width, height, scroll_y) else {
        return -1;
    };
    if let Ok(mut guard) = OUTPUT.lock() {
        *guard = Some(EngineOutput {
            pixels: result.pixels,
            width: result.width,
            height: result.height,
            content_height: result.content_height,
            command_count: result.command_count,
        });
        0
    } else {
        -1
    }
}

#[no_mangle]
pub extern "C" fn qt_pixel_ptr() -> *const u8 {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.pixels.as_ptr()))
        .unwrap_or(std::ptr::null())
}

#[no_mangle]
pub extern "C" fn qt_pixel_len() -> usize {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.pixels.len()))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn qt_width() -> u32 {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.width))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn qt_height() -> u32 {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.height))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn qt_content_height() -> f64 {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.content_height))
        .unwrap_or(0.0)
}

#[no_mangle]
pub extern "C" fn qt_command_count() -> u32 {
    OUTPUT
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|o| o.command_count as u32))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_html_through_the_public_entry() {
        let result = render_document(
            "<body style=\"margin:0;background:#f5f5f7\"><h1 style=\"margin:10px;color:#1d1d1f\">Hello</h1><div style=\"margin:10px;width:100px;height:30px;background:#0a84ff;border-radius:8px\"></div></body>",
            "h1 { color: #d70015; }",
            300,
            160,
            0.0,
        )
        .unwrap();
        assert_eq!(result.width, 300);
        assert_eq!(result.height, 160);
        assert_eq!(result.pixels.len(), 300 * 160 * 4);
        assert!(result.command_count > 3);
        assert!(result.content_height >= 160.0);
    }

    #[test]
    fn c_abi_round_trip() {
        let html = b"<body style=\"margin:0\"><div style=\"width:20px;height:20px;background:#00ff00\"></div></body>";
        let css = b"";
        let rc = unsafe { qt_render(html.as_ptr(), html.len(), css.as_ptr(), 0, 40, 30, 0.0) };
        assert_eq!(rc, 0);
        assert_eq!(qt_width(), 40);
        assert_eq!(qt_height(), 30);
        assert_eq!(qt_pixel_len(), 40 * 30 * 4);
        assert!(qt_content_height() >= 30.0);
        assert!(qt_command_count() >= 1);
        let ptr = qt_pixel_ptr();
        assert!(!ptr.is_null());
        let pixels = unsafe { std::slice::from_raw_parts(ptr, qt_pixel_len()) };
        let i = (5 * 40 + 5) * 4;
        assert_eq!(&pixels[i..i + 4], &[0, 255, 0, 255]);
        let buf = qt_alloc(16);
        assert!(!buf.is_null());
        unsafe {
            std::ptr::write_bytes(buf, 7, 16);
            assert_eq!(*buf, 7);
            qt_free(buf, 16);
        }
    }

    #[test]
    fn scroll_changes_rendered_content() {
        let html = "<body style=\"margin:0\"><div style=\"height:200px;background:#ff0000\"></div><div style=\"height:200px;background:#0000ff\"></div></body>";
        let top = render_document(html, "", 50, 50, 0.0).unwrap();
        let bottom = render_document(html, "", 50, 50, 210.0).unwrap();
        let i = (10 * 50 + 10) * 4;
        assert_eq!(&top.pixels[i..i + 3], &[255, 0, 0]);
        assert_eq!(&bottom.pixels[i..i + 3], &[0, 0, 255]);
    }
}
