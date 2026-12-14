/**
 * How a capability presents itself before it is installed (design b6e873ea
 * S2, founder-validated 10 Dec 2026): ONE line of promise, up to three
 * outcomes (a question the pod can now answer, and the actions that answer
 * it), and a first read to try on the person's own data once it is added.
 *
 * Authored on the capability's `spec` in the catalog (it travels inside
 * `definition.capability`, so it is part of the content hash: a pod sees the
 * new version and reads the new words). All three are optional: a capability
 * that declares none shows its description and its actions as before.
 *
 * The catalog validates the same shape at authoring
 * (`workspace-templates/schema/capability.ts`); this is the pod's reader.
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";

/** The longest promise line: one line on a card or a page header. */
export const CAPABILITY_PROMISE_MAX = 140;
/** Outcome cards a page draws at most. */
export const CAPABILITY_OUTCOMES_MAX = 3;
/** Values a first run asks the person for at most (owner, repository...). */
export const CAPABILITY_FIRST_RUN_ASK_MAX = 3;

const KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/;

export const capabilityOutcomeSchema = z
  .object({
    key: z.string().regex(KEY_RE),
    /** The question the pod can now answer ("Is my pull request merged?"). */
    question: z.string().trim().min(1).max(100),
    /** The actions (verb names of this capability) that answer it. */
    verbs: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const capabilityFirstRunSchema = z
  .object({
    /** A read verb of this capability (`metadata.readOnly: true`). */
    verb: z.string().min(1),
    /** Fixed arguments. */
    params: z.record(z.string(), z.unknown()).optional(),
    /** Arguments the person gives on the page before trying it. */
    ask: z
      .array(
        z
          .object({
            name: z.string().min(1),
            label: z.string().trim().min(1).max(60),
            example: z.string().max(80).optional(),
          })
          .strict()
      )
      .max(CAPABILITY_FIRST_RUN_ASK_MAX)
      .optional(),
  })
  .strict();

export type CapabilityOutcome = z.infer<typeof capabilityOutcomeSchema>;
export type CapabilityFirstRun = z.infer<typeof capabilityFirstRunSchema>;

export const capabilityPresentationSchema = z.object({
  promise: z.string().trim().min(1).max(CAPABILITY_PROMISE_MAX).optional(),
  outcomes: z
    .array(capabilityOutcomeSchema)
    .max(CAPABILITY_OUTCOMES_MAX)
    .optional(),
  firstRun: capabilityFirstRunSchema.optional(),
});

export interface CapabilityPresentation {
  promise: string | null;
  outcomes: CapabilityOutcome[];
  firstRun: CapabilityFirstRun | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A verb's name and whether it declares itself read-only. */
function verbsOf(def: Record<string, unknown>): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const s of Array.isArray(def.skills) ? def.skills : []) {
    const r = asRecord(s);
    if (!r || typeof r.name !== "string") continue;
    out.set(r.name, asRecord(r.metadata)?.readOnly === true);
  }
  return out;
}

/**
 * What a capability definition (bare, or a package nesting it under
 * `capability`) says about itself. Lenient, for a page: each field is read on
 * its own, a field that breaks the shape is dropped, an outcome keeps only the
 * actions the capability has (and is dropped when none is left), and a first
 * run that names no read action of the capability is dropped (a page never
 * offers to run a write).
 */
export function capabilityPresentationOf(
  definition: unknown
): CapabilityPresentation {
  const outer = asRecord(definition) ?? {};
  const def = asRecord(outer.capability) ?? outer;
  const verbs = verbsOf(def);
  const shape = capabilityPresentationSchema.shape;

  const promise = shape.promise.safeParse(def.promise);
  const outcomes = (Array.isArray(def.outcomes) ? def.outcomes : [])
    .flatMap((o): CapabilityOutcome[] => {
      const p = capabilityOutcomeSchema.safeParse(o);
      if (!p.success) return [];
      const known = p.data.verbs.filter((v) => verbs.has(v));
      return known.length > 0 ? [{ ...p.data, verbs: known }] : [];
    })
    .slice(0, CAPABILITY_OUTCOMES_MAX);
  const firstRun = capabilityFirstRunSchema.safeParse(def.firstRun);

  return {
    promise: promise.success && promise.data ? promise.data : null,
    outcomes,
    firstRun:
      firstRun.success && verbs.get(firstRun.data.verb) === true
        ? firstRun.data
        : null,
  };
}
