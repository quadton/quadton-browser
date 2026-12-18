//! Streaming HTML tokenizer, entities and tree builder.

mod entities;
mod entities_data;
mod parser;
mod tokenizer;

pub use entities::{decode_entities, ENTITY_COUNT};
pub use parser::{parse_fragment, parse_html, Fragment, HTMLParser};
pub use quadton_dom as dom;
pub use tokenizer::{
    is_raw_text_element, is_rcdata_element, is_void_element, HTMLTokenizer, Token, TokenizerError,
};
