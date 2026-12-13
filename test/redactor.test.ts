import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHar, redactInlinePatterns, sanitizeHar, type HarArchive } from "../src/index.js";
import { assertNoSecrets, fixtureText } from "./fixture.js";

function har(entries: unknown[], extra: Record<string, unknown> = {}): HarArchive {
  return { log: { version: "1.2", creator: { name: "t", version: "0" }, entries, ...extra } } as HarArchive;
}

function entry(url: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request: { method: "GET", url, httpVersion: "HTTP/1.1", headers: [] },
    response: {
      status: 200,
      statusText: "OK",
      httpVersion: "HTTP/1.1",
      headers: [],
      content: { size: 2, mimeType: "application/json", text: "{}" },
    },
    ...overrides,
  };
}

test("fixture: no planted secret or PII survives sanitization", () => {
  const { har: out, stats } = sanitizeHar(fixtureText());
  assertNoSecrets(JSON.stringify(out));
  assert.equal(stats.originalEntryCount, 14);
  assert.equal(stats.staticEntriesRemoved, 3);
  assert.equal(stats.keptEntryCount, 11);
  assert.ok(stats.sanitizedBytes < stats.originalBytes);
});

test("Luhn-valid card is fully redacted, not partly eaten by the phone pattern", () => {
  assert.equal(redactInlinePatterns("card 4242-4242-4242-4242 ok"), "card [REDACTED_CARD] ok");
  assert.equal(redactInlinePatterns("4242424242424242"), "[REDACTED_CARD]");
});

test("inline patterns: JWT, bearer, API key, email, phone", () => {
  const out = redactInlinePatterns(
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk Bearer abcdefghijklmnop sk-abcdefghijklmnopqrstu a.b@example.test +1 555-010-0199"
  );
  assert.equal(
    out,
    "[REDACTED_JWT] Bearer [REDACTED_TOKEN] [REDACTED_API_KEY] [REDACTED_EMAIL] [REDACTED_PHONE]"
  );
});

test("short sensitive tokens match whole key words only", () => {
  const body = { hotelName: "Grand", tel: "x", homeTel: "y", adobeId: "a", dob: "1990" };
  const input = har([
    entry("https://api.example.test/x", {
      response: {
        status: 200,
        statusText: "OK",
        httpVersion: "HTTP/1.1",
        headers: [],
        content: { size: 1, mimeType: "application/json", text: JSON.stringify(body) },
      },
    }),
  ]);
  const text = sanitizeHar(input).har.log.entries[0]!.response.content.text!;
  assert.deepEqual(JSON.parse(text), {
    hotelName: "Grand",
    tel: "[REDACTED_PHONE]",
    homeTel: "[REDACTED_PHONE]",
    adobeId: "a",
    dob: "[REDACTED]",
  });
});

test("URLs in Referer/Location headers, redirectURL, page titles and paths are scrubbed", () => {
  const leakyUrl = "https://user:pw@app.example.test/u/jane@example.test?token=SECRET1&q=ok";
  const input = har(
    [
      entry("https://api.example.test/u/jane@example.test?api_key=SECRET2", {
        request: {
          method: "GET",
          url: "https://api.example.test/u/jane@example.test?api_key=SECRET2",
          httpVersion: "HTTP/1.1",
          headers: [{ name: "Referer", value: leakyUrl }],
          queryString: [{ name: "api_key", value: "SECRET2" }],
        },
        response: {
          status: 302,
          statusText: "Found",
          httpVersion: "HTTP/1.1",
          headers: [{ name: "Location", value: leakyUrl }],
          content: { size: 0 },
          redirectURL: leakyUrl,
        },
        _initiator: { type: "script", url: leakyUrl },
      }),
    ],
    { pages: [{ id: "p1", title: leakyUrl }] }
  );
  const out = sanitizeHar(input).har;
  const text = JSON.stringify(out);
  for (const s of ["SECRET1", "SECRET2", "jane@example.test", "user:pw", "_initiator"]) {
    assert.ok(!text.includes(s), `${s} leaked`);
  }
  assert.ok(text.includes("q=ok"), "non-sensitive query values are kept");
  assert.equal(out.log.entries[0]!.request.url, "https://api.example.test/u/[REDACTED_EMAIL]?api_key=%5BREDACTED%5D");
});

test("unchanged URLs keep their original encoding", () => {
  const url = "https://api.example.test/a%20b?x=1&x=2";
  const out = sanitizeHar(har([entry(url)])).har;
  assert.equal(out.log.entries[0]!.request.url, url);
});

test("filters: static assets, host patterns and only-json", () => {
  const input = fixtureText();
  assert.equal(sanitizeHar(input, { keepStatic: true }).stats.keptEntryCount, 14);
  const cdn = sanitizeHar(input, { keepStatic: true, hosts: ["*.example.test"] });
  assert.equal(cdn.stats.hostFilteredEntriesRemoved, 0);
  const api = sanitizeHar(input, { hosts: ["api.example.test"] });
  assert.equal(api.stats.hostFilteredEntriesRemoved, 3);
  const json = sanitizeHar(input, { onlyJson: true });
  assert.equal(json.stats.nonJsonEntriesRemoved, 2); // DELETE 204 and text/plain health
});

test("extra redact keys and base64 bodies", () => {
  const { har: out } = sanitizeHar(fixtureText(), { keepStatic: true, extraRedactKeys: ["name"] });
  const text = JSON.stringify(out);
  assert.ok(!text.includes("Alice Example"));
  assert.ok(text.includes("[BINARY_CONTENT_STRIPPED]"));
});

test("parseHar rejects invalid input with clear errors", () => {
  assert.throws(() => parseHar("not json"), /Invalid HAR JSON/);
  assert.throws(() => parseHar({ log: {} }), /log\.entries/);
  assert.throws(() => parseHar({ log: { entries: [{ response: {} }] } }), /entry at index 0/);
});
