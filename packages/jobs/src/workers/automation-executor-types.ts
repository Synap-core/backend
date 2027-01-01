/**
 * Shared types for the automation-executor module family. Extracted as a leaf
 * (no imports back into the worker or any `steps/*` module) so every split-out
 * module — and the main worker — can depend on the SAME `StepContext` /
 * `ExecutionPayload` shape without a circular import.
 */
import type { AutomationReadScope } from "@synap-core/types/automations";
import type {
  AutomationChainHop,
  TransitionCause,
} from "@synap-core/types/lifecycle";

/**
 * The run's chain as the code inside a run reads it, every link named under
 * its wire names, plus what rides along with the run (none of it read by the
 * depth or cycle guard). Built by the executor from the job
 * (`runChainContextOf`, `utils/automation-start.ts`); never sent as is.
 */
export type RunChainContext = AutomationChainHop & {
  /**
   * The `events` row that fired this run (`automation_runs.trigger_event_id`,
   * 0256). Absent for cron / manual / webhook runs, which have no triggering
   * event. Carried for PROVENANCE only — the depth and cycle guards never
   * read it — so a `playbook_run` step can stamp it onto the session it opens
   * and back-stamp `events.session_id` on the event row.
   */
  triggerEventId?: string;
  /**
   * The focus session opened for this run (non-playbook-delegate automations
   * only — see `executeAutomationFlow`). Threaded through delay-resumption
   * re-enqueues so a suspended run reuses the SAME session on resume instead
   * of opening a second one. Deliberately NOT inherited by `sub_automation`
   * children — each chained automation run is its own reviewable unit and
   * gets its own session.
   */
  focusSessionId?: string;
  /** True when this run created the session fresh (vs. reusing a channel's
   *  existing active session) — only the owner closes it at genuine finish. */
  focusSessionOwned?: boolean;
  /**
   * The agent whose ladder judges this run's governed writes, set by the
   * executor from `resolveAutomationPrincipal` (never from the payload): the
   * automation's authoring agent, or null when the run is judged on its
   * owner's rights (a person's own automation, or the exact steps its owner
   * approved, 0466). The run always executes as the owner.
   */
  actorAgentUserId?: string | null;
  /**
   * The automation is stamped to ask first (`metadata.governance.forceProposeWrites`,
   * `automationAsksFirst`): its writes propose even for its owner (founder, 27 Dec
   * 2026, session dacc0961). Set by the executor from the automation row; never
   * from the payload.
   */
  asksFirstWrites?: boolean;
  /**
   * The space a run in no space saves to (`triggerConfig.saveWorkspaceId` of a
   * pod-wide automation); read through `runWriteSpace`. Set by the executor
   * from the automation row on every run; never from the payload.
   */
  saveWorkspaceId?: string | null;
  /**
   * The agent that wrote the automation (`agent_user_id`), for ATTRIBUTION
   * only (the run session's agent, a created row's provenance). Set by the
   * executor from `resolveAutomationPrincipal`; never read for governance.
   */
  authorAgentUserId?: string | null;
  /**
   * An agent asked for this run: `automations.trigger` called with an
   * acting agent, or a parent's steps (`sub_automation`) judged under an
   * agent's rules. Keeps the run under its automation's agent's rules even
   * when a person approved its steps. Server-written only.
   */
  requestedByAgentUserId?: string | null;
};

/**
 * What rides along with a run on its job, beside its cause. The principal
 * (`actorAgentUserId`, `authorAgentUserId`) never does: the executor resolves
 * it on every delivery.
 */
export type RunRideAlong = Pick<
  RunChainContext,
  | "triggerEventId"
  | "focusSessionId"
  | "focusSessionOwned"
  | "requestedByAgentUserId"
>;

/**
 * The `automation-execute` job, sent only by the one starter
 * (`startAutomationRun`, `utils/automation-start.ts`).
 */
export interface ExecutionPayload {
  runId: string;
  automationId: string;
  /** Null: the run is in no space (an all-spaces automation). */
  workspaceId: string | null;
  /**
   * The run's own link in its chain, as THE cause record (`by:
   * "automation"`, this run as `transitionId`). Every job the starter sends
   * carries it.
   */
  cause?: TransitionCause;
  /** What rides along with the run, beside its cause. */
  runContext?: RunRideAlong;
  /**
   * The older wire form of the chain and its ride-alongs, for one release.
   * READ when a job has no `cause` (queued before R2: a `delay` step can
   * resume weeks later). WRITTEN beside `cause` by the starter, the same
   * chain, only so an executor from before R2 still runs a job this one
   * queued (rollback); never read when `cause` is there. Removed by the R2
   * follow-up.
   */
  automationContext?: RunChainContext;
  /** For delay resumption: skip nodes that were already executed */
  completedNodeIds?: string[];
  /**
   * CONFUSED-DEPUTY GUARD (the causal-chain producer). The userId of the actor
   * whose event/observation fired the trigger that created this run — stamped by
   * the trigger matcher (`automation-trigger-matcher.ts`). The executor forwards
   * it to `checkAutomationWriteOrPropose` so a THEN-action authored by an agent
   * in the causal chain is GOVERNED against that agent (proposal, never an
   * ungoverned effect) even when the automation OWNER is a human. Absent for
   * manual/cron runs (they enqueue `automation-execute` directly, not via the
   * matcher) → owner-only governance, exactly as before.
   */
  producerAgentUserId?: string | null;
}

/** Context built up during execution — step outputs available to later steps */
export interface StepContext {
  trigger: {
    payload: Record<string, unknown>;
    /**
     * The entity this run IS ABOUT — `automation_runs.subject_entity_id`,
     * exposed to authors as `{{trigger.subject}}`.
     *
     * WHY IT EXISTS: the four run origins build four different trigger
     * payloads (event → `subjectId`; manual → a flat bag with `entityId` by
     * convention; webhook and cron → neither), so no expression over
     * `trigger.payload` can name the subject for every origin. The run row
     * already carries the ONE answer, derived by `run-subject.ts` at run
     * creation — this only surfaces it. It is NOT a second derivation.
     *
     * WHY UNDER `trigger` AND NOT A NEW TOP-LEVEL ROOT: `CONTEXT_ROOT_PATTERN`
     * (`context-path.ts`) is enforced only by `condition-eval.ts` — never by
     * `resolveTemplate`. A genuinely new root would therefore resolve in
     * templates and silently compare as a LITERAL STRING inside conditions.
     * Hanging it under the already-recognised `trigger` root makes both paths
     * agree by construction.
     *
     * `null` (never absent) when the run has no subject — a run about a
     * deleted entity, a cron/webhook run, or a manual run with no `entityId`.
     * Renders `""` in a template, exactly like any other null binding.
     */
    subject: string | null;
  };
  // `output` is the RAW result of the node (whatever the verb/skill/handler
  // returned — object, array, string, number). ONE rule for every node type:
  // templates read `steps.<id>.output.<field>`. No node double-wraps (the old
  // skill/capability/sub_automation `{ output: <result>, verbId }` envelope is
  // gone — provenance is not consumed downstream, so it is not re-nested here).
  steps: Record<string, { output: unknown }>;
  loop?: { item: unknown; index: number };
  // Set only inside array-pipe predicates/expressions (filter/map) so a
  // predicate can reference the current item as `{{item.<field>}}`.
  item?: unknown;
  // Per-automation persistent state, snapshotted at trigger time. Templates
  // resolve `{{automation.state.<key>}}`; the `set_state` output node reads
  // `automation.id` to know which row to merge back into.
  automation: {
    id: string;
    state: Record<string, unknown>;
    /**
     * What its record reads return (`triggerConfig.readScope`, read by
     * `runReadWhere`). Absent: the default, what everybody in the run's
     * space reads.
     */
    readScope?: AutomationReadScope;
  };
}

/** A completed-step-ledger row as far as resume seeding cares about it. */
export interface LedgerStepRow {
  nodeId: string;
  status: string;
  output: unknown;
}
