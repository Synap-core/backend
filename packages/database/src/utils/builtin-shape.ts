/**
 * The "shape" of the built-in fields: an ordinal that goes up when a release
 * adds built-in fields, so a start can tell a field that is NEW to a pod from
 * one a person took off. Kept free of imports: the migration runner reads it
 * without loading the database.
 *
 *   - A built-in field link declares `since: n` (the shape that first shipped
 *     it). Fields that shipped with v1.2.13 or before carry none.
 *   - `BUILTIN_SHAPE` is the highest `since` this software knows. A good start
 *     stores it (`pod_settings.settings.builtinShape.ordinal`, never lowered).
 *   - A pod that stores nothing yet (every pod before this) is judged by the
 *     migration proof: `provedBy` names a migration the code that shipped the
 *     field already carried. A pod that had not applied it BEFORE the migrator
 *     of this boot ran never ran the code with the field, so nobody can have
 *     taken it off. The runner stores that list once (`proofBefore`).
 *   - Anything else a pod lacks stays away, and the start's log names it once.
 *
 * Guard: `ensure-system-profiles-shape.test.ts` fails when a declared field is
 * neither in the v1.2.13 baseline nor marked `since`.
 */

/** The highest `since` a built-in field link declares. */
export const BUILTIN_SHAPE = 1;

/** `pod_settings.settings` key: `{ ordinal?: number; proofBefore?: string[] }`. */
export const BUILTIN_SHAPE_SETTINGS_KEY = "builtinShape";

/**
 * Migrations a `provedBy` may name. The runner records which of these a pod had
 * NOT applied before it ran (once, on the first boot with this code).
 */
export const SHAPE_PROOF_MIGRATIONS: readonly string[] = [
  // Carried by the code that added `answerMessageId` and `answerQuote`.
  "0571_session_evaluations_criterion.sql",
];
