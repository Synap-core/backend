/**
 * runPlaybook — the executor-spine runner (Phase 3).
 *
 * Turns a Playbook (config) into a live run:
 *   1. instantiateSession  — config → runtime focus_session (REUSED; no channel).
 *   2. create a channel    — the run's room, per playbook.channelSpec.
 *   3. wire session.channelId.
 *   4. insert playbook_runs — the ledger row (status "running").
 *   5. resolveExecutor(...).run(...) — dispatch to is-agent | external-agent | hybrid.
 *   6. record the result on the run row.
 *
 * This is a pure DOMAIN service — it performs NO governance. The CALLER (the
 * `playbooks.run` tRPC mutation / a scheduled job) MUST run
 * `checkPermissionOrPropose` before invoking it.
 *
 * Provenance NOTE: `session → used → capability` links are written when the
 * agent actually USES a capability, not here — so this runner records only the
 * run + its channel, never premature `used` edges.
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx (§4.3-4.4).
 */

import { bornAsksFirst } from "../../utils/session-governance.js";
import type { OwedEvent } from "@synap/events";
import { fillRunParams, type RunParamFill } from "./fill-run-params.js";
import {
  getDb,
  eq,
  and,
  desc,
  inArray,
  notInArray,
  channels,
  entities,
  focusSessions,
  playbooks,
  playbookRuns,
  users,
  playbookEnrollments,
  recordSessionSpawn,
  drizzleSql,
  countWorkerIrreversibleSendsToday,
  countWorkerPendingApprovals,
  listWorkerTargetsInFlight,
  SESSION_STARTED_BY_AGENT_KEY,
  startedByAgentPatch,
  handedRolePatch,
  setRunStatus,
  claimedHolderSql,
  insertPlaybookRun,
  runHolder,
  uniqueViolationConstraint,
  type PlaybookRunWorkerSpec,
} from "@synap/database";
import { LIVE_RUN_STATUSES } from "@synap-core/types/units";
import type { AutomationChainHop } from "@synap-core/types/lifecycle";
import type {
  FocusSession,
  PlaybookRun,
  Playbook,
} from "@synap/database/schema";
import {
  ChannelType,
  ChannelScope,
  ChannelStatus,
  ChannelMemberKind,
  ChannelMemberRole,
  FocusSessionStatus,
  ONE_LIVE_RUN_INDEX,
} from "@synap/database/schema";
import { enrollRoomMember } from "../messaging/enroll-room-member.js";
import {
  dispatchNeedsYou,
  oweSessionNeedsYou,
} from "../focus-sessions/needs-you-raised.js";
import {
  addCreateTimeBlockers,
  type CreateTimeBlockerReport,
} from "../focus-sessions/session-blocked-by.js";
import {
  HELD_RUN_META_KEY,
  mergeSessionMetadata,
} from "../focus-sessions/session-metadata.js";
import {
  collectPlaybookCriteria,
  mergeCriteria,
  isAbsentParamValue,
  readPlaybookParams,
  type ChannelSpec,
  type RunResult,
  type InputStrategy,
  type PlaybookRunner,
  type PlaybookStage,
  type SessionCriterion,
} from "@synap/playbooks";
import { pickGoalCriteria } from "../tracks/goal-run-criteria.js";
import { requiresOf } from "./requires-of.js";
import {
  finishSessionBirth,
  instantiateSession,
  runPromptFor,
  resolveRunnablePlaybook,
  resolveGoal,
  RUN_PARAMS_METADATA_KEY,
} from "./playbook-lifecycle.js";
import { announceRunInputs } from "./announce-run-inputs.js";
import { playbookAtVersion } from "./playbook-versions.js";
import {
  STAGE_OF_METADATA_KEY,
  scopePlaybookToStage,
  type StageOf,
} from "./stage-of.js";
import {
  resolveGrantedCapabilities,
  getLinksFor,
} from "../links/links-service.js";
import { writeSessionTargets } from "../focus-sessions/session-targets.js";
import { workerIrreversibleSendCeiling } from "./worker-send-ceiling.js";
import {
  WORKER_BATCH_LIMIT,
  WORKER_SKIP_REASONS,
  isScheduleActivatorKey,
  skippedByOnly,
  skippedByUnless,
  workerStatuses,
  type WorkerSkipReason,
} from "@synap-core/types/workers";
import { resolveExecutor } from "./executors/registry.js";
import { HAND_OFF_ACCEPT, route } from "../agent-dispatch/route.js";
import { resolveRouteRefusalLine } from "@synap-core/types/vocabulary";
import { readStoredRunChoice } from "../agent-dispatch/agent-assignment.js";
import { resolveRunner } from "../agent-dispatch/runner.js";
import { passedOverLine, type RunOn } from "@synap-core/types/agents";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { TERMINAL_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { assertRunSubjectMatchesPlaybook } from "./assert-subject-kind.js";
import { findUnenabledPlaybookSkills } from "./playbook-skill-preflight.js";
import { refuseRunMissingTools } from "./run-tools-missing.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { proposeCapabilityEnable } from "../capabilities/propose-capability-enable.js";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import {
  AI_DISPATCH_GUARDRAILS,
  AUTOMATION_SKIP_REASONS,
} from "@synap-core/types/automations";
import {
  resolveWorkerMaxPending,
  settleParentAutomationRunFromChild,
} from "@synap/jobs";
import {
  decidePinnedSubject,
  fillSoleRequiredEntityParam,
  pickFirstEligible,
  readPinnedIds,
  readPinnedStrategy,
  subjectProfileSlug,
  type PinnedStrategy,
} from "./pinned-subject.js";
import {
  findFallbackSubject,
  loadVisibleEntityIds,
  storedFilterSql,
} from "./pinned-subject-query.js";
import { QueryFilterParseError } from "@synap/jobs/workers/query-dsl.js";
import { trialSessionMetadata, type TrialRunInput } from "./trial-run.js";
import {
  decidePreApprovedRun,
  type PreApprovalHeldReason,
} from "./pre-approved-run.js";
import type { GeneratedRunAnswer } from "./generate-run.js";
import { runSubjectMatches } from "./run-subject.js";
import {
  findLiveRunOfSubject,
  type AlreadyRunningReason,
  type LiveRunOfSubject,
} from "./live-run-of-subject.js";
import {
  goalForRun,
  goalRefusedRun,
  recordRunGoalFiling,
  type RunGoalFiling,
} from "./run-goal-filing.js";

const logger = createLogger({ module: "run-playbook" });

/**
 * The chain context of the automation run that spawned this playbook (F2 depth
 * floor). Stamped onto the session so the agent's downstream Hub writes — which
 * carry the session but no automationContext — re-derive their true chain depth
 * in the trigger matcher, closing the depth-guard hole across the agent boundary.
 * Only the scheduled (automation) path supplies it.
 */
export type RunChainContext = AutomationChainHop & {
  /**
   * The `events` row that fired the automation whose run spawned this session
   * (`automation_runs.trigger_event_id`, 0256). Absent for a cron, manual or
   * webhook run — those have no triggering event.
   *
   * Carried through so the SESSION can answer "which fact am I here because
   * of", which `automationRunId` alone cannot: the run knows its trigger, the
   * session only knew its run. Stamped nested under `automationChainContext`
   * (never as a top-level metadata key — `session-kind.ts` reads the top-level
   * automation keys to classify a row as `kind:'run'`, and a new sibling there
   * is a classification hazard for no gain).
   */
  triggerEventId?: string;
  /**
   * The `automation_step_runs` row that dispatched this run. Stamped nested
   * under `automationChainContext` so a child failure flips THAT step
   * (`settleParentAutomationRunFromChild`, @synap/jobs).
   */
  stepRunId?: string;
};

export interface RunPlaybookInput {
  /** Resolve the playbook by id; when absent, `playbookName` is used. */
  playbookId?: string;
  /**
   * Resolve the playbook by NAME within this workspace, then a pod-wide (NULL
   * workspace) playbook. The template-friendly form: a capability seeds a
   * playbook + an automation together, and the automation references the playbook
   * by its stable name rather than a runtime id it can't know at author time.
   */
  playbookName?: string;
  workspaceId: string | null;
  /** The acting principal — used for session.userId, run.createdBy, channel.userId. */
  userId: string;
  params?: Record<string, unknown>;
  /**
   * What to do when the playbook declares a `required` param this call did not
   * answer. Forwarded verbatim to the ONE funnel (`instantiateSession`), whose
   * `InstantiateInput.onMissingRequired` docblock owns the contract.
   *
   * ABSENT ⇒ `"refuse"` (the funnel's fail-closed default), which is right for
   * `playbooks.run` driven by a person with a form. Every HEADLESS caller —
   * the MCP/Hub run door, the automation `playbook_run` step — passes `"owe"`
   * explicitly, because there is nobody to show a form to.
   */
  onMissingRequired?: "refuse" | "owe";
  /** Extra agent members to add to the run channel. */
  agentIds?: string[];
  /**
   * HAND-OFF — the agent user id (`users.id`, the identity `synap_list_agents`
   * returns) this run's session is HANDED to: the named agent does the work,
   * so the playbook's own executor is NOT dispatched. Resolved ONCE per call,
   * before any session exists, through THE route with the hand-off reaches
   * (`HAND_OFF_ACCEPT`): an unknown id is NOT_FOUND; a paused, foreign or
   * pod-run agent is refused by name (see {@link resolveRunHandOff}). Then:
   *   - `pull`     — the agent goes on the session's roster and the run stays
   *                  `running`; the agent's orient lists it (`handedToYou`) and
   *                  closing the session settles the run.
   *   - `dispatch` — the run goes through the `external-agent` executor with
   *                  this agent as its selector (pushed through its binding).
   * Producers: the automation `playbook_run` node (`data.handToAgentId`, from
   * a playbook's `schedule.handToAgentId`) and every manual run door
   * (`playbooks.run`, Hub REST `POST /playbooks/:id/run`, MCP
   * `synap_start_session` `launch: true`, and the approved replay of a gated run). An agent
   * may hand a run only to ITSELF; its run is then held as the person's draft
   * and the hand-off rides with the hold (`HeldRun.handToAgentId`). An agent
   * handing work to another agent is `focus_session/assign_agent`, gated by
   * `gateAgentHandOff` — refused here rather than laundered. Absent ⇒ unchanged.
   */
  handToAgentId?: string | null;
  /**
   * The ROLE the agent `handToAgentId` names wears for this run (a
   * personality slug, already checked by the run door: `resolveHandRole`).
   * Stored on the run's session from birth with the hand (`handedRole`);
   * ignored when the run is handed to no agent.
   */
  handRole?: string | null;
  /**
   * RUN CHOICE for THIS run: `"synap_ai"` = Synap AI runs it (the playbook's
   * built-in executor), whatever the person remembered. Never with
   * `handToAgentId`; refused on a playbook that only runs on agents
   * (`executor: "external-agent"`). Absent ⇒ the person's remembered choice,
   * else the playbook's executor ({@link resolveRunChoice}).
   */
  runOn?: "synap_ai";
  /**
   * WHO works each step of THIS run, by stage key (spec 7111934d §2.4): the
   * stage runner's second rung, after a runner named when the step is
   * entered and before the step's own `runner`. Stored on the run's input
   * (`playbook_runs.input.stageRunners`), where `enterStage` reads it.
   */
  stageRunners?: Record<string, PlaybookRunner>;
  /**
   * The agent that STARTED this run directly (no proposal). The run is still
   * the PERSON's (`userId`): the agent rides first on the roster and the
   * session waits as a triage DRAFT (`origin: "agent"`) for the person to
   * accept, like every agent-started session (`draft-asks.ts`, B6 2026-10-21).
   * An APPROVED run passes no `agentUserId` — the approval was the acceptance
   * — and carries the asker in `agentIds` instead (`executors/playbook.ts`).
   */
  agentUserId?: string;
  /**
   * A person let agents run this playbook at this version (founder, 10 Nov
   * 2026): the `governance_rules` row the run door's grant named
   * (`PermissionResult.preApprovedByRuleId`). With `agentUserId`, the run
   * starts at once, its draft accepted in advance, when it stays what was
   * allowed ({@link decidePreApprovedRun}); otherwise it is held as before.
   */
  preApprovedByRuleId?: string;
  /**
   * SAFE RUN (founder decision 6207d8da, 22 Dec 2026): the run door found this
   * agent run safe (`isSafeAgentRun`: the pod's own data and AI, no outside
   * tool, no hand-off, no nested playbook) and asked governance without the
   * hold. With `agentUserId` and no rule, it starts at once, born accepted,
   * when it is still safe here; otherwise it is held as before. Set only by
   * the run door, never for a run asked to stay a draft.
   */
  safeRun?: boolean;
  /**
   * Idempotency by subject: when true AND `subjectId` is set, reuse the existing
   * active session for this playbook+subject instead of starting a new run. Makes
   * a scheduled playbook_run safe (start-if-missing, no-op-if-present), and
   * holds a subject whose latest run failed recently (the cooldown). The
   * automation path's flag; a person's run uses `oneLivePerSubject` instead,
   * which has no cooldown.
   */
  idempotentBySubject?: boolean;
  /**
   * ONE LIVE RUN PER OBJECT (founder, 2026-11-16): set ONLY by the run door
   * (`playbooks.run`, and so Hub REST, MCP and the approved replay) for a
   * person's run without "start another". With `subjectId`: when this person
   * already has a live run of the playbook on the subject
   * (`findLiveRunOfSubject`), nothing starts and the result is
   * `alreadyRunning` with that run; otherwise the run's session holds the
   * object's live slot (`focus_sessions.one_live_per_subject`), and a
   * concurrent start that loses the race on the 0427 index gets the same
   * answer. No cooldown: a failed run never blocks a person's click.
   *
   * Never set by fan-out (`forEach`) children, hand-off children, the static
   * / rotating fan-out items after the first, give-to-agent, automations,
   * redispatch or rerun: they start their own sessions exactly as before.
   * Ignored for a trial, a one-shot (`generate`) run and a run with no
   * subject.
   */
  oneLivePerSubject?: boolean;
  /**
   * A TRIAL run (the rule lab, design b199a3a4 slice 1b, `trial-run.ts`): the
   * drafts render in place of the current versions they name, the session is
   * stamped `metadata.trial` so every write door refuses its writes, and it
   * runs on Synap AI only. A person's act: refused with `agentUserId`,
   * `handToAgentId`, `idempotentBySubject` or a worker. One run, no fan-out.
   */
  trial?: TrialRunInput;
  /**
   * Resolve the goal from the playbook's goalTemplate. The scheduled path passes
   * a resolver closing over the automation StepContext (so `{{trigger.payload.*}}`
   * / `{{steps.*}}` interpolate). Absent ⇒ the template is substituted against
   * `params` (the manual-run behavior) inside instantiateSession.
   */
  /**
   * Resolves the playbook's goalTemplate against the caller's own context.
   * Returning `undefined` means "I am not the right resolver for this grammar"
   * — the spine then falls back to resolveGoal(), which substitutes
   * `@{arg:name:type}` references against `params`.
   */
  goalResolver?: (goalTemplate: string) => string | undefined;
  /**
   * A goal template supplied by the CALLER that replaces the playbook's own
   * `goalTemplate` for this run (an automation `playbook_run` node's
   * `data.goalOverride`). Used ONLY when `goalResolver` declines the template
   * (returns undefined — "wrong resolver for this grammar"), so the
   * `@{arg:name:type}` fallback substitutes the caller's template against
   * `params` instead of the playbook's. Resolved with `resolveGoal`, the SAME
   * function `instantiateSession` uses — never a second interpolator.
   */
  goalTemplateOverride?: string;
  /** Automation chain context — stamped onto the session (F2 depth floor). */
  chainContext?: RunChainContext;
  /**
   * The automation whose `playbook_run` step starts this run asks first
   * (`automationAsksFirst`; founder, 27 Dec 2026, session dacc0961): the
   * session is stamped `metadata.governance.forceProposeWrites`, exactly as a
   * stamped playbook's is, so every write made in it is a proposal. Set only
   * by the automation step from the automation row. Tighten-only.
   */
  forceProposeWrites?: boolean;
  /**
   * The session this run was started FROM — an agent working in session A that
   * runs a playbook. Recorded as `run session --spawned_from--> A` through the
   * one producer (`recordSessionSpawn`), so the work map and the resume packet
   * can say what the run was spawned to do. Absent ⇒ no edge (every
   * pre-existing caller is unchanged).
   */
  parentSessionId?: string;
  /**
   * With `parentSessionId`: this run is a DETOUR the parent waits on. One line
   * naming what the parent was about to do; recorded on the `spawned_from` edge
   * and the parent becomes `blocked_by` the run's session (the same behaviour
   * as `createFocusSession`). Absent ⇒ a slice that does not block the parent.
   */
  suspendedIntent?: string;
  /**
   * Run the playbook as it stood at this KEPT version (`playbook_versions`),
   * not its live definition: a step that `uses` a playbook is pinned (spec
   * 7111934d §2.3). Refused when the version is not kept. Absent ⇒ the live
   * definition, as every other run.
   */
  pinnedVersion?: number;
  /**
   * This run WORKS A STEP of another run (a stage that `uses` this playbook):
   * stamped on the session (`metadata.stageOf`), where the child-close reactor
   * finds the parent step to hand its outputs back to (`stage-child.ts`).
   */
  stageOf?: StageOf;
  /**
   * Run ONE stage of the playbook (`scopePlaybookToStage`): a child run of a
   * `forEach` step that names no `uses` playbook, pinned at the parent's
   * version. Absent ⇒ every stage.
   */
  stageOnly?: string;
  /**
   * The run's own title (a `forEach` child: its step, part and items), kept
   * over the derived "<playbook> — <subject>" name. Absent ⇒ derived.
   */
  ownTitle?: string;
  /**
   * The PROJECT this run is filed into (`focus_sessions.project_id`). Must be
   * visible to `userId`; refused otherwise.
   */
  projectId?: string | null;
  /**
   * The TRACK (`project_tracks`, 0272) this run is born inside — work that
   * advances one method of a project. Validated here, on every door, by
   * `resolveTrackFiling`: the track must be visible and not archived, and
   * `projectId` (when given) must be the track's project. Absent `projectId`
   * is DERIVED from the track, never guessed.
   */
  trackId?: string | null;
  /**
   * The stage of that track the run is filed at (0274). Absent ⇒ the track's
   * current stage; an explicit one must be pinned by the track (refused).
   */
  trackStage?: string | null;
  /**
   * WHICH of that goal's criteria the run works on, by key
   * (`CreateFocusSessionParams.goalCriterionKeys`): copied onto the run's
   * session beside the playbook's own, never required there. An unknown key,
   * or none to look in (no `trackId`), is refused before anything exists.
   */
  goalCriterionKeys?: string[];
  /** The entity this run is about (e.g. a contact, deal, or document).
   * Stored as focus_sessions.subjectEntityId and forwarded in RunContext. */
  subjectId?: string;
  /**
   * Route the run's external output to this existing channel instead of creating
   * a new playbook channel. When set, the channel-create step is skipped and the
   * existing channel is used as the run room. Intended for delivering playbook
   * output to a client entity's team channel (branchPurpose='team') rather than
   * a throwaway playbook-scoped channel.
   *
   * The caller is responsible for ensuring the channel exists and is accessible
   * to the acting principal.
   */
  targetChannelId?: string;
  /**
   * AGENT SELECTOR — which agent should answer this run, as the `agents.slug`
   * (the string the IS calls `agentType`). Threaded straight through to the
   * executor's RunContext; the `is-agent` executor resolves it against the
   * `agents` catalog and FAILS the run on an unknown slug. Absent ⇒ the
   * dispatcher's default orchestrator ("meta"), i.e. today's behaviour.
   *
   * Deliberately a RUN PARAMETER, not a `playbooks` column: the selector is a
   * property of the CALL ("ask <agent> to do this"), the same playbook can be
   * run by different agents, and a column would cost a hand-written migration
   * plus a baseline + schema-coherence edit for no expressive gain.
   */
  agentType?: string | null;
  /**
   * UNATTENDED run (the scheduled path): when the playbook depends on skills
   * that are installed but not enabled, file the enable request on behalf of
   * the owner and THROW — the automation step then records the reason. Absent
   * for attended doors, which refuse up front (`playbooks.run` preflight).
   */
  unenabledSkillPreflight?: boolean;
  /**
   * STAGE WORKER (work model L4): this run was fired by an enabled worker —
   * the node's `worker` spec plus the enablement's automation. Decides
   * whether to start at all (backlog, ceiling, stale transition, threshold)
   * and how big the run is (`per_moment` = ONE session over the things in
   * the status, each a `session --targets--> entity` edge). Absent ⇒ an
   * ordinary run, unchanged. See {@link gateWorkerRun}.
   */
  worker?: RunWorker;
}

/** A worker run's input: the node spec + the enablement's automation. */
export interface RunWorker extends PlaybookRunWorkerSpec {
  /** The enablement's automation (null = fired outside one: nothing to count). */
  automationId: string | null;
}

type PlaybookRunStarted = {
  /** The ledger row for this run — NULL when an existing session was reused
   *  (idempotency-by-subject): a reuse starts no new run. */
  run: PlaybookRun | null;
  session: FocusSession;
  /** True when idempotency-by-subject reused an existing active session. */
  reused?: boolean;
  /**
   * Whether the `spawned_from` edge to `parentSessionId` landed. Present only
   * when a parent was asked for. Best-effort by contract (the run already
   * exists), but never silent — the same shape `createFocusSession` reports.
   */
  parentLink?:
    | {
        status: "linked";
        parentSessionId: string;
        /** Only when `suspendedIntent` was asked for. */
        suspendedIntentRecorded?: boolean;
        /** Only when `suspendedIntent` was asked for: the parent's wait on this run. */
        blocksParent?: CreateTimeBlockerReport | null;
      }
    | { status: "failed"; parentSessionId: string; reason: string };
  /**
   * An agent started this run directly: the draft session exists, but the run
   * is HELD — no run row, nothing dispatched — until the person accepts the
   * draft (B6; {@link startHeldRun}). `run` is null.
   */
  held?: true;
  /** Why a held run was not started by the person's pre-approval, when one applied or was outdated. */
  heldBecause?: PreApprovalHeldReason;
  /**
   * The agent this run was handed to — named by the caller, or the agent a
   * person assigned to the playbook — so the reply says who has it. Absent
   * when nobody was, and on a reused session (the hand-off did not apply).
   */
  handedTo?: RunHandedTo;
  /** The run named no goal and a goal's check names its playbook (`run-goal-filing.ts`). */
  goalFiling?: RunGoalFiling;
  /** Present only on the no-subject branch, so both union members share the key. */
  skipped?: undefined;
  /** Present only on a one-shot run (`executor: "generate"`). */
  generated?: undefined;
  /** Present only when a live run was found instead (`oneLivePerSubject`). */
  alreadyRunning?: undefined;
};

/**
 * ONE LIVE RUN PER OBJECT: the person already has a live run of this playbook
 * on the subject (`RunPlaybookInput.oneLivePerSubject`), so NOTHING started —
 * no session, room, run row or dispatch. `session` is the live one (the run
 * to open); `run` its newest ledger row, null for a held draft.
 */
type PlaybookRunAlreadyRunning = {
  run: PlaybookRun | null;
  session: FocusSession;
  alreadyRunning: { reason: AlreadyRunningReason };
  reused?: undefined;
  skipped?: undefined;
  generated?: undefined;
  parentLink?: undefined;
  held?: undefined;
  heldBecause?: undefined;
  handedTo?: undefined;
};

/**
 * A ONE-SHOT run (`executor: "generate"`, `generate-run.ts`): no session, one
 * run row, its result filed as a proposal on the subject (`generated`).
 */
type PlaybookRunGenerated = {
  run: PlaybookRun;
  session: null;
  generated: GeneratedRunAnswer;
  /** An earlier run's still-pending proposal was returned (idempotency). */
  reused?: true;
  skipped?: undefined;
  parentLink?: undefined;
  held?: undefined;
  heldBecause?: undefined;
  handedTo?: undefined;
  alreadyRunning?: undefined;
};

/** Who a run was handed to, as the run reply names it. */
export interface RunHandedTo {
  agentUserId: string;
  name: string | null;
  via: "named" | "authored" | "assigned";
}

export type RunPlaybookResult =
  | PlaybookRunStarted
  | PlaybookRunGenerated
  | PlaybookRunAlreadyRunning
  | {
      /** A pinned playbook had nobody eligible and the fallback matched nothing.
       *  No session, no run, no event stamp. */
      run: null;
      session: null;
      /**
       * `no-subject` — a pinned playbook had nobody eligible.
       * `cooling_down` — the subject-idempotent path found this subject's
       * latest run of the playbook FAILED within the cooldown window
       * (`AI_DISPATCH_GUARDRAILS.failedSubjectCooldownHours`).
       */
      skipped:
        | "no-subject"
        | typeof AUTOMATION_SKIP_REASONS.coolingDown
        | WorkerSkipReason;
      reused?: undefined;
      parentLink?: undefined;
      held?: undefined;
      heldBecause?: undefined;
      handedTo?: undefined;
      generated?: undefined;
      alreadyRunning?: undefined;
    };

/**
 * Derive the propose-only governance flag from a playbook's metadata. A
 * maintenance playbook (e.g. CRM hygiene) declares
 * `metadata.governance.forceProposeWrites: true`, which the run stamps onto the
 * session so the write-side gate routes EVERY agent write to a reviewable
 * proposal — the agent runs unattended, so nothing it does should auto-apply.
 * Pure so it is unit-testable. Applies to EVERY run of the playbook (manual or
 * scheduled) — the flag is a property of the playbook, not the trigger.
 */
export function deriveForceProposeWrites(metadata: unknown): boolean {
  const governance = (metadata as Record<string, unknown> | null | undefined)
    ?.governance as { forceProposeWrites?: unknown } | undefined;
  return governance?.forceProposeWrites === true;
}

/**
 * Whether a run's session is stamped propose-only: the playbook declares it
 * (`deriveForceProposeWrites`), a per_moment batch whose worker proposes, or
 * the automation whose `playbook_run` step starts it asks first
 * (`RunPlaybookInput.forceProposeWrites`; founder, 27 Dec 2026, session
 * dacc0961). Only a real `true` counts. Pure so it is unit-testable.
 */
export function deriveRunForceProposeWrites(opts: {
  playbookMetadata: unknown;
  batchProposeWrites?: boolean;
  automationAsksFirst?: boolean;
  /** Started from a session that asks first (`bornAsksFirst`). */
  bornUnderAsksFirst?: boolean;
}): boolean {
  return (
    deriveForceProposeWrites(opts.playbookMetadata) ||
    opts.batchProposeWrites === true ||
    opts.automationAsksFirst === true ||
    opts.bornUnderAsksFirst === true
  );
}

/**
 * Build the session metadata stamped at creation: the automation chain context
 * (F2 depth floor, keyed by the agent's X-Session-Id in the trigger matcher),
 * the TOP-LEVEL `automationId`/`automationRunId` pair, and the propose-only
 * governance flag. Empty object when neither applies (session metadata column
 * default). Pure so it is unit-testable.
 *
 * The top-level pair duplicates `chainContext.automationId`/`automationRunId`
 * deliberately: `session-kind.ts` (`sessionAutomationWhere`,
 * `AUTOMATION_KEYS`/`projectSessionKind`) reads ONLY the top-level keys — it
 * has no reason to know about `automationChainContext`, which exists for the
 * trigger matcher's depth floor, a different consumer. Before this, a
 * playbook_run session opened from a scheduled automation carried the
 * automation ONLY nested under `automationChainContext`, so
 * `sessionAutomationWhere(automationId)` — the automation detail page's
 * "this automation's run sessions" filter — silently returned nothing for
 * every such run. `projectSessionKind`/`runSignalWhere` still classified the
 * row as `kind: "run"` correctly regardless (via `origin`/`playbookId`), so
 * the row never disappeared from the run POPULATION — only from the
 * automation-scoped FILTER.
 */
export function buildRunSessionMetadata(opts: {
  chainContext?: RunChainContext;
  forceProposeWrites: boolean;
}): Record<string, unknown> {
  return {
    ...(opts.chainContext
      ? {
          automationId: opts.chainContext.automationId,
          automationRunId: opts.chainContext.automationRunId,
          automationChainContext: {
            automationRunId: opts.chainContext.automationRunId,
            automationId: opts.chainContext.automationId,
            chainDepth: opts.chainContext.chainDepth ?? 0,
            rootRunId:
              opts.chainContext.rootRunId ?? opts.chainContext.automationRunId,
            chainAutomationIds: opts.chainContext.chainAutomationIds ?? [],
            // Provenance, not control flow: the matcher's depth floor
            // (`sessionChainCause`, jobs) ignores it, so a chained run's
            // guard behaviour is unchanged. OMITTED when absent so a session
            // spawned by a cron/manual run does not carry a null claim.
            ...(opts.chainContext.triggerEventId
              ? { triggerEventId: opts.chainContext.triggerEventId }
              : {}),
            ...(opts.chainContext.stepRunId
              ? { stepRunId: opts.chainContext.stepRunId }
              : {}),
          },
        }
      : {}),
    ...(opts.forceProposeWrites
      ? { governance: { forceProposeWrites: true } }
      : {}),
  };
}

/**
 * Snapshot the resolved playbook definition onto the run row (D3c) so "what ran"
 * survives later edits to the playbook config and can be diffed. Pure.
 */
export function buildDefinitionSnapshot(playbook: Playbook): {
  version: number;
  goalTemplate: string;
  stages: unknown;
  params: unknown;
  expectedOutputs: unknown;
  criteria: unknown;
  tools: unknown;
  guidance: unknown;
  subjectProfile: unknown;
  runner: unknown;
  requires: unknown;
  work: unknown;
} {
  return {
    version: playbook.version,
    goalTemplate: playbook.goalTemplate,
    stages: playbook.stages,
    params: playbook.params,
    expectedOutputs: playbook.expectedOutputs,
    criteria: playbook.criteria,
    // WHAT THIS RUN COULD USE ("only these", 0419). Snapshotted with the rest
    // so "what ran" includes the tools the run was launched under, not only
    // the template it was launched from.
    tools: playbook.tools,
    // The rules the run was DECLARED to follow (refs). What it actually USED
    // (each current version's id and content hash) is stamped next to it by
    // the executor that renders the method (`recordRunGuidance`), replacing
    // this list with `{ declared, status, hash, used, demoted, missing }`.
    guidance: { declared: playbook.guidance },
    // The kind the run's subject must be (the subject-kind floor).
    subjectProfile: playbook.subjectProfile,
    // Who the run was declared to be done by, and the tools it needs (0416):
    // the stage runner reads them from this frozen copy, never the live row.
    runner: playbook.runner,
    requires: playbook.requires,
    // Its declared work type (0501): a run in flight is worked as the version
    // it was launched with says (`work-fit.ts` reads it first).
    work: playbook.work,
  };
}

/**
 * Idempotency-by-subject reuses an existing (playbook, subject) session instead
 * of dispatching a fresh run, except in these statuses: the terminal set
 * (`TERMINAL_SESSION_STATUSES`) plus `scheduled`.
 *
 * Every in-flight state (active, paused, stale, forming) is reused, so a stuck
 * subject is not re-dispatched by every daily cron (Stellar runaway: reuse on
 * `active` alone re-spawned a run daily once the reaper aged the session to
 * `stale`); a terminal one is not, so a subject always gets back to eligible.
 *
 * `scheduled` is an APPOINTMENT (`materializeScheduledSession`) that has
 * executed nothing: reusing it returned a run that reads as handled and never
 * ran, and could suppress the subject's run for weeks while the appointment
 * rolled forward. The scheduler keeps one open appointment per calendar itself.
 */
export const IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES = [
  ...TERMINAL_SESSION_STATUSES,
  FocusSessionStatus.SCHEDULED,
] as const;

/**
 * Max runs a single `static`/`query` fan-out may spawn. Each run is an agent
 * kickoff, so this IS the per-trigger AI dispatch cap — read from the ONE
 * guardrails config, never restated here.
 */
const MAX_INPUT_FANOUT = AI_DISPATCH_GUARDRAILS.maxAiDispatchesPerRun;

/** Map a ChannelSpec.type to the channels.channelType enum (default THREAD). */
function channelTypeFromSpec(spec: ChannelSpec | undefined) {
  switch (spec?.type) {
    case "GROUP":
      return ChannelType.GROUP;
    case "AGENT_COLLAB":
      return ChannelType.AGENT_COLLAB;
    case "THREAD":
    default:
      return ChannelType.THREAD;
  }
}

/** Narrow the loosely-typed JSONB `inputStrategy` column. */
function readInputStrategy(value: unknown): InputStrategy {
  const pinned = readPinnedStrategy(value);
  if (pinned) return pinned;
  if (!value || typeof value !== "object") return { kind: "none" };
  const s = value as { kind?: string };
  if (
    s.kind === "static" ||
    s.kind === "rotating" ||
    s.kind === "query" ||
    s.kind === "none"
  ) {
    return value as InputStrategy;
  }
  return { kind: "none" };
}

/**
 * Resolve a playbook's InputStrategy into the set of run items to execute.
 *
 *   - none / static-empty → exactly ONE run with the caller's params (the
 *     baseline behavior; `static` with items fans one run per item).
 *   - static  → one run per declared item.
 *   - rotating → run for the CURRENT item only; `advanceCursor` moves the
 *     cursor stored in the strategy (NO new column) to the next item. The
 *     caller advances it once the run is not a duplicate that lost the race
 *     to a live run (one live run per object): a click that started nothing
 *     must not skip an item.
 *   - query   → TODO(P-query): resolve `sourceSubscriptionId` into a live item
 *     set. Not yet implemented — runs ONCE with the caller's params so the
 *     playbook still fires (we do NOT fabricate items).
 *   - pinned  → exactly ONE run. The subject is chosen before this function
 *     (caller, else the pin list, else one fallback row). No fan-out.
 *
 * Returns the per-run `input` payloads, capped at MAX_INPUT_FANOUT, and the
 * cursor advance (a no-op for every strategy but `rotating`).
 */
async function resolveInputItems(
  playbook: Playbook,
  baseParams: Record<string, unknown>
): Promise<{
  items: Array<Record<string, unknown>>;
  advanceCursor: () => Promise<void>;
}> {
  const strategy = readInputStrategy(playbook.inputStrategy);
  const noCursor = async () => undefined;

  switch (strategy.kind) {
    case "none":
      return { items: [baseParams], advanceCursor: noCursor };

    case "static": {
      const items = strategy.items ?? [];
      if (items.length === 0)
        return { items: [baseParams], advanceCursor: noCursor };
      return {
        items: items
          .slice(0, MAX_INPUT_FANOUT)
          .map((item) => ({ ...baseParams, item })),
        advanceCursor: noCursor,
      };
    }

    case "rotating": {
      const items = strategy.items ?? [];
      if (items.length === 0)
        return { items: [baseParams], advanceCursor: noCursor };
      const cursor = typeof strategy.cursor === "number" ? strategy.cursor : 0;
      const idx = ((cursor % items.length) + items.length) % items.length;
      const item = items[idx];

      // Persist the advanced cursor back into the strategy (JSONB, no new
      // column), when the caller says the run counts.
      const advanceCursor = async () => {
        const db = await getDb();
        const nextStrategy: InputStrategy = {
          ...strategy,
          cursor: (idx + 1) % items.length,
        };
        await db
          .update(playbooks)
          .set({ inputStrategy: nextStrategy, updatedAt: new Date() })
          .where(eq(playbooks.id, playbook.id));
      };

      return { items: [{ ...baseParams, item }], advanceCursor };
    }

    case "query": {
      // TODO(P-query): resolve strategy.sourceSubscriptionId → a live item set
      // (via the source_subscription's query) and fan ONE run per item, bounded
      // by MAX_INPUT_FANOUT. Until then, run once with the caller's params —
      // never fabricate items.
      logger.warn(
        {
          playbookId: playbook.id,
          sourceSubscriptionId: strategy.sourceSubscriptionId,
        },
        "inputStrategy 'query' not yet implemented — running once with caller params"
      );
      return { items: [baseParams], advanceCursor: noCursor };
    }

    case "pinned":
      return { items: [baseParams], advanceCursor: noCursor };

    default:
      return { items: [baseParams], advanceCursor: noCursor };
  }
}

/**
 * The run lost the race on the one-live-run index (0427) to a run that has
 * since ended: `executeSingleRun` answers it with a CONFLICT whose cause is
 * the unique violation. Like an `alreadyRunning` answer, it started nothing.
 */
function lostOneLiveRunRace(err: unknown): boolean {
  return (
    err instanceof TRPCError &&
    uniqueViolationConstraint(err.cause) === ONE_LIVE_RUN_INDEX
  );
}

/**
 * Ids on the pin list that can run now: visible, of the playbook's kind when
 * it names one, and not already in flight for this playbook. An in-flight
 * first pin is skipped so the next pin can start — two sessions of the same
 * playbook may be open on two subjects.
 */
async function eligiblePinIds(
  playbook: Playbook,
  ids: readonly string[],
  workspaceId: string | null,
  ownerId: string
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const visible = await loadVisibleEntityIds({
    ids,
    workspaceId,
    ownerId,
    profileSlug: subjectProfileSlug(playbook.subjectProfile),
  });
  if (visible.length === 0) return new Set();
  const db = await getDb();
  const busy = await db
    .select({ subjectEntityId: focusSessions.subjectEntityId })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.playbookId, playbook.id),
        inArray(focusSessions.subjectEntityId, [...ids]),
        notInArray(focusSessions.status, [
          ...IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES,
        ])
      )
    );
  const busyIds = new Set(
    busy
      .map((row) => row.subjectEntityId)
      .filter((id): id is string => typeof id === "string")
  );
  return new Set(visible.filter((id) => !busyIds.has(id)));
}

/**
 * Choose the subject for a pinned playbook. Caller subject wins and does not
 * read the list. Otherwise the first eligible pin, otherwise one fallback
 * row (not written onto the list). `skip` means nothing was eligible.
 */
async function choosePinnedSubject(
  playbook: Playbook,
  input: RunPlaybookInput,
  strategy: PinnedStrategy
): Promise<ReturnType<typeof decidePinnedSubject>> {
  const caller =
    typeof input.subjectId === "string" ? input.subjectId.trim() : "";
  if (caller) {
    return decidePinnedSubject({
      callerSubjectId: caller,
      pinnedIds: [],
      eligibleIds: new Set(),
      fallbackId: null,
    });
  }
  const pinnedIds = readPinnedIds(playbook.metadata);
  const eligibleIds = await eligiblePinIds(
    playbook,
    pinnedIds,
    input.workspaceId,
    input.userId
  );
  const pin = pickFirstEligible(pinnedIds, (id) => eligibleIds.has(id));
  let fallbackId: string | null = null;
  const slug = subjectProfileSlug(playbook.subjectProfile);
  if (!pin && slug && strategy.fallback) {
    try {
      fallbackId = await findFallbackSubject({
        profileSlug: slug,
        workspaceId: input.workspaceId,
        ownerId: input.userId,
        fallback: strategy.fallback,
        projectId: input.projectId ?? null,
      });
    } catch (err) {
      // The playbook's own stored filter is unreadable: the caller's request
      // is refused with what to fix, not a 500.
      if (err instanceof QueryFilterParseError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Nothing ran: the subject fallback filter of "${playbook.name}" cannot be read (${err.message}). Fix that filter in the playbook's subject settings.`,
          cause: err,
        });
      }
      throw err;
    }
  }
  return decidePinnedSubject({
    callerSubjectId: null,
    pinnedIds,
    eligibleIds,
    fallbackId,
  });
}

interface RunFiling {
  projectId: string | null;
  trackId: string | null;
  trackStage: string | null;
  /** The goal's criteria the run named, as its session carries them. */
  goalCriteria?: SessionCriterion[];
}

/** A run handed to an agent — see `RunPlaybookInput.handToAgentId`. */
interface RunHandOff {
  agentUserId: string;
  /** How the agent takes it: pulled from its orient, or pushed via its binding. */
  reach: "dispatch" | "pull";
  /** The agent's name, for the reply that says who has the run. */
  name: string | null;
  /**
   * Named by the caller, the runner the playbook names (`playbooks.runner`),
   * or the agent a person assigned to this playbook.
   */
  via: "named" | "authored" | "assigned";
  /** Its computer (`users.host_user_id`); null = none known. */
  computerUserId?: string | null;
}

/**
 * Resolve `handToAgentId` ONCE, before any session, channel or run row exists,
 * so a bad agent refuses the run cleanly (same placement as filing). The rule
 * is THE route's (`agent-dispatch/route.ts`), asked with the agent as selector
 * and the reaches that can TAKE a person's work — the question every hand-off
 * door asks (`handOffRefusal`), except that a `pod` agent is refused too: on a
 * roster it only answers when mentioned, so nothing would ever do this run.
 * Exported for the governed door (`playbooks.run`), which asks it BEFORE a
 * proposal is filed, so a run that could never be handed is refused rather
 * than proposed (the same placement as `resolveTrackFiling`).
 */
export async function resolveRunHandOff(
  input: Pick<RunPlaybookInput, "handToAgentId" | "agentUserId" | "userId"> & {
    /** The run's playbook: a run that names nobody goes to its assigned agent. */
    playbookId?: string;
  }
): Promise<RunHandOff | null> {
  const agentUserId = input.handToAgentId?.trim();
  if (!agentUserId) {
    return input.playbookId
      ? resolveAssignedRunHandOff(input.userId, input.playbookId)
      : null;
  }
  if (input.agentUserId && input.agentUserId !== agentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "An agent hands work to another agent through the hand-off gate (synap_update_session addAgentId), not through a playbook run.",
    });
  }
  const db = await getDb();
  const [agent] = await db
    .select({
      name: users.name,
      userType: users.userType,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  if (!agent || agent.userType !== "agent") {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No agent ${agentUserId} to hand this run to — use an agent user id from synap_list_agents.`,
    });
  }
  const who = agent.name?.trim() || "This agent";
  const routed = await route({
    ownerId: input.userId,
    accept: HAND_OFF_ACCEPT,
    selector: { agentUserId },
    pool: "owned",
  });
  if (routed.kind === "refused") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Cannot hand this run to ${who}: ${resolveRouteRefusalLine({ reason: routed.reason, who })}`,
    });
  }
  if (
    routed.kind !== "routed" ||
    (routed.reach !== "pull" && routed.reach !== "dispatch")
  ) {
    // A selector never falls through (route.ts rung 1); an accepted reach is
    // one of HAND_OFF_ACCEPT. Reaching here is a change to the route.
    throw new Error(
      `route() did not route the named agent ${agentUserId} (got ${routed.kind})`
    );
  }
  return {
    agentUserId,
    reach: routed.reach,
    name: agent.name?.trim() || null,
    via: "named",
    computerUserId: agent.hostUserId ?? null,
  };
}

/**
 * A run that names nobody goes to the agent a person ASSIGNED to its playbook
 * (`assigned_to` edge), exactly as a capture goes to its space's assignee
 * (`give-to-agent.ts`). Only the assignment rung: with no assignment, or an
 * assignee the route refuses, the run is unchanged (its own executor).
 */
async function resolveAssignedRunHandOff(
  ownerId: string,
  playbookId: string
): Promise<RunHandOff | null> {
  const routed = await route({
    ownerId,
    accept: HAND_OFF_ACCEPT,
    targets: { playbook: playbookId },
    pool: "owned",
  });
  if (
    routed.kind !== "routed" ||
    routed.via !== "assigned" ||
    (routed.reach !== "pull" && routed.reach !== "dispatch")
  ) {
    return null;
  }
  const db = await getDb();
  const [agent] = await db
    .select({ name: users.name, hostUserId: users.hostUserId })
    .from(users)
    .where(eq(users.id, routed.agentUserId))
    .limit(1);
  return {
    agentUserId: routed.agentUserId,
    reach: routed.reach,
    name: agent?.name?.trim() || null,
    via: "assigned",
    computerUserId: agent?.hostUserId ?? null,
  };
}

/** What {@link resolveRunChoice} decided: who takes the run, and why. */
export interface ResolvedRunChoice {
  /** The agent it is handed to; `null` = the playbook's own executor. */
  handOff: RunHandOff | null;
  /** Recorded on the run (`playbook_runs.run_on`). */
  runOn: RunOn;
  /**
   * An agent-only run no rung could give to an agent: the agents the person
   * would choose among (empty = none can take it).
   */
  agentCandidates?: string[];
  /**
   * Synap AI named by the playbook's runner as a persona
   * (`{ synapAi: { persona } }`): the run's `agentType` when the caller gave
   * none.
   */
  persona?: string | null;
}

/**
 * What the run is about, for the run choice's last rungs: the session's
 * roster, its subject, its project, and the agent the person answered on it
 * ("Choose an agent"). A run not born yet passes what its session will carry.
 */
export interface RunWork {
  roster?: readonly string[];
  /** The session's space (else the run's `workspaceId`). */
  workspaceId?: string | null;
  subjectId?: string | null;
  projectId?: string | null;
  answeredAgentUserId?: string | null;
}

/** A live session's {@link RunWork}, as it stands. */
export function runWorkOfSession(session: {
  agentIds?: string[] | null;
  workspaceId?: string | null;
  subjectEntityId?: string | null;
  projectId?: string | null;
  metadata?: unknown;
}): RunWork {
  const params = (session.metadata as Record<string, unknown> | null)?.[
    RUN_PARAMS_METADATA_KEY
  ] as Record<string, unknown> | undefined;
  const answered = params?.agentUserId;
  return {
    roster: Array.isArray(session.agentIds) ? session.agentIds : [],
    workspaceId: session.workspaceId ?? null,
    subjectId: session.subjectEntityId ?? null,
    projectId: session.projectId ?? null,
    answeredAgentUserId:
      typeof answered === "string" && answered.trim() !== "" ? answered : null,
  };
}

/** The kind (profile row) of the run's subject, for the assignment rung. */
async function subjectProfileId(
  subjectId: string | null | undefined
): Promise<string | null> {
  if (!subjectId || !isLikelyUUID(subjectId)) return null;
  const db = await getDb();
  const [row] = await db
    .select({ profileId: entities.profileId })
    .from(entities)
    .where(eq(entities.id, subjectId))
    .limit(1);
  return row?.profileId ?? null;
}

/**
 * The run choice's last rungs for an agent-only run nothing above gave to an
 * agent: THE route (`agent-dispatch/route.ts`) for dispatch reach, over the
 * session's roster, then the agent assigned to what the run is about (its
 * playbook, its subject's kind, its project, its space), then the single
 * agent bound for dispatch, else the person chooses.
 */
async function routeRunAgent(p: {
  ownerId: string;
  playbookId: string;
  workspaceId: string | null;
  work?: RunWork;
}) {
  return route({
    ownerId: p.ownerId,
    accept: ["dispatch"],
    roster: p.work?.roster ?? [],
    targets: {
      playbook: p.playbookId,
      profile: await subjectProfileId(p.work?.subjectId),
      project: p.work?.projectId ?? null,
      workspace: p.workspaceId,
    },
    pool: "owned",
  });
}

/**
 * THE rule for who runs a playbook for a person (slice 5a, plan v2 66d229dc;
 * founder Q1: ask once, then remember; runner engine slice 2, spec 7111934d
 * §2.5 with the founder's flip of D1 via the lead, 9 Nov 2026: the playbook's
 * own runner beats the person's remembered choice). First match wins:
 *   1. named     this run's choice: `runOn: "synap_ai"`, or `handToAgentId`
 *                (an agent named for this run never falls through: refused
 *                by name, as {@link resolveRunHandOff} says);
 *   2. authored  the runner the playbook names (`playbooks.runner`, 0413),
 *                resolved by `resolveRunner`: the first of its choices that
 *                the route admits and that is awake, preferring one whose
 *                computer has every tool the playbook `requires`; the choices
 *                passed over are recorded (`runOn.runnerPassedOver`) on
 *                whatever rung takes the run;
 *   3. stored    the person's remembered choice for the playbook (the
 *                assignment edge, `readStoredRunChoice`): Synap AI, or an
 *                agent that is AWAKE now (`deriveAgentWake`, the roster's
 *                `wake`) and that the route admits;
 *   4. fallback  a remembered agent that cannot take it now: Synap AI runs it,
 *                when the playbook allows it (`executor` is not
 *                `external-agent`), and the run says which agent was passed
 *                over and why;
 *   5. default   nothing chosen (or a choice the playbook cannot use): the
 *                playbook's own executor. For an agent-only playbook, the
 *                agent the person answered on the session, else
 *                {@link routeRunAgent} (roster, assignment, single bound
 *                agent); nobody ⇒ no agent, with the candidates.
 * A playbook that only runs on agents (`external-agent`) never falls to Synap
 * AI: its remembered agent takes it awake or not, as an assignment did.
 * A playbook with no `runner` decides exactly as before rung 2 existed.
 * Read-only: the run door and the "who runs it" read (`playbooks.runChoice`)
 * ask it with the same inputs, so the preview is what the run does.
 */
export async function resolveRunChoice(
  input: Pick<
    RunPlaybookInput,
    "handToAgentId" | "agentUserId" | "userId" | "runOn"
  > & {
    playbook: Pick<Playbook, "id" | "executor"> &
      Partial<Pick<Playbook, "runner" | "requires">>;
    /** The run's space: a `need:` entry of `requires` names its bound provider. */
    workspaceId?: string | null;
    /** What the run is about, for the last rungs ({@link RunWork}). */
    work?: RunWork;
  }
): Promise<ResolvedRunChoice> {
  // A one-shot (`generate`) playbook is run by the pod itself: Synap AI.
  const executor =
    input.playbook.executor === "generate"
      ? ("is-agent" as const)
      : input.playbook.executor;
  const synapAiAllowed = executor !== "external-agent";
  const named = input.handToAgentId?.trim() || null;
  if (input.runOn === "synap_ai") {
    if (named) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Choose Synap AI or an agent for this run, not both (runOn and handToAgentId).",
      });
    }
    if (!synapAiAllowed) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This process runs only on an agent, so Synap AI cannot run it: choose one of your agents.",
      });
    }
    return {
      handOff: null,
      runOn: {
        executor: "is-agent",
        agentUserId: null,
        via: "named",
        passedOver: null,
      },
    };
  }
  if (named) {
    const handOff = await resolveRunHandOff({
      userId: input.userId,
      agentUserId: input.agentUserId,
      handToAgentId: named,
    });
    return {
      handOff,
      runOn: {
        executor: "external-agent",
        agentUserId: named,
        via: "named",
        passedOver: null,
        ...(handOff?.computerUserId
          ? { computerUserId: handOff.computerUserId }
          : {}),
      },
    };
  }

  // 2. The playbook's own runner.
  const { resolveRequiresNeeds } = await import("../needs/space-needs.js");
  const requires = await resolveRequiresNeeds(
    requiresOf(input.playbook),
    input.workspaceId
  );
  const authored =
    input.playbook.runner !== null && input.playbook.runner !== undefined
      ? await resolveRunner({
          ownerId: input.userId,
          runner: input.playbook.runner as PlaybookRunner,
          requires,
          synapAiAllowed,
        })
      : null;
  const runnerPassedOver =
    authored && authored.passedOver.length > 0 ? authored.passedOver : null;
  /** Every later rung still says which of the playbook's choices were passed over. */
  const decided = (r: ResolvedRunChoice): ResolvedRunChoice =>
    runnerPassedOver ? { ...r, runOn: { ...r.runOn, runnerPassedOver } } : r;
  if (authored?.chosen) {
    const c = authored.chosen;
    const report =
      Object.keys(c.requires).length > 0 ? { requires: c.requires } : {};
    if (c.kind === "synap_ai") {
      return decided({
        handOff: null,
        runOn: {
          executor: "is-agent",
          agentUserId: null,
          via: "authored",
          passedOver: null,
          ...report,
        },
        persona: c.persona,
      });
    }
    return decided({
      handOff: {
        agentUserId: c.agentUserId,
        reach: c.reach,
        name: c.name,
        via: "authored",
        computerUserId: c.computerUserId,
      },
      runOn: {
        executor: "external-agent",
        agentUserId: c.agentUserId,
        via: "authored",
        passedOver: null,
        ...(c.computerUserId ? { computerUserId: c.computerUserId } : {}),
        ...(c.preset ? { preset: c.preset } : {}),
        ...report,
      },
    });
  }

  const fallbackDefault: ResolvedRunChoice = decided({
    handOff: null,
    runOn: { executor, agentUserId: null, via: "default", passedOver: null },
  });
  /** Rung 5; for an agent-only run, its last rungs. */
  const byDefault = async (): Promise<ResolvedRunChoice> => {
    if (executor !== "external-agent") return fallbackDefault;
    const answered = input.work?.answeredAgentUserId?.trim() || null;
    if (answered) {
      return decided({
        handOff: null,
        runOn: {
          executor: "external-agent",
          agentUserId: answered,
          via: "named",
          passedOver: null,
        },
      });
    }
    const routed = await routeRunAgent({
      ownerId: input.userId,
      playbookId: input.playbook.id,
      workspaceId: input.work?.workspaceId ?? input.workspaceId ?? null,
      work: input.work,
    });
    if (routed.kind === "routed") {
      return decided({
        handOff: null,
        runOn: {
          executor: "external-agent",
          agentUserId: routed.agentUserId,
          via: "default",
          passedOver: null,
        },
      });
    }
    return {
      ...fallbackDefault,
      agentCandidates: routed.kind === "choose" ? routed.candidates : [],
    };
  };
  const stored = await readStoredRunChoice({
    ownerId: input.userId,
    playbookId: input.playbook.id,
  });
  if (stored?.executor === "is-agent") {
    // A remembered Synap AI on a playbook that only runs on agents is a
    // choice it cannot use: its own executor picks, as with none.
    return synapAiAllowed
      ? decided({
          handOff: null,
          runOn: {
            executor: "is-agent",
            agentUserId: null,
            via: "stored",
            passedOver: null,
          },
        })
      : byDefault();
  }

  // The remembered agent is read through THE route's assigned rung, as a run
  // that named nobody always was (`resolveAssignedRunHandOff`): it floors the
  // agent on the person, whoever wrote the edge. `stored` names it when the
  // route refuses it (paused, no longer theirs), so the run can say so.
  const handOff = await resolveAssignedRunHandOff(
    input.userId,
    input.playbook.id
  );
  const agentUserId =
    handOff?.agentUserId ??
    (stored?.executor === "external-agent" ? stored.agentUserId : null);
  if (!agentUserId) return byDefault();
  const storedRunOn = (h: RunHandOff): RunOn => ({
    executor: "external-agent",
    agentUserId: h.agentUserId,
    via: "stored",
    passedOver: null,
    ...(h.computerUserId ? { computerUserId: h.computerUserId } : {}),
  });
  if (!synapAiAllowed) {
    return handOff
      ? decided({ handOff, runOn: storedRunOn(handOff) })
      : byDefault();
  }
  // Presence: only an agent that is awake NOW takes it; anything else would
  // leave the run waiting for an agent nothing runs (slice 1's wake rule).
  const { readAgentsForHandoff } =
    await import("../agent-dispatch/agents-for-handoff.js");
  const row = (await readAgentsForHandoff(input.userId)).agents.find(
    (a) => a.agentUserId === agentUserId
  );
  if (handOff && row?.wake.state === "awake") {
    return decided({ handOff, runOn: storedRunOn(handOff) });
  }
  return decided({
    handOff: null,
    runOn: {
      executor,
      agentUserId: null,
      via: "fallback",
      passedOver: {
        agentUserId,
        name: row?.name ?? handOff?.name ?? null,
        why: !handOff ? "refused" : (row?.wake.why ?? "not_awake"),
      },
    },
  });
}

/**
 * Where a run is FILED. A track wins and names its own project (a mismatching
 * `projectId` is refused by `resolveTrackFiling`); a bare project must be one
 * the principal can see. Floored on the HUMAN (`input.userId`) — an agent's
 * run is filed on the person's behalf.
 */
async function resolveRunFiling(input: RunPlaybookInput): Promise<RunFiling> {
  const goalKeys = input.goalCriterionKeys ?? [];
  if (goalKeys.length > 0 && !input.trackId) pickGoalCriteria(null, goalKeys);
  if (input.trackId) {
    const { resolveTrackFiling } = await import("../tracks/tracks-service.js");
    const filed = await resolveTrackFiling({
      trackId: input.trackId,
      projectId: input.projectId ?? null,
      trackStage: input.trackStage ?? null,
      actor: { userId: input.userId },
    });
    return {
      projectId: filed.projectId,
      trackId: filed.trackId,
      trackStage: filed.trackStage,
      ...(goalKeys.length > 0
        ? { goalCriteria: pickGoalCriteria(filed.goal, goalKeys) }
        : {}),
    };
  }
  if (input.projectId) {
    const { loadVisibleProject } =
      await import("../projects/load-visible-project.js");
    const project = await loadVisibleProject(
      await getDb(),
      input.projectId,
      input.userId
    );
    if (!project) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `Project ${input.projectId} not found`,
      });
    }
    return { projectId: project.id, trackId: null, trackStage: null };
  }
  return { projectId: null, trackId: null, trackStage: null };
}

/**
 * D3 — the ONE unattended readiness rule. An unattended door (a scheduled run,
 * a propose-mode rule) has no caller to answer, so a playbook depending on
 * not-enabled skills files ONE enable request per pack on behalf of the owner
 * and returns the refusal sentence; `null` = ready. Both unattended doors call
 * this: `runPlaybook` (run mode) and {@link checkUnattendedPlaybookReadiness}
 * (propose mode, before a run proposal is filed that could only fail on
 * approval). Attended doors refuse up front instead (`playbooks.run`).
 */
export async function refuseUnattendedRunIfSkillsOff(input: {
  playbook: Pick<Playbook, "id" | "name" | "goalTemplate">;
  userId: string;
  workspaceId: string | null;
  agentUserId: string | null;
}): Promise<string | null> {
  const unenabled = await findUnenabledPlaybookSkills({
    playbook: input.playbook,
    userId: input.userId,
    workspaceId: input.workspaceId,
  });
  if (unenabled.length === 0) return null;
  const offers = await proposeCapabilityEnable({
    refused: unenabled,
    userId: input.userId,
    workspaceId: input.workspaceId,
    agentUserId: input.agentUserId,
  });
  const review = offers
    .filter((o) => o.status === "proposed")
    .map((o) => o.reviewUrl);
  const names = unenabled.map((s) => s.name).join(", ");
  return review.length > 0
    ? `Nothing ran: "${input.playbook.name}" uses skills that are not enabled yet (${names}). A request to enable them is waiting for the owner's review: ${review.join(" ")}`
    : `Nothing ran: "${input.playbook.name}" uses skills that are not enabled yet (${names}), and the request to enable them could not be filed. Enable them in Tools.`;
}

/**
 * The propose-mode rule's readiness gate (the `registerPlaybookReadinessGate`
 * slot, @synap/jobs): the same playbook resolution and runner choice as
 * {@link runPlaybook}, then the same unattended rule. Without it an
 * automation filed run proposals that could only fail on approval: skills
 * off, or no runner at all (an agent-only playbook no agent can take).
 */
export async function checkUnattendedPlaybookReadiness(input: {
  playbookId?: string;
  playbookName?: string;
  workspaceId: string | null;
  userId: string;
}): Promise<{ ready: true } | { ready: false; message: string }> {
  const playbook = await resolveRunnablePlaybook({
    playbookId: input.playbookId,
    playbookName: input.playbookName,
    workspaceId: input.workspaceId,
  });
  const nobody = await refuseRunNobodyCanTake({
    playbook,
    userId: input.userId,
    workspaceId: input.workspaceId,
  });
  if (nobody) return { ready: false, message: nobody };
  const message = await refuseUnattendedRunIfSkillsOff({
    playbook,
    userId: input.userId,
    workspaceId: input.workspaceId,
    agentUserId: null,
  });
  return message ? { ready: false, message } : { ready: true };
}

/**
 * The refusal of a run no runner can take, `null` when one can: the runner
 * choice ({@link resolveRunChoice}) left an agent-only playbook with no agent
 * and nobody to choose among.
 */
export async function refuseRunNobodyCanTake(input: {
  playbook: Playbook;
  userId: string;
  workspaceId: string | null;
}): Promise<string | null> {
  const { runOn, agentCandidates } = await resolveRunChoice({
    userId: input.userId,
    workspaceId: input.workspaceId,
    playbook: input.playbook,
  });
  if (agentCandidates === undefined || agentCandidates.length > 0) {
    return null;
  }
  const passed = (runOn.runnerPassedOver ?? [])
    .map((p) => passedOverLine(p))
    .join("; ");
  return `Nothing filed: "${input.playbook.name}" runs only on an agent, and none of your agents can take it${passed ? ` (${passed})` : ""}. Bind an agent to its provider in Settings, Agents.`;
}

/**
 * Run a playbook end-to-end. Caller MUST gate (checkPermissionOrPropose) first.
 *
 * Honors the playbook's `inputStrategy` (S9): `none` runs once; `static`/`query`
 * may fan one run per item (bounded); `rotating` advances a cursor and runs the
 * current item; `pinned` runs once for the caller subject, else the first
 * eligible pin, else one fallback row. A pinned playbook with nobody eligible
 * returns `skipped: "no-subject"` before any session exists. The PRIMARY
 * (first) run + session is returned for the stable single-result contract;
 * any additional fan-out runs execute as side effects.
 */
/**
 * What a one-shot (`generate`) run cannot be: handed to an agent, a trial of
 * draft rules (a trial renders on a session), or a per_moment worker batch
 * (one session over many things). Refused by name, before anything exists.
 */
function refuseOneShotRunShape(
  playbook: Pick<Playbook, "name">,
  input: RunPlaybookInput
): void {
  const refuse = (why: string) => {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${playbook.name}" runs as one draft the pod writes (executor generate), so ${why}`,
    });
  };
  if (input.handToAgentId?.trim()) {
    refuse("it cannot be handed to an agent: run it without handToAgentId.");
  }
  if (input.trial) refuse("it has no trial of draft rules yet.");
  if (input.goalCriterionKeys?.length) {
    refuse("no session carries goalCriterionKeys: leave them out.");
  }
  if (input.worker?.size === "per_moment") {
    refuse("it drafts for one record at a time, never a batch.");
  }
}

export async function runPlaybook(
  rawInput: RunPlaybookInput
): Promise<RunPlaybookResult> {
  let input = trialRunInput(rawInput);
  // Resolve the playbook — by id, else by NAME within this workspace (then a
  // pod-wide NULL-workspace playbook), with the cross-workspace visibility guard.
  // The ONE door (playbook-lifecycle.ts): the appointment materializer resolves
  // through the same function, so the by-name fallback and the write-side IDOR
  // floor exist once, not once per scheduled door.
  const live = await resolveRunnablePlaybook({
    playbookId: input.playbookId,
    playbookName: input.playbookName,
    workspaceId: input.workspaceId,
  });
  // A step that IS this playbook runs the version it is pinned at: the run,
  // its snapshot and its session follow that kept definition, never the live
  // row (spec 7111934d §3.2).
  const pinned =
    input.pinnedVersion !== undefined
      ? await playbookAtVersion(await getDb(), live, input.pinnedVersion)
      : live;
  // A child run of a `forEach` step runs that one step.
  const playbook = input.stageOnly
    ? scopePlaybookToStage(pinned, input.stageOnly)
    : pinned;

  // FILING — the project/track this run lands in, resolved ONCE for every
  // fan-out item. Before any session, channel or run row exists, so a bad
  // handle refuses cleanly instead of leaving a half-filed run.
  const filing = await resolveRunFiling(input);

  // A ONE-SHOT playbook (`executor: "generate"`) is one model call the pod
  // makes, filed as a proposal: no agent takes it, no session holds it. What
  // needs a session or an agent is refused here, before anything exists.
  const oneShot = playbook.executor === "generate";
  if (oneShot) refuseOneShotRunShape(playbook, input);

  // RUN CHOICE — who does this run, resolved ONCE for every fan-out item,
  // before anything exists (an unknown / paused / foreign agent named for it
  // refuses the run; a remembered agent that is not awake falls to Synap AI).
  // A one-shot run is always the pod's own call (Synap AI): a remembered
  // agent, or a runner the playbook names, does not apply to it.
  const choice = oneShot
    ? {
        handOff: null,
        runOn: {
          executor: "is-agent" as const,
          agentUserId: null,
          via: input.runOn ? ("named" as const) : ("default" as const),
          passedOver: null,
        },
        persona: null,
      }
    : await resolveRunChoice({
        userId: input.userId,
        workspaceId: input.workspaceId,
        agentUserId: input.agentUserId,
        handToAgentId: input.handToAgentId,
        runOn: input.runOn,
        playbook,
        work: {
          roster: startRosterOf(input) ?? [],
          subjectId: input.subjectId ?? null,
          projectId: filing.projectId ?? null,
        },
      });
  let { handOff, runOn } = choice;
  // The playbook's runner named a Synap AI persona: it answers this run,
  // unless the caller named one.
  if (choice.persona && !input.agentType) {
    input = { ...input, agentType: choice.persona };
  }

  // D3 — an UNATTENDED run (the scheduled path) has no caller to answer, so a
  // playbook depending on not-enabled skills files ONE enable request per pack
  // on behalf of the owner and FAILS the step with that reason, before any
  // session, channel, run row or input-cursor advance exists.
  if (input.unenabledSkillPreflight) {
    const refusal = await refuseUnattendedRunIfSkillsOff({
      playbook,
      userId: input.userId,
      workspaceId: input.workspaceId,
      agentUserId: input.agentUserId ?? null,
    });
    if (refusal) throw new Error(refusal);
  }

  // TOOLS — a run on the pod's AI whose tools lack what a step declares
  // never starts (founder, 10 Nov 2026), before any session or run row.
  await refuseRunMissingTools({
    playbook,
    workspaceId: input.workspaceId,
    userId: input.userId,
    handedToAgent: handOff !== null,
    executor: runOn.executor,
  });

  // STAGE WORKER: decide whether this fire starts anything, before any
  // session exists. A per_moment worker runs ONE session over its set and
  // returns here — it never fans out, pins, or binds a subject.
  if (input.worker) {
    const skipped = await gateWorkerRun(input, input.worker, {
      statusProperty: readPlaybookProcess(playbook.subjectProfile)
        .statusProperty,
    });
    if (skipped) return { run: null, session: null, skipped };
    if (input.worker.size === "per_moment") {
      return withHandedTo(
        await runWorkerBatch(
          playbook,
          input,
          input.worker,
          filing,
          handOff,
          runOn
        ),
        handOff
      );
    }
    if (!input.subjectId && isScheduleActivatorKey(input.worker.key)) {
      return runWorkerEach(playbook, input, input.worker, filing);
    }
  }

  // Pinned subject, BEFORE any session and before a rotating cursor could
  // advance (a pinned playbook has no cursor). Caller subject wins. The
  // resolved id is written onto the run input so idempotentBySubject can
  // see it — the automation path always sets that flag.
  let runInput: RunPlaybookInput = input;
  const strategy = readInputStrategy(playbook.inputStrategy);
  if (strategy.kind === "pinned") {
    const chosen = await choosePinnedSubject(playbook, input, strategy);
    if (chosen.outcome === "skip") {
      return { run: null, session: null, skipped: "no-subject" };
    }
    runInput = {
      ...input,
      subjectId: chosen.subjectId,
      params: fillSoleRequiredEntityParam(
        (input.params ?? {}) as Record<string, unknown>,
        playbook.params,
        chosen.subjectId
      ),
    };
    // An agent-only run's last rungs read the subject's kind: ask them
    // again with the subject the pin chose.
    if (
      !handOff &&
      runOn.executor === "external-agent" &&
      runOn.via === "default" &&
      chosen.subjectId !== input.subjectId
    ) {
      ({ handOff, runOn } = await resolveRunChoice({
        userId: input.userId,
        workspaceId: input.workspaceId,
        agentUserId: input.agentUserId,
        playbook,
        work: {
          roster: startRosterOf(input) ?? [],
          subjectId: chosen.subjectId,
          projectId: filing.projectId ?? null,
        },
      }));
    }
  }

  // The subject must be the kind the playbook runs on: checked after the
  // subject is resolved, before any session is minted.
  await assertRunSubjectMatchesPlaybook({
    subjectId: runInput.subjectId,
    subjectProfile: playbook.subjectProfile,
    userId: input.userId,
    workspaceId: input.workspaceId,
  });

  // ONE LIVE RUN PER OBJECT: the person's live run of this playbook on the
  // subject comes back instead of a second one — before a rotating cursor
  // advances and before anything is written. The index (0427) is the floor
  // under this read: see `executeSingleRun`.
  const oneLive =
    runInput.oneLivePerSubject === true &&
    !oneShot &&
    !input.trial &&
    typeof runInput.subjectId === "string" &&
    runInput.subjectId !== "";
  runInput = { ...runInput, oneLivePerSubject: oneLive };
  if (oneLive) {
    const live = await findLiveRunOfSubject({
      playbookId: playbook.id,
      subjectId: runInput.subjectId!,
      userId: input.userId,
    });
    if (live) return alreadyRunningResult(live);
  }

  // A run that names no goal, when ONE goal's own check names its playbook.
  // Not a part of another run (its parent's filing is its own), a trial or a
  // one-shot. Decided here, past the worker's set: a set is listed under the
  // project the caller named, never narrowed by this.
  let goalChoice =
    filing.trackId || oneShot || input.trial || input.stageOf || input.stageOnly
      ? null
      : await goalForRun({
          playbook,
          userId: input.userId,
          projectId: filing.projectId,
          subjectId: runInput.subjectId ?? null,
        });
  let placed = filing;
  if (goalChoice?.status === "filed") {
    try {
      placed = await resolveRunFiling({
        ...input,
        projectId: goalChoice.goal.projectId,
        trackId: goalChoice.goal.trackId,
        trackStage: undefined,
        goalCriterionKeys: goalChoice.goal.criterionKeys,
      });
    } catch (err) {
      // The goal ended or changed since it was read: the run goes on, in none.
      logger.warn({ err, playbookId: playbook.id }, "goal of the run refused");
      goalChoice = await goalRefusedRun(goalChoice.goal, input.userId);
    }
  }
  /** A session this call started: its filing recorded and said. */
  const told = async (result: RunPlaybookResult): Promise<RunPlaybookResult> =>
    goalChoice &&
    result.session &&
    !result.reused &&
    !result.alreadyRunning &&
    !result.generated
      ? {
          ...(result as PlaybookRunStarted),
          goalFiling: await recordRunGoalFiling({
            choice: goalChoice,
            session: result.session,
            projectIdBefore: filing.projectId,
            userId: input.userId,
            agentUserId: input.agentUserId ?? null,
          }),
        }
      : result;

  // S9: resolve the input strategy into per-run param payloads. The first item
  // is the primary (returned) run; the rest fan out as side effects.
  const { items: runItems, advanceCursor } = await resolveInputItems(
    playbook,
    (runInput.params ?? {}) as Record<string, unknown>
  );

  // A rotating cursor advances for every run that counts, a failed one
  // included (as before), but never for a click that lost the race to a live
  // run: that click started nothing, so moving the cursor would skip an item.
  let primary: RunPlaybookResult;
  try {
    primary = await executeSingleRun(
      playbook,
      runInput,
      runItems[0] ?? {},
      placed,
      undefined,
      handOff,
      runOn
    );
  } catch (err) {
    if (!lostOneLiveRunRace(err)) await advanceCursor();
    throw err;
  }
  // Lost the race to a concurrent start: that run is the answer, and its own
  // call fans out the other items.
  if (primary.alreadyRunning) return primary;
  await advanceCursor();
  primary = await told(primary);

  // Fan-out: additional items each get their own session/channel/run. Failures
  // are logged but never abort the primary result. A trial is ONE run. Only
  // the primary run holds the object's live slot: the items are parts of the
  // same click, never a second run of it.
  for (let i = 1; !input.trial && i < runItems.length; i++) {
    try {
      await told(
        await executeSingleRun(
          playbook,
          { ...runInput, oneLivePerSubject: false },
          runItems[i],
          placed,
          undefined,
          handOff,
          runOn
        )
      );
    } catch (err) {
      logger.error(
        { err, playbookId: playbook.id, itemIndex: i },
        "Input-strategy fan-out run failed (non-fatal)"
      );
    }
  }

  return withHandedTo(primary, handOff);
}

/**
 * The run reply's sentence for its hand-off ("" when none), so a run that went
 * to an assigned agent never reads as started by the playbook's own executor.
 */
export function handedToLine(h: RunHandedTo | undefined): string {
  if (!h) return "";
  const who = h.name ?? `agent ${h.agentUserId}`;
  return h.via === "assigned"
    ? ` It is handed to ${who}, the agent assigned to this playbook.`
    : h.via === "authored"
      ? ` It is handed to ${who}, the runner this playbook names.`
      : ` It is handed to ${who}.`;
}

/** The result of a run that did not start because one is live (`oneLivePerSubject`). */
function alreadyRunningResult(
  live: LiveRunOfSubject
): PlaybookRunAlreadyRunning {
  return {
    run: live.run,
    session: live.session,
    alreadyRunning: { reason: live.reason },
  };
}

/** Names the hand-off on a run that started or was held with it. */
function withHandedTo(
  result: RunPlaybookResult,
  handOff: RunHandOff | null
): RunPlaybookResult {
  if (!handOff || !result.session || result.reused || result.alreadyRunning)
    return result;
  return {
    ...result,
    handedTo: {
      agentUserId: handOff.agentUserId,
      name: handOff.name,
      via: handOff.via,
    },
  };
}

/**
 * A trial's run input, checked: a person's act on Synap AI only, one run
 * (`RunPlaybookInput.trial`). Anything else passes through unchanged.
 */
function trialRunInput(input: RunPlaybookInput): RunPlaybookInput {
  if (!input.trial) return input;
  const refused = input.agentUserId
    ? "only a person can try a draft rule, not an agent"
    : input.handToAgentId
      ? "a trial runs on Synap AI, so it cannot be handed to an agent"
      : input.idempotentBySubject || input.worker
        ? "a trial is started by a person, never by a schedule or a worker"
        : null;
  if (refused) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Not a trial run: ${refused}.`,
    });
  }
  return { ...input, runOn: "synap_ai" };
}

/** The roster a run's session is born with: the agent that started it first. */
function startRosterOf(
  input: Pick<RunPlaybookInput, "agentUserId" | "agentIds">
): string[] | undefined {
  return input.agentUserId
    ? [
        input.agentUserId,
        ...(input.agentIds ?? []).filter((id) => id !== input.agentUserId),
      ]
    : input.agentIds;
}

/** Set on a session that another door starts, or that waits for a person. */
const NOT_THIS_START_KEYS = [
  HELD_RUN_META_KEY,
  SESSION_STARTED_BY_AGENT_KEY,
  STAGE_OF_METADATA_KEY,
  "trial",
] as const;

/** `metadata.origin` of the room {@link executeSingleRun} opens. */
const RUN_ROOM_ORIGIN = "playbook-run";

/**
 * How long a start may be finished by the next one: a little over what a
 * rule's job keeps trying (`REACTIONS_RETRY`, at most 85 minutes). An older
 * one was abandoned, and running it now would surprise its owner.
 */
const FINISH_START_WITHIN_MS = 2 * 60 * 60 * 1000;

/**
 * Did the start of this live session die before its run existed? A run in
 * progress has its ledger row, and only {@link executeSingleRun} opens a
 * session before that row: it has no room yet, or the run's own room. A
 * session another door opened without a run (an approved start, an
 * appointment) is worked as it is, never started here.
 */
async function startNeverFinished(session: FocusSession): Promise<boolean> {
  if (session.status !== "active" || session.origin !== "playbook")
    return false;
  const age = Date.now() - new Date(session.createdAt).getTime();
  if (age > FINISH_START_WITHIN_MS) return false;
  const metadata = (session.metadata ?? {}) as Record<string, unknown>;
  if (NOT_THIS_START_KEYS.some((key) => metadata[key] != null)) return false;
  const db = await getDb();
  const [run] = await db
    .select({ id: playbookRuns.id })
    .from(playbookRuns)
    .where(eq(playbookRuns.sessionId, session.id))
    .limit(1);
  if (run) return false;
  if (!session.channelId) return true;
  const [room] = await db
    .select({ metadata: channels.metadata })
    .from(channels)
    .where(eq(channels.id, session.channelId))
    .limit(1);
  return (
    (room?.metadata as Record<string, unknown> | null | undefined)?.origin ===
    RUN_ROOM_ORIGIN
  );
}

/**
 * Execute ONE playbook run for a single resolved param payload: instantiate a
 * session, create the run channel, record the run ledger row, and dispatch to
 * the executor. Extracted so the input-strategy fan-out reuses identical logic.
 */
async function executeSingleRun(
  playbook: Playbook,
  input: RunPlaybookInput,
  params: Record<string, unknown>,
  filing: RunFiling,
  batch?: WorkerBatch,
  handOff?: RunHandOff | null,
  runOn?: RunOn | null
): Promise<RunPlaybookResult> {
  const db = await getDb();
  // The run's param fill, read ONCE (the goal override's values at both
  // places below, and the room line's `announceRunInputs`), and only when one
  // of them needs it.
  let runFillMemo: Promise<RunParamFill> | undefined;
  const runFill = (): Promise<RunParamFill> =>
    (runFillMemo ??= fillRunParams({
      declared: readPlaybookParams(playbook.params),
      supplied: params,
      subjectId: input.subjectId,
      userId: input.userId,
      workspaceId: input.workspaceId,
      database: db,
    }));
  // The owning principal is ALWAYS the person. An agent-started run used to be
  // owned by the agent user, and session reads are owner-only, so the person
  // could not see it at all and the agent key (which reads as its person)
  // could not read it either (live 2026-10-20: `sessionPrivate: true`). The
  // agent that started it is the first on the roster — the starter every
  // surface names (`attachSessionParticipants`) — and the run waits as a draft.
  const actorId = input.userId;
  // An agent's run waits as the person's draft (B6) unless the person allowed
  // this playbook beforehand and the run stays what they allowed.
  const preApproval = input.agentUserId
    ? await decidePreApprovedRun({
        db,
        playbook,
        preApprovedByRuleId: input.preApprovedByRuleId,
        handedOff: !!handOff,
        userId: input.userId,
        ...(input.safeRun ? { safeRun: true } : {}),
      })
    : null;
  const startedByAgent = !!input.agentUserId;
  // Starts at once: on the person's rule (`ruleId`) or as a safe run (null).
  const startsAtOnce = preApproval?.runs === true;
  const preApprovedRuleId =
    preApproval?.runs === true ? preApproval.ruleId : null;
  const startRoster = startRosterOf(input);
  // A handed run's roster carries the agent it is handed to, from birth.
  const rosterAgentIds = handOff
    ? [...new Set([...(startRoster ?? []), handOff.agentUserId])]
    : startRoster;

  // ONE-SHOT: no session, no room, no agent turn. One model call through
  // `ai.generate`, the result filed as a proposal on the subject, one run row
  // with the call's record (`generate-run.ts`). Its own idempotency: an
  // earlier run's still-pending proposal on the subject.
  if (playbook.executor === "generate") {
    const goalOverride =
      (input.goalResolver
        ? input.goalResolver(
            input.goalTemplateOverride ?? playbook.goalTemplate
          )
        : undefined) ??
      (input.goalTemplateOverride
        ? resolveGoal(
            input.goalTemplateOverride,
            withDeclaredDefaults(playbook, await runFill()),
            playbook.id
          )
        : undefined);
    if (input.idempotentBySubject && input.subjectId) {
      const cooling = await latestRunFailedWithinCooldown(
        playbook.id,
        input.subjectId
      );
      if (cooling) {
        return {
          run: null,
          session: null,
          skipped: AUTOMATION_SKIP_REASONS.coolingDown,
        };
      }
    }
    // Loaded here, not at module load: the one-shot path reads documents
    // and the model door, which no other run needs.
    const { executeGenerateRun } = await import("./generate-run.js");
    const done = await executeGenerateRun({
      playbook,
      workspaceId: input.workspaceId,
      userId: input.userId,
      subjectId: input.subjectId ?? null,
      params,
      runOn: runOn ?? null,
      ...(input.idempotentBySubject ? { idempotentBySubject: true } : {}),
      ...(goalOverride !== undefined ? { goalOverride } : {}),
    });
    return {
      run: done.run,
      session: null,
      generated: done.generated,
      ...(done.reused ? { reused: true as const } : {}),
    };
  }

  // 0. Idempotency by subject — if a NON-TERMINAL session for this playbook +
  // subject already exists, REUSE it rather than starting a duplicate. This makes
  // a playbook_run safe on a schedule (e.g. a daily client-sync that ensures every
  // client has a session): start-if-missing, no-op-if-present. Reuse spans every
  // in-flight state (see IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES) so a stuck
  // subject the reaper aged active→'stale' is not re-dispatched daily. Opt-in:
  // the AUTOMATION path's flag, with its failed-run cooldown below. A person's
  // run never comes here — its reuse is `oneLivePerSubject` (one live run per
  // object, per person, no cooldown), answered in `runPlaybook` before any
  // item resolves and floored by the 0427 index at the insert below.
  // A session whose start just died before its run existed is not a run in
  // flight: this start finishes it, on that same session.
  let unfinished: FocusSession | null = null;
  if (input.idempotentBySubject && input.subjectId) {
    const existing = (await db.query.focusSessions.findFirst({
      where: and(
        eq(focusSessions.playbookId, playbook.id),
        eq(focusSessions.subjectEntityId, input.subjectId),
        // The OWNER's run only (the session's owner is always the person the
        // run is for, `actorId` below). Without it, an automation of one
        // member of a shared space was answered with ANOTHER member's private
        // session of a pod-wide playbook on the same record: its id and room
        // landed in the automation's step output, and the owner's run never
        // started. The same key as a person's one live run per object.
        eq(focusSessions.userId, input.userId),
        // Reuse any IN-FLIGHT session (active/paused/stale/forming), not just
        // 'active': a stuck subject whose session the focus-session reaper aged
        // active→'stale' must NOT re-spawn a fresh run on the next daily cron.
        // Once the playbook-run reaper force-fails the run and closes the
        // session (→ closed|failed|cancelled), a new run is allowed again. A
        // `scheduled` appointment is never reused: it has executed nothing, so
        // it must not stand in for a run.
        notInArray(focusSessions.status, [
          ...IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES,
        ])
      ),
      orderBy: [desc(focusSessions.startedAt)],
    })) as FocusSession | undefined;
    if (existing) {
      if (!(await startNeverFinished(existing)))
        return { run: null, session: existing, reused: true };
      unfinished = existing;
    }

    // COOLDOWN — nothing in flight, but the subject's LATEST run of this
    // playbook failed recently: do not start another one yet. Without this a
    // subject whose run the reaper failed at 24h was re-dispatched on the very
    // next cron, every day, failing the same way each time.
    const cooling = unfinished
      ? null
      : await latestRunFailedWithinCooldown(playbook.id, input.subjectId);
    if (cooling) {
      logger.info(
        {
          playbookId: playbook.id,
          subjectId: input.subjectId,
          failedRunId: cooling.runId,
          cooldownHours: AI_DISPATCH_GUARDRAILS.failedSubjectCooldownHours,
        },
        "Subject is cooling down after a failed run — not starting another"
      );
      return {
        run: null,
        session: null,
        skipped: AUTOMATION_SKIP_REASONS.coolingDown,
      };
    }
  }

  // Propose-only governance (derived from the playbook) + the automation chain
  // context are stamped onto the session at creation. The write-side gate reads
  // governance.forceProposeWrites (→ every agent write becomes a proposal); the
  // trigger matcher reads automationChainContext (F2 depth floor).
  // A per_moment batch whose worker proposes makes EVERY agent write in it a
  // proposal: the batch card is the session's pending proposals.
  const forceProposeWrites = deriveRunForceProposeWrites({
    playbookMetadata: playbook.metadata,
    batchProposeWrites: batch?.proposeWrites,
    automationAsksFirst: input.forceProposeWrites,
    // A run started from a session that asks first asks first too: its
    // parent, or the session the starting agent's request belongs to.
    bornUnderAsksFirst: await bornAsksFirst({
      parentSessionId: input.parentSessionId,
      agentUserId: input.agentUserId,
    }),
  });
  const sessionMetadata = {
    ...buildRunSessionMetadata({
      chainContext: input.chainContext,
      forceProposeWrites,
    }),
    // The agent that started the run (orient's `handedToYou` leaves it out),
    // unless the run is handed to that same agent: then it is work handed to
    // it, which its worker must see.
    ...startedByAgentPatch(
      handOff?.agentUserId === input.agentUserId ? null : input.agentUserId
    ),
    // The role the agent it is handed to wears for it (`handedRole`): only an
    // agent the caller NAMED, in the role the caller named.
    ...(handOff?.via === "named"
      ? handedRolePatch([handOff.agentUserId], input.handRole)
      : {}),
    // A trial (the rule lab): the drafts it renders, and the stamp every
    // write door refuses a write on.
    ...(input.trial ? trialSessionMetadata(input.trial) : {}),
    // Pre-approved: the person's rule is the acceptance, so the agent's run is
    // born accepted (`triage.ts` receipt) and names the rule that let it start.
    // A safe run (no rule) is born accepted too, and says so (`via`).
    ...(startsAtOnce
      ? {
          triage: {
            acceptedAt: new Date().toISOString(),
            acceptedBy: input.userId,
            ...(preApprovedRuleId
              ? { preApprovedByRuleId: preApprovedRuleId }
              : { via: "safe_run" }),
          },
        }
      : preApproval && !preApproval.runs && preApproval.reason
        ? // Held although the person allowed it (or an earlier version):
          // the draft says why (`projectTriage` → `triage.heldBecause`).
          { triage: { heldBecause: preApproval.reason } }
        : {}),
    // The step of another run this run works (a stage that `uses` it).
    ...(input.stageOf ? { [STAGE_OF_METADATA_KEY]: input.stageOf } : {}),
    // `profileSlug` = the lifecycle the worker follows: process-sync settles
    // a target only on a move of THAT lifecycle (`listOpenWorkerTargetSessions`).
    ...(input.worker
      ? {
          worker: {
            key: input.worker.key,
            size: input.worker.size,
            profileSlug: input.worker.profileSlug,
          },
        }
      : {}),
  };

  // 1. Instantiate the runtime session (no channel yet — wired below). The goal
  // is resolved by the caller's resolver when provided (scheduled path resolves
  // against the automation StepContext), else substituted against `params`.
  // A person's run (`oneLivePerSubject`) is born holding the object's live
  // slot; the session insert is the run's first write, so a start that loses
  // the race on the 0427 index has written nothing and answers with the run
  // that won.
  const oneLive = input.oneLivePerSubject === true && !!input.subjectId;
  let needsYou: OwedEvent | null = null;
  if (unfinished) {
    logger.warn(
      { sessionId: unfinished.id, playbookId: playbook.id },
      "a start died before its run existed: finished on the same session"
    );
    await finishSessionBirth(unfinished, {
      userId: actorId,
      agentUserId: input.agentUserId ?? null,
    });
  }
  const born = unfinished
    ? { created: unfinished }
    : await instantiateSession({
        ...(oneLive ? { oneLivePerSubject: true } : {}),
        playbookId: playbook.id,
        // The session's stages and slots come from the pinned version too.
        ...(input.pinnedVersion !== undefined
          ? { pinnedVersion: input.pinnedVersion }
          : {}),
        ...(input.stageOnly ? { stageOnly: input.stageOnly } : {}),
        ...(input.ownTitle ? { ownTitle: input.ownTitle } : {}),
        workspaceId: input.workspaceId,
        userId: actorId,
        // The birth stage's subject move is governed as the agent that ran it.
        agentUserId: input.agentUserId ?? null,
        params,
        ...(input.onMissingRequired
          ? { onMissingRequired: input.onMissingRequired }
          : {}),
        agentIds: rosterAgentIds,
        // A run an agent started on its own is a DRAFT until the person accepts it
        // (`triage.ts`: origin agent, no acceptance receipt). Still a `run` by kind
        // (`playbookId` is set); accepted, it joins the person's work.
        ...(startedByAgent ? { origin: "agent" as const } : {}),
        subjectId: input.subjectId ?? null,
        projectId: filing.projectId,
        trackId: filing.trackId,
        trackStage: filing.trackStage,
        // The goal's criteria it named join the playbook's own, which win a key.
        ...(filing.goalCriteria
          ? {
              criteria: mergeCriteria(
                filing.goalCriteria,
                collectPlaybookCriteria(playbook)
              ),
            }
          : {}),
        // Two grammars, one resolution. `goalResolver` handles {{mustache}} against
        // the caller's own context; when it declines (a pure `@{arg:}` template) the
        // caller's override template is substituted here with `resolveGoal` — the
        // same function `instantiateSession` would otherwise apply to the
        // PLAYBOOK's template, which is what would have dropped the override.
        // No override + no resolver ⇒ undefined, i.e. every pre-existing caller is
        // byte-identical.
        goalOverride:
          (input.goalResolver
            ? input.goalResolver(
                input.goalTemplateOverride ?? playbook.goalTemplate
              )
            : undefined) ??
          (input.goalTemplateOverride
            ? resolveGoal(
                input.goalTemplateOverride,
                withDeclaredDefaults(playbook, await runFill()),
                playbook.id
              )
            : undefined),
        metadata: sessionMetadata,
        // A run born owing the person something (a playbook step declared
        // `owner: "human"`, an unanswered required param on the `owe` path) tells
        // them when nobody is in front of it: an agent started it, or a HEADLESS
        // door did (`owe` is declared exactly for those, see
        // `RunPlaybookInput.onMissingRequired`). The PERSON is the recipient.
        owe: async (tx, row) => {
          needsYou = await oweSessionNeedsYou(tx, {
            sessionId: row.id,
            byAgent: !!input.agentUserId || input.onMissingRequired === "owe",
            agentUserId: input.agentUserId,
            recipientUserId: input.userId,
            reason: { kind: "slots", before: [], after: row.expectedOutputs },
          });
        },
      }).then(
        (created) => ({ created }),
        async (err: unknown) => {
          if (
            oneLive &&
            uniqueViolationConstraint(err) === ONE_LIVE_RUN_INDEX
          ) {
            const live = await findLiveRunOfSubject({
              playbookId: playbook.id,
              subjectId: input.subjectId!,
              userId: input.userId,
            });
            if (live) return { live };
            // The run that won ended between its insert and this read: the
            // object is free again, and the person's next click starts a run.
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Another run of this playbook on this record was starting at the same moment. Run it again.",
              cause: err,
            });
          }
          throw err;
        }
      );
  if ("live" in born) return alreadyRunningResult(born.live);
  const session = born.created;

  // The batch's TARGETS, born with the session (before any agent can act on
  // them): one `session --targets--> entity` edge per thing, no result yet,
  // through THE writer every door that declares targets uses.
  if (session && batch && batch.targetIds.length > 0) {
    await writeSessionTargets({
      sessionId: session.id,
      workspaceId: input.workspaceId,
      entityIds: batch.targetIds,
    });
  }

  await dispatchNeedsYou(needsYou);

  // Lineage: the session this run was started FROM. AFTER the row exists and
  // outside any transaction — a bad parent handle must never cost the run. The
  // owner floor is the HUMAN principal (`input.userId`) — the run's owner too
  // since B6 (2026-10-21), and the owner of the session the agent was working
  // in.
  let parentLink: PlaybookRunStarted["parentLink"];
  if (input.parentSessionId && session) {
    try {
      const spawn = await recordSessionSpawn({
        childSessionId: session.id,
        parentSessionId: input.parentSessionId,
        userId: input.userId,
        workspaceId: session.workspaceId,
        ...(input.suspendedIntent
          ? { suspendedIntent: input.suspendedIntent }
          : {}),
      });
      parentLink = spawn.linked
        ? {
            status: "linked",
            parentSessionId: input.parentSessionId,
            ...(input.suspendedIntent
              ? { suspendedIntentRecorded: spawn.suspendedIntentRecorded }
              : {}),
          }
        : {
            status: "failed",
            parentSessionId: input.parentSessionId,
            reason: spawn.reason,
          };
      // A detour blocks the parent on this run's session — the same write door
      // `createFocusSession` uses; a failure never costs the run.
      if (parentLink.status === "linked" && input.suspendedIntent?.trim()) {
        try {
          const [report] = await addCreateTimeBlockers({
            sessionId: input.parentSessionId,
            blockerSessionIds: [session.id],
            userId: input.userId,
          });
          parentLink = { ...parentLink, blocksParent: report ?? null };
        } catch (blockErr) {
          logger.warn(
            { err: blockErr, sessionId: session.id },
            "detour blocked_by edge failed — run and spawned_from kept"
          );
        }
      }
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id, parentSessionId: input.parentSessionId },
        "recordSessionSpawn failed — run kept, spawned_from edge not written"
      );
      parentLink = {
        status: "failed",
        parentSessionId: input.parentSessionId,
        reason: "error",
      };
    }
  }

  // 2. Create the run channel per channelSpec, OR reuse an existing channel when
  // the caller specifies targetChannelId (e.g. to route output to a client entity's
  // team channel instead of a throwaway playbook channel).
  // TODO(P3): full channelSpec member wiring (channel_members rows + per-member
  // caps from spec.members) — for now we create the channel and seed agentIds
  // onto the session; explicit member rows are a follow-up.
  // One transaction, under the session's lock: the room, its members and the
  // session's pointer to it exist together or not at all, and two starts of
  // one session share one room.
  const channel = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ channelId: focusSessions.channelId })
      .from(focusSessions)
      .where(eq(focusSessions.id, session.id))
      .for("update");
    // 3. Wire focus_sessions.channelId = the run's channel.
    const wire = (channelId: string) =>
      tx
        .update(focusSessions)
        .set({ channelId })
        .where(eq(focusSessions.id, session.id));

    const roomId = locked?.channelId ?? input.targetChannelId;
    if (roomId) {
      const existing = await tx.query.channels.findFirst({
        where: eq(channels.id, roomId),
      });
      if (!existing) {
        throw new Error(
          `channel ${roomId} not found — cannot run playbook against a non-existent channel`
        );
      }
      if (!locked?.channelId) await wire(existing.id);
      return existing;
    }
    const spec = (playbook.channelSpec ?? {}) as ChannelSpec;
    const channelType = channelTypeFromSpec(spec);
    const [created] = await tx
      .insert(channels)
      .values({
        userId: actorId,
        workspaceId: input.workspaceId,
        channelType,
        scope: ChannelScope.WORKSPACE,
        status: ChannelStatus.ACTIVE,
        title: playbook.name,
        contextObjectType: "playbook",
        contextObjectId: playbook.id,
        metadata: { origin: RUN_ROOM_ORIGIN, playbookId: playbook.id },
      })
      .returning();
    // A multiplayer run room (spec GROUP / AGENT_COLLAB) routes @mentions
    // against its roster, so the run's owner and staffed agents are enrolled —
    // otherwise no agent on the run could ever be summoned in its own room.
    // Spec-declared `members` + per-member caps remain the TODO above.
    if (
      channelType === ChannelType.GROUP ||
      channelType === ChannelType.AGENT_COLLAB
    ) {
      await enrollRoomMember(tx, {
        channelId: created.id,
        userId: actorId,
        memberType: ChannelMemberKind.HUMAN,
        role: ChannelMemberRole.OWNER,
        addedBy: actorId,
      });
      for (const agentId of new Set(rosterAgentIds ?? [])) {
        if (!agentId || agentId === actorId) continue;
        await enrollRoomMember(tx, {
          channelId: created.id,
          userId: agentId,
          memberType: ChannelMemberKind.AI_AGENT,
          addedBy: actorId,
        });
      }
    }
    await wire(created.id);
    return created;
  });

  // B6 (founder default, FB1020 wave-2 fix round): a run an agent started
  // on its own does NOT execute until the person accepts the draft. No run row
  // exists and nothing is dispatched yet: what to dispatch is HELD on the
  // session (`metadata.heldRun`, server-owned), and the ONE acceptance door
  // (`acceptFromTriage`) starts it through {@link startHeldRun}. Discarding
  // the draft cancels the session, so a held run never runs.
  if (startedByAgent && !startsAtOnce) {
    const held: HeldRun = {
      params,
      agentType: input.agentType ?? null,
      // The hand-off rides with the hold: accepting the draft must start the
      // run the agent asked for, never fall back to the playbook's executor.
      ...(handOff ? { handToAgentId: handOff.agentUserId } : {}),
      // A run asked for Synap AI stays on Synap AI when it is accepted.
      ...(input.runOn ? { runOn: input.runOn } : {}),
      ...(input.stageRunners ? { stageRunners: input.stageRunners } : {}),
      heldAt: new Date().toISOString(),
    };
    const [heldSession] = await db
      .update(focusSessions)
      .set({ metadata: mergeSessionMetadata({ [HELD_RUN_META_KEY]: held }) })
      .where(eq(focusSessions.id, session.id))
      .returning();
    return {
      run: null,
      session: heldSession as FocusSession,
      held: true,
      ...(preApproval && !preApproval.runs && preApproval.reason
        ? { heldBecause: preApproval.reason }
        : {}),
      ...(parentLink ? { parentLink } : {}),
    };
  }

  // The inputs it started with that nobody gave (a declared default, a value
  // the subject holds): one plain line in the room, never a question.
  await announceRunInputs({
    session: { id: session.id, userId: input.userId, channelId: channel.id },
    declared: readPlaybookParams(playbook.params),
    supplied: input.params,
    // The run's own read when something already made it; else read here.
    fill: runFillMemo,
    subjectId: input.subjectId ?? null,
    workspaceId: input.workspaceId,
  });

  const updated = await dispatchRunOnSession({
    playbook,
    sessionId: session.id,
    channelId: channel.id,
    actorId,
    workspaceId: input.workspaceId,
    params,
    subjectId: input.subjectId ?? null,
    agentType: input.agentType ?? null,
    handOff: handOff ?? null,
    runOn: runOn ?? null,
    stageRunners: input.stageRunners,
    agentUserId: input.agentUserId ?? null,
    firstRun: true,
  });

  // Re-load the session so the returned row reflects the wired channelId.
  const refreshed = (await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, session.id),
  })) as FocusSession;

  return {
    run: updated,
    session: refreshed,
    ...(parentLink ? { parentLink } : {}),
  };
}

/** `metadata.heldRun` — an agent-started run waiting for the person (B6). */
interface HeldRun {
  /** The resolved params the run was started with. */
  params: Record<string, unknown>;
  /** The agent selector the run was asked with. */
  agentType: string | null;
  /** The agent the run was handed to (`RunPlaybookInput.handToAgentId`). */
  handToAgentId?: string;
  /** Synap AI was asked for this run (`RunPlaybookInput.runOn`). */
  runOn?: "synap_ai";
  /** Who works each step (`RunPlaybookInput.stageRunners`). */
  stageRunners?: Record<string, PlaybookRunner>;
  heldAt: string;
}

function readHeldRun(metadata: unknown): HeldRun | null {
  const raw =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)[HELD_RUN_META_KEY]
      : undefined;
  if (!raw || typeof raw !== "object") return null;
  const h = raw as Partial<HeldRun>;
  return {
    params:
      h.params && typeof h.params === "object" && !Array.isArray(h.params)
        ? (h.params as Record<string, unknown>)
        : {},
    agentType: typeof h.agentType === "string" ? h.agentType : null,
    ...(typeof h.handToAgentId === "string" && h.handToAgentId !== ""
      ? { handToAgentId: h.handToAgentId }
      : {}),
    ...(h.runOn === "synap_ai" ? { runOn: "synap_ai" as const } : {}),
    ...(h.stageRunners &&
    typeof h.stageRunners === "object" &&
    !Array.isArray(h.stageRunners)
      ? { stageRunners: h.stageRunners }
      : {}),
    heldAt: typeof h.heldAt === "string" ? h.heldAt : "",
  };
}

/**
 * Steps 4–6 of a run, on a session whose channel is wired: the run ledger row,
 * the subject's enrollment, the granted capabilities, the executor dispatch and
 * the ONE result write. Shared by a run that starts at once
 * ({@link executeSingleRun}), a held run the person just accepted
 * ({@link startHeldRun}) and a stopped run the person continues at its stage
 * (`continue-run.ts`) — one dispatch path, never three.
 */
export async function dispatchRunOnSession(p: {
  playbook: Playbook;
  sessionId: string;
  channelId: string;
  actorId: string;
  /** NULL = a pod-wide run (the run row stores NULL, never ""). */
  workspaceId: string | null;
  params: Record<string, unknown>;
  subjectId: string | null;
  agentType: string | null;
  /** The agent this run is HANDED to (`RunPlaybookInput.handToAgentId`), re-resolved for a held run. */
  handOff?: RunHandOff | null;
  /** Who runs it and why ({@link resolveRunChoice}), recorded on the run. */
  runOn?: RunOn | null;
  /** Who works each step (`RunPlaybookInput.stageRunners`), kept on the run's input. */
  stageRunners?: Record<string, PlaybookRunner>;
  /** The agent that started the run, when one did (the run's actor). */
  agentUserId?: string | null;
  /** The session's start: a run it already has is returned, never doubled. */
  firstRun?: boolean;
}): Promise<PlaybookRun> {
  const db = await getDb();
  const { playbook, actorId, params } = p;
  const handOff = p.handOff ?? null;
  // A handed run is an external agent's: the playbook's own executor (the
  // built-in AI for `is-agent` / `hybrid`) must not ALSO take it.
  const executorRef = handOff ? ("external-agent" as const) : playbook.executor;
  const session = (await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, p.sessionId),
  })) as FocusSession;
  const subjectId = p.subjectId ?? undefined;

  // What the executor reads, BEFORE the run row: a passing fault here leaves
  // no run behind, so the start can be finished. The playbook's granted
  // capabilities are its `grants` links.
  const playbookLinks = await getLinksFor(actorId, "playbook", playbook.id);
  const capabilities = await resolveGrantedCapabilities(playbookLinks, {
    linkType: "grants",
    fromType: "playbook",
  });

  // Resolve the subject's name + profile so the executor can tell the agent WHAT
  // it is working on (subjectId alone is opaque). Visibility was already enforced
  // by the caller (resolveVisibleSubjectId) before this runs.
  let subjectName: string | undefined;
  let subjectProfile: string | undefined;
  if (subjectId) {
    const subj = await db.query.entities.findFirst({
      columns: { title: true, type: true },
      where: eq(entities.id, subjectId),
    });
    subjectName = subj?.title ?? undefined;
    subjectProfile = subj?.type ?? undefined;
  }

  // 4. The run ledger row, `queued` with its holder: it is `running` only
  // once that holder claims it (the IS turn starting, the agent's provider
  // task, its first write). Snapshot the resolved definition (D3c) so "what
  // ran" survives later edits to the playbook config.
  const { run, already } = await db.transaction(async (tx) => {
    // Two starts of one session: the first to write the row runs it.
    if (p.firstRun) {
      await tx
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(eq(focusSessions.id, session.id))
        .for("update");
      const [had] = await tx
        .select()
        .from(playbookRuns)
        .where(eq(playbookRuns.sessionId, session.id))
        .limit(1);
      if (had) return { run: had as PlaybookRun, already: true };
    }
    const born = await insertPlaybookRun(tx, {
      workspaceId: p.workspaceId,
      playbookId: playbook.id,
      sessionId: session.id,
      executor: executorRef,
      ...(p.runOn ? { runOn: p.runOn } : {}),
      holder: handOff
        ? runHolder("agent", handOff.agentUserId)
        : executorRef === "external-agent"
          ? runHolder("agent", p.runOn?.agentUserId ?? null)
          : runHolder("synap_ai", null),
      input: p.stageRunners
        ? { ...params, stageRunners: p.stageRunners }
        : params,
      writerUserId: actorId,
      agentUserId: p.agentUserId,
      definitionSnapshot: buildDefinitionSnapshot(playbook),
    });
    return { run: born, already: false };
  });
  if (already) return run;

  // 4b. Enroll the subject entity in the playbook so running a playbook FOR an
  // entity also populates its funnel/cohort. Only when the playbook actually has
  // a funnel (stages) — an operational playbook (scheduled sync, etc.) with no
  // stages must not create enrollment rows. Idempotent by unique(playbookId,
  // entityId); re-enroll after unenroll reactivates. Best-effort side-write — an
  // enrollment failure must never fail the run.
  const stages = (playbook.stages as PlaybookStage[]) ?? [];
  // Where the run was born, which is not the first step when its record was
  // already further on (`fitting-start.ts`).
  const firstStageKey = session.currentStage ?? stages[0]?.key ?? null;
  if (subjectId && stages.length > 0) {
    try {
      await db
        .insert(playbookEnrollments)
        .values({
          playbookId: playbook.id,
          entityId: subjectId,
          status: "active",
          stepState: firstStageKey ? { currentStep: firstStageKey } : {},
        })
        .onConflictDoUpdate({
          target: [
            playbookEnrollments.playbookId,
            playbookEnrollments.entityId,
          ],
          set: { status: "active", updatedAt: new Date() },
        });
    } catch (err) {
      logger.warn(
        { err, playbookId: playbook.id, entityId: subjectId },
        "playbook run: enrollment upsert failed (non-fatal)"
      );
    }
  }

  // 4c. BIRTH: the run's first stage starts now — the stage runner records
  // who works it and hands it over when the stage names another runner
  // (`enterStage`, spec 7111934d §3.1). Never throws.
  if (session.currentStage) {
    const { enterStage } = await import("./stage-runner.js");
    await enterStage({
      sessionId: session.id,
      stageKey: session.currentStage,
      cause: { kind: "birth" },
    });
  }

  // 5. Dispatch to the executor.
  let result: RunResult;
  try {
    // A PULL hand-off dispatches nothing: the agent is on the roster, its
    // orient lists the session (`handedToYou`), and closing the session
    // settles this run. Everything else goes through an executor — a DISPATCH
    // hand-off through `external-agent`, with the agent named as its selector.
    result =
      handOff?.reach === "pull"
        ? { status: "queued" }
        : await resolveExecutor(executorRef).run({
            workspaceId: p.workspaceId ?? "",
            userId: actorId,
            playbookId: playbook.id,
            sessionId: session.id,
            channelId: p.channelId,
            // The agent's INSTRUCTION, not the row's title. `session.goal` is now
            // "<playbook> for <subject>" (a label every list renders); the rendered
            // goalTemplate lives on `metadata.prompt`. `runPromptFor` falls back to
            // `goal` so a session created before that split still dispatches its
            // paragraph unchanged.
            goal: runPromptFor(session),
            subjectId: subjectId,
            subjectName,
            subjectProfile,
            // First-class stages: the playbook's declared stages + the session's active
            // stage key (both empty/null for a stageless, progress-only playbook).
            stages: (playbook.stages as PlaybookStage[]) ?? [],
            currentStage: session.currentStage,
            // Agent selector — forwarded verbatim; the executor validates it.
            agentType: p.agentType,
            // Thread the run id so an external agent knows which run to capture back
            // against (POST /api/hub/runs/{runId}/capture).
            // A dispatch hand-off names its agent: the executor's selector param.
            input: {
              ...params,
              runId: run.id,
              ...(handOff || p.runOn?.agentUserId
                ? { agentUserId: handOff?.agentUserId ?? p.runOn!.agentUserId }
                : {}),
            },
            capabilities,
          });
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, channelId: p.channelId },
      "Executor run failed"
    );

    result = {
      status: "failed",
      error: err instanceof Error ? err.message : "Executor threw",
    };
  }

  // 6. Record the result on the run row (the ONE writer, shared with the
  //    re-dispatch after "Choose an agent" is answered).
  return recordExecutorResult(run.id, result);
}

/**
 * The run's params as the room line will name them: what the caller gave, what
 * the run's subject answers (`fillRunParams`, the funnel's own fill), then each
 * declared default where nobody gave a value. What the goal override is
 * rendered against, so `@{arg:count}` reads the value the room says was used
 * (a default, or the subject's field), not a blank or a stale default.
 */
function withDeclaredDefaults(
  playbook: { params: unknown },
  fill: Pick<RunParamFill, "values">
): Record<string, unknown> {
  const declared = readPlaybookParams(playbook.params as never);
  const out: Record<string, unknown> = { ...fill.values };
  for (const p of declared) {
    if (isAbsentParamValue(out[p.name]) && !isAbsentParamValue(p.default)) {
      out[p.name] = p.default;
    }
  }
  return out;
}

/**
 * The person accepted an agent's draft run (`acceptFromTriage`): dispatch the
 * run that was held for exactly this, through the same path a run that starts
 * at once takes. CLAIMED: the hold is removed in one conditional write before
 * anything is dispatched, so a second acceptance (or a retry) finds nothing to
 * start. A session that holds no run (a person's own session, any other
 * draft) is `nothing_held` and nothing is written.
 */
export async function startHeldRun(
  sessionId: string
): Promise<
  { status: "started"; run: PlaybookRun } | { status: "nothing_held" }
> {
  const db = await getDb();
  const session = (await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, sessionId),
  })) as FocusSession | undefined;
  const held = session ? readHeldRun(session.metadata) : null;
  if (!session || !held || !session.playbookId || !session.channelId) {
    return { status: "nothing_held" };
  }
  // Resolved BEFORE the claim: a playbook that can no longer be resolved
  // throws here and the hold stays, readable, instead of vanishing unrun.
  const playbook = await resolveRunnablePlaybook({
    playbookId: session.playbookId,
    workspaceId: session.workspaceId ?? "",
  });
  // A held hand-off is resolved AGAIN, for the person who accepts (the agent
  // may have been paused since): a refusal throws here, before the claim, so
  // the hold stays rather than starting the playbook's own executor instead.
  // The person's remembered choice applies too: it is their run now.
  const { handOff, runOn, persona } = await resolveRunChoice({
    userId: session.userId,
    workspaceId: session.workspaceId,
    handToAgentId: held.handToAgentId ?? null,
    runOn: held.runOn,
    playbook,
    work: runWorkOfSession(session),
  });
  const [claimed] = await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`${focusSessions.metadata} - ${HELD_RUN_META_KEY}::text`,
    })
    .where(
      and(
        eq(focusSessions.id, session.id),
        drizzleSql`(${focusSessions.metadata} -> ${HELD_RUN_META_KEY}::text) IS NOT NULL`
      )
    )
    .returning({ id: focusSessions.id });
  if (!claimed) return { status: "nothing_held" };
  // The inputs the accepted run starts with that nobody gave: said once in the
  // room before it is dispatched (the start path returned before its own).
  await announceRunInputs({
    session: {
      id: session.id,
      userId: session.userId,
      channelId: session.channelId,
    },
    declared: readPlaybookParams(playbook.params),
    supplied: held.params,
    subjectId: session.subjectEntityId ?? null,
    workspaceId: session.workspaceId ?? null,
  });
  const run = await dispatchRunOnSession({
    playbook,
    sessionId: session.id,
    channelId: session.channelId,
    actorId: session.userId,
    workspaceId: session.workspaceId ?? null,
    params: held.params,
    subjectId: session.subjectEntityId ?? null,
    agentType: held.agentType ?? persona ?? null,
    handOff,
    runOn,
    stageRunners: held.stageRunners,
  });
  return { status: "started", run };
}

/** What a per_moment run carries into {@link executeSingleRun}. */
interface WorkerBatch {
  targetIds: string[];
  proposeWrites: boolean;
}

/**
 * Should this worker fire start anything? Returns the skip reason, or null to
 * go on. Checked BEFORE any session exists, in this order:
 *   1. `approvals_backlog` — the enablement already has `maxPendingApprovals`
 *      waiting on a person (the softer, earlier limit above the per-agent
 *      pending cap, so a batch never hits that refusal halfway);
 *   2. `volume_ceiling` — the enablement used today's irreversible-send
 *      ceiling (axis `worker_irreversible_sends_daily`, tighten-only): sent
 *      today plus still pending. This only stops a NEW run; every send inside
 *      one is checked again at the send door (`worker-send-ceiling.ts`);
 *   3. `stale_transition` — a per_thing worker on a status: the subject is no
 *      longer in it (it moved on between the event and this run). Where the
 *      status lives decides what is read: a DECLARED lifecycle's status
 *      column (the board's own read), else the playbook's `statusProperty`
 *      on the thing's properties — a kind with no declared lifecycle has a
 *      NULL column, and reading it skipped every fire. No property to read
 *      ⇒ the check passes.
 * Both counts need the enablement's automation; a worker fired outside one
 * (a manual test run) has nothing to count and skips them.
 */
export async function gateWorkerRun(
  input: RunPlaybookInput,
  worker: RunWorker,
  process: { statusProperty: string | null } = { statusProperty: null }
): Promise<WorkerSkipReason | null> {
  if (worker.automationId) {
    const max = await resolveWorkerMaxPending(
      worker.automationId,
      worker.maxPendingApprovals
    );
    if ((await countWorkerPendingApprovals(worker.automationId)) >= max) {
      return WORKER_SKIP_REASONS.approvalsBacklog;
    }
    if (
      (await countWorkerIrreversibleSendsToday(worker.automationId)) >=
      (await workerIrreversibleSendCeiling(worker.automationId))
    ) {
      return WORKER_SKIP_REASONS.volumeCeiling;
    }
  }
  const statuses = workerStatuses(worker.status);
  if (worker.size === "per_thing" && statuses.length && input.subjectId) {
    const { readSubjectProfile } = await import("./playbook-activators.js");
    const { lifecycleProperty } = await readSubjectProfile(
      worker.profileSlug,
      input.workspaceId
    );
    const statusProperty = process.statusProperty ?? lifecycleProperty;
    if (!lifecycleProperty || statusProperty !== lifecycleProperty) {
      if (!statusProperty) return null;
      const db = await getDb();
      const [thing] = await db
        .select({
          value: drizzleSql<
            string | null
          >`${entities.properties}->>${statusProperty}`,
        })
        .from(entities)
        .where(eq(entities.id, input.subjectId))
        .limit(1);
      return thing?.value && statuses.includes(thing.value)
        ? null
        : WORKER_SKIP_REASONS.staleTransition;
    }
    const { listThingsInStatus } = await loadStatusGroups();
    const still = await listThingsInStatus({
      profileSlug: worker.profileSlug,
      status: worker.status,
      userId: input.userId,
      workspaceId: input.workspaceId,
      limit: 1,
      onlyIds: [input.subjectId],
      // "Is THIS subject still in the status?" is a by-id question: a demo
      // subject of a demo-scoped rule must not read as gone (M9).
      byId: true,
    });
    if (still.items.length === 0) return WORKER_SKIP_REASONS.staleTransition;
  }
  return null;
}

/**
 * The board's status read, loaded only by a worker run: it lives beside the
 * entity routers and pulls their module graph, which no other run needs.
 */
const loadStatusGroups = () => import("../lifecycle/status-groups.js");

/**
 * A per_thing SCHEDULE tick: refused once when no runner can take the
 * playbook; else one run per thing of the worker's set
 * ({@link workerSet}, at most {@link WORKER_EACH_LIMIT}), each through this
 * same door with that thing as its subject, so its gate, its one live run and
 * its param binding are the ones every run has. Nothing in the set ⇒
 * `no-subject`. The first run is the reply; a failed one is logged and the
 * others still run (all failing throws the last error).
 */
async function runWorkerEach(
  playbook: Playbook,
  input: RunPlaybookInput,
  worker: RunWorker,
  filing: RunFiling
): Promise<RunPlaybookResult> {
  // Asked once for the tick: a playbook no runner can take would otherwise
  // be born blocked once per thing.
  const nobody = await refuseRunNobodyCanTake({
    playbook,
    userId: input.userId,
    workspaceId: input.workspaceId,
  });
  if (nobody) throw new Error(nobody);
  const { items } = await workerSet(playbook, input, worker, filing, {
    limit: WORKER_EACH_LIMIT,
  });
  let first: RunPlaybookResult | null = null;
  let lastError: unknown = null;
  for (const { id } of items) {
    try {
      const result = await runPlaybook({
        ...input,
        subjectId: id,
        params: fillSoleRequiredEntityParam(
          (input.params ?? {}) as Record<string, unknown>,
          playbook.params,
          id
        ),
      });
      first ??= result;
    } catch (err) {
      lastError = err;
      logger.error(
        { err, playbookId: playbook.id, subjectId: id },
        "per_thing schedule run failed (the other things still run)"
      );
    }
  }
  if (first) return first;
  if (lastError) throw lastError;
  return { run: null, session: null, skipped: "no-subject" };
}

/** The most runs ONE per_thing tick starts (the kind-bound schedule's cap). */
const WORKER_EACH_LIMIT = 100;
/**
 * HIDDEN LIMIT: `only` / `unless` are read off each thing after the listing,
 * so a set they narrow lists this many times its cap first.
 */
const WORKER_SET_SCAN_FACTOR = 4;

/**
 * THE set a worker works over, for a per_moment batch and a per_thing tick
 * alike: the things of its kind under its scope (the board's own base set,
 * `listThingsInStatus`) in its status — the lifecycle column when the status
 * lives there, else the playbook's `statusProperty` — and matching the
 * playbook's stored `subjectProfile.filter`, both in the query; then kept by
 * `only` / `unless`, read off each thing. `total` counts the query's set
 * (before `only` / `unless`).
 */
async function workerSet(
  playbook: Playbook,
  input: RunPlaybookInput,
  worker: RunWorker,
  filing: RunFiling,
  opts: {
    limit: number;
    excludeIds?: readonly string[];
    onlyIds?: readonly string[];
  }
): Promise<{
  items: Array<{ id: string; name: string | null }>;
  total: number;
}> {
  const { readSubjectProfile } = await import("./playbook-activators.js");
  const { lifecycleProperty } = await readSubjectProfile(
    worker.profileSlug,
    input.workspaceId
  );
  const statusProperty =
    readPlaybookProcess(playbook.subjectProfile).statusProperty ??
    lifecycleProperty;
  const statuses = workerStatuses(worker.status);
  const onColumn = !statusProperty || statusProperty === lifecycleProperty;
  const where = [
    ...storedFilterSql(
      (playbook.subjectProfile as { filter?: unknown } | null)?.filter
    ),
    ...(!onColumn && statuses.length > 0
      ? [
          inArray(
            drizzleSql`${entities.properties}->>${statusProperty}`,
            statuses
          ),
        ]
      : []),
  ];
  const perThing = !!worker.only || !!worker.unless;
  const { listThingsInStatus } = await loadStatusGroups();
  const set = await listThingsInStatus({
    profileSlug: worker.profileSlug,
    status: onColumn ? statuses : null,
    userId: input.userId,
    workspaceId: input.workspaceId,
    projectId: filing.projectId,
    limit: perThing ? opts.limit * WORKER_SET_SCAN_FACTOR : opts.limit,
    excludeIds: opts.excludeIds,
    onlyIds: opts.onlyIds,
    where,
  });
  if (!perThing || set.items.length === 0) return set;
  const db = await getDb();
  const rows = await db
    .select({ id: entities.id, properties: entities.properties })
    .from(entities)
    .where(
      inArray(
        entities.id,
        set.items.map((i) => i.id)
      )
    );
  const props = new Map(
    rows.map((r) => [r.id, (r.properties as Record<string, unknown>) ?? {}])
  );
  return {
    items: set.items
      .filter((i) => {
        const p = props.get(i.id) ?? {};
        return (
          !skippedByOnly(worker.only, p) && !skippedByUnless(worker.unless, p)
        );
      })
      .slice(0, opts.limit),
    total: set.total,
  };
}

/**
 * A per_moment worker run: the worker's set ({@link workerSet}) minus what
 * this enablement is already working, capped at `WORKER_BATCH_LIMIT`. ONE
 * session, no subject, one target edge per thing. Nothing in the set ⇒
 * `no-subject` (a quiet moment, no session); a `count` worker under its
 * threshold ⇒ `below_threshold` — the threshold counts the things in the set
 * that this enablement is NOT already working, so it gathers N fresh things
 * before it runs again.
 */
async function runWorkerBatch(
  playbook: Playbook,
  input: RunPlaybookInput,
  worker: RunWorker,
  filing: RunFiling,
  handOff: RunHandOff | null,
  runOn: RunOn
): Promise<RunPlaybookResult> {
  const inFlight = worker.automationId
    ? await listWorkerTargetsInFlight(worker.automationId)
    : [];
  const set = await workerSet(playbook, input, worker, filing, {
    limit: WORKER_BATCH_LIMIT,
    excludeIds: inFlight,
  });
  if (typeof worker.minCount === "number") {
    // The threshold counts the things NOT already being worked (backend F11):
    // once a batch over N runs, every later entry would otherwise find
    // total ≥ N and start a session over that one new thing. Things in flight
    // that are still in the set are taken off its total.
    const busy = inFlight.length
      ? (
          await workerSet(playbook, input, worker, filing, {
            limit: 1,
            onlyIds: inFlight,
          })
        ).total
      : 0;
    if (set.total - busy < worker.minCount) {
      return {
        run: null,
        session: null,
        skipped: WORKER_SKIP_REASONS.belowThreshold,
      };
    }
  }
  if (set.items.length === 0) {
    return { run: null, session: null, skipped: "no-subject" };
  }
  const targets = set.items.map((i) => ({ id: i.id, name: i.name }));
  return executeSingleRun(
    playbook,
    { ...input, subjectId: undefined, idempotentBySubject: false },
    { ...((input.params ?? {}) as Record<string, unknown>), targets },
    filing,
    {
      targetIds: targets.map((t) => t.id),
      proposeWrites: worker.writes === "propose",
    },
    handOff,
    runOn
  );
}

/**
 * The subject's LATEST run of this playbook, when it FAILED within
 * `AI_DISPATCH_GUARDRAILS.failedSubjectCooldownHours`; else null. "Latest" is
 * by run start, across every session of (playbook, subject) — a newer run that
 * did not fail ends the cooldown.
 */
async function latestRunFailedWithinCooldown(
  playbookId: string,
  subjectId: string
): Promise<{ runId: string } | null> {
  const db = await getDb();
  const [latest] = await db
    .select({
      id: playbookRuns.id,
      status: playbookRuns.status,
      recent: drizzleSql<boolean>`COALESCE(${playbookRuns.completedAt}, ${playbookRuns.startedAt}) > now() - (${AI_DISPATCH_GUARDRAILS.failedSubjectCooldownHours}::int * interval '1 hour')`,
    })
    .from(playbookRuns)
    .leftJoin(focusSessions, eq(focusSessions.id, playbookRuns.sessionId))
    .where(
      and(
        eq(playbookRuns.playbookId, playbookId),
        // A guardrail of the run door: a system read of what the run is about.
        runSubjectMatches(subjectId, null)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  return latest && latest.status === "failed" && latest.recent
    ? { runId: latest.id }
    : null;
}

/**
 * Record an executor's result on its run row — terminal statuses stamp
 * `completed_at`, a terminal child settles its parent automation run, and an
 * external-agent hand-off stores its `externalAgent` receipt. The ONE write
 * after `Executor.run`, for `runPlaybook` and for a re-dispatch of the same
 * run (`services/agent-dispatch/redispatch-on-choice.ts`).
 *
 * COMPARE-AND-SET: written only onto a run that is still LIVE. Every caller
 * writes onto a run it holds live — `runPlaybook` inserts it `queued`, the
 * one-shot `generate-run` `running`, the re-dispatch re-queues it — so LIVE
 * is the one expected set. `queued` (handed over, nobody claimed it yet) is
 * written only onto a run still queued: a holder that claimed it while the
 * executor returned keeps its `running`. `running` IS the claim: the
 * executor saw its holder take it (a provider task started).
 * An executor call can be long, and the run can end under it (the person
 * cancels the session, an IS turn completes it first): that verdict stands.
 * Then nothing is written or settled, it is logged, and the run is returned
 * as it now stands, so the caller reports the truth.
 */
export async function recordExecutorResult(
  runId: string,
  result: RunResult
): Promise<PlaybookRun> {
  const db = await getDb();
  const terminal =
    result.status === "completed" ||
    result.status === "failed" ||
    result.status === "proposed";
  const externalAgentPatch = result.externalAgent
    ? { externalAgent: result.externalAgent }
    : {};
  const handedOver = result.status === "queued";
  const claimPatch =
    result.status === "running"
      ? {
          holder: claimedHolderSql(
            result.externalAgent
              ? { kind: "agent", id: result.externalAgent.agentUserId }
              : {}
          ),
        }
      : {};
  const {
    rows: [updated],
  } = await setRunStatus(db, {
    runId,
    from: handedOver ? "queued" : LIVE_RUN_STATUSES,
    to: result.status,
    // The executor reports; the run's own door records it.
    actor: { kind: "system" },
    set: {
      summary: result.summary ?? null,
      error: result.error ?? null,
      completedAt: terminal ? new Date() : null,
      // The hand-off receipt of an external-agent dispatch (0315) — what the
      // status poll and the cancel door read. Absent for every other executor.
      ...externalAgentPatch,
      ...claimPatch,
    },
  });
  if (!updated) {
    const [current] = await db
      .select()
      .from(playbookRuns)
      .where(eq(playbookRuns.id, runId))
      .limit(1);
    // Claimed while the executor returned: the claim is the newer truth.
    if (handedOver && current?.status === "running") {
      return current as PlaybookRun;
    }
    logger.warn(
      { runId, wanted: result.status, status: current?.status ?? null },
      "recordExecutorResult: the run was no longer live; its verdict stands and the executor's result was not written"
    );
    return current as PlaybookRun;
  }
  // A failed child of an automation run settles its parent (never throws).
  if (terminal)
    await settleParentAutomationRunFromChild({ playbookRunId: runId });
  return updated as PlaybookRun;
}
