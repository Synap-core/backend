/**
 * What the owner DOES about a Needs-you row on a session's own page when the
 * row is not an ask `AskAnswer` answers in place (founder, 7 Dec 2026: pod
 * admin handles these cards; no card sends the reader to another app).
 *
 * Each act goes through the door the desktop and phone apps use for the same
 * row, never a new write path:
 *
 *   reply     an AI's open question in the work's conversation (the pointer
 *             notifications `session.needs_you` / `session.criterion_escalated`
 *             stay in Needs you only while such a question is open): the
 *             owner's reply posted into the room, `chat.sendMessage`, which the
 *             answer loop records as the answer (`recordOwnerRoomReply`).
 *   grade     a criterion handed to the person whose ask is not the plain
 *             Pass / Fail (the rail grades those): the owner's verdict,
 *             `focusSessions.grade`, which discharges the escalation slot.
 *   terminal  a computer waits for a permission or an answer in its own
 *             terminal (`session-permission`): only that terminal can answer
 *             the dialog, so the row says so and offers nothing else.
 *   start     the session was handed to an agent nobody runs
 *             (`session-permission` with wait kind `agent_not_running`):
 *             why that agent can't start and the session page's own fix
 *             door (`NotRunningReason`), never "answer it in the terminal".
 *             Its agent's run FINISHED (wait kind `try_it`), or a dependency
 *             it waits on was dropped (wait kind `decide`: its PR closed
 *             without merging, re-plan): `move`.
 *   room      a capture that needs an answer to finish filing: its question
 *             is in the conversation, opened on its own page here.
 *   move      anything else about the work itself (a draft to accept, work
 *             waiting for its review, work paused too long): the page's own
 *             next move (`sessionMoves`), the header's primary, run through
 *             the same `useSessionMoves` door.
 *   elsewhere its door is ANOTHER object: open that object's page.
 *
 * PURE: the component only draws what this returns.
 */

import { questionDisposition, readRoomPostMeta } from "@synap-core/types/ask";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";

/**
 * The notification types that point at an AI's open question in a work's
 * conversation (registry `needsYou: "session-pointer"`).
 */
export const ROOM_QUESTION_POINTERS: ReadonlySet<string> = new Set([
  "session.needs_you",
  "session.criterion_escalated",
]);

/** The fields of a needs-you signal this reads (structural). */
export interface OwedActSignal {
  kind: string;
  target?: { kind: string; id: string } | null;
  notificationType?: string | null;
  slotKind?: string | null;
  criterionKey?: string | null;
  waitKind?: string | null;
  /** The agent nobody runs, on an `agent_not_running` row. */
  notRunningAgent?: { agentUserId: string; name: string | null } | null;
}

export type OwedAct =
  | { kind: "reply" }
  | { kind: "grade"; criterionKey: string }
  | { kind: "terminal" }
  | { kind: "start"; agent: { agentUserId: string; name: string | null } }
  | { kind: "room" }
  | { kind: "move" }
  | { kind: "elsewhere" };

export function owedActOf(s: OwedActSignal, sessionId: string): OwedAct {
  if (s.target?.kind !== "session" || s.target.id !== sessionId) {
    return { kind: "elsewhere" };
  }
  if (
    s.kind === "owed-slot" &&
    s.slotKind === CRITERION_SLOT_KIND &&
    s.criterionKey
  ) {
    return { kind: "grade", criterionKey: s.criterionKey };
  }
  if (
    s.kind === "notification" &&
    s.notificationType &&
    ROOM_QUESTION_POINTERS.has(s.notificationType)
  ) {
    return { kind: "reply" };
  }
  if (s.kind === "session-permission") {
    // Its agent's run finished (wait kind `try_it`, "Ready to review"):
    // work waiting for its review, the page's own next move.
    // A dropped dependency (wait kind `decide`): the page's own next move,
    // "Re-plan without …" (`blocker_dropped`).
    if (s.waitKind === "try_it" || s.waitKind === "decide") {
      return { kind: "move" };
    }
    return s.waitKind === "agent_not_running" && s.notRunningAgent
      ? { kind: "start", agent: s.notRunningAgent }
      : { kind: "terminal" };
  }
  if (s.kind === "capture") return { kind: "room" };
  return { kind: "move" };
}

/** The slice of a `chat.getMessages` row the question finder reads. */
export interface RoomMessageFacts {
  id: string;
  authorType?: string | null;
  content: string;
  metadata?: unknown;
}

/**
 * The newest AI question in the room that still waits on the owner: an agent's
 * post marked `question` (`readRoomPostMeta`) whose state is open, or a relayed
 * answer still waiting for the owner's tap (`questionDisposition`, the ONE
 * reading of a question's state). The read is newest first, so the first match
 * is the question the owner's reply answers (the answer loop's rule). Null when
 * none is in the read: the reply still answers it on the pod.
 */
export function openRoomQuestion(
  newestFirst: readonly RoomMessageFacts[]
): { id: string; content: string } | null {
  for (const m of newestFirst) {
    if (m.authorType !== "ai_agent") continue;
    const meta = readRoomPostMeta(m.metadata);
    if (meta?.kind !== "question") continue;
    const state = questionDisposition(meta);
    if (state === "open" || state === "awaiting_your_tap") {
      return { id: m.id, content: m.content };
    }
  }
  return null;
}
