//! WebAssembly ABI for the Quadton engine. The module uses a plain C ABI
//! so no wasm-bindgen toolchain is required; the Web Worker calls these exports.
//! Rendering itself runs in `quadton-engine`, shared with the native desktop shell.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Mutex;

use quadton_engine::{
    element_at, render_document as render_engine, render_document_node, RenderOptions, RenderResult,
};
use quadton_scripts::{FetchDelivery, ScriptLimits, ScriptOptions, ScriptSession, SessionStatus};
use serde::Deserialize;

struct EngineOutput {
    pixels: Vec<u8>,
    width: u32,
    height: u32,
    content_height: f64,
    command_count: usize,
}

static OUTPUT: Mutex<Option<EngineOutput>> = Mutex::new(None);
static SESSION_STATUS: Mutex<String> = Mutex::new(String::new());

#[derive(Deserialize)]
struct ExternalScript {
    url: String,
    code: String,
}

struct WasmSession {
    session: ScriptSession,
    css: String,
    width: u32,
    height: u32,
    scroll_y: f64,
}

thread_local! {
    static SESSION: RefCell<Option<WasmSession>> = const { RefCell::new(None) };
}

fn session_with<R>(f: impl FnOnce(&mut WasmSession) -> R) -> Option<R> {
    SESSION.with(|cell| cell.borrow_mut().as_mut().map(f))
}

fn store_output(result: RenderResult) {
    if let Ok(mut guard) = OUTPUT.lock() {
        *guard = Some(EngineOutput {
            pixels: result.pixels,
            width: result.width,
            height: result.height,
            content_height: result.content_height,
            command_count: result.command_count,
        });
    }
}

fn store_status(status: &SessionStatus) {
    if let Ok(mut guard) = SESSION_STATUS.lock() {
        *guard = serde_json::to_string(status).unwrap_or_else(|_| "{}".to_string());
    }
}

fn refresh_session_status(ws: &mut WasmSession) {
    let status = ws.session.take_status();
    store_status(&status);
}

fn render_session(session: &ScriptSession, css: &str, width: u32, height: u32, scroll_y: f64) -> bool {
    let doc = session.document();
    let Some(result) = render_document_node(
        &doc,
        &RenderOptions {
            extra_css: css.to_string(),
            width,
            height,
            scroll_y,
            find_query: None,
            active_match: None,
        },
    ) else {
        return false;
    };
    store_output(result);
    true
}

fn read_utf8<'a>(ptr: *const u8, len: usize) -> &'a str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(bytes).unwrap_or("")
}

fn input_string(ptr: *const u8, len: usize) -> String {
    if ptr.is_null() || len == 0 {
        return String::new();
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    String::from_utf8_lossy(bytes).into_owned()
}

/// Render an HTML document with optional extra author CSS to RGBA pixels.
pub fn render_document(
    html: &str,
    extra_css: &str,
    width: u32,
    height: u32,
    scroll_y: f64,
) -> Option<RenderResult> {
    render_engine(
        html,
        &RenderOptions {
            extra_css: extra_css.to_string(),
            width,
            height,
            scroll_y,
            find_query: None,
            active_match: None,
        },
    )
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
    store_output(result);
    0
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

/// Open a scripted page session. `scripts_json` is an array of
/// `{"url": "...", "code": "..."}` external scripts already fetched through
/// the privacy proxy. Returns 0 on success, -1 on failure.
///
/// # Safety
/// All pointer/length pairs must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_open(
    html_ptr: *const u8,
    html_len: usize,
    base_ptr: *const u8,
    base_len: usize,
    scripts_ptr: *const u8,
    scripts_len: usize,
    width: u32,
    height: u32,
    scroll_y: f64,
    now_ms: f64,
) -> i32 {
    let html = read_utf8(html_ptr, html_len);
    let base = read_utf8(base_ptr, base_len);
    let scripts_text = read_utf8(scripts_ptr, scripts_len);
    let mut external = HashMap::new();
    if !scripts_text.trim().is_empty() {
        if let Ok(list) = serde_json::from_str::<Vec<ExternalScript>>(scripts_text) {
            for item in list {
                external.insert(item.url, item.code);
            }
        }
    }
    let options = ScriptOptions {
        base_url: base.to_string(),
        now_ms: if now_ms.is_finite() && now_ms > 0.0 {
            now_ms as u64
        } else {
            0
        },
        limits: ScriptLimits::default(),
    };
    let session = match ScriptSession::new(html, &options, external) {
        Ok(session) => session,
        Err(error) => {
            store_status(&SessionStatus {
                dirty: false,
                stopped: Some(error.message.clone()),
                errors: vec![error],
                ..SessionStatus::default()
            });
            return -1;
        }
    };
    let mut ws = WasmSession {
        session,
        css: String::new(),
        width,
        height,
        scroll_y,
    };
    if !render_session(&ws.session, "", width, height, scroll_y) {
        return -1;
    }
    refresh_session_status(&mut ws);
    SESSION.with(|cell| {
        *cell.borrow_mut() = Some(ws);
    });
    0
}

/// Re-render the current scripted document (scroll, resize, find-free paint).
///
/// # Safety
/// `css_ptr`/`css_len` must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_render(
    css_ptr: *const u8,
    css_len: usize,
    width: u32,
    height: u32,
    scroll_y: f64,
) -> i32 {
    let css = input_string(css_ptr, css_len);
    let rendered = session_with(|ws| {
        ws.css = css.clone();
        ws.width = width;
        ws.height = height;
        ws.scroll_y = scroll_y;
        render_session(&ws.session, &ws.css, width, height, scroll_y)
    });
    if rendered == Some(true) {
        0
    } else {
        -1
    }
}

/// Run timers and promise jobs up to `now_ms`. Status JSON reports `dirty`.
#[no_mangle]
pub extern "C" fn qt_session_tick(now_ms: f64) -> i32 {
    let now = if now_ms.is_finite() && now_ms > 0.0 {
        now_ms as u64
    } else {
        0
    };
    match session_with(|ws| {
        ws.session.tick(now);
        refresh_session_status(ws);
    }) {
        Some(()) => 0,
        None => -1,
    }
}

/// Click the element under viewport point (x, y), with scroll offset.
#[no_mangle]
pub extern "C" fn qt_session_click(x: f64, y: f64, scroll_y: f64) -> i32 {
    let result = session_with(|ws| {
        let doc = ws.session.document();
        let options = RenderOptions {
            extra_css: ws.css.clone(),
            width: ws.width,
            height: ws.height,
            scroll_y: ws.scroll_y,
            find_query: None,
            active_match: None,
        };
        let page_y = if y.is_finite() { y + scroll_y } else { y };
        let hit = if x.is_finite() && y.is_finite() {
            element_at(&doc, &options, x, page_y)
        } else {
            None
        };
        if let Some(node) = hit {
            ws.session.click_node(node);
            refresh_session_status(ws);
            Some(0)
        } else {
            refresh_session_status(ws);
            Some(0)
        }
    });
    result.flatten().unwrap_or(-1)
}

/// Append typed text to the focused input and dispatch an `input` event.
///
/// # Safety
/// `text_ptr`/`text_len` must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_input_text(text_ptr: *const u8, text_len: usize) -> i32 {
    let text = input_string(text_ptr, text_len);
    match session_with(|ws| {
        ws.session.insert_text(&text);
        refresh_session_status(ws);
    }) {
        Some(()) => 0,
        None => -1,
    }
}

/// Set the value of an input by element id and dispatch `input`.
///
/// # Safety
/// Pointers/lengths must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_input_id(
    id_ptr: *const u8,
    id_len: usize,
    value_ptr: *const u8,
    value_len: usize,
) -> i32 {
    let id = input_string(id_ptr, id_len);
    let value = input_string(value_ptr, value_len);
    session_with(|ws| {
        let doc = ws.session.document();
        let Some(node) = doc.get_element_by_id(&id) else {
            refresh_session_status(ws);
            return -1;
        };
        ws.session.set_input_value(node, &value);
        refresh_session_status(ws);
        0
    })
    .unwrap_or(-1)
}

/// Click an element by id (tests and debugging helper).
///
/// # Safety
/// `id_ptr`/`id_len` must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_click_id(id_ptr: *const u8, id_len: usize) -> i32 {
    let id = input_string(id_ptr, id_len);
    session_with(|ws| {
        let doc = ws.session.document();
        let Some(node) = doc.get_element_by_id(&id) else {
            refresh_session_status(ws);
            return -1;
        };
        ws.session.click_node(node);
        refresh_session_status(ws);
        0
    })
    .unwrap_or(-1)
}

/// Deliver a proxied script fetch response.
///
/// # Safety
/// `body_ptr`/`body_len` and `error_ptr`/`error_len` must point to valid UTF-8 memory.
#[no_mangle]
pub unsafe extern "C" fn qt_session_deliver_fetch(
    id: u32,
    ok: i32,
    status: u32,
    body_ptr: *const u8,
    body_len: usize,
    error_ptr: *const u8,
    error_len: usize,
) -> i32 {
    let body = input_string(body_ptr, body_len);
    let error_text = input_string(error_ptr, error_len);
    let delivery = if ok != 0 {
        FetchDelivery {
            status: status as u16,
            body,
            error: None,
        }
    } else {
        FetchDelivery {
            status: 0,
            body: String::new(),
            error: Some(if error_text.trim().is_empty() {
                "The request failed.".to_string()
            } else {
                error_text
            }),
        }
    };
    match session_with(|ws| {
        ws.session.deliver_fetch(id, delivery);
        refresh_session_status(ws);
    }) {
        Some(()) => 0,
        None => -1,
    }
}

#[no_mangle]
pub extern "C" fn qt_session_status_ptr() -> *const u8 {
    SESSION_STATUS
        .lock()
        .ok()
        .map(|guard| guard.as_ptr())
        .unwrap_or(std::ptr::null())
}

#[no_mangle]
pub extern "C" fn qt_session_status_len() -> usize {
    SESSION_STATUS.lock().ok().map(|guard| guard.len()).unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn qt_session_close() {
    SESSION.with(|cell| {
        *cell.borrow_mut() = None;
    });
    if let Ok(mut guard) = SESSION_STATUS.lock() {
        guard.clear();
    }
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
    fn quickjs_session_abi_runs_login_handler() {
        let html = r#"<body style="margin:0;background:#ffffff"><input id="email" style="display:block;width:120px;height:24px;border:0"><button id="b" disabled style="display:block;width:120px;height:40px;border:0;background-color:#cccccc">Go</button><p id="out"></p><script>
          var b = document.getElementById('b');
          document.getElementById('email').addEventListener('input', function (e) {
            b.disabled = e.target.value.indexOf('@') < 0;
            b.style.backgroundColor = b.disabled ? '#cccccc' : '#0b5fff';
            document.getElementById('out').textContent = e.target.value;
          });
          b.addEventListener('click', function () {
            document.getElementById('out').textContent = 'signed in';
          });
          fetch('http://127.0.0.1/private').then(function () {
            document.getElementById('out').textContent = 'unexpected';
          }).catch(function () {});
        </script></body>"#;
        let html = html.as_bytes();
        let base = b"https://example.com/login";
        let scripts = b"[]";
        let rc = unsafe {
            qt_session_open(
                html.as_ptr(),
                html.len(),
                base.as_ptr(),
                base.len(),
                scripts.as_ptr(),
                scripts.len(),
                160,
                120,
                0.0,
                1_700_000_000_000.0,
            )
        };
        assert_eq!(rc, 0, "session open failed");
        let status_json = || -> serde_json::Value {
            let ptr = qt_session_status_ptr();
            let len = qt_session_status_len();
            let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
            serde_json::from_slice(bytes).unwrap_or(serde_json::Value::Null)
        };
        let status = status_json();
        assert_eq!(status["errors"].as_array().map(|a| a.len()), Some(0));
        assert_eq!(
            status["pendingFetches"].as_array().map(|a| a.len()),
            Some(0),
            "private fetch must never be queued"
        );
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let ptr = qt_pixel_ptr();
            let pixels = unsafe { std::slice::from_raw_parts(ptr, qt_pixel_len()) };
            let i = (y * qt_width() as usize + x) * 4;
            [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
        };
        let before = pixel(10, 34);
        assert_eq!(&before[..3], &[204, 204, 204]);

        let id = b"email";
        let value = b"ada@example.com";
        let rc = unsafe { qt_session_input_id(id.as_ptr(), id.len(), value.as_ptr(), value.len()) };
        assert_eq!(rc, 0);
        let status = status_json();
        assert_eq!(status["dirty"], true);
        assert_eq!(status["errors"].as_array().map(|a| a.len()), Some(0));
        assert_eq!(
            unsafe { qt_session_render(std::ptr::null(), 0, 160, 120, 0.0) },
            0
        );
        let after = pixel(10, 34);
        assert_eq!(&after[..3], &[11, 95, 255]);

        let id = b"b";
        let rc = unsafe { qt_session_click_id(id.as_ptr(), id.len()) };
        assert_eq!(rc, 0);
        assert_eq!(status_json()["dirty"], true);
        qt_session_close();
        assert_eq!(qt_session_status_len(), 0);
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
