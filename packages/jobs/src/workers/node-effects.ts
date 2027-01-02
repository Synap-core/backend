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

/**
 * AN UNVERIFIED RUN ACTS ON NOTHING (decision bc17d17f, "nothing acts on an
 * unverified fact"). A run whose trigger fact is `asserted`, or whose chain
 * passed through one (`automationContext.unverified`), holds every step that
 * writes, wakes, starts or reaches outside; the person is asked once to accept
 * the fact (`propose-asserted-pr.ts`) and the verified copy runs the
 * automation in full. Read-only steps run.
 *
 * ONE exception, decided by the executor (`firedByItsOwnWebhook`): a run fired
 * directly by the webhook its own automation is bound to runs its steps. Its
 * chain stays unverified, so everything it causes is held.
 *
 * The step types: every node type is either read-only (above) or held. An
 * `output` step is classified by its output type below.
 */

/** Output types an unverified run still runs, each with its reason. */
export const UNVERIFIED_RUN_OUTPUT_TYPES: ReadonlySet<string> = new Set([
  // Records the observation as `asserted` itself (`steps/output.ts`).
  "record_observation",
  // Run-local cursor: writes nothing outside the run.
  "set_state",
  // Holds itself and reports each record it would have moved
  // (`steps/move-named.ts`, #2623).
  "move_named",
]);

/** Output types an unverified run holds: each one writes or sends. */
export const UNVERIFIED_HELD_OUTPUT_TYPES: ReadonlySet<string> = new Set([
  "entity_create",
  "entity_update",
  "facet_attach",
  "facet_update",
  "facet_detach",
  "relation_create",
  "webhook",
  "channel_message",
  "notification",
  "session_update",
  "complete_outcome",
  "post_evidence",
  "reevaluate_criterion",
]);

/**
 * Whether a step is held on an unverified run. Fails closed: a node or output
 * type in no list is held, so a new step must be classified to run.
 */
export function heldOnUnverifiedRun(
  nodeType: string | undefined,
  outputType?: unknown
): boolean {
  if (typeof nodeType === "string" && READ_ONLY_NODE_TYPES.has(nodeType))
    return false;
  if (nodeType === "output") {
    return !(
      typeof outputType === "string" &&
      UNVERIFIED_RUN_OUTPUT_TYPES.has(outputType)
    );
  }
  return true;
}

export const UNVERIFIED_STEP_REASON =
  "This run started from something the pod cannot verify, so this step did nothing. If you are asked to accept the fact, accepting it runs this again in full.";

/**
 * The output a held step records instead of running, or null when the step
 * runs (a verified run, or a step that is not held). `gate.unverified`: this
 * run's own steps are held, which is not always its chain's mark (above).
 */
export function unverifiedHoldOutput(
  gate: { unverified?: boolean },
  node: { type: string; data?: unknown }
): { status: "unverified"; held: true; reason: string } | null {
  if (!gate.unverified) return null;
  const outputType = (node.data as { outputType?: unknown } | undefined)
    ?.outputType;
  if (!heldOnUnverifiedRun(node.type, outputType)) return null;
  return { status: "unverified", held: true, reason: UNVERIFIED_STEP_REASON };
}

/**
 * Did this step output come from a held step, from a loop one of whose items
 * was held, or from a child automation that held one? A run with one is not a
 * plain success. Read only on an unverified run.
 */
export function wasHeldUnverified(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const o = output as { status?: unknown; held?: unknown; results?: unknown };
  if (o.status === "unverified" && o.held === true) return true;
  return (
    Array.isArray(o.results) &&
    o.results.some((r) =>
      wasHeldUnverified((r as { output?: unknown } | null)?.output)
    )
  );
}
