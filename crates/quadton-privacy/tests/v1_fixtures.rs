//! Parity against blocklist and proxy-policy outputs captured from frozen v1.

use quadton_contracts::ProxyErrorCode;
use quadton_privacy::{
    blocklist::{BlockCategory, BlockMatch},
    build_request_headers, check_host_addresses, compile_blocklist, hostname_of, is_allowed_content_type,
    is_bot_challenge_response, is_private_ip, is_textual_content_type, match_blocklist,
    normalize_content_type, parse_blocklist, sanitize_response_headers, validate_target_url, Headers,
    ProxyLimits, BLOCKLIST_VERSION,
};
use serde_json::{json, Value};

macro_rules! fixture {
    ($name:literal) => {{
        let text = include_str!(concat!("../../../fixtures/v1/", $name));
        serde_json::from_str::<Value>(text).expect("valid fixture json")
    }};
}

fn code_from_str(code: &str) -> ProxyErrorCode {
    match code {
        "bad_url" => ProxyErrorCode::BadUrl,
        "blocked_scheme" => ProxyErrorCode::BlockedScheme,
        "blocked_port" => ProxyErrorCode::BlockedPort,
        "blocked_host" => ProxyErrorCode::BlockedHost,
        "blocked_private" => ProxyErrorCode::BlockedPrivate,
        "dns_error" => ProxyErrorCode::DnsError,
        "timeout" => ProxyErrorCode::Timeout,
        "too_large" => ProxyErrorCode::TooLarge,
        "too_many_redirects" => ProxyErrorCode::TooManyRedirects,
        "unsupported_type" => ProxyErrorCode::UnsupportedType,
        "upstream_error" => ProxyErrorCode::UpstreamError,
        "bot_challenge" => ProxyErrorCode::BotChallenge,
        "method_not_allowed" => ProxyErrorCode::MethodNotAllowed,
        "origin_not_allowed" => ProxyErrorCode::OriginNotAllowed,
        "missing_url" => ProxyErrorCode::MissingUrl,
        "rate_limited" => ProxyErrorCode::RateLimited,
        other => panic!("unknown proxy error code {other}"),
    }
}

fn category_from_str(category: &str) -> BlockCategory {
    match category {
        "ads" => BlockCategory::Ads,
        "analytics" => BlockCategory::Analytics,
        "trackers" => BlockCategory::Trackers,
        "social" => BlockCategory::Social,
        "fingerprinting" => BlockCategory::Fingerprinting,
        "custom" => BlockCategory::Custom,
        other => panic!("unknown category {other}"),
    }
}

fn headers_from_value(value: &Value) -> Headers {
    value
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
        .collect()
}

#[test]
fn blocklist_fixture_parity() {
    let data = fixture!("blocklist.json");
    assert_eq!(BLOCKLIST_VERSION, data["version"].as_str().unwrap());
    let labels = data["labels"].as_object().unwrap();
    for category in [
        BlockCategory::Ads,
        BlockCategory::Analytics,
        BlockCategory::Trackers,
        BlockCategory::Social,
        BlockCategory::Fingerprinting,
        BlockCategory::Custom,
    ] {
        assert_eq!(category.label(), labels[category.as_str()].as_str().unwrap());
    }

    let bundled = quadton_privacy::blocklist::bundled_blocklist();
    let expected = data["bundled"].as_array().unwrap();
    assert_eq!(bundled.len(), expected.len());
    for (entry, exp) in bundled.iter().zip(expected) {
        assert_eq!(entry.domain, exp["domain"].as_str().unwrap());
        assert_eq!(
            entry.category,
            category_from_str(exp["category"].as_str().unwrap())
        );
    }

    for case in data["parse"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let expected: Vec<String> = case["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(parse_blocklist(text), expected, "parse {text:?}");
    }

    let compiled = compile_blocklist([
        "tracker.example.org",
        "https://bad.example",
        "doubleclick.net",
        "",
    ]);
    assert_eq!(compiled.size, data["customSize"].as_u64().unwrap() as usize);
    for case in data["hosts"].as_array().unwrap() {
        let host = case["host"].as_str().unwrap();
        let expected = &case["expected"];
        match match_blocklist(host, &compiled) {
            Some(m) => {
                assert_eq!(
                    m,
                    BlockMatch {
                        domain: expected["domain"].as_str().unwrap().to_string(),
                        category: category_from_str(expected["category"].as_str().unwrap()),
                    },
                    "match {host:?}"
                );
            }
            None => assert!(expected.is_null(), "unexpected match for {host:?}"),
        }
    }
    for case in data["hostnameOf"].as_array().unwrap() {
        let url = case["url"].as_str().unwrap();
        assert_eq!(hostname_of(url), case["expected"].as_str().unwrap(), "{url}");
    }
}

#[test]
fn proxy_policy_fixture_parity() {
    let data = fixture!("proxy.json");
    for case in data["urls"].as_array().unwrap() {
        let raw = case["url"].as_str();
        let result = validate_target_url(raw, &ProxyLimits::default());
        match (result, case["ok"].as_bool().unwrap()) {
            (Ok(target), true) => {
                assert_eq!(target.href, case["href"].as_str().unwrap(), "{raw:?}");
            }
            (Err(code), false) => {
                assert_eq!(
                    code,
                    code_from_str(case["code"].as_str().unwrap()),
                    "validation code for {raw:?}"
                );
            }
            (r, expected_ok) => {
                panic!("unexpected validation result for {raw:?}: {r:?}, expected ok={expected_ok}")
            }
        }
    }
    for key in ["privateTrue", "privateFalse"] {
        for case in data[key].as_array().unwrap() {
            let ip = case["ip"].as_str().unwrap();
            assert_eq!(
                is_private_ip(ip),
                case["expected"].as_bool().unwrap(),
                "{key}: {ip:?}"
            );
        }
    }

    let request_headers = build_request_headers();
    let expected_headers = data["requestHeaders"].as_object().unwrap();
    assert_eq!(
        serde_json::to_value(&request_headers).unwrap(),
        data["requestHeaders"],
        "request headers"
    );
    assert_eq!(request_headers.len(), expected_headers.len());

    for case in data["contentTypes"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        let opt = if input.is_empty() { None } else { Some(input) };
        assert_eq!(
            is_allowed_content_type(opt),
            case["allowed"].as_bool().unwrap(),
            "allowed {input:?}"
        );
        assert_eq!(
            normalize_content_type(opt),
            case["normalized"].as_str().unwrap(),
            "normalized {input:?}"
        );
        assert_eq!(
            is_textual_content_type(opt),
            case["textual"].as_bool().unwrap(),
            "textual {input:?}"
        );
    }

    assert_eq!(
        serde_json::to_value(sanitize_response_headers(Some("text/html; charset=utf-8"), 1234)).unwrap(),
        data["responseHeaders"]
    );

    for case in data["botChallenge"].as_array().unwrap() {
        let headers = headers_from_value(&case["headers"]);
        let body = case["body"].as_str().unwrap().as_bytes();
        assert_eq!(
            is_bot_challenge_response(case["status"].as_u64().unwrap() as u16, &headers, body),
            case["expected"].as_bool().unwrap(),
            "bot challenge case {case}"
        );
    }
}

#[tokio::test]
async fn proxy_dns_fixture_parity() {
    let data = fixture!("proxy-dns.json");
    for case in data["cases"].as_array().unwrap() {
        let host = case["host"].as_str().unwrap().to_string();
        let addresses = &case["addresses"];
        let lookup_host = host.clone();
        let lookup = move |_host: String| {
            let addresses = addresses.clone();
            async move {
                if addresses == json!("error") {
                    Err(())
                } else {
                    Ok(addresses
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_str().unwrap().to_string())
                        .collect::<Vec<String>>())
                }
            }
        };
        let result = check_host_addresses(&lookup_host, lookup).await;
        let expected = &case["expected"];
        assert_eq!(result.ok, expected["ok"].as_bool().unwrap(), "{host}");
        if result.ok {
            let exp_addresses: Vec<String> = expected["addresses"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            assert_eq!(result.addresses, exp_addresses, "{host}");
        } else {
            assert_eq!(
                result.code,
                Some(code_from_str(expected["code"].as_str().unwrap())),
                "{host}"
            );
        }
    }
}
