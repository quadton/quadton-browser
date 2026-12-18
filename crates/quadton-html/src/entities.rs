//! HTML character reference decoding.

use crate::entities_data::NAMED_ENTITIES;

pub const ENTITY_COUNT: usize = crate::entities_data::ENTITY_COUNT;

fn named(name: &str) -> Option<&'static str> {
    NAMED_ENTITIES
        .binary_search_by(|(key, _)| key.cmp(&name))
        .ok()
        .map(|idx| NAMED_ENTITIES[idx].1)
}

fn from_code_point(code: u32) -> char {
    if code == 0 || code > 0x10FFFF {
        return '\u{FFFD}';
    }
    let mapped = match code {
        0x80 => 0x20AC,
        0x82 => 0x201A,
        0x83 => 0x0192,
        0x84 => 0x201E,
        0x85 => 0x2026,
        0x86 => 0x2020,
        0x87 => 0x2021,
        0x88 => 0x02C6,
        0x89 => 0x2030,
        0x8A => 0x0160,
        0x8B => 0x2039,
        0x8C => 0x0152,
        0x8E => 0x017D,
        0x91 => 0x2018,
        0x92 => 0x2019,
        0x93 => 0x201C,
        0x94 => 0x201D,
        0x95 => 0x2022,
        0x96 => 0x2013,
        0x97 => 0x2014,
        0x98 => 0x02DC,
        0x99 => 0x2122,
        0x9A => 0x0161,
        0x9B => 0x203A,
        0x9C => 0x0153,
        0x9E => 0x017E,
        0x9F => 0x0178,
        other => other,
    };
    char::from_u32(mapped).unwrap_or('\u{FFFD}')
}

fn is_legacy(name: &str) -> bool {
    matches!(
        name,
        "amp"
            | "lt"
            | "gt"
            | "quot"
            | "nbsp"
            | "copy"
            | "reg"
            | "AMP"
            | "LT"
            | "GT"
            | "QUOT"
            | "COPY"
            | "REG"
    )
}

/// Decode HTML character references. `in_attribute` applies the rule that a
/// legacy reference without `;` must not be followed by `=` or an alphanumeric.
pub fn decode_entities(input: &str, in_attribute: bool) -> String {
    if input.is_empty() || !input.contains('&') {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < len {
        let Some(rel) = input[i..].find('&') else {
            out.push_str(&input[i..]);
            break;
        };
        let amp = i + rel;
        out.push_str(&input[i..amp]);
        i = amp + 1;
        if i >= len {
            out.push('&');
            break;
        }
        if bytes[i] == b'#' {
            let mut j = i + 1;
            let hex = j < len && (bytes[j] == b'x' || bytes[j] == b'X');
            if hex {
                j += 1;
            }
            let start_digits = j;
            while j < len
                && (if hex {
                    bytes[j].is_ascii_hexdigit()
                } else {
                    bytes[j].is_ascii_digit()
                })
            {
                j += 1;
            }
            if j == start_digits {
                out.push('&');
                continue;
            }
            let digits = &input[start_digits..j];
            let radix = if hex { 16 } else { 10 };
            let code = u32::from_str_radix(digits, radix).unwrap_or(0x110000);
            if j < len && bytes[j] == b';' {
                j += 1;
            }
            out.push(from_code_point(code));
            i = j;
            continue;
        }
        if !bytes[i].is_ascii_alphabetic() {
            out.push('&');
            continue;
        }
        let name_start = i;
        i += 1;
        while i < len && bytes[i].is_ascii_alphanumeric() && i - name_start < 32 {
            i += 1;
        }
        let name = &input[name_start..i];
        if name.len() < 2 {
            out.push('&');
            continue;
        }
        let semi = i < len && bytes[i] == b';';
        let mut value = if semi { named(name) } else { None };
        let mut consumed = name.len() + usize::from(semi);
        if value.is_none() && !semi {
            for plen in (2..=name.len().min(6)).rev() {
                let prefix = &name[..plen];
                if !is_legacy(prefix) {
                    continue;
                }
                let rest = name[plen..]
                    .chars()
                    .next()
                    .or_else(|| input[name_start + plen..].chars().next());
                if in_attribute
                    && rest
                        .map(|c| c == '=' || c.is_ascii_alphanumeric())
                        .unwrap_or(false)
                {
                    break;
                }
                if let Some(found) = named(prefix) {
                    value = Some(found);
                    consumed = plen;
                }
                break;
            }
        }
        if let Some(found) = value {
            out.push_str(found);
            i = name_start + consumed;
            if semi && consumed == name.len() + 1 {
                // consumed includes the semicolon
            }
        } else {
            out.push('&');
            i = name_start;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_references_and_windows_1252() {
        assert_eq!(
            decode_entities("&amp; &lt; &gt; &quot; &apos;", false),
            "& < > \" '"
        );
        assert_eq!(decode_entities("&#65;&#x42;&#X43;", false), "ABC");
        assert_eq!(
            decode_entities("&copy; &nbsp; &mdash; &hellip; &euro;", false),
            "© \u{a0} — … €"
        );
        assert_eq!(
            decode_entities("&notanentity; &unknown;", false),
            "&notanentity; &unknown;"
        );
        assert_eq!(decode_entities("a & b", false), "a & b");
        assert_eq!(decode_entities("&#0;&#x110000;", false), "\u{FFFD}\u{FFFD}");
        assert_eq!(decode_entities("&#128;&#147;", false), "€“");
        const { assert!(ENTITY_COUNT > 250) };
    }

    #[test]
    fn handles_legacy_references() {
        assert_eq!(decode_entities("&copy 2024 &amp x", false), "© 2024 & x");
        assert_eq!(decode_entities("x=1&copy=2", true), "x=1&copy=2");
        assert_eq!(decode_entities("x=1&copy=2", false), "x=1©=2");
        assert_eq!(decode_entities("&ampx", false), "&x");
    }
}
