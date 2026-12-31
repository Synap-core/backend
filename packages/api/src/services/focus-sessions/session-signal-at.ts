/**
 * signalAt — when the newest INPUT for its agent reached a handed session
 * (plan 25a50ba4 L5, finding f426e7ef "An answer never restarts a finished
 * program agent").
 *
 * A worker (synap-cli) restarts a session whose run on its computer ended only
 * when something new calls for it. Before this read it knew one such thing, a
 * re-hand (`handedAt`): an answer, a relayed answer, another session's
 * hand-off or a decided proposal restarted nothing, and a program engine
 * (Hermes) whose run ended `blocked` on a question stayed asleep after the
 * person answered. orient's `handedToYou` and the waker's
 * `/computers/me/wakes` now carry, per session, the time of the newest of:
 *
 *   - `answer`           — an answer the session owner gave, on a slot
 *                          (`expectedOutputs[].answer`) or to a room question
 *                          (`roomPost.answer`), in Synap or relayed by
 *                          another agent of theirs;
 *   - `owner_message`    — the owner's own words in the session's room;
 *   - `session_message`  — a coordination post another session addressed to
 *                          it that the post door stamped `wake` (handoff,
 *                          blocked_on_you, inside its loop and rate guards);
 *   - `proposal_decided` — a proposal filed under the session that was
 *                          decided (approved, rejected, failed, expired,
 *                          reverted);
 *   - `session_woken`    — a `wake_session` Wait on the session that FIRED:
 *                          the pod woke its holder through the one wake door
 *                          (`wake-session-wait.ts`), e.g. a pause that asked
 *                          to wake (`hold.wake`) and that the pod resumed;
 *                          read by THE predicate the feed reads it with
 *                          (`firedSessionWakeWhere`).
 *
 * The same sources, and the same actor rule, as the change feed's wake
 * verdict (`isWakeWorthy`): an answer the agent relayed itself, or a proposal
 * it decided itself, is not news to it and never moves its `signalAt`. The
 * feed's other waking kinds (a PR merged, checks finished, a blocker ended, a
 * "Needs a look", a bare status move) are left out on purpose: they are the
 * run's own machinery, and restarting a finished run on them would loop (its
 * own PR's checks finishing after it ended). `RESTART_SIGNAL_KINDS` names the
 * feed's kinds that count; a test pins each one to a kind the wake rule wakes
 * on. A resumed pause counts only through its fired wake: the pod resumed it
 * and the pauser ASKED to be woken, once (the Wait fires once, under the wake
 * door's cap); an agent's or a person's own resume fires no wake
 * (`resumed_by_hand`), so the agent's own activity never moves `signalAt`.
 *
 * It decides nothing: the worker compares it with its run's end (both are
 * read on the pod's clock where it can) and the waker with what it last woke
 * the agent for. No signal is `null`, never a guessed time.
 *
 * ONE grouped read per source for the page of handed sessions (at most
 * `HANDED_TO_YOU_READ_CAP`), all four together; the slot answers are read off
 * the rows the caller already holds. A failed read THROWS: the caller's
 * section is then unavailable, never "nothing new".
 */

import {
  db,
  messages,
  proposals,
  waits,
  MessageAuthorType,
  MessageRole,
  and,
  eq,
  inArray,
  isNull,
  or,
  drizzleSql,
  personalRequestVisibleWhere,
} from "@synap/database";
import type { SQLWrapper } from "drizzle-orm";
import type { ExpectedOutput } from "@synap/playbooks";
import type { SessionChangeKind } from "@synap-core/types/focus-sessions";
import { ROOM_POST_META_KEY } from "@synap-core/types/ask";
import { SESSION_POST_META_KEY } from "@synap-core/types/agents";
import { DECIDED_PROPOSAL_STATUSES } from "./session-changes.js";
import { relayedByAgent } from "./list-session-answers.js";
import { addressedToSessionWhere } from "./session-inbox.js";
import { firedSessionWakeWhere } from "./fired-session-wakes.js";
import { heldRoomIds } from "./conversation-holder.js";

/** The change-feed kinds that restart a finished run (see the header). */
export const RESTART_SIGNAL_KINDS = [
  "answer",
  "owner_message",
  "session_message",
  "proposal_decided",
  "session_woken",
] as const satisfies readonly SessionChangeKind[];

export interface SignalSession {
  id: string;
  channelId: string | null;
  expectedOutputs: unknown;
}

/** A timestamp aggregate truncated to the millisecond, as a UTC ISO string (the feed's `at`). */
function msIso(expr: SQLWrapper) {
  return drizzleSql<
    string | null
  >`to_char(date_trunc('milliseconds', ${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

function newer(a: string | null | undefined, b: string | null | undefined) {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * Session id → the newest restart signal for `agentUserId` (ISO, ms). A
 * session with none is absent from the map. THROWS on a failed read.
 */
export async function readSessionSignalAt(p: {
  /** The sessions' owner: only their answers and words count. */
  ownerId: string;
  /** The agent the sessions are handed to: what it caused itself is not news. */
  agentUserId: string;
  sessions: readonly SignalSession[];
}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (p.sessions.length === 0) return out;
  const bump = (sessionId: string, at: string | null | undefined) => {
    const next = newer(out.get(sessionId), at);
    if (next) out.set(sessionId, next);
  };

  // 1. Slot answers: already in hand. The owner's, not relayed by this agent.
  for (const s of p.sessions) {
    const slots = Array.isArray(s.expectedOutputs)
      ? (s.expectedOutputs as ExpectedOutput[])
      : [];
    for (const slot of slots) {
      const a = slot?.answer;
      if (!a || typeof a.answeredAt !== "string") continue;
      if (a.answeredBy !== p.ownerId) continue;
      if (relayedByAgent(a) === p.agentUserId) continue;
      if (!Number.isFinite(Date.parse(a.answeredAt))) continue;
      bump(s.id, new Date(a.answeredAt).toISOString());
    }
  }

  const withRoom = p.sessions.filter(
    (s): s is SignalSession & { channelId: string } => !!s.channelId
  );
  const sessionIds = p.sessions.map((s) => s.id);
  // The owner also writes in the room of the object a session is in charge of.
  const held = await heldRoomIds(sessionIds);
  const channelIds = [
    ...new Set([...withRoom.map((s) => s.channelId), ...held.values()]),
  ];

  // 2. The rooms: the owner's own words, and room questions the owner answered.
  const answer = drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->'answer'`;
  const ownerWords = and(
    // The owner TYPING: the change feed's `owner_message` predicate.
    eq(messages.role, MessageRole.USER),
    eq(messages.authorType, MessageAuthorType.HUMAN),
    eq(messages.userId, p.ownerId)
  )!;
  const roomAnswer = and(
    // `listSessionAnswers`' room-question arm.
    eq(messages.authorType, MessageAuthorType.AI_AGENT),
    drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`,
    drizzleSql`${answer}->>'answeredBy' = ${p.ownerId}`,
    // Relayed by this very agent (`relayedByAgent`): not news to it.
    drizzleSql`not (coalesce(${answer}->>'via', '') = 'relayed' and coalesce(${answer}->>'relayedBy', '') = ${p.agentUserId})`
  )!;
  // The key as a literal, not a bound parameter: the posts are grouped by an
  // expression on it, and Postgres matches a GROUP BY expression to the
  // selected one only when both are the same text (two `$n` never are).
  const post = drizzleSql`${messages.metadata}->${drizzleSql.raw(`'${SESSION_POST_META_KEY}'`)}`;
  const toSession = drizzleSql<string>`${post}->'to'->>'sessionId'`;

  const [rooms, posts, decided, woken] = await Promise.all([
    channelIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            channelId: messages.channelId,
            ownerAt: msIso(
              drizzleSql`max(${messages.timestamp}) filter (where ${ownerWords})`
            ),
            answeredAt: drizzleSql<
              string | null
            >`max(${answer}->>'answeredAt') filter (where ${roomAnswer})`,
          })
          .from(messages)
          .where(
            and(
              inArray(messages.channelId, channelIds),
              isNull(messages.deletedAt),
              or(ownerWords, roomAnswer)
            )
          )
          .groupBy(messages.channelId),
    // 3. Coordination posts addressed to each session (THE inbox predicate)
    //    that the post door stamped `wake`.
    withRoom.length === 0
      ? Promise.resolve([])
      : db
          .select({
            sessionId: toSession,
            at: msIso(drizzleSql`max(${messages.timestamp})`),
          })
          .from(messages)
          .where(
            and(
              or(
                ...withRoom.map((s) =>
                  addressedToSessionWhere({
                    channelId: s.channelId,
                    sessionId: s.id,
                  })
                )
              ),
              drizzleSql`(${post}->>'wake') = 'true'`
            )
          )
          .groupBy(toSession),
    // 4. Proposals filed under each session that were decided, not by this agent.
    db
      .select({
        sessionId: proposals.sessionId,
        at: msIso(
          drizzleSql`max(coalesce(${proposals.reviewedAt}, ${proposals.updatedAt}))`
        ),
      })
      .from(proposals)
      .where(
        and(
          inArray(proposals.sessionId, sessionIds),
          personalRequestVisibleWhere(p.ownerId),
          inArray(proposals.status, [...DECIDED_PROPOSAL_STATUSES]),
          drizzleSql`${proposals.reviewedBy} is distinct from ${p.agentUserId}`
        )
      )
      .groupBy(proposals.sessionId),
    // 5. The pod's wakes: each session's own `wake_session` Waits that fired
    //    (THE predicate the feed's `session_woken` reads too).
    db
      .select({
        sessionId: waits.subjectId,
        at: msIso(drizzleSql`max(${waits.settledAt})`),
      })
      .from(waits)
      .where(firedSessionWakeWhere(sessionIds))
      .groupBy(waits.subjectId),
  ]);

  const byChannel = new Map<string, string | null>();
  for (const r of rooms) {
    const answered =
      r.answeredAt && Number.isFinite(Date.parse(r.answeredAt))
        ? new Date(r.answeredAt).toISOString()
        : null;
    byChannel.set(r.channelId, newer(r.ownerAt, answered));
  }
  for (const s of withRoom) bump(s.id, byChannel.get(s.channelId));
  for (const [sessionId, room] of held) bump(sessionId, byChannel.get(room));
  for (const r of posts) bump(r.sessionId, r.at);
  for (const r of decided) if (r.sessionId) bump(r.sessionId, r.at);
  for (const r of woken) bump(r.sessionId, r.at);
  return out;
}
