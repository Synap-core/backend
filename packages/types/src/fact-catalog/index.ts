/**
 * The fact catalog's vocabulary: what every event type the pod emits or logs
 * declares about itself (durable-events plan, lane E3; decision 04c6d6df).
 *
 * The catalog itself is `OperationalEventTypes` (`@synap/events`,
 * `packages/events/src/event-types.ts`). This module holds what that catalog
 * needs from a package every surface can read: the words of each field and
 * the zod schema of each payload (`./payloads.ts`).
 *
 * TYPES ONLY, for now. Nothing validates an emit against these schemas yet:
 * the door that refuses an uncatalogued type or a payload that does not parse
 * comes after the event outbox (plan step P2b). Until then a schema is a
 * description that the tripwire `emitted-types-catalogued` keeps complete, not
 * a contract the pod enforces.
 */

// `zod/v4`, not `zod`: this package admits zod 3.25 or 4 (its `dependencies` range),
// and `z.looseObject` / `z.toJSONSchema` exist only in the v4 API, which 3.25
// ships under this sub-path.
import { z } from "zod/v4";

export * from "./payloads.js";

/**
 * What kind of record an event type is.
 *
 * - `fact`: something happened to a subject (it was created, moved, answered,
 *   sent). One `events` row per fact; Waits and reactions key on facts.
 * - `projection-signal`: a refresh hint (sync progress, autosave, re-index).
 *   Merged per subject per minute once the outbox lands (plan decision E2),
 *   never a Wait's condition.
 */
export const FACT_CLASSES = ["fact", "projection-signal"] as const;
export type FactClass = (typeof FACT_CLASSES)[number];

/**
 * Where an event type goes TODAY, read from its doors:
 *
 * - `fan-out`: it goes through `emitSideEffects` (directly or through
 *   `recordDomainMutation`), so reactions, automations and webhooks see it.
 * - `log`: it is only appended to the `events` log (`auditLog`, `logEvent`, a
 *   repository append). No reaction or automation ever receives it, so no
 *   picker may offer it as a trigger and no Wait can key on it yet.
 *
 * A type that reaches the fan-out from one door and the log from another is
 * `fan-out`.
 */
export const FACT_REACHES = ["fan-out", "log"] as const;
export type FactReach = (typeof FACT_REACHES)[number];

/**
 * Who produces the fact:
 * - `pod`: a door of this pod (a router, a service, a worker);
 * - `connector:<provider>`: an outside system through a connection
 *   (`connector:*` when any provider can);
 * - `observation:<namespace>`: the observations door (`dev`, `ci`);
 * - `satellite:<repo>`: another Synap program (the intelligence service, the
 *   control plane, the CLI).
 */
export type FactSource =
  | "pod"
  | `connector:${string}`
  | `observation:${string}`
  | `satellite:${string}`;

/** What an event is about: its `subjectType`, and what its `subjectId` names. */
export interface FactSubject {
  /** The `events.subject_type` the doors write. */
  type: string;
  /** What `subjectId` names, in words (an id, or how it is built). */
  id: string;
}

/** A payload schema: the zod schema of an event's `data`. */
export type FactPayloadSchema = z.ZodType;

/**
 * The JSON Schema of a payload, as the catalog serves it (picker, AI read,
 * reference docs). `io: "input"` so an object that does not forbid extra keys
 * is served open, which is what the doors do today: most spread more than
 * they declare.
 */
export function factPayloadJsonSchema(
  schema: FactPayloadSchema
): Record<string, unknown> {
  const json = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

const SCALAR_TYPES = new Set(["string", "number", "integer", "boolean"]);

function isScalar(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as Record<string, unknown>;
  if (Array.isArray(n.enum) || "const" in n) return true;
  const t = n.type;
  if (typeof t === "string") return SCALAR_TYPES.has(t);
  if (Array.isArray(t))
    return t.every((x) => x === "null" || SCALAR_TYPES.has(String(x)));
  const options = (n.anyOf ?? n.oneOf) as unknown[] | undefined;
  if (Array.isArray(options))
    return options.every(
      (o) => isScalar(o) || (o as { type?: unknown })?.type === "null"
    );
  return false;
}

/**
 * The `data` keys a trigger filter can narrow on, DERIVED from the payload
 * schema: every top-level property that holds a scalar or a list of scalars
 * (the matcher compares values; it cannot compare an object). Sorted.
 */
export function filterKeysOf(schema: FactPayloadSchema): string[] {
  const json = factPayloadJsonSchema(schema);
  const props = (json.properties ?? {}) as Record<string, unknown>;
  return Object.entries(props)
    .filter(([, node]) => {
      if (isScalar(node)) return true;
      const n = node as { type?: unknown; items?: unknown };
      return n.type === "array" && isScalar(n.items);
    })
    .map(([key]) => key)
    .sort();
}
