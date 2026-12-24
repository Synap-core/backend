/**
 * A STEP THAT IS A PLAYBOOK (runner engine slice 4, spec 7111934d §3.2).
 *
 * A stage that `uses` a playbook is worked by a CHILD RUN of that playbook,
 * pinned at the version the step names. {@link startStageChild} starts it when
 * the stage runner enters the step (`stage-runner.ts`):
 *   - `runPlaybook` with `pinnedVersion`, the `with`-mapped params, the
 *     parent's subject, `parentSessionId` + `suspendedIntent` (the existing
 *     spawn and `blocked_by` edges) and the step's resolved runner (an agent
 *     → `handToAgentId`, Synap AI → `runOn`);
 *   - the child is the PERSON's run, never an agent draft: started with the
 *     owner and no `agentUserId`, because the parent run was already accepted
 *     (an agent naming another agent went through the hand-off gate before);
 *   - its session is stamped `metadata.stageOf` (the parent step);
 *   - the parent's step row waits (`waiting_child`, `child_session_id`) and
 *     the parent PAUSES on the child (`hold.until.moves focus_session:<child>
 *     to closed`, resumed by the existing hold-resume worker).
 *
 * {@link settleStageChild} runs when the child ENDS, through the Wait its
 * start binds ({@link bindStageChildSettle}; `settle_stage_child`,
 * {@link settleStageChildWaitEffect}, Waits plan W5a; it replaced the close
 * reactor):
 *   - delivered (`closed`): the parent step's slots get the child's outputs by
 *     label (or `uses.outputs`) through the one slot door
 *     (`satisfyStageSlotsFromChild`), the step row is done; then, when the
 *     NEXT step declares no gate and every required slot of this step is met,
 *     the parent is resumed and advanced into it through the advance door (a
 *     deterministic chain needs no agent turn between steps); otherwise the
 *     parent's agent is told what is missing;
 *   - cancelled or failed: nothing advances. The step's `onFail.toStage`, when
 *     declared, is taken (the dropped child stops blocking: the pod made the
 *     re-plan the author declared); else the hold stays (a dropped blocker
 *     holds until a re-plan, decision 2026-10-22) and the agent is told.
 * Idempotent: only the step row still `waiting_child` is settled (compare and
 * set), so a replayed close does nothing. Never throws.
 */

import type { RoomPostRecord } from "@synap-core/types/ask";
import {
  STAGE_CHILD_WAIT_ORIGIN,
  and,
  bindStageChildWait,
  db,
  desc,
  eq,
  focusSessions,
  liveRunStatusWhere,
  playbookRuns,
  setSessionStatus,
  entities,
} from "@synap/database";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { sessionStageRuns } from "@synap/database/schema";
import { runWorkerOf, type RunWorker } from "../runs/run-holder.js";
import {
  sessionClosedAs,
  TERMINAL_SESSION_STATUSES,
} from "@synap-core/types/focus-sessions";
import { closedNotDoneRecordedSql } from "../focus-sessions/session-closed-as.js";
import {
  resolveStageGate,
  resolveStageRef,
  type ExpectedOutput,
  type PlaybookStageUses,
} from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import {
  CLOSED_WITH_WORK_OPEN,
  readStageOf,
  type StageOf,
} from "./stage-of.js";

const logger = createLogger({ module: "playbooks/stage-child" });

/** A stage as a frozen definition carries it (stored jsonb: data). */
interface ChildStage {
  key: string;
  name?: string;
  uses?: PlaybookStageUses;
  expectedOutputs?: unknown;
  onFail?: { toStage?: unknown };
  gate?: unknown;
}

function stagesOf(snapshot: unknown): ChildStage[] {
  const stages = (snapshot as { stages?: unknown } | null)?.stages;
  return Array.isArray(stages)
    ? stages.filter(
        (s): s is ChildStage =>
          !!s &&
          typeof s === "object" &&
          typeof (s as ChildStage).key === "string"
      )
    : [];
}

const nameOf = (s: ChildStage) => s.name?.trim() || s.key;

/** A value at a dotted identifier path (the grammar `uses.with` is checked against). */
function atPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * The child's params from `uses.with` (child param ← a parent param, or a
 * path on the parent's subject: `subject.<field>` reads the subject's id,
 * title or a property). Pure. A path that resolves to nothing is left out, so
 * the child's own `required` rule decides (the child is started with `owe`).
 */
export function mapStageChildParams(
  withMap: Record<string, string> | undefined,
  parentParams: Record<string, unknown>,
  subject: Record<string, unknown> | null
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [childParam, path] of Object.entries(withMap ?? {})) {
    const value = path.startsWith("subject.")
      ? subject
        ? atPath(subject, path.slice("subject.".length))
        : undefined
      : atPath(parentParams, path);
    if (value !== undefined) out[childParam] = value;
  }
  return out;
}

/** The parent slots a `uses` step expects back, each with its child label. Pure. */
export function stageChildWanted(
  stage: Pick<ChildStage, "expectedOutputs" | "uses">
): Array<{ parentLabel: string; childLabel: string; required: boolean }> {
  const declared = Array.isArray(stage.expectedOutputs)
    ? (stage.expectedOutputs as ExpectedOutput[])
    : [];
  const mapping = stage.uses?.outputs ?? {};
  return declared
    .filter((o) => typeof o?.label === "string" && o.label.trim())
    .map((o) => ({
      parentLabel: o.label,
      childLabel: mapping[o.label] ?? o.label,
      required: o.optional !== true,
    }));
}

/**
 * A pod notice in the session's room (role system): nobody typed it. Returns
 * the message's id (the prior one on a retried key), or null when there is no
 * room or the post failed.
 */
export async function roomLine(
  session: { id: string; userId: string; channelId: string | null },
  content: string,
  key: string,
  /** What the line records, for a surface to open. */
  record?: RoomPostRecord
): Promise<string | null> {
  if (!session.channelId) return null;
  try {
    const { postChannelMessage } = await import("../messaging/post-message.js");
    const posted = await postChannelMessage({
      channelId: session.channelId,
      content,
      userId: session.userId,
      role: "system",
      idempotencyKey: key,
      ...(record ? { record } : {}),
    });
    return posted.messageId ?? null;
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id },
      "stage child: room line failed"
    );
    return null;
  }
}

/**
 * THE one spawner of a child run that works a step of a parent run. A step
 * that `uses` a playbook (`startStageChild`) and each batch of a `forEach`
 * step start their run here, so these are written once: the person's-run
 * start (the parent was accepted: no proposal, no agent draft), the
 * `stageOf` stamp, the parent edge, the pinned version and the runner mapping
 * (`handTo` → `runOn` / `handToAgentId`, `persona` → `agentType`). Returns the
 * child's session, or why nothing started. Throws only what `runPlaybook`
 * throws.
 */
export async function spawnStageChildRun(p: {
  session: { id: string; userId: string; workspaceId: string };
  stageKey: string;
  stageRunId: string;
  /** The step's resolved runner: an agent id, `"synap_ai"`, or null. */
  handTo: string | null;
  /** Synap AI's persona (`agents.slug`) when the step names one. */
  persona: string | null;
  playbookId: string;
  pinnedVersion?: number;
  params: Record<string, unknown>;
  subjectId: string | null;
  /** What the parent waits on, in the parent's words ("Step Edit"). */
  suspendedIntent: string;
  goalResolver?: (goalTemplate: string) => string | undefined;
}): Promise<
  | { child: { id: string; title: string | null; goal: string } }
  | { error: string }
> {
  const stageOf: StageOf = {
    sessionId: p.session.id,
    stageKey: p.stageKey,
    stageRunId: p.stageRunId,
  };
  const { runPlaybook } = await import("./run-playbook.js");
  const started = await runPlaybook({
    playbookId: p.playbookId,
    ...(p.pinnedVersion !== undefined
      ? { pinnedVersion: p.pinnedVersion }
      : {}),
    workspaceId: p.session.workspaceId,
    // The person's run (never an agent draft): the parent was accepted.
    userId: p.session.userId,
    params: p.params,
    onMissingRequired: "owe",
    ...(p.subjectId ? { subjectId: p.subjectId } : {}),
    parentSessionId: p.session.id,
    suspendedIntent: p.suspendedIntent,
    stageOf,
    ...(p.goalResolver ? { goalResolver: p.goalResolver } : {}),
    ...(p.handTo === "synap_ai"
      ? { runOn: "synap_ai" as const }
      : p.handTo
        ? { handToAgentId: p.handTo }
        : {}),
    ...(p.persona ? { agentType: p.persona } : {}),
  });
  const child = started.session;
  if (!child) {
    return {
      error: `nothing was started (${"skipped" in started ? String(started.skipped) : "no session"}).`,
    };
  }
  return { child };
}

/**
 * Bind the Wait that settles the step when this child run ENDS (W5a: the
 * one path; it replaced the close reactor). Both spawners call it: a step
 * that `uses` a playbook ({@link startStageChild}, once its step row waits
 * on the child) and each batch of a `forEach` step (`stage-for-each.ts`). A refused bind is logged by the door
 * and leaves the start as it is. Never throws.
 */
export async function bindStageChildSettle(
  stageOf: Pick<StageOf, "sessionId" | "stageRunId">,
  childSessionId: string,
  parent: { userId: string; workspaceId: string | null }
): Promise<void> {
  try {
    await bindStageChildWait(db, {
      parentSessionId: stageOf.sessionId,
      stageRunId: stageOf.stageRunId,
      childSessionId,
      userId: parent.userId,
      workspaceId: parent.workspaceId,
    });
  } catch (err) {
    logger.error(
      { err, childSessionId, parentSessionId: stageOf.sessionId },
      "stage child: binding its settle Wait failed — the step will not settle by itself"
    );
  }
}

/**
 * Pause a parent run while a step's child run(s) work it: a system move from
 * active only (a parent already paused or closed is left alone),
 * with a hold that says what it waits on. A refused pause is logged; the step
 * row still says it waits, and the session stays as it was.
 */
export async function pauseParentOnChild(p: {
  session: { id: string; userId: string; status: string };
  reason: string;
  /** What it waits on: `focus_session:<child>` or `session_stage_run:<row>`. */
  holdRef: string;
  holdReason: string;
  /** Resumes by itself when this moves (one child's close). */
  until?: { moves: string; to?: string };
}): Promise<void> {
  const { session } = p;
  // Only a running parent pauses: a planned step (`forming`) has not
  // started, and a stage never moves it (P1).
  if (session.status !== "active") return;
  await setSessionStatus(db, {
    sessionId: session.id,
    from: "active",
    to: "paused",
    actor: { kind: "system", userId: session.userId },
    reason: p.reason,
    hold: {
      on: "agent",
      ref: p.holdRef,
      reason: p.holdReason,
      ...(p.until ? { until: p.until } : {}),
    },
  }).catch((err: unknown) => {
    logger.warn(
      { err, sessionId: session.id },
      "stage child: the pause on the child run was refused"
    );
  });
}

export type StartStageChildResult =
  | { status: "started"; childSessionId: string }
  | { status: "failed"; error: string };

/**
 * Start the child run that works step `stage` of the parent session, then put
 * the step and the parent in their waiting states. `handTo` is the step's
 * resolved runner: an agent id, `"synap_ai"`, or null (nothing named: the
 * child resolves its runner as any fresh run does). Never throws: a refused
 * start leaves the step row `failed` and says why in the room.
 */
export async function startStageChild(p: {
  session: {
    id: string;
    userId: string;
    channelId: string | null;
    workspaceId: string | null;
    status: string;
  };
  stage: ChildStage;
  stageRunId: string;
  handTo: string | null;
  persona?: string | null;
}): Promise<StartStageChildResult> {
  const { session, stage } = p;
  const uses = stage.uses!;
  const stageName = nameOf(stage);
  const fail = async (error: string): Promise<StartStageChildResult> => {
    await db
      .update(sessionStageRuns)
      .set({ status: "failed", endedAt: new Date() })
      .where(eq(sessionStageRuns.id, p.stageRunId));
    await roomLine(
      session,
      `Step ${stageName} could not start its playbook: ${error}`,
      `stage-child:${p.stageRunId}:failed`
    );
    return { status: "failed", error };
  };
  try {
    if (!session.workspaceId) return await fail("the run has no space.");
    const row = await db.query.focusSessions.findFirst({
      columns: { metadata: true, subjectEntityId: true },
      where: eq(focusSessions.id, session.id),
    });
    const { RUN_PARAMS_METADATA_KEY } = await import("./playbook-lifecycle.js");
    const parentParams =
      ((row?.metadata as Record<string, unknown> | null)?.[
        RUN_PARAMS_METADATA_KEY
      ] as Record<string, unknown> | undefined) ?? {};
    let subject: Record<string, unknown> | null = null;
    if (row?.subjectEntityId) {
      const [e] = await db
        .select({
          id: entities.id,
          title: entities.title,
          properties: entities.properties,
        })
        .from(entities)
        .where(eq(entities.id, row.subjectEntityId))
        .limit(1);
      if (e) {
        subject = {
          ...((e.properties as Record<string, unknown> | null) ?? {}),
          id: e.id,
          title: e.title,
        };
      }
    }
    const spawned = await spawnStageChildRun({
      session: {
        id: session.id,
        userId: session.userId,
        workspaceId: session.workspaceId,
      },
      stageKey: stage.key,
      stageRunId: p.stageRunId,
      handTo: p.handTo,
      persona: p.persona ?? null,
      playbookId: uses.playbookId,
      ...(typeof uses.version === "number"
        ? { pinnedVersion: uses.version }
        : {}),
      params: mapStageChildParams(uses.with, parentParams, subject),
      subjectId: row?.subjectEntityId ?? null,
      suspendedIntent: `Step ${stageName}`,
    });
    if ("error" in spawned) return await fail(spawned.error);
    const child = spawned.child;
    await db
      .update(sessionStageRuns)
      .set({ status: "waiting_child", childSessionId: child.id })
      .where(eq(sessionStageRuns.id, p.stageRunId));
    // Its end settles the step through its Wait (W5a), bound once the step
    // waits on it: a Wait met before would find no step to settle.
    await bindStageChildSettle(
      { sessionId: session.id, stageRunId: p.stageRunId },
      child.id,
      session
    );
    await roomLine(
      session,
      `Step ${stageName} is its own run: "${child.title ?? child.goal}". This run goes on when it is done.`,
      `stage-child:${p.stageRunId}:started`
    );
    await pauseParentOnChild({
      session,
      reason: `Step ${stageName} waits for its own run.`,
      holdRef: `focus_session:${child.id}`,
      holdReason: `Step ${stageName} is worked by its own run.`,
      until: { moves: `focus_session:${child.id}`, to: "closed" },
    });
    return { status: "started", childSessionId: child.id };
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, stageKey: stage.key },
      "stage child: starting the child run failed"
    );
    return await fail(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Tell the parent run's agent about its step: a room line always; then, by
 * who works the run now ({@link runWorkerOf}, the holder first): an agent
 * bound for dispatch through its binding (the one send door); a Synap AI run
 * one turn; anyone else (a pull agent, which finds it in the room and its
 * orient; an agent not named yet; a person; nobody) nothing more.
 *
 * A positive allowlist (finding dd19a067): on 28 Nov 2026 four step children
 * of runs HELD by a claude-web agent (pull, cannot be woken) were cancelled;
 * only `runOn` was read, so each parent looked like a Synap AI run and got a
 * "meta" turn, which broke and failed the agent's run 5 s later.
 */
export async function tellRunAgent(
  parent: { id: string; userId: string; channelId: string | null },
  worker: RunWorker,
  content: string,
  key: string
): Promise<void> {
  const messageId = await roomLine(parent, content, key);
  try {
    if (worker.kind === "none") return;
    if (worker.kind === "agent") {
      const { resolveAgentReach } =
        await import("../agent-dispatch/agent-binding.js");
      if ((await resolveAgentReach(worker.agentUserId)) !== "dispatch") return;
      const { wakeExternalAgent } =
        await import("../agent-dispatch/wake-external-agent.js");
      await wakeExternalAgent({
        sessionId: parent.id,
        agentUserId: worker.agentUserId,
        kind: "message",
        text: content,
        idempotencyKey: key,
      });
      return;
    }
    // The turn answers the room line: the door reads that message, and
    // without its id no turn starts at all.
    if (!parent.channelId || !messageId) return;
    const { triggerAutoRespond } =
      await import("../../utils/trigger-auto-respond.js");
    await triggerAutoRespond({
      channelId: parent.channelId,
      userMessageId: messageId,
      content,
      sourceUserId: parent.userId,
      focusSessionId: parent.id,
      agentType: "meta",
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: parent.id },
      "stage child: telling the run's agent failed (the room says it)"
    );
  }
}

/** Resume a paused parent (system move, compare and set from `paused`). */
export async function resumeParent(
  parentId: string,
  userId: string,
  why: string
) {
  await setSessionStatus(db, {
    sessionId: parentId,
    from: ["paused"],
    to: "active",
    actor: { kind: "system", userId },
    reason: why,
  }).catch((err: unknown) => {
    logger.warn({ err, parentId }, "stage child: resuming the parent failed");
  });
}

export type SettleStageChildResult =
  | { status: "not_a_step" | "settled_already" }
  | {
      status: "advanced" | "told" | "on_fail" | "dropped";
      satisfied: string[];
      toStage?: string;
    }
  /** A child of a `forEach` step: others still run, or the step is done. */
  | {
      status: "fan_out_waiting" | "fan_out_done";
      /** The batches whose run failed or was cancelled (1-based part numbers). */
      failed: number[];
      toStage?: string;
    }
  /** Settling broke (logged): judged again; a part may be settled. */
  | { status: "settle_failed"; error: string };

/**
 * A child run that works a step closed: settle the step (see the header).
 * Never throws. A fault (a lost connection, a write that broke) is
 * `settle_failed`, judged again, NEVER `not_a_step`: that one ends the Wait
 * for good, and the step would never settle. A retry after the step row
 * was settled reads `settled_already`.
 */
export async function settleStageChild(
  childSessionId: string
): Promise<SettleStageChildResult> {
  try {
    return await settleStageChildUnsafe(childSessionId);
  } catch (err) {
    logger.error(
      { err, childSessionId },
      "stage child: settling the parent step failed"
    );
    return {
      status: "settle_failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function settleStageChildUnsafe(
  childSessionId: string
): Promise<SettleStageChildResult> {
  const child = await db.query.focusSessions.findFirst({
    columns: {
      id: true,
      userId: true,
      status: true,
      metadata: true,
      title: true,
      goal: true,
    },
    where: eq(focusSessions.id, childSessionId),
  });
  const stageOf = child ? readStageOf(child.metadata) : null;
  if (!child || !stageOf) return { status: "not_a_step" };
  const ended = child.status as string;
  if (!(TERMINAL_SESSION_STATUSES as readonly string[]).includes(ended)) {
    return { status: "not_a_step" };
  }
  // Only a close can be a close-anyway: cancelled and failed are not done regardless.
  const closedNotDone =
    ended === "closed"
      ? ((
          await db
            .select({ closedNotDone: closedNotDoneRecordedSql() })
            .from(focusSessions)
            .where(eq(focusSessions.id, child.id))
        )[0]?.closedNotDone ?? false)
      : false;
  const closedAs = sessionClosedAs(ended, closedNotDone);
  const parent = await db.query.focusSessions.findFirst({
    columns: {
      id: true,
      userId: true,
      channelId: true,
      currentStage: true,
      workspaceId: true,
      projectId: true,
      playbookId: true,
      subjectEntityId: true,
      expectedOutputs: true,
    },
    where: and(
      eq(focusSessions.id, stageOf.sessionId),
      // The owner floor: a child stamped for someone else's session is not one.
      eq(focusSessions.userId, child.userId)
    ),
  });
  if (!parent) return { status: "not_a_step" };

  // A child of a `forEach` step: its batch is settled on the step's fan-out.
  if (stageOf.forEachIndex !== undefined) {
    const { settleFanOutChild } = await import("./stage-for-each.js");
    return settleFanOutChild({
      child,
      ended,
      closedAs,
      parent,
      stageOf: { ...stageOf, forEachIndex: stageOf.forEachIndex },
    });
  }

  // Compare and set: only the entry still waiting on THIS child is settled.
  const delivered = closedAs === "done";
  const endedText =
    ended === "closed"
      ? `${CLOSED_WITH_WORK_OPEN} (child session ${child.id})`
      : ended;
  const [claimed] = await db
    .update(sessionStageRuns)
    .set({
      status: delivered
        ? "done"
        : ended === "cancelled"
          ? "cancelled"
          : "failed",
      endedAt: new Date(),
    })
    .where(
      and(
        eq(sessionStageRuns.id, stageOf.stageRunId),
        eq(sessionStageRuns.sessionId, parent.id),
        eq(sessionStageRuns.childSessionId, child.id),
        eq(sessionStageRuns.status, "waiting_child")
      )
    )
    .returning({ id: sessionStageRuns.id });
  if (!claimed) return { status: "settled_already" };

  const [run] = await db
    .select({
      definitionSnapshot: playbookRuns.definitionSnapshot,
      runOn: playbookRuns.runOn,
      holder: playbookRuns.holder,
      executor: playbookRuns.executor,
    })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, parent.id),
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  const stages = stagesOf(run?.definitionSnapshot);
  const index = stages.findIndex((s) => s.key === stageOf.stageKey);
  const stage = stages[index];
  const worker: RunWorker = run ? runWorkerOf(run) : { kind: "none" };
  const stageName = stage ? nameOf(stage) : stageOf.stageKey;
  const childName = child.title ?? child.goal ?? "its run";
  const key = `stage-child:${stageOf.stageRunId}:settled`;

  if (!delivered) {
    const toStage = stage
      ? resolveStageRef(
          stages,
          typeof stage.onFail?.toStage === "string"
            ? stage.onFail.toStage
            : null
        )
      : null;
    if (toStage && parent.currentStage === stageOf.stageKey) {
      // The author declared where a failed step goes: the dropped child stops
      // blocking the run, which resumes there.
      const { removeSessionBlocker } =
        await import("../focus-sessions/session-blocked-by.js");
      await removeSessionBlocker({
        sessionId: parent.id,
        blockerSessionId: child.id,
        userId: parent.userId,
        reason: `The step's run was ${endedText}`,
      }).catch((err: unknown) =>
        logger.warn({ err }, "stage child: dropping the blocker failed")
      );
      await resumeParent(
        parent.id,
        parent.userId,
        `Step ${stageName}'s run was ${endedText}: back to its declared step.`
      );
      const { advanceSessionStage } =
        await import("../focus-sessions/advance-stage.js");
      await advanceSessionStage({
        session: parent,
        toStage,
        userId: parent.userId,
        stageWrite: "door",
        viaOnFail: true,
      });
      await roomLine(
        parent,
        `Step ${stageName}'s run "${childName}" was ${endedText}: the run goes back to step ${nameOf(stages.find((s) => s.key === toStage)!)}.`,
        key
      );
      return { status: "on_fail", satisfied: [], toStage };
    }
    await tellRunAgent(
      parent,
      worker,
      `Step ${stageName}'s run "${childName}" was ${endedText} without delivering. This run waits until it is re-planned: run the step again, or drop the wait on that run and move on.`,
      key
    );
    return { status: "dropped", satisfied: [] };
  }

  const wanted = stage ? stageChildWanted(stage) : [];
  const { satisfyStageSlotsFromChild } =
    await import("../focus-sessions/satisfy-expected-output.js");
  const verdict = await satisfyStageSlotsFromChild({
    sessionId: parent.id,
    userId: parent.userId,
    childSessionId: child.id,
    wanted,
  });
  const satisfied = verdict.satisfied.map((s) => s.label);

  // Every required slot of the step met, read off the parent as it now stands.
  const { findSlotIndex } = await import("../focus-sessions/slot-keys.js");
  const after: ExpectedOutput[] =
    verdict.outputs ??
    (Array.isArray(parent.expectedOutputs)
      ? (parent.expectedOutputs as ExpectedOutput[])
      : []);
  const missing = wanted
    .filter((w) => w.required)
    .filter((w) => {
      const i = findSlotIndex(after, { label: w.parentLabel }, (s) => !!s);
      return i === -1 || after[i]!.status !== "done";
    })
    .map((w) => w.parentLabel);
  const next = index >= 0 ? stages[index + 1] : undefined;
  const nextGated = next ? resolveStageGate(next) !== undefined : false;

  if (
    next &&
    !nextGated &&
    missing.length === 0 &&
    parent.currentStage === stageOf.stageKey
  ) {
    await resumeParent(
      parent.id,
      parent.userId,
      `Step ${stageName}'s run delivered.`
    );
    const { advanceSessionStage } =
      await import("../focus-sessions/advance-stage.js");
    await advanceSessionStage({
      session: parent,
      toStage: next.key,
      userId: parent.userId,
      stageWrite: "door",
    });
    return { status: "advanced", satisfied, toStage: next.key };
  }

  const why = !next
    ? "it was the last step: close the run when it is done."
    : missing.length > 0
      ? `it did not deliver ${missing.join(", ")}: produce ${missing.length === 1 ? "it" : "them"}, then move on.`
      : nextGated
        ? `the next step, ${nameOf(next)}, is gated: move on when it is right to.`
        : "the run moved meanwhile: pick up from where it is.";
  await tellRunAgent(
    parent,
    worker,
    `Step ${stageName}'s run "${childName}" is done${satisfied.length > 0 ? ` (delivered ${satisfied.join(", ")})` : ""}; ${why}`,
    key
  );
  return { status: "told", satisfied };
}

/**
 * THE SETTLE AS A WAIT'S EFFECT (`settle_stage_child`, W5a): the Wait a
 * child's start binds (`bindStageChildWait`) fires when the child ENDS, and
 * the Waits evaluator runs this outside a transaction, under its claim (the
 * settle posts lines and may start an agent turn). Registered at boot by
 * apps/api (`registerWaitEffect`). A step already settled, or a child that
 * is no longer one, ends the Wait `superseded`; a settle that broke is tried
 * again in {@link STAGE_CHILD_SETTLE_RETRY_S}.
 */
export const STAGE_CHILD_SETTLE_RETRY_S = 300;

export const settleStageChildWaitEffect: WaitEffectOutside = {
  origins: [STAGE_CHILD_WAIT_ORIGIN],
  leaseSeconds: STAGE_CHILD_SETTLE_RETRY_S,
  // NOT under the chain guard (lead decision on #2004). The depth cap stops
  // a RULE's reactions from looping; this settle is the system finishing a
  // structure the playbook declared, not a rule reacting. Under the guard, a
  // child closed deep in a causal chain would end this Wait `chain_depth`
  // and its step would never settle: the run stuck, which the close reactor
  // it replaces never did. The loop is bounded without it: each settle moves
  // the run along its finite list of declared steps, and a new child needs
  // a new step. (Threading the cause into the parent's advance, so the
  // chain is recorded across the settle, is a follow-up.)
  moves: false,
  async run({ effect }) {
    const childSessionId = effect.params?.childSessionId;
    if (typeof childSessionId !== "string") {
      return { status: "lost", outcomeCode: "not_a_step" };
    }
    const out = await settleStageChild(childSessionId);
    switch (out.status) {
      case "not_a_step":
        return { status: "lost", outcomeCode: "not_a_step" };
      case "settled_already":
        return { status: "lost", outcomeCode: "settled_already" };
      case "settle_failed":
        return { status: "again", afterSeconds: STAGE_CHILD_SETTLE_RETRY_S };
      default:
        return { status: "applied" };
    }
  },
};
