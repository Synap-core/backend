/**
 * Declared sync mapping — how a capability says, AS DATA, which provider records
 * its connection mirrors and how each one becomes a canonical Synap shape
 * (decision D7 of plan 8b0929c2: a small fixed set of shapes owned by Synap, ONE
 * writer each, every tool declaring its mapping into them).
 *
 * The declaration extends the existing `tools[].metadata.sync.kinds.<kind>` with
 * ONE key, `mapping` (never a second format):
 *
 *   - `shape` + `form`: the canonical shape and how the record presents it
 *     (`event/record`, `person/contact`, `person/correspondents`); the shape's
 *     writer (`shape-writers.ts`) owns the rules every tool shares.
 *   - `read`: the ONE read verb, its result collection, its page max, and its
 *     params with `{variables}` (the first-import window, the steady watermark).
 *   - `record`: field paths from the provider record into the shape.
 *   - `changeToken`: reserved for the provider's change token (W4).
 *
 * ONE reader, `readKindMapping`: the row's declared mapping when it carries
 * one (validated; an invalid one FAILS the kind, it never falls back), else the
 * built-in mapping registered for that provider and kind — the old
 * `metadata.sync` shape every pod carries today — else none. PURE: no I/O, no
 * import of the capability door (the pure mappers and their tests load it).
 */

import { z } from "zod";

// ── Path language ───────────────────────────────────────────────────────────────
//
//   a.b           walk
//   a|b           the first alternative with a value (text reads only)
//   list[k=v]     the first element whose `k` equals `v`, case-insensitively
//   list[k?]      the first element whose `k` is truthy, else the first element

interface PathSegment {
  key: string;
  select?: { path: string; equals: string } | { path: string; prefer: true };
}

function splitOutsideBrackets(path: string): string[] {
  const out: string[] = [];
  let buf = "";
  let depth = 0;
  for (const ch of path) {
    if (ch === "[") depth += 1;
    if (ch === "]") depth -= 1;
    if (ch === "." && depth === 0) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out;
}

function parseSegment(raw: string): PathSegment {
  const open = raw.indexOf("[");
  if (open < 0 || !raw.endsWith("]")) return { key: raw };
  const key = raw.slice(0, open);
  const inner = raw.slice(open + 1, -1);
  if (inner.endsWith("?")) {
    return { key, select: { path: inner.slice(0, -1), prefer: true } };
  }
  const eq = inner.indexOf("=");
  if (eq < 0) return { key, select: { path: inner, prefer: true } };
  return {
    key,
    select: { path: inner.slice(0, eq), equals: inner.slice(eq + 1) },
  };
}

function step(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return (value as Record<string, unknown>)[key];
}

/** The raw value at ONE path (no alternatives). Never throws. */
export function readPath(record: unknown, path: string): unknown {
  let value: unknown = record;
  for (const raw of splitOutsideBrackets(path)) {
    const seg = parseSegment(raw);
    value = seg.key ? step(value, seg.key) : value;
    if (!seg.select) continue;
    if (!Array.isArray(value)) return undefined;
    const sel = seg.select;
    if ("equals" in sel) {
      const want = sel.equals.toLowerCase();
      value = value.find((el) => {
        const v = readPath(el, sel.path);
        return typeof v === "string" && v.toLowerCase() === want;
      });
    } else {
      value = value.find((el) => !!readPath(el, sel.path)) ?? value[0];
    }
  }
  return value;
}

/** The first alternative that is a non-empty string, trimmed. */
export function readText(
  record: unknown,
  expr: string | undefined
): string | undefined {
  if (!expr) return undefined;
  for (const path of expr.split("|")) {
    const v = readPath(record, path);
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

/** The raw string at a path, untrimmed (what a header parser expects). */
export function readRawString(
  record: unknown,
  path: string | undefined
): string | undefined {
  if (!path) return undefined;
  const v = readPath(record, path);
  return typeof v === "string" ? v : undefined;
}

export function readList(record: unknown, path: string): unknown[] {
  const v = readPath(record, path);
  return Array.isArray(v) ? v : [];
}

// ── The declaration ─────────────────────────────────────────────────────────────

const condition = z
  .object({
    path: z.string().min(1),
    /** Strict equality with this value; absent = the value is truthy. */
    equals: z.string().optional(),
    /** The value is an array holding this item. */
    contains: z.string().optional(),
  })
  .strict();
export type MappingCondition = z.infer<typeof condition>;

export function conditionHolds(record: unknown, c: MappingCondition): boolean {
  const v = readPath(record, c.path);
  if (c.contains !== undefined) {
    return Array.isArray(v) && v.includes(c.contains);
  }
  if (c.equals !== undefined) return v === c.equals;
  return !!v;
}

const paramValue = z.union([z.string(), z.number(), z.boolean()]);

const readDecl = z
  .object({
    verb: z.string().min(1),
    /** The result field holding the page's records. */
    collection: z.string().min(1),
    /** The result field holding the next page token. */
    nextPageToken: z.string().min(1).default("nextPageToken"),
    /** The verb's max page size; `{pageSize}` is clamped to [1, pageMax]. */
    pageMax: z.number().int().positive(),
    params: z.record(z.string(), paramValue).default({}),
    /** Applied on a steady run, per param, when every variable it names has a value. */
    steadyParams: z.record(z.string(), paramValue).default({}),
  })
  .strict();

const eventRecord = z
  .object({
    id: z.string().min(1),
    idProperty: z.string().min(1).optional(),
    title: z.string().optional(),
    url: z.string().optional(),
    skipWhen: z.array(condition).default([]),
    start: z.string().min(1),
    end: z.string().optional(),
    allDay: z
      .object({ present: z.string().min(1), absent: z.string().min(1) })
      .strict()
      .optional(),
    location: z.string().optional(),
    meetingUrl: z.string().optional(),
    description: z.string().optional(),
    attendees: z
      .object({
        list: z.string().min(1),
        email: z.string().min(1),
        name: z.string().optional(),
        status: z.string().optional(),
        skipWhen: z.array(condition).default([]),
      })
      .strict()
      .optional(),
  })
  .strict();

const contactRecord = z
  .object({
    id: z.string().min(1),
    idProperty: z.string().min(1).optional(),
    url: z.string().optional(),
    skipWhen: z.array(condition).default([]),
    name: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    jobTitle: z.string().optional(),
  })
  .strict();

const correspondentsRecord = z
  .object({
    id: z.string().min(1),
    skipWhen: z.array(condition).default([]),
    messages: z.string().min(1),
    message: z
      .object({
        time: z.string().optional(),
        /** A message the connection's owner wrote. A thread with none is skipped. */
        fromSelf: condition,
        /** The owner's own address(es), read on the messages they wrote. */
        from: z.string().min(1),
        /** Every address list of a message, in reading order. */
        addresses: z.array(z.string().min(1)).min(1),
      })
      .strict(),
  })
  .strict();

const common = {
  version: z.literal(1),
  read: readDecl,
  /** The provider's change token (Gmail historyId, Calendar syncToken): W4. */
  changeToken: z.string().nullable().optional(),
};

export const syncKindMappingSchema = z.discriminatedUnion("form", [
  z
    .object({
      ...common,
      shape: z.literal("event"),
      form: z.literal("record"),
      record: eventRecord,
    })
    .strict(),
  z
    .object({
      ...common,
      shape: z.literal("person"),
      form: z.literal("contact"),
      record: contactRecord,
    })
    .strict(),
  z
    .object({
      ...common,
      shape: z.literal("person"),
      form: z.literal("correspondents"),
      record: correspondentsRecord,
    })
    .strict(),
]);

/** A mapping as authored (defaults optional). */
export type SyncKindMappingInput = z.input<typeof syncKindMappingSchema>;
/** A validated mapping (defaults filled). */
export type SyncKindMapping = z.output<typeof syncKindMappingSchema>;
export type EventMapping = Extract<SyncKindMapping, { form: "record" }>;
export type ContactMapping = Extract<SyncKindMapping, { form: "contact" }>;
export type CorrespondentsMapping = Extract<
  SyncKindMapping,
  { form: "correspondents" }
>;

// ── Built-in mappings (the old metadata.sync shape) ─────────────────────────────

const BUILT_IN = new Map<string, SyncKindMapping>();

/** Register the mapping a provider's kind uses when its tool row declares none. */
export function registerBuiltInMapping(
  provider: string,
  kind: string,
  mapping: SyncKindMappingInput
): SyncKindMapping {
  const parsed = syncKindMappingSchema.parse(mapping);
  BUILT_IN.set(`${provider}\u0000${kind}`, parsed);
  return parsed;
}

export function getBuiltInMapping(
  provider: string,
  kind: string
): SyncKindMapping | undefined {
  return BUILT_IN.get(`${provider}\u0000${kind}`);
}

export type ReadKindMapping =
  | { status: "declared"; mapping: SyncKindMapping }
  | { status: "built-in"; mapping: SyncKindMapping }
  | { status: "none" }
  | { status: "invalid"; message: string; verb: string };

/**
 * THE reader (pure). The tool row's `metadata.sync.kinds.<kind>.mapping` when
 * present, else the built-in mapping, else `none` (the kind has no mapping).
 *
 * A declared mapping that does not validate, or whose shape/form differs from
 * the built-in one (the kind's registered writer and profile slugs), is
 * `invalid`: a bad declaration must fail the kind where the person sees it,
 * never quietly run the built-in instead (`mappingFor` throws it).
 */
export function readKindMapping(
  provider: string,
  kind: string,
  toolMetadata: Record<string, unknown> | null | undefined
): ReadKindMapping {
  const builtIn = getBuiltInMapping(provider, kind);
  // Not `readPath`: a kind key may hold a dot (`email.thread`).
  const kinds = step(step(toolMetadata, "sync"), "kinds");
  const declared = step(step(kinds, kind), "mapping");
  if (declared === undefined || declared === null) {
    return builtIn
      ? { status: "built-in", mapping: builtIn }
      : { status: "none" };
  }
  const declaredVerb = readPath(declared, "read.verb");
  const verb =
    typeof declaredVerb === "string" && declaredVerb
      ? declaredVerb
      : `${kind} mapping`;
  const parsed = syncKindMappingSchema.safeParse(declared);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: "invalid",
      verb,
      message:
        `The declared sync mapping of ${provider} ${kind} is not valid` +
        (issue
          ? ` (${issue.path.map(String).join(".") || "mapping"}: ${issue.message})`
          : ""),
    };
  }
  if (
    builtIn &&
    (parsed.data.shape !== builtIn.shape || parsed.data.form !== builtIn.form)
  ) {
    return {
      status: "invalid",
      verb,
      message: `The declared sync mapping of ${provider} ${kind} is ${parsed.data.shape}/${parsed.data.form}; this kind writes ${builtIn.shape}/${builtIn.form}`,
    };
  }
  return { status: "declared", mapping: parsed.data };
}

// ── Params ──────────────────────────────────────────────────────────────────────

export type MappingVariables = Record<string, string | number | null>;

const VAR = /\{([a-zA-Z]+)\}/g;

/**
 * One param value with its `{variables}` filled. A value that is exactly one
 * variable keeps the variable's type (`{pageSize}` stays a number). Returns
 * `undefined` when a variable it names has no value (the param is left out).
 */
export function fillParam(
  value: string | number | boolean,
  vars: MappingVariables
): string | number | boolean | undefined {
  if (typeof value !== "string") return value;
  const whole = /^\{([a-zA-Z]+)\}$/.exec(value);
  if (whole) {
    const v = vars[whole[1]!];
    return v === null || v === undefined || v === "" ? undefined : v;
  }
  let missing = false;
  const filled = value.replace(VAR, (_m, name: string) => {
    const v = vars[name];
    if (v === null || v === undefined || v === "") {
      missing = true;
      return "";
    }
    return String(v);
  });
  return missing ? undefined : filled;
}

export function fillParams(
  params: Record<string, string | number | boolean>,
  vars: MappingVariables
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    const filled = fillParam(value, vars);
    if (filled !== undefined) out[key] = filled;
  }
  return out;
}

/** Whether a read pages across the kind's configured sources (`{source}`). */
export function readUsesSources(read: SyncKindMapping["read"]): boolean {
  return [
    ...Object.values(read.params),
    ...Object.values(read.steadyParams),
  ].some((v) => typeof v === "string" && v.includes("{source}"));
}
