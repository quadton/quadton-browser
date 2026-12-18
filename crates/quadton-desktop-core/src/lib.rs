//! Desktop browser core without any GUI dependency.
//! Network loads use the Rust privacy policy and fetch client; rendering uses the
//! native Rust engine; settings, history and bookmarks live in SQLite.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use quadton_engine::{find_matches, render_document, RenderOptions};
use quadton_html::parse_html;
use quadton_net::{FetchOutcome, Fetcher};
use quadton_privacy::{error_message, validate_target_url, ProxyLimits, DEFAULT_LIMITS};
pub use quadton_store::{BookmarkEntry, HistoryEntry, Settings, SettingsPatch};
use quadton_store::{Store, StoreError};
use serde::{Deserialize, Serialize};
use url::Url;

const MAX_DIMENSION: u32 = 4096;
const MAX_STYLESHEETS: usize = 8;

#[derive(Debug, Clone)]
pub struct DesktopError {
    pub code: String,
    pub message: String,
}

impl DesktopError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for DesktopError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for DesktopError {}

impl From<StoreError> for DesktopError {
    fn from(value: StoreError) -> Self {
        match value {
            StoreError::Validation(message) => DesktopError::new("bad_request", message),
            StoreError::Sqlite(err) => {
                DesktopError::new("storage", format!("The local SQLite store failed: {err}"))
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRectInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub content_height: f64,
    pub command_count: usize,
    pub elapsed_ms: f64,
    pub links: Vec<LinkRectInfo>,
    pub find_count: usize,
    pub find_index: Option<usize>,
    pub scroll_y: f64,
    pub private_tab: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub engine: String,
    pub networking: String,
    pub storage: String,
}

struct LoadedPage {
    tab_id: String,
    url: String,
    title: String,
    html: String,
    css: String,
    private_tab: bool,
    width: u32,
    height: u32,
    scroll_y: f64,
    content_height: f64,
    find_query: String,
    find_index: Option<usize>,
    pixels: Vec<u8>,
    links: Vec<LinkRectInfo>,
    command_count: usize,
    elapsed_ms: f64,
}

impl LoadedPage {
    fn fallback_title(url: &str) -> String {
        Url::parse(url)
            .ok()
            .and_then(|parsed| parsed.host_str().map(str::to_string))
            .filter(|host| !host.is_empty())
            .unwrap_or_else(|| url.to_string())
    }

    fn info(&self) -> PageInfo {
        PageInfo {
            tab_id: self.tab_id.clone(),
            url: self.url.clone(),
            title: self.title.clone(),
            width: self.width,
            height: self.height,
            content_height: self.content_height,
            command_count: self.command_count,
            elapsed_ms: self.elapsed_ms,
            links: self.links.clone(),
            find_count: 0,
            find_index: self.find_index,
            scroll_y: self.scroll_y,
            private_tab: self.private_tab,
        }
    }

    fn render(&mut self) -> Result<PageInfo, DesktopError> {
        self.width = self.width.clamp(1, MAX_DIMENSION);
        self.height = self.height.clamp(1, MAX_DIMENSION);
        let max_scroll = (self.content_height - self.height as f64).max(0.0);
        self.scroll_y = if self.scroll_y.is_finite() {
            self.scroll_y.clamp(0.0, max_scroll)
        } else {
            0.0
        };
        let query = self.find_query.trim().to_string();
        let options = RenderOptions {
            extra_css: self.css.clone(),
            width: self.width,
            height: self.height,
            scroll_y: self.scroll_y,
            find_query: if query.is_empty() { None } else { Some(query) },
            active_match: self.find_index,
        };
        let started = Instant::now();
        let output = render_document(&self.html, &options).ok_or_else(|| {
            DesktopError::new("render_error", "The Rust engine could not lay out this document.")
        })?;
        self.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        self.width = output.width;
        self.height = output.height;
        self.content_height = output.content_height;
        if !output.title.trim().is_empty() {
            self.title = output.title;
        } else if self.title.trim().is_empty() {
            self.title = Self::fallback_title(&self.url);
        }
        let find_count = output.find_count;
        self.pixels = output.pixels;
        let base = Url::parse(&self.url).ok();
        self.links = output
            .links
            .into_iter()
            .filter_map(|link| {
                let resolved = match base.as_ref() {
                    Some(base) => base
                        .join(&link.href)
                        .map(|url| url.to_string())
                        .unwrap_or_else(|_| link.href.clone()),
                    None => link.href.clone(),
                };
                let lower = resolved.to_ascii_lowercase();
                if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                    return None;
                }
                Some(LinkRectInfo {
                    x: link.x,
                    y: link.y,
                    width: link.width,
                    height: link.height,
                    href: resolved,
                })
            })
            .collect();
        self.command_count = output.command_count;
        self.find_index = output.find_index;
        let mut info = self.info();
        info.find_count = find_count;
        Ok(info)
    }
}

pub struct DesktopCore {
    store: Mutex<Store>,
    pages: Mutex<HashMap<String, LoadedPage>>,
    fetcher: Arc<dyn Fetcher>,
    limits: ProxyLimits,
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

fn plain_text_document(text: &str) -> String {
    format!(
        "<!doctype html><html><head><title>Text page</title><style>\
         body{{margin:0;padding:18px;background:#ffffff;color:#1d1d1f;}}\
         pre{{margin:0;white-space:pre-wrap;font-family:monospace;font-size:14px;line-height:1.45;}}\
         </style></head><body><pre>{}</pre></body></html>",
        escape_html(text)
    )
}

pub fn extract_stylesheet_urls(html: &str, base_url: &str) -> Vec<String> {
    let doc = parse_html(html);
    let mut base = Url::parse(base_url).ok();
    for element in doc.elements(doc.root()) {
        if doc.tag_name(element) == Some("base") {
            if let (Some(current), Some(href)) = (base.as_ref(), doc.get_attr(element, "href")) {
                if let Ok(joined) = current.join(href.trim()) {
                    base = Some(joined);
                }
            }
            break;
        }
    }
    let mut urls = Vec::new();
    for element in doc.elements(doc.root()) {
        if doc.tag_name(element) != Some("link") {
            continue;
        }
        let rel = doc.get_attr(element, "rel").unwrap_or("");
        if !rel
            .split_whitespace()
            .any(|part| part.eq_ignore_ascii_case("stylesheet"))
        {
            continue;
        }
        if doc.has_attr(element, "disabled") {
            continue;
        }
        let href = doc.get_attr(element, "href").unwrap_or("").trim();
        if href.is_empty()
            || href.starts_with("data:")
            || href.to_ascii_lowercase().starts_with("javascript:")
        {
            continue;
        }
        let resolved = match base.as_ref() {
            Some(current) => current
                .join(href)
                .map(|url| url.to_string())
                .unwrap_or_else(|_| href.to_string()),
            None => href.to_string(),
        };
        let lower = resolved.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            continue;
        }
        if !urls.contains(&resolved) {
            urls.push(resolved);
        }
        if urls.len() >= MAX_STYLESHEETS {
            break;
        }
    }
    urls
}

impl DesktopCore {
    pub fn new(store: Store, fetcher: Arc<dyn Fetcher>) -> Self {
        Self::with_limits(store, fetcher, DEFAULT_LIMITS)
    }

    pub fn with_limits(store: Store, fetcher: Arc<dyn Fetcher>, limits: ProxyLimits) -> Self {
        Self {
            store: Mutex::new(store),
            pages: Mutex::new(HashMap::new()),
            fetcher,
            limits,
        }
    }

    fn lock_store(&self) -> Result<MutexGuard<'_, Store>, DesktopError> {
        self.store
            .lock()
            .map_err(|_| DesktopError::new("storage", "The local store is busy."))
    }

    fn lock_pages(&self) -> Result<MutexGuard<'_, HashMap<String, LoadedPage>>, DesktopError> {
        self.pages
            .lock()
            .map_err(|_| DesktopError::new("engine", "The page session is busy."))
    }

    pub fn app_info(&self) -> AppInfo {
        AppInfo {
            name: "Quadton Browser".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            engine: "quadton-engine (Rust native)".into(),
            networking: "quadton-net + quadton-privacy (Rust)".into(),
            storage: "SQLite local store (quadton-store)".into(),
        }
    }

    async fn fetch_ok(&self, url: &str) -> Result<(Vec<u8>, String, String), DesktopError> {
        match self.fetcher.fetch(url.to_string(), self.limits).await {
            FetchOutcome::Ok {
                status,
                content_type,
                body,
                final_url,
                ..
            } => {
                if status >= 400 {
                    return Err(DesktopError::new(
                        "upstream_error",
                        format!("The site returned HTTP {status}."),
                    ));
                }
                let resolved = if final_url.trim().is_empty() {
                    url.to_string()
                } else {
                    final_url
                };
                Ok((body, content_type, resolved))
            }
            FetchOutcome::Fail { code, message } => Err(DesktopError::new(code.as_str(), message)),
        }
    }

    async fn fetch_styles(&self, urls: &[String]) -> String {
        let mut parts = Vec::new();
        for url in urls {
            if let FetchOutcome::Ok {
                status,
                content_type,
                body,
                ..
            } = self.fetcher.fetch(url.clone(), self.limits).await
            {
                if status < 400 {
                    let lower = content_type.to_ascii_lowercase();
                    let textual =
                        lower.contains("text/css") || lower.starts_with("text/") || lower.is_empty();
                    if textual {
                        parts.push(String::from_utf8_lossy(&body).into_owned());
                    }
                }
            }
        }
        parts.join("\n")
    }

    pub async fn load_page(
        &self,
        tab_id: &str,
        raw_url: &str,
        width: u32,
        height: u32,
        private_tab: bool,
    ) -> Result<PageInfo, DesktopError> {
        let tab_id = tab_id.trim();
        if tab_id.is_empty() {
            return Err(DesktopError::new("bad_request", "The tab identifier is missing."));
        }
        let check = validate_target_url(Some(raw_url), &self.limits)
            .map_err(|code| DesktopError::new(code.as_str(), error_message(code)))?;
        let (body, content_type, final_url) = self.fetch_ok(&check.href).await?;
        let base_type = content_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let raw_text = String::from_utf8_lossy(&body).into_owned();
        let (html, extract_css) = if base_type == "text/html" || base_type == "application/xhtml+xml" {
            (raw_text, true)
        } else if base_type == "text/plain" {
            (plain_text_document(&raw_text), false)
        } else {
            return Err(DesktopError::new(
                "unsupported_type",
                format!("The desktop shell supports HTML pages in this milestone (got {base_type})."),
            ));
        };
        let css = if extract_css {
            let styles = extract_stylesheet_urls(&html, &final_url);
            self.fetch_styles(&styles).await
        } else {
            String::new()
        };
        let mut page = LoadedPage {
            tab_id: tab_id.to_string(),
            title: LoadedPage::fallback_title(&final_url),
            url: final_url,
            html,
            css,
            private_tab,
            width: width.clamp(1, MAX_DIMENSION),
            height: height.clamp(1, MAX_DIMENSION),
            scroll_y: 0.0,
            content_height: 0.0,
            find_query: String::new(),
            find_index: None,
            pixels: Vec::new(),
            links: Vec::new(),
            command_count: 0,
            elapsed_ms: 0.0,
        };
        let info = page.render()?;
        if !private_tab {
            if let Ok(store) = self.lock_store() {
                if let Ok(settings) = store.settings() {
                    if settings.save_history {
                        let _ = store.add_history(&page.url, &page.title, now_millis());
                    }
                }
            }
        }
        self.lock_pages()?.insert(tab_id.to_string(), page);
        Ok(info)
    }

    pub fn scroll_page(
        &self,
        tab_id: &str,
        width: u32,
        height: u32,
        scroll_y: f64,
    ) -> Result<PageInfo, DesktopError> {
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        page.width = width.clamp(1, MAX_DIMENSION);
        page.height = height.clamp(1, MAX_DIMENSION);
        page.scroll_y = scroll_y;
        page.render()
    }

    pub fn find_in_page(
        &self,
        tab_id: &str,
        query: &str,
        direction: i32,
        width: u32,
        height: u32,
    ) -> Result<PageInfo, DesktopError> {
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        page.width = width.clamp(1, MAX_DIMENSION);
        page.height = height.clamp(1, MAX_DIMENSION);
        let trimmed = query.trim().to_string();
        if trimmed.is_empty() {
            page.find_query.clear();
            page.find_index = None;
            return page.render();
        }
        let matches = find_matches(&page.html, &page.css, page.width, page.height, &trimmed);
        if matches.is_empty() {
            page.find_query = trimmed;
            page.find_index = None;
            return page.render();
        }
        let count = matches.len();
        let current = if page.find_query == trimmed {
            page.find_index
        } else {
            None
        };
        let index = if direction == 0 {
            0
        } else if let Some(cur) = current {
            (cur as i64 + direction as i64).rem_euclid(count as i64) as usize
        } else if direction < 0 {
            count - 1
        } else {
            0
        };
        page.find_query = trimmed;
        page.find_index = Some(index);
        let active_y = matches[index].y;
        let height_f64 = page.height as f64;
        let max_scroll = (page.content_height - height_f64).max(0.0);
        if active_y < page.scroll_y + 24.0 || active_y > page.scroll_y + height_f64 - 48.0 {
            page.scroll_y = (active_y - height_f64 * 0.35).clamp(0.0, max_scroll);
        }
        let mut info = page.render()?;
        // render() computes the engine match count from the same query; guarantee it.
        if info.find_count == 0 {
            info.find_count = count;
        }
        Ok(info)
    }

    pub fn frame(&self, tab_id: &str) -> Result<Vec<u8>, DesktopError> {
        let pages = self.lock_pages()?;
        let page = pages
            .get(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        if page.pixels.is_empty() {
            return Err(DesktopError::new(
                "no_frame",
                "The page has not been painted yet.",
            ));
        }
        Ok(page.pixels.clone())
    }

    pub fn close_tab(&self, tab_id: &str) {
        if let Ok(mut pages) = self.pages.lock() {
            pages.remove(tab_id);
        }
    }

    pub fn history_list(&self, query: &str, limit: usize) -> Result<Vec<HistoryEntry>, DesktopError> {
        Ok(self.lock_store()?.list_history(query, limit)?)
    }

    pub fn history_delete(&self, id: i64) -> Result<bool, DesktopError> {
        Ok(self.lock_store()?.delete_history(id)?)
    }

    pub fn history_clear(&self) -> Result<usize, DesktopError> {
        Ok(self.lock_store()?.clear_history()?)
    }

    pub fn bookmarks_list(&self, query: &str) -> Result<Vec<BookmarkEntry>, DesktopError> {
        Ok(self.lock_store()?.list_bookmarks(query)?)
    }

    pub fn bookmark_add(&self, url: &str, title: &str) -> Result<BookmarkEntry, DesktopError> {
        Ok(self.lock_store()?.add_bookmark(url, title, now_millis())?)
    }

    pub fn bookmark_remove(&self, id: i64) -> Result<bool, DesktopError> {
        Ok(self.lock_store()?.remove_bookmark(id)?)
    }

    pub fn settings(&self) -> Result<Settings, DesktopError> {
        Ok(self.lock_store()?.settings()?)
    }

    pub fn update_settings(&self, patch: SettingsPatch) -> Result<Settings, DesktopError> {
        Ok(self.lock_store()?.update_settings(patch)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quadton_contracts::ProxyErrorCode;
    use std::future::Future;
    use std::pin::Pin;

    struct FakeFetcher {
        responses: Mutex<HashMap<String, FetchOutcome>>,
        calls: Mutex<Vec<String>>,
    }

    impl FakeFetcher {
        fn new(responses: Vec<(&str, &str, &str)>) -> Self {
            let mut map = HashMap::new();
            for (url, content_type, body) in responses {
                map.insert(
                    url.to_string(),
                    FetchOutcome::Ok {
                        status: 200,
                        content_type: content_type.to_string(),
                        body: body.as_bytes().to_vec(),
                        final_url: url.to_string(),
                        headers: Default::default(),
                    },
                );
            }
            Self {
                responses: Mutex::new(map),
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Fetcher for FakeFetcher {
        fn fetch<'a>(
            &'a self,
            url: String,
            _limits: ProxyLimits,
        ) -> Pin<Box<dyn Future<Output = FetchOutcome> + Send + 'a>> {
            let result = {
                self.calls.lock().unwrap().push(url.clone());
                self.responses
                    .lock()
                    .unwrap()
                    .get(&url)
                    .cloned()
                    .unwrap_or_else(|| FetchOutcome::fail(ProxyErrorCode::DnsError))
            };
            Box::pin(async move { result })
        }
    }

    fn test_core(responses: Vec<(&str, &str, &str)>) -> (DesktopCore, Arc<FakeFetcher>) {
        let store = Store::open_in_memory().unwrap();
        let fake = Arc::new(FakeFetcher::new(responses));
        let fetcher: Arc<dyn Fetcher> = fake.clone();
        (DesktopCore::new(store, fetcher), fake)
    }

    const PAGE_HTML: &str = "<html><head><title>  Test Page </title><link rel=\"stylesheet\" href=\"/site.css\"></head><body style=\"margin:0\"><h1>Hello Quadton</h1><p><a href=\"/next\">Next page</a></p><p>Needle one and needle two</p><div style=\"height:900px;background:#eeeeee\"></div><p>Needle at the bottom</p></body></html>";

    #[tokio::test]
    async fn loads_page_with_css_links_and_records_history() {
        let (core, fake) = test_core(vec![
            ("https://example.com/", "text/html; charset=utf-8", PAGE_HTML),
            (
                "https://example.com/site.css",
                "text/css",
                "body { background: #fafafa; }",
            ),
        ]);
        let info = core
            .load_page("tab-1", "https://example.com/", 400, 300, false)
            .await
            .unwrap();
        assert_eq!(info.title, "Test Page");
        assert_eq!(info.url, "https://example.com/");
        assert_eq!(info.width, 400);
        assert_eq!(info.height, 300);
        assert!(info.content_height > 900.0);
        assert!(info.command_count > 3);
        assert_eq!(info.find_count, 0);
        assert_eq!(info.find_index, None);
        assert_eq!(info.scroll_y, 0.0);
        assert_eq!(info.links.len(), 1);
        assert_eq!(info.links[0].href, "https://example.com/next");
        assert!(info.links[0].width > 0.0 && info.links[0].height > 0.0);
        let frame = core.frame("tab-1").unwrap();
        assert_eq!(frame.len(), 400 * 300 * 4);
        let calls = fake.calls();
        assert_eq!(
            calls,
            vec![
                "https://example.com/".to_string(),
                "https://example.com/site.css".to_string()
            ]
        );
        let history = core.history_list("", 10).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].url, "https://example.com/");
        assert_eq!(history[0].title, "Test Page");
    }

    #[tokio::test]
    async fn private_tabs_and_disabled_history_do_not_write_history() {
        let (core, _) = test_core(vec![
            (
                "https://example.com/",
                "text/html",
                "<html><head><title>Private test</title></head><body><p>Hello</p></body></html>",
            ),
            (
                "https://debian.org/",
                "text/html",
                "<html><head><title>Debian</title></head><body><p>Hello</p></body></html>",
            ),
        ]);
        core.load_page("private-tab", "https://example.com/", 320, 200, true)
            .await
            .unwrap();
        assert!(core.history_list("", 20).unwrap().is_empty());

        core.update_settings(SettingsPatch {
            save_history: Some(false),
            ..SettingsPatch::default()
        })
        .unwrap();
        core.load_page("normal-tab", "https://debian.org/", 320, 200, false)
            .await
            .unwrap();
        assert!(core.history_list("", 20).unwrap().is_empty());

        core.update_settings(SettingsPatch {
            save_history: Some(true),
            ..SettingsPatch::default()
        })
        .unwrap();
        core.load_page("normal-tab", "https://debian.org/", 320, 200, false)
            .await
            .unwrap();
        assert_eq!(core.history_list("", 20).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn scroll_and_resize_reuse_cached_page_without_new_fetches() {
        let (core, fake) = test_core(vec![
            ("https://example.com/", "text/html", PAGE_HTML),
            (
                "https://example.com/site.css",
                "text/css",
                "body { background: #ffffff; }",
            ),
        ]);
        let first = core
            .load_page("tab", "https://example.com/", 400, 300, false)
            .await
            .unwrap();
        let top_frame = core.frame("tab").unwrap();
        let calls_after_load = fake.calls().len();
        let scrolled = core.scroll_page("tab", 400, 300, 500.0).unwrap();
        assert_eq!(scrolled.scroll_y, 500.0);
        assert_eq!(fake.calls().len(), calls_after_load);
        let bottom_frame = core.frame("tab").unwrap();
        assert_ne!(top_frame, bottom_frame);
        let clamped = core.scroll_page("tab", 400, 300, 999_999.0).unwrap();
        assert!(clamped.scroll_y <= (first.content_height - 300.0).max(0.0) + 0.01);
        let resized = core.scroll_page("tab", 500, 320, clamped.scroll_y).unwrap();
        assert_eq!(resized.width, 500);
        assert_eq!(resized.height, 320);
        assert_eq!(core.frame("tab").unwrap().len(), 500 * 320 * 4);
    }

    #[tokio::test]
    async fn find_cycles_matches_highlights_and_scrolls_to_active() {
        let (core, _) = test_core(vec![
            ("https://example.com/", "text/html", PAGE_HTML),
            ("https://example.com/site.css", "text/css", ""),
        ]);
        core.load_page("tab", "https://example.com/", 400, 300, false)
            .await
            .unwrap();
        let plain = core.frame("tab").unwrap();
        let fresh = core.find_in_page("tab", "needle", 0, 400, 300).unwrap();
        assert_eq!(fresh.find_count, 3);
        assert_eq!(fresh.find_index, Some(0));
        let highlighted = core.frame("tab").unwrap();
        assert_ne!(plain, highlighted);
        let next = core.find_in_page("tab", "needle", 1, 400, 300).unwrap();
        assert_eq!(next.find_index, Some(1));
        let prev = core.find_in_page("tab", "needle", -1, 400, 300).unwrap();
        assert_eq!(prev.find_index, Some(0));
        let wrapped = core.find_in_page("tab", "needle", -1, 400, 300).unwrap();
        assert_eq!(wrapped.find_index, Some(2));
        assert!(
            wrapped.scroll_y > 0.0,
            "active match at the bottom should scroll into view"
        );
        let none = core.find_in_page("tab", "does-not-exist", 0, 400, 300).unwrap();
        assert_eq!(none.find_count, 0);
        assert_eq!(none.find_index, None);
        let cleared = core.find_in_page("tab", "", 0, 400, 300).unwrap();
        assert_eq!(cleared.find_count, 0);
        assert_eq!(cleared.find_index, None);
    }

    #[tokio::test]
    async fn rejects_private_and_unsupported_targets_without_fetching() {
        let (core, fake) = test_core(vec![(
            "https://example.com/file.pdf",
            "application/pdf",
            "%PDF-1.7",
        )]);
        let blocked = core
            .load_page("tab", "http://127.0.0.1/", 320, 200, false)
            .await
            .unwrap_err();
        assert_eq!(blocked.code, "blocked_private");
        assert!(fake.calls().is_empty());
        let bad = core
            .load_page("tab", "ftp://example.com/", 320, 200, false)
            .await
            .unwrap_err();
        assert_eq!(bad.code, "blocked_scheme");
        let unsupported = core
            .load_page("tab", "https://example.com/file.pdf", 320, 200, false)
            .await
            .unwrap_err();
        assert_eq!(unsupported.code, "unsupported_type");
        let missing = core
            .load_page("tab", "https://missing.example/", 320, 200, false)
            .await
            .unwrap_err();
        assert_eq!(missing.code, "dns_error");
        assert!(core.frame("tab").is_err());
    }

    #[tokio::test]
    async fn plain_text_pages_and_store_commands_work() {
        let (core, _) = test_core(vec![(
            "https://example.com/note.txt",
            "text/plain",
            "Hello <desktop> & friends",
        )]);
        let info = core
            .load_page("tab", "https://example.com/note.txt", 360, 200, false)
            .await
            .unwrap();
        assert_eq!(info.title, "Text page");
        assert_eq!(core.frame("tab").unwrap().len(), 360 * 200 * 4);

        let bookmark = core.bookmark_add("https://example.com/", "Example").unwrap();
        assert_eq!(core.bookmarks_list("exa").unwrap().len(), 1);
        assert!(core.bookmark_remove(bookmark.id).unwrap());
        assert!(core.bookmarks_list("").unwrap().is_empty());

        let updated = core
            .update_settings(SettingsPatch {
                theme: Some("dark".into()),
                homepage: Some("https://example.com/".into()),
                save_history: Some(true),
            })
            .unwrap();
        assert_eq!(updated.theme, "dark");
        assert_eq!(core.settings().unwrap().homepage, "https://example.com/");
        assert_eq!(core.app_info().engine, "quadton-engine (Rust native)");

        core.history_clear().unwrap();
        assert!(core.history_list("", 10).unwrap().is_empty());
        core.close_tab("tab");
        assert!(core.frame("tab").is_err());
    }
}
