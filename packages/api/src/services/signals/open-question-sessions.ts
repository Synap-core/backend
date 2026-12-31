/**
 * Which of these sessions have an OPEN agent question in their room, and
 * what it asks — the live-state read behind a `"session-pointer"`
 * notification (`session.needs_you`) in the needs-you union
 * (`needs-you-union.ts` `dedupeNotifications`).
 *
 * "Open" is the answer loop's ONE predicate, `openRoomQuestionConditions()`
 * (`focus-sessions/session-answer.ts`), the same conditions `findOpenQuestion`
 * reads. It is composed here, never restated. The room is the session's
 * `channel_id`.
 *
 * It returns, per session, the NEWEST open question's id, words and time
 * (plan 25a50ba4 L2: the row IS the question, never "Needs you: <session>"),
 * only for session ids the caller already holds from their OWN notification
 * rows (the notif-center user floor): those rows were addressed to them, and
 * their push already quoted the question. The union draws the words only on a
 * row whose session the reader can read (its container); any other row keeps
 * its stored title.
 */
import {
  db,
  messages,
  focusSessions,
  and,
  desc,
  drizzleSql,
  eq,
  gte,
  inArray,
  isNull,
  MessageAuthorType,
} from "@synap/database";
import { NEEDS_YOU_STOPPED_AFTER_MS } from "@synap-core/types/needs-you/rule";
import { ASK_LIMITS } from "@synap-core/types/ask";
import { openRoomQuestionConditions } from "../focus-sessions/session-answer.js";

/** The newest open agent question of one session's room. */
export interface OpenSessionQuestion {
  messageId: string;
  /** Its words, at most `ASK_LIMITS.promptMaxChars` characters. */
  text: string;
  askedAt: Date;
}

/** One more character than the cap is read, so a cut is visible. */
const TEXT_READ = ASK_LIMITS.promptMaxChars + 1;

/** A question's words, clipped to the prompt cap; a cut ends with `…`. Pure. */
export function questionText(content: string | null | undefined): string {
  const t = (content ?? "").trim();
  return t.length > ASK_LIMITS.promptMaxChars
    ? `${t.slice(0, ASK_LIMITS.promptMaxChars - 1).trimEnd()}…`
    : t;
}

export async function openQuestionsOfSessions(
  sessionIds: readonly string[]
): Promise<Map<string, OpenSessionQuestion>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  // ONE read: the newest open question per session (DISTINCT ON), its words
  // cut in SQL so a long post never travels whole.
  const rows = await db
    .selectDistinctOn([focusSessions.id], {
      sessionId: focusSessions.id,
      messageId: messages.id,
      text: drizzleSql<string>`left(${messages.content}, ${TEXT_READ})`,
      askedAt: messages.timestamp,
    })
    .from(focusSessions)
    .innerJoin(messages, eq(messages.channelId, focusSessions.channelId))
    .where(and(inArray(focusSessions.id, ids), ...openRoomQuestionConditions()))
    .orderBy(focusSessions.id, desc(messages.timestamp), desc(messages.id));
  const out = new Map<string, OpenSessionQuestion>();
  for (const r of rows) {
    out.set(r.sessionId, {
      messageId: r.messageId,
      text: questionText(r.text),
      askedAt: new Date(r.askedAt),
    });
  }
  return out;
}

/** A last line as a card says it: one line, at most this long. */
const LAST_LINE_MAX = 140;
/** How far back a room's last line is read: older says nothing about now. */
const LAST_LINE_WINDOW_MS = NEEDS_YOU_STOPPED_AFTER_MS;

/** The newest line an agent wrote in one session's room. */
export interface LastAgentLine {
  text: string;
  /** The teammate that wrote it (`routed_teammate_id`), when stamped. */
  agentUserId: string | null;
}

/** One line, clipped; a cut ends with `…`. Pure. */
export function lastLineText(content: string | null | undefined): string {
  const t = (content ?? "").replace(/\s+/g, " ").trim();
  return t.length > LAST_LINE_MAX
    ? `${t.slice(0, LAST_LINE_MAX - 1).trimEnd()}…`
    : t;
}

/**
 * The last agent line of each of these sessions' rooms, in ONE read bounded in
 * time: why a session whose agent is not running stopped, when nothing
 * recorded says so. No access floor of its own, like `readOpenBlocks`.
 */
export async function lastAgentLinesOfSessions(
  sessionIds: readonly string[],
  database: typeof db = db,
  now: Date = new Date()
): Promise<Map<string, LastAgentLine>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  const rows = await database
    .selectDistinctOn([focusSessions.id], {
      sessionId: focusSessions.id,
      // More than the cap, so collapsing white space still shows a cut.
      text: drizzleSql<string>`left(${messages.content}, ${LAST_LINE_MAX * 3})`,
      agentUserId: messages.routedTeammateId,
    })
    .from(focusSessions)
    .innerJoin(messages, eq(messages.channelId, focusSessions.channelId))
    .where(
      and(
        inArray(focusSessions.id, ids),
        eq(messages.authorType, MessageAuthorType.AI_AGENT),
        isNull(messages.deletedAt),
        gte(messages.timestamp, new Date(now.getTime() - LAST_LINE_WINDOW_MS))
      )
    )
    .orderBy(focusSessions.id, desc(messages.timestamp), desc(messages.id));
  return new Map(
    rows.flatMap((r) => {
      const text = lastLineText(r.text);
      return text
        ? [[r.sessionId, { text, agentUserId: r.agentUserId }] as const]
        : [];
    })
  );
}
