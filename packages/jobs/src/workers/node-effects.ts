/**
 * Which flow step types write nothing: the ONE list. The dry run executes the
 * read-only ones and previews the rest; run narration stays quiet on a run whose
 * every executed step was one of them (it did nothing); ingest-only detection
 * (`utils/ingest-only-run.ts`) lets a run with only read steps and stores skip
 * its session. A leaf module (no imports) so all three read it without an
 * import cycle.
 */

/**
 * The node types a dry run PREVIEWS instead of executing: every step that
 * writes, opens a session, waits, starts another run, or reaches outside the
 * pod. Every other executor step type reads or computes, and runs for real.
 * `automation-dry-run.coverage.test.ts` derives the executor's step types and
 * fails when one is in neither set.
 */
export const PREVIEWED_NODE_TYPES: ReadonlySet<string> = new Set([
  "command",
  "output",
  "delay",
  "skill",
  "capability",
  "fetch",
  "sub_automation",
  "playbook_run",
  "claim",
]);

/**
 * Step types that RUN in a dry run because they write nothing. Membership
 * also means a step that never asks, waits on or blocks a person: an
 * automation made only of these (and stores) opens no run session
 * (`utils/ingest-only-run.ts`). A step that can pause or wait does not belong
 * here even if it writes nothing.
 */
export const READ_ONLY_NODE_TYPES: ReadonlySet<string> = new Set([
  "trigger",
  "condition",
  "switch",
  "loop",
  "transform",
  "query",
  "entity_read",
  "related_entities",
  "guard",
  "compute",
  "select",
  "messages_query",
  "runs_query",
  "proposals_query",
]);
