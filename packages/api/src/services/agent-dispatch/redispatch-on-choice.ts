/**
 * "Choose an agent" answered ⇒ the run that owed it is RE-DISPATCHED, through
 * the same executor path (`resolveExecutor("external-agent").run(ctx)` + the
 * ONE result writer `recordExecutorResult`), on the SAME run row.
 *
 * The external-agent executor failed the run and owed the person one
 * `CHOOSE_AGENT_SLOT_LABEL` slot; answering it writes `agentUserId` into the
 * session's params (the answer door, `answer-slot.ts`), which the executor
 * reads as the run param. The answer router (R5c, `builtin:answer-reaches-
 * its-question`) brings that answer here ({@link chooseAgentQuestion}) and
 * the run is dispatched again.
 *
 * IDEMPOTENT: the run is taken back `failed → queued` (WHERE status =
 * 'failed' AND external_agent IS NULL) before the executor runs — a second
 * delivery of the fact, or a second answer, finds nothing to take. It is
 * `running` once the chosen agent's provider starts the task.
 *
 * READS FIRST. Everything the dispatch reads (the session, its subject, the
 * playbook's grants, the agent to run on) is read BEFORE the run is taken
 * back ({@link planRedispatch}), and only the executor and the ONE result
 * writer run after it ({@link dispatchPlanned}). A passing fault in a read
 * then leaves the run where it was (`failed`, `blocked`), so the answer
 * router's retry (`reactions/answer-router.ts`) takes it back and dispatches
 * it; a read after the take-back would leave it `queued` with nothing
 * dispatched, and the retry would find nothing to take.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  desc,
  eq,
  drizzleSql,
  entities,
  focusSessions,
  playbookRuns,
  runHolder,
  setRunStatus,
} from "@synap/database";
import type {
  ExecutorRef,
  PlaybookStage,
  RunContext,
  RunResult,
} from "@synap/playbooks";
import type { Playbook, PlaybookRun } from "@synap/database/schema";
import { PARAM_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { isDeclinedValue } from "@synap-core/types/ask";
import { resolveExecutor } from "../playbooks/executors/registry.js";
import {
  recordExecutorResult,
  resolveRunChoice,
  runWorkOfSession,
} from "../playbooks/run-playbook.js";
import { runPromptFor } from "../playbooks/playbook-lifecycle.js";
import {
  getLinksFor,
  resolveGrantedCapabilities,
} from "../links/links-service.js";
import { CHOOSE_AGENT_SLOT_LABEL } from "../playbooks/executors/external-agent-executor.js";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import { updateExpectedOutputsLocked } from "../focus-sessions/delegate-output.js";
import { asRecord } from "./binding-call.js";
import type { QuestionKind } from "../reactions/answer-router.js";

const logger = createLogger({ module: "agent-dispatch/redispatch" });

export type RedispatchOutcome =
  | { status: "redispatched"; runId: string; runStatus: RunResult["status"] }
  | { status: "nothing_to_redispatch" };

export async function redispatchAfterAgentChoice(
  sessionId: string
): Promise<RedispatchOutcome> {
  const [failed] = await db
    .select()
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, sessionId),
        eq(playbookRuns.executor, "external-agent"),
        eq(playbookRuns.status, "failed"),
        drizzleSql`${playbookRuns.externalAgent} IS NULL`
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  if (!failed) return { status: "nothing_to_redispatch" };

  // Read first (see the header): a fault here leaves the run `failed`.
  const plan = await planRedispatch(failed, "external-agent");
  // Only the one that takes it back dispatches.
  const {
    rows: [run],
  } = await setRunStatus(db, {
    runId: failed.id,
    where: drizzleSql`${playbookRuns.externalAgent} IS NULL`,
    from: "failed",
    to: "queued",
    actor: { kind: "system" },
    reason: "The person chose an agent: dispatched again.",
    set: {
      error: null,
      completedAt: null,
      holder: runHolder("agent", null),
    },
  });
  if (!run) return { status: "nothing_to_redispatch" };
  return {
    status: "redispatched",
    runId: run.id,
    runStatus: await dispatchPlanned(run.id, plan),
  };
}

/**
 * A re-dispatch, read in full before the run is taken back: the executor
 * and what it runs with, or why it cannot run (its session is gone).
 */
export type RedispatchPlan =
  | { executor: ExecutorRef; ctx: RunContext }
  | { executor: ExecutorRef; ctx: null; error: string };

/**
 * Read what dispatching `run` through `executor` again needs, on the SAME
 * row and session, BEFORE the caller takes it back (see the header). Read
 * only. `run` is the row as it will be dispatched: a caller that changes the
 * run's input on the take-back passes the row with that input.
 */
export async function planRedispatch(
  run: PlaybookRun,
  executor: ExecutorRef
): Promise<RedispatchPlan> {
  const session = run.sessionId
    ? await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, run.sessionId),
      })
    : undefined;
  if (!session) {
    return {
      executor,
      ctx: null,
      error: "re-dispatch: the session no longer exists",
    };
  }
  let subjectName: string | undefined;
  let subjectProfile: string | undefined;
  if (session.subjectEntityId) {
    const subj = await db.query.entities.findFirst({
      columns: { title: true, type: true },
      where: eq(entities.id, session.subjectEntityId),
    });
    subjectName = subj?.title ?? undefined;
    subjectProfile = subj?.type ?? undefined;
  }
  const playbookLinks = await getLinksFor(
    run.createdBy,
    "playbook",
    run.playbookId
  );
  const capabilities = await resolveGrantedCapabilities(playbookLinks, {
    linkType: "grants",
    fromType: "playbook",
  });
  const snapshot = asRecord(run.definitionSnapshot);
  // An agent's run names its agent before the executor runs: the one on its
  // input, else the run choice over the session as it is now (its frozen
  // runner, the stored choice, the person's answer, then the last rungs).
  let input: Record<string, unknown> = {
    ...asRecord(run.input),
    runId: run.id,
  };
  if (executor === "external-agent" && !input.agentUserId) {
    const { handOff, runOn } = await resolveRunChoice({
      userId: session.userId,
      workspaceId: run.workspaceId ?? session.workspaceId,
      playbook: {
        id: run.playbookId,
        executor: "external-agent",
        runner: (snapshot.runner ?? null) as Playbook["runner"],
        requires: (snapshot.requires ?? []) as Playbook["requires"],
      },
      work: runWorkOfSession(session),
    });
    const agentUserId = handOff?.agentUserId ?? runOn.agentUserId;
    if (agentUserId) input = { ...input, agentUserId };
  }
  return {
    executor,
    ctx: {
      workspaceId: run.workspaceId ?? session.workspaceId ?? "",
      userId: run.createdBy,
      playbookId: run.playbookId,
      sessionId: session.id,
      channelId: session.channelId ?? null,
      goal: runPromptFor(session),
      ...(session.subjectEntityId
        ? { subjectId: session.subjectEntityId, subjectName, subjectProfile }
        : {}),
      stages: Array.isArray(snapshot.stages)
        ? (snapshot.stages as PlaybookStage[])
        : [],
      currentStage: session.currentStage,
      input,
      capabilities,
    },
  };
}

/**
 * Dispatch a run the caller already took back (`queued`), as
 * {@link planRedispatch} read it, and record what the executor says (the ONE
 * result writer, `recordExecutorResult`). No read of its own: see the
 * header. Shared by "Choose an agent" answered and a blocked run the person
 * starts again (`run-blocked-ask.ts`).
 */
export async function dispatchPlanned(
  runId: string,
  plan: RedispatchPlan
): Promise<RunResult["status"]> {
  if (!plan.ctx) {
    await recordExecutorResult(runId, { status: "failed", error: plan.error });
    return "failed";
  }
  let result: RunResult;
  try {
    result = await resolveExecutor(plan.executor).run(plan.ctx);
  } catch (err) {
    result = {
      status: "failed",
      error: err instanceof Error ? err.message : "Executor threw",
    };
  }
  await recordExecutorResult(runId, result);
  return result.status;
}

/**
 * An agent was BOUND (`agentUsers.setBinding`) ⇒ every session of its owner
 * still owed "Choose an agent" is re-dispatched — through the SAME door as an
 * answer to that slot ({@link redispatchAfterAgentChoice}), never a second
 * dispatch path. The owed slot is retired first, so a run that still cannot
 * pick one agent re-owes it FRESH (with the now-bindable agents as options)
 * instead of keeping the old zero-option ask. Each session is independent: one
 * failing re-dispatch is logged and the rest still run.
 */
export async function redispatchAfterAgentBound(
  ownerUserId: string
): Promise<Array<{ sessionId: string } & RedispatchOutcome>> {
  const label = normalizeExpectedLabel(CHOOSE_AGENT_SLOT_LABEL);
  const rows = await db
    .select({
      id: focusSessions.id,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, ownerUserId),
        drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([
          { label: CHOOSE_AGENT_SLOT_LABEL },
        ])}::jsonb`
      )
    )
    .limit(50);
  const owing = rows.filter((r) =>
    (Array.isArray(r.expectedOutputs) ? r.expectedOutputs : []).some(
      (o: { label?: string; status?: string } | null) =>
        normalizeExpectedLabel(o?.label) === label && o?.status !== "done"
    )
  );
  const out: Array<{ sessionId: string } & RedispatchOutcome> = [];
  for (const row of owing) {
    try {
      await updateExpectedOutputsLocked(row.id, (current) => {
        const next = current.filter(
          (o) =>
            !(normalizeExpectedLabel(o?.label) === label && o.status !== "done")
        );
        return next.length === current.length ? null : next;
      });
      out.push({
        sessionId: row.id,
        ...(await redispatchAfterAgentChoice(row.id)),
      });
    } catch (err) {
      logger.error(
        { err, sessionId: row.id },
        "agent bound — re-dispatching the run FAILED"
      );
    }
  }
  return out;
}

/**
 * The question kind "Choose an agent" (R5c, the answer router's registry,
 * `reactions/answer-router.ts`): a param slot of that label, answered with an
 * agent. A refusal names no agent: re-dispatching would fail and ask again.
 */
export const chooseAgentQuestion: QuestionKind = {
  key: "choose_agent",
  recognizes: (answered) =>
    answered.kind === PARAM_SLOT_KIND &&
    !isDeclinedValue(answered.value) &&
    normalizeExpectedLabel(answered.expectedLabel) ===
      normalizeExpectedLabel(CHOOSE_AGENT_SLOT_LABEL),
  async answer(answered) {
    const out = await redispatchAfterAgentChoice(answered.sessionId);
    logger.info(
      { sessionId: answered.sessionId, ...out },
      "agent chosen — run re-dispatch"
    );
    return out.status === "redispatched";
  },
};
