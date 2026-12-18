//! Vercel Rust function entry point: GET /api/proxy?url=...
//! Shares validation, privacy and fetching logic with the native proxy core.

use std::sync::OnceLock;

use quadton_net::{ProxyHandler, ProxyRequest};
use quadton_privacy::Headers;
use vercel_runtime::{run, service_fn, Error, Request, Response};

static HANDLER: OnceLock<ProxyHandler> = OnceLock::new();

fn handler() -> &'static ProxyHandler {
    HANDLER.get_or_init(ProxyHandler::default_handler)
}

async fn proxy_request(req: Request) -> Result<Response<Vec<u8>>, Error> {
    let headers: Headers = req
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_ascii_lowercase(),
                String::from_utf8_lossy(value.as_bytes()).into_owned(),
            )
        })
        .collect();
    let proxy_request = ProxyRequest {
        method: req.method().as_str().to_string(),
        url: req.uri().to_string(),
        headers,
        remote_addr: None,
    };
    let outcome = handler().handle(proxy_request).await;
    let mut builder = Response::builder().status(outcome.status);
    for (name, value) in outcome.headers {
        builder = builder.header(name, value);
    }
    Ok(builder.body(outcome.body)?)
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    run(service_fn(proxy_request)).await
}
