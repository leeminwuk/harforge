import {
  getRequestMimeType,
  getResponseMimeType,
  isJsonEntry,
  isStaticAsset,
  matchesHostFilter,
  parseHar,
  safeParseUrl,
  tryParseJson,
} from "./parser.js";
import type {
  HarArchive,
  HarCookie,
  HarEntry,
  HarNameValue,
  RedactionStats,
  SanitizeOptions,
  SanitizeResult,
} from "./types.js";

const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token|csrf-token|x-session-id|x-session-token|x-supabase-auth|x-amz-security-token|cf-access-jwt-assertion|private-token|x-github-token)$|(token|secret|password|passwd|apikey|api[-_]?key|auth|cookie|session|credential|signature)/i;

const SENSITIVE_KEY_TOKENS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "api-key",
  "authorization",
  "cookie",
  "session",
  "ssn",
  "social_security",
  "resident_no",
  "rrn",
  "credit_card",
  "creditcard",
  "card_number",
  "cardnumber",
  "cvv",
  "cvc",
  "private_key",
  "privatekey",
  "client_secret",
  "email",
  "e_mail",
  "phone",
  "mobile",
  "tel",
  "telephone",
  "address",
  "birth",
  "dob",
];

// Inline value patterns
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const API_KEY_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE =
  /(?:\+\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s])\d{3,4}[-.\s]\d{4}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function isSensitiveKey(key: string, extraKeys: string[]): boolean {
  const lower = key.toLowerCase();
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  if (
    SENSITIVE_KEY_TOKENS.some((token) =>
      token.length <= 3 ? words.includes(token) : lower.includes(token)
    )
  ) {
    return true;
  }
  if (extraKeys.some((token) => token && lower.includes(token.toLowerCase()))) {
    return true;
  }
  return false;
}

function isSensitiveHeader(name: string, extraKeys: string[]): boolean {
  if (SENSITIVE_HEADER_RE.test(name)) return true;
  const lower = name.toLowerCase();
  return extraKeys.some((token) => token && lower.includes(token.toLowerCase()));
}

export function redactInlinePatterns(
  value: string,
  onMatch?: () => void
): string {
  let out = value;

  const replaceWithCount = (re: RegExp, replacement: string): void => {
    out = out.replace(re, () => {
      onMatch?.();
      return replacement;
    });
  };

  replaceWithCount(JWT_RE, "[REDACTED_JWT]");
  replaceWithCount(BEARER_RE, "Bearer [REDACTED_TOKEN]");
  replaceWithCount(API_KEY_PREFIX_RE, "[REDACTED_API_KEY]");
  replaceWithCount(EMAIL_RE, "[REDACTED_EMAIL]");

  // Cards must run before PHONE_RE, which would otherwise match "4242-4242-4242" and leak the tail.
  out = out.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/[^\d]/g, "");
    if (passesLuhn(digits)) {
      onMatch?.();
      return "[REDACTED_CARD]";
    }
    return match;
  });

  replaceWithCount(PHONE_RE, "[REDACTED_PHONE]");

  return out;
}

function redactedPlaceholderForKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.includes("email")) return "[REDACTED_EMAIL]";
  if (lower.includes("phone") || lower.includes("mobile") || lower.includes("tel")) {
    return "[REDACTED_PHONE]";
  }
  if (lower.includes("token") || lower.includes("auth") || lower.includes("jwt")) {
    return "[REDACTED_TOKEN]";
  }
  if (lower.includes("card")) return "[REDACTED_CARD]";
  return "[REDACTED]";
}

function redactJsonValue(
  value: unknown,
  extraKeys: string[],
  stats: RedactionStats
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return redactInlinePatterns(value, () => {
      stats.inlinePatternsRedacted += 1;
    });
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, extraKeys, stats));
  }

  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k, extraKeys) && v !== null && v !== undefined) {
        stats.bodyFieldsRedacted += 1;
        out[k] = typeof v === "boolean" ? false : redactedPlaceholderForKey(k);
      } else {
        out[k] = redactJsonValue(v, extraKeys, stats);
      }
    }
    return out;
  }

  return value;
}

function redactHeaders(
  headers: HarNameValue[] | undefined,
  extraKeys: string[],
  stats: RedactionStats
): HarNameValue[] {
  if (!headers) return [];
  return headers.map((h) => {
    if (isSensitiveHeader(h.name, extraKeys)) {
      stats.headersRedacted += 1;
      return { ...h, value: "[REDACTED]" };
    }
    return { ...h, value: redactUrlString(h.value ?? "", extraKeys, stats) };
  });
}

function redactCookies(
  cookies: HarCookie[] | undefined,
  stats: RedactionStats
): HarCookie[] | undefined {
  if (!cookies) return undefined;
  return cookies.map((c) => {
    stats.cookiesRedacted += 1;
    return { ...c, value: "[REDACTED]" };
  });
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function redactUrlString(raw: string, extraKeys: string[], stats: RedactionStats): string {
  const onInline = (): void => {
    stats.inlinePatternsRedacted += 1;
  };
  const parsed = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? safeParseUrl(raw) : null;
  if (!parsed) return redactInlinePatterns(raw, onInline);

  let changed = false;
  if (parsed.username || parsed.password) {
    parsed.username = "";
    parsed.password = "";
    stats.inlinePatternsRedacted += 1;
    changed = true;
  }

  const segments = parsed.pathname.split("/").map((seg) => {
    const decoded = safeDecode(seg);
    const scrubbed = redactInlinePatterns(decoded, onInline);
    if (scrubbed === decoded) return seg;
    changed = true;
    return scrubbed;
  });
  if (changed) parsed.pathname = segments.join("/");

  const params = Array.from(parsed.searchParams.entries()).map(([k, v]): [string, string] => {
    if (isSensitiveKey(k, extraKeys)) {
      stats.queryParamsRedacted += 1;
      changed = true;
      return [k, "[REDACTED]"];
    }
    const scrubbed = redactInlinePatterns(v, onInline);
    if (scrubbed !== v) changed = true;
    return [k, scrubbed];
  });
  if (!changed) return raw;
  parsed.search = new URLSearchParams(params).toString();
  return parsed.toString();
}

function redactUrlAndQuery(
  entry: HarEntry,
  extraKeys: string[],
  stats: RedactionStats
): void {
  // queryString mirrors the URL query; only the URL pass counts toward stats.
  entry.request.url = redactUrlString(entry.request.url, extraKeys, stats);

  if (entry.request.queryString) {
    entry.request.queryString = entry.request.queryString.map((q) => {
      if (isSensitiveKey(q.name, extraKeys)) {
        return { ...q, value: "[REDACTED]" };
      }
      return { ...q, value: redactInlinePatterns(q.value ?? "") };
    });
  }
}

function redactFormEncoded(
  raw: string,
  extraKeys: string[],
  stats: RedactionStats
): string {
  const params = new URLSearchParams(raw);
  for (const [k, v] of Array.from(params.entries())) {
    if (isSensitiveKey(k, extraKeys)) {
      params.set(k, "[REDACTED]");
      stats.bodyFieldsRedacted += 1;
    } else {
      const scrubbed = redactInlinePatterns(v, () => {
        stats.inlinePatternsRedacted += 1;
      });
      if (scrubbed !== v) {
        params.set(k, scrubbed);
      }
    }
  }
  return params.toString();
}

function stripVendorFields(obj: Record<string, unknown>): void {
  for (const key of Object.keys(obj)) {
    if (key.startsWith("_") && key !== "_resourceType") delete obj[key];
  }
}

function redactEntry(
  entry: HarEntry,
  extraKeys: string[],
  options: Required<Pick<SanitizeOptions, "stripBase64" | "maxBodyChars">>,
  stats: RedactionStats
): HarEntry {
  const cloned: HarEntry = structuredClone(entry);
  stripVendorFields(cloned as unknown as Record<string, unknown>);
  stripVendorFields(cloned.request as unknown as Record<string, unknown>);
  stripVendorFields(cloned.response as unknown as Record<string, unknown>);

  cloned.request.headers = redactHeaders(cloned.request.headers, extraKeys, stats);
  cloned.request.cookies = redactCookies(cloned.request.cookies, stats);
  redactUrlAndQuery(cloned, extraKeys, stats);

  if (cloned.request.postData) {
    const reqMime = getRequestMimeType(cloned);
    if (cloned.request.postData.params) {
      cloned.request.postData.params = cloned.request.postData.params.map((p) => {
        if (isSensitiveKey(p.name, extraKeys)) {
          stats.bodyFieldsRedacted += 1;
          return { ...p, value: "[REDACTED]" };
        }
        return {
          ...p,
          value: redactInlinePatterns(p.value ?? "", () => {
            stats.inlinePatternsRedacted += 1;
          }),
        };
      });
    }

    if (typeof cloned.request.postData.text === "string") {
      const parsed = tryParseJson(cloned.request.postData.text);
      if (parsed.ok) {
        const redacted = redactJsonValue(parsed.value, extraKeys, stats);
        cloned.request.postData.text = JSON.stringify(redacted);
      } else if (reqMime.includes("x-www-form-urlencoded")) {
        cloned.request.postData.text = redactFormEncoded(
          cloned.request.postData.text,
          extraKeys,
          stats
        );
      } else {
        cloned.request.postData.text = redactInlinePatterns(
          cloned.request.postData.text,
          () => {
            stats.inlinePatternsRedacted += 1;
          }
        );
      }
    }
  }

  cloned.response.headers = redactHeaders(cloned.response.headers, extraKeys, stats);
  cloned.response.cookies = redactCookies(cloned.response.cookies, stats);

  if (cloned.response.content) {
    const content = cloned.response.content;
    if (content.encoding === "base64" && options.stripBase64) {
      stats.base64BodiesStripped += 1;
      content.text = "[BINARY_CONTENT_STRIPPED]";
      delete content.encoding;
    } else if (typeof content.text === "string") {
      const resMime = getResponseMimeType(cloned);
      const parsed = tryParseJson(content.text);
      if (parsed.ok) {
        const redacted = redactJsonValue(parsed.value, extraKeys, stats);
        content.text = JSON.stringify(redacted);
      } else if (resMime.includes("x-www-form-urlencoded")) {
        content.text = redactFormEncoded(content.text, extraKeys, stats);
      } else {
        let scrubbed = redactInlinePatterns(content.text, () => {
          stats.inlinePatternsRedacted += 1;
        });
        if (scrubbed.length > options.maxBodyChars) {
          scrubbed = `${scrubbed.slice(0, options.maxBodyChars)}\n...[TRUNCATED]`;
        }
        content.text = scrubbed;
      }
    }
  }

  if (cloned.response.redirectURL) {
    cloned.response.redirectURL = redactUrlString(cloned.response.redirectURL, extraKeys, stats);
  }

  if (cloned.serverIPAddress) {
    cloned.serverIPAddress = "[REDACTED_IP]";
  }

  return cloned;
}

export function sanitizeHar(
  input: string | HarArchive,
  options: SanitizeOptions = {}
): SanitizeResult {
  const originalText = typeof input === "string" ? input : JSON.stringify(input);
  const originalBytes = Buffer.byteLength(originalText, "utf8");
  const har = parseHar(input);

  const keepStatic = options.keepStatic ?? false;
  const onlyJson = options.onlyJson ?? false;
  const hosts = options.hosts;
  const extraKeys = options.extraRedactKeys ?? [];
  const stripBase64 = options.stripBase64 ?? true;
  const maxBodyChars = options.maxBodyChars ?? 10_000;

  const stats: RedactionStats = {
    headersRedacted: 0,
    cookiesRedacted: 0,
    queryParamsRedacted: 0,
    bodyFieldsRedacted: 0,
    inlinePatternsRedacted: 0,
    base64BodiesStripped: 0,
    staticEntriesRemoved: 0,
    nonJsonEntriesRemoved: 0,
    hostFilteredEntriesRemoved: 0,
    originalEntryCount: har.log.entries.length,
    keptEntryCount: 0,
    originalBytes,
    sanitizedBytes: 0,
  };

  const keptEntries: HarEntry[] = [];

  for (const entry of har.log.entries) {
    if (!matchesHostFilter(entry.request?.url ?? "", hosts)) {
      stats.hostFilteredEntriesRemoved += 1;
      continue;
    }

    if (!keepStatic && isStaticAsset(entry)) {
      stats.staticEntriesRemoved += 1;
      continue;
    }

    if (onlyJson && !isJsonEntry(entry)) {
      stats.nonJsonEntriesRemoved += 1;
      continue;
    }

    keptEntries.push(
      redactEntry(entry, extraKeys, { stripBase64, maxBodyChars }, stats)
    );
  }

  stats.keptEntryCount = keptEntries.length;

  const pages = har.log.pages?.map((page) =>
    typeof page.title === "string"
      ? { ...page, title: redactUrlString(page.title, extraKeys, stats) }
      : page
  );

  const sanitizedHar: HarArchive = {
    log: {
      ...har.log,
      ...(pages ? { pages } : {}),
      entries: keptEntries,
    },
  };

  const sanitizedBytes = Buffer.byteLength(JSON.stringify(sanitizedHar), "utf8");
  stats.sanitizedBytes = sanitizedBytes;

  return { har: sanitizedHar, stats };
}
