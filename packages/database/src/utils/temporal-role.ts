/**
 * TEMPORAL ROLE (decision 34706bfd, option A, founder 2026-12-04): which of a
 * kind's (or a role's) DATE properties say when its records HAPPEN.
 *
 *   at     the record happens at one moment (a call, a publish date)
 *   start  it begins then (an event, a sprint, an engagement)
 *   end    it ends then
 *   due    it must be done by then (a task, a deadline)
 *
 * Declared ONCE per kind, on the profile → property link
 * (`profile_properties.temporal_role`, migration 0474), next to
 * `is_lifecycle`. A history date (when a decision was made, when a check ran)
 * carries no role: it says when something was RECORDED, not when the record
 * happens. At most one property per role per profile (a partial unique index).
 *
 * The role is what puts a property in `entity_property_index` (`value_ts`), and
 * what the window read (`entities.window`) matches on. Pure, no I/O.
 */

export const TEMPORAL_ROLES = ["at", "start", "end", "due"] as const;
export type TemporalRole = (typeof TEMPORAL_ROLES)[number];

export function isTemporalRole(value: unknown): value is TemporalRole {
  return (
    typeof value === "string" &&
    (TEMPORAL_ROLES as readonly string[]).includes(value)
  );
}
