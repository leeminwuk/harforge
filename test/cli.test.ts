import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { assertNoSecrets, FIXTURE, ROOT } from "./fixture.js";

const CLI = join(ROOT, "dist/cli.js");
const tmp = mkdtempSync(join(tmpdir(), "harforge-cli-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function run(...args: string[]): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("--version and --help", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
  assert.equal(run("--version").stdout.trim(), pkg.version);
  assert.equal(run("-v").stdout.trim(), "0.1.0");
  for (const flag of ["--help", "-h"]) {
    const r = run(flag);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /harforge sanitize/);
  }
  assert.match(run().stdout, /Usage:/);
});

test("usage errors exit non-zero with a clear message", () => {
  const cases: Array<[string[], RegExp]> = [
    [["frobnicate", FIXTURE], /unknown command "frobnicate"/],
    [["sanitize"], /requires a <file\.har> argument/],
    [["generate", FIXTURE], /requires --target/],
    [["generate", FIXTURE, "--target", "graphql"], /unknown target "graphql"/],
    [["sanitize", FIXTURE, "--bogus"], /Unknown option '--bogus'/],
    [["summarize", FIXTURE, "--max-endpoints", "x"], /--max-endpoints expects a positive integer/],
    [["inspect", join(tmp, "missing.har")], /ENOENT/],
  ];
  for (const [args, re] of cases) {
    const r = run(...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, /^harforge: error: /);
    assert.match(r.stderr, re);
  }
});

test("sanitize: stdout HAR, --report on stderr, no secrets leak", () => {
  const r = run("sanitize", FIXTURE, "--report");
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout) as { log: { entries: unknown[] } };
  assert.equal(out.log.entries.length, 11);
  assert.match(r.stderr, /Entries:\s+11\/14 kept/);
  assertNoSecrets(r.stdout + r.stderr);
});

test("sanitize: -o file, repeatable --host, --keep-static, --only-json, --redact-key", () => {
  const file = join(tmp, "out.har");
  const r = run("sanitize", FIXTURE, "-o", file, "--keep-static", "--host", "cdn.example.test", "--host", "api.example.test", "--redact-key", "name");
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  const text = readFileSync(file, "utf8");
  assert.equal((JSON.parse(text) as { log: { entries: unknown[] } }).log.entries.length, 14);
  assert.ok(!text.includes("Alice Example"));
  assertNoSecrets(text);

  const json = JSON.parse(run("sanitize", FIXTURE, "--only-json", "--host", "api.example.test").stdout);
  assert.equal(json.log.entries.length, 9);
});

test("generate: every target succeeds on the fixture and never leaks", () => {
  for (const target of ["msw", "playwright", "types", "openapi"]) {
    const r = run("generate", FIXTURE, "--target", target);
    assert.equal(r.code, 0, `${target}: ${r.stderr}`);
    assert.ok(r.stdout.length > 100);
    assertNoSecrets(r.stdout);
  }
  const doc = JSON.parse(run("generate", FIXTURE, "--target", "openapi").stdout);
  assert.equal(doc.openapi, "3.1.0");
});

test("generate: --include-status and -o", () => {
  const file = join(tmp, "only422.ts");
  assert.equal(run("generate", FIXTURE, "--target", "msw", "--include-status", "422", "-o", file).code, 0);
  const out = readFileSync(file, "utf8");
  assert.equal(out.match(/http\.\w+\(/g)?.length, 1);
  assert.match(out, /\{ status: 422 \}/);
});

test("summarize and inspect", () => {
  const s = run("summarize", FIXTURE, "--max-endpoints", "3");
  assert.equal(s.code, 0);
  assert.match(s.stdout, /## Endpoints \(3 of 8\)/);
  assertNoSecrets(s.stdout);

  const i = run("inspect", FIXTURE, "--host", "api.example.test");
  assert.equal(i.code, 0);
  assert.match(i.stdout, /Entries: 14 total, 11 API, 0 static/);
  assert.match(i.stdout, /GET\s+api\.example\.test\/v1\/users\/:userId\s+\[200\] x2/);
  assertNoSecrets(i.stdout);
});
