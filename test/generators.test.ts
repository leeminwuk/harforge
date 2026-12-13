import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import {
  generateMarkdownSummary,
  generateMswHandlers,
  generateOpenApi,
  generatePlaywrightMocks,
  generateTypeScriptTypes,
  inferEndpoints,
  sanitizeHar,
  type InferredEndpoint,
} from "../src/index.js";
import { fixtureText } from "./fixture.js";

const { har, stats } = sanitizeHar(fixtureText());
const endpoints = inferEndpoints(har);

function assertValidTs(source: string): void {
  const { diagnostics } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  assert.deepEqual(
    (diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    []
  );
}

function ep(method: string, pathPattern: string, pathParams: string[]): InferredEndpoint {
  return {
    id: `${method}${pathParams.length}`,
    method,
    host: "api.example.test",
    pathPattern,
    pathParams,
    queryParams: {},
    statuses: [200],
    responseSchemas: {},
    sampleStatus: 200,
    sampleContentType: "application/json",
    sampleResponseBody: { ok: true },
    callCount: 1,
    exampleUrls: [`https://api.example.test${pathPattern}`],
  };
}

test("msw: valid TS with v2 handlers, preserved statuses and null-body 204", () => {
  const out = generateMswHandlers(endpoints);
  assertValidTs(out);
  assert.match(out, /import \{ http, HttpResponse \} from "msw";/);
  assert.match(out, /http\.get\("https:\/\/api\.example\.test\/v1\/users\/:userId", /);
  assert.match(out, /http\.post\("https:\/\/api\.example\.test\/v1\/orders"[\s\S]*?\{ status: 201 \}/);
  assert.match(out, /http\.delete\([^)]*\) => \{\n    return new HttpResponse\(null, \{ status: 204 \}\);/);
  assert.match(out, /HttpResponse\.text\("ok", \{ status: 200, headers: \{ "Content-Type": "text\/plain" \} \}\)/);
  assert.ok(out.includes("[REDACTED_EMAIL]"));
});

test("msw: static routes are registered before parameterized ones", () => {
  const out = generateMswHandlers([ep("GET", "/users/:userId", ["userId"]), ep("GET", "/users/me", [])]);
  assert.ok(out.indexOf("/users/me") < out.indexOf("/users/:userId"));
  assert.match(generateMswHandlers([ep("GET", "/v1/items:batchGet", [])]), /items\\\\:batchGet/);
});

test("playwright: registerHarMocks with glob routes, method checks, specific routes last", () => {
  const out = generatePlaywrightMocks(endpoints);
  assertValidTs(out);
  assert.match(out, /export async function registerHarMocks\(page: Page\): Promise<void>/);
  assert.ok(out.includes('page.route("*://api.example.test/v1/users/*{,?**}"'));
  assert.ok(out.includes('if (route.request().method() !== "DELETE") return route.fallback();'));
  assert.match(out, /status: 201,\n      json:/);

  const ordered = generatePlaywrightMocks([ep("GET", "/users/me", []), ep("GET", "/users/:userId", ["userId"])]);
  assert.ok(ordered.indexOf("/users/*{") < ordered.indexOf("/users/me{"), "generic route registered first");
});

test("types: optional, nullable, quoted keys, arrays and deduplicated interfaces", () => {
  const out = generateTypeScriptTypes(endpoints);
  assertValidTs(out);
  assert.match(out, /export interface GetV1UsersByUserIdResponse \{/);
  assert.match(out, /  nickname\?: string;/);
  assert.match(out, /  avatarUrl: string \| null;/);
  assert.match(out, /  "shipping-address"\?: string;/);
  assert.match(out, /  nextCursor\?: null;/);
  assert.match(out, /export type GetV1UsersByUserIdOrdersResponse = GetV1UsersByUserIdOrdersResponseItem\[\];/);
  assert.match(out, /export interface PostV1OrdersResponse422 \{\n  error: PostV1OrdersResponse422Error;/);
  // {sku, qty} appears in both the order request and the orders list response: one interface.
  assert.equal(out.match(/  sku: string;\n  qty: number;/g)?.length, 1);
  assert.match(out, /  items: PostV1OrdersRequestItemsItem\[\];\n  coupon\?: string;/);
});

test("types: unions and nullable arrays render with parentheses", () => {
  const out = generateTypeScriptTypes([
    {
      ...ep("GET", "/x", []),
      responseSchemas: {
        200: {
          kind: "object",
          sampleCount: 1,
          properties: {
            mixed: { schema: { kind: "array", items: { kind: "union", variants: [{ kind: "string" }, { kind: "integer" }] } }, required: true },
            maybe: { schema: { kind: "array", items: { kind: "string", nullable: true }, nullable: true }, required: false },
            empty: { schema: { kind: "object", properties: {}, sampleCount: 1 }, required: true },
          },
        },
      },
    },
  ]);
  assertValidTs(out);
  assert.match(out, /  mixed: \(string \| number\)\[\];/);
  assert.match(out, /  maybe\?: \(string \| null\)\[\] \| null;/);
  assert.match(out, /  empty: Record<string, unknown>;/);
});

test("openapi: 3.1.0 with {param} paths, parameters, requestBody and per-status responses", () => {
  const doc = generateOpenApi(endpoints) as {
    openapi: string;
    servers: Array<{ url: string }>;
    paths: Record<string, Record<string, any>>;
  };
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(doc.servers, [{ url: "https://api.example.test" }]);
  assert.ok(!Object.keys(doc.paths).some((p) => p.includes(":")));

  const getUser = doc.paths["/v1/users/{userId}"]?.get;
  assert.deepEqual(getUser.parameters, [{ name: "userId", in: "path", required: true, schema: { type: "string" } }]);
  const userSchema = getUser.responses["200"].content["application/json"].schema;
  assert.deepEqual(userSchema.properties.avatarUrl, { type: ["string", "null"], format: "uri" });
  assert.ok(!userSchema.required.includes("nickname"));
  assert.ok(doc.paths["/v1/users/{userId}"]?.delete.responses["204"]);

  const post = doc.paths["/v1/orders"]?.post;
  assert.equal(post.requestBody.content["application/json"].schema.type, "object");
  assert.deepEqual(Object.keys(post.responses), ["201", "422"]);
  assert.equal(post.responses["422"].description, "Unprocessable Entity");

  const list = doc.paths["/v1/users"]?.get;
  assert.deepEqual(list.parameters.map((p: any) => [p.name, p.in, p.required]), [
    ["page", "query", true],
    ["api_key", "query", false],
  ]);
});

test("markdown: stats, overview table, compact schemas, maxEndpoints", () => {
  const out = generateMarkdownSummary(endpoints, { stats });
  assert.match(out, /## Sanitization\n- Entries: 11\/14 kept \(removed: 3 static\)/);
  assert.match(out, /Host: api\.example\.test/);
  assert.match(out, /\| GET \| `\/v1\/users\/:userId` \| 200 \| 2 \|/);
  assert.ok(out.includes("nickname?:str,avatarUrl:str<uri>|null"));
  assert.ok(out.includes('"shipping-address"?:str'));
  assert.ok(out.includes("- 422: `{error:{code:str,message:str}}`"));

  const limited = generateMarkdownSummary(endpoints, { maxEndpoints: 2 });
  assert.match(limited, /## Endpoints \(2 of 8\)/);
  assert.equal(limited.match(/^### /gm)?.length, 2);
});
