/**
 * EVERY ASK LANDS IN THE ROOM (founder, 23 Dec 2026: the room is its session's
 * full record). A question a session hands the person is written into its room
 * as the SAME question post `post_message` kind `question` + `slotLabel`
 * writes, so the room draws its card, answers it in place and marks it
 * answered. The ONE writer: the slot doors call it after their write commits.
 *
 * A COPY of the slot, never a second ask (`roomPost.slotCopy`): it files
 * nothing, pushes nothing (the slot door already told the person), is not a
 * question the agent must settle at close, and never holds a session by
 * itself (the owed slot does).
 *
 * Posts nothing when the room already holds an open question for the slot
 * (the `post_message` path wrote one; a re-pose keeps its card), and is keyed
 * on the slot's `owedSince`, so a retry writes once per ask.
 *
 * A playbook's own asks carry no asker stamp (the method declared them, not an
 * agent), so the door that files them says so (`declaredByPlaybook`).
 */

import { db, focusSessions, eq } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput } from "@synap/playbooks";
import { askCardSlotOf, askCardView } from "@synap-core/types/ask";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { posedBy } from "./slot-asked-event.js";
import { deriveSlotKeys } from "./slot-keys.js";
import { roomPostSlotRef } from "../messaging/room-post-kind.js";

const logger = createLogger({ module: "room-ask-card" });

/** Never throws: the ask is already stored, the card is its copy. */
export async function postRoomAskCards(p: {
  sessionId: string;
  before: readonly ExpectedOutput[];
  after: readonly ExpectedOutput[];
  agentUserId?: string | null;
  /** The write filed a playbook's declarations: its typed asks are asked. */
  declaredByPlaybook?: boolean;
}): Promise<void> {
  try {
    const posed = posedBy(p.before, p.after);
    // Asked BY the session (an agent, a system cause, a grade, a playbook's
    // typed ask), never what the person hands themselves.
    const asks = p.after.filter(
      (o): o is ExpectedOutput =>
        posed(o) &&
        !!(
          o.askedBy ||
          o.askCause ||
          o.kind === CRITERION_SLOT_KIND ||
          (p.declaredByPlaybook && o.ask)
        )
    );
    if (asks.length === 0) return;

    const [session] = await db
      .select({
        userId: focusSessions.userId,
        channelId: focusSessions.channelId,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, p.sessionId))
      .limit(1);
    if (!session?.channelId) return;

    const { findOpenQuestion } = await import("./session-answer.js");
    const { postChannelMessage } = await import("../messaging/post-message.js");
    const keys = deriveSlotKeys(p.after);
    for (const slot of asks) {
      const slotRef = roomPostSlotRef(slot, keys[p.after.indexOf(slot)]);
      if (
        await findOpenQuestion(session.channelId, {
          slotLabel: slot.label,
          slotKey: slotRef.slotKey,
        })
      ) {
        continue;
      }
      const agentUserId = slot.askedBy ?? p.agentUserId ?? undefined;
      const { heading } = askCardView(askCardSlotOf(slot));
      const why = slot.why?.trim();
      await postChannelMessage({
        channelId: session.channelId,
        content: why && why !== heading ? `${heading}\n\n${why}` : heading,
        userId: session.userId,
        role: agentUserId ? "assistant" : "system",
        ...(agentUserId ? { agentUserId } : {}),
        kind: "question",
        slotLabel: slot.label,
        slotRef,
        slotCopy: true,
        idempotencyKey: `room-ask:${p.sessionId}:${slot.label}:${slot.owedSince ?? ""}`,
      });
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId },
      "room question card not written: the ask stands on its slot"
    );
  }
}
