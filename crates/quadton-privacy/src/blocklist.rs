//! Bundled tracker/ad blocklist, hosts-list parsing and domain matching.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use crate::blocklist_data::BUNDLED_BLOCKLIST;

pub const BLOCKLIST_VERSION: &str = "2026.12";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BlockCategory {
    Ads,
    Analytics,
    Trackers,
    Social,
    Fingerprinting,
    Custom,
}

impl BlockCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ads => "ads",
            Self::Analytics => "analytics",
            Self::Trackers => "trackers",
            Self::Social => "social",
            Self::Fingerprinting => "fingerprinting",
            Self::Custom => "custom",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Ads => "Advertising",
            Self::Analytics => "Analytics",
            Self::Trackers => "Tracking",
            Self::Social => "Social trackers",
            Self::Fingerprinting => "Fingerprinting",
            Self::Custom => "Custom list",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockEntry {
    pub domain: String,
    pub category: BlockCategory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockMatch {
    pub domain: String,
    pub category: BlockCategory,
}

/// Curated bundled list (first category wins on duplicates).
pub fn bundled_blocklist() -> Vec<BlockEntry> {
    BUNDLED_BLOCKLIST
        .iter()
        .map(|(domain, category)| BlockEntry {
            domain: (*domain).to_string(),
            category: *category,
        })
        .collect()
}

/// Parse a hosts-format or plain-domain list. Returns normalized domains.
pub fn parse_blocklist(text: &str) -> Vec<String> {
    static HOSTS_IPS: OnceLock<Regex> = OnceLock::new();
    let hosts_ip = HOSTS_IPS
        .get_or_init(|| Regex::new(r"^(0\.0\.0\.0|127\.0\.0\.1|::|::1|0\.0\.0\.0\.0\.0\.0\.0)$").unwrap());
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw_line in text.split('\n') {
        let raw_line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let line = strip_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let candidates: Vec<&str> = if parts.len() > 1 && hosts_ip.is_match(parts[0]) {
            parts[1..].to_vec()
        } else if parts.len() == 1 {
            parts
        } else {
            continue;
        };
        for c in candidates {
            if let Some(domain) = normalize_domain(c) {
                if seen.insert(domain.clone()) {
                    out.push(domain);
                }
            }
        }
    }
    out
}

fn strip_comment(line: &str) -> &str {
    let mut cut = line.len();
    if let Some(i) = line.find('#') {
        cut = cut.min(i);
    }
    if let Some(i) = line.find('!') {
        cut = cut.min(i);
    }
    &line[..cut]
}

pub fn normalize_domain(input: &str) -> Option<String> {
    static IPV4: OnceLock<Regex> = OnceLock::new();
    let ipv4 = IPV4.get_or_init(|| Regex::new(r"^\d+(\.\d+)+$").unwrap());
    static DOMAIN: OnceLock<Regex> = OnceLock::new();
    let domain_re = DOMAIN.get_or_init(|| {
        Regex::new(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$").unwrap()
    });
    let mut d = input.trim().to_ascii_lowercase();
    if let Some(rest) = d.strip_prefix("*.") {
        d = rest.to_string();
    }
    d = d.trim_start_matches('.').to_string();
    d = d.trim_end_matches('.').to_string();
    if d.is_empty() || d.len() > 253 {
        return None;
    }
    if d == "localhost" || d.contains('/') || d.contains(':') || d.chars().any(|c| c.is_whitespace()) {
        return None;
    }
    if ipv4.is_match(&d) {
        return None;
    }
    if !domain_re.is_match(&d) {
        return None;
    }
    Some(d)
}

#[derive(Debug, Clone)]
pub struct CompiledBlocklist {
    pub domains: HashSet<String>,
    pub categories: HashMap<String, BlockCategory>,
    pub size: usize,
}

/// Combine bundled entries with extra custom domains into a matcher.
pub fn compile_blocklist<I, S>(extra_domains: I) -> CompiledBlocklist
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut domains = HashSet::new();
    let mut categories = HashMap::new();
    for (domain, category) in BUNDLED_BLOCKLIST {
        domains.insert((*domain).to_string());
        categories.insert((*domain).to_string(), *category);
    }
    for raw in extra_domains {
        if let Some(norm) = normalize_domain(raw.as_ref()) {
            domains.insert(norm.clone());
            categories.entry(norm).or_insert(BlockCategory::Custom);
        }
    }
    let size = domains.len();
    CompiledBlocklist {
        domains,
        categories,
        size,
    }
}

impl Default for CompiledBlocklist {
    fn default() -> Self {
        compile_blocklist(Vec::<String>::new())
    }
}

/// Return the blocklist rule that matches `hostname`, or None.
/// A rule matches the domain itself and every subdomain.
pub fn match_blocklist(hostname: &str, blocklist: &CompiledBlocklist) -> Option<BlockMatch> {
    let lower = hostname.to_ascii_lowercase();
    let host = lower.strip_suffix('.').unwrap_or(&lower);
    if host.is_empty() {
        return None;
    }
    let mut candidate = host;
    loop {
        if blocklist.domains.contains(candidate) {
            let category = blocklist
                .categories
                .get(candidate)
                .copied()
                .unwrap_or(BlockCategory::Custom);
            return Some(BlockMatch {
                domain: candidate.to_string(),
                category,
            });
        }
        let dot = candidate.find('.')?;
        candidate = &candidate[dot + 1..];
    }
}

/// Extract the host name of a URL for blocking decisions.
pub fn hostname_of(url: &str) -> String {
    static HOST_RE: OnceLock<Regex> = OnceLock::new();
    let re = HOST_RE.get_or_init(|| Regex::new(r"(?i)^https?://([^/?#]+)").unwrap());
    let Some(caps) = re.captures(url.trim()) else {
        return String::new();
    };
    let authority = caps.get(1).map(|m| m.as_str()).unwrap_or("");
    let after_at = authority.rsplit('@').next().unwrap_or("");
    if let Some(rest) = after_at.strip_prefix('[') {
        return match rest.find(']') {
            Some(end) => after_at[..end + 2].to_ascii_lowercase(),
            None => after_at.to_ascii_lowercase(),
        };
    }
    after_at.split(':').next().unwrap_or("").to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curated_blocklist_is_non_trivial_and_unique() {
        let list = bundled_blocklist();
        assert!(list.len() > 100);
        let unique: HashSet<&str> = list.iter().map(|e| e.domain.as_str()).collect();
        assert_eq!(unique.len(), list.len());
        let version_re = Regex::new(r"^\d{4}\.\d{2}$").unwrap();
        assert!(version_re.is_match(BLOCKLIST_VERSION));
    }

    #[test]
    fn contains_known_trackers_across_categories() {
        let compiled = compile_blocklist(Vec::<String>::new());
        let m = |h: &str| match_blocklist(h, &compiled);
        assert_eq!(
            m("doubleclick.net"),
            Some(BlockMatch {
                domain: "doubleclick.net".into(),
                category: BlockCategory::Ads
            })
        );
        assert_eq!(
            m("www.google-analytics.com"),
            Some(BlockMatch {
                domain: "google-analytics.com".into(),
                category: BlockCategory::Analytics
            })
        );
        assert_eq!(
            m("static.ads-twitter.com"),
            Some(BlockMatch {
                domain: "static.ads-twitter.com".into(),
                category: BlockCategory::Social
            })
        );
        assert_eq!(
            m("ads-twitter.com"),
            Some(BlockMatch {
                domain: "ads-twitter.com".into(),
                category: BlockCategory::Social
            })
        );
        assert_eq!(m("fpjs.io").unwrap().category, BlockCategory::Fingerprinting);
        assert_eq!(m("connect.facebook.net").unwrap().category, BlockCategory::Social);
        for entry in bundled_blocklist() {
            assert!(!entry.category.label().is_empty());
        }
    }

    #[test]
    fn matches_subdomains_but_not_lookalikes() {
        let compiled = compile_blocklist(Vec::<String>::new());
        assert_eq!(
            match_blocklist("a.b.doubleclick.net", &compiled).map(|m| m.domain),
            Some("doubleclick.net".to_string())
        );
        assert_eq!(match_blocklist("notdoubleclick.net", &compiled), None);
        assert_eq!(match_blocklist("doubleclick.net.example.com", &compiled), None);
        assert_eq!(match_blocklist("example.com", &compiled), None);
        assert_eq!(match_blocklist("", &compiled), None);
        assert_eq!(
            match_blocklist("DOUBLECLICK.NET.", &compiled).map(|m| m.domain),
            Some("doubleclick.net".to_string())
        );
    }

    #[test]
    fn merges_custom_domains_and_labels_them_custom() {
        let compiled = compile_blocklist([
            "tracker.example.org",
            "https://bad.example",
            "doubleclick.net",
            "",
        ]);
        assert!(compiled.domains.contains("tracker.example.org"));
        assert!(compiled.domains.contains("doubleclick.net"));
        assert_eq!(
            compiled.categories.get("doubleclick.net"),
            Some(&BlockCategory::Ads)
        );
        assert_eq!(
            match_blocklist("sub.tracker.example.org", &compiled),
            Some(BlockMatch {
                domain: "tracker.example.org".into(),
                category: BlockCategory::Custom
            })
        );
        assert_eq!(compiled.size, bundled_blocklist().len() + 1);
    }

    #[test]
    fn parses_hosts_files_plain_lists_and_comments() {
        let text = [
            "# comment line",
            "! adblock style comment",
            "0.0.0.0 ads.example.com",
            "127.0.0.1 tracker.example.net  # trailing comment",
            "::1 ipv6.example.org",
            "plain.example.org",
            "*.wild.example.org",
            ".dot.example.org",
            "0.0.0.0 localhost",
            "0.0.0.0 0.0.0.0",
            "bad line with too many words here",
            "not a domain!",
            "",
        ]
        .join("\n");
        let out = parse_blocklist(&text);
        for expected in [
            "ads.example.com",
            "tracker.example.net",
            "ipv6.example.org",
            "plain.example.org",
            "wild.example.org",
            "dot.example.org",
        ] {
            assert!(out.contains(&expected.to_string()), "missing {expected}");
        }
        assert!(!out.contains(&"localhost".to_string()));
        assert!(!out.contains(&"0.0.0.0".to_string()));
        assert!(!out.contains(&"bad".to_string()));
        assert_eq!(out.len(), 6);
    }

    #[test]
    fn deduplicates_and_lowercases() {
        let out = parse_blocklist("0.0.0.0 ADS.Example.com\nads.example.com\nADS.EXAMPLE.COM\n");
        assert_eq!(out, vec!["ads.example.com"]);
    }

    #[test]
    fn handles_empty_input_and_crlf() {
        assert!(parse_blocklist("").is_empty());
        assert!(parse_blocklist("\r\n# only comments\r\n").is_empty());
        assert_eq!(
            parse_blocklist("0.0.0.0 a.example.com\r\n0.0.0.0 b.example.com\r\n"),
            vec!["a.example.com", "b.example.com"]
        );
    }

    #[test]
    fn extracts_hosts_from_urls() {
        assert_eq!(hostname_of("https://Example.com:443/path"), "example.com");
        assert_eq!(
            hostname_of("http://user:pass@sub.example.org/x"),
            "sub.example.org"
        );
        assert_eq!(hostname_of("http://[::1]:8080/"), "[::1]");
        assert_eq!(hostname_of("quadton://settings"), "");
        assert_eq!(hostname_of("not a url"), "");
    }
}
