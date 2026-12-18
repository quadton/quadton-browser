//! QuickJS page script engine and DOM bindings shared by the desktop browser
//! and the WebAssembly demo. All network requests are validated by the privacy
//! layer and go through the host fetcher or proxy; scripts never get direct
//! socket, filesystem or process access.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use quadton_css::{matches as css_matches, query_selector, query_selector_all};
use quadton_dom::{Document, NodeId, NodeKind};
use quadton_html::{is_void_element, parse_fragment, parse_html};
use quadton_privacy::{error_message, validate_target_url, DEFAULT_LIMITS};
use rquickjs::{Context, Ctx, Function, Runtime, Value};
use serde::{Deserialize, Serialize};
use url::Url;

const BOOTSTRAP_JS: &str = include_str!("bootstrap.js");
const MAX_ERRORS: usize = 30;
const MAX_FETCHES: u32 = 32;
const MAX_TIMERS_PER_TICK: usize = 64;
const MAX_JOB_ROUNDS: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptError {
    pub kind: String,
    pub message: String,
}

impl ScriptError {
    pub fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLimits {
    pub max_scripts: usize,
    pub max_script_bytes: usize,
    pub max_total_script_bytes: usize,
    pub max_inner_html_bytes: usize,
    pub max_nodes: usize,
    pub max_timers: usize,
    pub min_timer_delay_ms: u64,
    pub max_timer_delay_ms: u64,
    pub max_timers_per_tick: usize,
    pub max_fetches: u32,
    pub max_response_bytes: usize,
    pub memory_limit_bytes: usize,
    pub max_stack_bytes: usize,
    pub watchdog_ms: u64,
    pub watchdog_ops: u64,
}

impl Default for ScriptLimits {
    fn default() -> Self {
        Self {
            max_scripts: 32,
            max_script_bytes: 256 * 1024,
            max_total_script_bytes: 1024 * 1024,
            max_inner_html_bytes: 256 * 1024,
            max_nodes: 20_000,
            max_timers: 64,
            min_timer_delay_ms: 4,
            max_timer_delay_ms: 60_000,
            max_timers_per_tick: MAX_TIMERS_PER_TICK,
            max_fetches: MAX_FETCHES,
            max_response_bytes: 512 * 1024,
            memory_limit_bytes: 16 * 1024 * 1024,
            max_stack_bytes: 512 * 1024,
            watchdog_ms: 1_500,
            watchdog_ops: 1_000_000,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ScriptOptions {
    pub base_url: String,
    pub now_ms: u64,
    pub limits: ScriptLimits,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchRequest {
    pub id: u32,
    pub url: String,
    pub kind: String,
}

#[derive(Debug, Clone, Default)]
pub struct FetchDelivery {
    pub status: u16,
    pub body: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub dirty: bool,
    pub stopped: Option<String>,
    pub errors: Vec<ScriptError>,
    pub pending_fetches: Vec<FetchRequest>,
    pub focused: Option<usize>,
    pub clock_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptPlan {
    pub external_urls: Vec<String>,
    pub errors: Vec<ScriptError>,
}

enum CollectedScript {
    Inline(String),
    External(String),
    Blocked(ScriptError),
}

struct Collection {
    items: Vec<CollectedScript>,
    external_urls: Vec<String>,
    errors: Vec<ScriptError>,
}

fn truncate_text(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (index, ch) in text.chars().enumerate() {
        if index >= max_chars {
            break;
        }
        out.push(ch);
    }
    out
}

fn base_after_document_base(doc: &Document, base_url: &str) -> String {
    let Some(base) = Url::parse(base_url).ok() else {
        return base_url.to_string();
    };
    for element in doc.elements(doc.root()) {
        if doc.tag_name(element) == Some("base") {
            if let Some(href) = doc.get_attr(element, "href") {
                if let Ok(joined) = base.join(href.trim()) {
                    return joined.to_string();
                }
            }
            break;
        }
    }
    base.to_string()
}

fn resolve_url(base_url: &str, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("The address is not valid.".to_string());
    }
    let joined = match Url::parse(trimmed) {
        Ok(url) => url,
        Err(_) => {
            let base = Url::parse(base_url).map_err(|_| "The address is not valid.".to_string())?;
            base.join(trimmed)
                .map_err(|_| "The address is not valid.".to_string())?
        }
    };
    let href = joined.to_string();
    validate_target_url(Some(&href), &DEFAULT_LIMITS)
        .map(|target| target.href)
        .map_err(|code| error_message(code).to_string())
}

fn script_type_is_classic(doc: &Document, element: NodeId) -> bool {
    let Some(raw) = doc.get_attr(element, "type") else {
        return true;
    };
    let kind = raw.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    matches!(
        kind.as_str(),
        "" | "text/javascript" | "application/javascript" | "text/ecmascript" | "application/ecmascript"
    )
}

fn collect_scripts(doc: &Document, base_url: &str, limits: &ScriptLimits) -> Collection {
    let effective_base = base_after_document_base(doc, base_url);
    let mut items = Vec::new();
    let mut external_urls = Vec::new();
    let mut errors = Vec::new();
    let mut count = 0usize;
    let mut total_bytes = 0usize;
    let mut limit_reported = false;

    for element in doc.elements(doc.root()) {
        if doc.tag_name(element) != Some("script") {
            continue;
        }
        if !script_type_is_classic(doc, element) {
            continue;
        }
        if let Some(src) = doc.get_attr(element, "src") {
            let src = src.trim().to_string();
            if src.is_empty() {
                continue;
            }
            if count >= limits.max_scripts {
                if !limit_reported {
                    limit_reported = true;
                    errors.push(ScriptError::new(
                        "script_limit",
                        "Script limit reached; extra scripts were skipped.",
                    ));
                }
                continue;
            }
            count += 1;
            match resolve_url(&effective_base, &src) {
                Ok(url) => {
                    if !external_urls.contains(&url) {
                        external_urls.push(url.clone());
                    }
                    items.push(CollectedScript::External(url));
                }
                Err(message) => items.push(CollectedScript::Blocked(ScriptError::new(
                    "script_blocked",
                    format!("External script blocked: {message}"),
                ))),
            }
        } else {
            let code = doc.text_content(element);
            if code.trim().is_empty() {
                continue;
            }
            if count >= limits.max_scripts {
                if !limit_reported {
                    limit_reported = true;
                    errors.push(ScriptError::new(
                        "script_limit",
                        "Script limit reached; extra scripts were skipped.",
                    ));
                }
                continue;
            }
            count += 1;
            if code.len() > limits.max_script_bytes {
                errors.push(ScriptError::new(
                    "script_limit",
                    "An inline script is larger than the script size limit.",
                ));
                continue;
            }
            total_bytes = total_bytes.saturating_add(code.len());
            if total_bytes > limits.max_total_script_bytes {
                errors.push(ScriptError::new(
                    "script_limit",
                    "Total script size limit reached; extra scripts were skipped.",
                ));
                break;
            }
            items.push(CollectedScript::Inline(code));
        }
    }
    Collection {
        items,
        external_urls,
        errors,
    }
}

/// List external scripts that passed the privacy checks so the host can fetch
/// them through its normal fetcher or proxy before the session starts.
pub fn plan_external_scripts(html: &str, base_url: &str, limits: &ScriptLimits) -> ScriptPlan {
    let doc = parse_html(html);
    let collected = collect_scripts(&doc, base_url, limits);
    ScriptPlan {
        external_urls: collected.external_urls,
        errors: collected.errors,
    }
}

struct TimerMeta {
    due_ms: u64,
    interval_ms: Option<u64>,
}

struct HostState {
    doc: Document,
    dirty: bool,
    mutation_count: u64,
    errors: Vec<ScriptError>,
    stopped: Option<String>,
    clock_ms: u64,
    timers: BTreeMap<u32, TimerMeta>,
    pending_fetches: Vec<FetchRequest>,
    next_fetch_id: u32,
    fetch_count: u32,
    focused: Option<NodeId>,
    base_url: String,
    limits: ScriptLimits,
}

impl HostState {
    fn push_error(&mut self, error: ScriptError) {
        if self.errors.len() < MAX_ERRORS && !self.errors.contains(&error) {
            self.errors.push(error);
        }
    }
    fn mark_dirty(&mut self) {
        if !self.dirty {
            self.dirty = true;
        }
        self.mutation_count = self.mutation_count.saturating_add(1);
    }
    fn stop(&mut self, reason: &str) {
        if self.stopped.is_none() {
            self.stopped = Some(reason.to_string());
            self.timers.clear();
            self.pending_fetches.clear();
            self.focused = None;
            self.push_error(ScriptError::new(
                "script_stopped",
                format!("Script stopped: {reason}"),
            ));
        }
    }
}

struct Watchdog {
    budget_ms: u64,
    ops_limit: u64,
    ops: AtomicU64,
    active: AtomicBool,
    tripped: AtomicBool,
    #[cfg(not(target_arch = "wasm32"))]
    started: Mutex<Option<std::time::Instant>>,
}

impl Watchdog {
    fn new(budget_ms: u64, ops_limit: u64) -> Self {
        Self {
            budget_ms,
            ops_limit,
            ops: AtomicU64::new(0),
            active: AtomicBool::new(false),
            tripped: AtomicBool::new(false),
            #[cfg(not(target_arch = "wasm32"))]
            started: Mutex::new(None),
        }
    }
    fn begin(&self) {
        self.ops.store(0, Ordering::Relaxed);
        self.tripped.store(false, Ordering::Relaxed);
        self.active.store(true, Ordering::Relaxed);
        #[cfg(not(target_arch = "wasm32"))]
        {
            if let Ok(mut guard) = self.started.lock() {
                *guard = Some(std::time::Instant::now());
            }
        }
    }
    fn end(&self) {
        self.active.store(false, Ordering::Relaxed);
    }
    fn tripped(&self) -> bool {
        self.tripped.load(Ordering::Relaxed)
    }
    fn check(&self) -> bool {
        if !self.active.load(Ordering::Relaxed) {
            return false;
        }
        let count = self.ops.fetch_add(1, Ordering::Relaxed) + 1;
        if count > self.ops_limit {
            self.tripped.store(true, Ordering::Relaxed);
            return true;
        }
        #[cfg(not(target_arch = "wasm32"))]
        if count.is_multiple_of(256) && self.budget_ms > 0 {
            if let Ok(guard) = self.started.lock() {
                if let Some(started) = *guard {
                    if started.elapsed().as_millis() as u64 >= self.budget_ms {
                        self.tripped.store(true, Ordering::Relaxed);
                        return true;
                    }
                }
            }
        }
        #[cfg(target_arch = "wasm32")]
        let _ = self.budget_ms;
        false
    }
}

fn lock_host(host: &Arc<Mutex<HostState>>) -> MutexGuard<'_, HostState> {
    match host.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn node_at(doc: &Document, raw: i32) -> Option<NodeId> {
    if raw < 0 || raw as usize >= doc.len() {
        return None;
    }
    Some(NodeId(raw as usize))
}

fn escape_text(text: &str) -> String {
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

fn escape_attr(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn serialize_node(doc: &Document, id: NodeId, out: &mut String) {
    match doc.node_kind(id) {
        NodeKind::Element { tag, attrs } => {
            out.push('<');
            out.push_str(tag);
            for (name, value) in attrs {
                out.push(' ');
                out.push_str(name);
                out.push_str("=\"");
                out.push_str(&escape_attr(value));
                out.push('"');
            }
            out.push('>');
            if !is_void_element(tag) {
                for &child in doc.children(id) {
                    serialize_node(doc, child, out);
                }
                out.push_str("</");
                out.push_str(tag);
                out.push('>');
            }
        }
        NodeKind::Text(data) => out.push_str(&escape_text(data)),
        NodeKind::Comment(data) => {
            out.push_str("<!--");
            out.push_str(data);
            out.push_str("-->");
        }
        _ => {}
    }
}

fn inner_html(doc: &Document, id: NodeId) -> String {
    let mut out = String::new();
    for &child in doc.children(id) {
        serialize_node(doc, child, &mut out);
    }
    out
}

fn import_node(dst: &mut Document, src: &Document, id: NodeId) -> Option<NodeId> {
    match src.node_kind(id) {
        NodeKind::Element { tag, .. } => {
            let element = dst.create_element(tag);
            if let Some(attrs) = src.attributes(id) {
                for (name, value) in attrs {
                    dst.set_attr(element, name, value);
                }
            }
            for &child in src.children(id) {
                if let Some(imported) = import_node(dst, src, child) {
                    let _ = dst.append_child(element, imported);
                }
            }
            Some(element)
        }
        NodeKind::Text(data) => Some(dst.create_text_node(data)),
        NodeKind::Comment(data) => Some(dst.create_comment(data)),
        _ => None,
    }
}

fn find_form_ancestor(doc: &Document, id: NodeId) -> Option<NodeId> {
    let mut current = doc.parent(id);
    while let Some(parent) = current {
        if doc.tag_name(parent) == Some("form") {
            return Some(parent);
        }
        current = doc.parent(parent);
    }
    None
}

pub struct ScriptSession {
    // Context must be dropped before the runtime it belongs to.
    context: Context,
    #[allow(dead_code)]
    runtime: Runtime,
    host: Arc<Mutex<HostState>>,
    watchdog: Arc<Watchdog>,
}

impl ScriptSession {
    pub fn new(
        html: &str,
        options: &ScriptOptions,
        external_scripts: HashMap<String, String>,
    ) -> Result<Self, ScriptError> {
        let doc = parse_html(html);
        let limits = options.limits.clone();
        let collected = collect_scripts(&doc, &options.base_url, &limits);
        let effective_base = base_after_document_base(&doc, &options.base_url);

        let runtime = Runtime::new()
            .map_err(|_| ScriptError::new("script_engine", "The QuickJS script engine could not start."))?;
        runtime.set_memory_limit(limits.memory_limit_bytes.max(1024 * 1024));
        #[cfg(target_arch = "wasm32")]
        runtime.set_max_stack_size(256 * 1024);
        #[cfg(not(target_arch = "wasm32"))]
        runtime.set_max_stack_size(limits.max_stack_bytes.max(64 * 1024));

        let watchdog = Arc::new(Watchdog::new(limits.watchdog_ms, limits.watchdog_ops));
        {
            let wd = watchdog.clone();
            runtime.set_interrupt_handler(Some(Box::new(move || wd.check())));
        }

        let host = Arc::new(Mutex::new(HostState {
            doc,
            dirty: false,
            mutation_count: 0,
            errors: collected.errors,
            stopped: None,
            clock_ms: options.now_ms,
            timers: BTreeMap::new(),
            pending_fetches: Vec::new(),
            next_fetch_id: 1,
            fetch_count: 0,
            focused: None,
            base_url: effective_base,
            limits,
        }));

        let context = Context::full(&runtime)
            .map_err(|_| ScriptError::new("script_engine", "The QuickJS script context could not start."))?;
        let bootstrap_result = context.with(|ctx| -> Result<(), String> {
            install_bindings(&ctx, &host, &watchdog)?;
            match ctx.eval::<Value, _>(BOOTSTRAP_JS) {
                Ok(_) => Ok(()),
                Err(err) => {
                    let caught = ctx.catch();
                    Err(describe_caught(&ctx, caught, &err))
                }
            }
        });
        if let Err(message) = bootstrap_result {
            return Err(ScriptError::new("script_engine", message));
        }

        let session = Self {
            context,
            runtime,
            host,
            watchdog,
        };

        let mut executed_bytes = 0usize;
        for (index, item) in collected.items.into_iter().enumerate() {
            if session.is_stopped() {
                break;
            }
            let code = match item {
                CollectedScript::Inline(code) => code,
                CollectedScript::External(url) => match external_scripts.get(&url) {
                    Some(code) => code.clone(),
                    None => {
                        session.push_error(ScriptError::new(
                            "script_blocked",
                            format!("External script could not be loaded: {url}"),
                        ));
                        continue;
                    }
                },
                CollectedScript::Blocked(error) => {
                    session.push_error(error);
                    continue;
                }
            };
            if code.len() > session.limits().max_script_bytes {
                session.push_error(ScriptError::new(
                    "script_limit",
                    format!("Script {} is larger than the script size limit.", index + 1),
                ));
                continue;
            }
            executed_bytes = executed_bytes.saturating_add(code.len());
            if executed_bytes > session.limits().max_total_script_bytes {
                session.push_error(ScriptError::new(
                    "script_limit",
                    "Total script size limit reached; extra scripts were skipped.",
                ));
                break;
            }
            session.eval_script(&code);
            session.drain_jobs();
        }

        if !session.is_stopped() {
            session.dispatch_document_event("DOMContentLoaded", "{}", true);
        }
        if !session.is_stopped() {
            session.dispatch_window_event("load", "{}");
        }
        if !session.is_stopped() {
            session.drain_jobs();
        }
        Ok(session)
    }

    fn limits(&self) -> ScriptLimits {
        lock_host(&self.host).limits.clone()
    }

    pub fn document(&self) -> Document {
        lock_host(&self.host).doc.clone()
    }

    pub fn base_url(&self) -> String {
        lock_host(&self.host).base_url.clone()
    }

    pub fn is_stopped(&self) -> bool {
        lock_host(&self.host).stopped.is_some()
    }

    pub fn stopped(&self) -> Option<String> {
        lock_host(&self.host).stopped.clone()
    }

    pub fn errors(&self) -> Vec<ScriptError> {
        lock_host(&self.host).errors.clone()
    }

    pub fn take_dirty(&self) -> bool {
        let mut host = lock_host(&self.host);
        std::mem::replace(&mut host.dirty, false)
    }

    pub fn mutation_count(&self) -> u64 {
        lock_host(&self.host).mutation_count
    }

    pub fn take_fetch_requests(&self) -> Vec<FetchRequest> {
        let mut host = lock_host(&self.host);
        std::mem::take(&mut host.pending_fetches)
    }

    pub fn take_status(&self) -> SessionStatus {
        let mut host = lock_host(&self.host);
        SessionStatus {
            dirty: std::mem::replace(&mut host.dirty, false),
            stopped: host.stopped.clone(),
            errors: host.errors.clone(),
            pending_fetches: std::mem::take(&mut host.pending_fetches),
            focused: host.focused.map(|id| id.0),
            clock_ms: host.clock_ms,
        }
    }

    fn push_error(&self, error: ScriptError) {
        let mut host = lock_host(&self.host);
        let error = ScriptError::new(error.kind, truncate_text(&error.message, 240));
        host.push_error(error);
    }

    fn stop(&self, reason: &str) {
        lock_host(&self.host).stop(reason);
    }

    fn check_watchdog(&self) -> bool {
        if self.watchdog.tripped() {
            self.stop("Time limit exceeded.");
            return true;
        }
        false
    }

    fn eval_script(&self, code: &str) {
        if self.is_stopped() {
            return;
        }
        self.watchdog.begin();
        let outcome = self.context.with(|ctx| -> Result<(), String> {
            match ctx.eval::<Value, _>(code) {
                Ok(_) => Ok(()),
                Err(err) => {
                    let caught = ctx.catch();
                    Err(describe_caught(&ctx, caught, &err))
                }
            }
        });
        self.watchdog.end();
        if self.check_watchdog() {
            return;
        }
        if let Err(message) = outcome {
            self.push_error(ScriptError::new("script_error", message));
        }
    }

    fn drain_jobs(&self) {
        if self.is_stopped() {
            return;
        }
        for _ in 0..MAX_JOB_ROUNDS {
            self.watchdog.begin();
            let outcome = self.context.with(|ctx| -> Result<Option<String>, ()> {
                match ctx.drain_jobs() {
                    Ok(()) => Ok(None),
                    Err(job_error) => {
                        let message = match job_error.into_value(&ctx) {
                            Ok(value) => describe_value(&ctx, value),
                            Err(_) => "Unhandled promise rejection.".to_string(),
                        };
                        Ok(Some(message))
                    }
                }
            });
            self.watchdog.end();
            if self.check_watchdog() {
                return;
            }
            match outcome {
                Ok(None) | Err(()) => return,
                Ok(Some(message)) => {
                    self.push_error(ScriptError::new("script_error", message));
                }
            }
        }
        self.stop("Too many queued jobs.");
    }

    fn call_js(&self, name: &str, args: impl for<'js> rquickjs::function::IntoArgs<'js>) {
        if self.is_stopped() {
            return;
        }
        self.watchdog.begin();
        let outcome = self.context.with(|ctx| -> Result<(), String> {
            let function: Function = ctx
                .globals()
                .get(name)
                .map_err(|err| describe_caught(&ctx, ctx.catch(), &err))?;
            match function.call::<_, Value>(args) {
                Ok(_) => Ok(()),
                Err(err) => Err(describe_caught(&ctx, ctx.catch(), &err)),
            }
        });
        self.watchdog.end();
        if self.check_watchdog() {
            return;
        }
        if let Err(message) = outcome {
            self.push_error(ScriptError::new("script_error", message));
        }
    }

    fn call_js_bool(&self, name: &str, args: impl for<'js> rquickjs::function::IntoArgs<'js>) -> bool {
        if self.is_stopped() {
            return false;
        }
        self.watchdog.begin();
        let outcome = self.context.with(|ctx| -> Result<bool, String> {
            let function: Function = ctx
                .globals()
                .get(name)
                .map_err(|err| describe_caught(&ctx, ctx.catch(), &err))?;
            match function.call::<_, bool>(args) {
                Ok(value) => Ok(value),
                Err(err) => Err(describe_caught(&ctx, ctx.catch(), &err)),
            }
        });
        self.watchdog.end();
        if self.check_watchdog() {
            return false;
        }
        match outcome {
            Ok(value) => value,
            Err(message) => {
                self.push_error(ScriptError::new("script_error", message));
                false
            }
        }
    }

    fn dispatch_event_raw(&self, node_id: i32, event_type: &str, bubbles: bool, detail: &str) -> bool {
        let prevented = self.call_js_bool(
            "__qt_dispatch",
            (node_id, event_type.to_string(), bubbles, detail.to_string()),
        );
        self.drain_jobs();
        prevented
    }

    fn dispatch_document_event(&self, event_type: &str, detail: &str, bubbles: bool) -> bool {
        self.dispatch_event_raw(0, event_type, bubbles, detail)
    }

    fn dispatch_window_event(&self, event_type: &str, detail: &str) -> bool {
        self.dispatch_event_raw(-1, event_type, false, detail)
    }

    /// Dispatch a bubbling event on a DOM node.
    pub fn dispatch_event(&self, node: NodeId, event_type: &str, detail: &str) -> bool {
        self.dispatch_event_raw(node.0 as i32, event_type, true, detail)
    }

    pub fn tick(&self, now_ms: u64) {
        if self.is_stopped() {
            return;
        }
        let due_ids = {
            let mut host = lock_host(&self.host);
            if now_ms > host.clock_ms {
                host.clock_ms = now_ms;
            }
            let now = host.clock_ms;
            let max_fire = host.limits.max_timers_per_tick.max(1);
            let due: Vec<u32> = host
                .timers
                .iter()
                .filter(|(_, timer)| timer.due_ms <= now)
                .take(max_fire)
                .map(|(id, _)| *id)
                .collect();
            for id in &due {
                if let Some(timer) = host.timers.get_mut(id) {
                    match timer.interval_ms {
                        Some(interval) => {
                            timer.due_ms = now.saturating_add(interval.max(1));
                        }
                        None => {
                            host.timers.remove(id);
                        }
                    }
                }
            }
            due
        };
        for id in due_ids {
            if self.is_stopped() {
                break;
            }
            self.call_js("__qt_fire_timer", (id as i32,));
            self.drain_jobs();
        }
    }

    pub fn deliver_fetch(&self, id: u32, delivery: FetchDelivery) {
        if self.is_stopped() {
            return;
        }
        let max_bytes = self.limits().max_response_bytes;
        let body = if delivery.body.len() > max_bytes {
            let mut end = max_bytes;
            while end > 0 && !delivery.body.is_char_boundary(end) {
                end -= 1;
            }
            delivery.body[..end].to_string()
        } else {
            delivery.body
        };
        let status = delivery.status as i32;
        let error: Option<String> = delivery.error.map(|message| truncate_text(&message, 200));
        self.call_js("__qt_fetch_done", (id as i32, status, body, error));
        self.drain_jobs();
    }

    pub fn focus(&self, node: NodeId) {
        let mut host = lock_host(&self.host);
        if node.0 < host.doc.len() {
            host.focused = Some(node);
        }
    }

    pub fn focused(&self) -> Option<NodeId> {
        lock_host(&self.host).focused
    }

    /// Set an input/textarea value from the host, focus it, and dispatch an
    /// `input` event so page scripts can react.
    pub fn set_input_value(&self, node: NodeId, value: &str) {
        if self.is_stopped() {
            return;
        }
        let tag = {
            let mut host = lock_host(&self.host);
            if node.0 >= host.doc.len() {
                return;
            }
            let tag = host.doc.tag_name(node).unwrap_or("").to_string();
            if tag != "input" && tag != "textarea" && tag != "select" {
                return;
            }
            let value = truncate_text(value, 1024);
            if tag == "textarea" {
                if host.doc.text_content(node) != value {
                    host.doc.set_text_content(node, &value);
                    host.mark_dirty();
                }
            } else if host.doc.get_attr(node, "value") != Some(value.as_str()) {
                host.doc.set_attr(node, "value", &value);
                host.mark_dirty();
            }
            host.focused = Some(node);
            tag
        };
        let _ = tag;
        let detail = serde_json::json!({ "value": value }).to_string();
        self.dispatch_event(node, "input", &detail);
    }

    /// Append typed text to the focused input and dispatch `input`.
    pub fn insert_text(&self, text: &str) {
        if self.is_stopped() || text.is_empty() {
            return;
        }
        let Some(node) = self.focused() else {
            return;
        };
        let (current, tag) = {
            let host = lock_host(&self.host);
            if node.0 >= host.doc.len() {
                return;
            }
            let tag = host.doc.tag_name(node).unwrap_or("").to_string();
            let current = if tag == "textarea" {
                host.doc.text_content(node)
            } else {
                host.doc.get_attr(node, "value").unwrap_or("").to_string()
            };
            (current, tag)
        };
        if tag != "input" && tag != "textarea" {
            return;
        }
        let mut next = current;
        for ch in text.chars() {
            if next.chars().count() >= 1024 {
                break;
            }
            if !ch.is_control() {
                next.push(ch);
            }
        }
        self.set_input_value(node, &next);
    }

    /// Simulate a click on a node, including checkbox toggling, focus, and the
    /// implicit submit event on a form's submit button.
    pub fn click_node(&self, node: NodeId) {
        if self.is_stopped() {
            return;
        }
        let info = {
            let host = lock_host(&self.host);
            if node.0 >= host.doc.len() {
                return;
            }
            let tag = host.doc.tag_name(node).unwrap_or("").to_string();
            if tag.is_empty() {
                return;
            }
            if host.doc.has_attr(node, "disabled")
                && matches!(tag.as_str(), "button" | "input" | "textarea" | "select")
            {
                return;
            }
            let kind = host.doc.get_attr(node, "type").unwrap_or("").to_ascii_lowercase();
            let is_check = tag == "input" && (kind == "checkbox" || kind == "radio");
            let submit = match tag.as_str() {
                "button" => kind.is_empty() || kind == "submit",
                "input" => kind == "submit" || kind == "image",
                _ => false,
            };
            let form = if submit {
                find_form_ancestor(&host.doc, node)
            } else {
                None
            };
            let focusable = matches!(tag.as_str(), "input" | "textarea" | "select" | "button");
            (is_check, submit, form, focusable, tag)
        };
        let (is_check, _submit, form, focusable, _tag) = info;
        if focusable {
            self.focus(node);
        }
        let mut detail = "{}".to_string();
        if is_check {
            let checked = {
                let mut host = lock_host(&self.host);
                let next = !host.doc.has_attr(node, "checked");
                if next {
                    host.doc.set_attr(node, "checked", "");
                } else {
                    host.doc.remove_attr(node, "checked");
                }
                host.mark_dirty();
                next
            };
            detail = serde_json::json!({ "checked": checked }).to_string();
        }
        let prevented = self.dispatch_event(node, "click", "{}");
        if is_check && !prevented {
            self.dispatch_event(node, "input", &detail);
            self.dispatch_event(node, "change", &detail);
        }
        if !prevented {
            if let Some(form) = form {
                self.dispatch_event(form, "submit", "{}");
            }
        }
    }
}

fn describe_caught(ctx: &Ctx<'_>, caught: Value<'_>, err: &rquickjs::Error) -> String {
    let described = describe_value(ctx, caught);
    if described == "Script error." {
        format!("{err}")
    } else {
        described
    }
}

fn describe_value(ctx: &Ctx<'_>, value: Value<'_>) -> String {
    if let Some(exception) = value.as_exception() {
        if let Some(message) = exception.message() {
            return message;
        }
        if let Some(stack) = exception.stack() {
            return stack;
        }
    }
    if let Some(string) = value.as_string() {
        if let Ok(text) = string.to_string() {
            return text;
        }
    }
    let _ = ctx;
    "Script error.".to_string()
}

fn install_bindings(
    ctx: &Ctx<'_>,
    host: &Arc<Mutex<HostState>>,
    watchdog: &Arc<Watchdog>,
) -> Result<(), String> {
    macro_rules! set_fn {
        ($name:literal, $func:expr) => {{
            let f = Function::new(ctx.clone(), $func).map_err(|_| format!("Could not bind {}", $name))?;
            ctx.globals()
                .set($name, f)
                .map_err(|_| format!("Could not bind {}", $name))?;
        }};
    }

    {
        let host = host.clone();
        set_fn!("__qt_get_id", move |root: i32, id: String| -> i32 {
            let guard = lock_host(&host);
            let _ = root;
            guard
                .doc
                .get_element_by_id(&id)
                .map(|node| node.0 as i32)
                .unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_node_type", move |id: i32| -> i32 {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .map(|node| guard.doc.node_type(node) as i32)
                .unwrap_or(0)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_tag", move |id: i32| -> String {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .and_then(|node| guard.doc.tag_name(node))
                .unwrap_or("")
                .to_string()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_parent", move |id: i32| -> i32 {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .and_then(|node| guard.doc.parent(node))
                .map(|node| node.0 as i32)
                .unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_children", move |id: i32| -> String {
            let guard = lock_host(&host);
            let ids: Vec<i32> = node_at(&guard.doc, id)
                .map(|node| guard.doc.children(node).iter().map(|c| c.0 as i32).collect())
                .unwrap_or_default();
            serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string())
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_contains", move |ancestor: i32, other: i32| -> bool {
            let guard = lock_host(&host);
            match (node_at(&guard.doc, ancestor), node_at(&guard.doc, other)) {
                (Some(a), Some(b)) => guard.doc.contains(a, b),
                _ => false,
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_create_element", move |tag: String| -> i32 {
            let name = tag.trim().to_ascii_lowercase();
            if name.is_empty()
                || name.len() > 64
                || !name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':')
            {
                return -1;
            }
            let mut guard = lock_host(&host);
            if guard.doc.len() >= guard.limits.max_nodes {
                return -1;
            }
            let node = guard.doc.create_element(&name);
            node.0 as i32
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_create_text", move |text: String| -> i32 {
            let mut guard = lock_host(&host);
            if guard.doc.len() >= guard.limits.max_nodes {
                return -1;
            }
            let text = truncate_text(&text, 100_000);
            let node = guard.doc.create_text_node(&text);
            node.0 as i32
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_create_comment", move |text: String| -> i32 {
            let mut guard = lock_host(&host);
            if guard.doc.len() >= guard.limits.max_nodes {
                return -1;
            }
            let text = truncate_text(&text, 10_000);
            let node = guard.doc.create_comment(&text);
            node.0 as i32
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_append", move |parent: i32, child: i32| -> i32 {
            let mut guard = lock_host(&host);
            let (Some(parent), Some(child)) = (node_at(&guard.doc, parent), node_at(&guard.doc, child))
            else {
                return -1;
            };
            if parent.0 == 0 || child.0 == 0 {
                return -1;
            }
            if guard.doc.append_child(parent, child).is_ok() {
                guard.mark_dirty();
                0
            } else {
                -1
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_remove_child", move |parent: i32, child: i32| -> i32 {
            let mut guard = lock_host(&host);
            let (Some(parent), Some(child)) = (node_at(&guard.doc, parent), node_at(&guard.doc, child))
            else {
                return -1;
            };
            if guard.doc.remove_child(parent, child).is_ok() {
                guard.mark_dirty();
                0
            } else {
                -1
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_insert_before", move |parent: i32,
                                            child: i32,
                                            reference: i32|
              -> i32 {
            let mut guard = lock_host(&host);
            let (Some(parent), Some(child)) = (node_at(&guard.doc, parent), node_at(&guard.doc, child))
            else {
                return -1;
            };
            if parent.0 == 0 || child.0 == 0 {
                return -1;
            }
            let reference = if reference < 0 {
                None
            } else {
                match node_at(&guard.doc, reference) {
                    Some(node) => Some(node),
                    None => return -1,
                }
            };
            if guard.doc.insert_before(parent, child, reference).is_ok() {
                guard.mark_dirty();
                0
            } else {
                -1
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_remove", move |id: i32| -> i32 {
            let mut guard = lock_host(&host);
            let Some(node) = node_at(&guard.doc, id) else {
                return -1;
            };
            if node.0 == 0 {
                return -1;
            }
            if guard.doc.parent(node).is_some() {
                guard.doc.remove(node);
                guard.mark_dirty();
            }
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_get_text", move |id: i32| -> String {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .map(|node| guard.doc.text_content(node))
                .unwrap_or_default()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_set_text", move |id: i32, value: String| -> i32 {
            let mut guard = lock_host(&host);
            let Some(node) = node_at(&guard.doc, id) else {
                return -1;
            };
            let value = truncate_text(&value, 100_000);
            let unchanged = guard.doc.text_content(node) == value && guard.doc.children(node).len() <= 1;
            if unchanged {
                return 0;
            }
            guard.doc.set_text_content(node, &value);
            guard.mark_dirty();
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_inner_html", move |id: i32| -> String {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .map(|node| inner_html(&guard.doc, node))
                .unwrap_or_default()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_outer_html", move |id: i32| -> String {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .map(|node| {
                    let mut out = String::new();
                    serialize_node(&guard.doc, node, &mut out);
                    out
                })
                .unwrap_or_default()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_set_inner_html", move |id: i32, html: String| -> i32 {
            let mut guard = lock_host(&host);
            let Some(node) = node_at(&guard.doc, id) else {
                return -1;
            };
            if node.0 == 0 {
                return -1;
            }
            if html.len() > guard.limits.max_inner_html_bytes {
                return -1;
            }
            let fragment = parse_fragment(&html);
            let extra = fragment.nodes.len().saturating_add(8);
            if guard.doc.len().saturating_add(extra) > guard.limits.max_nodes {
                return -1;
            }
            guard.doc.set_text_content(node, "");
            for &child in &fragment.nodes {
                if let Some(imported) = import_node(&mut guard.doc, &fragment.document, child) {
                    let _ = guard.doc.append_child(node, imported);
                }
            }
            guard.mark_dirty();
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_query_first", move |root: i32, selector: String| -> i32 {
            let guard = lock_host(&host);
            let Some(root) = node_at(&guard.doc, root) else {
                return -1;
            };
            query_selector(&guard.doc, root, &selector)
                .map(|node| node.0 as i32)
                .unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_query_all", move |root: i32, selector: String| -> String {
            let guard = lock_host(&host);
            let ids: Vec<i32> = node_at(&guard.doc, root)
                .map(|root| {
                    query_selector_all(&guard.doc, root, &selector)
                        .into_iter()
                        .map(|node| node.0 as i32)
                        .collect()
                })
                .unwrap_or_default();
            serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string())
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_matches", move |id: i32, selector: String| -> bool {
            let guard = lock_host(&host);
            match node_at(&guard.doc, id) {
                Some(node) if guard.doc.is_element(node) => css_matches(&guard.doc, node, &selector),
                _ => false,
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_get_attr", move |id: i32, name: String| -> Option<String> {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .and_then(|node| guard.doc.get_attr(node, &name))
                .map(str::to_string)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_set_attr", move |id: i32,
                                       name: String,
                                       value: String|
              -> i32 {
            let mut guard = lock_host(&host);
            let Some(node) = node_at(&guard.doc, id) else {
                return -1;
            };
            let name = name.trim().to_ascii_lowercase();
            if name.is_empty() || name.len() > 64 || name.chars().any(|c| c.is_whitespace()) {
                return -1;
            }
            let value = truncate_text(&value, 4096);
            if guard.doc.get_attr(node, &name) == Some(value.as_str()) {
                return 0;
            }
            guard.doc.set_attr(node, &name, &value);
            guard.mark_dirty();
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_remove_attr", move |id: i32, name: String| -> i32 {
            let mut guard = lock_host(&host);
            let Some(node) = node_at(&guard.doc, id) else {
                return -1;
            };
            if !guard.doc.has_attr(node, &name) {
                return 0;
            }
            guard.doc.remove_attr(node, &name);
            guard.mark_dirty();
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_has_attr", move |id: i32, name: String| -> bool {
            let guard = lock_host(&host);
            node_at(&guard.doc, id)
                .map(|node| guard.doc.has_attr(node, &name))
                .unwrap_or(false)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_attr_names", move |id: i32| -> String {
            let guard = lock_host(&host);
            let names: Vec<String> = node_at(&guard.doc, id)
                .and_then(|node| guard.doc.attributes(node))
                .map(|attrs| attrs.keys().cloned().collect())
                .unwrap_or_default();
            serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_string())
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_document_element", move || -> i32 {
            let guard = lock_host(&host);
            guard
                .doc
                .document_element()
                .map(|node| node.0 as i32)
                .unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_head", move || -> i32 {
            let guard = lock_host(&host);
            guard.doc.head().map(|node| node.0 as i32).unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_body", move || -> i32 {
            let guard = lock_host(&host);
            guard.doc.body().map(|node| node.0 as i32).unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_get_title", move || -> String {
            let guard = lock_host(&host);
            guard.doc.title()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_set_title", move |value: String| -> i32 {
            let mut guard = lock_host(&host);
            let value = truncate_text(&value, 512);
            let root = guard.doc.root();
            let existing = guard
                .doc
                .get_elements_by_tag_name(root, "title")
                .into_iter()
                .next();
            let title = match existing {
                Some(title) => title,
                None => {
                    if guard.doc.len() >= guard.limits.max_nodes {
                        return -1;
                    }
                    let title = guard.doc.create_element("title");
                    if let Some(head) = guard.doc.head() {
                        let _ = guard.doc.append_child(head, title);
                    } else {
                        let _ = guard.doc.append_child(root, title);
                    }
                    title
                }
            };
            if guard.doc.text_content(title) != value {
                guard.doc.set_text_content(title, &value);
                guard.mark_dirty();
            }
            0
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_base_url", move || -> String {
            lock_host(&host).base_url.clone()
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_add_timer", move |id: i32,
                                        delay: f64,
                                        interval_flag: i32|
              -> bool {
            let mut guard = lock_host(&host);
            if id <= 0 || guard.timers.len() >= guard.limits.max_timers {
                return false;
            }
            let delay = if delay.is_finite() {
                delay.max(0.0).min(guard.limits.max_timer_delay_ms as f64) as u64
            } else {
                0
            };
            let delay = delay.clamp(
                guard.limits.min_timer_delay_ms,
                guard
                    .limits
                    .max_timer_delay_ms
                    .max(guard.limits.min_timer_delay_ms),
            );
            let due_ms = guard.clock_ms.saturating_add(delay);
            let interval_ms = if interval_flag != 0 { Some(delay) } else { None };
            guard.timers.insert(id as u32, TimerMeta { due_ms, interval_ms });
            true
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_clear_timer", move |id: i32| {
            if id > 0 {
                lock_host(&host).timers.remove(&(id as u32));
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_focus", move |id: i32| {
            let mut guard = lock_host(&host);
            if let Some(node) = node_at(&guard.doc, id) {
                guard.focused = Some(node);
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_blur", move || {
            lock_host(&host).focused = None;
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_focused", move || -> i32 {
            lock_host(&host).focused.map(|node| node.0 as i32).unwrap_or(-1)
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_report_error", move |message: String| {
            let mut guard = lock_host(&host);
            guard.push_error(ScriptError::new("script_error", truncate_text(&message, 240)));
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_log", move |level: String, message: String| {
            if level == "error" {
                let mut guard = lock_host(&host);
                guard.push_error(ScriptError::new("console", truncate_text(&message, 240)));
            }
        });
    }
    {
        let host = host.clone();
        set_fn!("__qt_fetch_start", move |raw: String, kind: String| -> String {
            let mut guard = lock_host(&host);
            let result = if guard.fetch_count >= guard.limits.max_fetches {
                serde_json::json!({ "ok": false, "error": "Fetch limit reached." })
            } else {
                match resolve_url(&guard.base_url, &raw) {
                    Ok(url) => {
                        let id = guard.next_fetch_id;
                        guard.next_fetch_id = guard.next_fetch_id.wrapping_add(1).max(1);
                        guard.fetch_count = guard.fetch_count.saturating_add(1);
                        guard.pending_fetches.push(FetchRequest {
                            id,
                            url,
                            kind: if kind == "xhr" {
                                "xhr".to_string()
                            } else {
                                "fetch".to_string()
                            },
                        });
                        serde_json::json!({ "ok": true, "id": id })
                    }
                    Err(message) => serde_json::json!({ "ok": false, "error": message }),
                }
            };
            result.to_string()
        });
    }
    let _ = watchdog;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(html: &str) -> ScriptSession {
        ScriptSession::new(
            html,
            &ScriptOptions {
                base_url: "https://example.com/page".to_string(),
                now_ms: 0,
                limits: ScriptLimits::default(),
            },
            HashMap::new(),
        )
        .expect("session")
    }

    #[test]
    fn inline_script_mutates_dom_and_marks_dirty() {
        let s = session(
            r#"<html><body><div id="out">before</div><script>
                document.getElementById('out').textContent = 'after';
                var p = document.createElement('p');
                p.id = 'extra';
                p.textContent = 'child';
                document.body.appendChild(p);
            </script></body></html>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        assert!(s.take_dirty());
        let doc = s.document();
        assert_eq!(doc.text_content(doc.get_element_by_id("out").unwrap()), "after");
        assert_eq!(doc.text_content(doc.get_element_by_id("extra").unwrap()), "child");
    }

    #[test]
    fn no_dom_change_script_does_not_mark_dirty() {
        let s = session(
            r#"<body><button id="b">Click</button><script>
                document.getElementById('b').addEventListener('click', function () {
                    var t = document.getElementById('b').textContent;
                    void t;
                });
            </script></body>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        assert!(!s.take_dirty());
        let doc = s.document();
        let button = doc.get_element_by_id("b").unwrap();
        s.click_node(button);
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        assert!(!s.take_dirty(), "no-op handler must not mark the DOM dirty");
    }

    #[test]
    fn event_handler_enables_button_and_submit_runs() {
        let s = session(
            r#"<body><form id="f"><input id="email" type="email"><button id="go" disabled>Sign in</button><p id="msg"></p></form>
            <script>
              var email = document.getElementById('email');
              var go = document.getElementById('go');
              email.addEventListener('input', function (e) {
                if (email.value.length > 0) go.disabled = false;
                else go.disabled = true;
              });
              document.getElementById('f').addEventListener('submit', function (e) {
                e.preventDefault();
                document.getElementById('msg').textContent = 'Submitted ' + email.value;
              });
            </script></body>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        let doc = s.document();
        let email = doc.get_element_by_id("email").unwrap();
        let go = doc.get_element_by_id("go").unwrap();
        let f = doc.get_element_by_id("f").unwrap();
        assert!(doc.has_attr(go, "disabled"));
        s.take_dirty();
        s.set_input_value(email, "ada@example.com");
        assert!(s.take_dirty());
        let doc = s.document();
        assert!(!doc.has_attr(doc.get_element_by_id("go").unwrap(), "disabled"));
        s.click_node(go);
        let doc = s.document();
        assert_eq!(
            doc.text_content(doc.get_element_by_id("msg").unwrap()),
            "Submitted ada@example.com"
        );
        let _ = f;
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
    }

    #[test]
    fn timers_fire_once_and_intervals_reschedule() {
        let s = session(
            r#"<body><p id="a">0</p><p id="b">0</p><script>
                var n = 0;
                document.addEventListener('DOMContentLoaded', function () {
                  setTimeout(function () { document.getElementById('a').textContent = 'once'; }, 20);
                  setInterval(function () {
                    n++;
                    document.getElementById('b').textContent = String(n);
                    if (n >= 2) clearInterval(2);
                  }, 30);
                });
            </script></body>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        assert!(!s.take_dirty());
        s.tick(10);
        let doc = s.document();
        assert_eq!(doc.text_content(doc.get_element_by_id("a").unwrap()), "0");
        s.tick(30);
        let doc = s.document();
        assert_eq!(doc.text_content(doc.get_element_by_id("a").unwrap()), "once");
        assert_eq!(doc.text_content(doc.get_element_by_id("b").unwrap()), "1");
        assert!(s.take_dirty());
        s.tick(60);
        let doc = s.document();
        assert_eq!(doc.text_content(doc.get_element_by_id("b").unwrap()), "2");
        assert!(s.take_dirty());
        s.tick(500);
        let doc = s.document();
        assert_eq!(doc.text_content(doc.get_element_by_id("b").unwrap()), "2");
        assert!(!s.take_dirty());
    }

    #[test]
    fn fetch_and_xhr_private_hosts_are_blocked_without_queueing() {
        let s = session(
            r#"<body><p id="out">waiting</p><script>
                window.fetchResult = 'pending';
                fetch('http://127.0.0.1/secret').then(function () {
                  window.fetchResult = 'unexpected';
                }).catch(function (err) {
                  window.fetchResult = err.message;
                  document.getElementById('out').textContent = 'fetch blocked';
                });
                var xhr = new XMLHttpRequest();
                xhr.open('GET', 'http://localhost:8080/data');
                xhr.onerror = function () { window.xhrError = true; };
                xhr.send();
                fetch('/api/data').then(function (r) { return r.text(); }).then(function (t) {
                  document.getElementById('out').textContent = t;
                });
                var badPort = fetch('https://example.com:8443/x').catch(function (e) { window.portError = e.message; });
            </script></body>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        let requests = s.take_fetch_requests();
        assert_eq!(requests.len(), 1, "only the public URL is queued: {requests:?}");
        assert_eq!(requests[0].url, "https://example.com/api/data");
        let doc = s.document();
        assert_eq!(
            doc.text_content(doc.get_element_by_id("out").unwrap()),
            "fetch blocked"
        );
        assert!(s.take_fetch_requests().is_empty());
    }

    #[test]
    fn external_script_plan_blocks_private_and_accepts_public() {
        let html = r#"<html><head>
            <script src="/app.js"></script>
            <script src="http://127.0.0.1/evil.js"></script>
            <script src="https://example.com:8443/badport.js"></script>
            <script type="application/json">{"x":1}</script>
            </head><body></body></html>"#;
        let plan = plan_external_scripts(html, "https://example.com/", &ScriptLimits::default());
        assert_eq!(plan.external_urls, vec!["https://example.com/app.js".to_string()]);
        let mut externals = HashMap::new();
        externals.insert(
            "https://example.com/app.js".to_string(),
            "document.body.textContent = 'external ok';".to_string(),
        );
        let s = ScriptSession::new(
            html,
            &ScriptOptions {
                base_url: "https://example.com/".to_string(),
                now_ms: 0,
                limits: ScriptLimits::default(),
            },
            externals,
        )
        .unwrap();
        assert_eq!(
            s.document()
                .body()
                .map(|b| s.document().text_content(b))
                .unwrap_or_default(),
            "external ok"
        );
        let kinds: Vec<String> = s.errors().into_iter().map(|e| e.kind).collect();
        assert!(kinds.iter().any(|k| k == "script_blocked"), "errors: {:?}", kinds);
        assert_eq!(kinds.iter().filter(|k| *k == "script_blocked").count(), 2);
    }

    #[test]
    fn runaway_script_is_stopped_by_watchdog() {
        let limits = ScriptLimits {
            watchdog_ms: 40,
            watchdog_ops: 50_000_000,
            ..ScriptLimits::default()
        };
        let s = ScriptSession::new(
            r#"<body><p id="x">still here</p><script>while (true) {}</script></body>"#,
            &ScriptOptions {
                base_url: "https://example.com/".to_string(),
                now_ms: 0,
                limits,
            },
            HashMap::new(),
        )
        .unwrap();
        assert!(s.is_stopped());
        assert!(s.stopped().unwrap().contains("Time limit"));
        assert!(s.errors().iter().any(|e| e.kind == "script_stopped"));
        let doc = s.document();
        assert_eq!(
            doc.text_content(doc.get_element_by_id("x").unwrap()),
            "still here"
        );
        // The session stays quiet and refuses more work.
        s.tick(10_000);
        s.click_node(NodeId(1));
        assert!(s.is_stopped());
    }

    #[test]
    fn script_errors_are_quiet_and_other_scripts_still_run() {
        let s = session(
            r#"<body><p id="x"></p><script>throw new Error('bad page');</script>
            <script>document.getElementById('x').textContent = 'second ran';</script>
            <script>syntax error here</script></body>"#,
        );
        assert!(!s.is_stopped());
        let errors = s.errors();
        assert!(errors.len() >= 2, "errors: {:?}", errors);
        assert!(errors.iter().any(|e| e.message.contains("bad page")));
        let doc = s.document();
        assert_eq!(
            doc.text_content(doc.get_element_by_id("x").unwrap()),
            "second ran"
        );
    }

    #[test]
    fn dom_bindings_query_attributes_classlist_style_and_inner_html() {
        let s = session(
            r#"<body><div id="box" class="a"><span data-x="1">one</span></div><script>
              var box = document.querySelector('#box');
              box.classList.add('live');
              box.classList.toggle('a');
              box.style.backgroundColor = '#ff0000';
              box.setAttribute('data-state', 'ready');
              box.querySelector('span').innerHTML = '<b>two</b><i>three</i>';
              var made = document.createElement('p');
              made.setAttribute('id', 'made');
              made.innerHTML = '<em>hello</em>';
              document.body.insertBefore(made, box);
            </script></body>"#,
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
        let doc = s.document();
        let box_el = doc.get_element_by_id("box").unwrap();
        assert_eq!(doc.class_name(box_el), "live");
        assert_eq!(doc.get_attr(box_el, "style"), Some("background-color: #ff0000"));
        assert_eq!(doc.get_attr(box_el, "data-state"), Some("ready"));
        let span = doc.get_elements_by_tag_name(box_el, "span")[0];
        assert_eq!(doc.text_content(span), "twothree");
        assert_eq!(
            doc.get_elements_by_tag_name(span, "b")[0].0,
            doc.elements(span)[0].0
        );
        let made = doc.get_element_by_id("made").unwrap();
        assert_eq!(doc.text_content(made), "hello");
        assert!(doc.get_elements_by_tag_name(made, "em").len() == 1);
        assert_eq!(doc.parent(made), doc.body());
    }

    #[test]
    fn fetch_delivery_resolves_promise_and_updates_dom() {
        let s = session(
            r#"<body><p id="out">loading</p><script>
              fetch('/data.txt').then(function (r) { return r.text(); }).then(function (t) {
                document.getElementById('out').textContent = t;
              });
            </script></body>"#,
        );
        assert!(!s.take_dirty());
        let requests = s.take_fetch_requests();
        assert_eq!(requests.len(), 1);
        s.deliver_fetch(
            requests[0].id,
            FetchDelivery {
                status: 200,
                body: "hello from proxy".to_string(),
                error: None,
            },
        );
        assert!(s.take_dirty());
        let doc = s.document();
        assert_eq!(
            doc.text_content(doc.get_element_by_id("out").unwrap()),
            "hello from proxy"
        );
        assert!(s.errors().is_empty(), "errors: {:?}", s.errors());
    }

    #[test]
    fn timer_and_node_limits_are_enforced() {
        let limits = ScriptLimits {
            max_timers: 2,
            max_nodes: 20,
            ..ScriptLimits::default()
        };
        let s = ScriptSession::new(
            r#"<body><script>
              setTimeout(function(){}, 10); setTimeout(function(){}, 10); setTimeout(function(){}, 10);
              for (var i = 0; i < 100; i++) { document.body.appendChild(document.createElement('div')); }
            </script></body>"#,
            &ScriptOptions {
                base_url: "https://example.com/".to_string(),
                now_ms: 0,
                limits,
            },
            HashMap::new(),
        )
        .unwrap();
        assert!(!s.is_stopped());
        let doc = s.document();
        assert!(doc.len() <= 20, "node count {}", doc.len());
    }
}
