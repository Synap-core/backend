/**
 * "...AND the record matches": the clause that asks whether ONE record meets a
 * list of view filters. Its grammar is the views' own (`ViewFiltersSchema`);
 * the pod compiles it with the list door's compiler and rules (`@synap/api`
 * utils/record-clause-where.ts). An event trigger holds one under `record`
 * (`AutomationTriggerConfig.record`), read against the record the event is
 * about, when the event is checked. What just changed stays in `filters`.
 *
 * Pure.
 */

import { z } from "zod";
import { ViewFiltersSchema, type ViewFilter } from "../views/filters.js";
import { resolveFilterOperatorLabel } from "../vocabulary/index.js";
import { propertyLabel } from "./rule-sentence-words.js";

export interface RecordClause {
  /**
   * The kind (or role) the record must be. Required by a `properties.<slug>`
   * filter: fields are declared per kind.
   */
  profileSlug?: string;
  /** All must hold. */
  filters: ViewFilter[];
}

const RecordClauseSchema = z.strictObject({
  profileSlug: z.string().min(1).optional(),
  filters: ViewFiltersSchema.min(1, "it needs at least one filter"),
});

export type RecordClauseRead =
  { ok: true; clause: RecordClause | null } | { ok: false; error: string };

/**
 * The event families whose events are about a record (`@synap/jobs`
 * `deriveEventSubjectEntityId` finds it). Any other carries none to read.
 */
export const RECORD_EVENT_FAMILIES = [
  "entity",
  "entity_facet",
  "channel_message",
  "external_message",
  "focus_session",
  "track",
] as const;

/** Is an event of this pattern about a record there is to read? */
function eventHasRecord(pattern: unknown): boolean {
  if (typeof pattern !== "string") return false;
  const [family = "", action] = pattern.split(".");
  return (
    (RECORD_EVENT_FAMILIES as readonly string[]).includes(family) &&
    action !== "delete"
  );
}

/**
 * A key on a filter the grammar would silently strip, or `undefined`. Dropping
 * it would WIDEN the clause (a pod can hold one a newer version wrote).
 */
function unknownKey(raw: unknown, read: ViewFilter): string | undefined {
  return Object.keys(raw as object).find((k) => !(k in read));
}

/**
 * THE reader of a stored or sent clause, wherever it is kept (`where` names the
 * place for the refusal): outside the grammar, or using a word this version
 * would drop, it is refused.
 */
export function readRecordClause(
  record: unknown,
  where = "record"
): RecordClauseRead {
  const parsed = RecordClauseSchema.safeParse(record);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) =>
      [i.path.join("."), i.message].filter(Boolean).join(": ")
    );
    return {
      ok: false,
      error: `${where} is { profileSlug, filters: [{ field, operator, value }] }, in the view filter grammar: ${issues.join("; ")}. Fix it, or remove it (record: null).`,
    };
  }
  const raw = (record as { filters: unknown[] }).filters;
  for (const [i, filter] of parsed.data.filters.entries()) {
    const unknown = unknownKey(raw[i], filter);
    if (unknown) {
      return {
        ok: false,
        error: `${where} uses "${unknown}" on a filter, which this version of the pod does not understand. Update the pod, or fix the clause (record: null removes it).`,
      };
    }
  }
  return { ok: true, clause: parsed.data };
}

/**
 * An event trigger's record clause: THE reader the save doors and the matcher
 * share, so nothing is stored that the matcher reads otherwise. Refuses a
 * clause outside the grammar, and one on an event with no record to read.
 */
export function readTriggerRecordClause(
  triggerConfig: unknown
): RecordClauseRead {
  const config = (triggerConfig ?? {}) as Record<string, unknown>;
  if (config.record === undefined || config.record === null) {
    return { ok: true, clause: null };
  }
  if (!eventHasRecord(config.eventPattern)) {
    return {
      ok: false,
      error: `triggerConfig.record asks about the record an event is about, and "${String(config.eventPattern ?? "")}" has none to read. Use an event of ${RECORD_EVENT_FAMILIES.join(", ")} (not a deletion), or remove the clause (record: null).`,
    };
  }
  return readRecordClause(config.record, "triggerConfig.record");
}

/**
 * The trigger config an edit stores. An update replaces `triggerConfig` whole
 * and most screens do not know the clause, so an event trigger sent without
 * `record` KEEPS the stored one (losing it would start the automation on more
 * records than its author chose); `record: null` removes it. A trigger moved to
 * a schedule, or to an event with no record to read, leaves the clause behind
 * with its event: that screen could not remove it.
 */
export function keepRecordClause<C>(
  triggerType: string,
  next: C,
  stored: unknown
): C {
  const config = next as Record<string, unknown>;
  if (config.record === null) {
    const { record: _removed, ...rest } = config;
    return rest as C;
  }
  const kept = (stored as { record?: unknown } | null | undefined)?.record;
  if (
    triggerType !== "event" ||
    config.record !== undefined ||
    kept == null ||
    !eventHasRecord(config.eventPattern)
  ) {
    return next;
  }
  return { ...config, record: kept } as C;
}

/** The clause as "only if" words: `Stage is won`, one per filter. */
export function recordClauseWords(triggerConfig: unknown): string[] {
  const read = readTriggerRecordClause(triggerConfig);
  if (!read.ok) return ["the record matches a condition that cannot be read"];
  if (!read.clause) return [];
  return read.clause.filters.map((f) => {
    const value = Array.isArray(f.value)
      ? f.value.map(String).join(", ")
      : f.value === undefined || f.value === null
        ? ""
        : String(f.value);
    return [
      propertyLabel(f.field.replace(/^properties\./, "")),
      resolveFilterOperatorLabel(f.operator),
      value,
    ]
      .filter(Boolean)
      .join(" ");
  });
}
