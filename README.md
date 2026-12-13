# harforge

Turn a browser HAR capture into something you can safely share and actually use.

harforge strips secrets and PII from `.har` files, then generates MSW handlers, Playwright route mocks, TypeScript types, OpenAPI 3.1 specs, and compact Markdown API summaries for AI coding agents and bug reports.

- **Zero runtime dependencies.** Only Node.js built-ins.
- **100% offline.** Nothing you feed it ever leaves your machine.
- **Safe by default.** Every command sanitizes the HAR before producing any output.

## Quick start

Requires Node.js 20 or newer.

```bash
# What is in this capture?
npx harforge inspect session.har

# Share a scrubbed copy in a bug report
npx harforge sanitize session.har -o session.clean.har --report

# Mock the captured API in tests
npx harforge generate session.har --target msw -o src/mocks/handlers.ts
npx harforge generate session.har --target playwright -o tests/har-mocks.ts

# Types and a spec for the endpoints you hit
npx harforge generate session.har --target types -o src/api-types.ts
npx harforge generate session.har --target openapi -o openapi.json

# Give Codex, Claude Code or Cursor a token-efficient API overview
npx harforge summarize session.har --host api.example.com -o API.md
```

## Commands

| Command | Purpose |
|---|---|
| `harforge sanitize <file.har>` | Write a redacted HAR (stdout or `-o`). |
| `harforge generate <file.har> --target <t>` | Generate `msw`, `playwright`, `types` or `openapi`. |
| `harforge summarize <file.har>` | Markdown API summary for AI agents and bug reports. |
| `harforge inspect <file.har>` | Hosts, status groups, endpoints and redaction counts. |

| Option | Commands | Description |
|---|---|---|
| `-o, --output <file>` | sanitize, generate, summarize | Write to a file instead of stdout. |
| `--host <pattern>` | all | Keep only matching hosts: `api.example.com` or `*.example.com`. Repeatable. |
| `--redact-key <key>` | all | Extra key name to redact (case-insensitive substring). Repeatable. |
| `--keep-static` | sanitize | Keep images, fonts, CSS and JS entries (dropped by default). |
| `--only-json` | sanitize | Keep only entries with JSON request or response bodies. |
| `--report` | sanitize | Print redaction stats to stderr, so stdout stays valid JSON. |
| `--target <t>` | generate | `msw`, `playwright`, `types` or `openapi`. |
| `--include-status <codes>` | generate | Comma-separated statuses to include, e.g. `200,201`. |
| `--max-endpoints <n>` | summarize | Limit the number of endpoints in the summary. |
| `-h, --help` / `-v, --version` | | Help and version. |

Errors exit with code 1 and a `harforge: error:` message on stderr.

### What gets generated

- **Routes are normalized.** `/users/42` and `/users/43` become one endpoint, `/users/:userId`. Numeric ids, UUIDs, Mongo ids and long opaque ids are detected.
- **Schemas are merged across calls.** A key missing from some responses becomes optional (`nickname?: string`). A key that is sometimes `null` becomes nullable (`avatarUrl: string | null`).
- **MSW v2** handlers use `http.get(...)` and `HttpResponse.json/text`, with the captured status code and sanitized sample body. Static routes are registered before parameterized ones.
- **Playwright** mocks export `registerHarMocks(page)`, built on `page.route()` with wildcard URL patterns and an HTTP method check.
- **TypeScript** output has one interface per request and response body. Structurally identical nested objects share a single interface.
- **OpenAPI 3.1.0** output includes path and query parameters, request bodies and one response per captured status.

## Programmatic API

```ts
import { readFileSync } from "node:fs";
import {
  sanitizeHar,
  inferEndpoints,
  inspectHar,
  generateMswHandlers,
  generatePlaywrightMocks,
  generateTypeScriptTypes,
  generateOpenApi,
  generateMarkdownSummary,
} from "harforge";

const raw = readFileSync("session.har", "utf8");

const { har, stats } = sanitizeHar(raw, {
  hosts: ["api.example.com"],
  extraRedactKeys: ["customerNo"],
});
const endpoints = inferEndpoints(har, { includeStatuses: [200, 201] });

const handlers = generateMswHandlers(endpoints);       // string (TypeScript)
const mocks = generatePlaywrightMocks(endpoints);      // string (TypeScript)
const types = generateTypeScriptTypes(endpoints);      // string (TypeScript)
const spec = generateOpenApi(endpoints);               // OpenAPI 3.1 object
const summary = generateMarkdownSummary(endpoints, { stats, maxEndpoints: 50 });

const overview = inspectHar(raw);                      // hosts, statuses, endpoints, stats
```

`parseHar`, `inferSchema`, `mergeSchemas`, `normalizePath`, `redactInlinePatterns`, `toJsonSchema`, `compactSchema` and all types are exported too. Generators only read the endpoints you pass in, so always build them from `sanitizeHar` output, as the CLI does.

## Security and redaction

harforge never opens a network connection. Redaction runs locally and covers:

- **Headers.** `Authorization`, `Cookie`, `Set-Cookie`, API key, CSRF and session headers, plus any header whose name contains token, secret, password, auth, session or similar words.
- **Cookies.** Every request and response cookie value.
- **URLs.** Sensitive query parameters such as `api_key` or `access_token`, `user:password@` credentials, and secrets inside path segments. This applies to the request URL, `Referer`, `Location` and `Origin` headers, `redirectURL` and page titles.
- **Bodies.** JSON and form fields with sensitive names such as password, token, email, phone, address, card number or SSN.
- **Inline values anywhere.** JWTs, bearer tokens, common API key formats (`sk-`, `ghp_`, `AKIA`, `xox*`, `AIza`), emails, phone numbers and Luhn-valid card numbers.
- **Everything else.** Base64 binary bodies, server IP addresses and vendor `_` fields such as Chrome's `_initiator` stack traces are removed. Long non-JSON text bodies are truncated.

Redaction is pattern-based. It is a strong safety net, not a guarantee. Review output before sharing it publicly, and add `--redact-key` for domain-specific fields such as customer numbers.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Never commit real HAR captures: tests use the synthetic fixture in `test/fixtures/sample.har`.

## License

[MIT](LICENSE)
