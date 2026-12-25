/**
 * Two harmless ways models write an input, read as what they mean instead of
 * refused. Measured 25 Dec 2026 on ten trial conversations: `launch: "true"`
 * was refused 8 times and `get_entity({id})` 7 times, each a call that did
 * nothing and was sent again.
 *
 *   - a value sent as TEXT where the input takes no text: "true" for a
 *     boolean, "5" for a number, a JSON list or object for a list or object;
 *   - `id` for the one id a tool requires (`entityId`), when that one is
 *     missing, the tool has no `id` of its own, and takes no other thing's
 *     id. Never read as a place (`workspaceId`, `projectId`, `sessionId`).
 *
 * Nothing is guessed: text the input does take stays text, text that is not
 * exactly one of these forms is refused as before, and the tool's own check
 * reads the result. Top level only. PURE.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** Where a call runs or is filed, never the thing it is about. */
const PLACE_IDS: ReadonlySet<string> = new Set([
  "workspaceId",
  "projectId",
  "sessionId",
]);

function typesOf(schema: unknown): string[] {
  const type = (schema as { type?: unknown } | null | undefined)?.type;
  return typeof type === "string"
    ? [type]
    : Array.isArray(type)
      ? type.filter((t): t is string => typeof t === "string")
      : [];
}

function meant(value: unknown, types: readonly string[]): unknown {
  if (typeof value !== "string" || types.length === 0) return value;
  if (types.includes("string")) return value;
  const text = value.trim();
  if (types.includes("boolean") && (text === "true" || text === "false"))
    return text === "true";
  if (
    (types.includes("number") || types.includes("integer")) &&
    NUMBER.test(text)
  )
    return Number(text);
  const opens = text[0];
  if (
    (opens === "[" && types.includes("array")) ||
    (opens === "{" && types.includes("object"))
  ) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

export function readHarmlessForms(
  args: Record<string, unknown>,
  schema: Tool["inputSchema"]
): Record<string, unknown> {
  if (args) return args;
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  const missing = (schema.required ?? []).filter((k) => args[k] === undefined);
  const only = missing.length === 1 ? missing[0]! : "";
  const named =
    "id" in args &&
    !Object.hasOwn(props, "id") &&
    only.endsWith("Id") &&
    // "Move these, id …" may mean the thing moved, not the space it goes to.
    !PLACE_IDS.has(only) &&
    // Another thing the call could mean by "id": then it is not ours to say.
    !Object.keys(props).some(
      (k) => k.endsWith("Id") && k !== only && !PLACE_IDS.has(k)
    )
      ? only
      : undefined;
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      const to = key === "id" && named ? named : key;
      return [
        to,
        Object.hasOwn(props, to) ? meant(value, typesOf(props[to])) : value,
      ];
    })
  );
}
