/**
 * THE ROOM PROJECTOR (decision 36d5d901, D3 and D6): the ONE writer of a
 * session ask's card in its room. EVERY ASK LANDS IN THE ROOM (founder, 23 Dec
 * 2026: the room is its session's full record), as the same question post
 * `post_message` kind `question` + `slotLabel` writes, so the room draws it,
 * answers it in place and marks it answered.
 *
 * It RECONCILES, never diffs: a fact only says which session moved; the slots
 * and the room's cards are read NOW and converged. So a redelivered, late or
 * reordered fact writes nothing wrong. It runs as the built-in rules whose
 * effect is `converge_asks` (`services/reactions/converge-asks-effect.ts`),
 * and THROWS on a failure, so that job is retried.
 *
 *   ASKED    an askable slot with no card for this `owedSince` cycle gets one,
 *            under an id derived from the slot and that cycle. A card already
 *            there without the slot's key (an agent's own post) is adopted.
 *   REVISED  an open card off its slot's `askVersion` is edited in place.
 *            An agent's card keeps the agent's words.
 *
 * An ask asked in a comment stands at its passage too: that thread root is
 * converged the same way (`convergeAnchoredThreads`).
 *
 * A card is a COPY of the slot, never a second ask (`roomPost.slotCopy`): it
 * files nothing, pushes nothing (the slot door already told the person), is
 * not a question the agent must settle at close, and never holds a session by
 * itself (the owed slot does).
 *
 *   ENDED    an open card converges its terminal stamp from its slot (below),
 *            once: `answer` or `closed`, and `state`. A waiting relay mirrors
 *            `slot.pendingRelay`.
 *
 *            slot.answer                        answer, state answered
 *              (a confirm value)                        approved | rejected
 *            attested (`done` by the person)    answer, state answered
 *            retired lapsed | dropped           state expired, closed withdrawn
 *              withdrawn | not_asked            state withdrawn, closed withdrawn
 *              superseded                       state superseded, closed withdrawn
 *              resolved | merged | answered_elsewhere |
 *              decision_resolved | param_supplied
 *                                               state resolved, closed withdrawn
 *              session_cancelled | session_ended
 *                                               closed session_ended
 *            session ended, else                closed session_ended
 *
 *            `closed.reason` is a strict enum on older clients, so it carries
 *            the nearest old word. A `lapsed` / `resolved` close also says one
 *            line in the room.
 *
 * Still written by their own doors: a room reply that answers no slot (a
 * question about none, or one whose slot stays owed), an agent's own word
 * on a question (its note is on no slot), and "Not what I said" (an un-stamp).
 */

import {
  db,
  focusSessions,
  messages,
  and,
  eq,
  ne,
  notInArray,
  asc,
  drizzleSql,
  type SQL,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput, OutputRetiredReason } from "@synap/playbooks";
import {
  askCardSlotOf,
  askCardView,
  type QuestionClosed,
  type QuestionState,
  type RoomPostMeta,
} from "@synap-core/types/ask";
import { DAY_MS } from "@synap-core/types/time";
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
  ROOM_POST_META_KEY,
  readRoomPostMeta,
  roomPostSlotRef,
} from "../messaging/room-post-kind.js";
import {
  roomPostLacks,
  roomPostPath,
  withRoomPostSlotRef,
} from "../messaging/room-post-slot-sql.js";
import { emitPodMessageChanged } from "../../utils/chat-message-changed.js";
import { OWN_ASK_RETIRED_NOTE } from "./own-ask-withdrawn.js";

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
  askedBy: string | null;
}

const isOpen = (c: Card): boolean =>
  !c.deleted && !c.meta.answer && !c.meta.closed && !c.meta.state;

/** The room receipt an attestation posts as the person. */
export function attestReceiptText(label: string): string {
  return `Done: ${label}`;
}

export const attestPostKey = (
  sessionId: string,
  at: string,
  label: string
): string => `slot-attest:${sessionId}:${at}:${label}`;

/** Each retired reason's card state; `null` = the session ended. */
const RETIRED_STATE: Record<OutputRetiredReason, QuestionState | null> = {
  lapsed: "expired",
  dropped: "expired",
  withdrawn: "withdrawn",
  not_asked: "withdrawn",
  superseded: "superseded",
  resolved: "resolved",
  merged: "resolved",
  answered_elsewhere: "resolved",
  decision_resolved: "resolved",
  param_supplied: "resolved",
  session_cancelled: null,
  session_ended: null,
};

/** A card posted after what ended its slot is a newer question, not that one. */
const CLOCK_SLACK_MS = 5_000;
const isBefore = (card: Card, at: string): boolean =>
  !(card.timestamp.getTime() > Date.parse(at) + CLOCK_SLACK_MS);

interface Stamp {
  answer?: NonNullable<RoomPostMeta["answer"]>;
  closed?: QuestionClosed;
  state?: QuestionState;
}

/** The terminal stamp `card` owes, read off its slot and session. Pure. */
function terminalStamp(
  card: Card,
  slot: ExpectedOutput | undefined,
  p: {
    sessionId: string;
    /** When the session ended with its room to itself; else null. */
    endedAt: string | null;
    receiptId: (key: string) => string;
  }
): Stamp | null {
  const answer = slot?.answer;
  if (answer && isBefore(card, answer.answeredAt)) {
    const value = answer.value;
    const {
      via,
      relayedBy,
      relaySurface,
      quote,
      quoteDocumentId,
      confirmedAt,
    } = answer;
    return {
      state:
        value?.type === "confirm"
          ? value.confirmed
            ? "approved"
            : "rejected"
          : "answered",
      answer: {
        messageId: answer.messageId ?? card.id,
        answeredBy: answer.answeredBy,
        answeredAt: answer.answeredAt,
        text: answer.text,
        ...(via ? { via } : {}),
        ...(relayedBy ? { relayedBy } : {}),
        ...(relaySurface ? { relaySurface } : {}),
        ...(quote ? { quote } : {}),
        ...(quoteDocumentId ? { quoteDocumentId } : {}),
        ...(confirmedAt ? { confirmedAt } : {}),
      },
    };
  }
  const { attestedBy, attestedAt } = slot ?? {};
  if (
    slot?.status === "done" &&
    attestedBy &&
    attestedAt &&
    isBefore(card, attestedAt)
  ) {
    return {
      state: "answered",
      answer: {
        messageId: p.receiptId(
          attestPostKey(p.sessionId, attestedAt, slot.label)
        ),
        answeredBy: attestedBy,
        answeredAt: attestedAt,
        text: attestReceiptText(slot.label),
      },
    };
  }
  if (slot?.retiredReason && slot.retiredAt) {
    const state = RETIRED_STATE[slot.retiredReason] ?? null;
    const at = slot.retiredAt;
    if (!state) return { closed: { reason: "session_ended", at } };
    if (slot.retiredReason !== "withdrawn") {
      return { state, closed: { reason: "withdrawn", at } };
    }
    // Another agent's own words on the slot are not the asker's to withdraw.
    const others =
      !card.meta.slotCopy &&
      !!card.askedBy &&
      !!slot.askedBy &&
      card.askedBy !== slot.askedBy;
    if (!others) {
      return {
        state,
        closed: {
          reason: "withdrawn",
          at,
          ...(slot.askedBy ? { by: slot.askedBy } : {}),
          note: OWN_ASK_RETIRED_NOTE,
        },
      };
    }
  }
  return p.endedAt
    ? { closed: { reason: "session_ended", at: p.endedAt } }
    : null;
}

/** Write one terminal stamp, only on a card that has none. True: written. */
async function stampCard(
  channelId: string,
  card: Card,
  stamp: Stamp
): Promise<boolean> {
  let metadata = drizzleSql`${messages.metadata}`;
  if (stamp.answer) {
    metadata = drizzleSql`(${metadata}) #- ${roomPostPath("pendingRelay")}::text[]`;
  }
  for (const key of ["answer", "closed", "state"] as const) {
    if (stamp[key] === undefined) continue;
    metadata = drizzleSql`jsonb_set(${metadata}, ${roomPostPath(key)}::text[], ${JSON.stringify(stamp[key])}::jsonb, true)`;
  }
  const rows = await db
    .update(messages)
    .set({ metadata })
    .where(
      and(
        eq(messages.id, card.id),
        roomPostLacks("answer"),
        roomPostLacks("closed"),
        roomPostLacks("state")
      )
    )
    .returning({ id: messages.id });
  card.meta = { ...card.meta, ...stamp };
  if (rows.length > 0) {
    emitPodMessageChanged({ channelId, messageId: card.id, change: "edited" });
  }
  return rows.length > 0;
}

/** The relay waiting for the tap, mirrored from the slot onto its card. */
async function mirrorPendingRelay(
  channelId: string,
  card: Card,
  pending: ExpectedOutput["pendingRelay"]
): Promise<boolean> {
  if (JSON.stringify(card.meta.pendingRelay) === JSON.stringify(pending))
    return false;
  const path = roomPostPath("pendingRelay");
  const rows = await db
    .update(messages)
    .set({
      metadata: pending
        ? drizzleSql`jsonb_set(${messages.metadata}, ${path}::text[], ${JSON.stringify(pending)}::jsonb, true)`
        : drizzleSql`${messages.metadata} #- ${path}::text[]`,
    })
    .where(
      and(
        eq(messages.id, card.id),
        roomPostLacks("answer"),
        roomPostLacks("closed"),
        roomPostLacks("state")
      )
    )
    .returning({ id: messages.id });
  card.meta = { ...card.meta, pendingRelay: pending };
  if (rows.length > 0) {
    emitPodMessageChanged({ channelId, messageId: card.id, change: "edited" });
  }
  return rows.length > 0;
}

/** The slot a card is about: by its key, or by label when it has none. */
function slotIndexOf(
  card: Card,
  outputs: readonly ExpectedOutput[],
  keys: readonly (string | null | undefined)[]
): number {
  if (card.meta.slotKey) return keys.indexOf(card.meta.slotKey);
  const label = normalizeExpectedLabel(card.meta.slotLabel);
  const named = (o: ExpectedOutput) =>
    normalizeExpectedLabel(o?.label) === label;
  const live = outputs.findIndex((o) => named(o) && !o.retiredAt);
  return live >= 0 ? live : outputs.findIndex(named);
}

/** A close older than this was said already, or never will be. */
const CLOSE_LINE_WINDOW_MS = DAY_MS;

/** One room line per question that closed with no answer, once per cycle. */
async function sayCloses(
  session: { id: string; userId: string; channelId: string },
  outputs: readonly ExpectedOutput[],
  keys: readonly (string | null | undefined)[]
): Promise<void> {
  for (const [i, slot] of outputs.entries()) {
    const reason = slot?.retiredReason;
    if (reason !== "lapsed" && reason !== "resolved") continue;
    const age = Date.now() - Date.parse(String(slot.retiredAt ?? ""));
    if (!(age < CLOSE_LINE_WINDOW_MS)) continue;
    // Lazy: the closer imports this module.
    const { askCloseLine } = await import("./close-ask.js");
    const line = await askCloseLine(session.userId, slot);
    if (!line) continue;
    const { roomLine } = await import("../playbooks/stage-child.js");
    const posted = await roomLine(
      session,
      line,
      `ask-closed:${session.id}:${keys[i] ?? ""}:${slot.owedSince ?? ""}`
    );
    if (posted === null) throw new Error("ask close line not posted");
  }
}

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

/** A room's question cards among its messages `matching`, oldest first. */
async function readCards(channelId: string, matching: SQL): Promise<Card[]> {
  const rows = await db
    .select({
      id: messages.id,
      metadata: messages.metadata,
      timestamp: messages.timestamp,
      deletedAt: messages.deletedAt,
      askedBy: messages.routedTeammateId,
    })
    .from(messages)
    .where(and(eq(messages.channelId, channelId), matching))
    .orderBy(asc(messages.timestamp));
  return rows.flatMap((r): Card[] => {
    const meta = readRoomPostMeta(r.metadata);
    return meta
      ? [
          {
            id: r.id,
            meta,
            timestamp: r.timestamp,
            deleted: !!r.deletedAt,
            askedBy: r.askedBy,
          },
        ]
      : [];
  });
}

/**
 * THE OTHER RENDERING: an ask asked in a comment also stands as a thread root
 * at its passage, in the object's room (`metadata.askRef`, written only by
 * `askInComment`). The same slot state is stamped on it: answered, closed,
 * revised, a waiting relay. Never creates one.
 */
async function convergeAnchoredThreads(p: {
  sessionId: string;
  userId: string;
  outputs: readonly ExpectedOutput[];
  keys: readonly (string | null | undefined)[];
  endedAt: string | null;
}): Promise<boolean> {
  const objects = new Map<
    string,
    { type: "document" | "entity"; id: string }
  >();
  for (const { anchor } of p.outputs) {
    if (!anchor) continue;
    const id = anchor.kind === "document" ? anchor.documentId : anchor.entityId;
    objects.set(`${anchor.kind}:${id}`, { type: anchor.kind, id });
  }
  if (objects.size === 0) return false;
  // Lazy: the comments service imports the message door.
  const [{ findObjectChannel }, { broadcastComment }, door] = await Promise.all(
    [
      import("../comments/object-channel.js"),
      import("../comments/comments.js"),
      import("../messaging/post-message.js"),
    ]
  );
  let wrote = false;
  for (const object of objects.values()) {
    const room = await findObjectChannel(object);
    if (!room) continue;
    const roots = await readCards(
      room.id,
      drizzleSql`${messages.metadata}->'askRef'->>'sessionId' = ${p.sessionId}`
    );
    for (const card of roots.filter(isOpen)) {
      const at = slotIndexOf(card, p.outputs, p.keys);
      const slot = p.outputs[at];
      const stamp = terminalStamp(card, slot, {
        sessionId: p.sessionId,
        endedAt: p.endedAt,
        receiptId: (key) => door.postedMessageIdFor(room.id, key),
      });
      let changed = false;
      if (stamp) {
        changed = await stampCard(room.id, card, stamp);
      } else if (slot) {
        changed = await mirrorPendingRelay(room.id, card, slot.pendingRelay);
        if ((slot.askVersion ?? 1) !== (card.meta.askVersion ?? 1)) {
          const owed = await db.transaction((tx) =>
            door.editRoomAskCard(tx, {
              messageId: card.id,
              channelId: room.id,
              userId: p.userId,
              slotRef: roomPostSlotRef(slot, p.keys[at]),
            })
          );
          if (owed) {
            changed = true;
            await door.announceRoomAskCardEdit(owed, {
              channelId: room.id,
              messageId: card.id,
            });
          }
        }
      }
      if (!changed) continue;
      wrote = true;
      broadcastComment({
        channelId: room.id,
        object,
        rootId: card.id,
        userId: p.userId,
      });
    }
  }
  return wrote;
}

/**
 * Converge one session's room on its slots. Throws on a failure. True when a
 * card was posted or changed.
 */
export async function projectRoomAsks(sessionId: string): Promise<boolean> {
  let wrote = false;
  const [session] = await db
    .select({
      userId: focusSessions.userId,
      channelId: focusSessions.channelId,
      status: focusSessions.status,
      expectedOutputs: focusSessions.expectedOutputs,
      closedAt: focusSessions.closedAt,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session) return false;
  // A planned session asks nothing until it starts (its start is a fact too).
  if (isPlannedSessionStatus(session.status)) return false;
  const ended = (TERMINAL_SESSION_STATUSES as readonly string[]).includes(
    session.status
  );
  const outputs = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  const now = new Date();
  const keys = deriveSlotKeys(outputs);

  if (
    await convergeAnchoredThreads({
      sessionId,
      userId: session.userId,
      outputs,
      keys,
      endedAt: ended ? (session.closedAt ?? now).toISOString() : null,
    })
  ) {
    wrote = true;
  }
  if (!session.channelId) return wrote;

  const channelId = session.channelId;
  const cards = await readCards(
    channelId,
    drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`
  );

  const door = await import("../messaging/post-message.js");

  // ── Ended cards, converged from their slots ──
  // A room another live session uses is not this one's to close.
  let endedAt: string | null = null;
  if (ended) {
    const [other] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.channelId, channelId),
          ne(focusSessions.id, sessionId),
          notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])
        )
      )
      .limit(1);
    if (!other) endedAt = (session.closedAt ?? now).toISOString();
  }
  const slotCards = cards.filter(
    (c) => isOpen(c) && (c.meta.slotKey || c.meta.slotLabel)
  );
  for (const card of slotCards) {
    const stamp = terminalStamp(
      card,
      outputs[slotIndexOf(card, outputs, keys)],
      {
        sessionId,
        endedAt,
        receiptId: (key) => door.postedMessageIdFor(channelId, key),
      }
    );
    if (stamp && (await stampCard(channelId, card, stamp))) wrote = true;
  }
  for (const [i, slot] of outputs.entries()) {
    const mine = slotCards.filter(
      (c) => isOpen(c) && slotIndexOf(c, outputs, keys) === i
    );
    if (mine.length === 0) continue;
    const target = cardOf(mine, slot, keys[i] ?? "");
    for (const card of mine) {
      const mirrored = await mirrorPendingRelay(
        channelId,
        card,
        card === target ? slot.pendingRelay : undefined
      );
      if (mirrored) wrote = true;
    }
  }
  await sayCloses(
    { id: sessionId, userId: session.userId, channelId },
    outputs,
    keys
  );

  // ── Cards owed: an ended session gets no new one ──
  if (ended) return wrote;
  const asks = outputs.flatMap((slot, i) => {
    const key = keys[i];
    return key && wantsCard(slot, outputs, now) ? [{ slot, key }] : [];
  });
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
      await door.postChannelMessage({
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
      wrote = true;
      continue;
    }

    claimed.add(card.id);
    // An external tool call's approval card is never touched.
    if (card.meta.confirmationId) continue;

    // Either way: a slot posed anew starts over at 1, under a card that may
    // carry the earlier episode's number.
    if (
      isOpen(card) &&
      (slot.askVersion ?? 1) !== (card.meta.askVersion ?? 1)
    ) {
      const owed = await db.transaction((tx) =>
        door.editRoomAskCard(tx, {
          messageId: card.id,
          channelId,
          userId: session.userId,
          slotRef,
          ...(card.meta.slotCopy ? { content: cardContent(slot) } : {}),
        })
      );
      if (owed) {
        wrote = true;
        await door.announceRoomAskCardEdit(owed, {
          channelId,
          messageId: card.id,
        });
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
      wrote = true;
    }
  }
  return wrote;
}

/**
 * Converge right after a commit, for a door whose caller reads the card at
 * once (an answer, a close), and for the writes that owe no fact (two approval
 * writes, a Later that came due). Never throws: the slot stands, and the
 * session's next fact converges it again.
 */
export async function projectRoomAsksNow(sessionId: string): Promise<void> {
  try {
    await projectRoomAsks(sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "room question card not converged yet: the ask stands on its slot"
    );
  }
}
