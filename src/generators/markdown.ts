import type { InferredEndpoint, InferredSchema, RedactionStats } from "../types.js";
import { propertyKey } from "./typescript.js";

export interface MarkdownSummaryOptions {
  title?: string;
  stats?: RedactionStats;
  maxEndpoints?: number;
}

/** Compact TS-like notation, e.g. `{id:int,email?:str|null,tags:str[]}`. */
export function compactSchema(schema: InferredSchema): string {
  const n = "nullable" in schema && schema.nullable ? "|null" : "";
  switch (schema.kind) {
    case "string":
      return `${schema.format ? `str<${schema.format}>` : "str"}${n}`;
    case "integer":
      return `int${n}`;
    case "number":
      return `num${n}`;
    case "boolean":
      return `bool${n}`;
    case "null":
      return "null";
    case "unknown":
      return `any${n}`;
    case "array": {
      const item = compactSchema(schema.items);
      return `${item.includes("|") ? `(${item})` : item}[]${n}`;
    }
    case "union":
      return `${schema.variants.map(compactSchema).join("|")}${n}`;
    case "object": {
      const props = Object.entries(schema.properties).map(
        ([k, p]) => `${propertyKey(k)}${p.required ? "" : "?"}:${compactSchema(p.schema)}`
      );
      return `{${props.join(",")}}${n}`;
    }
  }
}

function bytes(n: number): string {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
}

function statsSection(stats: RedactionStats): string[] {
  const saved = stats.originalBytes
    ? Math.round((1 - stats.sanitizedBytes / stats.originalBytes) * 100)
    : 0;
  const removed = [
    stats.staticEntriesRemoved && `${stats.staticEntriesRemoved} static`,
    stats.nonJsonEntriesRemoved && `${stats.nonJsonEntriesRemoved} non-JSON`,
    stats.hostFilteredEntriesRemoved && `${stats.hostFilteredEntriesRemoved} host-filtered`,
  ].filter(Boolean);
  return [
    "## Sanitization",
    `- Entries: ${stats.keptEntryCount}/${stats.originalEntryCount} kept${removed.length ? ` (removed: ${removed.join(", ")})` : ""}`,
    `- Size: ${bytes(stats.originalBytes)} -> ${bytes(stats.sanitizedBytes)} (${saved}% smaller)`,
    `- Redacted: ${stats.headersRedacted} headers, ${stats.cookiesRedacted} cookies, ${stats.queryParamsRedacted} query params, ${stats.bodyFieldsRedacted} body fields, ${stats.inlinePatternsRedacted} inline secrets/PII, ${stats.base64BodiesStripped} binary bodies`,
    "",
  ];
}

/** Generate a token-efficient Markdown API summary for AI coding agents and bug reports. */
export function generateMarkdownSummary(
  endpoints: InferredEndpoint[],
  options: MarkdownSummaryOptions = {}
): string {
  const shown = endpoints.slice(0, options.maxEndpoints ?? endpoints.length);
  const lines: string[] = [
    `# ${options.title ?? "API summary (harforge)"}`,
    "",
    "All values come from a sanitized HAR; `[REDACTED*]` marks removed secrets/PII. Schema notation: `?` optional, `|null` nullable, `T[]` array.",
    "",
  ];
  if (options.stats) lines.push(...statsSection(options.stats));

  const hosts = [...new Set(shown.map((ep) => ep.host))];
  const multiHost = hosts.length > 1;
  lines.push(
    `## Endpoints (${shown.length}${shown.length < endpoints.length ? ` of ${endpoints.length}` : ""})`,
    "",
    ...(multiHost ? [] : [`Host: ${hosts[0] ?? "-"}`, ""]),
    `| Method |${multiHost ? " Host |" : ""} Path | Statuses | Calls |`,
    `|---|${multiHost ? "---|" : ""}---|---|---|`,
    ...shown.map(
      (ep) =>
        `| ${ep.method} |${multiHost ? ` ${ep.host} |` : ""} \`${ep.pathPattern}\` | ${ep.statuses.join(", ")} | ${ep.callCount} |`
    ),
    ""
  );

  for (const ep of shown) {
    lines.push(`### ${ep.method} ${ep.pathPattern}`);
    if (ep.pathParams.length) lines.push(`- Path params: ${ep.pathParams.join(", ")}`);
    const query = Object.entries(ep.queryParams).map(([k, m]) => `${k}${m.required ? "" : "?"}`);
    if (query.length) lines.push(`- Query: ${query.join(", ")}`);
    if (ep.requestSchema) lines.push(`- Request: \`${compactSchema(ep.requestSchema)}\``);
    for (const status of ep.statuses) {
      const schema = ep.responseSchemas[status];
      lines.push(`- ${status}: ${schema ? `\`${compactSchema(schema)}\`` : "(no JSON body)"}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
