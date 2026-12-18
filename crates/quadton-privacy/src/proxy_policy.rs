//! Proxy policy: URL validation, private address checks, headers, content types,
//! bot-challenge detection and request-origin helpers.

use std::collections::BTreeMap;
use std::future::Future;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;

use quadton_contracts::ProxyErrorCode;
use regex::Regex;
use url::{Host, Url};

pub type Headers = BTreeMap<String, String>;

#[derive(Debug, Clone, Copy)]
pub struct ProxyLimits {
    pub timeout_ms: u64,
    pub max_bytes: usize,
    pub max_html_bytes: usize,
    pub max_redirects: usize,
    pub max_url_length: usize,
    pub rate_window_ms: u64,
    pub rate_max: u32,
}

impl Default for ProxyLimits {
    fn default() -> Self {
        Self {
            timeout_ms: 10_000,
            max_bytes: 16 * 1024 * 1024,
            max_html_bytes: 12 * 1024 * 1024,
            max_redirects: 5,
            max_url_length: 2048,
            rate_window_ms: 60_000,
            rate_max: 300,
        }
    }
}

pub const DEFAULT_LIMITS: ProxyLimits = ProxyLimits {
    timeout_ms: 10_000,
    max_bytes: 16 * 1024 * 1024,
    max_html_bytes: 12 * 1024 * 1024,
    max_redirects: 5,
    max_url_length: 2048,
    rate_window_ms: 60_000,
    rate_max: 300,
};

pub const USER_AGENT: &str =
    "QuadtonBrowser/1.0 (alpha; privacy-first; +https://github.com/quadton/quadton-browser)";

const BLOCKED_HOSTNAMES: &[&str] = &[
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata",
    "metadata.google.internal",
    "metadata.goog",
    "instance-data",
    "instance-data.ec2.internal",
    "kubernetes.default",
    "kubernetes.default.svc",
];

const BLOCKED_SUFFIXES: &[&str] = &[
    ".localhost",
    ".local",
    ".internal",
    ".localdomain",
    ".home.arpa",
    ".lan",
    ".intranet",
    ".corp",
    ".test.invalid",
];

/// HTTP status returned to the browser for an error code.
pub fn error_status(code: ProxyErrorCode) -> u16 {
    match code {
        ProxyErrorCode::BadUrl | ProxyErrorCode::BlockedScheme | ProxyErrorCode::BlockedPort => 400,
        ProxyErrorCode::MissingUrl => 400,
        ProxyErrorCode::BlockedHost | ProxyErrorCode::BlockedPrivate => 403,
        ProxyErrorCode::BotChallenge => 403,
        ProxyErrorCode::MethodNotAllowed => 405,
        ProxyErrorCode::OriginNotAllowed => 403,
        ProxyErrorCode::DnsError => 502,
        ProxyErrorCode::Timeout => 504,
        ProxyErrorCode::TooLarge => 413,
        ProxyErrorCode::TooManyRedirects => 508,
        ProxyErrorCode::UnsupportedType => 415,
        ProxyErrorCode::UpstreamError => 502,
        ProxyErrorCode::RateLimited => 429,
    }
}

pub fn error_message(code: ProxyErrorCode) -> &'static str {
    match code {
        ProxyErrorCode::BadUrl => "The address is not valid.",
        ProxyErrorCode::BlockedScheme => "Only http and https addresses can be loaded.",
        ProxyErrorCode::BlockedPort => "Only the standard web ports 80 and 443 are allowed.",
        ProxyErrorCode::BlockedHost => "This host name is blocked by the proxy.",
        ProxyErrorCode::BlockedPrivate => "Local and private network addresses are blocked.",
        ProxyErrorCode::DnsError => {
            "The site name could not be resolved. Check the address or your connection."
        }
        ProxyErrorCode::Timeout => "The site took too long to respond.",
        ProxyErrorCode::TooLarge => "The page is larger than the proxy download limit.",
        ProxyErrorCode::TooManyRedirects => "The site redirected too many times.",
        ProxyErrorCode::UnsupportedType => "This file type cannot be loaded in the browser.",
        ProxyErrorCode::UpstreamError => "The site could not be reached.",
        ProxyErrorCode::BotChallenge => "This site blocks automated access.",
        ProxyErrorCode::MethodNotAllowed => "Only GET requests are supported.",
        ProxyErrorCode::OriginNotAllowed => "Cross-origin requests to the proxy are not allowed.",
        ProxyErrorCode::MissingUrl => "No address was given.",
        ProxyErrorCode::RateLimited => "Too many requests from this address. Wait a moment and try again.",
    }
}

/// Case-insensitive header lookup. Returns the first matching value.
pub fn header_value(headers: &Headers, name: &str) -> String {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

fn is_private_v4([a, b, c, _]: [u8; 4]) -> bool {
    if a == 0 {
        return true;
    }
    if a == 10 {
        return true;
    }
    if a == 100 && (64..=127).contains(&b) {
        return true;
    }
    if a == 127 {
        return true;
    }
    if a == 169 && b == 254 {
        return true;
    }
    if a == 172 && (16..=31).contains(&b) {
        return true;
    }
    if a == 192 && b == 0 && c == 0 {
        return true;
    }
    if a == 192 && b == 0 && c == 2 {
        return true;
    }
    if a == 192 && b == 168 {
        return true;
    }
    if a == 198 && (b == 18 || b == 19) {
        return true;
    }
    if a == 198 && b == 51 && c == 100 {
        return true;
    }
    if a == 203 && b == 0 && c == 113 {
        return true;
    }
    if a >= 224 {
        return true;
    }
    false
}

fn ipv6_private(bytes: &[u8; 16]) -> bool {
    if bytes.iter().all(|&x| x == 0) {
        return true; // ::
    }
    if bytes[..15].iter().all(|&x| x == 0) && bytes[15] == 1 {
        return true; // ::1
    }
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d)
    if bytes[..10].iter().all(|&x| x == 0)
        && ((bytes[10] == 0xff && bytes[11] == 0xff) || (bytes[10] == 0 && bytes[11] == 0))
        && is_private_v4([bytes[12], bytes[13], bytes[14], bytes[15]])
    {
        return true;
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if bytes[0] == 0x00
        && bytes[1] == 0x64
        && bytes[2] == 0xff
        && bytes[3] == 0x9b
        && bytes[4..12].iter().all(|&x| x == 0)
        && is_private_v4([bytes[12], bytes[13], bytes[14], bytes[15]])
    {
        return true;
    }
    if (bytes[0] & 0xfe) == 0xfc {
        return true; // fc00::/7 unique local
    }
    if bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80 {
        return true; // fe80::/10 link-local
    }
    if bytes[0] == 0xff {
        return true; // multicast
    }
    if bytes[0] == 0x01 && bytes[1] == 0x00 && bytes[2] == 0 && bytes[3] == 0 {
        return true; // discard 100::/64
    }
    if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x0d && bytes[3] == 0xb8 {
        return true; // 2001:db8::/32 docs
    }
    if bytes[0] == 0x20 && bytes[1] == 0x02 {
        // 6to4: check embedded IPv4
        if is_private_v4([bytes[2], bytes[3], bytes[4], bytes[5]]) {
            return true;
        }
    }
    false
}

/// True when `ip` is private, loopback, link-local, multicast or reserved.
/// Unparseable input is treated as private (fail closed).
pub fn is_private_ip(ip: &str) -> bool {
    if ip.is_empty() {
        return true;
    }
    let mut host = ip.trim();
    if host.starts_with('[') && host.ends_with(']') && host.len() >= 2 {
        host = &host[1..host.len() - 1];
    }
    if let Some(zone) = host.find('%') {
        host = &host[..zone];
    }
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return is_private_v4(v4.octets());
    }
    if let Ok(v6) = host.parse::<Ipv6Addr>() {
        return ipv6_private(&v6.octets());
    }
    true
}

#[derive(Debug, Clone)]
pub struct ValidatedTarget {
    pub url: Url,
    pub href: String,
}

/// Validate a target URL without network access.
pub fn validate_target_url(
    raw: Option<&str>,
    limits: &ProxyLimits,
) -> Result<ValidatedTarget, ProxyErrorCode> {
    let Some(raw) = raw else {
        return Err(ProxyErrorCode::MissingUrl);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ProxyErrorCode::MissingUrl);
    }
    if trimmed.chars().count() > limits.max_url_length {
        return Err(ProxyErrorCode::BadUrl);
    }
    let url = match Url::parse(trimmed) {
        Ok(url) => url,
        Err(_) => {
            static SCHEME: OnceLock<Regex> = OnceLock::new();
            let re = SCHEME.get_or_init(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9+.\-]*:").unwrap());
            if re.is_match(trimmed) {
                let scheme = trimmed.split(':').next().unwrap_or("").to_ascii_lowercase();
                if scheme != "http" && scheme != "https" {
                    return Err(ProxyErrorCode::BlockedScheme);
                }
            }
            return Err(ProxyErrorCode::BadUrl);
        }
    };
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(ProxyErrorCode::BlockedScheme);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ProxyErrorCode::BadUrl);
    }
    if let Some(port) = url.port() {
        if port != 80 && port != 443 {
            return Err(ProxyErrorCode::BlockedPort);
        }
        if (scheme == "http" && port == 443) || (scheme == "https" && port == 80) {
            return Err(ProxyErrorCode::BlockedPort);
        }
    }
    match url.host() {
        None => Err(ProxyErrorCode::BadUrl),
        Some(Host::Ipv4(v4)) => {
            if is_private_ip(&v4.to_string()) {
                Err(ProxyErrorCode::BlockedPrivate)
            } else {
                let href = url.to_string();
                Ok(ValidatedTarget { url, href })
            }
        }
        Some(Host::Ipv6(v6)) => {
            if is_private_ip(&v6.to_string()) {
                Err(ProxyErrorCode::BlockedPrivate)
            } else {
                let href = url.to_string();
                Ok(ValidatedTarget { url, href })
            }
        }
        Some(Host::Domain(host)) => {
            let host_lower = host.to_ascii_lowercase();
            let host = host_lower.strip_suffix('.').unwrap_or(&host_lower);
            if host.is_empty() || host.contains('%') || host.chars().any(|c| c.is_whitespace()) {
                return Err(ProxyErrorCode::BadUrl);
            }
            if BLOCKED_HOSTNAMES.contains(&host)
                || BLOCKED_SUFFIXES.iter().any(|suffix| host.ends_with(suffix))
            {
                return Err(ProxyErrorCode::BlockedHost);
            }
            if !host.contains('.') {
                return Err(ProxyErrorCode::BlockedHost);
            }
            let href = url.to_string();
            Ok(ValidatedTarget { url, href })
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostCheck {
    pub ok: bool,
    pub addresses: Vec<String>,
    pub code: Option<ProxyErrorCode>,
}

/// Resolve a host name and make sure none of its addresses are private.
pub async fn check_host_addresses<F, Fut>(_hostname: &str, lookup: F) -> HostCheck
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<Vec<String>, ()>>,
{
    let addresses = match lookup(_hostname.to_string()).await {
        Ok(addresses) => addresses,
        Err(()) => {
            return HostCheck {
                ok: false,
                addresses: Vec::new(),
                code: Some(ProxyErrorCode::DnsError),
            }
        }
    };
    if addresses.is_empty() {
        return HostCheck {
            ok: false,
            addresses: Vec::new(),
            code: Some(ProxyErrorCode::DnsError),
        };
    }
    for address in &addresses {
        if is_private_ip(address) {
            return HostCheck {
                ok: false,
                addresses: Vec::new(),
                code: Some(ProxyErrorCode::BlockedPrivate),
            };
        }
    }
    HostCheck {
        ok: true,
        addresses,
        code: None,
    }
}

/// Headers sent upstream. No cookies, no referer, always DNT + GPC.
pub fn build_request_headers() -> Headers {
    let mut h = Headers::new();
    for (k, v) in [
        ("user-agent", USER_AGENT),
        (
            "accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,text/css,*/*;q=0.5",
        ),
        ("accept-language", "en;q=0.9"),
        ("accept-encoding", "identity"),
        ("dnt", "1"),
        ("sec-gpc", "1"),
        ("pragma", "no-cache"),
        ("cache-control", "no-cache"),
    ] {
        h.insert(k.to_string(), v.to_string());
    }
    h
}

fn allowed_content_type(base: &str) -> Option<&'static str> {
    Some(match base {
        "text/html" => "text/html; charset=utf-8",
        "application/xhtml+xml" => "text/html; charset=utf-8",
        "text/css" => "text/css; charset=utf-8",
        "text/plain" => "text/plain; charset=utf-8",
        "text/xml" => "application/xml; charset=utf-8",
        "application/xml" => "application/xml; charset=utf-8",
        "application/json" => "application/json; charset=utf-8",
        "image/png" => "image/png",
        "image/jpeg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/avif" => "image/avif",
        "image/bmp" => "image/bmp",
        "image/svg+xml" => "image/svg+xml",
        "image/x-icon" => "image/x-icon",
        "image/vnd.microsoft.icon" => "image/vnd.microsoft.icon",
        "font/woff" => "font/woff",
        "font/woff2" => "font/woff2",
        "font/ttf" => "font/ttf",
        "application/pdf" => "application/pdf",
        "application/zip" => "application/zip",
        "application/octet-stream" => "application/octet-stream",
        _ => return None,
    })
}

fn base_content_type(content_type: Option<&str>) -> String {
    content_type
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

/// True when the upstream content type may pass through the proxy.
pub fn is_allowed_content_type(content_type: Option<&str>) -> bool {
    if content_type.is_none_or(|c| c.trim().is_empty()) {
        return false;
    }
    let base = base_content_type(content_type);
    allowed_content_type(&base).is_some()
}

pub fn normalize_content_type(content_type: Option<&str>) -> String {
    let base = base_content_type(content_type);
    allowed_content_type(&base)
        .unwrap_or("application/octet-stream")
        .to_string()
}

/// Response headers sent to the browser. Everything from upstream is dropped.
pub fn sanitize_response_headers(upstream_content_type: Option<&str>, byte_length: usize) -> Headers {
    let mut h = Headers::new();
    for (k, v) in [
        ("content-type", normalize_content_type(upstream_content_type)),
        ("content-length", byte_length.to_string()),
        ("cache-control", "no-store".to_string()),
        ("x-content-type-options", "nosniff".to_string()),
        ("referrer-policy", "no-referrer".to_string()),
        (
            "content-security-policy",
            "default-src 'none'; style-src 'unsafe-inline'; sandbox".to_string(),
        ),
        ("cross-origin-resource-policy", "same-origin".to_string()),
        ("x-quadton-proxy", "1".to_string()),
    ] {
        h.insert(k.to_string(), v);
    }
    h
}

pub fn is_textual_content_type(content_type: Option<&str>) -> bool {
    let base = base_content_type(content_type);
    base == "text/html"
        || base == "application/xhtml+xml"
        || base == "text/css"
        || base == "text/plain"
        || base == "application/json"
        || base.ends_with("xml")
}

/// True when an upstream response is a bot challenge or CAPTCHA page.
pub fn is_bot_challenge_response(status: u16, headers: &Headers, body: &[u8]) -> bool {
    if status != 403 && status != 429 && status != 503 {
        return false;
    }
    let mitigated = header_value(headers, "cf-mitigated").to_ascii_lowercase();
    if mitigated.contains("challenge") {
        return true;
    }
    let prefix = &body[..body.len().min(16384)];
    let text = String::from_utf8_lossy(prefix).to_ascii_lowercase();
    if text.is_empty() {
        return false;
    }
    if text.contains("just a moment")
        && (text.contains("cloudflare") || text.contains("challenge") || text.contains("cf-chl"))
    {
        return true;
    }
    static MARKERS: OnceLock<Regex> = OnceLock::new();
    let markers = MARKERS.get_or_init(|| {
        Regex::new(r"cf-chl|challenge-platform|checking your browser|verify you are human|attention required|captcha")
            .unwrap()
    });
    markers.is_match(&text)
}

/// Extract the first client address from proxy headers.
pub fn client_ip(headers: &Headers, remote_addr: Option<&str>) -> String {
    let fwd = header_value(headers, "x-forwarded-for");
    let first = fwd.split(',').next().unwrap_or("").trim();
    if !first.is_empty() {
        return first.to_string();
    }
    let real = header_value(headers, "x-real-ip").trim().to_string();
    if !real.is_empty() {
        return real;
    }
    match remote_addr {
        Some(addr) if !addr.is_empty() => addr.to_string(),
        _ => "unknown".to_string(),
    }
}

fn url_host_port(url: &Url) -> String {
    let host = match url.host() {
        Some(Host::Ipv4(v4)) => v4.to_string(),
        Some(Host::Ipv6(v6)) => format!("[{}]", v6),
        Some(Host::Domain(domain)) => domain.to_string(),
        None => return String::new(),
    };
    let authority = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    };
    authority.to_ascii_lowercase()
}

fn is_loopback_authority(authority: &str) -> bool {
    static LOOPBACK: OnceLock<Regex> = OnceLock::new();
    let re = LOOPBACK.get_or_init(|| Regex::new(r"^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$").unwrap());
    re.is_match(authority)
}

/// Check whether the browser Origin header is same-origin or explicitly allowed.
pub fn origin_allowed(headers: &Headers, extra_origins: &[String]) -> bool {
    let origin = header_value(headers, "origin");
    if origin.is_empty() {
        return true;
    }
    let Ok(parsed) = Url::parse(&origin) else {
        return false;
    };
    let origin_host = url_host_port(&parsed);
    if origin_host.is_empty() {
        return false;
    }
    let host = header_value(headers, "host").to_ascii_lowercase();
    if !host.is_empty() && origin_host == host {
        return true;
    }
    let origin_lower = origin.to_ascii_lowercase();
    if extra_origins.iter().any(|allowed| {
        allowed.eq_ignore_ascii_case(&origin_lower) || allowed.eq_ignore_ascii_case(&origin_host)
    }) {
        return true;
    }
    if is_loopback_authority(&origin_host) && is_loopback_authority(&host) {
        return true;
    }
    false
}

/// Extract the `url` query parameter from a proxy request URL.
pub fn target_from_request_url(request_url: Option<&str>) -> Result<String, ProxyErrorCode> {
    let raw = request_url.unwrap_or("/");
    let base = Url::parse("http://proxy.local").map_err(|_| ProxyErrorCode::BadUrl)?;
    let parsed = base.join(raw).map_err(|_| ProxyErrorCode::BadUrl)?;
    let target = parsed
        .query_pairs()
        .find(|(k, _)| k == "url")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    Ok(target)
}

/// JavaScript-compatible encodeURIComponent.
pub fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for byte in input.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')') {
            out.push(ch);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 15) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn validate(raw: &str) -> Result<ValidatedTarget, ProxyErrorCode> {
        validate_target_url(Some(raw), &DEFAULT_LIMITS)
    }

    #[test]
    fn accepts_public_http_and_https_urls() {
        let ok = validate("https://example.com/").unwrap();
        assert_eq!(ok.href, "https://example.com/");
        assert!(validate("http://example.com/path?q=1#x").is_ok());
        assert!(validate("https://EXAMPLE.COM:443/").is_ok());
        assert!(validate("http://example.com:80/").is_ok());
    }

    #[test]
    fn rejects_other_schemes_and_malformed_input() {
        for bad in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "ftp://example.com/",
            "data:text/html,hi",
            "gopher://x",
            "chrome://settings",
            "view-source:https://x.com",
        ] {
            assert_eq!(validate(bad).unwrap_err(), ProxyErrorCode::BlockedScheme, "{bad}");
        }
        let long = format!("https://example.com/{}", "a".repeat(3000));
        for bad in [
            "",
            "   ",
            "not a url",
            "https://",
            "http://exa mple.com/",
            "https://user:pass@example.com/",
            long.as_str(),
        ] {
            assert!(validate(bad).is_err(), "{bad}");
        }
        assert_eq!(
            validate_target_url(None, &DEFAULT_LIMITS).unwrap_err(),
            ProxyErrorCode::MissingUrl
        );
        for bad in [
            "http://example.com:8080/",
            "https://example.com:22/",
            "http://example.com:443/",
            "https://example.com:80/",
        ] {
            assert_eq!(validate(bad).unwrap_err(), ProxyErrorCode::BlockedPort, "{bad}");
        }
    }

    #[test]
    fn blocks_local_and_private_hosts_by_name_and_literal_ip() {
        for bad in [
            "http://localhost/",
            "http://LOCALHOST./",
            "http://foo.localhost/",
            "http://printer.local/",
            "http://db.internal/",
            "http://metadata.google.internal/",
            "http://intranet/",
            "http://127.0.0.1/",
            "http://127.1/",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://0.0.0.0/",
            "http://10.1.2.3/",
            "http://172.16.0.1/",
            "http://172.31.255.255/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://[::1]/",
            "http://[::]/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:10.0.0.1]/",
        ] {
            let result = validate(bad);
            assert!(result.is_err(), "{bad}");
            let code = result.unwrap_err();
            assert!(
                matches!(
                    code,
                    ProxyErrorCode::BlockedHost | ProxyErrorCode::BlockedPrivate | ProxyErrorCode::BadUrl
                ),
                "{bad}: {code:?}"
            );
        }
        assert!(validate("http://93.184.216.34/").is_ok());
        assert!(validate("http://[2606:2800:220:1:248:1893:25c8:1946]/").is_ok());
    }

    #[test]
    fn classifies_ipv4_ranges() {
        for ip in [
            "0.0.0.0",
            "10.0.0.1",
            "100.64.0.1",
            "100.127.255.255",
            "127.0.0.1",
            "127.255.255.254",
            "169.254.1.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.1",
            "192.0.2.5",
            "192.168.0.1",
            "198.18.0.1",
            "198.51.100.2",
            "203.0.113.9",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            assert!(is_private_ip(ip), "{ip}");
        }
        for ip in [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "172.15.255.255",
            "172.32.0.0",
            "100.63.255.255",
            "100.128.0.0",
            "192.169.0.1",
            "11.0.0.1",
        ] {
            assert!(!is_private_ip(ip), "{ip}");
        }
    }

    #[test]
    fn classifies_ipv6_ranges_and_embedded_ipv4() {
        for ip in [
            "::",
            "::1",
            "fe80::1",
            "febf::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.1.1",
            "64:ff9b::10.0.0.1",
            "2001:db8::1",
            "100::1",
        ] {
            assert!(is_private_ip(ip), "{ip}");
        }
        for ip in [
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "::ffff:8.8.8.8",
            "64:ff9b::8.8.8.8",
        ] {
            assert!(!is_private_ip(ip), "{ip}");
        }
    }

    #[test]
    fn fails_closed_for_garbage_ip_input() {
        assert!(is_private_ip(""));
        assert!(is_private_ip("not-an-ip"));
        assert!(is_private_ip("999.1.1.1"));
    }

    #[tokio::test]
    async fn dns_checks_accept_public_answers() {
        let res = check_host_addresses("example.com", |_| async {
            Ok::<Vec<String>, ()>(vec!["93.184.216.34".to_string()])
        })
        .await;
        assert!(res.ok);
        assert_eq!(res.addresses, vec!["93.184.216.34"]);
    }

    #[tokio::test]
    async fn dns_checks_block_private_answers() {
        let res = check_host_addresses("evil.test", |_| async {
            Ok::<Vec<String>, ()>(vec!["93.184.216.34".into(), "127.0.0.1".into()])
        })
        .await;
        assert!(!res.ok);
        assert_eq!(res.code, Some(ProxyErrorCode::BlockedPrivate));
        let v6 = check_host_addresses("evil.test", |_| async {
            Ok::<Vec<String>, ()>(vec!["::1".into()])
        })
        .await;
        assert!(!v6.ok);
        assert_eq!(v6.code, Some(ProxyErrorCode::BlockedPrivate));
    }

    #[tokio::test]
    async fn dns_checks_report_failures() {
        let res = check_host_addresses("nope.invalid", |_| async { Err::<Vec<String>, ()>(()) }).await;
        assert!(!res.ok);
        assert_eq!(res.code, Some(ProxyErrorCode::DnsError));
        let empty =
            check_host_addresses("nope.invalid", |_| async { Ok::<Vec<String>, ()>(Vec::new()) }).await;
        assert!(!empty.ok);
        assert_eq!(empty.code, Some(ProxyErrorCode::DnsError));
    }

    #[test]
    fn sends_privacy_headers_and_no_cookies_or_referer() {
        let h = build_request_headers();
        assert_eq!(h.get("dnt").map(String::as_str), Some("1"));
        assert_eq!(h.get("sec-gpc").map(String::as_str), Some("1"));
        assert!(h.get("user-agent").unwrap().contains("QuadtonBrowser"));
        assert!(!h.contains_key("cookie"));
        assert!(!h.contains_key("referer"));
        assert!(!h.contains_key("origin"));
        assert_eq!(h.get("accept-encoding").map(String::as_str), Some("identity"));
    }

    #[test]
    fn filters_content_types() {
        assert!(is_allowed_content_type(Some("text/html; charset=ISO-8859-1")));
        assert!(is_allowed_content_type(Some("text/css")));
        assert!(is_allowed_content_type(Some("image/png")));
        assert!(is_allowed_content_type(Some("image/svg+xml")));
        assert!(is_allowed_content_type(Some("application/pdf")));
        assert!(!is_allowed_content_type(Some("application/x-shockwave-flash")));
        assert!(!is_allowed_content_type(Some("text/javascript")));
        assert!(!is_allowed_content_type(Some("")));
        assert!(!is_allowed_content_type(None));
        assert_eq!(
            normalize_content_type(Some("TEXT/HTML; charset=utf-8")),
            "text/html; charset=utf-8"
        );
        assert_eq!(normalize_content_type(Some("image/webp")), "image/webp");
        assert!(is_textual_content_type(Some("text/html")));
        assert!(!is_textual_content_type(Some("image/png")));
    }

    #[test]
    fn strips_dangerous_upstream_headers() {
        let h = sanitize_response_headers(Some("text/html; charset=utf-8"), 1234);
        assert_eq!(h.get("content-type").unwrap(), "text/html; charset=utf-8");
        assert_eq!(h.get("content-length").unwrap(), "1234");
        assert_eq!(h.get("cache-control").unwrap(), "no-store");
        assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(h.get("referrer-policy").unwrap(), "no-referrer");
        assert!(h
            .get("content-security-policy")
            .unwrap()
            .contains("default-src 'none'"));
        assert!(!h.contains_key("set-cookie"));
        assert!(!h.contains_key("location"));
        assert!(!h.contains_key("server"));
        assert!(!h.contains_key("x-powered-by"));
        assert!(!h.contains_key("strict-transport-security"));
        let mut keys: Vec<&str> = h.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "cache-control",
                "content-length",
                "content-security-policy",
                "content-type",
                "cross-origin-resource-policy",
                "referrer-policy",
                "x-content-type-options",
                "x-quadton-proxy",
            ]
        );
    }

    #[test]
    fn detects_bot_challenges() {
        let mut headers = Headers::new();
        assert!(!is_bot_challenge_response(200, &headers, b"Just a moment"));
        assert!(!is_bot_challenge_response(403, &headers, b"forbidden"));
        assert!(is_bot_challenge_response(
            403,
            &headers,
            b"<title>Just a moment...</title> Cloudflare challenge"
        ));
        headers.insert("cf-mitigated".into(), "challenge".into());
        assert!(is_bot_challenge_response(503, &headers, b""));
    }

    #[test]
    fn checks_origins_and_extracts_request_targets() {
        let mut h = Headers::new();
        h.insert("origin".into(), "https://evil.example".into());
        h.insert("host".into(), "app.example".into());
        assert!(!origin_allowed(&h, &[]));
        h.insert("origin".into(), "https://app.example".into());
        assert!(origin_allowed(&h, &[]));
        h.insert("origin".into(), "http://localhost:3000".into());
        h.insert("host".into(), "localhost:3000".into());
        assert!(origin_allowed(&h, &[]));
        h.insert("origin".into(), "https://quadton.app".into());
        assert!(origin_allowed(&h, &["https://quadton.app".into()]));
        h.remove("origin");
        assert!(origin_allowed(&h, &[]));

        assert_eq!(
            target_from_request_url(Some("/api/proxy?url=https%3A%2F%2Fexample.com%2F")).unwrap(),
            "https://example.com/"
        );
        assert_eq!(target_from_request_url(Some("/api/proxy")).unwrap(), "");
        assert!(target_from_request_url(Some("http://[bad")).is_err());
        assert_eq!(
            encode_uri_component("https://example.com/a b"),
            "https%3A%2F%2Fexample.com%2Fa%20b"
        );
    }
}
