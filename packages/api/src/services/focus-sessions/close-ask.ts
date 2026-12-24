/**
 * CLOSE A QUESTION ON ITS WAIT (`close_ask`, plan b4e8769a §11.4 A7; Waits
 * plan 0cd0e3bc §2B, the effect "close a question"). The closer @synap/jobs'
 * Waits evaluator calls (`registerAskCloser`, filled at boot by apps/api) when
 * a question's Wait ends:
 *
 *  - `resolved`: its `resolvesWhen` happened. The slot is retired
 *    `resolved` with its receipt (`resolvedBy`: the ref, the fact, when, the
 *    Wait, where the thing landed). NO ANSWER IS WRITTEN (decision Q11: the
 *    pod never invents the person's answer); the question is simply no
 *    longer theirs to answer.
 *  - `lapsed`: nobody answered it by its lapse (14 days by default,
 *    `ASK_LAPSE_DAYS`, plan decision W4). It goes back to the agent, retired
 *    `lapsed`, unanswered.
 *
 * THROUGH THE ONE SLOT DOOR (`updateExpectedOutputsLocked`), in the
 * evaluator's transaction (`executor`): the session's row lock, the slot keys,
 * and the slot's owed → retired transition, which carries the fire's cause
 * (`by: "wait"`) so "why did this close?" reads back to the event. A question
 * that is no longer the person's under the lock is left as it is
 * (`closed: false`): the evaluator then ends the Wait without firing it.
 *
 * AFTER THE COMMIT, one line in the session's room, in plain words and in the
 * owner's language and time zone, never an id ("“Validate X?” closed on its
 * own: the request “X” was approved at 14:02."). The asker reads it there;
 * an agent paused on the question's answer resumes on its own (a retired slot
 * ends an `answer:` wait, `answerWaitMet`). Best-effort: a line that fails is
 * logged, the close stands.
 */
import {
  db,
  eq,
  focusSessions,
  proposals,
  users,
  workspaces,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { isOwedByYouIn } from "@synap-core/types/units";
import { isLocale, type Locale } from "@synap-core/types/i18n";
import { ASK_LAPSE_DAYS } from "@synap-core/types/ask/envelope";
import {
  askClosedRoomLine,
  askLapsedRoomLine,
  type AskResolvedBy,
} from "@synap-core/types/ask";
import { parseWaitUntil } from "@synap-core/types/waits";
import type { ExpectedOutput } from "@synap/playbooks";
import type {
  AskCloseInput,
  AskCloseResult,
} from "@synap/jobs/workers/waits.js";
import { getWorkspaceRole } from "../../utils/workspace-role.js";
import { updateExpectedOutputsLocked } from "./delegate-output.js";

const logger = createLogger({ module: "close-ask" });

/** The slot a close names in this list: by key first, then by label. */
function slotIndexOf(
  outputs: readonly ExpectedOutput[],
  slot: { key?: string | null; label?: string | null }
): number {
  if (slot.key) {
    const byKey = outputs.findIndex((o) => o?.key === slot.key);
    if (byKey >= 0) return byKey;
  }
  return slot.label ? outputs.findIndex((o) => o?.label === slot.label) : -1;
}

/**
 * Retire the question its Wait closes, in the evaluator's transaction. See
 * the header.
 */
export async function closeAskOnWait(
  executor: unknown,
  input: AskCloseInput
): Promise<AskCloseResult> {
  return closeAsk(executor, {
    ...input,
    ownerUserId: input.wait.userId,
    lineKey: input.wait.id,
  });
}

/**
 * What closes a question, whoever closes it: a question's Wait
 * ({@link closeAskOnWait}) or a rule's `close_ask` effect (R3,
 * `reactions/close-ask-effect.ts`). `ownerUserId` is the person the close
 * acts for (its facts are read under them); `lineKey` makes its room line
 * once (the Wait's id, or the rule's move).
 */
export type CloseAskInput = Omit<AskCloseInput, "wait" | "close"> & {
  /** As a Wait's, but the receipt names a Wait only when one closed it. */
  close:
    { reason: "resolved"; resolvedBy: AskResolvedBy } | { reason: "lapsed" };
  ownerUserId: string;
  lineKey: string;
};

/** Retire the question, through the one slot door (see the header). */
export async function closeAsk(
  executor: unknown,
  input: CloseAskInput
): Promise<AskCloseResult> {
  const at = input.now.toISOString();
  let closed: ExpectedOutput | null = null;
  const wrote = await updateExpectedOutputsLocked(
    input.sessionId,
    (current) => {
      closed = null;
      const i = slotIndexOf(current, input.slot);
      const slot = current[i];
      // Still the person's open question, under the lock: else nothing.
      if (!slot || !isOwedByYouIn(slot, current)) return null;
      const stamped: ExpectedOutput =
        input.close.reason === "resolved"
          ? {
              ...slot,
              retiredAt: at,
              retiredReason: "resolved",
              resolvedBy: input.close.resolvedBy,
            }
          : { ...slot, retiredAt: at, retiredReason: "lapsed" };
      closed = stamped;
      return current.map((o, j) => (j === i ? stamped : o));
    },
    {
      actor: { kind: "system", userId: input.ownerUserId },
      reason:
        input.close.reason === "resolved"
          ? "Closed on its own: what it waited on happened."
          : `Nobody answered it in ${ASK_LAPSE_DAYS} days.`,
      cause: input.cause,
      executor,
    }
  );
  const question = closed as ExpectedOutput | null;
  if (!wrote || !question) {
    return { closed: false, afterCommit: async () => {} };
  }
  return {
    closed: true,
    afterCommit: () => tellRoomOfClose(input, question),
  };
}

/** The owner's language and time zone, for the line. */
export async function ownerWords(
  userId: string
): Promise<{ locale: Locale; timeZone: string | null }> {
  const [row] = await db
    .select({ locale: users.locale, timeZone: users.timezone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return {
    locale: isLocale(row?.locale) ? row.locale : "en",
    timeZone: row?.timeZone ?? null,
  };
}

/**
 * The name of what the question waited on, for the line, or null (the line
 * then names its kind): a request by its title, the other question by its
 * label, a session by its title. Read under the Wait's owner: a thing of
 * another person's is never named.
 */
export async function nameOfAwaited(
  ref: string,
  ownerId: string
): Promise<string | null> {
  const target = parseWaitUntil({ moves: ref });
  if (!target) return null;
  if (target.kind === "wait" && target.ref.kind === "proposal") {
    if (!isUuid(target.ref.proposalId)) return null;
    const [row] = await db
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        data: proposals.data,
        workspaceId: proposals.workspaceId,
      })
      .from(proposals)
      .where(eq(proposals.id, target.ref.proposalId))
      .limit(1);
    if (!row) return null;
    // Lazy: the object graph's naming sits far above this door.
    const { proposalNeighborNames } =
      await import("../object-graph/graph-service.js");
    const names = await proposalNeighborNames([row], ownerId);
    return names.get(row.id) ?? null;
  }
  if (target.kind === "wait" && target.ref.kind === "answer") {
    const { sessionId, slot } = target.ref;
    if (!isUuid(sessionId)) return null;
    const [row] = await db
      .select({
        userId: focusSessions.userId,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    if (!row || row.userId !== ownerId) return null;
    const outputs = Array.isArray(row.expectedOutputs)
      ? (row.expectedOutputs as ExpectedOutput[])
      : [];
    const found = outputs.find((o) => o?.key === slot || o?.label === slot);
    return found?.label ?? null;
  }
  if (target.kind === "template") {
    if (!(await getWorkspaceRole(ownerId, target.workspaceId))) return null;
    const [row] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, target.workspaceId))
      .limit(1);
    return row?.name?.trim() || null;
  }
  if (target.kind === "subject" && target.subjectType === "focus_session") {
    if (!isUuid(target.subjectId)) return null;
    const [row] = await db
      .select({
        userId: focusSessions.userId,
        title: focusSessions.title,
        goal: focusSessions.goal,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, target.subjectId))
      .limit(1);
    if (!row || row.userId !== ownerId) return null;
    return row.title?.trim() || row.goal?.trim() || null;
  }
  return null;
}

/** Longest question the line quotes, in characters (then cut with "…"). */
const LINE_QUESTION_MAX = 80;

/**
 * How the line names the question: its label, else its ask's prompt (a slot
 * filed with no label), cut to {@link LINE_QUESTION_MAX}; never “”.
 */
export function questionWords(
  question: Pick<ExpectedOutput, "label" | "ask">
): string {
  const ask = question.ask as { prompt?: unknown } | null | undefined;
  const text =
    question.label?.trim() ||
    (typeof ask?.prompt === "string" ? ask.prompt.trim() : "") ||
    "the question";
  return text.length > LINE_QUESTION_MAX
    ? `${text.slice(0, LINE_QUESTION_MAX - 1).trimEnd()}…`
    : text;
}

/** One room line per close (see the header). Best-effort: never throws. */
async function tellRoomOfClose(
  input: CloseAskInput,
  question: ExpectedOutput
): Promise<void> {
  try {
    const [session] = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        channelId: focusSessions.channelId,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, input.sessionId))
      .limit(1);
    if (!session?.channelId) return;
    const words = await ownerWords(session.userId);
    const label = questionWords(question);
    let line: string | null;
    if (input.close.reason === "resolved") {
      const name = await nameOfAwaited(
        input.close.resolvedBy.ref,
        input.ownerUserId
      );
      line = askClosedRoomLine(label, input.close.resolvedBy, {
        locale: words.locale,
        timeZone: words.timeZone,
        name,
        now: input.now.getTime(),
      });
    } else {
      // The days it actually waited (a lapse it declared may be shorter).
      const since = Date.parse(String(question.owedSince ?? ""));
      const days = Number.isFinite(since)
        ? Math.max(1, Math.round((input.now.getTime() - since) / 86_400_000))
        : ASK_LAPSE_DAYS;
      line = askLapsedRoomLine(label, days, { locale: words.locale });
    }
    if (!line) return;
    // Lazy: the playbook module sits above this one.
    const { roomLine } = await import("../playbooks/stage-child.js");
    await roomLine(session, line, `ask-closed:${input.lineKey}`);
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId, closeKey: input.lineKey },
      "question closed: room line failed (the question is closed)"
    );
  }
}
