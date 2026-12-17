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
  inArray,
} from "@synap/database";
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
    .where(
      and(inArray(focusSessions.id, ids), ...openRoomQuestionConditions())
    )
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
