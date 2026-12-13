import { STATUS_CODES } from "node:http";
import type { InferredEndpoint, InferredSchema } from "../types.js";
import { originOf } from "./util.js";

type JsonSchema = Record<string, unknown>;

export interface OpenApiOptions {
  title?: string;
  version?: string;
}

function withNullable(schema: JsonSchema, nullable: boolean | undefined): JsonSchema {
  if (!nullable) return schema;
  if (typeof schema.type === "string") return { ...schema, type: [schema.type, "null"] };
  if (Object.keys(schema).length === 0) return schema;
  return { anyOf: [schema, { type: "null" }] };
}

export function toJsonSchema(schema: InferredSchema): JsonSchema {
  switch (schema.kind) {
    case "string":
      return withNullable({ type: "string", ...(schema.format ? { format: schema.format } : {}) }, schema.nullable);
    case "integer":
    case "number":
    case "boolean":
      return withNullable({ type: schema.kind }, schema.nullable);
    case "null":
      return { type: "null" };
    case "unknown":
      return {};
    case "array":
      return withNullable({ type: "array", items: toJsonSchema(schema.items) }, schema.nullable);
    case "union":
      return withNullable({ anyOf: schema.variants.map(toJsonSchema) }, schema.nullable);
    case "object": {
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, prop] of Object.entries(schema.properties)) {
        properties[key] = toJsonSchema(prop.schema);
        if (prop.required) required.push(key);
      }
      return withNullable(
        { type: "object", properties, ...(required.length ? { required } : {}) },
        schema.nullable
      );
    }
  }
}

/** Generate an OpenAPI 3.1.0 document (as a plain object) from inferred endpoints. */
export function generateOpenApi(
  endpoints: InferredEndpoint[],
  options: OpenApiOptions = {}
): Record<string, unknown> {
  const servers = [...new Set(endpoints.map(originOf))].map((url) => ({ url }));
  const paths: Record<string, Record<string, unknown>> = {};

  for (const ep of endpoints) {
    const path = ep.pathPattern.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    const pathItem = (paths[path] ??= {});
    const method = ep.method.toLowerCase();
    // ponytail: same path+method on two hosts keeps the first; split per server if that matters.
    if (pathItem[method]) continue;

    const parameters = [
      ...ep.pathParams.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
      ...Object.entries(ep.queryParams).map(([name, meta]) => ({
        name,
        in: "query",
        required: meta.required,
        schema: { type: "string" },
        example: meta.example,
      })),
    ];

    const responses: Record<string, unknown> = {};
    for (const status of ep.statuses) {
      const schema = ep.responseSchemas[status];
      responses[String(status)] = {
        description: STATUS_CODES[status] ?? `HTTP ${status}`,
        ...(schema ? { content: { "application/json": { schema: toJsonSchema(schema) } } } : {}),
      };
    }

    pathItem[method] = {
      operationId: ep.id,
      summary: `${ep.method} ${ep.pathPattern}`,
      ...(servers.length > 1 ? { servers: [{ url: originOf(ep) }] } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(ep.requestSchema
        ? { requestBody: { content: { "application/json": { schema: toJsonSchema(ep.requestSchema) } } } }
        : {}),
      responses,
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: options.title ?? "API captured by harforge",
      version: options.version ?? "0.0.0",
    },
    servers,
    paths,
  };
}
