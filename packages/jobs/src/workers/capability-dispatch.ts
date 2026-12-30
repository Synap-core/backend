/**
 * The IoC slots + dispatch helpers that reach the canonical @synap/api routers
 * (`executeCapability`, `runPlaybook`) from @synap/jobs, which cannot statically
 * import @synap/api (circular dep: api → jobs → database). apps/api fills these
 * slots at boot. Extracted as a leaf so every step-executor module that needs a
 * capability/verb/playbook dispatch (`steps/command-skill-capability.ts`,
 * `steps/output.ts`, `steps/playbook-run.ts`) can share ONE registration.
 */

import {
  guardProducerEffect,
  PolicyBlockedError,
} from "../utils/automation-governance.js";
import type { PlaybookRunWorkerSpec } from "@synap/database";
import type { WorkerSkipReason } from "@synap-core/types/workers";
import type { AutomationChainHop } from "@synap-core/types/lifecycle";

/**
 * Discriminated result mirror of `@synap/api`'s `ExecuteCapabilityResult`. jobs
 * cannot import @synap/api (circular dep), so the shape is re-declared here.
 */
type CapabilityDispatchResult =
  | { kind: "run"; skillId: string; result: unknown }
  | { kind: "dry-run"; skillId: string }
  | { kind: "proposed"; proposalId: string }
  | { kind: "deny"; reason: string }
  // The verb RAN and its handler FAILED (code sandbox success:false / provider
  // error envelope). Inside an automation this is a node failure — the call-sites
  // THROW rather than storing the failure envelope as node output.
  | { kind: "error"; message: string }
  | { kind: "not_found"; message: string };

/**
 * IoC slot for the canonical capability router `executeCapability` (in @synap/api).
 *
 * The workers here run IN the backend (apps/api) process — pg-boss is started
 * in-process — but this package (@synap/jobs) cannot statically import @synap/api
 * (circular dep: api → jobs → database). So apps/api, the one place that may
 * import both, fills this slot at boot via `registerCapabilityExecutor()` — the
 * SAME IoC pattern as `registerImportCorpusHandler`. No HTTP, no shared secret.
 */
export type CapabilityExecutorInput = {
  verbId?: string;
  skillId?: string;
  parameters?: Record<string, unknown>;
  workspaceId: string | null;
  userId: string;
  connectionSelector?: {
    connectionId?: string;
    contextObjectId?: string;
  } | null;
  suppressProposal?: boolean;
  /**
   * The automation run this step belongs to: its session and the agent that
   * authored the automation (null for a person's own). Builtin verbs write as
   * that agent in that session (decision D4); skill resolution also sees the
   * agent's own user-scope skills. Never the gate.
   */
  automationRun?: {
    sessionId: string;
    agentUserId: string | null;
    authorAgentUserId?: string | null;
  } | null;
  /**
   * The automation is stamped to ask first (`automationAsksFirst`, founder,
   * 27 Dec 2026, session dacc0961): a write verb proposes even for its owner,
   * and the proposal is FILED despite `suppressProposal`. Its own field, not
   * inside `automationRun`, so it holds for a run with no session.
   */
  asksFirstWrites?: boolean;
};

type CapabilityExecutor = (
  input: CapabilityExecutorInput
) => Promise<CapabilityDispatchResult>;

let capabilityExecutor: CapabilityExecutor | null = null;

export function registerCapabilityExecutor(fn: CapabilityExecutor): void {
  capabilityExecutor = fn;
}

/**
 * IoC slot for the ONE need resolver (0426, `services/needs/space-needs.ts`
 * in @synap/api): the verb an automation `capability` node that names a NEED
 * (`data.need`, `need:<need>[/<intent>]`) runs in its space. Filled at boot by
 * apps/api via `registerNeedVerbResolver()`, like `registerCapabilityExecutor`.
 * Answers the verb, or the reason there is none (an unfilled need, a provider
 * with no tool or several tools for it).
 */
export type NeedVerbResolver = (input: {
  need: string;
  workspaceId: string | null;
  userId: string;
}) => Promise<{ verbId: string } | { reason: string }>;

let needVerbResolver: NeedVerbResolver | null = null;

export function registerNeedVerbResolver(fn: NeedVerbResolver): void {
  needVerbResolver = fn;
}

/** The verb a need ref runs in a space, through the pod's one resolver. */
export async function resolveNeedVerbViaPod(
  input: Parameters<NeedVerbResolver>[0]
): Promise<{ verbId: string } | { reason: string }> {
  if (!needVerbResolver) {
    throw new Error(
      "Need resolver not registered — apps/api must call registerNeedVerbResolver() at boot"
    );
  }
  return needVerbResolver(input);
}

/**
 * IoC slot for the ONE playbook-run spine (`runPlaybook`, @synap/api). @synap/jobs
 * cannot statically import @synap/api (circular dep), so apps/api fills this slot
 * at boot via `registerPlaybookRunner()` — the SAME pattern as
 * `registerCapabilityExecutor`. `executePlaybookRun` (steps/playbook-run.ts) is a
 * thin shim that resolves the automation StepContext (goal/params) and delegates
 * here, so scheduled runs go through the executor spine (is-agent | external-agent
 * | hybrid) and the triggerAutoRespond ONE door — never a forked is-agent flow.
 *
 * Types mirror api's RunPlaybookInput/RunPlaybookResult structurally (not
 * imported — circular dep); the boot wiring `(input) => runPlaybook(input)`
 * type-checks against both.
 */
export type PlaybookRunnerChainContext = AutomationChainHop & {
  /**
   * The `events` row that fired this run (`automation_runs.trigger_event_id`,
   * 0256). Absent for cron / manual / webhook runs. Provenance only — no guard
   * reads it; the spine stamps it onto the session it opens.
   */
  triggerEventId?: string;
  /**
   * The `automation_step_runs` row that dispatched this run (the playbook_run
   * step, or the loop step that owns it). Stamped onto the session so a child
   * failure can flip THAT step (`automation-parent-settle.ts`).
   */
  stepRunId?: string;
};

export interface PlaybookRunnerInput {
  playbookId?: string;
  playbookName?: string;
  /**
   * Run the playbook as kept at this version (`RunPlaybookInput.
   * pinnedVersion`): the version the automation's owner stands behind
   * (`playbookPinHolds`). Absent ⇒ the live definition.
   */
  pinnedVersion?: number;
  workspaceId: string | null;
  userId: string;
  params?: Record<string, unknown>;
  subjectId?: string;
  idempotentBySubject?: boolean;
  /** `undefined` ⇒ defer to the spine's own resolveGoal (see run-playbook). */
  goalResolver?: (goalTemplate: string) => string | undefined;
  /**
   * A goal template supplied by the CALLER (the `playbook_run` node's
   * `data.goalOverride`) that replaces the playbook's own `goalTemplate`. Used
   * by the spine ONLY when `goalResolver` declines the template — i.e. for the
   * `@{arg:name:type}` half of the goal grammar, which `goalResolver` does not
   * speak. Without it that half would silently substitute the PLAYBOOK's
   * template and discard the node's goal.
   */
  goalTemplateOverride?: string;
  chainContext?: PlaybookRunnerChainContext;
  /**
   * The automation asks first (`RunChainContext.asksFirstWrites`): the spine
   * stamps the session `metadata.governance.forceProposeWrites`, as for a
   * stamped playbook, so every write in it proposes. See
   * `RunPlaybookInput.forceProposeWrites`.
   */
  forceProposeWrites?: boolean;
  /**
   * Forwarded verbatim to the run spine — see `InstantiateInput.
   * onMissingRequired` (@synap/api). The automation step passes `"refuse"`
   * (founder decision E3, 2026-10-27): an unattended run has nobody to ask, so
   * a required param nobody supplied fails the step, naming the param, rather
   * than becoming a slot in a person's Needs you.
   */
  onMissingRequired?: "refuse" | "owe";
  /** Agent selector (`agents.slug`) — absent ⇒ the default orchestrator. */
  agentType?: string | null;
  /**
   * Filing: the project / track the session is born into. Validated by the
   * spine (`resolveTrackFiling`), never here.
   */
  projectId?: string | null;
  trackId?: string | null;
  /**
   * Hand-off: the agent user id the run's session is handed to. Resolved by
   * the spine (THE route), never here — see `RunPlaybookInput.handToAgentId`.
   */
  handToAgentId?: string | null;
  /**
   * Lineage: the session this run is a child of (a session's worker). The
   * spine writes `spawned_from` (owner floor on the parent) — see
   * `RunPlaybookInput.parentSessionId`.
   */
  parentSessionId?: string;
  /**
   * Unattended run: refuse (throw) when the playbook depends on not-enabled
   * skills, filing the enable request on behalf of the owner. See run-playbook.
   */
  unenabledSkillPreflight?: boolean;
  /**
   * STAGE WORKER — the node's `worker` spec + the enablement's automation.
   * The spine gates the fire (backlog / ceiling / stale / threshold) and runs
   * a per_moment batch as ONE session with target edges. See run-playbook.
   */
  worker?: PlaybookRunWorkerSpec & { automationId: string | null };
}

export interface PlaybookRunnerResult {
  run: { id: string; status: string } | null;
  /** Null only when `skipped` is set — nothing was started. */
  session: { id: string; channelId: string | null } | null;
  reused?: boolean;
  /** `cooling_down`: the subject's latest run of this playbook failed recently. */
  skipped?: "no-subject" | "cooling_down" | WorkerSkipReason;
  /**
   * A ONE-SHOT run (`executor: "generate"`): no session (`session` is null),
   * its draft filed as a proposal on the subject. Mirrors api's
   * `GeneratedRunAnswer` structurally (not imported — circular dep).
   */
  generated?: {
    runId: string;
    proposalId: string;
    reviewUrl: string;
    reused?: true;
  };
}

type PlaybookRunner = (
  input: PlaybookRunnerInput
) => Promise<PlaybookRunnerResult>;

let playbookRunner: PlaybookRunner | null = null;

export function registerPlaybookRunner(fn: PlaybookRunner): void {
  playbookRunner = fn;
}

/** Accessor for `steps/playbook-run.ts` — mirrors the private-slot pattern
 * `dispatchViaCapabilityRouter` uses for `capabilityExecutor`. */
export function getPlaybookRunner(): PlaybookRunner | null {
  return playbookRunner;
}

/**
 * IoC slot for the unattended readiness gate (`checkUnattendedPlaybookReadiness`,
 * @synap/api) — the SAME rule the run spine applies under
 * `unenabledSkillPreflight`, for the door that never reaches the spine: a
 * propose-mode `playbook_run` files a run proposal instead of running. Without
 * it a rule filed proposals a person could only approve into a failure while
 * the playbook's skills were off. Not ready ⇒ the owner's enable request is
 * filed and `message` is the refusal. Same inversion as `registerPlaybookRunner`.
 */
export interface PlaybookReadinessInput {
  playbookId?: string;
  playbookName?: string;
  workspaceId: string | null;
  userId: string;
}
export type PlaybookReadiness =
  { ready: true } | { ready: false; message: string };
type PlaybookReadinessGate = (
  input: PlaybookReadinessInput
) => Promise<PlaybookReadiness>;

let playbookReadinessGate: PlaybookReadinessGate | null = null;

export function registerPlaybookReadinessGate(fn: PlaybookReadinessGate): void {
  playbookReadinessGate = fn;
}

export function getPlaybookReadinessGate(): PlaybookReadinessGate | null {
  return playbookReadinessGate;
}

/**
 * IoC slot for the appointment materializer (`materializeScheduledSession`,
 * @synap/api) — the ONE producer of `focus_sessions.status = 'scheduled'`.
 * Same inversion, same reason, as `registerPlaybookRunner` above.
 *
 * A SEPARATE slot rather than a flag on `PlaybookRunner` because the two do
 * genuinely different things: the runner creates a session + channel + run row
 * and DISPATCHES AN AGENT; this creates a session that waits for a human and
 * nothing else. Folding them would put a `if (appointment) return early` fork
 * through the middle of the run spine, leaving most of that function dead on
 * one of its two paths.
 */
export interface SessionSchedulerInput {
  playbookId?: string;
  playbookName?: string;
  workspaceId: string | null;
  userId: string;
  params?: Record<string, unknown>;
  subjectId?: string | null;
  /** The slot this appointment is FOR (the cron tick), not "now". */
  scheduledFor: Date;
  /** `undefined` ⇒ defer to the spine's own resolveGoal (see run-playbook). */
  goalResolver?: (goalTemplate: string) => string | undefined;
  /** WHAT materialized this appointment — stored under `metadata.scheduledBy`. */
  scheduledBy?: { automationId?: string; automationRunId?: string };
  metadata?: Record<string, unknown>;
}

export interface SessionSchedulerResult {
  session: { id: string; channelId: string | null };
  outcome: "created" | "rolled";
  missedCount: number;
}

type SessionScheduler = (
  input: SessionSchedulerInput
) => Promise<SessionSchedulerResult>;

let sessionScheduler: SessionScheduler | null = null;

export function registerSessionScheduler(fn: SessionScheduler): void {
  sessionScheduler = fn;
}

export function getSessionScheduler(): SessionScheduler | null {
  return sessionScheduler;
}

/**
 * Dispatch a capability (verb or skill) through the CANONICAL router
 * `executeCapability` — which routes all 3 tiers (builtin / declarative / code)
 * + connectionSelector and gates internally. In-process via the IoC slot above.
 *
 * Intentionally THROWS if the slot is unregistered — unlike the cron/signal-router
 * slots (which warn+skip), a dropped automation step must not silently vanish; it
 * surfaces as a step failure (pg-boss retries) rather than a no-op.
 */
export async function dispatchViaCapabilityRouter(
  input: Omit<CapabilityExecutorInput, "suppressProposal">
): Promise<CapabilityDispatchResult> {
  if (!capabilityExecutor) {
    throw new Error(
      "Capability executor not registered — apps/api must call registerCapabilityExecutor() at boot"
    );
  }
  // Automations have NO interactive review surface — suppress proposal
  // persistence so a recurring run can't flood the proposal queue; an
  // unapproved verb returns a plain `deny` (fail-closed by the caller).
  // The one exception is the router's own: a run of an automation that asks
  // first (`asksFirstWrites`) files its write's proposal anyway.
  return capabilityExecutor({ ...input, suppressProposal: true });
}

/**
 * The node output of a write an automation that ASKS FIRST filed for its
 * owner's yes (founder, 27 Dec 2026, session dacc0961): a success that waits,
 * like an output step whose write was proposed (`{ status: "proposed" }`), so
 * the run goes on and finishes instead of failing. Only for a run that asks
 * first: any other `proposed` stays a refusal.
 */
export function askedFirstOutput(
  proposalId: string,
  ran: { verbId?: string; skillId?: string }
): Record<string, unknown> {
  return {
    status: "proposed",
    proposed: true,
    proposalId,
    ...(ran.verbId ? { verbId: ran.verbId } : {}),
    ...(ran.skillId ? { skillId: ran.skillId } : {}),
  };
}

/**
 * Wave 4.V2 declarative output → verb bridge. The native facet/relation output
 * steps (facet_attach / facet_update / facet_detach / relation_create) never
 * hand-roll an insert — they dispatch the corresponding governed builtin verb
 * through the SAME canonical capability router a `capability` node uses, so the
 * facet one-door (FacetRepository, via entities.*Facet) and the relation door
 * (createLinks, via relations.create) stay the only write paths. Config is passed
 * as the verb's parameters (already template-resolved by executeOutputStep); the
 * verb's own Zod schema validates + strips. Maps the dispatch verdict to a node
 * output, failing CLOSED on a governance refusal exactly like the skill/capability
 * nodes (a mid-flow automation has no interactive review surface).
 */
export async function dispatchOutputVerb(
  verbId: string,
  config: Record<string, unknown>,
  workspaceId: string | null,
  actingUserId: string,
  // CONFUSED-DEPUTY GUARD: the causal-chain producer. When an AGENT produced the
  // trigger firing a HUMAN-owned automation, this facet/relation verb would run
  // under owner-bypass (governed against `actingUserId` = the human) — ungoverned
  // despite an agent being the real cause. Guard against the producer first and
  // FAIL CLOSED on a block, matching the `proposed`/`deny` fail-closed below.
  // Absent → owner-only governance, unchanged.
  producerAgentUserId?: string | null,
  // The run's automation asks first (`RunChainContext.asksFirstWrites`): the
  // verb's write is filed for the owner's yes and the step reports it proposed.
  run?: { asksFirstWrites?: boolean }
): Promise<Record<string, unknown>> {
  // The output verbs are `<subjectType>.<action>` shaped (e.g. `entity_facet.attach`,
  // `graph.link`) — split on the first dot so the producer ladder sees the honest
  // subjectType/action (and its deny-floors can key on them).
  const dotIndex = verbId.indexOf(".");
  const guard = await guardProducerEffect({
    producerAgentUserId,
    principalUserId: actingUserId,
    workspaceId,
    subjectType: dotIndex > 0 ? verbId.slice(0, dotIndex) : verbId,
    action: dotIndex > 0 ? verbId.slice(dotIndex + 1) : "execute",
  });
  if ("block" in guard) {
    throw new PolicyBlockedError(
      guard.kind,
      guard.kind === "deny"
        ? `${verbId} denied by producer-agent governance (confused-deputy guard): ${guard.reason ?? "capability denied"}`
        : `${verbId} cannot auto-execute: an agent produced this trigger, so a human-owned automation may not run it ungoverned (confused-deputy guard).`
    );
  }
  const asksFirstWrites = run?.asksFirstWrites === true;
  const dispatch = await dispatchViaCapabilityRouter({
    verbId,
    parameters: config,
    workspaceId,
    userId: actingUserId,
    ...(asksFirstWrites ? { asksFirstWrites: true } : {}),
  });
  if (dispatch.kind === "deny") {
    throw new Error(`${verbId} refused by capability gate: ${dispatch.reason}`);
  }
  if (dispatch.kind === "proposed" && asksFirstWrites) {
    return askedFirstOutput(dispatch.proposalId, { verbId });
  }
  if (dispatch.kind === "proposed") {
    throw new Error(
      `${verbId} requires human approval and cannot run inside an automation; output step refused.`
    );
  }
  if (dispatch.kind === "not_found") {
    throw new Error(`${verbId} could not be dispatched: ${dispatch.message}`);
  }
  if (dispatch.kind === "error") {
    // The verb ran and FAILED — the node fails (never store the failure as output).
    throw new Error(`${verbId} failed: ${dispatch.message}`);
  }
  if (dispatch.kind === "dry-run") {
    return { status: "dry_run", verbId };
  }
  // kind === "run": surface the verb's own return flat (ONE `.output` rule) when
  // it is an object (e.g. { status:'attached', facet } / { status:'updated', … }),
  // else wrap a scalar/array so downstream steps always read `output.result`.
  const result = dispatch.result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    return result as Record<string, unknown>;
  }
  return { result };
}
