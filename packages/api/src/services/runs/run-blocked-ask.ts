/**
 * A run NOBODY CLAIMED is the person's to decide. The run reaper marks a
 * `queued` run its holder never took `blocked`, with the reason and who was
 * passed over (`playbook-run-reaper.ts`); the built-in rule
 * `builtin:blocked-run-asks-you` then asks the person through the one run
 * ask door (`raiseRunAsk`), the reason as the card's `why`, and the answer
 * router brings the answer back here ({@link runBlockedQuestion}, R5c).
 *
 * ONE CARD PER AUTOMATION: the blocked runs an automation started share the
 * card of the first one asked, and the answer applies to all of them. The
 * card chooses who runs it:
 *   - the same runner again, Synap AI's: taken back `queued` with a fresh
 *     window and dispatched again (`dispatchPlanned`) — unless a turn for its
 *     session still waits in pg-boss, which will claim it: then it only waits;
 *   - the same runner again, an agent's: taken back `queued`, fresh window;
 *   - another runner (Synap AI when the playbook allows it, or another awake
 *     agent bound for dispatch): taken back `queued` for it and dispatched;
 *   - stop: cancelled through the one cancel door (`cancelRun`).
 * A card asked before the choice existed answers yes / no: yes = the same
 * runner, no = stop.
 * The take-back is a compare-and-set from `blocked`, so a second answer or a
 * redelivered fact dispatches nothing. A run that moved meanwhile (claimed
 * after all) is left as it is. What a dispatch reads is read BEFORE the
 * take-back (`planRedispatch`), so a passing fault in a read leaves the run
 * `blocked` and the answer router's retry takes it back and dispatches it.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  playbookRuns,
  playbooks,
  runHolder,
  setRunStatus,
  uuidFromTextSql,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import type { PlaybookRun } from "@synap/database/schema";
import { a2aiTurnPendingIn } from "@synap/jobs";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import type { ExpectedOutput, SlotAsk } from "@synap/playbooks";
import { isOwedByYouIn, type RunHolder } from "@synap-core/types/units";
import {
  askOptionForChip,
  askOptionKey,
  type Ask,
} from "@synap-core/types/ask";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import { raiseRunAsk } from "./run-ask.js";
import { rowsOf } from "../../utils/execute-rows.js";
import type { QuestionKind } from "../reactions/answer-router.js";

const logger = createLogger({ module: "run-blocked-ask" });

/** The slot the person is asked on when nobody started a run. */
export const RUN_BLOCKED_SLOT_LABEL = "Nobody started this run";

/** SQL text: the automation that opened the session aliased `fs`, or NULL. */
function automationOf(fs: string): SQL {
  const m = drizzleSql.raw(`${fs}.metadata`);
  return drizzleSql`coalesce(
    ${m} ->> 'automationId',
    (SELECT ar.automation_id::text FROM automation_runs ar
      WHERE ar.id = ${uuidFromTextSql(drizzleSql`${m} ->> 'automationRunId'`)})
  )`;
}

/** The blocked runs that share `sessionId`'s card: its own, and its automation's. */
async function blockedRunsSharing(sessionId: string): Promise<PlaybookRun[]> {
  return db
    .select()
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.status, "blocked"),
        drizzleSql`${playbookRuns.sessionId} IN (
          SELECT peer.id FROM focus_sessions peer, focus_sessions me
          WHERE me.id = ${sessionId}::uuid
            AND (peer.id = me.id OR ${automationOf("peer")} = ${automationOf("me")})
        )`
      )
    )
    .orderBy(desc(playbookRuns.startedAt));
}

/** Who runs a blocked run, as the person picked it. */
export type BlockedRunChoice =
  | { kind: "same" }
  | { kind: "stop" }
  | { kind: "synap_ai" }
  | { kind: "agent"; agentUserId: string };

const SAME = "same";
const STOP = "stop";
const SYNAP_AI = "synap_ai";
/** How many other agents the card offers. */
const OTHER_AGENTS_MAX = 4;

/** The picked option's value, read back into a choice. */
export function blockedRunChoiceOf(value: string): BlockedRunChoice {
  if (value === SAME) return { kind: "same" };
  if (value === STOP) return { kind: "stop" };
  if (value === SYNAP_AI) return { kind: "synap_ai" };
  return { kind: "agent", agentUserId: value };
}

/** Synap AI may run this playbook: it exists and does not run only on agents. */
async function synapAiMayRun(playbookId: string): Promise<boolean> {
  const [playbook] = await db
    .select({ executor: playbooks.executor })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId))
    .limit(1);
  return !!playbook && playbook.executor !== "external-agent";
}

/**
 * The card: the same runner again (recommended), the other runners that can
 * take it now, or stop.
 */
async function askFor(
  run: { playbookId: string; holder: RunHolder | null },
  userId: string
): Promise<SlotAsk> {
  const synapAi = !run.holder || run.holder.kind === "synap_ai";
  const offerSynapAi = !synapAi && (await synapAiMayRun(run.playbookId));
  const { readAgentsForHandoff } =
    await import("../agent-dispatch/agents-for-handoff.js");
  const others = (await readAgentsForHandoff(userId)).agents
    .filter(
      (a) =>
        a.canTakeYourWork &&
        a.reach === "dispatch" &&
        a.wake.state === "awake" &&
        a.agentUserId !== run.holder?.id
    )
    .slice(0, OTHER_AGENTS_MAX);
  return {
    mode: "choose",
    options: [
      synapAi
        ? {
            label: "Try Synap AI again",
            value: SAME,
            recommended: true,
            description: "Synap AI starts the run again now",
          }
        : {
            label: "Keep waiting for its agent",
            value: SAME,
            recommended: true,
            description: "The agent gets another chance to pick it up",
          },
      ...(offerSynapAi
        ? [
            {
              label: "Run it on Synap AI",
              value: SYNAP_AI,
              description: "Synap AI starts the run now",
            },
          ]
        : []),
      ...others.map((a) => ({
        label: a.name?.trim() || "Agent",
        value: a.agentUserId,
        description: "This agent starts the run now",
      })),
      { label: "Stop the run", value: STOP, description: "The run is stopped" },
    ],
  };
}

/**
 * Ask the person about a run that just moved to `blocked`, unless its session
 * or another of the same automation already holds the open card. `false`:
 * nothing to ask. Throws when the question could not be handed over, so the
 * job that asks is retried.
 */
export async function askAboutBlockedRun(
  runId: string,
  reason: string
): Promise<boolean> {
  const [run] = await db
    .select({
      id: playbookRuns.id,
      status: playbookRuns.status,
      holder: playbookRuns.holder,
      sessionId: playbookRuns.sessionId,
      playbookId: playbookRuns.playbookId,
    })
    .from(playbookRuns)
    .where(eq(playbookRuns.id, runId))
    .limit(1);
  if (!run || run.status !== "blocked" || !run.sessionId) return false;
  const session = await db.query.focusSessions.findFirst({
    columns: { id: true, userId: true, channelId: true, expectedOutputs: true },
    where: eq(focusSessions.id, run.sessionId),
  });
  if (!session) return false;
  const outputs = (session.expectedOutputs ?? []) as ExpectedOutput[];
  const label = normalizeExpectedLabel(RUN_BLOCKED_SLOT_LABEL);
  // Handed over by a try that failed after it: that card stands.
  if (
    outputs.some(
      (o) =>
        normalizeExpectedLabel(o?.label) === label && isOwedByYouIn(o, outputs)
    )
  ) {
    return false;
  }
  const [carded] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      drizzleSql`${focusSessions.id} <> ${session.id}::uuid
        AND ${automationOf("focus_sessions")} IS NOT NULL
        AND ${automationOf("focus_sessions")} = (
          SELECT ${automationOf("me")} FROM focus_sessions me WHERE me.id = ${session.id}::uuid
        )
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${focusSessions.expectedOutputs}) slot
          WHERE slot ->> 'label' = ${RUN_BLOCKED_SLOT_LABEL}
            AND slot ->> 'owner' = 'human'
            AND slot ->> 'status' IS DISTINCT FROM 'done'
        )`
    )
    .limit(1);
  if (carded) return false;
  const ask = await askFor(
    { playbookId: run.playbookId, holder: run.holder ?? null },
    session.userId
  );
  const asked = await raiseRunAsk({
    runId: run.id,
    session: {
      id: session.id,
      userId: session.userId,
      channelId: session.channelId,
    },
    askingAgentUserId: null,
    slot: {
      kind: "decision",
      label: RUN_BLOCKED_SLOT_LABEL,
      status: "pending",
      unblocks: "The run starts, or stops",
    } satisfies ExpectedOutput,
    blockedReason: "decision",
    why: reason,
    question: `${reason} Who should run it?`.trim(),
    ask,
    idempotencyKey: `run-blocked:${run.id}`,
  });
  if (!asked) throw new Error(`Could not ask about blocked run ${run.id}`);
  return true;
}

type BlockedAnswer =
  "restarted" | "waiting" | "cancelled" | "refused" | "nothing";

/**
 * The choice a picked chip stands for, only when the session's card OFFERED
 * it (`askOptionForChip`): an answer naming anything else is refused.
 */
export async function offeredBlockedRunChoice(
  sessionId: string,
  chipValue: string
): Promise<BlockedRunChoice | null> {
  const session = await db.query.focusSessions.findFirst({
    columns: { expectedOutputs: true },
    where: eq(focusSessions.id, sessionId),
  });
  const slot = ((session?.expectedOutputs ?? []) as ExpectedOutput[]).find(
    (o) =>
      normalizeExpectedLabel(o?.label) ===
      normalizeExpectedLabel(RUN_BLOCKED_SLOT_LABEL)
  );
  const offered = askOptionForChip(slot?.ask as Ask | undefined, {
    value: chipValue,
  });
  return offered ? blockedRunChoiceOf(askOptionKey(offered)) : null;
}

async function applyToRun(
  run: PlaybookRun,
  answeredBy: string,
  choice: BlockedRunChoice
): Promise<BlockedAnswer> {
  if (choice.kind === "stop") {
    const { cancelRun } = await import("../agent-dispatch/cancel-run.js");
    const out = await cancelRun({ runId: run.id, userId: answeredBy });
    return out.status === "cancelled" ? "cancelled" : "nothing";
  }
  if (choice.kind === "synap_ai" && !(await synapAiMayRun(run.playbookId))) {
    return "refused";
  }
  const { planRedispatch, dispatchPlanned } =
    await import("../agent-dispatch/redispatch-on-choice.js");
  if (choice.kind === "agent") {
    const input = {
      ...((run.input as Record<string, unknown> | null) ?? {}),
      agentUserId: choice.agentUserId,
    };
    // Read first (see the header): a fault here leaves the run `blocked`.
    const plan = await planRedispatch({ ...run, input }, "external-agent");
    const {
      rows: [taken],
    } = await setRunStatus(db, {
      runId: run.id,
      from: "blocked",
      to: "queued",
      actor: { kind: "human", userId: answeredBy },
      reason: "The person handed the run to another agent.",
      set: {
        holder: runHolder("agent", choice.agentUserId),
        executor: "external-agent",
        input,
      },
    });
    if (!taken) return "nothing";
    await dispatchPlanned(taken.id, plan);
    return "restarted";
  }
  const holder =
    choice.kind === "synap_ai"
      ? runHolder("synap_ai", null)
      : (run.holder ?? runHolder("synap_ai", null));
  const synapAi = holder.kind === "synap_ai";
  // Read first (see the header). A turn still queued for the session claims
  // the run when it starts: a second dispatch would be a second turn on the
  // same run, so then it only waits.
  const pending =
    synapAi && run.sessionId
      ? rowsOf<{ pending: boolean }>(
          await db.execute(
            drizzleSql`SELECT ${a2aiTurnPendingIn(drizzleSql`${run.sessionId}`)} AS pending`
          )
        )[0]?.pending === true
      : false;
  const plan =
    synapAi && run.sessionId && !pending
      ? await planRedispatch(run, "is-agent")
      : null;
  const {
    rows: [taken],
  } = await setRunStatus(db, {
    runId: run.id,
    from: "blocked",
    to: "queued",
    actor: { kind: "human", userId: answeredBy },
    reason:
      choice.kind === "synap_ai"
        ? "The person handed the run to Synap AI."
        : synapAi
          ? "The person asked Synap AI to try again."
          : "The person chose to keep waiting for its agent.",
    set: {
      holder: runHolder(holder.kind, holder.id),
      ...(choice.kind === "synap_ai" ? { executor: "is-agent" as const } : {}),
    },
  });
  if (!taken) return "nothing";
  if (!plan) return "waiting";
  await dispatchPlanned(taken.id, plan);
  return "restarted";
}

/** The person's answer on {@link RUN_BLOCKED_SLOT_LABEL}, applied to every run sharing the card. */
export async function applyBlockedRunAnswer(p: {
  sessionId: string;
  answeredBy: string;
  choice: BlockedRunChoice;
}): Promise<BlockedAnswer[]> {
  const out: BlockedAnswer[] = [];
  for (const run of await blockedRunsSharing(p.sessionId)) {
    out.push(await applyToRun(run, p.answeredBy, p.choice));
  }
  return out;
}

/**
 * The question kind "Nobody started this run" (R5c, the answer router's
 * registry, `reactions/answer-router.ts`). Asked by the built-in rule
 * `builtin:blocked-run-asks-you` when a run moves to `blocked`; its answer
 * reaches {@link applyBlockedRunAnswer}. Its slot is a plain `decision`, so
 * the kind is recognized by its label: the one place that reads it.
 */
export const runBlockedQuestion: QuestionKind = {
  key: "run_blocked",
  async planAsk(target, trigger) {
    if (target.subjectType !== "playbook_run") return null;
    const [run] = await db
      .select({
        status: playbookRuns.status,
        sessionId: playbookRuns.sessionId,
      })
      .from(playbookRuns)
      .where(eq(playbookRuns.id, target.subjectId))
      .limit(1);
    if (!run || run.status !== "blocked" || !run.sessionId) return null;
    // The reaper's words for why nobody started it: the card's `why`.
    const reason =
      !isReactionFact(trigger) && typeof trigger.reason === "string"
        ? trigger.reason
        : "";
    return { runId: target.subjectId, reason };
  },
  async ask(input) {
    return askAboutBlockedRun(String(input.runId), String(input.reason ?? ""));
  },
  recognizes: (answered) =>
    normalizeExpectedLabel(answered.expectedLabel) ===
    normalizeExpectedLabel(RUN_BLOCKED_SLOT_LABEL),
  async answer(answered) {
    const value = answered.value as {
      type?: string;
      confirmed?: boolean;
      chip?: { label?: string; value?: string };
    } | null;
    const picked = value?.type === "chip" ? value.chip?.value : undefined;
    const choice: BlockedRunChoice | null = picked
      ? await offeredBlockedRunChoice(answered.sessionId, picked)
      : value?.type === "confirm"
        ? { kind: value.confirmed === true ? "same" : "stop" }
        : null;
    if (!choice || !answered.answeredBy) {
      if (picked) {
        logger.warn(
          { sessionId: answered.sessionId, picked },
          "a blocked run's answer named a runner its card did not offer: refused"
        );
      }
      return false;
    }
    const out = await applyBlockedRunAnswer({
      sessionId: answered.sessionId,
      answeredBy: answered.answeredBy,
      choice,
    });
    logger.info({ sessionId: answered.sessionId, out }, "blocked run answered");
    return out.length > 0;
  },
};
