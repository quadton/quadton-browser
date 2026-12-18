# Milestone 1 parity map

The frozen v1 implementation is the TypeScript engine and `server/proxy-core.mjs` on
branches `v1` / `main` (tag `v1.0.0-alpha.1`, commit `0deae2c2c5f89ecf8f0fd7b2fe4703a5ca15b4cb`).
Milestone 1 ports the HTML, DOM, CSS, blocklist and proxy tests to Rust and adds captured
v1 fixtures for exact output comparison.

## Captured v1 fixtures

`fixtures/v1/` is generated from the frozen v1 code by `scripts/capture-v1-fixtures.mjs`
(run with `node_modules/.bin/vite-node scripts/capture-v1-fixtures.mjs` after `npm ci`).

| Fixture | Captures | Rust parity test |
| --- | --- | --- |
| `fixtures/v1/manifest.json` | Source branch, tag and commit | Metadata only |
| `fixtures/v1/html.json` | Entity decoding, token streams, parsed DOM trees and titles | `crates/quadton-html/tests/v1_fixtures.rs` |
| `fixtures/v1/css.json` | CSS tokens, parsed rules, declaration lists, shorthands, colours, lengths, media queries, selectors, query counts and computed styles | `crates/quadton-css/tests/v1_fixtures.rs` |
| `fixtures/v1/blocklist.json` | Bundled domains and order, labels, host-list parsing, matches and `hostnameOf` | `crates/quadton-privacy/tests/v1_fixtures.rs` |
| `fixtures/v1/proxy.json` | URL validation results, IPv4/IPv6 private checks, request/response headers, content types and bot-challenge detection | `crates/quadton-privacy/tests/v1_fixtures.rs` |
| `fixtures/v1/proxy-dns.json` | DNS lookup outcomes and error mapping | `crates/quadton-privacy/tests/v1_fixtures.rs` |

## Ported test files

| v1 test file | Rust unit tests | Fixture / integration tests |
| --- | --- | --- |
| `packages/engine/test/html.test.ts` | `quadton-html` entities, tokenizer and parser modules; `quadton-dom` tree, attribute, clone and mutation tests; `quadton-css` selector query tests for DOM selection | `quadton-html` v1 fixtures |
| `packages/engine/test/css.test.ts` | `quadton-css` tokenizer, values, properties, parser, selectors and cascade modules | `quadton-css` v1 fixtures |
| `packages/engine/test/blocklist.test.ts` | `quadton-privacy` `blocklist` module | `quadton-privacy` blocklist fixtures |
| `packages/engine/test/proxy.test.ts` | `quadton-privacy` `proxy_policy` module (URL, IP, DNS, headers, content types, bot detection); `quadton-net` proxy handler and rate-limit tests | `quadton-privacy` proxy fixtures |

`layout.test.ts`, `paint.test.ts` and `realworld.test.ts` cover layout, paint and the full
TypeScript pipeline. They stay on `main` / `v1` for the frozen suite (187 tests total) and are
out of scope for milestone 1.

## Contract generation

`cargo test -p quadton-contracts` writes TypeScript types into `packages/contracts/src/`
using `ts-rs`. CI fails if the committed generated types differ from the Rust definitions.

## Milestone 2 additions

Milestone 2 adds Rust unit tests for the bitmap font (`crates/quadton-text`), block/inline/flex/table and
positioned layout (`crates/quadton-layout`), paint command generation (`crates/quadton-paint`), software
RGBA rasterization (`crates/quadton-render`) and the WASM C ABI (`crates/quadton-wasm`). `layout.test.ts`
and `paint.test.ts` remain in the frozen v1 suite on `main`; the Rust tests cover the same core behaviours
(metrics, wrapping, flex grow, absolute offsets, gradients, opacity, clips, glyph pixels, scroll) and
`scripts/check-wasm.mjs` verifies the committed WebAssembly artifact from Node.
