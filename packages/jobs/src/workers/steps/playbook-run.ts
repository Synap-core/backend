/**
 * `playbook_run` step executor — a thin shim over the ONE playbook-run spine
 * reached through the `registerPlaybookRunner` IoC slot.
 */
import {
  db,
  and,
  eq,
  isNull,
  entities,
  entityFacets,
  events,
  focusSessions,
  countWorkerPendingApprovals,
  subjectKeptPrivate,
  subjectReachInSpace,
  WORKER_HELD_OUTPUT_KEY,
  playbookPinHolds,
  type PlaybookRunWorkerSpec,
} from "@synap/database";
import {
  DEFAULT_WORKER_MAX_PENDING_APPROVALS,
  WORKER_MAX_PENDING_APPROVALS_CEILING,
  WORKER_SKIP_REASONS,
  isCreatedActivatorKey,
  isLinkActivatorKey,
  isScheduleActivatorKey,
} from "@synap-core/types/workers";
import {
  getPlaybookReadinessGate,
  getPlaybookRunner,
  getSessionScheduler,
} from "../capability-dispatch.js";
import {
  guardProducerEffect,
  PolicyBlockedError,
  proposeRulePlaybookRun,
} from "../../utils/automation-governance.js";
import {
  AUTOMATION_SKIP_REASONS,
  readPlaybookRunMode,
  type AutomationReadScope,
  type PlaybookRunMode,
} from "@synap-core/types/automations";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import { parseContextPath } from "../context-path.js";
import { resolveInputMapping, resolveTemplate } from "../template-resolve.js";
import { findInFlightRunSession } from "../../utils/run-in-flight.js";
import { readPlaybookWorkLeft } from "../../utils/playbook-work-left.js";
import { linkWouldLoop } from "../../utils/link-lineage.js";
import {
  recordClausesMet,
  RecordClauseRefusedError,
} from "../../utils/record-clause.js";
import { startConditions } from "../../utils/stored-filter-words.js";
import { logger } from "../automation-executor-logger.js";
import { runReaders, runReadWhere } from "../entity-query-scope.js";
import { everybodyReadsClause } from "@synap/database/channel-visibility";
import { isUuid } from "@synap-core/types/property-render";
import type {
  StepContext,
  RunChainContext,
} from "../automation-executor-types.js";

/**
 * Execute a playbook_run step — a THIN SHIM over the ONE playbook-run spine
 * (`runPlaybook`, @synap/api) reached through the `registerPlaybookRunner` IoC
 * slot (@synap/jobs can't statically import @synap/api — circular dep).
 *
 * What STAYS here (needs the automation StepContext, which @synap/api can't see):
 *   - params: `resolveInputMapping(paramsMapping, context)`.
 *   - subject resolution + workspace-visibility IDOR guard (reads the trigger
 *     payload; the column has no FK).
 *   - goal: passed as a `goalResolver` closing over `context`, so the spine
 *     resolves `playbook.goalTemplate` against the StepContext AFTER it loads the
 *     playbook — preserving the old `resolveTemplate(goalTemplate, context) || raw`.
 *
 * Everything else the old local implementation did — id/name resolution, the
 * cross-workspace guard, session/channel/run creation, the governance +
 * chain-context session stamps, definitionSnapshot, enrollment, idempotency-by-
 * subject, and the is-agent kickoff — now lives in runPlaybook. Crucially the
 * kickoff there goes through `triggerAutoRespond` (the ONE door) via the executor
 * spine, so a scheduled `external-agent` / `hybrid` playbook now dispatches
 * correctly instead of being silently forced through the is-agent flow. This
 * shim NO LONGER inlines the A2AI enqueue.
 */
/**
 * Back-stamp `events.session_id` on the event that fired this run (0241 column,
 * 0256 pointer) — the REVERSE edge of `automation_runs.trigger_event_id`.
 *
 * With both edges written, the why-spine closes: a session resolves to the fact
 * that caused it (`metadata.automationChainContext.triggerEventId`) and the
 * fact resolves to what it produced (`events.session_id`, already indexed and
 * already read by `graph-service`'s `produced-in` temporal neighbours and by
 * the signals history feed).
 *
 * ONE update, GUARDED ON NULL (`session_id IS NULL`), and best-effort:
 *   - guarded, because an event that already names a session was produced INSIDE
 *     that session; overwriting it would replace a first-hand fact with a
 *     second-hand inference, and a fan-out (one event matching several
 *     automations) must not have its last writer win.
 *   - best-effort, because a provenance stamp must never fail a run that has
 *     already done its work. A failure is logged, not thrown.
 */
async function backStampEventSession(
  triggerEventId: string | undefined,
  sessionId: string
): Promise<void> {
  if (!triggerEventId) return;
  try {
    await db
      .update(events)
      .set({ sessionId })
      .where(and(eq(events.id, triggerEventId), isNull(events.sessionId)));
  } catch (err) {
    logger.warn(
      { err, triggerEventId, sessionId },
      "playbook_run: could not back-stamp events.session_id (provenance only — the run is unaffected)"
    );
  }
}

/**
 * The subject when the run floor does not admit it: usable all the same
 * (`subjectReachInSpace`, and everybody who reads the run reads it, the one
 * question its other reads ask: `runReaders`), or not, and why. The reason goes
 * on the run, which everybody of the space reads: it never names the record.
 * No such record: null.
 */
async function subjectOfAnotherSpace(
  id: string,
  at: {
    workspaceId: string | null;
    ownerId: string;
    readScope: AutomationReadScope | undefined;
  }
): Promise<
  | {
      usable: {
        id: string;
        status: string | null;
      };
    }
  | { why: string }
  | null
> {
  if (!isUuid(id)) return null;
  const [entity] = await db
    .select({
      id: entities.id,
      type: entities.type,
      profileId: entities.profileId,
      workspaceId: entities.workspaceId,
      status: entities.status,
    })
    .from(entities)
    .where(and(eq(entities.id, id), isNull(entities.deletedAt)))
    .limit(1);
  if (!entity) return null;
  // Pod-wide, and the run floor did not admit it: another person's own.
  // A run in no space is about a record with no space, never one kept in one.
  const reach =
    entity.workspaceId && at.workspaceId
      ? await subjectReachInSpace(db, {
          entity,
          workspaceId: at.workspaceId,
          userId: at.ownerId,
        })
      : "elsewhere";
  const kept = reach === "usable" && !(await readByTheRunsReaders(id, at));
  if (reach === "usable" && !kept) return { usable: entity };
  return {
    why:
      reach === "private" || kept
        ? subjectKeptPrivate(null)
        : "The record it is about cannot be used in this space: it is kept in another one, or you cannot read it.",
  };
}

/** Does everybody who reads what this run writes read the record? */
async function readByTheRunsReaders(
  id: string,
  at: Parameters<typeof runReaders>[0]
): Promise<boolean> {
  const people = await runReaders(at);
  if (!people) return true;
  const found = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.id, id),
        await everybodyReadsClause(db, "entity", entities.id, people)
      )
    );
  return found.length > 0;
}

export async function executePlaybookRun(
  data: {
    playbookId?: string;
    playbookName?: string;
    paramsMapping?: Record<string, string>;
    /**
     * AGENT SELECTOR — the `agents.slug` of the agent that should answer this
     * run ("ask <agent> to …"). Optional: absent ⇒ the default orchestrator
     * ("meta"), which is what every existing node does. Forwarded verbatim; the
     * `is-agent` executor resolves it against the `agents` catalog and fails the
     * run on an unknown slug rather than quietly using the orchestrator.
     */
    agentType?: string;
    /**
     * GOAL OVERRIDE — what THIS node's session is for, in the rule's words
     * rather than the playbook's. Absent ⇒ the playbook's own `goalTemplate`,
     * unchanged for every pre-existing node. Declared on
     * `PlaybookRunNodeDef.data` (schema/automations.ts) and produced by the
     * rule-sentence grammar's `__goal` key.
     *
     * It is swapped in INSIDE `goalResolver` below — one place — so the run and
     * appointment branches cannot disagree about whose goal a session got.
     */
    goalOverride?: string;
    /**
     * FILING — the project / track the spawned session is born into. Forwarded
     * to the spine (which validates it); absent ⇒ unfiled. Declared on
     * `PlaybookRunNodeDef.data` (schema/automations.ts).
     */
    projectId?: string;
    trackId?: string;
    /**
     * HAND-OFF — the agent user id the run's session is handed to. Forwarded
     * to the spine, which resolves it once (THE route) before any session
     * exists and fails the step on an unknown / paused / foreign agent; a
     * handed run does not dispatch the playbook's executor. Declared on
     * `PlaybookRunNodeDef.data`. RUN mode only — refused below for the others.
     */
    handToAgentId?: string;
    /**
     * PARENT SESSION — the session this node's runs are children of (a
     * SESSION-scoped worker). Forwarded to the spine, which writes the
     * `spawned_from` edge (owner floor on the parent); a parent that is no
     * longer open makes this step start and file nothing (`session_closed`,
     * checked below, before every mode). Declared on
     * `PlaybookRunNodeDef.data`. Absent ⇒ unchanged.
     */
    parentSessionId?: string;
    /**
     * WHAT this node materializes at its slot.
     *
     * - absent / `"run"` — an unattended RUN: session + channel + `playbook_runs`
     *   row + agent kickoff. Every node authored before this field existed lands
     *   here, unchanged.
     * - `"appointment"` — an APPOINTMENT: one `focus_sessions` row with
     *   `status: 'scheduled'`, waiting for the HUMAN. No channel, no run row, and
     *   crucially NO agent kickoff — the branch below never reaches the runner,
     *   so there is no suppression flag that could be forgotten.
     *
     * - `"propose"` — a governed `playbook/run` PROPOSAL and NOTHING else: no
     *   session, no channel, no run row, no kickoff. Approval replays
     *   `playbooks.run` → `runPlaybook`. One pending proposal per (playbook,
     *   subject): a repeat returns `{ status: "skipped", reason:
     *   "already_proposed" }`.
     *
     * Set by the rule grammar's `__mode` (a schedule activator's
     * `appointment`, a rule's `propose`). Read through `readPlaybookRunMode` — the ONE place that
     * decides what an absent/unknown mode means (`run`).
     */
    mode?: PlaybookRunMode;
    /**
     * STAGE WORKER spec (work model L4) — forwarded WHOLE to the spine with
     * the enablement's automation id; the spine gates the fire and runs a
     * per_moment batch. A per_thing worker in propose mode is held back here
     * by its approvals backlog. Absent ⇒ an ordinary node, unchanged.
     */
    worker?: PlaybookRunWorkerSpec;
  },
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  // F2 safety floor: the chain context of the automation run spawning this
  // playbook's agent — forwarded to the spine, which stamps it onto the session.
  automationContext?: RunChainContext,
  // CONFUSED-DEPUTY GUARD: the causal-chain producer. A playbook_run launches an
  // IS agent session AS the owner (`userId: ownerId`); an agent-produced trigger
  // firing a HUMAN-owned automation would launder that agent kickoff through
  // owner-bypass. Fail closed when an agent is in the chain and the producer's
  // ladder would not auto-execute. Absent → owner-only behavior, unchanged.
  producerAgentUserId?: string | null,
  // Workflow attribution (D3a) — the executing step run + flow node, stamped on
  // a propose-mode proposal so `proposals.list({ automationId })` finds it.
  attribution?: { nodeId: string; stepRunId: string }
): Promise<Record<string, unknown>> {
  let mode = readPlaybookRunMode(data.mode);

  // A hand-off names who does the RUN. An appointment waits for the person and
  // a proposal starts nothing, so neither can carry one: fail the step by name
  // rather than drop the agent the author asked for.
  const handToAgentId = data.handToAgentId?.trim() || undefined;
  if (handToAgentId && mode !== "run") {
    throw new Error(
      `playbook_run: handToAgentId hands a RUN to an agent, but this node's mode is "${mode}" — refusing to drop the hand-off`
    );
  }

  // The scheduler door has no parent input: an appointment cannot be a
  // session's child. Fail by name rather than drop the lineage the node asked
  // for (no producer writes this pair today: a session worker runs or proposes).
  if (data.parentSessionId?.trim() && mode === "appointment") {
    throw new Error(
      "playbook_run: parentSessionId files a run as a session's child, but this node's mode is \"appointment\" — refusing to drop the parent"
    );
  }

  // A SESSION's worker stops with its session: a parent that is no longer
  // open (closed, cancelled, failed, or gone) gets no more children — no run,
  // no appointment, no proposal. Nothing on the session is moved (a session
  // end moves nothing, decision 5e377b06); the rule simply files nothing.
  // Before every mode, so propose and run agree.
  const parentSessionId = data.parentSessionId?.trim() || undefined;
  if (parentSessionId) {
    const parent = isUuid(parentSessionId)
      ? await db.query.focusSessions.findFirst({
          columns: { status: true },
          where: eq(focusSessions.id, parentSessionId),
        })
      : undefined;
    if (!parent || isTerminalSessionStatus(parent.status)) {
      return {
        status: "skipped",
        reason: AUTOMATION_SKIP_REASONS.sessionClosed,
        parentSessionId,
      };
    }
  }

  // The playbook runs as the automation's OWNER, and anyone who writes in its
  // space may edit it. Started on its own only while the owner still stands
  // behind it (the pinned version and space, or only their own edits since:
  // `automation-playbook-pin.ts`); otherwise the step lapses to a proposal
  // the owner approves, and starts nothing.
  // The playbook is read as the run door reads it (by id, else by name in
  // this space): a node naming it only by name is pinned the same way. When
  // it holds, the run starts that playbook at that version (`held`), never
  // what is current when the run door reads it: an edit landing between
  // this check and the start does not run as the owner.
  const pinnedBy =
    mode !== "propose" && (data.playbookId || data.playbookName)
      ? automationContext?.automationId
      : undefined;
  const held = pinnedBy
    ? await playbookPinHolds(db, {
        automationId: pinnedBy,
        ownerId,
        workspaceId,
        ...(data.playbookId ? { playbookId: data.playbookId } : {}),
        ...(data.playbookName ? { playbookName: data.playbookName } : {}),
      })
    : null;
  if (pinnedBy && !held) {
    logger.info(
      {
        automationId: pinnedBy,
        playbookId: data.playbookId,
        playbookName: data.playbookName,
      },
      "playbook_run: the playbook changed since its owner pinned it — proposing instead of running"
    );
    mode = "propose";
  }

  // The confused-deputy guard protects an UNGOVERNED launch: an agent-produced
  // event must not start a human-owned run under owner-bypass. A propose-mode
  // node launches nothing — it files a proposal a person decides — so the
  // guard's premise does not hold and it is skipped for that mode only.
  const guard =
    mode === "propose"
      ? ({ proceed: true } as const)
      : await guardProducerEffect({
          producerAgentUserId,
          principalUserId: ownerId,
          workspaceId,
          subjectType: "playbook",
          action: "run",
        });
  if ("block" in guard) {
    throw new PolicyBlockedError(
      guard.kind,
      guard.kind === "deny"
        ? `playbook_run denied by producer-agent governance (confused-deputy guard): ${guard.reason ?? "capability denied"}`
        : `playbook_run cannot auto-execute: an agent produced this trigger, so a human-owned automation may not launch it ungoverned (confused-deputy guard).`
    );
  }

  // Params resolved from prior step outputs / trigger payload (StepContext).
  const resolvedParams = data.paramsMapping
    ? resolveInputMapping(data.paramsMapping, context)
    : {};

  // Resolve subject entity id from params or trigger payload (canonical source).
  // entityId is the loop-context alias for the iterated entity; subjectId is the
  // explicit override. Then the RUN's own subject (`trigger.subject` =
  // `automation_runs.subject_entity_id`, derived ONCE by `run-subject.ts`) —
  // preferred over the raw `trigger.payload.subjectId`, which for a NON-entity
  // event is the session / proposal id, not an entity: falling to it dropped
  // the subject of every "session closed → follow-up" chain. The raw payload id
  // stays the last resort (a manual trigger with no derived subject).
  const candidateSubjectId =
    (resolvedParams.entityId as string | undefined) ??
    (resolvedParams.subjectId as string | undefined) ??
    context.trigger.subject ??
    (context.trigger.payload.subjectId as string | undefined) ??
    null;

  // Bind the subject ONLY if the run reads it (`runReadWhere`: in a space,
  // what everybody there reads; in none, the owner's own), or if it is kept
  // in another space and a
  // run here can be about it (`subjectReachInSpace`, the run door's rule: a
  // client saved in the sales space, onboarded in this one). A crafted paramsMapping or
  // trigger payload must not bind a session to an entity of another space or
  // person (write-side IDOR guard; the column has no FK).
  let resolvedSubjectId: string | undefined;
  let subjectStatus: string | null = null;
  if (candidateSubjectId) {
    const here = await db.query.entities.findFirst({
      columns: { id: true, status: true },
      where: and(
        eq(entities.id, candidateSubjectId),
        await runReadWhere({
          workspaceId,
          ownerId,
          readScope: context.automation?.readScope,
        })
      ),
    });
    const other = here
      ? null
      : await subjectOfAnotherSpace(candidateSubjectId, {
          workspaceId,
          ownerId,
          readScope: context.automation?.readScope,
        });
    // A worker that runs per thing is about THIS thing: a request or a run
    // without it is one nobody can use. Nothing is filed or started, and the
    // run says why. The others go on without a subject, as before.
    if (
      other &&
      "why" in other &&
      data.worker &&
      data.worker.size !== "per_moment"
    ) {
      return {
        status: "skipped",
        reason: WORKER_SKIP_REASONS.subjectNotUsable,
        message: other.why,
        // Whether it is the run's own record, never which one: the whole space
        // reads this.
        ownSubject: candidateSubjectId === context.trigger.subject,
      };
    }
    const subj = here ?? (other && "usable" in other ? other.usable : null);
    if (subj) {
      resolvedSubjectId = subj.id;
      subjectStatus = subj.status ?? null;
    } else {
      logger.warn(
        { candidateSubjectId, workspaceId },
        "playbook_run: subject not visible in workspace — dropping subject binding"
      );
    }
  }

  // A schedule tick has no thing yet: the spine puts the start's conditions
  // in the read of its set.
  const tickOverSet =
    !resolvedSubjectId && isScheduleActivatorKey(data.worker?.key);

  // ── THE RECORD: is this thing one the start is for? ────────────────────────
  // Its `unless` / `only` / `record`, read by the shared filters. Before the
  // proposal and before the run, so a left-out thing files nothing and starts
  // nothing (Content OS's Repurpose: a post sent for another one).
  if (!tickOverSet && data.worker) {
    const leftOut = await leftOutBy(data.worker, resolvedSubjectId, {
      ownerId,
      workspaceId,
    });
    if (leftOut) return { status: "skipped", ...leftOut };
  }

  // ── NO WORK LEFT: a `created` start leaves out a record the playbook is past. ─
  // A paid invoice added to the books files no "Bill a client"; one moved to a
  // finished status before this check, or an open one past every status the
  // stages carry, is left out too. The rule is `workLeft` (`@synap/playbooks`),
  // the one the session binding asks. The STORED `entity.create.completed` event
  // carries `status` and `statusCategory` (the entity row,
  // `BaseRepository.emitCompleted`), but the payload DISPATCHED to automations
  // does not: the create door owes it with `data: { profileSlug, title, source }`
  // (`routers/entities/create.ts`, `oweEvent`) and `owedSideEffect`
  // (`events/src/owed-events.ts`) hands the matcher that `data` only. So the
  // status is read off the record here (a role attach: off the role row, by the
  // facet id in its fact). No lifecycle, or no status: not judged, it starts as
  // before. `enters_status` is a different start and is not judged here.
  if (
    isCreatedActivatorKey(data.worker?.key) &&
    !(await createdStartHasWork(
      data.playbookId,
      context,
      subjectStatus,
      workspaceId
    ))
  ) {
    return {
      status: "skipped",
      reason: WORKER_SKIP_REASONS.noWorkLeft,
    };
  }

  // ── A LINK (`run_ended`): never start a playbook already in its chain. ─────
  // The run-time loop guard (`utils/link-lineage.ts`): a loop the write door
  // could not see (a rename, an install) files nothing and starts nothing.
  // Before every mode, like `unless` / `only`.
  const isLink = isLinkActivatorKey(data.worker?.key);
  const endedSessionId = (
    context.trigger.payload.data as { sessionId?: unknown } | undefined
  )?.sessionId;
  if (
    isLink &&
    isUuid(data.playbookId ?? "") &&
    typeof endedSessionId === "string" &&
    (await linkWouldLoop({ endedSessionId, playbookId: data.playbookId! }))
  ) {
    logger.warn(
      { playbookId: data.playbookId, endedSessionId },
      "playbook_run: a link would start a playbook already in its chain — skipped"
    );
    return {
      status: "skipped",
      reason: WORKER_SKIP_REASONS.linkLoop,
      endedSessionId,
    };
  }

  // ── PROPOSE: file the governed proposal and STOP. ──────────────────────────
  // Returns before the scheduler and before the runner — the two places a
  // session can be born — so a propose-mode node cannot start anything. Pinned
  // by `playbook-run-propose.test.ts` (behaviour) and
  // `workers/__tests__/playbook-run-mode-honoured.tripwire.test.ts` (every caller
  // forwards the mode).
  if (mode === "propose") {
    if (!automationContext?.automationId) {
      throw new Error(
        "playbook_run in propose mode needs the automation that owns it (no automationContext) — refusing to file an unattributable proposal"
      );
    }
    // ONE run per (playbook, subject) at a time — the rule the run spine's
    // subject reuse applies to a run-mode node, applied before anything is
    // filed. A run still working on this subject answers the activator: a
    // second proposal could only start a duplicate run (see run-in-flight.ts).
    // A name-only node (no id) is resolved at approval, where the replay
    // checks the same thing.
    if (resolvedSubjectId && isUuid(data.playbookId ?? "")) {
      const inFlight = await findInFlightRunSession({
        playbookId: data.playbookId!,
        subjectId: resolvedSubjectId,
      });
      if (inFlight) {
        return {
          status: "skipped",
          reason: AUTOMATION_SKIP_REASONS.runInFlight,
          sessionId: inFlight.id,
        };
      }
    }
    // A worker's backlog holds its proposals too: past `maxPendingApprovals`
    // waiting on a person, it files no more (the spine's own gate for runs).
    if (data.worker) {
      const declared = data.worker.maxPendingApprovals;
      const max = Math.min(
        Math.max(
          typeof declared === "number" && Number.isInteger(declared)
            ? declared
            : DEFAULT_WORKER_MAX_PENDING_APPROVALS,
          1
        ),
        WORKER_MAX_PENDING_APPROVALS_CEILING
      );
      if (
        (await countWorkerPendingApprovals(automationContext.automationId)) >=
        max
      ) {
        return heldByBacklog(
          producerAgentUserId,
          automationContext?.requestedByAgentUserId
        );
      }
    }
    // The run a person would approve must be able to run. The SAME unattended
    // rule the run spine applies (`unenabledSkillPreflight`): skills that are
    // off file the owner's enable request and fail this step with the reason,
    // instead of a run proposal that could only fail on approval.
    const readinessGate = getPlaybookReadinessGate();
    if (!readinessGate) {
      throw new Error(
        "Playbook readiness gate not registered — apps/api must call registerPlaybookReadinessGate() at boot"
      );
    }
    const readiness = await readinessGate({
      playbookId: data.playbookId,
      playbookName: data.playbookName,
      workspaceId,
      userId: ownerId,
    });
    if (!readiness.ready) throw new Error(readiness.message);
    const proposed = await proposeRulePlaybookRun({
      ownerId,
      // Always a proposal (propose mode): the author files it, as before the
      // owner's approval existed (0466) — attribution, not governance.
      actorAgentUserId:
        automationContext.authorAgentUserId ??
        automationContext.actorAgentUserId,
      workspaceId,
      automationId: automationContext.automationId,
      automationRunId: automationContext.automationRunId,
      playbookId: data.playbookId,
      playbookName: data.playbookName,
      params: resolvedParams,
      subjectId: resolvedSubjectId ?? null,
      pickedByRule: subjectPickedByRule(data.paramsMapping, resolvedParams),
      requestedByAgentUserId: automationContext.requestedByAgentUserId,
      ...(data.worker ? { worker: data.worker } : {}),
      // The rule's OWN goal and agent ride with the proposal, so the run a
      // person approves is the run the rule described — not the playbook's
      // defaults. The goal's {{mustache}} is resolved NOW, against this
      // trigger's context, because the approval replay has no StepContext; an
      // `@{arg:}` remainder is substituted against `params` by the run door.
      ...(typeof data.goalOverride === "string" &&
      data.goalOverride.trim() !== ""
        ? { goalOverride: resolveTemplate(data.goalOverride, context) }
        : {}),
      ...(data.agentType ? { agentType: data.agentType } : {}),
      ...(data.projectId ? { projectId: data.projectId } : {}),
      ...(data.trackId ? { trackId: data.trackId } : {}),
      // A session's worker: the approved run is a child of that session
      // (the `playbook/run` replay reads `parentSessionId`).
      ...(parentSessionId ? { parentSessionId } : {}),
      sessionId: automationContext.focusSessionId,
      stepRunId: attribution?.stepRunId,
      nodeId: attribution?.nodeId,
      // ONE bulk run (an import attaching 101 leads) → ONE proposal: the
      // attach event names its batch (`data.batchId`, the facet door). Absent
      // = a single event, filed exactly as before.
      ...batchOf(context.trigger.payload),
    });
    return proposed.deduped
      ? {
          status: "skipped",
          reason: proposed.declined
            ? AUTOMATION_SKIP_REASONS.declinedUnchanged
            : AUTOMATION_SKIP_REASONS.alreadyProposed,
          proposalId: proposed.proposalId,
        }
      : { status: "proposed", proposalId: proposed.proposalId };
  }

  // `goalResolver` resolves the playbook's goalTemplate against the automation
  // StepContext — the spine invokes it after it loads the playbook — preserving
  // the old `... || raw template` fallback. Hoisted out of the call so BOTH
  // materializations (run and appointment) resolve the goal identically; a second
  // copy of this grammar fork is how the two would drift.
  const goalResolver = (playbookGoalTemplate: string): string | undefined => {
    // The NODE's goal wins over the playbook's when the rule states one. Swapped
    // in here rather than at either call site so the run branch and the
    // appointment branch resolve the same template through the same grammar
    // fork below — a second copy of this choice is how the two would drift.
    const goalTemplate =
      typeof data.goalOverride === "string" && data.goalOverride.trim() !== ""
        ? data.goalOverride
        : playbookGoalTemplate;
    const resolved = resolveTemplate(goalTemplate, context);
    // `resolveTemplate` speaks ONLY {{mustache}}. A goalTemplate authored in
    // the command-template grammar (`@{arg:name:type}`) contains no `{{ }}`,
    // so it comes back BYTE-FOR-BYTE — and handing that on as a "resolved"
    // goal is how 49 sessions were born reading a literal
    // "Advance @{arg:company:entity} through …". It never counted as a miss,
    // so every existing diagnostic stayed silent. Returning undefined says
    // "wrong resolver for this grammar" and lets the spine's resolveGoal —
    // which DOES speak it — substitute against `params`.
    if (resolved === goalTemplate && goalTemplate.includes("@{arg:")) {
      return undefined;
    }
    // A template mixing both grammars cannot be fully resolved by either side
    // alone. Don't guess — resolve what we can and make the remainder LOUD,
    // since silence is what let the original bug run 49 times.
    if (resolved.includes("@{arg:")) {
      logger.warn(
        { playbookId: data.playbookId, playbookName: data.playbookName },
        "playbook_run: goal mixes {{...}} and @{arg:...} grammars — the @{arg:...} references will not be substituted"
      );
    }
    return resolved || goalTemplate;
  };

  const chainContext = automationContext
    ? {
        automationRunId: automationContext.automationRunId,
        automationId: automationContext.automationId,
        // A link hop does not deepen the chain: a run a link starts carries
        // the depth of the run that ended, so a chain of playbooks is bounded
        // by the link guard above (`LINK_CHAIN_MAX`), not cut at the generic
        // depth floor (MAX_CHAIN_DEPTH, 3). Any other hop still counts.
        chainDepth: isLink
          ? Math.max((automationContext.chainDepth ?? 0) - 1, 0)
          : (automationContext.chainDepth ?? 0),
        rootRunId:
          automationContext.rootRunId ?? automationContext.automationRunId,
        chainAutomationIds: automationContext.chainAutomationIds ?? [],
        // Provenance ride-along (0256): the event that fired the automation
        // whose run opened this session. Omitted when absent so a cron/manual
        // run's session carries no empty claim.
        ...(automationContext.triggerEventId
          ? { triggerEventId: automationContext.triggerEventId }
          : {}),
        // The step row that dispatched this run, so a child failure can flip
        // it (`utils/automation-parent-settle.ts`).
        ...(attribution?.stepRunId ? { stepRunId: attribution.stepRunId } : {}),
      }
    : undefined;

  // ── APPOINTMENT: materialize a `scheduled` session and STOP. ───────────────
  // Not a run. No channel, no `playbook_runs` row, and — the point of the whole
  // mode — no agent kickoff: this branch RETURNS before reaching the playbook
  // runner, which is where the executor spine's `triggerAutoRespond` dispatch
  // lives. A scheduled session is waiting for the human, so nothing must answer
  // it for them.
  if (mode === "appointment") {
    const sessionScheduler = getSessionScheduler();
    if (!sessionScheduler) {
      throw new Error(
        "Session scheduler not registered — apps/api must call registerSessionScheduler() at boot"
      );
    }

    // The slot this appointment is FOR. The cron scheduler stamps the due moment
    // onto the trigger payload as `scheduledAt`
    // (automation-schedule-waits.ts: `triggerPayload.scheduledAt`); read THAT
    // rather than the clock, so a worker that picked the job up late still
    // records the scheduled moment. Any other trigger origin (manual test-run,
    // an event) has no such stamp and falls back to now, which is the honest
    // answer for "materialize this appointment right now".
    const scheduledAtRaw = context.trigger.payload.scheduledAt;
    const parsed =
      typeof scheduledAtRaw === "string" ? new Date(scheduledAtRaw) : null;
    const scheduledFor =
      parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();

    const scheduled = await sessionScheduler({
      playbookId: data.playbookId,
      playbookName: data.playbookName,
      workspaceId,
      userId: ownerId,
      params: resolvedParams,
      subjectId: resolvedSubjectId ?? null,
      scheduledFor,
      goalResolver,
      // Provenance: WHAT materialized this appointment. Deliberately handed to
      // the scheduler as `scheduledBy` rather than merged into `metadata` as
      // top-level `automationId`/`automationRunId` — those exact keys are the
      // ones `session-kind.ts` reads to classify a row as `kind:'run'`.
      scheduledBy: automationContext
        ? {
            automationId: automationContext.automationId,
            automationRunId: automationContext.automationRunId,
          }
        : undefined,
      // `automationChainContext` is NESTED, so the F2 depth floor still reads it
      // while the top-level automation keys stay absent.
      metadata: chainContext ? { automationChainContext: chainContext } : {},
    });

    await backStampEventSession(
      automationContext?.triggerEventId,
      scheduled.session.id
    );

    // Same step-output contract downstream nodes already read
    // (steps.<id>.output.{sessionId|status}). `status` is the SESSION's status,
    // deliberately: there is no run, so reporting "running" would be a lie a
    // downstream condition could branch on.
    return {
      sessionId: scheduled.session.id,
      channelId: scheduled.session.channelId,
      status: "scheduled",
      outcome: scheduled.outcome,
      missedCount: scheduled.missedCount,
    };
  }

  // ── RUN: delegate to the ONE playbook-run spine. ───────────────────────────
  // `idempotentBySubject` makes a scheduled run start-if-missing/no-op-if-present.
  const playbookRunner = getPlaybookRunner();
  if (!playbookRunner) {
    throw new Error(
      "Playbook runner not registered — apps/api must call registerPlaybookRunner() at boot"
    );
  }

  const result = await playbookRunner({
    playbookId: held?.playbookId ?? data.playbookId,
    playbookName: data.playbookName,
    // The version its owner stands behind (the pin check above).
    ...(held ? { pinnedVersion: held.version } : {}),
    workspaceId,
    userId: ownerId,
    params: resolvedParams,
    subjectId: resolvedSubjectId,
    idempotentBySubject: true,
    // No caller to ask: a not-enabled skill fails this step with the reason and
    // files the enable request for the owner (D3).
    unenabledSkillPreflight: true,
    agentType: data.agentType,
    // Filing: a worker's session lands in its project/track (validated by the
    // spine's `resolveTrackFiling`). Omitted when absent so an unfiled node is
    // byte-identical to before.
    ...(data.projectId ? { projectId: data.projectId } : {}),
    ...(data.trackId ? { trackId: data.trackId } : {}),
    // Hand-off: the spine resolves the agent (THE route) before any session
    // exists, puts it on the roster and skips the playbook's executor.
    // Omitted when absent so an ordinary node is byte-identical to before.
    ...(handToAgentId ? { handToAgentId } : {}),
    // A session's worker: the run is spawned FROM that session (the spine's
    // `recordSessionSpawn`). Omitted when absent so an ordinary node is
    // byte-identical to before.
    ...(parentSessionId ? { parentSessionId } : {}),
    // A worker node: the spine gates the fire and sizes the run. Its
    // automation is what the backlog / in-flight / ceiling counts key on.
    ...(data.worker
      ? {
          worker: {
            ...data.worker,
            automationId: automationContext?.automationId ?? null,
          },
        }
      : {}),
    goalResolver,
    // The `@{arg:...}` half of the goal grammar. `goalResolver` speaks only
    // {{mustache}} and returns undefined for a pure `@{arg:}` template (saying
    // "wrong resolver for this grammar"); the spine then substitutes against
    // `params` — and without this it would substitute the PLAYBOOK's template,
    // silently discarding the node's goal for exactly the authoring grammar the
    // command templates use. Handing the spine the override template makes both
    // grammars resolve the same string.
    goalTemplateOverride: data.goalOverride,
    chainContext,
    // ASKS FIRST: the parent automation's writes ask first, so the session
    // it starts asks first too (stamped like a stamped playbook's session).
    // Omitted when unstamped so an ordinary node is byte-identical to before.
    ...(automationContext?.asksFirstWrites === true
      ? { forceProposeWrites: true }
      : {}),
    // UNATTENDED: no caller to ask, exactly like `unenabledSkillPreflight`
    // above. A required param nobody supplied goes back to the AUTOMATION as a
    // refusal (founder decision E3, 2026-10-27): this step fails with the
    // spine's `PlaybookParamsError`, naming the param, in the automation's run
    // history — never a slot in a person's Needs you for a value the rule was
    // supposed to supply, and never `""` substituted into the instruction.
    onMissingRequired: "refuse",
  });

  // A ONE-SHOT run (`executor: "generate"`) made its draft in this call and
  // filed it as a proposal on the subject: there is no session to stamp. The
  // step output names the run and the proposal (a reuse: the earlier run's
  // still-pending proposal).
  if (result.generated) {
    return {
      runId: result.generated.runId,
      status: result.generated.reused ? "reused" : "proposed",
      proposalId: result.generated.proposalId,
      reviewUrl: result.generated.reviewUrl,
      ...(result.generated.reused ? { reused: true } : {}),
    };
  }

  // Nobody was eligible. Do not throw — an empty list is a quiet week, not a
  // failed automation — and do not stamp a session onto the firing event,
  // because no session exists.
  if (result.session == null) {
    if (data.worker && result.skipped === WORKER_SKIP_REASONS.approvalsBacklog)
      return heldByBacklog(
        producerAgentUserId,
        automationContext?.requestedByAgentUserId
      );
    return {
      status: "skipped",
      reason: result.skipped ?? "no-subject",
    };
  }

  await backStampEventSession(
    automationContext?.triggerEventId,
    result.session.id
  );

  // Preserve the step-output contract downstream nodes read
  // (steps.<id>.output.{runId|sessionId|status}, or the reuse shape).
  if (result.reused) {
    return {
      sessionId: result.session.id,
      channelId: result.session.channelId,
      status: "reused",
      reused: true,
    };
  }
  return {
    runId: result.run?.id,
    sessionId: result.session.id,
    status: result.run?.status ?? "running",
  };
}

/**
 * A worker fire its approvals backlog HOLDS (arch F12). The step output is
 * the hold: `listHeldWorkerRuns` (`@synap/database`) finds it, and the
 * release (`utils/worker-backlog-release.ts`) re-runs it once the backlog
 * drains — an event-triggered fire has no next tick, so a plain skip dropped
 * the thing for good. The producer rides along so the release is governed
 * against the same agent the first fire was.
 */
function heldByBacklog(
  producerAgentUserId: string | null | undefined,
  /** An agent asked for the held run (0466): its release keeps that agent. */
  requestedByAgentUserId?: string | null
): Record<string, unknown> {
  return {
    status: "skipped",
    reason: WORKER_SKIP_REASONS.approvalsBacklog,
    [WORKER_HELD_OUTPUT_KEY]: true,
    ...(producerAgentUserId ? { producerAgentUserId } : {}),
    ...(requestedByAgentUserId ? { requestedByAgentUserId } : {}),
  };
}

/**
 * The subject came from what the run read (`loop.` / `steps.`), not from the
 * trigger, nor from an id written in the rule (one fixed thing it works on
 * every time).
 */
function subjectPickedByRule(
  mapping: Record<string, string> | undefined,
  resolved: Record<string, unknown>
): boolean {
  const from =
    resolved.entityId != null ? mapping?.entityId : mapping?.subjectId;
  if (typeof from !== "string") return false;
  return [...from.matchAll(/\{\{([^{}\n\r\u2028\u2029]+)\}\}/g)].some(
    ([, path]) => ["loop", "steps"].includes(parseContextPath(path!)?.[0] ?? "")
  );
}

/**
 * The batch an event belongs to (`data.batchId`, stamped by the facet door for
 * an import / capture apply) and the kind or role it names (`data.profileSlug`)
 * — or nothing for a single event.
 */
function batchOf(payload: Record<string, unknown>): {
  batchId?: string;
  batchSubjectKind?: string;
} {
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const batchId =
    typeof data.batchId === "string" && data.batchId ? data.batchId : null;
  if (!batchId) return {};
  return {
    batchId,
    ...(typeof data.profileSlug === "string" && data.profileSlug
      ? { batchSubjectKind: data.profileSlug }
      : {}),
  };
}

/** Why a condition of a start leaves its thing out, as the run row says it. */
const LEFT_OUT_REASON = {
  unless: WORKER_SKIP_REASONS.unlessProperty,
  only: WORKER_SKIP_REASONS.onlyValues,
  record: WORKER_SKIP_REASONS.recordNotMatched,
} as const;

/**
 * The first condition of the start this subject does not meet, or null. A run
 * with no subject has nothing that could match `only` / `record`, and nothing
 * `unless` could leave out. A condition that cannot be read fails the step with
 * its reason: neither "left out" nor "kept".
 */
async function leftOutBy(
  worker: PlaybookRunWorkerSpec,
  subjectId: string | undefined,
  run: { ownerId: string; workspaceId: string | null }
): Promise<{ reason: string; property?: string } | null> {
  const conditions = startConditions(worker);
  if (conditions.length === 0) return null;
  const met = subjectId
    ? ((
        await recordClausesMet({
          recordIds: [subjectId],
          asks: conditions.map(({ id, clause }) => ({
            id,
            clause,
            createdBy: run.ownerId,
            workspaceId: run.workspaceId,
            // Bound above, where the run's readers (`runReaders`) were asked,
            // whichever space keeps it.
            readable: true,
          })),
          onRefused: (_id, reason) => {
            throw new RecordClauseRefusedError(
              `playbook_run: this start's condition on the record cannot be read. ${reason}`
            );
          },
        })
      ).get(subjectId) ?? new Set<string>())
    : new Set(["unless"]);
  const missed = conditions.find((c) => !met.has(c.id));
  if (!missed) return null;
  return {
    reason: LEFT_OUT_REASON[missed.id],
    ...(missed.property ? { property: missed.property } : {}),
  };
}

/**
 * Does a `created` start have work left on its record? The record's status is
 * its own column for `entity.create.completed`, the role row's for
 * `entity_facet.attach.completed` (its fact carries the facet id). Any other
 * event, a playbook that is not read, a kind with no declared lifecycle or a
 * record with no status: not judged (true). Reads: what `readPlaybookWorkLeft`
 * reads, and for a role the facet row.
 */
async function createdStartHasWork(
  playbookId: string | undefined,
  context: StepContext,
  recordStatus: string | null,
  workspaceId: string | null
): Promise<boolean> {
  const { eventType, data } = context.trigger.payload as {
    eventType?: unknown;
    data?: { facetId?: unknown };
  };
  let current: string | null;
  if (eventType === "entity.create.completed") {
    current = recordStatus;
  } else if (
    eventType === "entity_facet.attach.completed" &&
    typeof data?.facetId === "string" &&
    isUuid(data.facetId)
  ) {
    const facet = await db.query.entityFacets.findFirst({
      columns: { status: true },
      where: eq(entityFacets.id, data.facetId),
    });
    current = facet?.status ?? null;
  } else {
    return true;
  }
  if (current === null) return true;
  const hasWorkAt = await readPlaybookWorkLeft(playbookId, workspaceId);
  return hasWorkAt?.(current) ?? true;
}
