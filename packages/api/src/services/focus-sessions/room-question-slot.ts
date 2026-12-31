/**
 * An agent's room QUESTION about a slot becomes that slot's ASK (founder
 * decision 4, typed-ask wave).
 *
 * Before: `post_message kind:'question' slotLabel:X` lived only as a room
 * message. The person saw it in the room, the slot itself said nothing, and a
 * tray card for X (if the slot was theirs) carried an older `why` — two places
 * saying what was asked, and a question on an agent-owned slot that no
 * needs-you surface could render as a card at all.
 *
 * Now the question is FILED ON THE SLOT through the ONE hand-over door
 * (`blockExpectedOutput`): the slot becomes the person's (`owner: 'human'`),
 * its `why` IS the question, and its `ask` is the typed ask the agent passed —
 * absent means a free-text answer (today's default). So every surface renders
 * it as the same ask card, and the answer's SSOT is `slot.answer` (the answer
 * door). The room message stays as the conversation's copy of the question —
 * a projection, stamped closed by the answer door; no third store.
 *
 * A slotless question is untouched: it is a question in the room, nothing
 * more. A question naming a slot the session does NOT DECLARE (or posted in a
 * room that is no session's) is REFUSED before anything is posted
 * (`checkRoomQuestionSlot`, called by `postChannelMessage`). Live, 2026-10-22,
 * session 5382a350: `post_message` with `ask` + an undeclared `slotLabel`
 * returned success with `slot: unknown_label` — the message posted, the ask
 * attached to nothing, and no surface could show it as a card. Refusing, not
 * creating the slot: a slot is declared through the session's own doors
 * (`synap_update_session` `outcomes` / `addOutput`, governed, keyed, with
 * `owedSince`), and a chat post minting one would be a second, ungoverned
 * declaration door. A slot already delivered still files nothing and the post
 * reports why (`already_done`): the slot exists, the question is about it.
 */

import {
  db,
  focusSessions,
  messages,
  and,
  eq,
  drizzleSql,
  ROOM_POST_META_KEY,
} from "@synap/database";
import type { ExpectedOutput, SlotAsk } from "@synap/playbooks";
import { resolveRoomSession } from "../messaging/room-session.js";
import { roomPostSlotRef } from "../messaging/room-post-kind.js";
import { withRoomPostSlotRef } from "../messaging/room-post-slot-sql.js";
import { deriveSlotKeys, findSlotIndex } from "./slot-keys.js";
import type { RoomQuestionSlotCheck } from "./room-question-slot-refusal.js";
import type {
  BlockExpectedOutputParams,
  BlockExpectedOutputResult,
} from "./block-output.js";
import { fileAsk } from "./file-ask.js";
import { emitPodMessageChanged } from "../../utils/chat-message-changed.js";
import { handOverStamped } from "./block-output.js";
import { escalationStop } from "./ask-escalation-stop.js";
import { barePermissionAskRefusal } from "./bare-permission-ask.js";
import type { AskResolvesWhen } from "@synap-core/types/ask";
import {
  vetAskResolvesWhen,
  type VettedResolvesWhen,
} from "./ask-resolves-when.js";

/** The slot doors' `why` ceiling (`expectedOutputWireSchema.why`). */
const WHY_MAX = 500;

export type RoomQuestionSlotResult =
  { status: "no_session" } | BlockExpectedOutputResult;

export async function fileRoomQuestionOnSlot(p: {
  channelId: string;
  slotLabel: string;
  /** The question as posted — becomes the slot's `why`. */
  question: string;
  /** The typed ask, already parsed (`AskSchema`); absent ⇒ free text. */
  ask?: SlotAsk;
  /**
   * What answers the question without the person (A7), already vetted by the
   * post door (`vetRoomQuestionResolvesWhen`); the block door checks it again
   * under its own rule. Absent: the block door may imply one.
   */
  resolvesWhen?: AskResolvesWhen;
  /**
   * What the answer unblocks, when the caller says it here; absent keeps the
   * slot's declared line. One of the two is required (decision E): the post
   * door checks it before posting (`checkRoomQuestionSlot`).
   */
  unblocks?: string;
  /** The posting agent, from the door's verified auth context. */
  agentUserId: string;
  /**
   * The HUMAN principal the post was made under (an agent key maps to its
   * owner). Only the session OWNER's agent may hand the owner a slot — the
   * same owner floor every slot door applies; anyone else files nothing.
   */
  userId: string;
  /**
   * The question message just posted. When the filing is DEDUPED (the slot
   * asks what an open card already asks, `same-question.ts`), its
   * `roomPost.slotLabel` (and `slotKey`) is re-pointed at that open card, so the room draws
   * the question on the card the person answers and a reply answers it.
   */
  messageId?: string;
}): Promise<RoomQuestionSlotResult> {
  const session = await resolveRoomSession(p.channelId);
  if (!session) return { status: "no_session" };
  if (session.userId !== p.userId) return { status: "not_found" };

  // The slot as stored: its blocker class is kept (`questionHandOver`).
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, session.id),
        eq(focusSessions.userId, session.userId)
      )
    )
    .limit(1);
  // KEY first, then the label (`findSlotIndex`) — the same slot
  // `blockExpectedOutput` below resolves `slotLabel` to.
  const slots = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  const existing = slots[findSlotIndex(slots, p.slotLabel)];

  const filed = await fileAsk({
    sessionId: session.id,
    userId: session.userId,
    expectedLabel: p.slotLabel,
    ...questionHandOver(existing, p),
    ...(p.resolvesWhen ? { resolvesWhen: p.resolvesWhen } : {}),
    agentUserId: p.agentUserId,
  });
  if (filed.status === "blocked" && filed.deduped && p.messageId) {
    const repointed = await db
      .update(messages)
      .set({
        metadata: withRoomPostSlotRef(
          drizzleSql`jsonb_set(${messages.metadata}, ${`{${ROOM_POST_META_KEY},slotLabel}`}::text[], to_jsonb(${filed.deduped.label}::text), true)`,
          // With that slot's version: a reply is checked against it.
          roomPostSlotRef(
            // By key, else by label: a slot stored with no key.
            slots[findSlotIndex(slots, filed.deduped)],
            filed.deduped.key
          )
        ),
      })
      .where(
        and(
          eq(messages.id, p.messageId),
          eq(messages.channelId, p.channelId),
          drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`
        )
      )
      .returning({ id: messages.id });
    // The question now draws on the open card: live viewers re-read it.
    if (repointed.length > 0) {
      emitPodMessageChanged({
        channelId: p.channelId,
        messageId: p.messageId,
        change: "edited",
      });
    }
  }
  return filed;
}

/**
 * What filing a question hands over. Keeps a slot's existing blocker class (a credential stays a
 * credential); an agent-owned slot being asked about is a `decision` the
 * person makes. Pure.
 */
function questionHandOver(
  existing: ExpectedOutput | undefined,
  p: { question?: string; ask?: SlotAsk; unblocks?: string }
): Pick<
  BlockExpectedOutputParams,
  "blockedReason" | "why" | "ask" | "unblocks"
> {
  const question = p.question?.trim();
  return {
    blockedReason:
      existing?.owner === "human" && existing.blockedReason
        ? existing.blockedReason
        : "decision",
    ...(question !== undefined
      ? {
          why:
            question.length > WHY_MAX
              ? `${question.slice(0, WHY_MAX - 1)}…`
              : question,
        }
      : {}),
    // `undefined` keeps a stored ask (a plain question re-asked in words does
    // not erase the typed ask it is about); a passed ask replaces it.
    ...(p.ask ? { ask: p.ask } : {}),
    ...(p.unblocks ? { unblocks: p.unblocks } : {}),
  };
}

/**
 * May this room QUESTION be posted? With a `slotLabel` (a key or a label,
 * `findSlotIndex`): does it name a slot of the session behind `channelId`,
 * the same resolution `fileRoomQuestionOnSlot` makes after the post. Without
 * one, only the escalation stop applies. Read-only.
 */
export async function checkRoomQuestionSlot(p: {
  channelId: string;
  /** Absent or blank: a slotless question (only the stop is checked). */
  slotLabel?: string | null;
  userId: string;
  /**
   * The posting agent: EVERY question it posts in a session's room, with a
   * slot or without, is checked against the escalation stop (P11,
   * `ask-escalation-stop.ts`) before anything is posted, so dropping
   * `slotLabel` is no way around it (review of #2027, item 1).
   */
  agentUserId?: string | null;
  /** The question's ask, as the post would file it. */
  ask?: SlotAsk;
}): Promise<RoomQuestionSlotCheck> {
  const label = p.slotLabel?.trim();
  const session = await resolveRoomSession(p.channelId);
  // A slotless question in a room of no session (or not the poster's) is a
  // question in the room, nothing more: no session's stop applies.
  if (!session) return label ? { status: "no_session" } : { status: "ok" };
  if (session.userId !== p.userId) {
    return label ? { status: "not_owner" } : { status: "ok" };
  }
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, session.id),
        eq(focusSessions.userId, session.userId)
      )
    )
    .limit(1);
  const slots = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  // WHAT IT UNBLOCKS (decision E) is ADVISED, never refused (rv-be-needs
  // F1): the filing (`blockExpectedOutput`) stamps the default and says so.
  const at = label ? findSlotIndex(slots, label) : -1;
  const existing = slots[at];
  if (label && !existing) {
    const keys = deriveSlotKeys(slots);
    return {
      status: "unknown_label",
      declared: slots.map((s, i) => ({ key: keys[i] ?? "", label: s.label })),
    };
  }
  // THE ESCALATION STOP (P11), on the question as it would be filed: the
  // slot as the hand-over stamps it, or, slotless, the question alone (its
  // ask), so a commitment is never stopped (`isCommitmentSlot`).
  if (p.agentUserId) {
    const posing = existing
      ? handOverStamped(existing, {
          blockedReason: questionHandOver(existing, { ask: p.ask })
            .blockedReason,
          ...(p.ask ? { ask: p.ask } : {}),
        })
      : slotlessQuestion(p.ask);
    const stop = await escalationStop({
      sessionId: session.id,
      agentUserId: p.agentUserId,
      outputs: slots,
      posing: [posing],
    });
    if (stop) return { status: "stopped", reason: stop.reason };
  }
  // A PERMISSION QUESTION WITH NO REQUEST is refused BEFORE the post, on the
  // slot as the hand-over would stamp it (`bare-permission-ask.ts`): refused
  // after it, the message stands and the reason is lost.
  if (p.agentUserId && label && existing) {
    const stamped = handOverStamped(existing, {
      ...questionHandOver(existing, { ask: p.ask }),
    });
    const { refusal } = await barePermissionAskRefusal({
      sessionId: session.id,
      before: slots,
      after: slots.map((s, i) => (i === at ? stamped : s)),
    });
    if (refusal) return { status: "stopped", reason: refusal };
  }
  if (!label || !existing) return { status: "ok" };
  const key = deriveSlotKeys(slots)[at];
  return {
    status: "ok",
    slotNames: [...new Set([existing.label, ...(key ? [key] : []), label])],
    slotRef: roomPostSlotRef(existing, key),
  };
}

/**
 * A slotless room question as a slot, for the stakes reading only (its ask
 * declares them; it names no object). Never stored. Pure.
 */
function slotlessQuestion(ask: SlotAsk | undefined): ExpectedOutput {
  return {
    kind: "decision",
    label: "(room question)",
    ...(ask ? { ask } : {}),
  } as ExpectedOutput;
}

/**
 * A room question's `resolvesWhen` (A7), checked BEFORE the question is
 * posted, on the slot as the post would file it (its stored ask and ref
 * unless the post passes an ask): given, or implied by the ONE proposal / PR
 * an approve/confirm names. `already` = NOT ASKED: the post door posts
 * nothing and says so. `none` for a room that is no session's, a session not
 * the poster's, or a slot it does not declare (the post refuses those
 * itself, `checkRoomQuestionSlot`).
 */
export async function vetRoomQuestionResolvesWhen(p: {
  channelId: string;
  slotLabel: string;
  userId: string;
  ask?: SlotAsk;
  resolvesWhen?: unknown;
}): Promise<VettedResolvesWhen> {
  const session = await resolveRoomSession(p.channelId);
  if (!session || session.userId !== p.userId) return { status: "none" };
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, session.id),
        eq(focusSessions.userId, session.userId)
      )
    )
    .limit(1);
  const slots = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  const slot = slots[findSlotIndex(slots, p.slotLabel)];
  if (!slot) return { status: "none" };
  // A question already carrying one keeps it unless the post names another.
  if (p.resolvesWhen === undefined && slot.resolvesWhen) {
    return { status: "none" };
  }
  return vetAskResolvesWhen({
    ownerId: session.userId,
    slot: { label: slot.label, ask: p.ask ?? slot.ask, ref: slot.ref },
    resolvesWhen: p.resolvesWhen,
    derive: p.resolvesWhen === undefined,
  });
}
