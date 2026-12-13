import assert from "node:assert/strict";
import { test } from "node:test";
import { inferEndpoints, inferSchema, mergeSchemas, normalizePath, sanitizeHar } from "../src/index.js";
import { fixtureText } from "./fixture.js";

test("normalizePath detects ids and names params from the previous segment", () => {
  assert.deepEqual(normalizePath("/users/42/posts/550e8400-e29b-41d4-a716-446655440000"), {
    pattern: "/users/:userId/posts/:postId",
    params: ["userId", "postId"],
  });
  assert.deepEqual(normalizePath("/user-profiles/7").pattern, "/user-profiles/:userProfileId");
  assert.deepEqual(normalizePath("/a/1/2").params, ["aId", "id"]);
  assert.deepEqual(normalizePath("/users/[REDACTED_EMAIL]").pattern, "/users/:userId");
  assert.deepEqual(normalizePath("/").pattern, "/");
});

test("mergeSchemas: missing keys become optional, null becomes nullable", () => {
  const merged = mergeSchemas(inferSchema({ a: 1, b: "x", c: null }), inferSchema({ a: 2.5, c: "y" }));
  assert.deepEqual(merged, {
    kind: "object",
    sampleCount: 2,
    properties: {
      a: { schema: { kind: "number" }, required: true },
      b: { schema: { kind: "string" }, required: false },
      c: { schema: { kind: "string", nullable: true }, required: true },
    },
  });
});

test("mergeSchemas: unions merge same-family variants instead of dropping them", () => {
  let s = mergeSchemas(inferSchema("x"), inferSchema({ a: 1 }));
  s = mergeSchemas(s, inferSchema({ b: true }));
  s = mergeSchemas(s, inferSchema(1));
  s = mergeSchemas(s, inferSchema(1.5));
  assert.equal(s.kind, "union");
  if (s.kind !== "union") return;
  assert.deepEqual(s.variants.map((v) => v.kind), ["string", "object", "number"]);
  const obj = s.variants[1];
  assert.ok(obj?.kind === "object" && "a" in obj.properties && "b" in obj.properties);
});

test("mergeSchemas: an unknown that saw null keeps nullability", () => {
  assert.deepEqual(mergeSchemas({ kind: "unknown", nullable: true }, { kind: "boolean" }), {
    kind: "boolean",
    nullable: true,
  });
});

test("inferEndpoints groups parameterized calls and merges their schemas", () => {
  const endpoints = inferEndpoints(sanitizeHar(fixtureText()).har);
  assert.equal(endpoints.length, 8);

  const user = endpoints.find((e) => e.method === "GET" && e.pathPattern === "/v1/users/:userId");
  assert.ok(user);
  assert.equal(user.callCount, 2);
  const schema = user.responseSchemas[200];
  assert.ok(schema?.kind === "object");
  assert.equal(schema.properties.nickname?.required, false);
  assert.deepEqual(schema.properties.avatarUrl?.schema, { kind: "string", format: "uri", nullable: true });
  assert.deepEqual(schema.properties.score?.schema, { kind: "number" });

  const list = endpoints.find((e) => e.method === "GET" && e.pathPattern === "/v1/users");
  assert.deepEqual(list?.queryParams.page, { example: "1", required: true });
  assert.equal(list?.queryParams.api_key?.required, false);

  const orders = endpoints.find((e) => e.method === "POST" && e.pathPattern === "/v1/orders");
  assert.deepEqual(orders?.statuses, [201, 422]);
  assert.equal(orders?.sampleStatus, 201, "2xx sample preferred over the 422");

  assert.deepEqual(
    inferEndpoints(sanitizeHar(fixtureText()).har, { includeStatuses: [422] }).map((e) => e.statuses),
    [[422]]
  );
});
