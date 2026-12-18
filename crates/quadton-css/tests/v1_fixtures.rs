//! Parity against CSS outputs captured from the frozen v1 TypeScript engine.

use quadton_css::{
    color_to_css, compare_specificity, compute_style_tree, evaluate_length, expand_declaration,
    media_matches, parse_color, parse_css, parse_declaration_list, parse_nth, parse_selector_list,
    query_selector, query_selector_all, tokenize_css, CssRule, CssToken, CssTokenType, LengthContext,
    MediaEnv, StyleOptions,
};
use quadton_html::parse_html;
use serde_json::{json, Value};

fn fixture() -> Value {
    let text = include_str!("../../../fixtures/v1/css.json");
    serde_json::from_str(text).expect("valid css fixture json")
}

fn token_type_name(kind: CssTokenType) -> &'static str {
    match kind {
        CssTokenType::Ident => "ident",
        CssTokenType::Function => "function",
        CssTokenType::AtKeyword => "at-keyword",
        CssTokenType::Hash => "hash",
        CssTokenType::String => "string",
        CssTokenType::BadString => "bad-string",
        CssTokenType::Url => "url",
        CssTokenType::Number => "number",
        CssTokenType::Percentage => "percentage",
        CssTokenType::Dimension => "dimension",
        CssTokenType::Whitespace => "whitespace",
        CssTokenType::Colon => "colon",
        CssTokenType::Semicolon => "semicolon",
        CssTokenType::Comma => "comma",
        CssTokenType::LBracket => "[",
        CssTokenType::RBracket => "]",
        CssTokenType::LParen => "(",
        CssTokenType::RParen => ")",
        CssTokenType::LBrace => "{",
        CssTokenType::RBrace => "}",
        CssTokenType::Delim => "delim",
    }
}

fn token_matches(actual: &CssToken, expected: &Value) -> bool {
    if expected["type"].as_str() != Some(token_type_name(actual.kind)) {
        return false;
    }
    if expected["value"].as_str() != Some(actual.value.as_str()) {
        return false;
    }
    if expected["start"].as_u64() != Some(actual.start as u64)
        || expected["end"].as_u64() != Some(actual.end as u64)
    {
        return false;
    }
    if let Some(n) = expected.get("numeric").and_then(Value::as_f64) {
        match actual.numeric {
            Some(v) if (v - n).abs() < 1e-9 => {}
            _ => return false,
        }
    } else if expected.get("numeric").is_some_and(|v| !v.is_null()) {
        return false;
    }
    if let Some(unit) = expected.get("unit").and_then(Value::as_str) {
        if actual.unit.as_deref() != Some(unit) {
            return false;
        }
    }
    true
}

fn rule_summary(rules: &[CssRule]) -> Value {
    Value::Array(
        rules
            .iter()
            .map(|rule| match rule {
                CssRule::Style(s) => json!({
                    "type": "style",
                    "selectorText": s.selector_text,
                    "order": s.order,
                    "declarations": s.declarations.iter().map(|d| json!({
                        "property": d.property,
                        "value": d.value,
                        "important": d.important,
                    })).collect::<Vec<_>>(),
                }),
                CssRule::Media(m) => json!({
                    "type": "media",
                    "query": m.query,
                    "rules": rule_summary(&m.rules),
                }),
                CssRule::Other(o) => json!({
                    "type": "other",
                    "name": o.name,
                    "prelude": o.prelude,
                }),
            })
            .collect(),
    )
}

#[test]
fn css_tokenizer_parity() {
    let data = fixture();
    for case in data["tokens"].as_array().unwrap() {
        let css = case["css"].as_str().unwrap();
        let actual = tokenize_css(css);
        let expected = case["tokens"].as_array().unwrap();
        assert_eq!(actual.len(), expected.len(), "token count for {css:?}");
        for (a, e) in actual.iter().zip(expected) {
            assert!(token_matches(a, e), "token {a:?} != {e} for {css:?}");
        }
    }
}

#[test]
fn css_parser_and_shorthand_parity() {
    let data = fixture();
    let css = "\n  @import url(x.css);\n  @font-face { font-family: X; src: url(x.woff2); }\n  h1, .title { color: red; margin: 0 auto !important; }\n  @media (max-width: 600px) { h1 { font-size: 20px; } }\n  .broken { color: ; width 10px; }\n  div::before { content: \"x\"; }\n";
    let parsed = parse_css(css, 0);
    assert_eq!(rule_summary(&parsed.rules), data["stylesheetSummary"]);

    for case in data["declarations"].as_array().unwrap() {
        let block = case["block"].as_str().unwrap();
        let actual: Vec<Value> = parse_declaration_list(block)
            .iter()
            .map(|d| {
                json!({
                    "property": d.property,
                    "value": d.value,
                    "important": d.important,
                })
            })
            .collect();
        assert_eq!(
            Value::Array(actual),
            case["declarations"],
            "declarations for {block:?}"
        );
    }

    for case in data["shorthands"].as_array().unwrap() {
        let prop = case["prop"].as_str().unwrap();
        let value = case["value"].as_str().unwrap();
        let actual: Vec<Value> = expand_declaration(prop, value)
            .into_iter()
            .map(|d| json!({ "property": d.property, "value": d.value }))
            .collect();
        assert_eq!(Value::Array(actual), case["expected"], "expand {prop}: {value}");
    }
    let global: Vec<Value> = expand_declaration("margin", "inherit")
        .into_iter()
        .map(|d| json!({ "property": d.property, "value": d.value }))
        .collect();
    assert_eq!(Value::Array(global), data["expandGlobal"]);
}

#[test]
fn css_values_and_media_parity() {
    let data = fixture();
    for case in data["colors"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        match parse_color(input, None, "light") {
            Some(c) => {
                let e = &case["expected"];
                assert_eq!(e["r"].as_u64().unwrap() as u8, c.r, "{input}");
                assert_eq!(e["g"].as_u64().unwrap() as u8, c.g, "{input}");
                assert_eq!(e["b"].as_u64().unwrap() as u8, c.b, "{input}");
                assert!((e["a"].as_f64().unwrap() - c.a).abs() < 1e-9, "{input}");
            }
            None => assert!(case["expected"].is_null(), "{input}"),
        }
    }
    for case in data["colorCss"].as_array().unwrap() {
        let c = &case["rgba"];
        let rgba = quadton_css::Rgba {
            r: c["r"].as_u64().unwrap() as u8,
            g: c["g"].as_u64().unwrap() as u8,
            b: c["b"].as_u64().unwrap() as u8,
            a: c["a"].as_f64().unwrap(),
        };
        assert_eq!(color_to_css(rgba), case["expected"].as_str().unwrap());
    }
    for case in data["lengths"].as_array().unwrap() {
        let raw = case["raw"].as_str().unwrap();
        let c = &case["ctx"];
        let ctx = LengthContext {
            font_size: c["fontSize"].as_f64().unwrap(),
            root_font_size: c["rootFontSize"].as_f64().unwrap(),
            viewport_width: c["viewportWidth"].as_f64().unwrap(),
            viewport_height: c["viewportHeight"].as_f64().unwrap(),
            percent_base: c["percentBase"].as_f64(),
            container_width: None,
            container_height: None,
        };
        match evaluate_length(raw, ctx) {
            Some(v) => {
                let e = case["expected"].as_f64().expect("numeric expected");
                assert!((v - e).abs() < 1e-6, "{raw}: {v} != {e}");
            }
            None => assert!(case["expected"].is_null(), "{raw}"),
        }
    }
    for case in data["media"].as_array().unwrap() {
        let query = case["query"].as_str().unwrap();
        let env = MediaEnv {
            width: case["env"]["width"].as_f64().unwrap(),
            height: case["env"]["height"].as_f64().unwrap(),
            prefers_color_scheme: case["env"]["prefersColorScheme"].as_str().map(String::from),
        };
        assert_eq!(
            media_matches(query, &env),
            case["expected"].as_bool().unwrap(),
            "{query}"
        );
    }
}

#[test]
fn css_selectors_parity() {
    let data = fixture();
    for case in data["nth"].as_array().unwrap() {
        let raw = case["raw"].as_str().unwrap();
        match parse_nth(raw) {
            Some((a, b)) => assert_eq!(json!({ "a": a, "b": b }), case["expected"], "{raw}"),
            None => assert!(case["expected"].is_null(), "{raw}"),
        }
    }
    assert!(compare_specificity([1, 0, 0], [0, 9, 9]) > 0);
    assert_eq!(compare_specificity([0, 1, 1], [0, 1, 1]), 0);

    for case in data["selectors"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        let parsed = parse_selector_list(input);
        assert_eq!(parsed.len(), case["count"].as_u64().unwrap() as usize, "{input}");
        let expected = case["selectors"].as_array().unwrap();
        for (sel, exp) in parsed.iter().zip(expected) {
            let spec: Vec<Value> = sel.specificity.iter().map(|n| json!(n)).collect();
            assert_eq!(Value::Array(spec), exp["specificity"], "{input}");
        }
    }

    let doc = parse_html(data["selectorDocHtml"].as_str().unwrap());
    for (selector, expected) in data["selectorCounts"].as_object().unwrap() {
        let actual = query_selector_all(&doc, doc.root(), selector).len();
        assert_eq!(actual, expected.as_u64().unwrap() as usize, "{selector}");
    }
}

#[test]
fn css_computed_style_parity() {
    let data = fixture();
    for case in data["styles"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let html = case["html"].as_str().unwrap();
        let selector = case["selector"].as_str().unwrap();
        let doc = parse_html(html);
        let mut opts = StyleOptions::new(1000.0, 800.0);
        opts.extra_css = case["extraCss"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        if let Some(scheme) = case["opts"]["prefersColorScheme"].as_str() {
            opts.prefers_color_scheme = Some(scheme.to_string());
        }
        if let Some(w) = case["opts"]["viewportWidth"].as_f64() {
            opts.viewport_width = w;
        }
        let styles = compute_style_tree(&doc, &opts);
        let el = query_selector(&doc, doc.root(), selector).expect("selector matches");
        let style = styles.get(&el).expect("style computed");
        for (prop, expected) in case["expected"].as_object().unwrap() {
            let actual = style.get(prop);
            assert_eq!(actual, expected.as_str().unwrap(), "{name}: property {prop}");
        }
    }
}
