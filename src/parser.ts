import type { HarArchive, HarEntry } from "./types.js";

const STATIC_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".map",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".svg",
  ".ico",
  ".bmp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp4",
  ".webm",
  ".ogg",
  ".mp3",
  ".wav",
  ".wasm",
  ".pdf",
]);

const STATIC_RESOURCE_TYPES = new Set([
  "image",
  "font",
  "stylesheet",
  "script",
  "media",
  "manifest",
  "texttrack",
  "other",
]);

export function parseHar(input: string | unknown): HarArchive {
  let parsed: unknown;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid HAR JSON: ${message}`);
    }
  } else {
    parsed = input;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("log" in parsed) ||
    !parsed.log ||
    typeof parsed.log !== "object" ||
    !("entries" in parsed.log) ||
    !Array.isArray((parsed.log as { entries?: unknown }).entries)
  ) {
    throw new Error("Invalid HAR structure: expected an object with 'log.entries' array.");
  }

  const entries = (parsed.log as { entries: unknown[] }).entries;
  entries.forEach((entry, index) => {
    const e = entry as Partial<HarEntry> | null;
    if (
      !e ||
      typeof e !== "object" ||
      !e.request ||
      typeof e.request.url !== "string" ||
      !e.response ||
      typeof e.response !== "object"
    ) {
      throw new Error(
        `Invalid HAR entry at index ${index}: expected 'request.url' and 'response'.`
      );
    }
  });

  return parsed as HarArchive;
}

export function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

export function getResponseMimeType(entry: HarEntry): string {
  const fromContent = entry.response?.content?.mimeType;
  if (fromContent) return fromContent.split(";")[0]?.trim().toLowerCase() ?? "";

  const header = entry.response?.headers?.find(
    (h) => h.name.toLowerCase() === "content-type"
  );
  return header?.value?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function getRequestMimeType(entry: HarEntry): string {
  const fromPost = entry.request?.postData?.mimeType;
  if (fromPost) return fromPost.split(";")[0]?.trim().toLowerCase() ?? "";

  const header = entry.request?.headers?.find(
    (h) => h.name.toLowerCase() === "content-type"
  );
  return header?.value?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isStaticAsset(entry: HarEntry): boolean {
  const method = (entry.request?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return false;
  }

  const mime = getResponseMimeType(entry);
  if (
    mime.startsWith("image/") ||
    mime.startsWith("font/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    mime === "text/css" ||
    mime === "application/javascript" ||
    mime === "text/javascript" ||
    mime === "application/x-javascript" ||
    mime === "application/wasm"
  ) {
    return true;
  }

  if (entry._resourceType && STATIC_RESOURCE_TYPES.has(entry._resourceType.toLowerCase())) {
    // Only treat as static when response is not JSON
    if (!mime.includes("json")) {
      return true;
    }
  }

  const parsed = safeParseUrl(entry.request?.url ?? "");
  if (parsed) {
    const pathname = parsed.pathname.toLowerCase();
    const lastDot = pathname.lastIndexOf(".");
    if (lastDot !== -1) {
      const ext = pathname.slice(lastDot);
      if (STATIC_EXTENSIONS.has(ext)) {
        return true;
      }
    }
  }

  return false;
}

export function tryParseJson(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: false };
  const trimmed = text.trim();
  if (!trimmed) return { ok: false };
  const first = trimmed[0];
  if (first !== "{" && first !== "[" && first !== '"') {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

export function isJsonEntry(entry: HarEntry): boolean {
  const resMime = getResponseMimeType(entry);
  const reqMime = getRequestMimeType(entry);
  if (resMime.includes("json") || reqMime.includes("json")) {
    return true;
  }
  if (tryParseJson(entry.response?.content?.text).ok) {
    return true;
  }
  if (tryParseJson(entry.request?.postData?.text).ok) {
    return true;
  }
  return false;
}

export function matchesHostFilter(rawUrl: string, hosts?: string[]): boolean {
  if (!hosts || hosts.length === 0) return true;
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return false;
  const hostname = parsed.hostname.toLowerCase();

  return hosts.some((pattern) => {
    const p = pattern.trim().toLowerCase();
    if (!p) return false;
    if (p === "*") return true;
    if (p.startsWith("*.")) {
      const suffix = p.slice(1); // ".example.com"
      return hostname === p.slice(2) || hostname.endsWith(suffix);
    }
    return hostname === p;
  });
}
