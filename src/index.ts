import { isStaticAsset, matchesHostFilter, parseHar, safeParseUrl } from "./parser.js";
import { sanitizeHar } from "./redactor.js";
import { inferEndpoints } from "./schema.js";
import type { HarArchive, InspectSummary, SanitizeOptions } from "./types.js";

export { parseHar } from "./parser.js";
export { sanitizeHar, redactInlinePatterns } from "./redactor.js";
export { inferEndpoints, inferSchema, mergeSchemas, normalizePath } from "./schema.js";
export { generateMswHandlers } from "./generators/msw.js";
export { generatePlaywrightMocks } from "./generators/playwright.js";
export { generateTypeScriptTypes } from "./generators/typescript.js";
export { generateOpenApi, toJsonSchema, type OpenApiOptions } from "./generators/openapi.js";
export {
  generateMarkdownSummary,
  compactSchema,
  type MarkdownSummaryOptions,
} from "./generators/markdown.js";
export type * from "./types.js";

export interface InspectOptions extends SanitizeOptions {
  includeStatuses?: number[];
}

/** Overview of a HAR: hosts, static vs API entries, status groups, inferred endpoints and redaction stats. */
export function inspectHar(input: string | HarArchive, options: InspectOptions = {}): InspectSummary {
  const har = parseHar(input);
  const hostCounts = new Map<string, number>();
  let staticEntries = 0;
  let apiEntries = 0;

  for (const entry of har.log.entries) {
    const host = safeParseUrl(entry.request.url)?.host ?? "(invalid url)";
    hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
    if (!matchesHostFilter(entry.request.url, options.hosts)) continue;
    if (isStaticAsset(entry)) staticEntries += 1;
    else apiEntries += 1;
  }

  const { har: sanitized, stats } = sanitizeHar(input, options);
  const statusGroups: Record<string, number> = {};
  for (const entry of sanitized.log.entries) {
    const group = `${Math.floor((entry.response.status ?? 0) / 100)}xx`;
    statusGroups[group] = (statusGroups[group] ?? 0) + 1;
  }

  return {
    totalEntries: har.log.entries.length,
    apiEntries,
    staticEntries,
    hosts: [...hostCounts].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count),
    statusGroups,
    endpoints: inferEndpoints(sanitized, options.includeStatuses ? { includeStatuses: options.includeStatuses } : {}),
    redactionStats: stats,
  };
}
