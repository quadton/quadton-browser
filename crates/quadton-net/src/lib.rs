//! Quadton native HTTP client and fetch proxy core.

use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use quadton_contracts::{ProxyErrorBody, ProxyErrorCode};
use quadton_privacy::{
    build_request_headers, client_ip, encode_uri_component, error_message, error_status,
    is_allowed_content_type, is_bot_challenge_response, is_private_ip, is_textual_content_type,
    origin_allowed, sanitize_response_headers, target_from_request_url, validate_target_url, Headers,
    ProxyLimits,
};
use reqwest::redirect::Policy;
use url::{Host, Url};

#[derive(Debug, Clone)]
pub enum FetchOutcome {
    Ok {
        status: u16,
        content_type: String,
        body: Vec<u8>,
        final_url: String,
        headers: Headers,
    },
    Fail {
        code: ProxyErrorCode,
        message: String,
    },
}

impl FetchOutcome {
    pub fn fail(code: ProxyErrorCode) -> Self {
        Self::Fail {
            code,
            message: error_message(code).to_string(),
        }
    }
}

fn reqwest_headers_to_map(headers: &reqwest::header::HeaderMap) -> Headers {
    let mut out = Headers::new();
    for (name, value) in headers.iter() {
        out.insert(
            name.as_str().to_ascii_lowercase(),
            String::from_utf8_lossy(value.as_bytes()).into_owned(),
        );
    }
    out
}

fn base_client_builder(limits: &ProxyLimits) -> reqwest::ClientBuilder {
    let timeout = Duration::from_millis(limits.timeout_ms);
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(timeout)
        .redirect(Policy::none())
        .no_proxy()
}

async fn resolve_target_addresses(
    target: &Url,
    limits: &ProxyLimits,
) -> Result<Vec<SocketAddr>, ProxyErrorCode> {
    let Some(host) = target.host() else {
        return Err(ProxyErrorCode::BadUrl);
    };
    let port = target.port_or_known_default().ok_or(ProxyErrorCode::BadUrl)?;
    match host {
        Host::Ipv4(v4) => Ok(vec![SocketAddr::new(IpAddr::V4(v4), port)]),
        Host::Ipv6(v6) => Ok(vec![SocketAddr::new(IpAddr::V6(v6), port)]),
        Host::Domain(domain) => {
            let lookup_host = domain.strip_suffix('.').unwrap_or(domain);
            let lookup = tokio::time::timeout(
                Duration::from_millis(limits.timeout_ms),
                tokio::net::lookup_host((lookup_host, port)),
            )
            .await
            .map_err(|_| ProxyErrorCode::Timeout)?
            .map_err(|_| ProxyErrorCode::DnsError)?;
            let addresses: Vec<SocketAddr> = lookup.collect();
            if addresses.is_empty() {
                return Err(ProxyErrorCode::DnsError);
            }
            for addr in &addresses {
                if is_private_ip(&addr.ip().to_string()) {
                    return Err(ProxyErrorCode::BlockedPrivate);
                }
            }
            Ok(addresses)
        }
    }
}

/// Fetch a validated URL, following and re-validating redirects.
pub async fn fetch_upstream(raw_url: &str, limits: &ProxyLimits) -> FetchOutcome {
    let mut current = raw_url.to_string();
    for hop in 0..=limits.max_redirects {
        let check = match validate_target_url(Some(&current), limits) {
            Ok(t) => t,
            Err(code) => return FetchOutcome::fail(code),
        };
        let addresses = match resolve_target_addresses(&check.url, limits).await {
            Ok(a) => a,
            Err(code) => return FetchOutcome::fail(code),
        };
        let mut builder = base_client_builder(limits);
        if let Some(Host::Domain(domain)) = check.url.host() {
            builder = builder.resolve_to_addrs(domain, &addresses);
        }
        let client = match builder.build() {
            Ok(c) => c,
            Err(_) => return FetchOutcome::fail(ProxyErrorCode::UpstreamError),
        };
        let mut request_headers = reqwest::header::HeaderMap::new();
        for (name, value) in build_request_headers() {
            if let (Ok(name), Ok(value)) = (
                reqwest::header::HeaderName::from_bytes(name.as_bytes()),
                reqwest::header::HeaderValue::from_str(&value),
            ) {
                request_headers.insert(name, value);
            }
        }
        let response = match client
            .get(check.url.clone())
            .headers(request_headers)
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                let code = if err.is_timeout() {
                    ProxyErrorCode::Timeout
                } else {
                    ProxyErrorCode::UpstreamError
                };
                return FetchOutcome::fail(code);
            }
        };
        let status = response.status().as_u16();
        let headers = reqwest_headers_to_map(response.headers());
        if (300..400).contains(&status) && headers.contains_key("location") {
            if hop == limits.max_redirects {
                return FetchOutcome::fail(ProxyErrorCode::TooManyRedirects);
            }
            let location = headers.get("location").map(String::as_str).unwrap_or("");
            let next = match check.url.join(location) {
                Ok(url) => url,
                Err(_) => return FetchOutcome::fail(ProxyErrorCode::BadUrl),
            };
            current = next.to_string();
            continue;
        }
        if let Some(declared) = headers
            .get("content-length")
            .and_then(|v| v.trim().parse::<u64>().ok())
        {
            if declared > limits.max_bytes as u64 {
                return FetchOutcome::fail(ProxyErrorCode::TooLarge);
            }
        }
        let mut body: Vec<u8> = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(c) => c,
                Err(err) => {
                    return FetchOutcome::fail(if err.is_timeout() {
                        ProxyErrorCode::Timeout
                    } else {
                        ProxyErrorCode::UpstreamError
                    });
                }
            };
            if body.len() + chunk.len() > limits.max_bytes {
                return FetchOutcome::fail(ProxyErrorCode::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        if is_bot_challenge_response(status, &headers, &body) {
            return FetchOutcome::fail(ProxyErrorCode::BotChallenge);
        }
        let content_type = headers.get("content-type").cloned().unwrap_or_default();
        if !is_allowed_content_type(Some(&content_type)) {
            return FetchOutcome::fail(ProxyErrorCode::UnsupportedType);
        }
        if is_textual_content_type(Some(&content_type)) && body.len() > limits.max_html_bytes {
            return FetchOutcome::fail(ProxyErrorCode::TooLarge);
        }
        let mut response_headers = Headers::new();
        response_headers.insert("content-type".into(), content_type.clone());
        return FetchOutcome::Ok {
            status,
            content_type,
            body,
            final_url: check.href,
            headers: response_headers,
        };
    }
    FetchOutcome::fail(ProxyErrorCode::TooManyRedirects)
}

pub trait Fetcher: Send + Sync {
    fn fetch<'a>(
        &'a self,
        url: String,
        limits: ProxyLimits,
    ) -> Pin<Box<dyn Future<Output = FetchOutcome> + Send + 'a>>;
}

pub struct ReqwestFetcher;

impl Fetcher for ReqwestFetcher {
    fn fetch<'a>(
        &'a self,
        url: String,
        limits: ProxyLimits,
    ) -> Pin<Box<dyn Future<Output = FetchOutcome> + Send + 'a>> {
        Box::pin(async move { fetch_upstream(&url, &limits).await })
    }
}

#[derive(Debug, Clone)]
pub struct ProxyRequest {
    pub method: String,
    pub url: String,
    pub headers: Headers,
    pub remote_addr: Option<String>,
}

impl ProxyRequest {
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            method: "GET".into(),
            url: url.into(),
            headers: Headers::new(),
            remote_addr: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProxyResponse {
    pub status: u16,
    pub headers: Headers,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
struct RateWindow {
    count: u32,
    reset_at: Instant,
}

pub struct ProxyHandler {
    limits: ProxyLimits,
    allowed_origins: Vec<String>,
    fetcher: Arc<dyn Fetcher>,
    windows: Mutex<HashMap<String, RateWindow>>,
}

impl ProxyHandler {
    pub fn new(limits: ProxyLimits, allowed_origins: Vec<String>, fetcher: Arc<dyn Fetcher>) -> Self {
        let normalized = allowed_origins
            .into_iter()
            .map(|o| o.trim().to_ascii_lowercase())
            .filter(|o| !o.is_empty())
            .collect();
        Self {
            limits,
            allowed_origins: normalized,
            fetcher,
            windows: Mutex::new(HashMap::new()),
        }
    }

    pub fn default_handler() -> Self {
        let origins = std::env::var("QUADTON_ALLOWED_ORIGINS")
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        Self::new(quadton_privacy::DEFAULT_LIMITS, origins, Arc::new(ReqwestFetcher))
    }

    fn take_token(&self, ip: &str) -> (bool, u64) {
        let window = Duration::from_millis(self.limits.rate_window_ms);
        let now = Instant::now();
        let mut windows = match self.windows.lock() {
            Ok(w) => w,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut entry = match windows.get(ip) {
            Some(existing) if now < existing.reset_at => *existing,
            _ => {
                let fresh = RateWindow {
                    count: 0,
                    reset_at: now + window,
                };
                windows.insert(ip.to_string(), fresh);
                fresh
            }
        };
        if windows.len() > 5000 {
            windows.retain(|_, value| now < value.reset_at);
            if windows.len() > 5000 {
                windows.clear();
                windows.insert(ip.to_string(), entry);
            }
        }
        entry.count = entry.count.saturating_add(1);
        windows.insert(ip.to_string(), entry);
        let remaining = entry.reset_at.saturating_duration_since(now).as_secs_f64();
        let retry_after = ((remaining.ceil()) as u64).max(1);
        (entry.count <= self.limits.rate_max, retry_after)
    }

    fn send_error(&self, code: ProxyErrorCode, extra: &[(&str, &str)]) -> ProxyResponse {
        let payload = ProxyErrorBody {
            error: code,
            message: error_message(code).to_string(),
        };
        let body = serde_json::to_vec(&payload).unwrap_or_default();
        let mut headers = Headers::new();
        headers.insert("content-type".into(), "application/json; charset=utf-8".into());
        headers.insert("content-length".into(), body.len().to_string());
        headers.insert("cache-control".into(), "no-store".into());
        headers.insert("x-content-type-options".into(), "nosniff".into());
        headers.insert("referrer-policy".into(), "no-referrer".into());
        for (k, v) in extra {
            headers.insert((*k).to_string(), (*v).to_string());
        }
        ProxyResponse {
            status: error_status(code),
            headers,
            body,
        }
    }

    /// Handle one proxy request. Only GET is supported.
    pub async fn handle(&self, req: ProxyRequest) -> ProxyResponse {
        if !req.method.eq_ignore_ascii_case("GET") {
            return self.send_error(ProxyErrorCode::MethodNotAllowed, &[("allow", "GET")]);
        }
        if !origin_allowed(&req.headers, &self.allowed_origins) {
            return self.send_error(ProxyErrorCode::OriginNotAllowed, &[]);
        }
        if self.limits.rate_max > 0 {
            let ip = client_ip(&req.headers, req.remote_addr.as_deref());
            let (allowed, retry_after) = self.take_token(&ip);
            if !allowed {
                let retry = retry_after.to_string();
                return self.send_error(
                    ProxyErrorCode::RateLimited,
                    &[("x-quadton-error", "rate_limited"), ("retry-after", &retry)],
                );
            }
        }
        let target = match target_from_request_url(Some(&req.url)) {
            Ok(t) => t,
            Err(code) => return self.send_error(code, &[]),
        };
        let check = match validate_target_url(Some(&target), &self.limits) {
            Ok(c) => c,
            Err(code) => {
                return self.send_error(code, &[("x-quadton-error", code.as_str())]);
            }
        };
        let result = self.fetcher.fetch(check.href.clone(), self.limits).await;
        match result {
            FetchOutcome::Fail { code, .. } => self.send_error(code, &[("x-quadton-error", code.as_str())]),
            FetchOutcome::Ok {
                status,
                content_type,
                body,
                final_url,
                ..
            } => {
                let mut headers = sanitize_response_headers(Some(&content_type), body.len());
                headers.insert("x-quadton-upstream-status".into(), status.to_string());
                headers.insert(
                    "x-quadton-final-url".into(),
                    encode_uri_component(if final_url.is_empty() {
                        &check.href
                    } else {
                        &final_url
                    }),
                );
                let status = if (200..600).contains(&status) { status } else { 502 };
                ProxyResponse {
                    status,
                    headers,
                    body,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quadton_privacy::DEFAULT_LIMITS;

    struct FnFetcher<F>(F);

    impl<F> Fetcher for FnFetcher<F>
    where
        F: Fn(String) -> FetchOutcome + Send + Sync,
    {
        fn fetch<'a>(
            &'a self,
            url: String,
            _limits: ProxyLimits,
        ) -> Pin<Box<dyn Future<Output = FetchOutcome> + Send + 'a>> {
            let outcome = (self.0)(url);
            Box::pin(async move { outcome })
        }
    }

    fn ok_handler<F>(limits: ProxyLimits, origins: Vec<&str>, f: F) -> ProxyHandler
    where
        F: Fn(String) -> FetchOutcome + Send + Sync + 'static,
    {
        ProxyHandler::new(
            limits,
            origins.into_iter().map(String::from).collect(),
            Arc::new(FnFetcher(f)),
        )
    }

    fn headers(pairs: &[(&str, &str)]) -> Headers {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn response_json(res: &ProxyResponse) -> serde_json::Value {
        serde_json::from_slice(&res.body).expect("json body")
    }

    fn ok_fetch(url: String) -> FetchOutcome {
        FetchOutcome::Ok {
            status: 200,
            content_type: "text/html; charset=utf-8".into(),
            body: b"<h1>Hello</h1>".to_vec(),
            final_url: url,
            headers: Headers::new(),
        }
    }

    #[tokio::test]
    async fn returns_proxy_errors_for_blocked_and_invalid_targets() {
        let handler = ok_handler(DEFAULT_LIMITS, vec![], |_| panic!("fetch must not be called"));
        for (url, status, code) in [
            ("/api/proxy?url=http://127.0.0.1/", 403, "blocked_private"),
            ("/api/proxy?url=javascript:alert(1)", 400, "blocked_scheme"),
            ("/api/proxy?url=http://localhost/", 403, "blocked_host"),
            ("/api/proxy?url=ftp://example.com/", 400, "blocked_scheme"),
            ("/api/proxy", 400, "missing_url"),
            ("/api/proxy?url=not-a-url", 400, "bad_url"),
        ] {
            let mut req = ProxyRequest::get(url);
            req.headers = headers(&[("host", "localhost:3000")]);
            let res = handler.handle(req).await;
            assert_eq!(res.status, status, "{url}");
            assert_eq!(response_json(&res)["error"], code, "{url}");
            assert_eq!(
                res.headers.get("x-quadton-error").map(String::as_str),
                Some(code),
                "{url}"
            );
            assert_eq!(
                res.headers.get("cache-control").map(String::as_str),
                Some("no-store"),
                "{url}"
            );
        }
    }

    #[tokio::test]
    async fn rejects_non_get_methods_and_cross_origin_browser_requests() {
        let handler = ok_handler(DEFAULT_LIMITS, vec![], |_| panic!("fetch must not be called"));
        let mut post = ProxyRequest::get("/api/proxy?url=https://example.com/");
        post.method = "POST".into();
        let res = handler.handle(post).await;
        assert_eq!(res.status, 405);
        assert_eq!(res.headers.get("allow").map(String::as_str), Some("GET"));

        let mut cross = ProxyRequest::get("/api/proxy?url=https://example.com/");
        cross.headers = headers(&[("host", "app.example"), ("origin", "https://evil.example")]);
        let res = handler.handle(cross).await;
        assert_eq!(res.status, 403);
        assert_eq!(response_json(&res)["error"], "origin_not_allowed");
    }

    #[tokio::test]
    async fn allows_same_origin_configured_origins_and_non_browser_requests() {
        let calls: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let calls_clone = Arc::clone(&calls);
        let handler = ok_handler(DEFAULT_LIMITS, vec!["https://quadton.app"], move |url| {
            calls_clone.lock().unwrap().push(url.clone());
            FetchOutcome::Ok {
                status: 200,
                content_type: "text/html; charset=utf-8".into(),
                body: b"<h1>Hello</h1>".to_vec(),
                final_url: url,
                headers: Headers::new(),
            }
        });
        for h in [
            headers(&[("host", "localhost:3000"), ("origin", "http://localhost:3000")]),
            headers(&[("host", "x.test"), ("origin", "https://quadton.app")]),
            headers(&[("host", "x.test")]),
        ] {
            let mut req = ProxyRequest::get("/api/proxy?url=https%3A%2F%2Fexample.com%2F");
            req.headers = h;
            let res = handler.handle(req).await;
            assert_eq!(res.status, 200);
            assert_eq!(res.body, b"<h1>Hello</h1>");
        }
        assert_eq!(
            calls.lock().unwrap().as_slice(),
            &[
                "https://example.com/".to_string(),
                "https://example.com/".to_string(),
                "https://example.com/".to_string()
            ]
        );
        let mut req = ProxyRequest::get("/api/proxy?url=https://example.com/");
        req.headers = headers(&[("host", "x.test")]);
        let res = handler.handle(req).await;
        assert_eq!(
            res.headers.get("content-type").map(String::as_str),
            Some("text/html; charset=utf-8")
        );
        assert_eq!(
            res.headers.get("x-quadton-upstream-status").map(String::as_str),
            Some("200")
        );
        assert_eq!(
            res.headers.get("x-quadton-final-url").map(String::as_str),
            Some("https%3A%2F%2Fexample.com%2F")
        );
        assert!(!res.headers.contains_key("set-cookie"));
    }

    #[tokio::test]
    async fn maps_upstream_failures_to_proxy_errors() {
        for (code, status) in [
            (ProxyErrorCode::DnsError, 502),
            (ProxyErrorCode::Timeout, 504),
            (ProxyErrorCode::TooLarge, 413),
            (ProxyErrorCode::UnsupportedType, 415),
            (ProxyErrorCode::BlockedPrivate, 403),
            (ProxyErrorCode::TooManyRedirects, 508),
            (ProxyErrorCode::UpstreamError, 502),
        ] {
            let handler = ok_handler(DEFAULT_LIMITS, vec![], move |_| FetchOutcome::fail(code));
            let res = handler
                .handle(ProxyRequest::get("/api/proxy?url=https://example.com/"))
                .await;
            assert_eq!(res.status, status, "{code:?}");
            assert_eq!(response_json(&res)["error"], code.as_str());
        }
    }

    #[tokio::test]
    async fn limits_requests_per_client_ip_and_reports_retry_after() {
        let handler = ok_handler(
            ProxyLimits {
                rate_max: 2,
                rate_window_ms: 60_000,
                ..DEFAULT_LIMITS
            },
            vec![],
            ok_fetch,
        );
        let run = |ip: &'static str| {
            let handler = &handler;
            async move {
                let mut req = ProxyRequest::get("/api/proxy?url=https%3A%2F%2Fexample.com%2F");
                req.headers = headers(&[("host", "x.test"), ("x-forwarded-for", ip)]);
                handler.handle(req).await
            }
        };
        assert_eq!(run("203.0.113.5").await.status, 200);
        assert_eq!(run("203.0.113.5").await.status, 200);
        let limited = run("203.0.113.5").await;
        assert_eq!(limited.status, 429);
        assert_eq!(response_json(&limited)["error"], "rate_limited");
        assert_eq!(
            limited.headers.get("x-quadton-error").map(String::as_str),
            Some("rate_limited")
        );
        let retry: u64 = limited
            .headers
            .get("retry-after")
            .unwrap()
            .parse()
            .expect("numeric retry-after");
        assert!(retry > 0);
        // A different client address still has its own window.
        assert_eq!(run("203.0.113.6").await.status, 200);
    }
}
