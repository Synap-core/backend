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
 *     (`event/record`, `person/contact`, `person/correspondents`,
 *     `channel/thread`); the shape's writer (`shape-writers.ts`) owns the
 *     rules every tool shares.
 *   - `read`: the ONE read verb, its result collection, its page max, and its
 *     params with `{variables}` (the first-import window, the steady watermark);
 *     for a channel, `read.detail`: the per-record full-content read.
 *   - `record`: field paths from the provider record into the shape.
 *   - `changeToken`: reserved for the provider's change token (W4).
 *
 * ONE reader, `readKindMapping`: the row's declared mapping when it carries
 * one (validated; an invalid one FAILS the kind, it never falls back), else the
 * built-in mapping registered for that provider and kind — the old
 * `metadata.sync` shape every pod carries today — else none; with it, the
 * person's intake rules for one connection (its private record's `intake`),
 * written in the same condition grammar as the mapping's `skipWhen`. PURE: no
 * I/O, no import of the capability door (the pure mappers and their tests load
 * it).
 */

import { z } from "zod";
import { intakeTypeKeys } from "@synap-core/types/capability-intents";
import { SAME_AS_SCHEMES, isSameAsScheme } from "./same-as.js";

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
  // Own keys only: provider data never reaches `constructor`, `__proto__`…
  return Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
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

/**
 * The value types a declared record can fill (the property's DECLARED type,
 * `property_defs.value_type`). A property of any other type (an entity link, a
 * list, an object, a secret) is not filled from provider text.
 */
export const DECLARED_VALUE_TYPES = [
  "string",
  "number",
  "boolean",
  "date",
] as const;
export type DeclaredValueType = (typeof DECLARED_VALUE_TYPES)[number];

export function isDeclaredValueType(v: unknown): v is DeclaredValueType {
  return (DECLARED_VALUE_TYPES as readonly unknown[]).includes(v);
}

const PLAIN_NUMBER = /^-?\d{1,15}(\.\d{1,15})?$/;
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

/**
 * ONE raw value converted STRICTLY to a declared type, else `undefined`
 * (left out: never guessed, never written as text into a number). string: a
 * non-empty string; number: a finite number or a plain decimal string;
 * boolean: a boolean or "true" / "false"; date: an ISO date or date-time
 * string, kept as a date-only string or normalised to an ISO instant.
 */
export function convertDeclaredValue(
  raw: unknown,
  type: DeclaredValueType
): string | number | boolean | undefined {
  switch (type) {
    case "string":
      return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
    case "number": {
      if (typeof raw === "number")
        return Number.isFinite(raw) ? raw : undefined;
      if (typeof raw !== "string") return undefined;
      const t = raw.trim();
      return PLAIN_NUMBER.test(t) ? Number(t) : undefined;
    }
    case "boolean": {
      if (typeof raw === "boolean") return raw;
      if (typeof raw !== "string") return undefined;
      const t = raw.trim().toLowerCase();
      return t === "true" ? true : t === "false" ? false : undefined;
    }
    case "date": {
      if (typeof raw !== "string") return undefined;
      const t = raw.trim();
      if (!DATE_PREFIX.test(t)) return undefined;
      const ms = Date.parse(t);
      if (!Number.isFinite(ms)) return undefined;
      return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : new Date(ms).toISOString();
    }
  }
}

/** The first alternative (`a|b`) holding a value at all, raw (not text-only). */
export function readFirstValue(
  record: unknown,
  expr: string | undefined
): unknown {
  if (!expr) return undefined;
  for (const path of expr.split("|")) {
    const v = readPath(record, path);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

export function readList(record: unknown, path: string): unknown[] {
  const v = readPath(record, path);
  return Array.isArray(v) ? v : [];
}

// ── The declaration ─────────────────────────────────────────────────────────────

/**
 * A condition on a record: the mapping's `skipWhen` (the author's, the same for
 * everyone) and the person's intake rules (`intake.exclude` of the connection) are
 * written in this ONE grammar and read by the one reader below.
 *
 *   { path }                     the value is truthy (present)
 *   { path, equals }             the value is exactly this string
 *   { path, contains }           the value is an array holding this item
 *   { path, matches }            the value is a string matching this pattern, or
 *                                one of these patterns, case-insensitively; `*`
 *                                stands for any run of characters
 *   { any, path, ... }           `path` (and its test) read on each element of
 *                                the list at `any`: holds when one element holds
 *                                (a thread's messages, a record's labels)
 */
const conditionShape = z
  .object({
    path: z.string().min(1),
    /** Strict equality with this value; absent = the value is truthy. */
    equals: z.string().optional(),
    /** The value is an array holding this item. */
    contains: z.string().optional(),
    /** The value is a string matching this pattern (`*` = any run), or one of these. */
    matches: z
      .union([z.string().min(1), z.array(z.string().min(1)).min(1).max(20)])
      .optional(),
    /** Read the condition on each element of the list at this path. */
    any: z.string().min(1).optional(),
  })
  .strict();

const condition = conditionShape.refine(
  (c) =>
    [c.equals, c.contains, c.matches].filter((t) => t !== undefined).length <=
    1,
  { message: "a condition tests at most one of equals, contains, matches" }
);
export type MappingCondition = z.infer<typeof condition>;

/**
 * Whether `pattern` matches the whole of `value`, case-insensitively, where
 * `*` stands for any run of characters. Linear-backtracking wildcard match, no
 * regular expression built from data (a person's pattern can never be slow).
 */
export function wildcardMatches(pattern: string, value: string): boolean {
  const p = pattern.toLowerCase();
  const v = value.toLowerCase();
  let pi = 0;
  let vi = 0;
  let star = -1;
  let mark = 0;
  while (vi < v.length) {
    if (pi < p.length && p[pi] !== "*" && p[pi] === v[vi]) {
      pi += 1;
      vi += 1;
    } else if (pi < p.length && p[pi] === "*") {
      star = pi;
      mark = vi;
      pi += 1;
    } else if (star >= 0) {
      pi = star + 1;
      mark += 1;
      vi = mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

export function conditionHolds(record: unknown, c: MappingCondition): boolean {
  if (c.any !== undefined) {
    const { any: list, ...inner } = c;
    return readList(record, list).some((el) => conditionHolds(el, inner));
  }
  const v = readPath(record, c.path);
  if (c.contains !== undefined) {
    return Array.isArray(v) && v.includes(c.contains);
  }
  if (c.equals !== undefined) return v === c.equals;
  if (c.matches !== undefined) {
    const patterns = Array.isArray(c.matches) ? c.matches : [c.matches];
    return typeof v === "string" && patterns.some((p) => wildcardMatches(p, v));
  }
  return !!v;
}

// ── Intake rules (the person's, per connection and kind) ────────────────────────

const ruleKey = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,63}$/,
    "a rule key is lowercase letters, digits and dashes"
  );

const ruleBody = {
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  /** Every condition holds = the record is skipped by this rule. */
  when: z.array(condition).min(1).max(10),
};

export const intakeRuleSchema = z
  .object({ key: ruleKey, ...ruleBody })
  .strict();
export type IntakeRule = z.infer<typeof intakeRuleSchema>;

/**
 * What ONE connection takes of ONE kind: the `intake` of the connection's
 * private record (`connection_sync_state`, never the shared tool row), beside
 * its run state and kept when a disconnect clears that. `exclude`: named rules, the
 * first one that holds skips the record before anything is written.
 */
export const intakeRulesSchema = z
  .object({
    /**
     * A DECLARED record kind only (`record.<kind>`): the space the person chose
     * for it (`declared-record-kinds.ts`). Never a rule.
     */
    space: z.string().uuid().optional(),
    exclude: z
      .array(intakeRuleSchema)
      .max(50)
      .default([])
      .refine(
        (rules) => new Set(rules.map((r) => r.key)).size === rules.length,
        {
          message: "two intake rules share a key",
        }
      ),
  })
  .strict();
export type IntakeRules = z.output<typeof intakeRulesSchema>;

/**
 * The rules a tool's author suggests for a kind (`metadata.sync.kinds.<kind>.
 * suggestedRules`), keyed by rule key so a later manifest adds new ones to an
 * installed row. They apply while the person has saved no rules for the kind
 * (`readKindMapping`); once they save a list (their `exclude`), that list is
 * the whole of it.
 */
export const suggestedRulesSchema = z.record(
  ruleKey,
  z.object(ruleBody).strict()
);

/** The rule that skips this record (the first that holds), or none. */
export function skippingRule(
  exclude: readonly IntakeRule[],
  record: unknown
): IntakeRule | undefined {
  return exclude.find((rule) =>
    rule.when.every((c) => conditionHolds(record, c))
  );
}

const paramValue = z.union([z.string(), z.number(), z.boolean()]);

const readFields = {
  verb: z.string().min(1),
  /** The result field holding the page's records. */
  collection: z.string().min(1),
  /** The result field holding the next page token. */
  nextPageToken: z.string().min(1).default("nextPageToken"),
  /** The verb's max page size; `{pageSize}` is clamped to [1, pageMax]. */
  pageMax: z.number().int().positive(),
  /**
   * `"offset"`: the verb pages by `limit` and `offset`, not by a token it
   * hands back (Spotify's `next` is a whole URL). The next token is then the
   * current offset plus the page size requested, as a string, and only while
   * the `nextPageToken` field is non-empty and the page held records; the
   * first page has no token. `{offset}` is the number to send (0 on the first
   * page); `{pageToken}` stays the token. Absent: the field's value IS the
   * next token, as before.
   */
  pageBy: z.literal("offset").optional(),
  params: z.record(z.string(), paramValue).default({}),
  /** Applied on a steady run, per param, when every variable it names has a value. */
  steadyParams: z.record(z.string(), paramValue).default({}),
};

const readDecl = z.object(readFields).strict();

/**
 * The per-record full-content read (a channel's message bodies): ONE verb call
 * per record that the mapping's `skipWhen` and the person's intake rules let
 * in, made only by a run that writes the records. `{id}` in `params` is the
 * record's id; the verb's result is set on the record under `into`, or
 * `{ error }` when that one record's read failed.
 */
const detailDecl = z
  .object({
    verb: z.string().min(1),
    params: z.record(z.string(), paramValue).default({}),
    into: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_]*$/, "`into` is one plain field name"),
  })
  .strict();

const eventRecord = z
  .object({
    id: z.string().min(1),
    idProperty: z.string().min(1).optional(),
    title: z.string().optional(),
    /**
     * Who organises the event, read only to name an event the person's rules
     * skipped (its skip sample, shown to the connection's owner).
     */
    organizer: z.string().optional(),
    /**
     * The SERIES an occurrence belongs to (a recurring event read one
     * occurrence per item): every occurrence with the same series id lands as
     * ONE record, identified by the series, dated by its next upcoming
     * occurrence (Sources wave 9783abbc, defect 9). `rule` = where the
     * recurrence rule is, when the item carries it.
     */
    series: z
      .object({ id: z.string().min(1), rule: z.string().optional() })
      .strict()
      .optional(),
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

/**
 * A conversation (a mail thread) that lands as a CHANNEL with its messages
 * (decision D1 of plan 8b0929c2: the messaging model, one for mail, LinkedIn,
 * Slack). Its correspondents are extracted by the same rules as
 * `person/correspondents`, from the threads the owner wrote in.
 */
const threadRecord = z
  .object({
    id: z.string().min(1),
    /** The channel's provider tag (`channels.external_source`), e.g. `gmail`. */
    source: z.string().min(1),
    skipWhen: z.array(condition).default([]),
    messages: z.string().min(1),
    message: z
      .object({
        /** The provider's message id: the message's dedup key. */
        id: z.string().min(1),
        /** Epoch milliseconds, or a date string. */
        time: z.string().optional(),
        /** A message the connection's owner wrote: outbound. */
        fromSelf: condition,
        from: z.string().min(1),
        /** Every address list of a message, in reading order. */
        addresses: z.array(z.string().min(1)).min(1),
        /** The thread's title is its first message's subject. */
        subject: z.string().optional(),
      })
      .strict(),
    /**
     * Where the full-content read put each message's body: the list at
     * `list` (on the record), joined to `messages` by `id`, the body at `text`.
     */
    bodies: z
      .object({
        list: z.string().min(1),
        id: z.string().min(1),
        text: z.string().min(1),
      })
      .strict(),
  })
  .strict();

// ── Declared record (any kind a declaration names) ─────────────────────────────

/** Path segments a field path never names (prototype keys). */
const FORBIDDEN_PATH_WORDS = new Set(["__proto__", "constructor", "prototype"]);

/** A field path of a declared record: plain, bounded, no prototype key in any segment. */
const recordPath = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (path) =>
      !path
        .split(/[.|[\]=?]/)
        .some((word) => FORBIDDEN_PATH_WORDS.has(word.trim())),
    { message: "a path never names __proto__, constructor or prototype" }
  );

/**
 * Property slugs a declared record never fills: each is an identity signal
 * (`extractIdentitySignals`), which the upsert matches across KINDS, so a
 * declared record carrying one could merge into a person or a company. A record
 * is found by its own provider id only.
 */
export const RECORD_IDENTITY_PROPERTIES: ReadonlySet<string> = new Set([
  "email",
  "phone",
  "linkedinUrl",
  "linkedin-url",
  "website",
]);

/**
 * The most properties, the longest text, and the most list elements (a
 * `{ each, path, join }` property) one declared record carries.
 */
export const DECLARED_RECORD_LIMITS = {
  properties: 40,
  joinElements: 100,
  idChars: 255,
  titleChars: 300,
  textChars: 10_000,
} as const;

const recordPropertySlug = z
  .string()
  .regex(
    /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
    "a property slug is letters, digits, dashes and underscores"
  )
  .refine((slug) => !RECORD_IDENTITY_PROPERTIES.has(slug), {
    message:
      "an identity property (email, phone, website…) is never filled by a declared record",
  });

/**
 * Where ONE property's value comes from. A path string reads one value
 * (`a|b` alternatives, `list[k=v]` selects). Three forms do what a path
 * cannot:
 *   - `{ path, scale }`: a number times `scale`, rounded to 3 decimals
 *     (`duration_ms` to seconds: 0.001). The kind must declare a number;
 *   - `{ each, path, join }`: the list at `each`, `path` read on every
 *     element, the texts joined (artists' names);
 *   - `{ value }`: a constant (`service: "spotify"`).
 * Every one still goes through `convertDeclaredValue`: a value that does not
 * convert is left out.
 */
const propertySource = z.union([
  recordPath,
  z
    .object({
      path: recordPath,
      scale: z.number().refine((n) => Number.isFinite(n) && n !== 0, {
        message: "a scale is a finite number other than 0",
      }),
    })
    .strict(),
  z
    .object({
      each: recordPath,
      path: recordPath,
      join: z.string().min(1).max(20),
    })
    .strict(),
  z
    .object({
      value: z.union([
        z.string().min(1).max(DECLARED_RECORD_LIMITS.textChars),
        z.number().refine(Number.isFinite, { message: "a finite number" }),
        z.boolean(),
      ]),
    })
    .strict(),
]);
export type PropertySource = z.output<typeof propertySource>;

/** Whether a property's source can only fill a number (`{ path, scale }`). */
export function isScaledSource(source: PropertySource): boolean {
  return typeof source === "object" && "scale" in source;
}

/**
 * The raw value one property's source reads from a record, before it is
 * converted to the kind's declared type (`convertDeclaredValue`). Never
 * throws; `undefined` = nothing there.
 */
export function readPropertyValue(
  record: unknown,
  source: PropertySource
): unknown {
  if (typeof source === "string") return readFirstValue(record, source);
  if ("value" in source) return source.value;
  if ("scale" in source) {
    const n = convertDeclaredValue(
      readFirstValue(record, source.path),
      "number"
    );
    if (typeof n !== "number") return undefined;
    const scaled = Math.round(n * source.scale * 1000) / 1000;
    return Number.isFinite(scaled) ? scaled : undefined;
  }
  const list = firstListAt(record, source.each);
  if (!list) return undefined;
  const texts: string[] = [];
  for (const element of list.slice(0, DECLARED_RECORD_LIMITS.joinElements)) {
    const text = readText(element, source.path);
    if (text) texts.push(text);
  }
  return texts.length > 0 ? texts.join(source.join) : undefined;
}

function firstListAt(record: unknown, expr: string): unknown[] | undefined {
  for (const path of expr.split("|")) {
    const v = readPath(record, path);
    if (Array.isArray(v)) return v;
  }
  return undefined;
}

/**
 * ANY kind, by field paths (decision D7 of the sources design): the target
 * kind's slug, the provider's id and title, an optional page, and the
 * properties the kind declares, each read by a path or a value form
 * (`propertySource`). The kind must
 * already exist where the source is used; its writer never creates one.
 */
const declaredRecord = z
  .object({
    /** The target kind's profile slug. */
    kind: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/, "a kind is a profile slug"),
    id: recordPath,
    title: recordPath,
    url: recordPath.optional(),
    /** A live read only: the path of the record's picture (an https url). */
    image: recordPath.optional(),
    /**
     * Universal codes the record carries (an ISRC for a recording), each read
     * by a path: a record with no known link whose code matches an existing
     * record OF THE SAME KIND lands on it (its link is added, nothing is
     * created). `scheme` names how the code is read (`same-as.ts`); one entry
     * per scheme.
     */
    sameAs: z
      .array(
        z
          .object({
            scheme: z.string().refine(isSameAsScheme, {
              message: `a scheme is one of: ${Object.keys(SAME_AS_SCHEMES).join(", ")}`,
            }),
            path: recordPath,
          })
          .strict()
      )
      .max(4)
      .refine(
        (list) => new Set(list.map((c) => c.scheme)).size === list.length,
        { message: "a scheme is named once" }
      )
      .optional(),
    /** property slug → where its value is read from (`propertySource`). */
    properties: z
      .record(recordPropertySlug, propertySource)
      .default({})
      .refine(
        (p) => Object.keys(p).length <= DECLARED_RECORD_LIMITS.properties,
        {
          message: `a record fills at most ${DECLARED_RECORD_LIMITS.properties} properties`,
        }
      ),
    skipWhen: z.array(condition).default([]),
  })
  .strict();

/**
 * A live kind's second level (a playlist's tracks): the verb that lists the
 * children of one record (`{id}` in its params is the parent's id) and the
 * paths each child is read by. One level only, and only for `mode: "live"`.
 */
const liveItems = z
  .object({
    read: readDecl,
    record: declaredRecord.omit({
      kind: true,
      skipWhen: true,
      sameAs: true,
    }),
  })
  .strict();

/**
 * A KEPT record's members (a playlist's songs, a board's cards): the verb that
 * lists the members of one record (`{id}` in its params is the parent's id),
 * the member's own record (its kind, id, title, universal codes, properties),
 * and the link type that joins the parent to each member.
 *
 * The member list pages by offset (`read.pageBy: "offset"`): a member's
 * position in the parent is its offset in the list, so the order a person sees
 * is the order of the service. Two optional paths make the read cheap and its
 * gaps provable:
 *   - `changeToken`, read on the PARENT record: a value that changes when the
 *     parent's members change (Spotify's `snapshot_id`). The members are read
 *     only when it differs from the last one fully read. Without it, every run
 *     reads every parent again;
 *   - `total`, read on a page of the MEMBERS' answer: how many members the
 *     parent holds. A member is marked as gone only when a complete read
 *     counted exactly that many. Without it, nothing is ever marked as gone.
 * The `linkType` must be declared where the link lands (a relation def of the
 * space); else the member pass fails with that reason and the parents sync on.
 */
const keptItems = z
  .object({
    read: readDecl.refine((r) => r.pageBy === "offset", {
      message: "a member list pages by offset (pageBy: offset)",
    }),
    record: declaredRecord.omit({ image: true }),
    linkType: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/, "a link type is a slug"),
    changeToken: recordPath.optional(),
    total: recordPath.optional(),
  })
  .strict();
export type KeptItems = z.output<typeof keptItems>;

/**
 * `read.items`: a live kind's second level or a kept kind's members, told apart
 * by `linkType` so a mistake in either is reported by its own schema, not as
 * "no variant matched".
 */
const itemsDecl = z
  .unknown()
  .transform(
    (value, ctx): z.output<typeof liveItems> | z.output<typeof keptItems> => {
      const kept =
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        "linkType" in value;
      const parsed = (kept ? keptItems : liveItems).safeParse(value);
      if (parsed.success) return parsed.data;
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          path: issue.path,
          message: issue.message,
        });
      }
      return z.NEVER;
    }
  );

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
  z
    .object({
      ...common,
      // A channel's bodies come from a full-content read, per record.
      read: z.object({ ...readFields, detail: detailDecl }).strict(),
      shape: z.literal("channel"),
      form: z.literal("thread"),
      record: threadRecord,
    })
    .strict(),
  z
    .object({
      ...common,
      shape: z.literal("record"),
      form: z.literal("declared"),
      /**
       * `keep` (default): the sync copies the records into the pod. `live`:
       * the person reads the list on demand (`connectors.liveRecords`) and
       * nothing is stored, indexed, embedded or readable by an agent, for
       * a service that forbids copies. `record.image` only means something to
       * a live kind; `read.items` is a live kind's second level, or a kept
       * kind's members (`keptItems`).
       */
      mode: z.enum(["keep", "live"]).default("keep"),
      read: z
        .object({
          ...readFields,
          items: itemsDecl.optional(),
        })
        .strict(),
      record: declaredRecord,
    })
    .strict()
    .superRefine((m, ctx) => {
      const items = m.read.items;
      if (!items) return;
      const kept = "linkType" in items;
      if (m.mode === "live" && kept) {
        ctx.addIssue({
          code: "custom",
          path: ["read", "items"],
          message: "a live kind's items are read live: no link type",
        });
      }
      if (m.mode === "keep" && !kept) {
        ctx.addIssue({
          code: "custom",
          path: ["read", "items"],
          message:
            "a kept kind's members name their kind and link type (record.kind, linkType)",
        });
      }
    }),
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
export type ThreadMapping = Extract<SyncKindMapping, { form: "thread" }>;
export type DeclaredRecordMapping = Extract<
  SyncKindMapping,
  { form: "declared" }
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
  | { status: "declared"; mapping: SyncKindMapping; exclude: IntakeRule[] }
  | { status: "built-in"; mapping: SyncKindMapping; exclude: IntakeRule[] }
  | { status: "none" }
  | { status: "invalid"; message: string; verb: string };

/**
 * THE reader (pure). The tool row's `metadata.sync.kinds.<kind>.mapping` when
 * present, else the built-in mapping, else `none` (the kind has no mapping).
 * With the mapping come the connection's stored intake rules (`storedIntake`:
 * the `intake` of its private record, `connection_sync_state`, never the tool
 * row; until the person saves rules for the kind, the tool author's
 * `suggestedRules`): what the runner applies, after
 * the mapping's own `skipWhen`, BEFORE the shape writer, so a skipped record
 * writes nothing.
 *
 * A declared mapping that does not validate, or whose shape/form differs from
 * the built-in one (the kind's registered writer and profile slugs), is
 * `invalid`: a bad declaration must fail the kind where the person sees it,
 * never quietly run the built-in instead (`mappingFor` throws it). Stored
 * intake rules that do not validate are `invalid` too: running without them
 * would land the very records the person asked to skip.
 */
export function readKindMapping(
  provider: string,
  kind: string,
  toolMetadata: Record<string, unknown> | null | undefined,
  storedIntake?: unknown
): ReadKindMapping {
  // An intake type has ONE name, and an old key stays an alias of it
  // (`email.thread` = `mail`): the built-in and the row's declaration are found
  // under either, so a stored `connection_sync_state` row keyed by the old key
  // keeps working. The asked key is tried first.
  const keys = intakeTypeKeys(kind);
  const builtIn = keys
    .map((k) => getBuiltInMapping(provider, k))
    .find((m) => m !== undefined);
  // Not `readPath`: a kind key may hold a dot (`email.thread`).
  const kinds = step(step(toolMetadata, "sync"), "kinds");
  const kindEntry = keys.map((k) => step(kinds, k)).find((e) => e != null);
  const declared = step(kindEntry, "mapping");
  let found: { status: "declared" | "built-in"; mapping: SyncKindMapping };
  if (declared === undefined || declared === null) {
    if (!builtIn) return { status: "none" };
    found = { status: "built-in", mapping: builtIn };
  } else {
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
    found = { status: "declared", mapping: parsed.data };
  }

  if (storedIntake === undefined || storedIntake === null) {
    return { ...found, exclude: suggestedByDefault(kindEntry) };
  }
  const rules = intakeRulesSchema.safeParse(storedIntake);
  if (!rules.success) {
    const issue = rules.error.issues[0];
    return {
      status: "invalid",
      verb: found.mapping.read.verb,
      message:
        `The intake rules of this ${provider} connection for ${kind} are not valid` +
        (issue
          ? ` (${issue.path.map(String).join(".") || "rules"}: ${issue.message})`
          : ""),
    };
  }
  return {
    ...found,
    exclude: personChoseRules(storedIntake)
      ? rules.data.exclude
      : suggestedByDefault(kindEntry),
  };
}

export type ReadSuggestedRules =
  | { status: "ok"; rules: IntakeRule[] }
  | { status: "invalid"; message: string };

/**
 * The rules the tool's author suggests for a kind, in declaration order. An
 * invalid declaration is reported, never half-read (a suggestion is only
 * offered, so it fails the offer, not the kind's sync).
 */
export function readSuggestedRules(
  toolMetadata: Record<string, unknown> | null | undefined,
  kind: string
): ReadSuggestedRules {
  // The same lookup as `readKindMapping`: a kind is found under its old key too.
  const kinds = step(step(toolMetadata, "sync"), "kinds");
  const kindEntry = intakeTypeKeys(kind)
    .map((k) => step(kinds, k))
    .find((e) => e != null);
  return parseSuggestedRules(step(kindEntry, "suggestedRules"), kind);
}

/**
 * Whether the person saved rules for this kind: their stored record holds an
 * `exclude` list, even an empty one (turning every suggestion off). A record
 * holding only the chosen space is not a choice of rules.
 */
function personChoseRules(storedIntake: unknown): boolean {
  return (
    typeof storedIntake === "object" &&
    storedIntake !== null &&
    "exclude" in storedIntake
  );
}

/**
 * The rules that apply while the person has saved none for this kind: the
 * tool author's suggestions (founder, 1 Jan 2027: "Everything, suggested rules
 * ON"). Suggestions that do not validate apply none: the kind still runs, and
 * the source page shows why they cannot be read (`readSuggestedRules`).
 */
function suggestedByDefault(kindEntry: unknown): IntakeRule[] {
  const read = parseSuggestedRules(step(kindEntry, "suggestedRules"));
  return read.status === "ok" ? read.rules : [];
}

function parseSuggestedRules(
  declared: unknown,
  kind = "this kind"
): ReadSuggestedRules {
  if (declared === undefined || declared === null) {
    return { status: "ok", rules: [] };
  }
  const parsed = suggestedRulesSchema.safeParse(declared);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: "invalid",
      message:
        `The suggested intake rules of ${kind} are not valid` +
        (issue
          ? ` (${issue.path.map(String).join(".") || "rules"}: ${issue.message})`
          : ""),
    };
  }
  return {
    status: "ok",
    rules: Object.entries(parsed.data).map(([key, body]) => ({ key, ...body })),
  };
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
