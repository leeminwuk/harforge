#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  generateMarkdownSummary,
  generateMswHandlers,
  generateOpenApi,
  generatePlaywrightMocks,
  generateTypeScriptTypes,
  inferEndpoints,
  inspectHar,
  sanitizeHar,
  type RedactionStats,
  type SanitizeOptions,
} from "./index.js";

const HELP = `harforge - sanitize HAR files and turn them into mocks, types, OpenAPI and AI-ready summaries.
Zero runtime dependencies, 100% offline.

Usage:
  harforge sanitize  <file.har> [-o out.har] [--keep-static] [--only-json] [--host <pattern>] [--redact-key <key>] [--report]
  harforge generate  <file.har> --target <msw|playwright|types|openapi> [-o outFile] [--host <pattern>] [--include-status <codes>] [--redact-key <key>]
  harforge summarize <file.har> [-o summary.md] [--host <pattern>] [--max-endpoints <n>] [--redact-key <key>]
  harforge inspect   <file.har> [--host <pattern>] [--redact-key <key>]

Options:
  -o, --output <file>       Write to a file instead of stdout
  --host <pattern>          Keep only matching hosts ("api.example.com", "*.example.com"); repeatable
  --redact-key <key>        Extra key name to redact (case-insensitive substring); repeatable
  --keep-static             Keep images, fonts, CSS and JS entries (sanitize)
  --only-json               Keep only entries with JSON bodies (sanitize)
  --report                  Print redaction stats to stderr (sanitize)
  --target <name>           msw | playwright | types | openapi (generate)
  --include-status <codes>  Comma-separated status codes, e.g. 200,201 (generate)
  --max-endpoints <n>       Limit endpoints in the summary (summarize)
  -h, --help                Show this help
  -v, --version             Show version

Every command sanitizes the HAR before producing output.`;

const TARGETS = ["msw", "playwright", "types", "openapi"] as const;

class UsageError extends Error {}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

function parsePositiveInt(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw.trim())) throw new UsageError(`${flag} expects a positive integer, got "${raw}"`);
  return Number(raw);
}

function formatStats(stats: RedactionStats): string {
  return [
    `Entries:        ${stats.keptEntryCount}/${stats.originalEntryCount} kept (static removed: ${stats.staticEntriesRemoved}, non-JSON removed: ${stats.nonJsonEntriesRemoved}, host-filtered: ${stats.hostFilteredEntriesRemoved})`,
    `Size:           ${stats.originalBytes} -> ${stats.sanitizedBytes} bytes`,
    `Headers:        ${stats.headersRedacted} redacted`,
    `Cookies:        ${stats.cookiesRedacted} redacted`,
    `Query params:   ${stats.queryParamsRedacted} redacted`,
    `Body fields:    ${stats.bodyFieldsRedacted} redacted`,
    `Inline secrets: ${stats.inlinePatternsRedacted} redacted (JWT, bearer, API keys, email, phone, card)`,
    `Binary bodies:  ${stats.base64BodiesStripped} stripped`,
  ].join("\n");
}

function run(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o" },
      host: { type: "string", multiple: true },
      "redact-key": { type: "string", multiple: true },
      "keep-static": { type: "boolean" },
      "only-json": { type: "boolean" },
      report: { type: "boolean" },
      target: { type: "string" },
      "include-status": { type: "string" },
      "max-endpoints": { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return;
  }
  const [command, file, ...extra] = positionals;
  if (values.help || !command) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (!["sanitize", "generate", "summarize", "inspect"].includes(command)) {
    throw new UsageError(`unknown command "${command}"`);
  }
  if (!file) throw new UsageError(`${command} requires a <file.har> argument`);
  if (extra.length) throw new UsageError(`unexpected argument "${extra[0]}"`);

  const input = readFileSync(file, "utf8");
  const options: SanitizeOptions = {
    hosts: values.host,
    extraRedactKeys: values["redact-key"],
    keepStatic: values["keep-static"],
    onlyJson: values["only-json"],
  };

  const emit = (text: string): void => {
    const out = text.endsWith("\n") ? text : `${text}\n`;
    if (values.output) writeFileSync(values.output, out);
    else process.stdout.write(out);
  };

  if (command === "sanitize") {
    const { har, stats } = sanitizeHar(input, options);
    emit(JSON.stringify(har, null, 2));
    if (values.report) process.stderr.write(`${formatStats(stats)}\n`);
    return;
  }

  if (command === "inspect") {
    const summary = inspectHar(input, options);
    const lines = [
      `Entries: ${summary.totalEntries} total, ${summary.apiEntries} API, ${summary.staticEntries} static`,
      `Hosts:   ${summary.hosts.map((h) => `${h.host} (${h.count})`).join(", ")}`,
      `Status:  ${Object.entries(summary.statusGroups).map(([g, n]) => `${g}: ${n}`).join(", ")}`,
      "",
      `Endpoints (${summary.endpoints.length}):`,
      ...summary.endpoints.map(
        (ep) => `  ${ep.method.padEnd(7)} ${ep.host}${ep.pathPattern}  [${ep.statuses.join(",")}] x${ep.callCount}`
      ),
      "",
      "Sensitive data redacted:",
      formatStats(summary.redactionStats).replace(/^/gm, "  "),
    ];
    emit(lines.join("\n"));
    return;
  }

  const { har, stats } = sanitizeHar(input, { ...options, keepStatic: false });

  if (command === "summarize") {
    const endpoints = inferEndpoints(har);
    const maxEndpoints = values["max-endpoints"]
      ? parsePositiveInt(values["max-endpoints"], "--max-endpoints")
      : undefined;
    emit(generateMarkdownSummary(endpoints, { stats, ...(maxEndpoints ? { maxEndpoints } : {}) }));
    return;
  }

  const target = values.target;
  if (!target) throw new UsageError(`generate requires --target <${TARGETS.join("|")}>`);
  if (!(TARGETS as readonly string[]).includes(target)) {
    throw new UsageError(`unknown target "${target}" (expected ${TARGETS.join(", ")})`);
  }
  const includeStatuses = values["include-status"]
    ?.split(",")
    .filter((s) => s.trim())
    .map((s) => parsePositiveInt(s, "--include-status"));
  const endpoints = inferEndpoints(har, includeStatuses ? { includeStatuses } : {});

  if (target === "msw") emit(generateMswHandlers(endpoints));
  else if (target === "playwright") emit(generatePlaywrightMocks(endpoints));
  else if (target === "types") emit(generateTypeScriptTypes(endpoints));
  else emit(JSON.stringify(generateOpenApi(endpoints), null, 2));
}

try {
  run(process.argv.slice(2));
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`harforge: error: ${message}\n`);
  if (err instanceof UsageError || (err as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
    process.stderr.write("Run 'harforge --help' for usage.\n");
  }
  process.exitCode = 1;
}
