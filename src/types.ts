export interface HarNameValue {
  name: string;
  value: string;
  comment?: string;
}

export interface HarCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
  comment?: string;
}

export interface HarPostData {
  mimeType: string;
  text?: string;
  params?: HarNameValue[];
  comment?: string;
}

export interface HarContent {
  size: number;
  compression?: number;
  mimeType?: string;
  text?: string;
  encoding?: string;
  comment?: string;
}

export interface HarRequest {
  method: string;
  url: string;
  httpVersion: string;
  cookies?: HarCookie[];
  headers: HarNameValue[];
  queryString?: HarNameValue[];
  postData?: HarPostData;
  headersSize?: number;
  bodySize?: number;
  comment?: string;
}

export interface HarResponse {
  status: number;
  statusText: string;
  httpVersion: string;
  cookies?: HarCookie[];
  headers: HarNameValue[];
  content: HarContent;
  redirectURL?: string;
  headersSize?: number;
  bodySize?: number;
  comment?: string;
}

export interface HarEntry {
  startedDateTime?: string;
  time?: number;
  request: HarRequest;
  response: HarResponse;
  cache?: Record<string, unknown>;
  timings?: Record<string, unknown>;
  serverIPAddress?: string;
  connection?: string;
  pageref?: string;
  _resourceType?: string;
  comment?: string;
}

export interface HarLog {
  version: string;
  creator: {
    name: string;
    version: string;
    comment?: string;
  };
  browser?: {
    name: string;
    version: string;
    comment?: string;
  };
  pages?: Array<Record<string, unknown>>;
  entries: HarEntry[];
  comment?: string;
}

export interface HarArchive {
  log: HarLog;
}

export interface SanitizeOptions {
  /** Keep static assets such as images, fonts, CSS, and JS bundles. Default: false */
  keepStatic?: boolean;
  /** Keep only entries that have JSON request or response bodies. Default: false */
  onlyJson?: boolean;
  /** Keep only entries whose hostname matches at least one pattern (e.g. "api.example.com", "*.example.com"). */
  hosts?: string[];
  /** Additional key names (case-insensitive substring match) to redact in headers, query params, and bodies. */
  extraRedactKeys?: string[];
  /** Strip base64-encoded binary response bodies. Default: true */
  stripBase64?: boolean;
  /** Maximum characters to retain for non-JSON text response bodies. Default: 10000 */
  maxBodyChars?: number;
}

export interface RedactionStats {
  headersRedacted: number;
  cookiesRedacted: number;
  queryParamsRedacted: number;
  bodyFieldsRedacted: number;
  inlinePatternsRedacted: number;
  base64BodiesStripped: number;
  staticEntriesRemoved: number;
  nonJsonEntriesRemoved: number;
  hostFilteredEntriesRemoved: number;
  originalEntryCount: number;
  keptEntryCount: number;
  originalBytes: number;
  sanitizedBytes: number;
}

export interface SanitizeResult {
  har: HarArchive;
  stats: RedactionStats;
}

export type InferredSchema =
  | { kind: "string"; format?: "uuid" | "date-time" | "uri" | "email"; nullable?: boolean }
  | { kind: "integer"; nullable?: boolean }
  | { kind: "number"; nullable?: boolean }
  | { kind: "boolean"; nullable?: boolean }
  | { kind: "null" }
  | { kind: "unknown"; nullable?: boolean }
  | { kind: "array"; items: InferredSchema; nullable?: boolean }
  | {
      kind: "object";
      properties: Record<string, { schema: InferredSchema; required: boolean }>;
      sampleCount: number;
      nullable?: boolean;
    }
  | { kind: "union"; variants: InferredSchema[]; nullable?: boolean };

export interface InferredEndpoint {
  id: string;
  method: string;
  host: string;
  pathPattern: string;
  pathParams: string[];
  queryParams: Record<string, { example: string; required: boolean }>;
  statuses: number[];
  requestSchema?: InferredSchema;
  responseSchemas: Record<number, InferredSchema>;
  sampleStatus: number;
  sampleContentType: string;
  sampleRequestBody?: unknown;
  sampleResponseBody?: unknown;
  callCount: number;
  exampleUrls: string[];
}

export interface InspectSummary {
  totalEntries: number;
  apiEntries: number;
  staticEntries: number;
  hosts: Array<{ host: string; count: number }>;
  statusGroups: Record<string, number>;
  endpoints: InferredEndpoint[];
  redactionStats: RedactionStats;
}
