import type { InferredEndpoint } from "../types.js";

/** Statuses whose Response must not carry a body (the Fetch Response constructor throws otherwise). */
export function isNullBodyStatus(status: number): boolean {
  return status === 101 || status === 103 || status === 204 || status === 205 || status === 304;
}

/** Static routes before parameterized ones, so `/users/me` is not shadowed by `/users/:userId`. */
export function bySpecificity(endpoints: InferredEndpoint[]): InferredEndpoint[] {
  return [...endpoints].sort((a, b) => a.pathParams.length - b.pathParams.length);
}

export function originOf(endpoint: InferredEndpoint): string {
  const scheme = endpoint.exampleUrls[0]?.split("://")[0] ?? "https";
  return `${scheme}://${endpoint.host}`;
}

export function isJsonContentType(contentType: string): boolean {
  return contentType.includes("json");
}
