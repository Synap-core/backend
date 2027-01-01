/**
 * Automation Executor Worker
 *
 * Walks the automation DAG (flow_definition), executing steps in topological order.
 * Each step creates an automation_step_run record.
 *
 * Step types:
 *   - trigger: no-op (already fired)
 *   - command: calls Intelligence Hub to execute the command
 *   - condition: evaluates expression, picks yes/no branch
 *   - delay: re-enqueues remaining DAG with pg-boss startAfter
 *   - output: executes output action (notification, entity CRUD, webhook, channel message)
 *   - loop: iterates over collection, executing child steps per item
 *   - transform: applies a pipe-style expression to a prior step value
 *   - fetch: makes an HTTP request (GET/POST/PUT/DELETE/PATCH)
 *   - query: queries entities in the workspace by profile slug
 *   - switch: routes execution to branches based on an expression value
 *
 * Per-node error handling (data.errorHandling):
 *   - continueOnError: record error but continue execution
 *   - maxRetries (0–3): retry failed nodes before giving up
 *   - retryDelay (ms): wait between retries
 *
 * Events emitted by output steps carry automationContext so the trigger
 * matcher can detect and prevent circular chains.
 *
 * This file owns the RUN-LOOP + DISPATCH (`executeAutomationFlow`,
 * `handleAutomationExecute`, `evaluateCondition`, `computePathTaken`) plus a
 * handful of tiny top-level helpers (`resolveExecutionActor`, `shouldRunFlow`,
 * `buildRunDefinitionSnapshot`). Every step-family executor, the retry-safety
 * floor, template resolution, and the query DSL live in co-located modules
 * (`steps/*.ts`, `retry-safety.ts`, `template-resolve.ts`, `query-dsl.ts`,
 * `graph-topology.ts`, `capability-dispatch.ts`) and are re-exported below so
 * every existing `from "./automation-executor.js"` import keeps working
 * unchanged.
 */

import { randomUUID } from "crypto";
import {
  db,
  eq,
  and,
  isNull,
  automations,
  automationRuns,
  automationStepRuns,
  automationClaims,
  drizzleSql,
  openRunSession,
  normalizeCommandNodeData,
  liveRunStatusWhere,
  isLiveRunStatus,
  automationOwnerHasSpaceAccess,
  AUTOMATION_OWNER_LEFT_SPACE,
  pauseAutomationOwnerLeftSpace,
  samePersonOwns,
  SUB_AUTOMATION_OTHER_OWNER,
  SUB_AUTOMATION_SPACE_LEFT,
  resolveAutomationPrincipal,
  automationAsksFirst,
  runInsideAutomationRun,
} from "@synap/database";
import type {
  AutomationTriggerConfig,
  FlowDefinition,
  AutomationEdge,
  NodeErrorHandling,
  OutputNodeDef,
  GuardNodeDef,
  RunPathTaken,
  PlaybookRunWorkerSpec,
} from "@synap/database";
import {
  beginStepDiagnostics,
  UNRESOLVED_REFS_KEY,
  type UnresolvedReferenceCollector,
} from "./unresolved-references.js";
import { dispatchOwed, getBoss, oweEvent } from "@synap/events";
import {
  postRunSummary,
  resolveRunChannel,
} from "../utils/post-run-summary.js";
import { closeSessionViaDoor } from "../utils/session-close.js";
import { buildDerivedSessionTitle } from "@synap-core/types/focus-sessions";
import { subjectEntityIdFromPayload } from "../utils/run-subject.js";
import { RUN_NOT_DELAY_SUSPENDED } from "./automation-run-reaper.js";
import { settleAutomationRunCounters } from "./automation-breaker.js";
import {
  beginAiUsageCapture,
  type AiUsageCollector,
} from "@synap/intelligence-client";
import { logger } from "./automation-executor-logger.js";

import {
  topoSort,
  getOutEdges,
  markDescendantsSkipped,
  computeLoopBodyNodeIds,
  collectLoopBindingRefs,
} from "./graph-topology.js";
import {
  seedResumeState,
  seedPruningState,
  decideStepRetry,
  assessNodeRetrySafety,
} from "./retry-safety.js";
import {
  resolveTemplate,
  deepResolveTemplates,
  resolveInputMapping,
} from "./template-resolve.js";
import { resolveReferencePath } from "./context-path.js";
import { evaluateCondition } from "./condition-eval.js";
import {
  executeCommandStep,
  executeSkillNode,
  executeCapabilityNode,
} from "./steps/command-skill-capability.js";
import { executeOutputStep } from "./steps/output.js";
import { executeTransformStep } from "./steps/transform.js";
import { executeFetchStep } from "./steps/fetch.js";
import {
  countNotListed,
  countNotShared,
  executeQueryStep,
  LIST_TOOL,
  type QueryStepData,
} from "./steps/query.js";
import {
  READ_ONLY_NODE_TYPES,
  UNVERIFIED_STEP_REASON,
  unverifiedHoldOutput,
  wasHeldUnverified,
} from "./node-effects.js";
import {
  NOT_LISTED_KEY,
  NOT_SHARED_KEY,
  notSharedOf,
} from "../utils/not-listed.js";
import {
  executeEntityReadStep,
  executeRelatedEntitiesStep,
  executeClaimStep,
} from "./steps/entity-lookup.js";
import {
  executeGuardStep,
  executeComputeStep,
  executeSelectStep,
  isWorkflowGuardBlocked,
} from "./steps/control-flow.js";
import { isPolicyBlocked } from "../utils/automation-governance.js";
import { withDeclinesOfRule } from "../utils/own-write-on-declined.js";
import { forLaterSteps, tellLeftOut } from "../utils/left-out-conversations.js";
import { executeMessagesQueryStep } from "./steps/messages-query.js";
import {
  executeRunsQueryStep,
  executeProposalsQueryStep,
} from "./steps/ledger-query.js";
import { executePlaybookRun } from "./steps/playbook-run.js";
import { runFilingOfFlow } from "../utils/run-filing.js";
import {
  isIngestOnlyAutomation,
  nodeNeedsRunSession,
} from "../utils/ingest-only-run.js";
import {
  AI_DISPATCH_GUARDRAILS,
  AUTOMATION_SKIP_REASONS,
  isAiDispatchNode,
  type AutomationSkipReason,
  type PlaybookRunMode,
  readAutomationSaveSpace,
  readAutomationReadScope,
  DEFAULT_AUTOMATION_READ_SCOPE,
} from "@synap-core/types/automations";
import {
  AiDispatchCapError,
  aiCapMessage,
  dispatchedNothing,
  openAiDispatchBudget,
  type AiCapReason,
} from "./ai-dispatch-budget.js";
import { resettleAutomationRunFromChildren } from "../utils/automation-parent-settle.js";
import { firedByItsOwnWebhook } from "../utils/observation-door.js";
import {
  capPreviewValue,
  describeReadStep,
  emptyDryRunReport,
  isPreviewedNodeType,
  previewEffectStep,
  previewOfError,
  type DryRunReport,
  type DryRunStepPreview,
  type PreviewEnv,
} from "./automation-dry-run.js";

import type {
  ExecutionPayload,
  RunChainContext,
  StepContext,
} from "./automation-executor-types.js";
import { isUuid } from "@synap-core/types/property-render";
import { causeOfAutomationChain } from "@synap-core/types/lifecycle";
import {
  nestedRunChain,
  rideAlongOf,
  runChainContextOf,
  startAutomationRun,
} from "../utils/automation-start.js";
import {
  restampRunSessionChain,
  runSessionChainStamp,
} from "../utils/run-session-chain.js";

// ── Backward-compat re-exports ───────────────────────────────────────────────
// Every symbol this file used to define directly and export now lives in one
// of the co-located modules above. Re-exporting here means every existing
// `from "./automation-executor.js"` import (tests, sibling workers, and the
// production `await import("@synap/jobs/workers/automation-executor.js")` boot
// wiring in apps/api) keeps working unchanged.
export type {
  ExecutionPayload,
  RunChainContext,
  RunRideAlong,
  StepContext,
  LedgerStepRow,
} from "./automation-executor-types.js";
export {
  topoSort,
  markDescendantsSkipped,
  computeLoopBodyNodeIds,
  collectLoopBindingRefs,
} from "./graph-topology.js";
export {
  seedResumeState,
  seedPruningState,
  decideStepRetry,
  assessNodeRetrySafety,
  type StepRetryDecision,
  type NodeRetrySafety,
} from "./retry-safety.js";
export {
  resolveTemplate,
  matchWholeStringReference,
  deepResolveTemplates,
} from "./template-resolve.js";
export { evaluateCondition } from "./condition-eval.js";
export {
  registerCapabilityExecutor,
  registerNeedVerbResolver,
  registerPlaybookRunner,
  registerPlaybookReadinessGate,
  registerSessionScheduler,
  type CapabilityExecutorInput,
  type PlaybookRunnerChainContext,
  type PlaybookRunnerInput,
  type PlaybookRunnerResult,
  type SessionSchedulerInput,
  type SessionSchedulerResult,
} from "./capability-dispatch.js";
export { executeOutputStep } from "./steps/output.js";
export { executeTransformStep } from "./steps/transform.js";
export { executeMessagesQueryStep } from "./steps/messages-query.js";
export {
  resolveQueryProfileSlug,
  parseQueryOrderBy,
  type QueryOrderBy,
} from "./query-dsl.js";
export { executeGuardStep, executeSelectStep } from "./steps/control-flow.js";
export {
  parseMultiValueField,
  RUN_STATUS_VALUES,
  PROPOSAL_STATUS_VALUES,
  narrowStatuses,
  resolveSinceFilter,
} from "./steps/ledger-query.js";

/** Manual workflow writes act as the member who started the run; unattended
 * system/automation runs retain the automation owner as their authorized actor. */
export function resolveExecutionActor(
  triggeredBy: string | null | undefined,
  ownerId: string
): string {
  return typeof triggeredBy === "string" &&
    triggeredBy !== "system" &&
    triggeredBy !== "automation"
    ? triggeredBy
    : ownerId;
}

/**
 * Wave 4.V3 flow precondition: decide whether a run may proceed. Returns true
 * when there is no precondition (always run) or the precondition expression
 * evaluates true against the run context; false → the run finalizes `skipped`
 * before any step executes. Pure (delegates to the SAME `evaluateCondition`
 * grammar the condition node uses) so it can be unit-tested.
 *
 * A precondition that cannot be parsed throws (evaluateCondition is fail-closed)
 * — surfaced to the caller as a run failure, never silently treated as "run".
 */
export function shouldRunFlow(
  precondition: string | undefined,
  context: StepContext
): boolean {
  if (!precondition || !precondition.trim()) return true;
  return evaluateCondition(precondition, context);
}

/** Build the immutable execution contract stamped onto every new run. */
export function buildRunDefinitionSnapshot(
  version: number,
  flowDefinition: FlowDefinition
): { version: number; flowDefinition: FlowDefinition } {
  return { version, flowDefinition };
}

/**
 * `automation_step_runs.command_id` is a `uuid` column, but a flow node's
 * `data.commandId` is author-supplied and is often a command SLUG. Record it
 * only when it is actually a uuid; anything else becomes NULL rather than
 * failing the INSERT (and with it the entire run) inside postgres.
 */
function normalizeCommandId(raw: unknown): string | undefined {
  return typeof raw === "string" && isUuid(raw) ? raw : undefined;
}

// ── Main Executor ───────────────────────────────────────────────────────────

/**
 * Core execution logic: walk the DAG and execute each step.
 * Extracted so sub_automation nodes can call it recursively.
 */
async function executeAutomationFlow(params: {
  automationId: string;
  runId: string;
  workspaceId: string | null;
  ownerId: string;
  payload: Record<string, unknown>;
  automationContext: RunChainContext;
  completedNodeIds?: string[];
  /** CONFUSED-DEPUTY GUARD: the causal-chain producer (see ExecutionPayload).
   *  Forwarded to `executeOutputStep` → `checkAutomationWriteOrPropose` so an
   *  agent-produced trigger governs a human-owned automation's THEN-actions.
   *  Inherited by `sub_automation` children — the chain is unbroken. */
  producerAgentUserId?: string | null;
  /**
   * DRY MODE (`previewAutomationRun`): walk this automation on a trigger
   * without writing or calling out. The automation and the run are given,
   * never read or written; the steps that would write or call are previewed
   * (`automation-dry-run.ts`) and recorded on `report`, the read and pure
   * steps run for real. Absent: the live run, unchanged.
   */
  dryRun?: {
    automation: typeof automations.$inferSelect;
    run: {
      triggerPayload: Record<string, unknown>;
      subjectEntityId: string | null;
      triggeredBy: string | null;
    };
    report: DryRunReport;
  };
}): Promise<Record<string, unknown>> {
  const dry = params.dryRun;
  const {
    runId,
    automationId,
    workspaceId,
    ownerId,
    automationContext: payloadAutomationContext,
    completedNodeIds,
    producerAgentUserId: chainProducerAgentUserId,
  } = params;
  const alreadyCompleted = new Set(completedNodeIds ?? []);

  // Load automation definition (given, in a dry run)
  const automation = dry
    ? dry.automation
    : await db.query.automations.findFirst({
        where: eq(automations.id, automationId),
      });

  if (!automation) {
    logger.error({ automationId }, "Automation not found for execution");
    await db
      .update(automationRuns)
      .set({
        status: "failed",
        errorMessage: "Automation not found",
        completedAt: new Date(),
      })
      .where(eq(automationRuns.id, runId));
    return {};
  }

  // Load run for trigger payload (a dry run has no row: its fields are given)
  const run = dry
    ? ({
        id: runId,
        automationId,
        workspaceId,
        triggerPayload: dry.run.triggerPayload,
        subjectEntityId: dry.run.subjectEntityId,
        triggeredBy: dry.run.triggeredBy,
        definitionSnapshot: null,
        pathTaken: null,
      } as unknown as typeof automationRuns.$inferSelect)
    : await db.query.automationRuns.findFirst({
        where: eq(automationRuns.id, runId),
      });

  if (!run) {
    logger.error({ runId }, "Automation run not found");
    return {};
  }
  // Manual runs execute under the authenticated workspace member who started
  // them. Scheduled/system runs retain the automation owner. This keeps the
  // generic workflow engine domain-agnostic while allowing shared workspaces
  // to update records created by another member through the normal write gate.
  const actingUserId = resolveExecutionActor(run.triggeredBy, ownerId);

  const flow = automation.flowDefinition as FlowDefinition;

  // WHOSE RIGHTS judge this run's writes — the ONE resolver (0466, finding
  // 97b7ecb9). The exact flow its owner approved, run with no agent asking
  // for it or producing its trigger, is judged on the owner's rights; any
  // other run of an agent's automation by its agent's ladder. The agent stays
  // the author on everything the run records (`authorAgentUserId`).
  // Confused-deputy guard: the automation's own agent producing its trigger
  // is not a deputy (the resolver's `producerAgentUserId`). Children and
  // resumptions decide on the raw chain producer.
  const principal = await resolveAutomationPrincipal(db, {
    automation,
    flowDefinition: flow,
    snapshotFlowDefinition: (
      run.definitionSnapshot as { flowDefinition?: unknown } | null
    )?.flowDefinition,
    chainProducerAgentUserId,
    requestedByAgentUserId: payloadAutomationContext.requestedByAgentUserId,
  });
  const saveSpace = readAutomationSaveSpace(automation.triggerConfig);
  // What its record reads return (`runReadWhere`). A stored value the doors
  // would refuse reads as the narrower default, never as the wider one.
  const readScopeRead = readAutomationReadScope(automation.triggerConfig);
  const readScope = readScopeRead.ok
    ? readScopeRead.value
    : DEFAULT_AUTOMATION_READ_SCOPE;
  const automationContext: RunChainContext = {
    ...payloadAutomationContext,
    // Always set, so a child never inherits its parent's choice.
    saveWorkspaceId:
      workspaceId === null && automation.workspaceId === null && saveSpace.ok
        ? saveSpace.value
        : null,
    actorAgentUserId: principal.governedAgentUserId,
    authorAgentUserId: principal.authorAgentUserId,
    asksFirstWrites:
      automationAsksFirst(automation.metadata) ||
      payloadAutomationContext.asksFirstWrites === true,
  };
  const producerAgentUserId = principal.producerAgentUserId;
  // The connection this automation runs its capability steps against, when its
  // trigger names one. A node's own selector still wins, and the trigger
  // connection is only used for a node whose verb it serves.
  const triggerConnectionId =
    (automation.triggerConfig as AutomationTriggerConfig | null)
      ?.connectionId ?? null;
  // The project the rule is scoped to: a query step of a rule built for the
  // demo project lists that project's demo records (THE listing rule).
  const ruleProjectId =
    (automation.triggerConfig as AutomationTriggerConfig | null)?.projectId ??
    null;

  // `definitionSnapshot` unset is the exact "this is the run's FIRST execution"
  // signal (robust against BOTH delay-resume AND crash-redelivery, where
  // job.data is the original with completedNodeIds/focusSessionId unset) —
  // consumed by the precondition gate, then flipped by the snapshot stamp.
  const isFirstExecution = !run.definitionSnapshot;

  // ── Flow-level precondition (Wave 4.V3) ────────────────────────────────────
  // Evaluate BEFORE opening a session or running any step, so a precondition-
  // gated run finalizes `skipped` (honestly distinct from a `completed` run that
  // did work) without a single side effect. ONLY on the run's first execution
  // (isFirstExecution) — never on a delay-resume or crash-redelivery re-entry,
  // which have already passed the gate and may have run steps. The context here
  // is the trigger payload + the automation's snapshot state — the same values a
  // `condition` node reads.
  //
  // Ordering constraint: this gate MUST evaluate before the standalone snapshot
  // stamp below. A false verdict writes the snapshot and terminal status in ONE
  // update, so a skipped run still records what was evaluated without creating
  // a crash window in which a later delivery could execute it.
  if (isFirstExecution && flow.precondition) {
    const preconditionContext: StepContext = {
      trigger: {
        payload: (run.triggerPayload as Record<string, unknown>) ?? {},
        // Same subject the run row carries (see StepContext.trigger.subject) —
        // the precondition gate must see the SAME `{{trigger.subject}}` the
        // steps below will, or a flow could be gated on one value and act on
        // another.
        subject: run.subjectEntityId ?? null,
      },
      steps: {},
      automation: {
        id: automation.id,
        state: (automation.state as Record<string, unknown> | null) ?? {},
        readScope,
      },
    };
    // shouldRunFlow throws on an unparseable precondition (fail-closed) — that
    // propagates out and the pg-boss handler's defensive finalizer marks the run
    // failed, never a silent "run".
    if (!shouldRunFlow(flow.precondition, preconditionContext)) {
      if (dry) {
        dry.report.outcome = "skipped";
        dry.report.reason = AUTOMATION_SKIP_REASONS.conditionNotMet;
        return {};
      }
      logger.info(
        { runId, automationId, precondition: flow.precondition },
        "Automation precondition evaluated false — finalizing run as skipped"
      );

      // Guarded on status='running' (same invariant the finalizer/reaper use).
      // Snapshot + verdict are atomic: observability never has to substitute the
      // automation's current definition for a skipped run.
      const [skippedRun] = await db
        .update(automationRuns)
        .set({
          definitionSnapshot: buildRunDefinitionSnapshot(
            automation.version,
            flow
          ),
          status: "skipped",
          // The reason token, like every other skip — the Rules trace reads
          // "Condition not met" from the row, never a guess at render.
          errorMessage: AUTOMATION_SKIP_REASONS.conditionNotMet,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(automationRuns.id, runId),
            liveRunStatusWhere(automationRuns.status),
            isNull(automationRuns.definitionSnapshot)
          )
        )
        .returning({ id: automationRuns.id });
      // Quiet narration: the `skipped` run row IS the record (surfaced in the
      // runs UI); postRunSummary short-circuits a skipped run (no chat summary).
      // Only the invocation that atomically wrote the verdict may finalize it.
      // A duplicate delivery that lost the first-write guard exits quietly.
      if (skippedRun) await postRunSummary(runId);
      return {};
    }
  }

  // D3c: snapshot the definition this run executed, once at first execution
  // (and only AFTER the precondition gate passed — see ordering note above).
  // Guarded on the existing value so a delay-resumption re-entry (same runId)
  // never re-stamps.
  if (isFirstExecution && !dry) {
    await db
      .update(automationRuns)
      .set({
        definitionSnapshot: buildRunDefinitionSnapshot(
          automation.version,
          flow
        ),
      })
      .where(
        and(
          eq(automationRuns.id, runId),
          isNull(automationRuns.definitionSnapshot)
        )
      );
  }

  // Open (or resume) the run's session only when a person or agent must work
  // in it (decision d475fb8c R9): before the first node that
  // `nodeNeedsRunSession`, or when a write is PROPOSED. A run that only
  // routes, reads or writes directly opens none.
  //
  // A "playbook-delegate" automation is a single-node `playbook_run` flow
  // (e.g. a compiled schedule activator, a loop trigger) —
  // `executePlaybookRun` already opens its OWN session for that case, so we
  // must not double-open here.
  const isPlaybookDelegate =
    flow.nodes.length === 1 && flow.nodes[0]?.type === "playbook_run";
  // An automation that only STORES data (decisions 90897bca + ce5fb987) opens
  // no session either: its run row is the whole record, and a failed run
  // surfaces from that row (`utils/ingest-only-run.ts` names every reader).
  const isIngestOnly = isIngestOnlyAutomation(automation);

  // `focusSessionId`/`focusSessionOwned` arrive already-set on `automationContext`
  // when this call is a delay-resumption of an in-flight run (see the "delay"
  // node case below) — reuse rather than reopen. Deliberately NOT inherited by
  // `sub_automation` children (they spread the raw `automationContext`, not
  // `runContext`) — each chained automation run is its own reviewable unit.
  let runSessionId = automationContext.focusSessionId;
  let sessionOwned = automationContext.focusSessionOwned ?? false;
  let runSuspended = false;

  // Stamped as the session's `startedByAgentId`; the session is the owner's.
  // The author: the agent is the actor of the run it wrote, whoever's rights
  // judge its writes.
  const runAgentUserId = principal.authorAgentUserId;

  // Downstream propose calls and the delay-resumption re-enqueue thread THIS —
  // never the raw `automationContext` — so proposals carry the session id.
  // `ensureRunSession` fills its session fields once the run opens one.
  const runContext: RunChainContext = {
    ...automationContext,
    focusSessionId: runSessionId,
    focusSessionOwned: sessionOwned,
  };
  // Are this run's OWN steps held? Kept apart from `runContext.unverified`,
  // which the chain hands on whatever this answers (`firedByItsOwnWebhook`).
  const holdGate = {
    unverified:
      runContext.unverified === true &&
      !firedByItsOwnWebhook(automation, run.triggerPayload, runContext),
  };
  // What a capability step hands a builtin verb about this run (decision D4:
  // a bound refresher's `document.update` is judged as the run's agent, in
  // the run's session). Absent when the run has no session of its own. The
  // agent it is judged as is the principal's (null: the owner's rights).
  const automationRunOf = (sessionId: string | undefined) =>
    sessionId
      ? {
          sessionId,
          agentUserId: principal.governedAgentUserId,
          authorAgentUserId: principal.authorAgentUserId,
        }
      : null;
  // The automation asks first (`automationAsksFirst`): handed to every
  // capability dispatch on its own, so it holds whether or not the run has a
  // session (`automationRun` is null for a session-less run).
  const asksFirstWrites = automationContext.asksFirstWrites === true;
  let automationRun = automationRunOf(runSessionId);
  // A `delay` resume re-enters its own session: another run may have reused
  // the room meanwhile, so the session names THIS run's link again before a
  // node writes in it (R2, `utils/run-session-chain.ts`).
  if (runSessionId && alreadyCompleted.size > 0) {
    await restampRunSessionChain(runSessionId, automationContext);
  }

  // Opens the run's session at most once, the first time a node or a proposed
  // write needs it; answers the session id (undefined for a run that never
  // opens one: a playbook delegate or an ingest-only automation). The promise
  // is memoized even when it rejects: a transient failure to open fails every
  // later node that needs the session, visibly, rather than retrying.
  let openingRunSession: Promise<string | undefined> | null = null;
  const ensureRunSession = (): Promise<string | undefined> => {
    // A dry run opens no session: nothing is filed, nobody works in it.
    if (dry || runSessionId || isPlaybookDelegate || isIngestOnly) {
      return Promise.resolve(runSessionId);
    }
    openingRunSession ??= (async () => {
      // Channel resolution — the ONE door shared with the run-narration path
      // (`resolveRunChannel`), switching on `metadata.resultRouting`: a
      // per-entity automation lands each run in its subject's own channel;
      // otherwise an explicit trigger-bound channel wins (e.g. a
      // Discord-triggered automation posts back to its source channel);
      // otherwise THE automation's durable per-type run channel so every run's
      // activity lands in one room.
      const boundChannelId = await resolveRunChannel(automation, run);

      const opened = await openRunSession({
        userId: ownerId,
        workspaceId,
        goal: automation.name || `Automation run ${runId}`,
        // Name + instance ("Daily client briefing — 12 Oct"): a recurring
        // automation's run sessions are told apart by date, never by a cut name.
        title: buildDerivedSessionTitle({
          kind: "run",
          name: automation.name || "Automation run",
          at: new Date(),
        }),
        source: "automation",
        automationId,
        automationRunId: runId,
        channelId: boundChannelId,
        // A worker enabled on a goal files its run in that goal (R3), the
        // same goal its playbook_run node files the playbook sessions in.
        ...runFilingOfFlow(flow),
        agentUserId: runAgentUserId ?? undefined,
        // The run's link in its chain, on the session its capability steps
        // write in (R2): their events carry this session and no cause, and
        // the trigger matcher re-derives the chain from it
        // (`utils/run-session-chain.ts`). Written with the row.
        extraMetadata: {
          automationChainContext: runSessionChainStamp(automationContext),
        },
      });
      // A reused channel session was born with another run's stamp (or
      // none): this run's link replaces it, as `automationRunId` does.
      if (opened.reused) {
        await restampRunSessionChain(opened.sessionId, automationContext);
      }
      runSessionId = opened.sessionId;
      sessionOwned = !opened.reused;
      runContext.focusSessionId = runSessionId;
      runContext.focusSessionOwned = sessionOwned;
      automationRun = automationRunOf(runSessionId);
      return runSessionId;
    })();
    return openingRunSession;
  };

  const closeSessionIfOwned = async (): Promise<void> => {
    if (sessionOwned && runSessionId && !runSuspended) {
      // ONE door. This was a raw `.update(focusSessions).set({status:'closed'})`
      // — the dual-path defect named in @synap-core/types/focus-sessions: it
      // skipped the review pack, the session-bound ephemeral expiry and BOTH
      // halves of the close event, for every automation run that opened its own
      // session. `completeFocusSession` does all four.
      //
      // No extra read for the userId: `ownerId` is the very id this run passed
      // to `openRunSession({ userId: ownerId })` above, so it IS the session
      // owner the door scopes on.
      //
      // 'closed' (not 'failed') even on the failure path: this door is reached
      // from both the genuine-finish and the throw paths, the run row already
      // carries the verdict, and `isFocusSessionLifecycleClose` (api's
      // permission-check.ts) recognises the lifecycle-close escape ONLY on
      // `status === "closed"`. Preserves exactly the status this site wrote.
      await closeSessionViaDoor({ sessionId: runSessionId, userId: ownerId });
    }
  };

  if (!flow.nodes.length) {
    if (dry) return {};
    logger.warn({ automationId }, "Automation has no nodes — marking complete");
    const recorded = await db
      .update(automationRuns)
      .set({ status: "completed", completedAt: new Date() })
      // LIVE only: a run the reaper already failed was counted there.
      .where(
        and(
          eq(automationRuns.id, runId),
          liveRunStatusWhere(automationRuns.status)
        )
      )
      .returning({ id: automationRuns.id });
    if (recorded.length > 0) {
      await settleAutomationRunCounters({
        automationId,
        status: "completed",
      });
    }
    // Genuine finish (trivially) — close a freshly-opened session.
    await closeSessionIfOwned();
    // Narrate the terminal run (idempotent, non-throwing — Wave 3.N1).
    await postRunSummary(runId);
    return {};
  }

  // Sort nodes topologically
  const sortedNodes = topoSort(flow.nodes, flow.edges);
  // Fail LOUD on a cycle: Kahn's algorithm cannot order nodes in a cycle, so
  // they are dropped from `sortedNodes` and would otherwise silently never run.
  if (sortedNodes.length < flow.nodes.length) {
    const ordered = new Set(sortedNodes.map((n) => n.id));
    const cyclic = flow.nodes
      .filter((n) => !ordered.has(n.id))
      .map((n) => n.id);
    // Nothing will run — close a freshly-opened session before failing loud so
    // an unrunnable flow never leaks an orphaned active session.
    await closeSessionIfOwned();
    throw new Error(
      `Automation flow has a cycle — these nodes cannot be ordered and would never run: ${cyclic.join(", ")}`
    );
  }

  // Safety net: anything below that throws WITHOUT going through the per-node
  // retry/catch (e.g. an infra failure in a db update between nodes) must not
  // leak an orphaned active session — close it, then rethrow unchanged.
  try {
    return await executeSortedNodes();
  } catch (err) {
    await closeSessionIfOwned();
    throw err;
  }

  async function executeSortedNodes(): Promise<Record<string, unknown>> {
    // TS control-flow narrowing on `automation`/`run` (checked non-null above)
    // doesn't cross into this nested function's closure — assert locally.
    const loadedAutomation = automation!;
    const loadedRun = run!;
    // Build execution context
    const context: StepContext = {
      trigger: {
        payload: (loadedRun.triggerPayload as Record<string, unknown>) ?? {},
        // `{{trigger.subject}}` — the ONE origin-independent name for "the
        // entity this run is about". Already on the loaded run row (derived by
        // `run-subject.ts` at run creation); nothing extra is loaded here.
        subject: loadedRun.subjectEntityId ?? null,
      },
      steps: {},
      // Snapshot of the automation's persistent state at trigger time. A
      // `set_state` output node merges changes back onto the row (see
      // executeOutputStep); the snapshot here is what templates read for this run.
      automation: {
        id: loadedAutomation.id,
        state: (loadedAutomation.state as Record<string, unknown> | null) ?? {},
        readScope,
      },
    };

    // Resume-from-ledger (Wave 4.R): reconstruct progress from the DURABLE step
    // ledger, not just job.data. A crash-redelivered job arrives with the
    // ORIGINAL job.data (completedNodeIds undefined), so we must load THIS run's
    // completed step rows to know what already ran — otherwise every side effect
    // re-executes (F1). Union them into `alreadyCompleted` (skips finished nodes
    // below) and rebuild the prior-output context (what later steps read). A
    // fresh run has no completed rows yet → this is a no-op.
    const ledgerRows = dry
      ? []
      : await db
          .select()
          .from(automationStepRuns)
          .where(eq(automationStepRuns.runId, runId));

    const seeded = seedResumeState(completedNodeIds, ledgerRows);
    for (const nodeId of seeded.completed) alreadyCompleted.add(nodeId);
    for (const [nodeId, entry] of Object.entries(seeded.priorSteps)) {
      context.steps[nodeId] = {
        ...entry,
        output: forLaterSteps(entry.output),
      };
    }

    // Track which nodes to skip (condition branches not taken), and the edges on
    // an untaken condition/switch branch. A node is only pruned when ALL its
    // incoming edges are dead (pruned or from a skipped source) — this is what
    // keeps a join/merge node reachable from the TAKEN branch alive (diamond fix).
    //
    // SEEDED from the ledger's `skipped` rows and the run's stored `pathTaken`:
    // the condition node that pruned is `completed`, so a resumed pass never
    // re-derives its decision. Starting these empty made a pruned node execute
    // after a delay resumption — side effects on a branch the run rejected.
    const { skippedNodes, prunedEdges } = seedPruningState(
      flow.edges,
      seeded.skipped,
      loadedRun.pathTaken
    );
    let stepsCompleted = 0;
    let stepsFailed = 0;
    // Of the `stepsFailed`, how many were a GOVERNANCE policy-block (a
    // PolicyBlockedError from the confused-deputy guard / an agent-ladder deny, or
    // the older WorkflowGuardBlockedError precondition halt) rather than a
    // transport/infra failure. Drives the terminal run status: a run whose ONLY
    // failures were policy-blocks finalizes as `blocked_by_policy` (calm ochre),
    // while any real error present keeps it `failed` (red).
    let stepsBlockedByPolicy = 0;
    /**
     * The FIRST failed step's human reason — the run row's `errorMessage`.
     *
     * The ordinary terminal close below used to omit `errorMessage` entirely, so
     * 270 of 271 failures on the founder's pod stored NULL and every failure
     * surface fell back to the boilerplate "This run failed." while the actual
     * sentence sat one table over on the step row.
     *
     * FIRST cause, not a roll-up: `runLedgerDetail` (`@synap/run-detail`) renders
     * this whole string as the row's one-line summary, and the counts it would
     * restate (`stepsCompleted` / `stepsFailed`) are already structured columns
     * rendered beside it by `runStepSummary`. Prefixing "2 of 5 steps failed"
     * would duplicate a fact the row already carries and push the cause — the
     * only thing the field can say that nothing else does — off the end.
     * With fail-fast (the default) the first failure is also the only one.
     */
    let firstFailureMessage: string | null = null;

    /**
     * The run's AI dispatch budget (`AI_DISPATCH_GUARDRAILS`): every
     * `command` and run-mode `playbook_run` — top level or inside a loop —
     * reserves one before it dispatches. Enforced HERE so every trigger origin
     * (cron included) is covered. Lazy: no query until the first AI node.
     */
    const aiBudget = openAiDispatchBudget({
      runId,
      automationId,
      triggerConfig: loadedAutomation.triggerConfig,
    });
    /** Reserve one AI dispatch for a top-level node, or refuse the step. */
    const reserveAiDispatchOrThrow = async (): Promise<void> => {
      const r = await aiBudget.reserve();
      if (!r.ok) throw new AiDispatchCapError(r.reason, r.message);
    };

    /**
     * Persist WHICH PATH this run took (D3d) — the one write of the branch
     * decisions the executor alone knows. Called at BOTH terminal points of the
     * node walk (the delay suspension AND the final status update, which a
     * fail-fast `break` also falls through to), so a run that dies midway still
     * stores whatever was decided before it died.
     *
     * Union-merged onto whatever the previous invocation stored (delay resume).
     * Non-throwing: this is a record of the run, never a reason to fail one.
     */
    const persistPathTaken = async (): Promise<void> => {
      if (dry) return;
      try {
        const executedNodeIds = new Set<string>([
          ...alreadyCompleted,
          ...Object.keys(context.steps),
          ...sortedNodes.filter((n) => n.type === "trigger").map((n) => n.id),
        ]);
        const pathTaken = computePathTaken(
          flow.edges,
          prunedEdges,
          executedNodeIds,
          loadedRun.pathTaken
        );
        await db
          .update(automationRuns)
          .set({ pathTaken })
          .where(eq(automationRuns.id, runId));
      } catch (err) {
        logger.warn({ err, runId }, "Failed to persist automation run path");
      }
    };

    /**
     * Persist a step's unresolved-reference diagnostics (D-ref). Merged INTO
     * `resolved_inputs` under a reserved key rather than a new column: no
     * migration, and it sits exactly where a UI already looks for "what did
     * this step read". jsonb `||` merges server-side so it cannot clobber the
     * resolvedInputs a node wrote earlier in its own execution, whatever the
     * ordering.
     *
     * NOT written to `output`: the resume-from-ledger path rebuilds later
     * steps' context from `output`, so anything added there would leak into the
     * flow's data.
     *
     * Non-throwing and no-op when clean — a diagnostic is never a reason to
     * fail a run.
     */
    const persistStepDiagnostics = async (
      stepRunId: string,
      collector: UnresolvedReferenceCollector,
      nodeId: string
    ): Promise<void> => {
      // A dry run records them on the step's preview instead (`recordDry`).
      if (dry || collector.size === 0) return;
      const refs = collector.list();
      logger.warn(
        { runId, nodeId, unresolvedRefs: refs },
        "Automation step resolved references to nothing"
      );
      try {
        await db
          .update(automationStepRuns)
          // postgres.js `sql.json()` is broken on the pod image — JSON.stringify
          // + an explicit ::jsonb cast is the house pattern.
          .set({
            resolvedInputs: drizzleSql`coalesce(${automationStepRuns.resolvedInputs}, '{}'::jsonb) || ${JSON.stringify(
              { [UNRESOLVED_REFS_KEY]: refs }
            )}::jsonb`,
          })
          .where(eq(automationStepRuns.id, stepRunId));
      } catch (err) {
        logger.warn(
          { err, runId, nodeId },
          "Failed to persist step reference diagnostics"
        );
      }
    };

    /**
     * What a list step left out, for the automation's owner alone
     * (`utils/not-listed.ts`). Never a reason to fail the step: a count that
     * fails is stored as unknown, not as none.
     */
    const persistNotListed = async (
      stepRunId: string,
      count: () => Promise<number>,
      key: typeof NOT_LISTED_KEY | typeof NOT_SHARED_KEY = NOT_LISTED_KEY
    ): Promise<number | null> => {
      try {
        const n = await count().catch((err: unknown) => {
          logger.warn({ err, runId }, "Counting what a list left out failed");
          return null;
        });
        if (n === 0) return 0;
        await db
          .update(automationStepRuns)
          .set({
            resolvedInputs: drizzleSql`coalesce(${automationStepRuns.resolvedInputs}, '{}'::jsonb) || ${JSON.stringify(
              { [key]: n }
            )}::jsonb`,
          })
          .where(eq(automationStepRuns.id, stepRunId));
        return n;
      } catch (err) {
        logger.warn({ err, runId }, "Storing what a list left out failed");
        return null;
      }
    };

    /**
     * Adds to what a step left out because not everybody who reads the run
     * may read it (`NOT_SHARED_KEY`), for steps that count more than once (a
     * loop's), and tells its person once. For the owner alone, never a reason
     * to fail the step.
     */
    const addNotShared = async (stepRunId: string, n: number) => {
      if (dry || !ownerId || n <= 0) return;
      try {
        await db
          .update(automationStepRuns)
          .set({
            resolvedInputs: drizzleSql`coalesce(${automationStepRuns.resolvedInputs}, '{}'::jsonb) || jsonb_build_object(${NOT_SHARED_KEY}::text, coalesce((${automationStepRuns.resolvedInputs} ->> ${NOT_SHARED_KEY})::int, 0) + ${n})`,
          })
          .where(eq(automationStepRuns.id, stepRunId));
        await tellLeftOut({
          automationId,
          ownerId,
          workspaceId: workspaceId ?? null,
          what: "records",
        });
      } catch (err) {
        logger.warn({ err, runId }, "Storing what a step left out failed");
      }
    };

    /**
     * The AI-telemetry columns for a step row, or `{}` when the step made no IS
     * generation. Merged into the SAME `.set()` that closes the step so there is
     * no second UPDATE and no ordering hazard — and merged on BOTH the completed
     * and the failed branch, because an empty/truncated generation is precisely
     * the case whose `finish_reason` is the whole answer.
     *
     * Every field stays NULL when the provider reported nothing. Never a
     * fabricated 0.
     */
    const aiUsageColumns = (
      collector: AiUsageCollector
    ): {
      tokensIn?: number | null;
      tokensOut?: number | null;
      tokensUsed?: number | null;
      finishReason?: string | null;
    } => {
      if (collector.size === 0) return {};
      const t = collector.totals();
      return {
        tokensIn: t.tokensIn,
        tokensOut: t.tokensOut,
        tokensUsed: t.tokensTotal,
        finishReason: t.finishReason,
      };
    };

    /** Its person is told what a read left out (a dry run only shows it). */
    const sayLeftOut = async (read: unknown) => {
      if (dry || !(read as { leftOut?: unknown } | null)?.leftOut) return;
      await tellLeftOut({
        automationId,
        ownerId,
        workspaceId: workspaceId ?? null,
        what: "read",
      });
    };

    /** What a dry run's previews read about this run. Null in a live run. */
    const previewEnv: PreviewEnv | null = dry
      ? {
          runId,
          workspaceId,
          ownerId,
          runContext,
          producerAgentUserId,
          report: dry.report,
          readScope,
        }
      : null;
    /** Record one step of a dry run, at `at` (its place in the walk). */
    const recordDry = (
      preview: DryRunStepPreview,
      at?: number,
      diagnostics?: UnresolvedReferenceCollector
    ): void => {
      if (!dry) return;
      if (diagnostics && diagnostics.size > 0) {
        preview.unresolvedRefs = diagnostics.list();
      }
      if (at === undefined) dry.report.steps.push(preview);
      else dry.report.steps.splice(at, 0, preview);
    };
    const nodeLabel = (n: { data?: unknown }): string | null => {
      const l = (n.data as { label?: unknown } | undefined)?.label;
      return typeof l === "string" && l.trim() ? l : null;
    };

    for (const node of sortedNodes) {
      // Skip trigger node (already fired)
      if (node.type === "trigger") continue;

      // Skip already-completed nodes (delay resumption)
      if (alreadyCompleted.has(node.id)) continue;

      // Skip if this node was excluded by a condition branch. Record the
      // decision ONCE: a node an earlier pass already wrote a `skipped` row for
      // is being re-derived from that row here, not newly decided.
      if (skippedNodes.has(node.id)) {
        if (dry) {
          // A loop's body nodes were already recorded per item.
          if (!dry.report.steps.some((st) => st.nodeId === node.id)) {
            recordDry({
              nodeId: node.id,
              nodeType: node.type,
              label: nodeLabel(node),
              status: "skipped",
              summary:
                "Not reached: it is on a branch this run would not take.",
              approval: "none",
              actType: "unknown",
            });
          }
          continue;
        }
        if (!seeded.skipped.has(node.id)) {
          await db.insert(automationStepRuns).values({
            runId,
            nodeId: node.id,
            status: "skipped",
          });
        }
        continue;
      }

      // The run's session, opened before the first node that needs one.
      if (nodeNeedsRunSession(node)) await ensureRunSession();

      // Create step run record (a dry run writes none)
      const [stepRun] = dry
        ? [{ id: `dry-run:${node.id}` }]
        : await db
            .insert(automationStepRuns)
            .values({
              runId,
              nodeId: node.id,
              // `command_id` is a `uuid` column (FK-by-convention to
              // intelligence_commands). A flow node's `data.commandId` is
              // AUTHOR-SUPPLIED and is routinely a command SLUG, not a uuid —
              // the shipped `relay-new-contact-enrichment` template writes
              // `"intelligence_execute"`, which appears nowhere in this codebase.
              // Handing that straight to postgres fails the INSERT with
              // `invalid input syntax for type uuid`, and because this row is
              // written BEFORE the step executes, the whole run dies at step 1 —
              // every automation that actually reaches a `command` node.
              // (The `as string | undefined` cast that used to sit here told tsc
              // the value was fine; only postgres disagreed.)
              //
              // Nothing reads this column to dispatch: the command step resolves
              // its own `node.data.commandId` (steps/command-skill-capability.ts,
              // where it is only a taskId label). So a non-uuid is recorded as
              // NULL — the column is nullable and its FK is unenforced — and the
              // slug stays on the node where the executor actually reads it.
              // Same guard, same reason as ProfileResolutionService's isUuid check.
              commandId:
                node.type === "command"
                  ? normalizeCommandId(
                      (node.data as Record<string, unknown>).commandId
                    )
                  : undefined,
              status: "running",
              startedAt: new Date(),
            })
            .returning({ id: automationStepRuns.id });

      // Open this step's unresolved-reference scope. Every `{{...}}` the node
      // resolves from here until the next node opens its own — including inside
      // loop bodies and array-pipe predicates — is attributed to THIS step.
      // Recording only; nothing here can fail or skip a step.
      const stepDiagnostics = beginStepDiagnostics();

      // Open this step's AI-usage scope. Any IS generation this node makes —
      // including inside a loop body or a retry — is attributed to THIS step and
      // drained onto its row below (success AND failure: an empty generation is
      // exactly the case whose finish reason we need). Recording only; nothing
      // here can fail or skip a step.
      const aiUsage = beginAiUsageCapture();

      // Resolve per-node error handling config
      const nodeErrorHandling = ((node.data as Record<string, unknown>)
        .errorHandling ?? {}) as NodeErrorHandling;
      const requestedRetries = Math.min(
        Math.max(Number(nodeErrorHandling.maxRetries ?? 0), 0),
        3
      );
      // RETRY-SAFETY FLOOR. A stored `errorHandling.maxRetries` may NARROW the
      // retry budget, never widen it past what the node's effect can survive:
      // re-running an un-receipted outbound/irreversible step is a double-send,
      // which is precisely why the JOB-level `retryLimit` is already 0. The
      // floor lives here (not only in an author-time validator) because a flow
      // authored, seeded or imported before any check exists still runs through
      // this loop. See `assessNodeRetrySafety` for the per-type reasoning.
      const retrySafety = assessNodeRetrySafety(node, {
        nodes: flow.nodes,
        edges: flow.edges,
      });
      if (requestedRetries > 0 && !retrySafety.safe) {
        logger.warn(
          {
            nodeId: node.id,
            nodeType: node.type,
            requestedRetries,
            reason: retrySafety.reason,
          },
          "Automation step declares maxRetries but is NOT retry-safe — flooring to 0 (retrying it risks a duplicate irreversible effect)"
        );
      }
      const maxRetries = retrySafety.safe ? requestedRetries : 0;
      const retryDelay = Math.max(Number(nodeErrorHandling.retryDelay ?? 0), 0);
      const continueOnError = nodeErrorHandling.continueOnError === true;

      let lastError: unknown = undefined;
      let succeeded = false;
      let output: unknown = {};
      /** A dry run: the preview of a step that would write or call. */
      let dryPreview: DryRunStepPreview | undefined;
      /** A dry run: where this step's record goes (before its loop items). */
      const dryAt = dry ? dry.report.steps.length : undefined;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          // Wait before retry
          if (retryDelay > 0) {
            await new Promise((resolve) => setTimeout(resolve, retryDelay));
          }
          logger.info(
            { nodeId: node.id, attempt, maxRetries },
            "Retrying automation step"
          );
        }

        try {
          // LOOP-BINDING GUARD. `context.loop` exists ONLY while a loop
          // dispatches its body (it is deleted right after), so a node that
          // reaches THIS pass with a `{{loop.*}}` reference can never resolve
          // it — it is outside every loop's body (no edge from the loop, a
          // boundary node type between them, or an empty loop that leaked).
          // Left unguarded that resolves to `undefined`: a Zod
          // "expected string, received undefined" at best, and at worst a junk
          // entity/relation written with empty ids. Fail the STEP with the
          // actionable cause instead of letting undefined propagate.
          if (!context.loop) {
            const loopRefs = collectLoopBindingRefs(node.data);
            if (loopRefs.length > 0) {
              throw new Error(
                `Node "${node.id}" (${node.type}) references ${loopRefs
                  .map((r) => `\`${r}\``)
                  .join(
                    ", "
                  )} but is not inside a loop body, so there is no item to bind. Connect it downstream of a loop node (with no switch/delay/nested-loop node in between), or stop referencing {{loop.*}}.`
              );
            }
          }

          // DRY MODE: a step that would write or call is previewed through
          // its own plan half instead of run; every other step runs below,
          // for real (it only reads or computes).
          if (previewEnv && isPreviewedNodeType(node.type)) {
            const previewed = await previewEffectStep(
              node,
              context,
              previewEnv
            );
            output = previewed.output;
            dryPreview = previewed.preview;
            succeeded = true;
            lastError = undefined;
            break; // Exit retry loop
          }

          // UNVERIFIED RUN: a step that writes or reaches outside is held, and
          // records why (decision bc17d17f). Read-only steps run below.
          const held = unverifiedHoldOutput(holdGate, node);
          if (held) {
            output = held;
            succeeded = true;
            lastError = undefined;
            break; // Exit retry loop
          }

          switch (node.type) {
            case "command": {
              // Normalize the LEGACY authored field names (`prompt` / `input`)
              // into the canonical contract BEFORE resolving, so the
              // `resolvedInputs` persisted on the step-run row is the same
              // mapping `executeCommandStep` actually dispatches — otherwise
              // a legacy node records `{}` here while really sending `{input}`.
              const data = normalizeCommandNodeData(
                node.data as Parameters<typeof normalizeCommandNodeData>[0]
              );

              const resolvedInputs = resolveInputMapping(
                data.inputMapping,
                context
              );

              await db
                .update(automationStepRuns)
                .set({ resolvedInputs })
                .where(eq(automationStepRuns.id, stepRun.id));

              // FOLLOW-UP (Wave 3b firewall): `intelligence_commands` has no
              // `approved` column, so there is no per-capability approval-state to
              // gate the command run on here. The command runs an IS task whose
              // pod write-backs remain proposal-governed, and any provider call it
              // makes funnels through Site 1's gate (triggerProviderAction). Full
              // capability-grant/exec-mode gating for commands awaits the gate
              // helper being extracted to a shared package (jobs cannot import
              // @synap/api — circular dep).
              // An IS task is a paid AI dispatch: reserve it first.
              await reserveAiDispatchOrThrow();
              output = await executeCommandStep(
                data,
                context,
                workspaceId,
                ownerId,
                producerAgentUserId
              );
              break;
            }

            case "condition": {
              const data = node.data as { expression: string };
              const result = evaluateCondition(data.expression, context);
              output = { result };

              // Mark nodes on the untaken branch as skipped
              const untakenHandle = result ? "no" : "yes";

              const untakenEdges = getOutEdges(
                flow.edges,
                node.id,
                untakenHandle
              );
              for (const edge of untakenEdges) prunedEdges.add(edge);
              for (const edge of untakenEdges) {
                markDescendantsSkipped(
                  edge.target,
                  flow.edges,
                  skippedNodes,
                  prunedEdges
                );
              }
              break;
            }

            case "delay": {
              const data = node.data as { duration: string };
              const delayMs = parseDuration(data.duration);
              const resumeAt = new Date(Date.now() + delayMs);

              logger.info(
                {
                  nodeId: node.id,
                  duration: data.duration,
                  resumeAt: resumeAt.toISOString(),
                },
                "Delay step — re-enqueueing with startAfter"
              );

              // Record this step as completed
              output = {
                status: "delayed",
                duration: data.duration,
                resumeAfter: resumeAt.toISOString(),
              };

              // Collect all completed node IDs up to this point
              const completedSoFar = [
                ...alreadyCompleted,
                ...sortedNodes
                  .filter((n) => n.type === "trigger" || context.steps[n.id])
                  .map((n) => n.id),
                node.id,
              ];

              // Re-enqueue the rest of the DAG with startAfter, through the one
              // starter — carry runContext (not the raw automationContext) so
              // the resumed invocation reuses this run's session instead of
              // opening a second one. The chain is the run's own: same depth,
              // same root, same self-cycle list.
              await startAutomationRun(
                getBoss(),
                {
                  runId,
                  automationId,
                  workspaceId,
                  cause: causeOfAutomationChain(runContext),
                  runContext: rideAlongOf(runContext),
                  completedNodeIds: completedSoFar,
                  // CONFUSED-DEPUTY GUARD: carry the causal-chain producer across
                  // the delay boundary. Omitting it made the resumed invocation
                  // read `producerAgentUserId` as undefined → the guard saw no
                  // producer → an agent-produced trigger's post-delay THEN-actions
                  // auto-executed ungoverned under the human owner. Thread it so a
                  // `trigger → delay → entity_create` still PROPOSES after resume.
                  producerAgentUserId: chainProducerAgentUserId,
                },
                { startAfter: resumeAt }
              );
              // Suspended, not finished — leave the session open across the delay.
              runSuspended = true;

              // Mark step as completed and return early — execution will resume after delay
              context.steps[node.id] = { output: forLaterSteps(output) };
              stepsCompleted++;

              await db
                .update(automationStepRuns)
                // jsonb column accepts any JSON; cast satisfies the Record type.
                .set({
                  status: "completed",
                  output: output as Record<string, unknown>,
                  completedAt: new Date(),
                })
                .where(eq(automationStepRuns.id, stepRun.id));

              // Update run to show partial progress
              await db
                .update(automationRuns)
                .set({ stepsCompleted })
                .where(eq(automationRuns.id, runId));

              // Freeze the branch decisions made BEFORE the suspension — the
              // resumed invocation unions its own on top.
              await persistPathTaken();
              // The delay node exits the walk early — drain its diagnostics
              // here or they are lost with the suspension.
              await persistStepDiagnostics(
                stepRun.id,
                stepDiagnostics,
                node.id
              );

              return {}; // Exit — execution resumes after delay
            }

            case "output": {
              const data = node.data as {
                label?: string;
                outputType: string;
                config: Record<string, unknown>;
              };

              const resolvedConfig = deepResolveTemplates(
                data.config,
                context
              ) as Record<string, unknown>;

              await db
                .update(automationStepRuns)
                .set({ resolvedInputs: resolvedConfig })
                .where(eq(automationStepRuns.id, stepRun.id));

              output = await executeOutputStep(
                data,
                context,
                workspaceId,
                runContext,
                ownerId,
                actingUserId,
                { nodeId: node.id, stepRunId: stepRun.id },
                run?.subjectEntityId,
                producerAgentUserId,
                ensureRunSession
              );
              break;
            }

            case "loop": {
              const data = node.data as {
                iteratorExpression: string;
                itemVariable: string;
              };

              // Resolve the collection to iterate over
              const collection = resolveReferencePath(
                data.iteratorExpression,
                context
              );
              const rawItems = Array.isArray(collection) ? collection : [];
              // Hard cap loop width. A loop child may be `playbook_run` (each spawns
              // a session + IS dispatch), and the iterator is an arbitrary context
              // path (could resolve a large fetch/trigger array) — without a cap a
              // single run could fan out into thousands of paid IS dispatches.
              // Aligned with the query-node limit (100).
              const MAX_LOOP_ITERATIONS =
                AI_DISPATCH_GUARDRAILS.maxLoopIterations;
              const items = rawItems.slice(0, MAX_LOOP_ITERATIONS);
              if (rawItems.length > MAX_LOOP_ITERATIONS) {
                logger.warn(
                  {
                    nodeId: node.id,
                    requested: rawItems.length,
                    cap: MAX_LOOP_ITERATIONS,
                  },
                  "loop: iteration count exceeds cap — truncating"
                );
              }

              // The loop owns the CONTIGUOUS chain of SUPPORTED body nodes reachable
              // from it (LOOP_BODY_NODE_TYPES) — traversal STOPS at any node type
              // NOT in that set (switch, delay, a nested loop, sub_automation, …).
              // Those are BOUNDARIES: not owned by the loop, so they are neither
              // dispatched per-item nor marked skipped — they run ONCE in the main
              // topological pass. `condition`/`skill`/`capability` ARE body types:
              // a per-item `condition` filters this item (continue-semantics), and
              // skill/capability dispatch per item (MAX_LOOP_ITERATIONS caps the
              // paid IS/provider fan-out). This keeps a per-item body (e.g.
              // messages_query → condition → skill → entity_create) working while
              // never silently dropping downstream branch/merge/post-loop logic.
              // Computed BEFORE the empty-collection check because both the empty
              // and non-empty paths must suppress these nodes from the main pass.
              const bodyNodeIds = computeLoopBodyNodeIds(
                flow.nodes,
                flow.edges,
                node.id
              );

              // A loop that owns NOTHING is authoring breakage, not a no-op: the
              // per-item pass dispatches zero children (fast + green) while every
              // node that was MEANT to be the body leaks into the main pass with
              // no `context.loop`. Surfaced in the log and in the step output
              // (`bodyNodeCount`) so a run that "succeeded in 2ms" is legible.
              if (bodyNodeIds.size === 0) {
                logger.warn(
                  {
                    nodeId: node.id,
                    itemCount: items.length,
                  },
                  "loop: no body nodes reachable — the loop will dispatch nothing (check the loop's out-edges / that the body node types are loop-dispatchable)"
                );
              }

              // Empty collection: the loop dispatches nothing — but its body nodes
              // must STILL be suppressed from the main topological pass, exactly as
              // on the non-empty path (see the `skippedNodes` population after the
              // per-item loop). Without this, an empty loop leaks each body node into
              // the main pass, where it runs ONCE with no `context.loop` — resolving
              // `loop.item.*` to undefined (Zod errors, and worse: junk entities /
              // relations written with empty ids). Mark-then-break keeps the empty
              // path consistent with the non-empty one.
              if (items.length === 0) {
                for (const childId of bodyNodeIds) {
                  skippedNodes.add(childId);
                }
                output = {
                  status: "empty_collection",
                  itemCount: 0,
                  bodyNodeCount: bodyNodeIds.size,
                };
                break;
              }
              // Already topologically sorted — filter preserves the order so a
              // child's inputs (earlier nodes in the chain) run before it.
              const bodyNodes = sortedNodes.filter((n) =>
                bodyNodeIds.has(n.id)
              );

              // Execute the body subgraph for each item
              const iterationResults: unknown[] = [];
              // Set when the AI dispatch budget refuses an item: that item and
              // every later one are skipped, and the step is refused below
              // with the count — never a silent truncation.
              let aiCapped: { reason: AiCapReason; atItem: number } | null =
                null;
              for (let i = 0; i < items.length; i++) {
                if (aiCapped) break;
                // Set loop context
                context.loop = { item: items[i], index: i };

                // When a per-item `condition` filters THIS item out, we skip the
                // remaining body nodes for this item ONLY (continue the outer
                // for-loop). Signalled by this flag rather than a labeled break so
                // the per-item error handling (try/catch) stays intact.
                let itemFiltered = false;

                for (const childNode of bodyNodes) {
                  // AI dispatch budget, counted across iterations. A refusal
                  // stops THIS item and every later one (see `aiCapped`).
                  const childIsAi = isAiDispatchNode(childNode);
                  // A dry run dispatches nothing: it reserves no budget.
                  if (childIsAi && !dry) {
                    const r = await aiBudget.reserve();
                    if (!r.ok) {
                      aiCapped = { reason: r.reason, atItem: i };
                      break;
                    }
                  }
                  try {
                    let childOutput: unknown = {};

                    // DRY MODE: a body step that would write or call is
                    // previewed, as in the main pass; the rest run below.
                    if (previewEnv && isPreviewedNodeType(childNode.type)) {
                      const previewed = await previewEffectStep(
                        childNode,
                        context,
                        previewEnv
                      );
                      recordDry(previewed.preview);
                      iterationResults.push({
                        iteration: i,
                        nodeId: childNode.id,
                        output: previewed.output,
                      });
                      context.steps[`${childNode.id}_iter${i}`] = {
                        output: previewed.output,
                      };
                      context.steps[childNode.id] = {
                        output: previewed.output,
                      };
                      continue;
                    }

                    // UNVERIFIED RUN: a body step that writes is held, as in
                    // the main pass.
                    const childHeld = unverifiedHoldOutput(holdGate, childNode);
                    if (childHeld) {
                      iterationResults.push({
                        iteration: i,
                        nodeId: childNode.id,
                        output: childHeld,
                      });
                      context.steps[`${childNode.id}_iter${i}`] = {
                        output: childHeld,
                      };
                      context.steps[childNode.id] = { output: childHeld };
                      continue;
                    }

                    switch (childNode.type) {
                      case "command":
                        childOutput = await executeCommandStep(
                          childNode.data as Parameters<
                            typeof executeCommandStep
                          >[0],
                          context,
                          workspaceId,
                          ownerId,
                          producerAgentUserId
                        );
                        break;
                      case "output":
                        childOutput = await executeOutputStep(
                          childNode.data as OutputNodeDef["data"],
                          context,
                          workspaceId,
                          runContext,
                          ownerId,
                          actingUserId,
                          { nodeId: childNode.id, stepRunId: stepRun.id },
                          run?.subjectEntityId,
                          producerAgentUserId,
                          ensureRunSession
                        );
                        break;
                      case "condition": {
                        // PER-ITEM FILTER (continue-semantics). Evaluate the
                        // condition against THIS item's context and, when false,
                        // skip the rest of THIS item's body — do NOT touch
                        // `skippedNodes` (that is the main-pass path that prunes
                        // for the WHOLE run). Nodes AFTER the condition in the body
                        // chain simply don't run for this item.
                        const { expression } = childNode.data as {
                          expression: string;
                        };
                        const result = evaluateCondition(expression, context);
                        childOutput = { result };
                        if (!result) itemFiltered = true;
                        break;
                      }
                      case "skill":
                        childOutput = await executeSkillNode(
                          childNode.data as {
                            skillId?: string;
                            inputMapping?: Record<string, string>;
                          },
                          context,
                          {
                            workspaceId,
                            ownerId,
                            producerAgentUserId,
                            automationRun,
                            asksFirstWrites,
                          }
                        );
                        break;
                      case "capability":
                        childOutput = await executeCapabilityNode(
                          childNode.data as {
                            capabilityId?: string;
                            verbId?: string;
                            need?: string;
                            inputMapping?: Record<string, string>;
                            connectionSelector?: {
                              connectionId?: string;
                              contextObjectId?: string;
                            };
                            connectionId?: string;
                          },
                          context,
                          {
                            workspaceId,
                            ownerId,
                            producerAgentUserId,
                            triggerConnectionId,
                            automationRun,
                            asksFirstWrites,
                          }
                        );
                        break;
                      case "playbook_run":
                        childOutput = await executePlaybookRun(
                          childNode.data as {
                            playbookId?: string;
                            playbookName?: string;
                            paramsMapping?: Record<string, string>;
                            agentType?: string;
                            goalOverride?: string;
                            projectId?: string;
                            trackId?: string;
                            handToAgentId?: string;
                            parentSessionId?: string;
                            mode?: PlaybookRunMode;
                            worker?: PlaybookRunWorkerSpec;
                          },
                          context,
                          workspaceId,
                          ownerId,
                          automationContext,
                          producerAgentUserId,
                          { nodeId: childNode.id, stepRunId: stepRun.id }
                        );
                        // Skipped / reused / proposed: no agent started.
                        if (childIsAi && dispatchedNothing(childOutput)) {
                          await aiBudget.release();
                        }
                        break;
                      case "messages_query":
                        childOutput = await executeMessagesQueryStep(
                          childNode.data as {
                            subjectEntityId?: string;
                            channelId?: string;
                            limit?: number;
                            scope?: string;
                            channelTypes?: string[];
                            branchPurpose?: string;
                            includeDocuments?: boolean;
                          },
                          context,
                          workspaceId,
                          ownerId,
                          readScope
                        );
                        await sayLeftOut(childOutput);
                        break;
                      case "runs_query":
                        childOutput = await executeRunsQueryStep(
                          childNode.data as {
                            automationId?: string;
                            status?: string;
                            since?: string;
                            subjectEntityId?: string;
                            limit?: number;
                            includeSteps?: boolean;
                          },
                          context,
                          workspaceId,
                          ownerId
                        );
                        break;
                      case "proposals_query":
                        childOutput = await executeProposalsQueryStep(
                          childNode.data as {
                            status?: string;
                            targetType?: string;
                            changeType?: string;
                            correlationId?: string;
                            sessionId?: string;
                            proposalIds?: string | string[];
                            since?: string;
                            limit?: number;
                          },
                          context,
                          workspaceId,
                          ownerId
                        );
                        break;
                      case "query":
                        childOutput = await executeQueryStep(
                          childNode.data as {
                            profileSlug?: string;
                            filters?: unknown;
                            filter?: string | Record<string, unknown>;
                            limit: number;
                            scope?: string;
                            orderBy?: string;
                            orderDir?: string;
                          },
                          context,
                          workspaceId,
                          ownerId,
                          ruleProjectId,
                          readScope
                        );
                        // What this pass left out, added up on the loop's row.
                        if (!dry && ownerId)
                          await addNotShared(
                            stepRun.id,
                            (await countNotShared(
                              childNode.data as QueryStepData,
                              context,
                              workspaceId,
                              ownerId,
                              ruleProjectId,
                              readScope
                            ).catch((err: unknown) => {
                              logger.warn(
                                { err, runId },
                                "Counting what a list left out failed"
                              );
                              return 0;
                            })) ?? 0
                          );
                        break;
                      case "fetch":
                        childOutput = await executeFetchStep(
                          childNode.data as {
                            method: string;
                            url: string;
                            headers: Record<string, string>;
                            body: string;
                          },
                          context,
                          ownerId,
                          {
                            workspaceId,
                            producerAgentUserId,
                            governedAgentUserId: runContext.actorAgentUserId,
                            asksFirstWrites,
                            asksFirstFiling: {
                              automationId,
                              automationRunId: runId,
                              correlationId: runContext.rootRunId,
                              sessionId: runContext.focusSessionId,
                              openSession: ensureRunSession,
                              stepRunId: stepRun.id,
                              nodeId: childNode.id,
                              loopIndex: context.loop?.index,
                            },
                          }
                        );
                        break;
                      case "transform":
                        childOutput = executeTransformStep(
                          childNode.data as { expression: string },
                          context
                        );
                        break;
                      // Pure functions of THIS item's context (L-loop): a
                      // per-record sum or "A, else B", read by the body nodes
                      // after it as {{steps.<id>.output.result}} (compute)
                      // or {{steps.<id>.output.value}} (select).
                      case "compute":
                        childOutput = executeComputeStep(
                          childNode.data as Parameters<
                            typeof executeComputeStep
                          >[0],
                          context
                        );
                        break;
                      case "select":
                        childOutput = executeSelectStep(
                          childNode.data as Parameters<
                            typeof executeSelectStep
                          >[0],
                          context
                        );
                        break;
                      default:
                        throw new Error(
                          `Loop child node type "${childNode.type}" is not supported inside a loop`
                        );
                    }

                    iterationResults.push({
                      iteration: i,
                      nodeId: childNode.id,
                      output: childOutput,
                    });
                    if (dry)
                      recordDry({
                        nodeId: childNode.id,
                        nodeType: childNode.type,
                        label: nodeLabel(childNode),
                        status: "ran",
                        summary: describeReadStep(childNode, childOutput),
                        output: capPreviewValue(childOutput),
                        approval: "none",
                        actType: "unknown",
                        iteration: i,
                      });

                    // Store under BOTH the per-iteration key AND the plain id, so
                    // a later node in the SAME iteration can reference it as
                    // {{steps.<id>.output...}} (the natural authoring form).
                    const next = { output: forLaterSteps(childOutput) };
                    context.steps[`${childNode.id}_iter${i}`] = next;
                    context.steps[childNode.id] = next;

                    // Per-item filter tripped false → skip the rest of THIS item's
                    // body (the condition's output is already recorded above).
                    if (itemFiltered) break;
                  } catch (err) {
                    logger.error(
                      { err, nodeId: childNode.id, iteration: i },
                      "Loop child step failed"
                    );
                    iterationResults.push({
                      iteration: i,
                      nodeId: childNode.id,
                      error: err instanceof Error ? err.message : "unknown",
                    });
                    recordDry({
                      ...(previewOfError(err) ?? {
                        nodeId: childNode.id,
                        nodeType: childNode.type,
                        label: nodeLabel(childNode),
                        summary: "Would fail here for this item.",
                        approval: "none" as const,
                        actType: "unknown" as const,
                      }),
                      status: "failed",
                      error: err instanceof Error ? err.message : "unknown",
                      iteration: i,
                    });
                    // The body is a dependent chain — abort the rest of THIS
                    // item's steps and move to the next item.
                    break;
                  }
                }
              }

              // Clear loop context
              delete context.loop;

              // Mark body nodes as completed so the main loop skips them
              for (const childId of bodyNodeIds) {
                skippedNodes.add(childId);
              }

              // The budget refused an item: refuse the STEP with the reason and
              // the count, so the run cannot read "completed" as if every item
              // ran. A policy block — never retried, and the run settles
              // `blocked_by_policy` unless a real error is mixed in.
              if (aiCapped) {
                throw new AiDispatchCapError(
                  aiCapped.reason,
                  aiCapMessage({
                    reason: aiCapped.reason,
                    perRun: aiBudget.perRun,
                    perDay: aiBudget.perDay,
                    usedToday: aiBudget.usedToday,
                    skippedItems: items.length - aiCapped.atItem,
                    totalItems: rawItems.length,
                  })
                );
              }

              // Why a rule was quiet: things left out for an earlier no.
              const declinedCount = iterationResults.filter(
                (r) =>
                  (r as { output?: { reason?: unknown } }).output?.reason ===
                  AUTOMATION_SKIP_REASONS.declinedUnchanged
              ).length;
              output = {
                status: "completed",
                itemCount: items.length,
                ...(declinedCount > 0 ? { declinedCount } : {}),
                bodyNodeCount: bodyNodeIds.size,
                results: iterationResults,
              };
              break;
            }

            case "transform": {
              const data = node.data as { expression: string };
              output = executeTransformStep(data, context);
              break;
            }

            case "fetch": {
              const data = node.data as {
                method: string;
                url: string;
                headers: Record<string, string>;
                body: string;
              };
              output = await executeFetchStep(data, context, ownerId, {
                workspaceId,
                producerAgentUserId,
                governedAgentUserId: runContext.actorAgentUserId,
                asksFirstWrites,
                asksFirstFiling: {
                  automationId,
                  automationRunId: runId,
                  correlationId: runContext.rootRunId,
                  sessionId: runContext.focusSessionId,
                  openSession: ensureRunSession,
                  stepRunId: stepRun.id,
                  nodeId: node.id,
                  loopIndex: context.loop?.index,
                },
              });
              break;
            }

            case "query": {
              const data = node.data as QueryStepData;
              output = await executeQueryStep(
                data,
                context,
                workspaceId,
                ownerId,
                ruleProjectId,
                readScope
              );
              if (!dry && ownerId)
                await persistNotListed(stepRun.id, () =>
                  countNotListed(
                    data,
                    context,
                    workspaceId,
                    ownerId,
                    ruleProjectId,
                    workspaceId,
                    readScope
                  )
                );
              if (!dry && ownerId) {
                const notShared = await persistNotListed(
                  stepRun.id,
                  () =>
                    countNotShared(
                      data,
                      context,
                      workspaceId,
                      ownerId,
                      ruleProjectId,
                      readScope
                    ),
                  NOT_SHARED_KEY
                );
                // Told to its person once, as a conversation left out is. A
                // count that failed is said on the run, as unknown.
                if (notShared)
                  await tellLeftOut({
                    automationId,
                    ownerId,
                    workspaceId: workspaceId ?? null,
                    what: "records",
                  });
              }
              break;
            }

            case "entity_read": {
              output = await executeEntityReadStep(
                node.data as { entityId: string },
                context,
                workspaceId,
                ownerId,
                readScope
              );
              break;
            }

            case "related_entities": {
              output = await executeRelatedEntitiesStep(
                node.data as {
                  entityId: string;
                  direction?: "outbound" | "inbound" | "both";
                  relationTypes?: string[];
                  propertyEquals?: Record<string, unknown>;
                  propertyAnyEquals?: Record<string, unknown[]>;
                  excludeEntityId?: string;
                  limit?: number;
                },
                context,
                workspaceId,
                ownerId,
                readScope
              );
              await addNotShared(stepRun.id, notSharedOf(output));
              break;
            }

            case "guard": {
              output = executeGuardStep(
                node.data as GuardNodeDef["data"],
                context
              );
              break;
            }

            case "compute": {
              output = executeComputeStep(
                node.data as {
                  operation:
                    | "add"
                    | "subtract"
                    | "multiply"
                    | "divide"
                    | "coalesce"
                    | "now";
                  left?: unknown;
                  right?: unknown;
                  values?: unknown[];
                },
                context
              );
              break;
            }

            case "select": {
              output = executeSelectStep(
                node.data as {
                  when: unknown;
                  ifTrue: unknown;
                  ifFalse: unknown;
                },
                context
              );
              break;
            }

            case "claim": {
              output = await executeClaimStep(
                node.data as { namespace: string; key: string },
                context,
                workspaceId,
                runId
              );
              break;
            }

            case "messages_query": {
              const data = node.data as {
                subjectEntityId?: string;
                channelId?: string;
                limit?: number;
                scope?: string;
                channelTypes?: string[];
                branchPurpose?: string;
                includeDocuments?: boolean;
              };
              output = await executeMessagesQueryStep(
                data,
                context,
                workspaceId,
                ownerId,
                readScope
              );
              await sayLeftOut(output);
              break;
            }

            case "runs_query": {
              output = await executeRunsQueryStep(
                node.data as {
                  automationId?: string;
                  status?: string;
                  since?: string;
                  subjectEntityId?: string;
                  limit?: number;
                  includeSteps?: boolean;
                },
                context,
                workspaceId,
                ownerId
              );
              break;
            }

            case "proposals_query": {
              output = await executeProposalsQueryStep(
                node.data as {
                  status?: string;
                  targetType?: string;
                  changeType?: string;
                  correlationId?: string;
                  sessionId?: string;
                  proposalIds?: string | string[];
                  since?: string;
                  limit?: number;
                },
                context,
                workspaceId,
                ownerId
              );
              break;
            }

            case "switch": {
              const data = node.data as {
                expression: string;
                cases: Array<{ value: string; label: string }>;
              };

              // Resolve the switch expression
              const resolvedValue = resolveTemplate(data.expression, context);

              // Find the matching case
              const matchedCase = (data.cases ?? []).find(
                (c) => c.value === resolvedValue
              );
              const matched = matchedCase?.value ?? null;

              output = { matched, value: resolvedValue };

              // Skip descendants of all non-matching case branches
              // Each case's edges have sourceHandle === case.value
              for (const c of data.cases ?? []) {
                if (c.value !== matched) {
                  const caseEdges = getOutEdges(flow.edges, node.id, c.value);
                  for (const edge of caseEdges) prunedEdges.add(edge);
                  for (const edge of caseEdges) {
                    markDescendantsSkipped(
                      edge.target,
                      flow.edges,
                      skippedNodes,
                      prunedEdges
                    );
                  }
                }
              }

              // If no case matched, skip all outgoing edges
              if (matched === null) {
                const allOutEdges = getOutEdges(flow.edges, node.id);
                for (const edge of allOutEdges) prunedEdges.add(edge);
                for (const edge of allOutEdges) {
                  markDescendantsSkipped(
                    edge.target,
                    flow.edges,
                    skippedNodes,
                    prunedEdges
                  );
                }
              }
              break;
            }

            case "skill": {
              output = await executeSkillNode(
                node.data as {
                  skillId?: string;
                  inputMapping?: Record<string, string>;
                },
                context,
                {
                  workspaceId,
                  ownerId,
                  stepRun,
                  producerAgentUserId,
                  automationRun,
                  asksFirstWrites,
                }
              );
              break;
            }

            case "capability": {
              // ── Typed/governed Tool → Verb step (Process builder) ─────────────
              // A `capability` node is the structured sibling of the `skill` node:
              // the author picks a Tool (capabilityId) and a Verb on it (verbId).
              // A verb is BACKED BY A SKILL — its `id` is the requiring skill's
              // NAME (see ToolVerbCatalogEntry.id in schema/tools.ts). Dispatch
              // routes verb → the canonical `executeCapability` router (via the
              // in-process IoC slot), which resolves the backing skill, GATES, and runs
              // ALL 3 tiers (builtin / declarative / code) + a 1-of-N connection
              // selector. No parallel governance, no new tables: the router IS the
              // executor; the gate IS the door.
              output = await executeCapabilityNode(
                node.data as {
                  capabilityId?: string;
                  verbId?: string;
                  need?: string;
                  inputMapping?: Record<string, string>;
                  connectionSelector?: {
                    connectionId?: string;
                    contextObjectId?: string;
                  };
                  connectionId?: string;
                },
                context,
                {
                  workspaceId,
                  ownerId,
                  stepRun,
                  producerAgentUserId,
                  triggerConnectionId,
                  automationRun,
                  asksFirstWrites,
                }
              );
              // The tool that lists records leaves out what the `query` step of
              // a run of the space does: it takes no `readScope`, so none is
              // counted with. A space named in its inputs was chosen: nothing
              // to say.
              const tool = node.data as {
                verbId?: string;
                inputMapping?: Record<string, string>;
              };
              if (!dry && ownerId && tool.verbId === LIST_TOOL)
                await persistNotListed(stepRun.id, async () => {
                  const asked = resolveInputMapping(
                    tool.inputMapping ?? {},
                    context
                  ) as unknown as QueryStepData & { workspaceId?: unknown };
                  return asked.workspaceId && asked.scope !== "pod"
                    ? 0
                    : countNotListed(
                        asked,
                        context,
                        workspaceId,
                        ownerId,
                        ruleProjectId,
                        asked.scope === "pod" ? null : workspaceId
                      );
                });
              break;
            }

            case "sub_automation": {
              const data = node.data as {
                automationId?: string;
                payloadMapping?: Record<string, string>;
              };

              const targetId = data.automationId;
              if (!targetId)
                throw new Error("sub_automation node has no automationId");

              // Nesting guard (MAX_AUTOMATION_NESTING, its own limit) and the
              // self-cycle guard. The child is one link deeper in this run's
              // chain, so its writes still count toward the chain cap.
              const childRunId = randomUUID();
              const nested = nestedRunChain(automationContext, {
                runId: childRunId,
                automationId: targetId,
              });
              if (!nested.ok) throw new Error(nested.reason);

              // Resolve payload
              const payloadMapping = data.payloadMapping ?? {};
              const resolvedPayload = resolveInputMapping(
                payloadMapping,
                context
              );

              // Create a child run record.
              //
              // The child's subject is its OWN resolved payload's `entityId` when
              // the author mapped one — this is the flagship "cron parent →
              // for-each-client → per-client child" shape, where the loop item
              // maps onto `entityId` and each child must route to ITS client's
              // channel. With no per-child subject mapped, the child inherits the
              // parent run's subject: a chained automation is still "about" the
              // same entity. NULL (a bare cron parent with no mapping) correctly
              // degrades per_entity to the per-type feed.
              const childSubjectEntityId =
                subjectEntityIdFromPayload(resolvedPayload) ??
                run?.subjectEntityId;

              // The child runs as ITS owner, on the input this flow maps, so
              // only the same person's automation may be started from here,
              // and only while that person still holds the child's space
              // (`samePersonOwns`, `automationOwnerHasSpaceAccess`). Checked
              // before the child run is written; the save doors refuse it too.
              const childAutomation = await db.query.automations.findFirst({
                where: eq(automations.id, targetId),
              });
              if (!childAutomation) {
                throw new Error(
                  `sub_automation: target automation ${targetId} not found`
                );
              }
              if (
                !(await samePersonOwns(db, ownerId, childAutomation.createdBy))
              ) {
                throw new Error(SUB_AUTOMATION_OTHER_OWNER);
              }
              if (
                !(await automationOwnerHasSpaceAccess(db, {
                  ownerId,
                  workspaceId: childAutomation.workspaceId,
                }))
              ) {
                throw new Error(SUB_AUTOMATION_SPACE_LEFT);
              }

              await db.insert(automationRuns).values({
                id: childRunId,
                automationId: targetId,
                workspaceId,
                subjectEntityId: childSubjectEntityId,
                triggeredBy: "automation",
                status: "running",
                triggerPayload: resolvedPayload,
                startedAt: new Date(),
              });

              // Execute synchronously
              const childOutput = await executeAutomationFlow({
                automationId: targetId,
                runId: childRunId,
                workspaceId,
                ownerId: childAutomation.createdBy,
                payload: resolvedPayload,
                automationContext: {
                  ...automationContext,
                  ...nested.chain,
                  // A parent judged under an agent's rules (or asked for by
                  // one) hands that agent down: its payload steers the child,
                  // so an AGENT's approved child never runs on its owner's
                  // rights for a parent flow no person approved
                  // (`resolveAutomationPrincipal`). A person's own child
                  // automation is judged as that person, as before 0466.
                  requestedByAgentUserId:
                    automationContext.requestedByAgentUserId ??
                    automationContext.actorAgentUserId ??
                    null,
                },
                // The producer stays in the causal chain across sub_automation
                // delegation — a chained child's THEN-actions are still governed
                // against the agent that fired the ROOT trigger.
                producerAgentUserId: chainProducerAgentUserId,
              });

              // Return the child automation's output DIRECTLY (flat) — one rule.
              output = childOutput;
              break;
            }

            case "playbook_run": {
              const data = node.data as {
                playbookId?: string;
                playbookName?: string;
                paramsMapping?: Record<string, string>;
                /** Agent selector (`agents.slug`); absent ⇒ default orchestrator. */
                agentType?: string;
                /** The rule's own goal for the spawned session; absent ⇒ the playbook's. */
                goalOverride?: string;
                /** Filing: the project / track the session is born into. */
                projectId?: string;
                trackId?: string;
                /** Hand-off: the agent user id the session is handed to. */
                handToAgentId?: string;
                /** A session's worker: the session its runs are children of. */
                parentSessionId?: string;
                /** `"appointment"` ⇒ a `scheduled` session; `"propose"` ⇒ a
                 *  governed proposal only (see `executePlaybookRun`). */
                mode?: PlaybookRunMode;
                /** Stage worker spec (work model L4); absent ⇒ ordinary run. */
                worker?: PlaybookRunWorkerSpec;
              };

              if (!data.playbookId && !data.playbookName)
                throw new Error(
                  "playbook_run node has no playbookId or playbookName"
                );

              // A run-mode playbook starts an agent: reserve it first.
              const topIsAi = isAiDispatchNode(node);
              if (topIsAi) await reserveAiDispatchOrThrow();

              output = await executePlaybookRun(
                {
                  playbookId: data.playbookId,
                  playbookName: data.playbookName,
                  paramsMapping: data.paramsMapping,
                  // Forwarded EXPLICITLY: this call site rebuilds the object
                  // field-by-field, so an unlisted node field is dropped here even
                  // though it survives the loop-child path's wholesale cast.
                  agentType: data.agentType,
                  // Same hazard, same fix — an unlisted field is dropped HERE
                  // while the loop-child path's wholesale cast keeps it, so the
                  // identical node would carry the rule's goal inside a loop and
                  // silently fall back to the playbook's at the top level.
                  goalOverride: data.goalOverride,
                  // Same hazard, same fix: an unlisted filing field is dropped
                  // HERE while the loop-child path's wholesale cast keeps it, so
                  // a worker's session would be project/track-filed inside a loop
                  // and silently unfiled at the top level. Pinned by
                  // `steps/__tests__/playbook-run-filing.test.ts`.
                  projectId: data.projectId,
                  trackId: data.trackId,
                  // Same hazard, same fix: a scheduled playbook's single-node
                  // flow reaches THIS path, so a dropped hand-off here would
                  // start the run with the playbook's own executor and nobody
                  // on the roster. Pinned by `playbook-run-mode-honoured.tripwire`.
                  handToAgentId: data.handToAgentId,
                  // Same hazard, same fix: a SESSION's worker reaching the
                  // TOP-LEVEL path without this line would start runs that are
                  // nobody's children (no `spawned_from`) and keep running
                  // after its session closed, while the identical node inside
                  // a loop kept its parent. Pinned by
                  // `playbook-run-mode-honoured.tripwire` and
                  // `steps/__tests__/playbook-run-parent-session.test.ts`.
                  parentSessionId: data.parentSessionId,
                  // Same hazard, same fix: without this line an `appointment`
                  // node reaching the TOP-LEVEL path would silently execute as a
                  // RUN — dispatching an agent at a session the human was meant
                  // to open — while the identical node inside a loop behaved
                  // correctly. Forwarded explicitly, and pinned by
                  // `steps/__tests__/playbook-run-appointment.test.ts`.
                  mode: data.mode,
                  // Same hazard, same fix: a worker node reaching the TOP-LEVEL
                  // path without this line would run as an ordinary playbook —
                  // no backlog, no stale check, a per_moment batch collapsed to
                  // one subject-less run with no targets — while the identical
                  // node inside a loop kept its spec. Forwarded WHOLE (one
                  // field). Pinned by `playbook-run-mode-honoured.tripwire`.
                  worker: data.worker,
                },
                context,
                workspaceId,
                ownerId,
                automationContext,
                producerAgentUserId,
                { nodeId: node.id, stepRunId: stepRun.id }
              );
              if (topIsAi && dispatchedNothing(output)) {
                await aiBudget.release();
              }
              break;
            }
          }

          // Step succeeded
          succeeded = true;
          lastError = undefined;
          break; // Exit retry loop
        } catch (err) {
          lastError = err;
          const decision = decideStepRetry(err, attempt, maxRetries);
          if (!decision.retry && decision.reason === "non-retryable") {
            logger.warn(
              {
                err,
                nodeId: node.id,
                attempt,
                maxRetries,
                attemptsSkipped: maxRetries - attempt,
              },
              "Automation step failed with a NON-RETRYABLE error — stopping early instead of burning the remaining attempts"
            );
            break;
          }
          if (decision.retry) {
            logger.warn(
              { err, nodeId: node.id, attempt, maxRetries },
              "Automation step failed — will retry"
            );
          }
        }
      } // end retry loop

      // Record what resolved to nothing — on the SUCCESS path too. That is the
      // whole point: the 2026-07-27 failure was a run in which every step
      // "succeeded" while its references silently emptied out.
      await persistStepDiagnostics(stepRun.id, stepDiagnostics, node.id);

      if (succeeded && dry) {
        context.steps[node.id] = { output: forLaterSteps(output) };
        stepsCompleted++;
        recordDry(
          dryPreview ?? {
            nodeId: node.id,
            nodeType: node.type,
            label: nodeLabel(node),
            status: "ran",
            summary: describeReadStep(node, output),
            output: capPreviewValue(output),
            approval: "none",
            actType: "unknown",
          },
          dryAt,
          stepDiagnostics
        );
      } else if (succeeded) {
        // Record step output
        context.steps[node.id] = { output: forLaterSteps(output) };
        // A held step did nothing, and its row says so. A loop or a child
        // automation that held one may have done the rest: it stays completed,
        // so a resumed run never repeats it.
        const stepHeld =
          runContext.unverified === true &&
          node.type !== "loop" &&
          node.type !== "sub_automation" &&
          wasHeldUnverified(output);
        if (!stepHeld) stepsCompleted++;

        await db
          .update(automationStepRuns)
          // jsonb column accepts any JSON (object/array/scalar); cast for the type.
          .set({
            status: stepHeld ? "blocked_by_policy" : "completed",
            ...(stepHeld ? { errorMessage: UNVERIFIED_STEP_REASON } : {}),
            output: output as Record<string, unknown>,
            completedAt: new Date(),
            ...aiUsageColumns(aiUsage),
          })
          .where(eq(automationStepRuns.id, stepRun.id));
      } else {
        // All attempts failed
        stepsFailed++;
        const errorMessage = describeLedgerError(lastError);
        firstFailureMessage ??= errorMessage;

        // A governance policy-block (or the older workflow-guard precondition
        // halt) is a deliberate NON-PROCEED verdict, not a broken step — record it
        // as `blocked_by_policy` (calm ochre governance outcome) instead of
        // `failed` (red error). The errorMessage still carries the human reason.
        const blockedByPolicy =
          isPolicyBlocked(lastError) || isWorkflowGuardBlocked(lastError);
        if (blockedByPolicy) stepsBlockedByPolicy++;

        if (dry) {
          recordDry(
            {
              ...(previewOfError(lastError) ?? {
                nodeId: node.id,
                nodeType: node.type,
                label: nodeLabel(node),
                summary: "The run would fail here.",
                approval: blockedByPolicy
                  ? ("blocked" as const)
                  : ("none" as const),
                actType: "unknown" as const,
              }),
              status: "failed",
              error: errorMessage,
            },
            dryAt,
            stepDiagnostics
          );
          if (!continueOnError) break;
          context.steps[node.id] = { output: { error: errorMessage } };
          continue;
        }

        logger.error(
          { err: lastError, nodeId: node.id, runId, blockedByPolicy },
          blockedByPolicy
            ? "Automation step blocked by policy"
            : "Automation step failed"
        );

        await db
          .update(automationStepRuns)
          .set({
            status: blockedByPolicy ? "blocked_by_policy" : "failed",
            errorMessage,
            completedAt: new Date(),
            ...aiUsageColumns(aiUsage),
          })
          .where(eq(automationStepRuns.id, stepRun.id));

        if (!continueOnError) {
          // Stop execution on failure (fail-fast)
          break;
        }

        // continueOnError: record empty output and keep walking the DAG
        logger.info(
          { nodeId: node.id, runId },
          "Step failed but continueOnError=true — continuing execution"
        );
        context.steps[node.id] = { output: { error: errorMessage } };
      }
    }

    // The node walk is over (normally, or via the fail-fast `break`) — record
    // the path it took before writing the terminal verdict.
    await persistPathTaken();

    // Did this run hold a step (its own, a loop item's, a child automation's)?
    const heldUnverified =
      runContext.unverified === true &&
      Object.values(context.steps).some((s) => wasHeldUnverified(s.output));

    // Build outputSummary from the last completed step with output
    const completedStepEntries = Object.entries(context.steps);
    const lastCompletedWithOutput = completedStepEntries
      .reverse()
      .find(([, s]) => {
        if (s.output == null) return false;
        // Post-flatten a step's output can be a scalar (string/number) — still a
        // valid "last output"; only an empty object counts as no-output.
        if (typeof s.output === "object")
          return Object.keys(s.output).length > 0;
        return true;
      });
    const outputSummary: Record<string, unknown> | null =
      lastCompletedWithOutput
        ? {
            lastStepOutput: lastCompletedWithOutput[1].output,
            stepsCompleted,
            // `held`: read by the run that started this one as a step.
            ...(stepsFailed === 0 && heldUnverified
              ? { status: "unverified", held: true }
              : { status: stepsFailed > 0 ? "failed" : "completed" }),
          }
        : null;

    // Update run with final status. Guarded on status='running' so a late
    // writer can never overwrite a verdict the finalizer/reaper already
    // recorded (an unguarded write here was the retry-overwrite hole).
    // A run whose ONLY failures were governance policy-blocks reads as the calm
    // `blocked_by_policy` outcome; any genuine transport/infra error mixed in
    // keeps it the red `failed` — an actual error still needs the failed lens.
    // A run with a held step is `blocked_by_policy` too: nothing broke, and it
    // did not do what its automation says.
    const settledStatus =
      stepsFailed > 0
        ? stepsBlockedByPolicy === stepsFailed
          ? "blocked_by_policy"
          : "failed"
        : heldUnverified
          ? "blocked_by_policy"
          : "completed";
    // A run whose LAST act was a dedup skip (a propose-mode THEN found its
    // pending proposal) did nothing — it reads `skipped` with the reason token
    // on the run row, exactly as a daily-cap skip does in the matcher, instead
    // of a `completed` that claims work happened.
    // So does a run that found nothing to work on and did nothing else.
    const skipReason =
      settledStatus === "completed"
        ? (runSkipReasonOf(outputSummary) ??
          (foundNothingToDo(
            sortedNodes
              .filter((n) => context.steps[n.id] && !skippedNodes.has(n.id))
              .map((n) => ({
                // The tool that lists records only looks, like the step.
                type:
                  n.type === "capability" &&
                  (n.data as { verbId?: string }).verbId === LIST_TOOL
                    ? "query"
                    : n.type,
                output: context.steps[n.id]!.output,
              }))
          )
            ? AUTOMATION_SKIP_REASONS.nothingToWorkOn
            : null))
        : null;
    const finalStatus = skipReason ? ("skipped" as const) : settledStatus;
    if (dry) {
      dry.report.outcome = finalStatus;
      const reason = skipReason ?? firstFailureMessage;
      if (reason) dry.report.reason = reason;
      return outputSummary ?? {};
    }
    const recordVerdict = (executor: Pick<typeof db, "update">) =>
      executor
        .update(automationRuns)
        .set(
          buildRunTerminalUpdate({
            finalStatus,
            stepsCompleted,
            stepsFailed,
            firstFailureMessage:
              skipReason ??
              firstFailureMessage ??
              (heldUnverified ? UNVERIFIED_STEP_REASON : null),
            outputSummary,
          })
        )
        .where(
          // LIVE (running | waiting_on_you): a run the reaper parked while it
          // was still walking must still record its verdict here.
          and(
            eq(automationRuns.id, runId),
            liveRunStatusWhere(automationRuns.status)
          )
        )
        .returning({ id: automationRuns.id });
    let recorded: Array<{ id: string }>;
    if (skipReason === AUTOMATION_SKIP_REASONS.subjectNotUsable) {
      // Nothing started for its record: owed in the write that says so, and
      // the built-in rule tells the owner.
      const { rows, owed } = await db.transaction(async (tx) => {
        const rows = await recordVerdict(tx);
        const owed = rows.length
          ? await oweEvent(tx, {
              subjectType: "automation_run",
              action: "subject_refused",
              subjectId: runId,
              userId: ownerId,
              workspaceId,
              data: { automationId, reason: skipReason },
              // The run's own link: what this fact starts is one deeper.
              cause: causeOfAutomationChain(runContext),
              delivery: "full",
            })
          : null;
        return { rows, owed };
      });
      recorded = rows;
      if (owed) await dispatchOwed(owed);
    } else {
      recorded = await recordVerdict(db);
    }

    // Claims protect a live run from concurrent writers. Once a run has
    // terminally failed (or been blocked by policy), release only the claims it
    // owns so a new manual run can retry the same idempotent graph instead of
    // leaving the record stuck. Not for a run that only held steps: a second
    // delivery of its event would repeat the steps that did run.
    if (stepsFailed > 0) {
      await db
        .delete(automationClaims)
        .where(eq(automationClaims.ownerRunId, runId));
    }

    // Counters and breakers through the ONE settle door (its table says how
    // each verdict counts: a skip touches no counter, a policy or guard block
    // is not a failure). Only when THIS write recorded the verdict: a run the
    // reaper already failed was counted there.
    if (recorded.length > 0) {
      await settleAutomationRunCounters({
        automationId,
        status: finalStatus,
      });
    }

    if (finalStatus === "skipped") {
      logger.info(
        { runId, automationId, reason: skipReason },
        "Automation run skipped — its THEN found nothing to do"
      );
      await closeSessionIfOwned();
      await postRunSummary(runId);
      return outputSummary ?? {};
    }

    // A child playbook run that already FAILED while this run was still
    // walking found it live and left it alone — settle from it now. Children
    // that fail later re-settle this run from their own terminal writer.
    // Never throws (see `automation-parent-settle.ts`).
    if (finalStatus === "completed" || finalStatus === "blocked_by_policy") {
      await resettleAutomationRunFromChildren(runId);
    }

    logger.info(
      { runId, automationId, stepsCompleted, stepsFailed, status: finalStatus },
      "Automation run completed"
    );

    // Genuine finish (success or failure both land here) — close a
    // freshly-opened session; a channel-reused session is left for the channel.
    await closeSessionIfOwned();

    // Narrate the terminal run (idempotent, non-throwing — Wave 3.N1). Reads the
    // now-final run row itself, so success vs. failure is derived from the row.
    await postRunSummary(runId);

    return outputSummary ?? {};
  } // end executeSortedNodes
}

/**
 * DRY RUN of ONE run: what `automation` WOULD do on this trigger, through the
 * SAME walk as a live run (`executeAutomationFlow` in dry mode), writing
 * nothing and calling nothing outside the pod. See `automation-dry-run.ts`.
 *
 * `automation` is a stored row or an unsaved definition shaped as one (the
 * caller fills the columns a new automation would carry). `triggerPayload` and
 * `subjectEntityId` are what the trigger matcher would hand the run;
 * `producerAgentUserId` is the agent whose event fired it, when one did.
 *
 * Never throws for a step: a step that would fail is reported as such. A flow
 * that cannot be walked at all (a cycle) is reported `failed` with its reason.
 */
export async function previewAutomationRun(input: {
  automation: typeof automations.$inferSelect;
  workspaceId: string | null;
  triggerPayload: Record<string, unknown>;
  subjectEntityId: string | null;
  triggeredBy: string | null;
  producerAgentUserId?: string | null;
}): Promise<DryRunReport> {
  const report = emptyDryRunReport();
  const runId = randomUUID();
  // The live handler's first refusal (`handleAutomationExecute`): an owner who
  // left the space runs nothing. Checked on the space THIS run happens in
  // (the event's, for a pod-wide automation) as well as the automation's.
  if (
    !(await automationOwnerHasSpaceAccess(db, {
      ownerId: input.automation.createdBy,
      workspaceId: input.automation.workspaceId,
    })) ||
    !(await automationOwnerHasSpaceAccess(db, {
      ownerId: input.automation.createdBy,
      workspaceId: input.workspaceId,
    }))
  ) {
    report.outcome = "blocked_by_policy";
    report.reason = AUTOMATION_OWNER_LEFT_SPACE;
    return report;
  }
  try {
    await executeAutomationFlow({
      automationId: input.automation.id,
      runId,
      workspaceId: input.workspaceId,
      ownerId: input.automation.createdBy,
      payload: input.triggerPayload,
      automationContext: runChainContextOf({
        runId,
        automationId: input.automation.id,
        workspaceId: input.workspaceId,
      } as ExecutionPayload),
      producerAgentUserId: input.producerAgentUserId ?? null,
      dryRun: {
        automation: input.automation,
        run: {
          triggerPayload: input.triggerPayload,
          subjectEntityId: input.subjectEntityId,
          triggeredBy: input.triggeredBy,
        },
        report,
      },
    });
  } catch (err) {
    report.outcome = "failed";
    report.reason = describeLedgerError(err);
  }
  return report;
}

/**
 * pg-boss handler: parse the job payload and delegate to executeAutomationFlow.
 */

/**
 * Human-readable failure text for a run/step ledger row.
 *
 * `err.message` alone is NOT enough for the errors that actually kill runs
 * here. A Drizzle failure's `message` is only the `Failed query: …` wrapper —
 * the sentence that names the real problem (`invalid input syntax for type
 * uuid`, a constraint name, a column) lives on `err.cause`, and dropping it is
 * why a one-line postgres bug took an hour to find instead of thirty seconds.
 *
 * Appends the cause only when it adds something the message does not already
 * contain, and caps the result so a pathological driver error cannot bloat the
 * column.
 */
const LEDGER_ERROR_MAX = 2000;

/**
 * The ORDINARY terminal close of a run row — the `.set()` payload for the write
 * that every non-throwing run lands on (success, failure, policy-block alike).
 *
 * Extracted so the projection is testable directly: it used to omit
 * `errorMessage` entirely, so 270 of 271 real failures on the founder's pod
 * stored NULL while the sentence that named the cause sat on the step row. The
 * only consumer, `runLedgerDetail` (@synap/run-detail), then fell back to the
 * boilerplate "This run failed." — a failure ledger that could not say why.
 *
 * `errorMessage` is the FIRST failed step's message, verbatim, not a
 * "N of M steps failed" roll-up: the consumer renders this whole string as the
 * row's one-line summary, and the counts a roll-up would restate are already
 * structured columns rendered beside it by `runStepSummary`.
 */
/**
 * The skip reason a run's OUTPUT says it ended on, or null. A run is a skip
 * when its last step with output reported `{ status: "skipped", reason }` with
 * a reason from {@link AUTOMATION_SKIP_REASONS} — today the propose-mode
 * `playbook_run` that found its pending proposal (`already_proposed`). Only a
 * KNOWN token counts, so an arbitrary step echoing `status: "skipped"` in its
 * payload cannot turn a working run into a skip.
 */
export function runSkipReasonOf(
  outputSummary: Record<string, unknown> | null
): AutomationSkipReason | null {
  const last = outputSummary?.lastStepOutput as
    { status?: unknown; reason?: unknown } | null | undefined;
  if (!last || typeof last !== "object" || last.status !== "skipped") {
    return null;
  }
  const known = Object.values(AUTOMATION_SKIP_REASONS) as string[];
  return typeof last.reason === "string" && known.includes(last.reason)
    ? (last.reason as AutomationSkipReason)
    : null;
}

/** Steps that write, start and tell nothing by themselves (a loop's body may). */
const ONLY_LOOKS: ReadonlySet<string> = new Set(
  [...READ_ONLY_NODE_TYPES, "delay", "claim"].filter((t) => t !== "loop")
);

/**
 * A run whose list was empty and in which nothing else happened: no step wrote,
 * started or told anything. A run that tells somebody "nothing today" did
 * something.
 */
export function foundNothingToDo(
  ran: ReadonlyArray<{ type: string; output: unknown }>
): boolean {
  const said = (o: unknown) =>
    (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
  const emptyLoop = (s: { type: string; output: unknown }) =>
    s.type === "loop" && said(s.output).itemCount === 0;
  return (
    ran.every((s) => ONLY_LOOKS.has(s.type) || emptyLoop(s)) &&
    ran.some(
      (s) => emptyLoop(s) || (s.type === "query" && said(s.output).count === 0)
    )
  );
}

export function buildRunTerminalUpdate(input: {
  finalStatus: "completed" | "failed" | "blocked_by_policy" | "skipped";
  stepsCompleted: number;
  stepsFailed: number;
  firstFailureMessage: string | null;
  outputSummary: Record<string, unknown> | null;
}): {
  status: "completed" | "failed" | "blocked_by_policy" | "skipped";
  stepsCompleted: number;
  stepsFailed: number;
  completedAt: Date;
  errorMessage?: string;
  outputSummary?: Record<string, unknown>;
} {
  return {
    status: input.finalStatus,
    stepsCompleted: input.stepsCompleted,
    stepsFailed: input.stepsFailed,
    completedAt: new Date(),
    // A completed run has no reason to give; a non-completed one must.
    ...(input.finalStatus !== "completed" && input.firstFailureMessage
      ? { errorMessage: input.firstFailureMessage }
      : {}),
    ...(input.outputSummary ? { outputSummary: input.outputSummary } : {}),
  };
}

function describeLedgerError(err: unknown): string {
  const base =
    err instanceof Error
      ? err.message
      : err == null
        ? "Unknown error"
        : String(err);
  const cause =
    err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
  if (cause == null) return base.slice(0, LEDGER_ERROR_MAX);
  const causeText =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : String(cause);
  if (!causeText || base.includes(causeText))
    return base.slice(0, LEDGER_ERROR_MAX);
  return `${base} — cause: ${causeText}`.slice(0, LEDGER_ERROR_MAX);
}

export async function handleAutomationExecute(job: {
  data: ExecutionPayload;
}): Promise<void> {
  const {
    runId,
    automationId,
    workspaceId,
    completedNodeIds,
    producerAgentUserId,
  } = job.data;
  // The run's chain, read from its cause (or, one release, the older form a
  // job queued before R2 carries): `utils/automation-start.ts`.
  const automationContext = runChainContextOf(job.data);

  // Look up the automation owner for vault resolution
  const automation = await db.query.automations.findFirst({
    where: eq(automations.id, automationId),
  });
  if (!automation) {
    logger.error({ automationId }, "Automation not found for execution");
    await db
      .update(automationRuns)
      .set({
        status: "failed",
        errorMessage: "Automation not found",
        completedAt: new Date(),
      })
      .where(eq(automationRuns.id, runId));
    return;
  }

  const run = await db.query.automationRuns.findFirst({
    where: eq(automationRuns.id, runId),
  });
  if (!run) {
    logger.error({ runId }, "Automation run not found");
    return;
  }
  // Duplicate-delivery guard: pg-boss retries this queue by default, and a
  // finalized run means the body already executed (or the finalizer/reaper
  // recorded an honest failure). Re-executing would duplicate side effects and
  // could overwrite that verdict — skip instead. Delay-resume is unaffected
  // (a suspended run's row stays 'running').
  if (!isLiveRunStatus(run.status)) {
    logger.warn(
      { runId, status: run.status },
      "Skipping automation execution: run already finalized"
    );
    return;
  }

  // OFFBOARDING (audit F9): a space automation runs for a person who must
  // still be a member of that space. Its writes re-check RBAC, but its reads
  // and outbound steps do not, so the run itself is refused here (every
  // trigger kind, every queued run) and the automation is paused with the
  // reason the person sees.
  if (
    !(await automationOwnerHasSpaceAccess(db, {
      ownerId: automation.createdBy,
      workspaceId: automation.workspaceId,
    }))
  ) {
    logger.warn(
      { runId, automationId, workspaceId: automation.workspaceId },
      "Automation run refused: its owner is no longer a member of the space"
    );
    const refused = await db
      .update(automationRuns)
      .set({
        status: "blocked_by_policy",
        errorMessage: AUTOMATION_OWNER_LEFT_SPACE,
        completedAt: new Date(),
      })
      // LIVE only: the run was live at the guard above, but the reaper may
      // have failed (and counted) it since; never overwrite that verdict.
      .where(
        and(
          eq(automationRuns.id, runId),
          liveRunStatusWhere(automationRuns.status)
        )
      )
      .returning({ id: automationRuns.id });
    if (refused.length > 0) {
      await settleAutomationRunCounters({
        automationId,
        status: "blocked_by_policy",
      });
    }
    await pauseAutomationOwnerLeftSpace(db, automationId);
    return;
  }

  // Defensive finalizer (fail-fast honesty): if the flow throws before writing a
  // terminal status — a cycle throw, or an infra error in the setup window — mark
  // the run failed with the real error instead of leaving it "running" until the
  // reaper (the reaper is the guarantee; this just avoids a ~45-min lie). Guarded
  // on status still 'running' AND not delay-suspended (the delay path RETURNS, it
  // never throws, so a suspended run should never reach here — the guard is
  // belt-and-suspenders and keeps this write idempotent under pg-boss retry).
  try {
    // Its own writes on a thing a person declined are not news about it.
    await withDeclinesOfRule(automation, () =>
      // No person is present in a run (0466): a step that reaches a router door
      // as the owner can never stand for the owner's approval.
      runInsideAutomationRun(() =>
        executeAutomationFlow({
          automationId,
          runId,
          workspaceId,
          ownerId: automation.createdBy,
          payload: (run.triggerPayload as Record<string, unknown>) ?? {},
          automationContext,
          completedNodeIds,
          producerAgentUserId,
        })
      )
    );
  } catch (err) {
    // A governance policy-block (or workflow-guard precondition halt) that escaped
    // the per-node catch is still a NON-PROCEED verdict, not a broken run — mark it
    // `blocked_by_policy` (calm ochre), not `failed` (red).
    const blockedByPolicy = isPolicyBlocked(err) || isWorkflowGuardBlocked(err);
    const errorMessage = describeLedgerError(err);
    const recorded = await db
      .update(automationRuns)
      .set({
        status: blockedByPolicy ? "blocked_by_policy" : "failed",
        errorMessage,
        completedAt: new Date(),
      })
      .where(
        and(
          eq(automationRuns.id, runId),
          liveRunStatusWhere(automationRuns.status),
          RUN_NOT_DELAY_SUSPENDED
        )
      )
      .returning({ id: automationRuns.id });
    await db
      .delete(automationClaims)
      .where(eq(automationClaims.ownerRunId, runId));
    // A thrown run is counted like any other end (the settle door's table):
    // only when THIS write recorded it, never on top of the genuine finish
    // or the reaper.
    if (recorded.length > 0) {
      await settleAutomationRunCounters({
        automationId,
        status: blockedByPolicy ? "blocked_by_policy" : "failed",
      });
    }
    // Narrate the failed run before rethrow (idempotent, non-throwing — Wave
    // 3.N1). A run that threw before writing a terminal status never reached the
    // genuine-finish narration site, so this is its only summary hook.
    await postRunSummary(runId);
    throw err; // Rethrow so pg-boss still records the job failure.
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Freeze "which path did this run take" into a storable fact (D3d).
 *
 * Records ONLY what the executor actually decided:
 *  - `prunedEdgeIds` — the exact edges `markDescendantsSkipped`/the condition +
 *    switch cases pruned. Exact, never inferred.
 *  - `traversedEdgeIds` — live (non-pruned) edges whose SOURCE node executed,
 *    i.e. control was released along them.
 *
 * An edge whose source never ran — the run failed fast upstream, or a delay
 * suspended it — is in NEITHER list. That absence is the honest "undecided"
 * state and must render as unknown, not as "not taken".
 *
 * `previous` is the value already on the run row: a delay-resumed invocation
 * rebuilds `prunedEdges` from scratch (nodes it skips as already-completed do
 * not re-prune), so the two invocations are UNION-merged rather than clobbering.
 * Pure — unit-testable without a database.
 */
export function computePathTaken(
  edges: AutomationEdge[],
  prunedEdges: Set<AutomationEdge>,
  executedNodeIds: Set<string>,
  previous?: RunPathTaken | null
): RunPathTaken {
  const pruned = new Set<string>(previous?.prunedEdgeIds ?? []);
  const traversed = new Set<string>(previous?.traversedEdgeIds ?? []);

  for (const edge of prunedEdges) {
    if (edge.id) pruned.add(edge.id);
  }
  for (const edge of edges) {
    if (!edge.id || prunedEdges.has(edge) || pruned.has(edge.id)) continue;
    if (executedNodeIds.has(edge.source)) traversed.add(edge.id);
  }
  // A pruned decision always wins over a traversal claim — an edge can never be
  // both, and the prune is the explicit decision.
  for (const id of pruned) traversed.delete(id);

  return {
    traversedEdgeIds: [...traversed],
    prunedEdgeIds: [...pruned],
  };
}
function parseDuration(duration: string): number {
  const match = duration.match(/^(\d+)\s*(ms|s|m|h|d|w)$/);
  if (!match) return 0;
  const [, value, unit] = match;
  const n = parseInt(value, 10);
  switch (unit) {
    case "ms":
      return n;
    case "s":
      return n * 1000;
    case "m":
      return n * 60_000;
    case "h":
      return n * 3_600_000;
    case "d":
      return n * 86_400_000;
    case "w":
      return n * 604_800_000;
    default:
      return 0;
  }
}
