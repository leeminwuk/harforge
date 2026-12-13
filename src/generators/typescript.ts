import type { InferredEndpoint, InferredSchema } from "../types.js";

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function propertyKey(key: string): string {
  return IDENTIFIER_RE.test(key) ? key : JSON.stringify(key);
}

function pascal(input: string): string {
  const out = input
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return /^[A-Za-z]/.test(out) ? out : `T${out}`;
}

function withNull(type: string, schema: InferredSchema): string {
  return "nullable" in schema && schema.nullable ? `${type} | null` : type;
}

function needsParens(type: string): boolean {
  return type.includes("|");
}

function primitive(schema: InferredSchema): string | undefined {
  switch (schema.kind) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "unknown":
      return "unknown";
    default:
      return undefined;
  }
}

/** Collects named interfaces, reusing one name for structurally identical objects. */
class TypeEmitter {
  private readonly bySignature = new Map<string, string>();
  private readonly usedNames = new Set<string>();
  readonly declarations: string[] = [];

  private uniqueName(hint: string): string {
    let name = hint;
    for (let n = 2; this.usedNames.has(name); n++) name = `${hint}${n}`;
    this.usedNames.add(name);
    return name;
  }

  /** Full inline rendering; doubles as the structural signature used for deduplication. */
  private inline(schema: InferredSchema): string {
    const prim = primitive(schema);
    if (prim) return withNull(prim, schema);
    if (schema.kind === "array") {
      const item = this.inline(schema.items);
      return withNull(needsParens(item) ? `(${item})[]` : `${item}[]`, schema);
    }
    if (schema.kind === "union") {
      return withNull(schema.variants.map((v) => this.inline(v)).join(" | "), schema);
    }
    if (schema.kind === "object") {
      const props = Object.entries(schema.properties).map(
        ([k, p]) => `${propertyKey(k)}${p.required ? "" : "?"}: ${this.inline(p.schema)}`
      );
      return withNull(props.length ? `{ ${props.join("; ")} }` : "Record<string, unknown>", schema);
    }
    return "unknown";
  }

  /** Returns a type expression for `schema`, emitting named interfaces for nested objects. */
  typeOf(schema: InferredSchema, nameHint: string): string {
    const prim = primitive(schema);
    if (prim) return withNull(prim, schema);
    if (schema.kind === "array") {
      const item = this.typeOf(schema.items, `${nameHint}Item`);
      return withNull(needsParens(item) ? `(${item})[]` : `${item}[]`, schema);
    }
    if (schema.kind === "union") {
      return withNull(
        schema.variants.map((v) => this.typeOf(v, nameHint)).join(" | "),
        schema
      );
    }
    if (schema.kind === "object") {
      if (Object.keys(schema.properties).length === 0) {
        return withNull("Record<string, unknown>", schema);
      }
      return withNull(this.interfaceFor(schema, nameHint), schema);
    }
    return "unknown";
  }

  private interfaceFor(
    schema: Extract<InferredSchema, { kind: "object" }>,
    nameHint: string
  ): string {
    const signature = this.inline({ ...schema, nullable: false });
    const existing = this.bySignature.get(signature);
    if (existing) return existing;

    const name = this.uniqueName(nameHint);
    this.bySignature.set(signature, name);
    const lines = Object.entries(schema.properties).map(
      ([k, p]) =>
        `  ${propertyKey(k)}${p.required ? "" : "?"}: ${this.typeOf(p.schema, name + pascal(k))};`
    );
    this.declarations.push(`export interface ${name} {\n${lines.join("\n")}\n}`);
    return name;
  }

  /** Emit a top-level named type: an interface for objects, otherwise a type alias. */
  declare(schema: InferredSchema, name: string): void {
    if (schema.kind === "object" && Object.keys(schema.properties).length > 0 && !schema.nullable) {
      const resolved = this.interfaceFor(schema, name);
      if (resolved !== name) {
        this.usedNames.add(name);
        this.declarations.push(`export type ${name} = ${resolved};`);
      }
      return;
    }
    this.usedNames.add(name);
    this.declarations.push(`export type ${name} = ${this.typeOf(schema, name)};`);
  }
}

function responseTypeName(ep: InferredEndpoint, status: number): string {
  const firstSuccess = ep.statuses.find((s) => s >= 200 && s < 300 && ep.responseSchemas[s]);
  return status === firstSuccess ? `${ep.id}Response` : `${ep.id}Response${status}`;
}

/** Generate deduplicated TypeScript interfaces for every endpoint's request and response bodies. */
export function generateTypeScriptTypes(endpoints: InferredEndpoint[]): string {
  const emitter = new TypeEmitter();
  for (const ep of endpoints) {
    if (ep.requestSchema) emitter.declare(ep.requestSchema, `${ep.id}Request`);
    for (const status of ep.statuses) {
      const schema = ep.responseSchemas[status];
      if (schema) emitter.declare(schema, responseTypeName(ep, status));
    }
  }

  return [
    "// Generated by harforge from a sanitized HAR. Do not edit by hand.",
    "",
    emitter.declarations.join("\n\n"),
    "",
  ].join("\n");
}
