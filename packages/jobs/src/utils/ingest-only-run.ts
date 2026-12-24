/**
 * Does this automation only STORE data? (founder decisions 90897bca + ce5fb987,
 * 2026-11-27). An ingest-only run records itself in `automation_runs` (status,
 * steps, error) and mints NO focus session: there is nothing to react to,
 * nobody to ask and nothing to review, so a session (and its close event) was
 * pure weight. The GitHub dev-loop ingest alone minted most of the pod's new
 * sessions.
 *
 * Decided ONLY from what the automation already declares, never its name:
 *   1. its data contract (`metadata.dataContract`, the one shape
 *      `automationDataContractSchema` validates) says `mode: "ingest"` with an
 *      EMPTY `reacts` list; AND
 *   2. every node of its flow is one that cannot ask a person, block on one,
 *      post, hand off, call out or file a proposal: a pure control or read
 *      node, or an `output` node whose type writes without review (an
 *      observation, the automation's own state).
 *
 * Both must hold: a contract can be stale, and a flow node is what actually
 * runs. Anything not on the allow-lists below (a capability, a command, a
 * playbook run, a fetch, a delay, a loop, an entity or facet write that may be
 * PROPOSED, a notification, a channel message, a session update) keeps its run
 * session. A new node type is NOT ingest-only until `workers/node-effects.ts`
 * (the ONE list of step types that write nothing) classifies it read-only, and
 * the dry run's coverage test makes every executor step type be classified
 * there on purpose. A new output type is NOT ingest-only until it is added
 * here on purpose.
 *
 * What still records a failed ingest-only run, with no session: the run row
 * (`automation_runs.status = 'failed'`, `error_message`, step rows), which the
 * runs ledger, diagnose's failed flows, Happening's rule-run row (it reads
 * exactly the runs that opened no session), the run narration and the
 * automation-health warden already read. Pure: no DB.
 */

import { READ_ONLY_NODE_TYPES } from "../workers/node-effects.js";

/**
 * Node types that neither write nor wait: the dry run's read-only step types,
 * except a `loop`, which stays out as it always has (it keeps its run session).
 */
const INGEST_ONLY_NODE_TYPES: ReadonlySet<string> = new Set(
  [...READ_ONLY_NODE_TYPES].filter((t) => t !== "loop")
);

/**
 * `output` node types that store without review: an observation reports what
 * already happened and never files a proposal (`record_observation`); a
 * `set_state` merges the automation's own watermark.
 */
const INGEST_ONLY_OUTPUT_TYPES: ReadonlySet<string> = new Set([
  "record_observation",
  "set_state",
]);

function declaresIngestOnly(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const contract = (metadata as { dataContract?: unknown }).dataContract;
  if (!contract || typeof contract !== "object") return false;
  const { mode, reacts } = contract as { mode?: unknown; reacts?: unknown };
  return mode === "ingest" && Array.isArray(reacts) && reacts.length === 0;
}

function nodeOnlyStores(node: { type?: string; data?: unknown }): boolean {
  if (node.type === "output") {
    const outputType = (node.data as { outputType?: unknown } | null)
      ?.outputType;
    return (
      typeof outputType === "string" && INGEST_ONLY_OUTPUT_TYPES.has(outputType)
    );
  }
  return typeof node.type === "string" && INGEST_ONLY_NODE_TYPES.has(node.type);
}

/** `output` types that open the run's session only when their write is
 *  PROPOSED (`checkAutomationWriteOrPropose`'s `openSession`). */
const SESSION_ON_PROPOSAL_OUTPUT_TYPES: ReadonlySet<string> = new Set([
  "entity_create",
  "entity_update",
]);

/**
 * Does running this node need the run's session (founder decision d475fb8c
 * R9, 8 Dec 2026: "A reaction opens a session only when a person or agent must
 * work in it")? The executor opens the session lazily, right before the first
 * node that answers true; a run whose walk ends on a switch, condition or guard
 * (most GitHub events) records its run row and opens none.
 *
 * False for: a node that only stores or reads (`nodeOnlyStores`), a `delay`
 * (the resumed run opens its session when it needs one) and an entity write
 * (it opens one only when its write is proposed). Every other node (a
 * capability, a command, a playbook run, a message, a notification, a loop, a
 * session or facet write, an unknown type) keeps the session it had: a new node
 * type needs one until it is added here on purpose.
 */
export function nodeNeedsRunSession(node: {
  type?: string;
  data?: unknown;
}): boolean {
  if (nodeOnlyStores(node)) return false;
  if (node.type === "delay") return false;
  if (node.type === "output") {
    const outputType = (node.data as { outputType?: unknown } | null)
      ?.outputType;
    if (
      typeof outputType === "string" &&
      SESSION_ON_PROPOSAL_OUTPUT_TYPES.has(outputType)
    ) {
      return false;
    }
  }
  return true;
}

/** THE predicate: true → the run records itself on its run row only. */
export function isIngestOnlyAutomation(automation: {
  metadata: unknown;
  flowDefinition: {
    nodes?: ReadonlyArray<{ type?: string; data?: unknown }>;
  } | null;
}): boolean {
  if (!declaresIngestOnly(automation.metadata)) return false;
  const nodes = automation.flowDefinition?.nodes;
  if (!Array.isArray(nodes)) return false;
  return nodes.every(nodeOnlyStores);
}
