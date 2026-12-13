import { getResponseMimeType, safeParseUrl, tryParseJson } from "./parser.js";
import type { HarArchive, InferredEndpoint, InferredSchema } from "./types.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const URI_RE = /^https?:\/\/[^\s]+$/i;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const NUMERIC_ID_RE = /^\d+$/;
const MONGO_ID_RE = /^[0-9a-f]{24}$/i;
const OPAQUE_ID_RE = /^(?=.*\d)[A-Za-z0-9_-]{16,}$/;
const REDACTED_SEGMENT_RE = /^\[REDACTED[A-Z_]*\]$/;

function singularize(segment: string): string {
  const clean = segment.replace(/[^a-zA-Z0-9]/g, "");
  if (!clean) return "item";
  if (clean.endsWith("ies") && clean.length > 3) {
    return `${clean.slice(0, -3)}y`;
  }
  if (clean.endsWith("ses") && clean.length > 3) {
    return clean.slice(0, -2);
  }
  if (clean.endsWith("s") && !clean.endsWith("ss") && clean.length > 2) {
    return clean.slice(0, -1);
  }
  return clean;
}

function toCamelCase(input: string): string {
  return input
    .replace(/[-_]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase())
    .replace(/^[A-Z]/, (ch) => ch.toLowerCase());
}

export function normalizePath(pathname: string): {
  pattern: string;
  params: string[];
} {
  const rawSegments = pathname.split("/").filter(Boolean);
  if (rawSegments.length === 0) {
    return { pattern: "/", params: [] };
  }

  const usedParamNames = new Set<string>();
  const params: string[] = [];
  const normalized: string[] = [];

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i]!;
    const isDynamic =
      UUID_RE.test(seg) ||
      NUMERIC_ID_RE.test(seg) ||
      MONGO_ID_RE.test(seg) ||
      OPAQUE_ID_RE.test(seg) ||
      REDACTED_SEGMENT_RE.test(seg);

    if (!isDynamic) {
      normalized.push(seg);
      continue;
    }

    const prev = i > 0 ? normalized[i - 1] : undefined;
    let baseName = "id";
    if (prev && !prev.startsWith(":")) {
      const singular = singularize(toCamelCase(prev));
      if (singular && /^[a-zA-Z]/.test(singular)) {
        baseName = `${singular}Id`;
      }
    }

    let paramName = baseName;
    let suffix = 2;
    while (usedParamNames.has(paramName)) {
      paramName = `${baseName}${suffix}`;
      suffix += 1;
    }
    usedParamNames.add(paramName);
    params.push(paramName);
    normalized.push(`:${paramName}`);
  }

  return { pattern: `/${normalized.join("/")}`, params };
}

export function inferSchema(value: unknown): InferredSchema {
  if (value === null) return { kind: "null" };
  if (value === undefined) return { kind: "unknown" };

  if (typeof value === "boolean") return { kind: "boolean" };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { kind: "integer" } : { kind: "number" };
  }
  if (typeof value === "string") {
    if (UUID_RE.test(value)) return { kind: "string", format: "uuid" };
    if (ISO_DATE_RE.test(value)) return { kind: "string", format: "date-time" };
    if (URI_RE.test(value)) return { kind: "string", format: "uri" };
    if (EMAIL_RE.test(value)) return { kind: "string", format: "email" };
    return { kind: "string" };
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { kind: "array", items: { kind: "unknown" } };
    }
    let itemSchema = inferSchema(value[0]);
    for (let i = 1; i < value.length; i++) {
      itemSchema = mergeSchemas(itemSchema, inferSchema(value[i]));
    }
    return { kind: "array", items: itemSchema };
  }

  if (typeof value === "object") {
    const properties: Record<string, { schema: InferredSchema; required: boolean }> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      properties[k] = {
        schema: inferSchema(v),
        required: true,
      };
    }
    return { kind: "object", properties, sampleCount: 1 };
  }

  return { kind: "unknown" };
}

function markNullable(schema: InferredSchema): InferredSchema {
  if (schema.kind === "null") return schema;
  return { ...schema, nullable: true };
}

export function mergeSchemas(a: InferredSchema, b: InferredSchema): InferredSchema {
  if (a.kind === "unknown") return a.nullable ? markNullable(b) : b;
  if (b.kind === "unknown") return b.nullable ? markNullable(a) : a;
  if (a.kind === "null") return markNullable(b);
  if (b.kind === "null") return markNullable(a);

  const nullable = Boolean(("nullable" in a && a.nullable) || ("nullable" in b && b.nullable));

  if (a.kind === "string" && b.kind === "string") {
    return {
      kind: "string",
      ...(a.format && a.format === b.format ? { format: a.format } : {}),
      ...(nullable ? { nullable: true } : {}),
    };
  }

  if (
    (a.kind === "integer" || a.kind === "number") &&
    (b.kind === "integer" || b.kind === "number")
  ) {
    const kind = a.kind === "number" || b.kind === "number" ? "number" : "integer";
    return { kind, ...(nullable ? { nullable: true } : {}) };
  }

  if (a.kind === "boolean" && b.kind === "boolean") {
    return { kind: "boolean", ...(nullable ? { nullable: true } : {}) };
  }

  if (a.kind === "array" && b.kind === "array") {
    return {
      kind: "array",
      items: mergeSchemas(a.items, b.items),
      ...(nullable ? { nullable: true } : {}),
    };
  }

  if (a.kind === "object" && b.kind === "object") {
    const mergedProps: Record<string, { schema: InferredSchema; required: boolean }> = {};
    const allKeys = new Set([...Object.keys(a.properties), ...Object.keys(b.properties)]);
    for (const key of allKeys) {
      const propA = a.properties[key];
      const propB = b.properties[key];
      if (propA && propB) {
        mergedProps[key] = {
          schema: mergeSchemas(propA.schema, propB.schema),
          required: propA.required && propB.required,
        };
      } else if (propA) {
        mergedProps[key] = { schema: propA.schema, required: false };
      } else if (propB) {
        mergedProps[key] = { schema: propB.schema, required: false };
      }
    }
    return {
      kind: "object",
      properties: mergedProps,
      sampleCount: a.sampleCount + b.sampleCount,
      ...(nullable ? { nullable: true } : {}),
    };
  }

  const family = (s: InferredSchema): string => (s.kind === "integer" ? "number" : s.kind);
  const variantsA = a.kind === "union" ? a.variants : [a];
  const variantsB = b.kind === "union" ? b.variants : [b];
  const combined: InferredSchema[] = [...variantsA];
  for (const vb of variantsB) {
    const idx = combined.findIndex((va) => family(va) === family(vb));
    if (idx === -1) {
      combined.push(vb);
    } else {
      combined[idx] = mergeSchemas(combined[idx]!, vb);
    }
  }
  return {
    kind: "union",
    variants: combined,
    ...(nullable ? { nullable: true } : {}),
  };
}

export function makeEndpointIdentifier(method: string, pathPattern: string): string {
  const parts = pathPattern
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      const clean = seg.startsWith(":") ? `By_${seg.slice(1)}` : seg;
      return clean
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .split("_")
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");
    });

  const methodPart =
    method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
  const suffix = parts.join("") || "Root";
  return `${methodPart}${suffix}`;
}

export function inferEndpoints(
  har: HarArchive,
  options: { includeStatuses?: number[] } = {}
): InferredEndpoint[] {
  const statusFilter = options.includeStatuses?.length
    ? new Set(options.includeStatuses)
    : null;

  interface Bucket {
    endpoint: InferredEndpoint;
    queryCounts: Record<string, number>;
  }

  const buckets = new Map<string, Bucket>();

  for (const entry of har.log.entries) {
    const status = entry.response?.status ?? 200;
    if (statusFilter && !statusFilter.has(status)) {
      continue;
    }

    const parsedUrl = safeParseUrl(entry.request?.url ?? "");
    if (!parsedUrl) continue;

    const method = (entry.request.method || "GET").toUpperCase();
    const host = parsedUrl.host;
    const { pattern, params } = normalizePath(parsedUrl.pathname);
    const key = `${method} ${host}${pattern}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        endpoint: {
          id: makeEndpointIdentifier(method, pattern),
          method,
          host,
          pathPattern: pattern,
          pathParams: params,
          queryParams: {},
          statuses: [],
          responseSchemas: {},
          sampleStatus: status,
          sampleContentType: getResponseMimeType(entry) || "application/json",
          callCount: 0,
          exampleUrls: [],
        },
        queryCounts: {},
      };
      buckets.set(key, bucket);
    }

    const ep = bucket.endpoint;
    ep.callCount += 1;

    if (!ep.statuses.includes(status)) {
      ep.statuses.push(status);
      ep.statuses.sort((a, b) => a - b);
    }

    if (ep.exampleUrls.length < 3 && !ep.exampleUrls.includes(entry.request.url)) {
      ep.exampleUrls.push(entry.request.url);
    }

    const seenQueryInCall = new Set<string>();
    for (const [qk, qv] of parsedUrl.searchParams.entries()) {
      if (!seenQueryInCall.has(qk)) {
        seenQueryInCall.add(qk);
        bucket.queryCounts[qk] = (bucket.queryCounts[qk] ?? 0) + 1;
      }
      if (!ep.queryParams[qk]) {
        ep.queryParams[qk] = { example: qv, required: true };
      }
    }

    const reqParsed = tryParseJson(entry.request.postData?.text);
    if (reqParsed.ok) {
      const s = inferSchema(reqParsed.value);
      ep.requestSchema = ep.requestSchema ? mergeSchemas(ep.requestSchema, s) : s;
      if (ep.sampleRequestBody === undefined) {
        ep.sampleRequestBody = reqParsed.value;
      }
    }

    const resParsed = tryParseJson(entry.response.content?.text);
    if (resParsed.ok) {
      const s = inferSchema(resParsed.value);
      const existing = ep.responseSchemas[status];
      ep.responseSchemas[status] = existing ? mergeSchemas(existing, s) : s;

      // Prefer 2xx sample response when available
      const isBetterSample =
        ep.sampleResponseBody === undefined ||
        (ep.sampleStatus >= 400 && status >= 200 && status < 300);
      if (isBetterSample) {
        ep.sampleStatus = status;
        ep.sampleContentType = getResponseMimeType(entry) || "application/json";
        ep.sampleResponseBody = resParsed.value;
      }
    } else if (
      ep.sampleResponseBody === undefined &&
      typeof entry.response.content?.text === "string"
    ) {
      ep.sampleStatus = status;
      ep.sampleContentType = getResponseMimeType(entry) || "text/plain";
      ep.sampleResponseBody = entry.response.content.text;
    }
  }

  // Disambiguate duplicate endpoint IDs (e.g., same path on different hosts)
  const idCounts = new Map<string, number>();
  const endpoints: InferredEndpoint[] = [];

  for (const { endpoint, queryCounts } of buckets.values()) {
    for (const [qk, meta] of Object.entries(endpoint.queryParams)) {
      meta.required = (queryCounts[qk] ?? 0) === endpoint.callCount;
    }

    const count = (idCounts.get(endpoint.id) ?? 0) + 1;
    idCounts.set(endpoint.id, count);
    if (count > 1) {
      endpoint.id = `${endpoint.id}${count}`;
    }

    endpoints.push(endpoint);
  }

  endpoints.sort((a, b) =>
    `${a.host}${a.pathPattern} ${a.method}`.localeCompare(
      `${b.host}${b.pathPattern} ${b.method}`
    )
  );

  return endpoints;
}
