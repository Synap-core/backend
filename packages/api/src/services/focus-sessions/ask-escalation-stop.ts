/**
 * THE ESCALATION STOP (plan b4e8769a §11.7 P11, lead decision 16 Dec): once
 * `ASK_ESCALATION_STOP_AFTER` (3) of one agent's questions in a session were
 * declined or lapsed, its next question there is REFUSED, with the guidance
 * to post one summary in the room instead. Asking a fourth time is noise the
 * person already said no to, or never had time for.
 *
 * NEVER DROPS THE AGENT'S WORK: only the question is not filed. The slot
 * stays the agent's deliverable, the session stays open, and the rest of a
 * patch that also poses the question lands (`updateFocusSession`). The doors:
 * the block door (`blockExpectedOutput`), the wholesale patch
 * (`updateFocusSession`: `update_session` outcomes, `synap_ask_person`) and
 * EVERY agent question posted in a session's room, with a slot or without
 * (`checkRoomQuestionSlot`, before posting), so a refused question pushes
 * nobody and dropping `slotLabel` is no way around it.
 *
 * A COMMITMENT IS NEVER STOPPED (spend, a plan/deploy gate, a human-only
 * move, a provide-secret): the person's step, which the agent cannot take for
 * them. Decided by `isCommitmentSlot` (`ask-stakes.ts`), THE reading the fold
 * and the park use, on the pod's facts (`readPodStakesFacts`; a failed read
 * leaves the slot's own stakes). A DEFAULT the founder can override.
 *
 * WHAT COUNTS against agent A, read off the session's slots:
 *   - a LAPSED question (`retiredReason: 'lapsed'`) A asked (the retirement
 *     keeps `askedBy`);
 *   - a DECLINED answer (`value.type: 'declined'`), current or archived on
 *     `answerHistory`, whose ask A posed: the decline's hand-back clears
 *     `askedBy`, so each decline is paired with the LAST ask posed on its
 *     slot before it was answered, from the durable record of posed asks
 *     (`focus_session.slot_asked`, `askedByAgentUserId`), bounded by
 *     {@link ASK_ESCALATION_WINDOW_DAYS}. Another agent's ask on the same
 *     slot never counts against A. A decline with no record is not counted.
 * The record is read only when the session has a declined answer and the
 * lapses alone are short. A system producer's question (`askCause`) and the
 * person's own are never stopped: only an agent asks too often.
 */

import { db, and, drizzleSql } from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import type { ExpectedOutput, SlotAnswer } from "@synap/playbooks";
import { isDeclinedAnswer } from "@synap-core/types/ask";
import { ASK_ESCALATION_STOP_AFTER } from "@synap-core/types/ask/envelope";
import { createLogger } from "@synap-core/core";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "./lifecycle-events.js";
import { DAY_MS } from "@synap-core/types/time";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";
import {
  NO_POD_STAKES_FACTS,
  isCommitmentSlot,
  readPodStakesFacts,
} from "./ask-stakes.js";

const logger = createLogger({ module: "ask-escalation-stop" });

/** How far back the asker of a declined question is read (a constant bound). */
export const ASK_ESCALATION_WINDOW_DAYS = 30;

/** One posed ask, as its durable record (`focus_session.slot_asked`) says. */
export interface PosedAsk {
  /** Normalized label of the slot it was posed on. */
  label: string;
  /** The agent that posed it; `null` = the person or the system. */
  askedBy: string | null;
  /** When it was posed (ms). */
  at: number;
}

/** The declined answers a slot carries, current and archived. Pure. */
function declinedAnswersOf(slot: ExpectedOutput): SlotAnswer[] {
  const all = [slot.answer, ...(slot.answerHistory ?? [])];
  return all.filter(
    (a): a is SlotAnswer => a !== undefined && a !== null && isDeclinedAnswer(a)
  );
}

/**
 * Who posed the ask a decline answered: the last ask on the slot posed at or
 * before the answer. `undefined` = no record of it. Pure.
 */
function askerOfDecline(
  label: string,
  answer: SlotAnswer,
  asks: readonly PosedAsk[]
): string | null | undefined {
  const answeredAt = Date.parse(answer.answeredAt);
  if (!Number.isFinite(answeredAt)) return undefined;
  let last: PosedAsk | undefined;
  for (const a of asks) {
    if (a.label !== label || a.at > answeredAt) continue;
    if (!last || a.at >= last.at) last = a;
  }
  return last ? last.askedBy : undefined;
}

/** Does any slot carry a declined answer? Pure. */
function hasDecline(
  outputs: readonly (ExpectedOutput | null | undefined)[]
): boolean {
  return outputs.some((o) => !!o && declinedAnswersOf(o).length > 0);
}

/**
 * How many of `agentUserId`'s questions in these slots were declined or
 * lapsed. `asks`: the session's posed asks (every asker), to attribute each
 * decline to the ask it answered; `null` = not read, so only lapses count.
 * Pure.
 */
export function unansweredQuestionsBy(
  outputs: readonly (ExpectedOutput | null | undefined)[],
  agentUserId: string,
  asks: readonly PosedAsk[] | null
): number {
  let n = 0;
  for (const slot of outputs) {
    if (!slot) continue;
    if (slot.retiredReason === "lapsed" && slot.askedBy === agentUserId) n += 1;
    if (!asks) continue;
    const label = normalizeExpectedLabel(slot.label);
    if (!label) continue;
    for (const answer of declinedAnswersOf(slot)) {
      if (askerOfDecline(label, answer, asks) === agentUserId) n += 1;
    }
  }
  return n;
}

/** The refusal an agent past the stop gets. Pure. */
export function escalationStopMessage(count: number): string {
  return `Refused: ${count} of your questions in this session were declined or went unanswered (the stop is at ${ASK_ESCALATION_STOP_AFTER}). Do not ask another one: post ONE summary in the session's room instead (synap_post_message, kind 'update'): what you tried, what is blocked, and what you need from the person.`;
}

/** The session's posed asks in the window, every asker. */
async function readPosedAsks(
  sessionId: string,
  now: Date
): Promise<PosedAsk[]> {
  const since = new Date(now.getTime() - ASK_ESCALATION_WINDOW_DAYS * DAY_MS);
  // The ask cannot precede its session, but the session start is not in hand
  // here and a wider bound would change what counts: the documented window.
  const rows = await readEvents(
    { types: [FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE], since },
    (ev) =>
      db
        .select({
          label: drizzleSql<string | null>`${ev.c.data} ->> 'expectedLabel'`,
          askedBy: drizzleSql<
            string | null
          >`${ev.c.data} ->> 'askedByAgentUserId'`,
          at: ev.c.timestamp,
        })
        .from(ev.from)
        .where(
          and(ev.where, drizzleSql`${ev.c.data} ->> 'sessionId' = ${sessionId}`)
        )
  );
  return rows.flatMap((r) => {
    const label = normalizeExpectedLabel(r.label);
    const at = r.at instanceof Date ? r.at.getTime() : Date.parse(String(r.at));
    return label && Number.isFinite(at)
      ? [{ label, askedBy: r.askedBy ?? null, at }]
      : [];
  });
}

/**
 * The refusal for an agent's NEW question in this session, or `null` when it
 * may ask. Reads the asks' record only when the slots alone cannot decide. A
 * failed read lets the question through (logged): the stop is friction,
 * never a reason to lose a question.
 */
export async function escalationStopRefusal(input: {
  sessionId: string;
  agentUserId: string;
  outputs: readonly (ExpectedOutput | null | undefined)[];
  now?: Date;
}): Promise<string | null> {
  const lapses = unansweredQuestionsBy(input.outputs, input.agentUserId, null);
  if (lapses >= ASK_ESCALATION_STOP_AFTER) return escalationStopMessage(lapses);
  if (!hasDecline(input.outputs)) return null;
  try {
    const asks = await readPosedAsks(input.sessionId, input.now ?? new Date());
    const n = unansweredQuestionsBy(input.outputs, input.agentUserId, asks);
    return n >= ASK_ESCALATION_STOP_AFTER ? escalationStopMessage(n) : null;
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "escalation stop not read (the question goes on)"
    );
    return null;
  }
}

/**
 * THE STOP for the questions one write poses (`posing`: each slot as the
 * write would leave it): the refusal and the questions it stops, or `null`
 * when every one may be asked. A commitment is never stopped
 * (`isCommitmentSlot`, the fold's and the park's reading).
 */
export async function escalationStop(input: {
  sessionId: string;
  agentUserId: string;
  outputs: readonly (ExpectedOutput | null | undefined)[];
  posing: readonly ExpectedOutput[];
  now?: Date;
}): Promise<{ reason: string; stopped: ExpectedOutput[] } | null> {
  if (input.posing.length === 0) return null;
  const reason = await escalationStopRefusal(input);
  if (!reason) return null;
  const facts = await readPodStakesFacts(input.sessionId, input.posing).catch(
    (err: unknown) => {
      logger.warn(
        { err, sessionId: input.sessionId },
        "pod stakes facts not read (the slot's own stakes)"
      );
      return NO_POD_STAKES_FACTS;
    }
  );
  const stopped = input.posing.filter((s) => !isCommitmentSlot(s, facts));
  return stopped.length > 0 ? { reason, stopped } : null;
}
