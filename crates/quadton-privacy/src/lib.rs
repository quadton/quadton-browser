//! Pure privacy rules: blocklist, URL policy, address checks and proxy headers.

pub mod blocklist;
mod blocklist_data;
pub mod proxy_policy;

pub use blocklist::{
    bundled_blocklist, compile_blocklist, hostname_of, match_blocklist, normalize_domain, parse_blocklist,
    BlockCategory, BlockEntry, BlockMatch, CompiledBlocklist, BLOCKLIST_VERSION,
};
pub use proxy_policy::{
    build_request_headers, check_host_addresses, client_ip, encode_uri_component, error_message,
    error_status, header_value, is_allowed_content_type, is_bot_challenge_response, is_private_ip,
    is_textual_content_type, normalize_content_type, origin_allowed, sanitize_response_headers,
    target_from_request_url, validate_target_url, Headers, HostCheck, ProxyLimits, ValidatedTarget,
    DEFAULT_LIMITS, USER_AGENT,
};
