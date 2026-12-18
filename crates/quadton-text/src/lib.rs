//! Built-in text metrics and glyph masks. The same font drives layout measurement
//! and pixel rasterization, so the desktop and wasm builds agree on every line break.

mod font_data;

pub use font_data::{Glyph, BASE_SIZE};

use font_data::GLYPHS;

/// Map common punctuation to the closest ASCII glyph in the bitmap table.
fn mapped_char(ch: char) -> char {
    match ch {
        '\u{2026}' => '.',
        '\u{2018}' | '\u{2019}' | '\u{2032}' => '\'',
        '\u{201c}' | '\u{201d}' | '\u{2033}' => '"',
        '\u{2013}' | '\u{2014}' | '\u{2212}' => '-',
        '\u{00a0}' => ' ',
        '\u{2022}' => '*',
        '\u{25e6}' => 'o',
        '\u{25aa}' => '-',
        '\u{25be}' => 'v',
        '\u{00d7}' => 'x',
        '\t' => ' ',
        c if c.is_ascii() && c >= ' ' => c,
        _ => '?',
    }
}

/// Glyph entry for a character. Unknown non-ASCII characters use `?`.
pub fn glyph(ch: char) -> &'static Glyph {
    let c = mapped_char(ch);
    let index = (c as u32).saturating_sub(32).min(94) as usize;
    &GLYPHS[index]
}

/// Advance width in CSS pixels for one character.
pub fn advance(ch: char, size: f64, bold: bool) -> f64 {
    let g = glyph(ch);
    let scale = size.max(0.0) / BASE_SIZE;
    g.advance * scale * if bold { 1.04 } else { 1.0 }
}

/// Width of a string in CSS pixels.
pub fn measure(text: &str, size: f64, bold: bool) -> f64 {
    let mut width = 0.0;
    for ch in text.chars() {
        width += advance(ch, size, bold);
    }
    width
}

/// Ascent above the baseline in CSS pixels.
pub fn ascent(size: f64) -> f64 {
    size * 0.8
}

/// Descent below the baseline in CSS pixels.
pub fn descent(size: f64) -> f64 {
    size * 0.2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measures_known_glyphs_and_empty_text() {
        assert_eq!(measure("", 16.0, false), 0.0);
        assert!(measure("Hello", 16.0, false) > 20.0);
        assert!(measure("iiii", 16.0, false) < measure("WWWW", 16.0, false));
        assert!(measure("Hello", 16.0, true) > measure("Hello", 16.0, false));
    }

    #[test]
    fn maps_unicode_punctuation_to_ascii_glyphs() {
        assert!(glyph('\u{2026}').advance > 0.0);
        assert!(glyph('\u{2014}').advance > 0.0);
        assert!(measure("\u{2022} item", 16.0, false) > 0.0);
    }

    #[test]
    fn glyph_advances_scale_linearly() {
        let a = measure("Quadton", 12.0, false);
        let b = measure("Quadton", 24.0, false);
        assert!((b - a * 2.0).abs() < 0.01);
    }
}
