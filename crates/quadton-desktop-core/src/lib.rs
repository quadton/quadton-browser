//! Desktop browser core without any GUI dependency.
//! Network loads use the Rust privacy policy and fetch client; rendering uses the
//! native Rust engine; settings, history and bookmarks live in SQLite.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use quadton_engine::{element_at, find_matches_in_document, render_document_node, RenderOptions};
use quadton_html::dom::Document;
use quadton_html::parse_html;
use quadton_net::{FetchOutcome, Fetcher};
use quadton_privacy::{error_message, validate_target_url, ProxyLimits, DEFAULT_LIMITS};
use quadton_scripts::{plan_external_scripts, FetchDelivery, ScriptLimits, ScriptOptions, ScriptSession};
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
    pub script_errors: Vec<String>,
    pub script_stopped: Option<String>,
    pub render_count: u64,
    pub input_focused: bool,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionFetchResult {
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

struct LoadedPage {
    tab_id: String,
    url: String,
    title: String,
    doc: Document,
    script: Option<ScriptSession>,
    script_errors: Vec<String>,
    script_stopped: Option<String>,
    css: String,
    extension_css: String,
    private_tab: bool,
    width: u32,
    height: u32,
    scroll_y: f64,
    content_height: f64,
    find_query: String,
    find_count: usize,
    find_index: Option<usize>,
    pixels: Vec<u8>,
    links: Vec<LinkRectInfo>,
    command_count: usize,
    elapsed_ms: f64,
    render_count: u64,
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
            find_count: self.find_count,
            find_index: self.find_index,
            scroll_y: self.scroll_y,
            private_tab: self.private_tab,
            script_errors: self.script_errors.clone(),
            script_stopped: self.script_stopped.clone(),
            render_count: self.render_count,
            input_focused: self.script.as_ref().and_then(|s| s.focused()).is_some(),
        }
    }

    fn sync_page_scripts(&mut self) -> bool {
        self.apply_script_changes()
    }

    fn apply_script_changes(&mut self) -> bool {
        let Some(session) = &self.script else {
            return false;
        };
        let dirty = session.take_dirty();
        if dirty {
            self.doc = session.document();
        }
        self.script_errors = session.errors().into_iter().map(|e| e.message).collect();
        self.script_stopped = session.stopped();
        dirty
    }

    fn combined_css(&self) -> String {
        if self.extension_css.trim().is_empty() {
            self.css.clone()
        } else if self.css.trim().is_empty() {
            self.extension_css.clone()
        } else {
            format!("{}\n{}", self.css, self.extension_css)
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
            extra_css: self.combined_css(),
            width: self.width,
            height: self.height,
            scroll_y: self.scroll_y,
            find_query: if query.is_empty() { None } else { Some(query) },
            active_match: self.find_index,
        };
        let started = Instant::now();
        let output = render_document_node(&self.doc, &options).ok_or_else(|| {
            DesktopError::new("render_error", "The Rust engine could not lay out this document.")
        })?;
        self.render_count = self.render_count.saturating_add(1);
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
        self.find_count = find_count;
        self.find_index = output.find_index;
        Ok(self.info())
    }
}

pub struct DesktopCore {
    store: Mutex<Store>,
    pages: Mutex<HashMap<String, LoadedPage>>,
    extension_css: Mutex<String>,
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
            extension_css: Mutex::new(String::new()),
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

    fn lock_extension_css(&self) -> Result<MutexGuard<'_, String>, DesktopError> {
        self.extension_css
            .lock()
            .map_err(|_| DesktopError::new("engine", "The extension styles are busy."))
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

    async fn fetch_script(&self, url: &str) -> Option<String> {
        match self.fetcher.fetch(url.to_string(), self.limits).await {
            FetchOutcome::Ok {
                status,
                content_type,
                body,
                ..
            } => {
                if status >= 400 || body.len() > ScriptLimits::default().max_script_bytes {
                    return None;
                }
                let lower = content_type.to_ascii_lowercase();
                let textual = lower.contains("javascript")
                    || lower.contains("ecmascript")
                    || lower.starts_with("text/")
                    || lower.is_empty();
                if textual {
                    Some(String::from_utf8_lossy(&body).into_owned())
                } else {
                    None
                }
            }
            FetchOutcome::Fail { .. } => None,
        }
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
        let limits = ScriptLimits::default();
        let plan = plan_external_scripts(&html, &final_url, &limits);
        let mut external_scripts = HashMap::new();
        for script_url in plan.external_urls {
            if let Some(code) = self.fetch_script(&script_url).await {
                external_scripts.insert(script_url, code);
            }
        }
        let mut script_errors: Vec<String> = Vec::new();
        let session = match ScriptSession::new(
            &html,
            &ScriptOptions {
                base_url: final_url.clone(),
                now_ms: now_millis().max(0) as u64,
                limits,
            },
            external_scripts,
        ) {
            Ok(session) => Some(session),
            Err(err) => {
                script_errors.push(err.message);
                None
            }
        };
        let (doc, script_errors, script_stopped) = if let Some(session) = &session {
            let _ = session.take_dirty();
            (
                session.document(),
                session.errors().into_iter().map(|e| e.message).collect(),
                session.stopped(),
            )
        } else {
            (parse_html(&html), script_errors, None)
        };
        let extension_css = self.lock_extension_css()?.clone();
        let mut page = LoadedPage {
            tab_id: tab_id.to_string(),
            title: LoadedPage::fallback_title(&final_url),
            url: final_url,
            doc,
            script: session,
            script_errors,
            script_stopped,
            css,
            extension_css,
            private_tab,
            width: width.clamp(1, MAX_DIMENSION),
            height: height.clamp(1, MAX_DIMENSION),
            scroll_y: 0.0,
            content_height: 0.0,
            find_query: String::new(),
            find_count: 0,
            find_index: None,
            pixels: Vec::new(),
            links: Vec::new(),
            command_count: 0,
            elapsed_ms: 0.0,
            render_count: 0,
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

    /// Replace the CSS injected by enabled extensions on every loaded page.
    pub fn set_extension_css(&self, css: &str) -> Result<Vec<PageInfo>, DesktopError> {
        if css.len() > 64 * 1024 {
            return Err(DesktopError::new("bad_request", "Extension CSS is too large."));
        }
        let mut infos = Vec::new();
        {
            let mut guard = self.lock_extension_css()?;
            if *guard == css {
                let pages = self.lock_pages()?;
                return Ok(pages.values().map(LoadedPage::info).collect());
            }
            *guard = css.to_string();
        }
        let mut pages = self.lock_pages()?;
        for page in pages.values_mut() {
            page.extension_css = css.to_string();
            infos.push(page.render()?);
        }
        Ok(infos)
    }

    /// Fetch a text response for an extension through the same privacy checks
    /// and Rust fetcher that page loads use.
    pub async fn extension_fetch(&self, url: &str) -> Result<ExtensionFetchResult, DesktopError> {
        let check = validate_target_url(Some(url), &self.limits)
            .map_err(|code| DesktopError::new(code.as_str(), error_message(code)))?;
        match self.fetcher.fetch(check.href.clone(), self.limits).await {
            FetchOutcome::Ok {
                status,
                content_type,
                body,
                ..
            } => {
                if status >= 400 {
                    return Err(DesktopError::new(
                        "upstream_error",
                        format!("The site returned HTTP {status}."),
                    ));
                }
                if body.len() > 512 * 1024 {
                    return Err(DesktopError::new(
                        "too_large",
                        "The response is larger than the extension fetch limit.",
                    ));
                }
                let lower = content_type.to_ascii_lowercase();
                let textual = lower.contains("text/")
                    || lower.contains("json")
                    || lower.contains("xml")
                    || lower.contains("javascript")
                    || lower.contains("ecmascript")
                    || lower.is_empty();
                if !textual {
                    return Err(DesktopError::new(
                        "unsupported_type",
                        "Extensions can only read text responses.",
                    ));
                }
                Ok(ExtensionFetchResult {
                    status,
                    content_type,
                    body: String::from_utf8_lossy(&body).into_owned(),
                })
            }
            FetchOutcome::Fail { code, message } => Err(DesktopError::new(code.as_str(), message)),
        }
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
        let page_css = page.combined_css();
        let matches = find_matches_in_document(&page.doc, &page_css, page.width, page.height, &trimmed);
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

    pub fn tick_page(&self, tab_id: &str, now_ms: u64) -> Result<PageInfo, DesktopError> {
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        if let Some(session) = &page.script {
            session.tick(now_ms);
        }
        let dirty = page.sync_page_scripts();
        if dirty {
            page.render()
        } else {
            Ok(page.info())
        }
    }

    pub fn click_page(&self, tab_id: &str, x: f64, y: f64) -> Result<PageInfo, DesktopError> {
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        if page.script.is_some() && x.is_finite() && y.is_finite() {
            let options = RenderOptions {
                extra_css: page.combined_css(),
                width: page.width,
                height: page.height,
                scroll_y: page.scroll_y,
                find_query: None,
                active_match: None,
            };
            if let Some(node) = element_at(&page.doc, &options, x, y + page.scroll_y) {
                if let Some(session) = &page.script {
                    session.click_node(node);
                }
            }
        }
        let dirty = page.sync_page_scripts();
        if dirty {
            page.render()
        } else {
            Ok(page.info())
        }
    }

    pub fn insert_text_page(&self, tab_id: &str, text: &str) -> Result<PageInfo, DesktopError> {
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        if let Some(session) = &page.script {
            session.insert_text(text);
        }
        let dirty = page.sync_page_scripts();
        if dirty {
            page.render()
        } else {
            Ok(page.info())
        }
    }

    async fn fetch_for_scripts(&self, url: &str) -> FetchDelivery {
        match validate_target_url(Some(url), &self.limits) {
            Err(code) => FetchDelivery {
                error: Some(error_message(code).to_string()),
                ..FetchDelivery::default()
            },
            Ok(check) => match self.fetcher.fetch(check.href, self.limits).await {
                FetchOutcome::Ok { status, body, .. } => FetchDelivery {
                    status,
                    body: String::from_utf8_lossy(&body).into_owned(),
                    error: None,
                },
                FetchOutcome::Fail { message, .. } => FetchDelivery {
                    error: Some(message),
                    ..FetchDelivery::default()
                },
            },
        }
    }

    /// Fire due timers, deliver queued script fetches through the privacy
    /// fetcher, and repaint only when a script changed the DOM.
    pub async fn pump_page(&self, tab_id: &str) -> Result<PageInfo, DesktopError> {
        let requests = {
            let mut pages = self.lock_pages()?;
            let page = pages
                .get_mut(tab_id)
                .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
            let requests = if let Some(session) = &page.script {
                session.tick(now_millis().max(0) as u64);
                session.take_fetch_requests()
            } else {
                Vec::new()
            };
            page.sync_page_scripts();
            requests
        };
        let mut deliveries = Vec::new();
        for request in requests {
            let delivery = self.fetch_for_scripts(&request.url).await;
            deliveries.push((request.id, delivery));
        }
        let mut pages = self.lock_pages()?;
        let page = pages
            .get_mut(tab_id)
            .ok_or_else(|| DesktopError::new("no_page", "No page is loaded for this tab."))?;
        if let Some(session) = &page.script {
            for (id, delivery) in deliveries {
                session.deliver_fetch(id, delivery);
            }
        }
        let dirty = page.sync_page_scripts();
        if dirty {
            page.render()
        } else {
            Ok(page.info())
        }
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

    #[tokio::test]
    async fn loads_script_driven_login_form_and_repaints_on_events() {
        let html = r#"<html><head><style>
            body { margin: 0; background-color: #ffffff; }
            input { display: block; width: 200px; height: 30px; margin: 10px; }
            button { display: block; width: 140px; height: 30px; margin: 10px; }
            button:disabled { background-color: #cccccc; }
            button:enabled { background-color: #0b5fff; color: #ffffff; }
        </style></head><body>
        <input id="email" type="text">
        <button id="go" disabled>Sign in</button>
        <p id="msg"></p>
        <script>
          var email = document.getElementById('email');
          var go = document.getElementById('go');
          var msg = document.getElementById('msg');
          document.addEventListener('DOMContentLoaded', function () {
            msg.textContent = 'Scripts ready';
          });
          email.addEventListener('input', function () {
            go.disabled = email.value.length === 0;
          });
          go.addEventListener('click', function () {
            msg.textContent = 'Signing in ' + email.value;
          });
        </script></body></html>"#;
        let (core, fake) = test_core(vec![("https://example.com/login", "text/html", html)]);
        let loaded = core
            .load_page("tab", "https://example.com/login", 400, 260, false)
            .await
            .unwrap();
        assert!(
            loaded.script_errors.is_empty(),
            "errors: {:?}",
            loaded.script_errors
        );
        assert_eq!(loaded.render_count, 1);
        let initial = core.frame("tab").unwrap();
        let initial_pixels = initial.clone();

        // Typing into the focused input triggers the input handler; the
        // disabled button changes to the enabled colour and the DOM repaints.
        let after_click = core.click_page("tab", 50.0, 25.0).unwrap();
        assert_eq!(after_click.render_count, 1, "focus alone must not repaint");
        let typed = core.insert_text_page("tab", "ada").unwrap();
        assert_eq!(typed.render_count, 2);
        assert_ne!(core.frame("tab").unwrap(), initial_pixels);
        assert!(
            typed.script_errors.is_empty(),
            "errors: {:?}",
            typed.script_errors
        );

        // Clicking the now enabled button runs its handler.
        let clicked = core.click_page("tab", 50.0, 65.0).unwrap();
        assert!(clicked.render_count >= 2);
        assert_eq!(
            core.tick_page("tab", now_millis() as u64 + 1000)
                .unwrap()
                .render_count,
            clicked.render_count
        );
        assert_eq!(fake.calls(), vec!["https://example.com/login".to_string()]);
    }

    #[tokio::test]
    async fn timer_and_noop_scripts_only_repaint_when_dom_changes() {
        let html = r#"<body><p id="out">static</p><script>
          setTimeout(function () {}, 100);
          setTimeout(function () {
            document.getElementById('out').textContent = 'timer fired';
          }, 200);
        </script></body>"#;
        let (core, _) = test_core(vec![("https://example.com/timer", "text/html", html)]);
        let loaded = core
            .load_page("tab", "https://example.com/timer", 320, 180, false)
            .await
            .unwrap();
        assert!(
            loaded.script_errors.is_empty(),
            "errors: {:?}",
            loaded.script_errors
        );
        assert_eq!(loaded.render_count, 1);
        let first = core.frame("tab").unwrap();
        let now = now_millis() as u64;
        // No timer is due yet, so nothing repaints.
        let early = core.tick_page("tab", now + 20).unwrap();
        assert_eq!(early.render_count, 1);
        // The 100 ms no-op timer fires but no DOM change means no repaint.
        let quiet = core.tick_page("tab", now + 130).unwrap();
        assert_eq!(quiet.render_count, 1);
        assert_eq!(core.frame("tab").unwrap(), first);
        // The 200 ms timer mutates the DOM and triggers relayout/repaint.
        let changed = core.tick_page("tab", now + 260).unwrap();
        assert_eq!(changed.render_count, 2);
        assert_ne!(core.frame("tab").unwrap(), first);
        // Further ticks stay quiet once the DOM stops changing.
        let later = core.tick_page("tab", now + 10_000).unwrap();
        assert_eq!(later.render_count, 2);
    }

    #[tokio::test]
    async fn script_fetch_goes_through_fetcher_and_private_hosts_never_fetch() {
        let html = r#"<body><p id="out">loading</p><p id="bad">none</p><script>
          fetch('http://127.0.0.1/secret').then(function () {
            document.getElementById('bad').textContent = 'unexpected';
          }).catch(function () {
            document.getElementById('bad').textContent = 'blocked';
          });
          fetch('/api/data').then(function (r) { return r.text(); }).then(function (text) {
            document.getElementById('out').textContent = text;
          });
        </script></body>"#;
        let (core, fake) = test_core(vec![
            ("https://example.com/page", "text/html", html),
            ("https://example.com/api/data", "text/plain", "from api"),
        ]);
        let loaded = core
            .load_page("tab", "https://example.com/page", 320, 200, false)
            .await
            .unwrap();
        assert!(
            loaded.script_errors.is_empty(),
            "errors: {:?}",
            loaded.script_errors
        );
        let first = core.frame("tab").unwrap();
        assert_eq!(fake.calls(), vec!["https://example.com/page".to_string()]);
        let pumped = core.pump_page("tab").await.unwrap();
        assert!(
            pumped.script_errors.is_empty(),
            "errors: {:?}",
            pumped.script_errors
        );
        assert_eq!(pumped.render_count, 2);
        assert_ne!(core.frame("tab").unwrap(), first);
        assert_eq!(
            fake.calls(),
            vec![
                "https://example.com/page".to_string(),
                "https://example.com/api/data".to_string()
            ]
        );
        // A second pump has no fetch or DOM change and does not repaint.
        let idle = core.pump_page("tab").await.unwrap();
        assert_eq!(idle.render_count, 2);
        assert_eq!(fake.calls().len(), 2);
    }

    #[tokio::test]
    async fn external_scripts_fetch_only_public_urls_and_blocked_src_is_quiet() {
        let html = r#"<head><script src="/app.js"></script>
            <script src="http://127.0.0.1/evil.js"></script></head>
            <body><p id="out">none</p><p id="later">not yet</p></body>"#;
        let app_js = r#"
          document.getElementById('out').textContent = 'external ran';
          setTimeout(function () {
            document.getElementById('later').textContent = 'timer ran';
          }, 10);
        "#;
        let (core, fake) = test_core(vec![
            ("https://example.com/page", "text/html", html),
            ("https://example.com/app.js", "application/javascript", app_js),
        ]);
        let loaded = core
            .load_page("tab", "https://example.com/page", 320, 200, false)
            .await
            .unwrap();
        assert_eq!(
            fake.calls(),
            vec![
                "https://example.com/page".to_string(),
                "https://example.com/app.js".to_string()
            ]
        );
        assert_eq!(loaded.render_count, 1);
        assert!(
            loaded
                .script_errors
                .iter()
                .any(|message| message.to_ascii_lowercase().contains("blocked")),
            "blocked external script should be reported quietly: {:?}",
            loaded.script_errors
        );
        let first = core.frame("tab").unwrap();
        let changed = core.tick_page("tab", now_millis() as u64 + 1000).unwrap();
        assert_eq!(changed.render_count, 2);
        assert_ne!(core.frame("tab").unwrap(), first);
    }

    #[tokio::test]
    async fn extension_css_injection_and_privacy_checked_fetch_work() {
        let (core, fake) = test_core(vec![
            (
                "https://example.com/",
                "text/html",
                "<html><head><style>body{margin:0;background:#ffffff;}</style></head><body><p>Hello</p></body></html>",
            ),
            ("https://example.com/data.json", "application/json", "{\"ok\":true}"),
        ]);
        let loaded = core
            .load_page("tab", "https://example.com/", 120, 80, false)
            .await
            .unwrap();
        let before = core.frame("tab").unwrap();
        let pixel = |frame: &[u8]| {
            let offset = ((70 * 120) + 110) * 4;
            [frame[offset], frame[offset + 1], frame[offset + 2]]
        };
        assert_eq!(pixel(&before), [255, 255, 255]);

        let infos = core
            .set_extension_css("body, html { background-color: #fff4d6 !important; }")
            .unwrap();
        assert_eq!(infos.len(), 1);
        assert!(infos[0].render_count > loaded.render_count);
        assert_eq!(pixel(&core.frame("tab").unwrap()), [255, 244, 214]);

        core.set_extension_css("").unwrap();
        assert_eq!(pixel(&core.frame("tab").unwrap()), [255, 255, 255]);

        core.set_extension_css("body { background-color: #fff4d6 !important; }")
            .unwrap();
        core.load_page("tab-2", "https://example.com/", 120, 80, false)
            .await
            .unwrap();
        assert_eq!(pixel(&core.frame("tab-2").unwrap()), [255, 244, 214]);
        assert!(core.set_extension_css(&"a".repeat(70 * 1024)).is_err());

        let fetched = core
            .extension_fetch("https://example.com/data.json")
            .await
            .unwrap();
        assert_eq!(fetched.status, 200);
        assert_eq!(fetched.body, "{\"ok\":true}");
        let calls_before = fake.calls().len();
        let blocked = core.extension_fetch("http://127.0.0.1/").await.unwrap_err();
        assert_eq!(blocked.code, "blocked_private");
        assert_eq!(fake.calls().len(), calls_before);
    }
}
