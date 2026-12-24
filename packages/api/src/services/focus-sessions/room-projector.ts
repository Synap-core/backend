/**
 * THE ROOM PROJECTOR (decision 36d5d901, D3 and D6): the ONE writer of a
 * session ask's card in its room. EVERY ASK LANDS IN THE ROOM (founder, 23 Dec
 * 2026: the room is its session's full record), as the same question post
 * `post_message` kind `question` + `slotLabel` writes, so the room draws it,
 * answers it in place and marks it answered.
 *
 * It RECONCILES, never diffs: a fact only says which session moved; the slots
 * and the room's cards are read NOW and converged. So a redelivered, late or
 * reordered fact writes nothing wrong. It THROWS on a failure, so the outbox
 * retries it.
 *
 *   ASKED    an askable slot with no card for this `owedSince` cycle gets one,
 *            under an id derived from the slot and that cycle. A card already
 *            there without the slot's key (an agent's own post) is adopted.
 *   REVISED  an open card behind its slot's `askVersion` is edited in place.
 *            An agent's card keeps the agent's words.
 *
 * A card is a COPY of the slot, never a second ask (`roomPost.slotCopy`): it
 * files nothing, pushes nothing (the slot door already told the person), is
 * not a question the agent must settle at close, and never holds a session by
 * itself (the owed slot does).
 *
 * The answered and closed stamps are written by their own doors, not here.
 */

import {
  db,
  focusSessions,
  messages,
  and,
  eq,
  asc,
  drizzleSql,
} from "@synap/database";
import { registerReactor, type Reactor } from "@synap/events";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  askCardSlotOf,
  askCardView,
  type RoomPostMeta,
} from "@synap-core/types/ask";
import {
  CRITERION_SLOT_KIND,
  TERMINAL_SESSION_STATUSES,
  isPlannedSessionStatus,
} from "@synap-core/types/focus-sessions";
import { isFoldedHidden, isSetAside } from "@synap-core/types/needs-you";
import { normalizeExpectedLabel } from "./expected-label.js";
import { isOwedSlot } from "./owed-outputs.js";
import { deriveSlotKeys } from "./slot-keys.js";
import {
  FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION,
  FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
  FOCUS_SESSION_RELAY_CORRECT_ACTION,
  FOCUS_SESSION_SLOT_ANSWER_ACTION,
  FOCUS_SESSION_SLOT_ASK_ACTION,
  FOCUS_SESSION_SLOT_ATTEST_ACTION,
  FOCUS_SESSION_SLOT_HAND_BACK_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";
import {
  ROOM_POST_META_KEY,
  readRoomPostMeta,
  roomPostSlotRef,
} from "../messaging/room-post-kind.js";
import { withRoomPostSlotRef } from "../messaging/room-post-slot-sql.js";

const logger = createLogger({ module: "room-projector" });

/**
 * Asked BY the session (an agent, a system cause, a playbook's typed ask, a
 * grade), never what the person hands themselves; and askable right now.
 * A typed `ask` is not required: a hand-off with only a `why` is asked too.
 */
function wantsCard(
  slot: ExpectedOutput,
  outputs: ExpectedOutput[],
  now: Date
): boolean {
  return (
    isOwedSlot(slot, outputs) &&
    !!(slot.askedBy || slot.askCause || slot.kind === CRITERION_SLOT_KIND) &&
    !slot.answer &&
    !slot.parkedAt &&
    !isSetAside(slot.laterUntil, now) &&
    !isFoldedHidden(slot, outputs as never)
  );
}

interface Card {
  id: string;
  meta: RoomPostMeta;
  timestamp: Date;
  deleted: boolean;
}

const isOpen = (c: Card): boolean =>
  !c.deleted && !c.meta.answer && !c.meta.closed;

/**
 * The card that stands for `slot` in this cycle: the newest open one, else one
 * settled since the slot was handed over (never asked twice in one cycle). By
 * key; a card with no key matches by label.
 */
function cardOf(
  cards: readonly Card[],
  slot: ExpectedOutput,
  key: string
): Card | undefined {
  const label = normalizeExpectedLabel(slot.label);
  const mine = cards.filter((c) =>
    c.meta.slotKey
      ? c.meta.slotKey === key
      : normalizeExpectedLabel(c.meta.slotLabel) === label
  );
  const since = slot.owedSince ? Date.parse(slot.owedSince) : NaN;
  const newestFirst = [...mine].reverse();
  return (
    newestFirst.find(isOpen) ??
    newestFirst.find(
      (c) => Number.isNaN(since) || c.timestamp.getTime() >= since
    )
  );
}

/** The words of the pod's own card: the question, and its why when it adds. */
function cardContent(slot: ExpectedOutput): string {
  const { heading } = askCardView(askCardSlotOf(slot));
  const why = slot.why?.trim();
  return why && why !== heading ? `${heading}\n\n${why}` : heading;
}

/** Converge one session's room on its slots. Throws on a failure. */
export async function projectRoomAsks(sessionId: string): Promise<void> {
  const [session] = await db
    .select({
      userId: focusSessions.userId,
      channelId: focusSessions.channelId,
      status: focusSessions.status,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session?.channelId) return;
  // A planned session asks nothing until it starts (its start is a fact too);
  // an ended one gets no new card.
  if (
    isPlannedSessionStatus(session.status) ||
    (TERMINAL_SESSION_STATUSES as readonly string[]).includes(session.status)
  ) {
    return;
  }
  const outputs = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  const now = new Date();
  const keys = deriveSlotKeys(outputs);
  const asks = outputs.flatMap((slot, i) => {
    const key = keys[i];
    return key && wantsCard(slot, outputs, now) ? [{ slot, key }] : [];
  });
  if (asks.length === 0) return;

  const channelId = session.channelId;
  const rows = await db
    .select({
      id: messages.id,
      metadata: messages.metadata,
      timestamp: messages.timestamp,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`
      )
    )
    .orderBy(asc(messages.timestamp));
  const cards = rows.flatMap((r): Card[] => {
    const meta = readRoomPostMeta(r.metadata);
    return meta
      ? [{ id: r.id, meta, timestamp: r.timestamp, deleted: !!r.deletedAt }]
      : [];
  });

  const { postChannelMessage, editRoomAskCard, announceRoomAskCardEdit } =
    await import("../messaging/post-message.js");
  const claimed = new Set<string>();
  for (const { slot, key } of asks) {
    const card = cardOf(
      cards.filter((c) => !claimed.has(c.id)),
      slot,
      key
    );
    const slotRef = roomPostSlotRef(slot, key);

    if (!card) {
      const agentUserId = slot.askedBy;
      await postChannelMessage({
        channelId,
        content: cardContent(slot),
        userId: session.userId,
        role: agentUserId ? "assistant" : "system",
        ...(agentUserId ? { agentUserId } : {}),
        kind: "question",
        slotLabel: slot.label,
        slotRef,
        slotCopy: true,
        idempotencyKey: `room-ask:${sessionId}:${key}:${slot.owedSince ?? ""}`,
      });
      continue;
    }

    claimed.add(card.id);
    // An external tool call's approval card is never touched.
    if (card.meta.confirmationId) continue;

    if (isOpen(card) && (slot.askVersion ?? 1) > (card.meta.askVersion ?? 1)) {
      const owed = await db.transaction((tx) =>
        editRoomAskCard(tx, {
          messageId: card.id,
          channelId,
          userId: session.userId,
          slotRef,
          ...(card.meta.slotCopy ? { content: cardContent(slot) } : {}),
        })
      );
      if (owed) {
        await announceRoomAskCardEdit(owed, { channelId, messageId: card.id });
      }
    } else if (!card.meta.slotKey) {
      // Adopted: it takes the slot's key, so a renamed slot keeps it.
      await db
        .update(messages)
        .set({
          metadata: withRoomPostSlotRef(drizzleSql`${messages.metadata}`, {
            slotKey: key,
            ...(card.meta.askVersion !== undefined
              ? { askVersion: card.meta.askVersion }
              : {}),
          }),
        })
        .where(eq(messages.id, card.id));
    }
  }
}

/**
 * For the two approval writes that can hand the person an ask and owe no fact
 * for it (an approved start or `addOutput` whose ask has no typed `ask`):
 * converge right after the commit. Never throws: the ask stands on its slot,
 * and the session's next fact converges it again.
 */
export async function projectRoomAsksAfterApproval(
  sessionId: string
): Promise<void> {
  try {
    await projectRoomAsks(sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "room question card not written yet: the ask stands on its slot"
    );
  }
}

/**
 * The `focus_session.*` facts after which an ask may have changed: posed,
 * answered, done, withdrawn, handed back, a relay corrected; a hand-off to the
 * person (an ask with no typed `ask` owes no `slot_asked`); and a status move
 * (a planned session that starts).
 */
const SESSION_ACTIONS: ReadonlySet<string> = new Set([
  FOCUS_SESSION_SLOT_ASK_ACTION,
  FOCUS_SESSION_SLOT_ANSWER_ACTION,
  FOCUS_SESSION_SLOT_ATTEST_ACTION,
  FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
  FOCUS_SESSION_SLOT_HAND_BACK_ACTION,
  FOCUS_SESSION_RELAY_CORRECT_ACTION,
  FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION,
  "transition",
]);

export const roomAskProjectorReactor: Reactor = {
  id: "room-ask-projector",
  match: (payload) =>
    (payload.subjectType === FOCUS_SESSION_SUBJECT_TYPE &&
      SESSION_ACTIONS.has(payload.action)) ||
    // Subject id `<session id>/<slot key>`.
    (payload.subjectType === "slot" && payload.action === "transition"),
  async handler(payload) {
    const sessionId = payload.subjectId.split("/")[0];
    if (sessionId) await projectRoomAsks(sessionId);
  },
};

let registered = false;

/** Register the reactor, in every process role. Idempotent. */
export function registerRoomAskProjectorReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(roomAskProjectorReactor);
}
