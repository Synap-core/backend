/**
 * DELIVERY FACTS, the pure half of the door that turns a forwarded outside
 * delivery into a recorded fact (design fa4dc38b): the shape of a declared map
 * and the ONE parser of it, read by the pod and by the catalog tooling.
 *
 * A package that owns a delivery source declares the map as DATA on its
 * capability container, never as code in the pod:
 *
 *   spec.metadata.deliveryFacts = { source: "<what data.source says>", rules: [...] }
 *
 * Each rule says: a delivery (`event` + `action`, optionally narrowed by
 * `when` paths holding literal values) is the fact `fact` about `subject`,
 * at `occurredAt`, with `data` read off the payload field by field. A field is
 * a path, a path cut to a length (and kept only when two paths are equal), a
 * literal, whether two paths are equal, or a path folded through a table (a
 * value outside the table drops the fact). The first matching rule wins.
 *
 * Pure (zod only): no database, no Node API.
 */
import { z } from "zod";

/** A value read off the delivery's payload. */
export type DeliveryFieldSpec =
  /** A dotted path into the payload (`a.b[0].c`). */
  | string
  /** A path, cut to `max` characters, kept only when `ifSame` paths are equal. */
  | { path: string; max?: number; ifSame?: readonly [string, string] }
  /** A literal. */
  | { const: string | number | boolean }
  /** Whether two paths hold the same value. */
  | { same: readonly [string, string] }
  /** A path's value through a table; a value outside it drops the fact. */
  | { fold: string; map: Readonly<Record<string, string>> };

export interface DeliveryFactRule {
  /** The delivery's event name. */
  event: string;
  /** The payload's `action`. */
  action: string;
  /** Paths that must hold these values. */
  when?: Readonly<Record<string, string | number | boolean>>;
  /** The fact type recorded. */
  fact: string;
  subjectType: string;
  /** The subject ref: `{{path}}` placeholders over the payload. */
  subject: string;
  /** The path of the time the fact happened. */
  occurredAt: string;
  data: Readonly<Record<string, DeliveryFieldSpec>>;
}

export interface DeliveryFactMap {
  /** What the facts say they came from (`data.source`); the delivery store's `source`. */
  source: string;
  rules: readonly DeliveryFactRule[];
}

const path = z.string().min(1).max(256);
const pair = z.tuple([path, path]);
const literal = z.union([z.string(), z.number(), z.boolean()]);

const fieldSpec: z.ZodType<DeliveryFieldSpec> = z.union([
  path,
  z.strictObject({
    path,
    max: z.number().int().positive().max(1_000_000).optional(),
    ifSame: pair.optional(),
  }),
  z.strictObject({ const: literal }),
  z.strictObject({ same: pair }),
  z.strictObject({
    fold: path,
    map: z.record(z.string(), z.string()),
  }),
]);

const rule: z.ZodType<DeliveryFactRule> = z.strictObject({
  event: z.string().min(1).max(128),
  action: z.string().min(1).max(128),
  when: z.record(path, literal).optional(),
  fact: z.string().min(1).max(128),
  subjectType: z.string().min(1).max(128),
  subject: z.string().min(1).max(512),
  occurredAt: path,
  data: z.record(z.string().min(1).max(128), fieldSpec),
});

const factMap: z.ZodType<DeliveryFactMap> = z.strictObject({
  source: z.string().min(1).max(128),
  rules: z.array(rule).min(1).max(256),
});

export type ParsedDeliveryFactMap =
  { ok: true; map: DeliveryFactMap } | { ok: false; error: string };

/** The one parser of a declared delivery-fact map; never throws. */
export function parseDeliveryFactMap(raw: unknown): ParsedDeliveryFactMap {
  const parsed = factMap.safeParse(raw);
  if (parsed.success) return { ok: true, map: parsed.data };
  return {
    ok: false,
    error: parsed.error.issues
      .map((i) => `${i.path.join(".") || "deliveryFacts"}: ${i.message}`)
      .join("; "),
  };
}
