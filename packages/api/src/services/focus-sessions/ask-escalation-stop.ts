/**
 * THE ESCALATION STOP (plan b4e8769a §11.7 P11, lead decision 16 Dec): once
 * `ASK_ESCALATION_STOP_AFTER` (3) of one agent's questions in a session were
 * declined or lapsed, its next question there is REFUSED, with the guidance
 * to post one summary in the room instead. Asking a fourth time is noise the
 * person already said no to, or never had time for.
 *
 * NEVER DROPS THE AGENT'S WORK: the refusal changes nothing. The slot stays
 * the agent's deliverable, the session stays open; only the question is not
 * filed. The doors: the block door (`blockExpectedOutput`, and through it the
 * room question), the wholesale patch (`updateFocusSession`: `update_session`
 * outcomes, `synap_ask_person`) and the room question's check before posting
 * (`checkRoomQuestionSlot`), so a refused question pushes nobody.
 *
 * WHAT COUNTS, read off the session's slots:
 *   - a LAPSED question (`retiredReason: 'lapsed'`) this agent asked (the
 *     retirement keeps `askedBy`);
 *   - a DECLINED answer (`value.type: 'declined'`), current or archived on
 *     `answerHistory`, on a slot this agent posed an ask on. The decline's
 *     hand-back clears `askedBy`, so the asker is read from the durable record
 *     of posed asks (`focus_session.slot_asked`), bounded by
 *     {@link ASK_ESCALATION_WINDOW_DAYS}. That read happens only when the
 *     session has a declined answer and the lapsed count alone is short.
 * A system producer's question (`askCause`) and the person's own are never
 * stopped: only an agent asks too often.
 */

import { db, events, and, eq, gte, drizzleSql } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { isDeclinedAnswer } from "@synap-core/types/ask";
import { ASK_ESCALATION_STOP_AFTER } from "@synap-core/types/ask/envelope";
import { createLogger } from "@synap-core/core";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "./lifecycle-events.js";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";

const logger = createLogger({ module: "ask-escalation-stop" });

/** How far back the asker of a declined question is read (a constant bound). */
export const ASK_ESCALATION_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The declined answers a slot carries, current and archived. Pure. */
function declinedAnswersOf(slot: ExpectedOutput): number {
  const all = [slot.answer, ...(slot.answerHistory ?? [])];
  return all.filter((a) => a !== undefined && isDeclinedAnswer(a)).length;
}

/**
 * How many of `agentUserId`'s questions in these slots were declined or
 * lapsed. `askedLabels`: the labels it posed an ask on (normalized), for the
 * declines; `null` = not read, so declines count only on a slot it still
 * names as asker. Pure.
 */
export function unansweredQuestionsBy(
  outputs: readonly (ExpectedOutput | null | undefined)[],
  agentUserId: string,
  askedLabels: ReadonlySet<string> | null
): number {
  let n = 0;
  for (const slot of outputs) {
    if (!slot) continue;
    const asked =
      slot.askedBy === agentUserId ||
      (askedLabels?.has(normalizeExpectedLabel(slot.label)) ?? false);
    if (!asked) continue;
    if (slot.retiredReason === "lapsed") n += 1;
    n += declinedAnswersOf(slot);
  }
  return n;
}

/** The refusal an agent past the stop gets. Pure. */
export function escalationStopMessage(count: number): string {
  return `Refused: ${count} of your questions in this session were declined or went unanswered (the stop is at ${ASK_ESCALATION_STOP_AFTER}). Do not ask another one: post ONE summary in the session's room instead (synap_post_message, kind 'update'): what you tried, what is blocked, and what you need from the person. Nothing was changed: your outputs and the session stay as they are.`;
}

/** The labels this agent posed an ask on in this session, in the window. */
async function readAskedLabels(
  sessionId: string,
  agentUserId: string,
  now: Date
): Promise<Set<string>> {
  const since = new Date(now.getTime() - ASK_ESCALATION_WINDOW_DAYS * DAY_MS);
  const rows = await db
    .select({
      label: drizzleSql<string | null>`${events.data} ->> 'expectedLabel'`,
    })
    .from(events)
    .where(
      and(
        eq(events.type, FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE),
        gte(events.timestamp, since),
        drizzleSql`${events.data} ->> 'sessionId' = ${sessionId}`,
        drizzleSql`${events.data} ->> 'askedByAgentUserId' = ${agentUserId}`
      )
    );
  return new Set(
    rows
      .map((r) => r.label)
      .filter((l): l is string => typeof l === "string")
      .map((l) => normalizeExpectedLabel(l))
  );
}

/**
 * The refusal for an agent's NEW question in this session, or `null` when it
 * may ask. Reads the events only when the slots alone cannot decide. A failed
 * read lets the question through (logged): the stop is friction, never a
 * reason to lose a question.
 */
export async function escalationStopRefusal(input: {
  sessionId: string;
  agentUserId: string;
  outputs: readonly (ExpectedOutput | null | undefined)[];
  now?: Date;
}): Promise<string | null> {
  // NEGCTL: the stop is off.
  if (input.sessionId) return null;
  const own = unansweredQuestionsBy(input.outputs, input.agentUserId, null);
  if (own >= ASK_ESCALATION_STOP_AFTER) return escalationStopMessage(own);
  const declines = input.outputs.some(
    (o) => !!o && o.askedBy !== input.agentUserId && declinedAnswersOf(o) > 0
  );
  if (!declines) return null;
  try {
    const labels = await readAskedLabels(
      input.sessionId,
      input.agentUserId,
      input.now ?? new Date()
    );
    const n = unansweredQuestionsBy(input.outputs, input.agentUserId, labels);
    return n >= ASK_ESCALATION_STOP_AFTER ? escalationStopMessage(n) : null;
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "escalation stop not read (the question goes on)"
    );
    return null;
  }
}
