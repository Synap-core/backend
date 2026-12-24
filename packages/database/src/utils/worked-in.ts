/**
 * `workedIn` / `workedInAll` — the client conversations (a Claude Code
 * session, `<harness>:<conversationId>`) that worked an entity a focus session
 * took as its subject. SERVER-DERIVED: migration 0468 (`0468_work_worked_in.sql`)
 * holds the one derivation, kept fresh by row triggers on `focus_sessions` and
 * `spawned_from` links, and documents the value shape and its empty cases.
 *
 * No agent or person writes these keys: a BEFORE trigger on `entities` keeps
 * the stored ones through any other write and strips them from an insert. A
 * kind that wants them filterable in a saved view declares them (read-only)
 * on its schema. A kind that does not
 * still carries them, so `PropertyValidationService` never reports them as
 * unmodeled: an update receipt would otherwise tell every agent that touches a
 * worked task or finding to "fix" a key it never wrote.
 */

/** The conversation that most recently started a session on the entity. */
export const WORKED_IN_PROPERTY = "workedIn";
/** Every such conversation, newest first. */
export const WORKED_IN_ALL_PROPERTY = "workedInAll";

/** Property keys the server derives on any kind (never reported unmodeled). */
export const SERVER_DERIVED_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  WORKED_IN_PROPERTY,
  WORKED_IN_ALL_PROPERTY,
]);
