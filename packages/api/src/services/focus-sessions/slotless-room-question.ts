/**
 * A QUESTION WITH NO OUTPUT NAMED IS ITS OWN ASK (one ask path, D2; founder
 * 26 Dec 2026: in every room). An agent's `post_message` kind `question`
 * without a `slotLabel` files an owed slot of kind `ask`, the shape
 * `synap_ask_person` writes, through the same write (`updateFocusSession`),
 * and the message is that ask's card: stamped with its key, adopted by the
 * room projector, never doubled.
 *
 * WHICH SESSION, first that applies: the open ask of the same `dedupeKey`; the
 * room's own open session, when it is the poster's owner's; else the
 * `ask_person` ladder (`ask-session.ts`): the session bound to this caller,
 * else its standing "Asks from <agent>" one. When that session's room is not
 * the room posted in, the message carries `roomPost.askSessionId` and the
 * session `metadata.askRooms` names the room, so the projector and the reply
 * loop find the card there.
 *
 * TWO STEPS around the insert. PLAN (before): where it files and under which
 * key, so the message is born stamped and the projector, which only runs once
 * the slot exists, always finds it. FILE (after): the slot write. Not filed
 * (held for review, merged, answered from the pod, refused): the stamp is
 * taken off and the words stand as a plain question.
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
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import type { ExpectedOutput, SlotAsk } from "@synap/playbooks";
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_LIMITS,
  isAskAnswerByPast,
  type Ask,
} from "@synap-core/types/ask";
import type { AskCost } from "@synap-core/types/ask/envelope";
import { isTerminalSessionStatus } from "./session-statuses.js";
import { deriveSlotKeys, findSlotIndex } from "./slot-keys.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { resolveRoomSession } from "../messaging/room-session.js";
import type { AskLifeStamp } from "./update-session.js";
import { emitPodMessageChanged } from "../../utils/chat-message-changed.js";

const logger = createLogger({ module: "slotless-room-question" });

/** The slot doors' `why` ceiling (`expectedOutputWireSchema.why`). */
const WHY_MAX = 500;

const clipTo = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export type SlotlessQuestionPlan =
  /** The explicit-key retry of a post that already landed. */
  | { status: "replayed" }
  /** The standing session waits for the person's approval: nothing to file on. */
  | { status: "proposed"; proposalId: string }
  | {
      status: "file";
      sessionId: string;
      /** The ask's session has another room than the one posted in. */
      elsewhere: boolean;
      slot: ExpectedOutput & { key: string };
      askLife?: AskLifeStamp[];
      notAsked?: string;
    };

const slotsOf = (raw: unknown): ExpectedOutput[] =>
  Array.isArray(raw) ? (raw as ExpectedOutput[]) : [];

export async function planSlotlessRoomQuestion(p: {
  channelId: string;
  /** The id the message will have. */
  messageId: string;
  /** An explicit idempotency key derived it: a landed row is a retry. */
  keyed: boolean;
  question: string;
  ask?: SlotAsk;
  resolvesWhen?: unknown;
  userId: string;
  agentUserId: string;
}): Promise<SlotlessQuestionPlan | null> {
  const question = p.question.trim();
  if (!question) return null;
  // Before anything is filed: a retry must not pose an answered ask again.
  if (p.keyed) {
    const [landed] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.id, p.messageId))
      .limit(1);
    if (landed) return { status: "replayed" };
  }

  const ask = p.ask as Ask | undefined;
  if (isAskAnswerByPast(ask?.answerBy)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `NOTHING WAS POSTED: ${ASK_ANSWER_BY_PAST_MESSAGE}`,
    });
  }
  // The heading is one line; the whole question stays as its `why`.
  const label = clipTo(
    question.split("\n")[0]!.trim(),
    ASK_LIMITS.questionMaxChars
  );
  const { blockedReasonForAsk } =
    await import("../../routers/mcp/handlers/ask-person.js");
  const slot: ExpectedOutput = {
    kind: "ask",
    label,
    owner: "human",
    ...(question !== label ? { why: clipTo(question, WHY_MAX) } : {}),
    // FREE TEXT carries no blocker class: an ask-less `decision` is read as a
    // Yes / No confirm (`deriveDecisionAsk`).
    ...(ask ? { ask, blockedReason: blockedReasonForAsk(ask) } : {}),
  };

  const { vetAskResolvesWhen } = await import("./ask-resolves-when.js");
  const life = await vetAskResolvesWhen({
    ownerId: p.userId,
    slot,
    resolvesWhen: p.resolvesWhen,
    derive: true,
  });
  if (life.status === "refused") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `NOTHING WAS POSTED: ${life.reason}`,
    });
  }

  // ── Which session ──────────────────────────────────────────────────────
  const { findBoundAskSession, findDedupedAsk, rememberAskRoom } =
    await import("./ask-session.js");
  const deduped = ask?.dedupeKey
    ? await findDedupedAsk({
        userId: p.userId,
        agentUserId: p.agentUserId,
        dedupeKey: ask.dedupeKey,
      })
    : null;
  let sessionId = deduped?.sessionId ?? null;
  if (!sessionId) {
    const room = await resolveRoomSession(p.channelId);
    if (room && room.userId === p.userId) {
      const [row] = await db
        .select({ status: focusSessions.status })
        .from(focusSessions)
        .where(eq(focusSessions.id, room.id))
        .limit(1);
      // An ask on an ENDED session reaches nobody.
      if (row && !isTerminalSessionStatus(row.status)) sessionId = room.id;
    }
  }
  sessionId ??= await findBoundAskSession(p.userId, p.agentUserId);
  if (!sessionId) {
    const { openStandingAskSession } = await import("./standing-sessions.js");
    const standing = await openStandingAskSession({
      userId: p.userId,
      agentUserId: p.agentUserId,
    });
    if (standing.status === "proposed") {
      return { status: "proposed", proposalId: standing.proposalId };
    }
    sessionId = standing.sessionId;
  }

  const [held] = await db
    .select({
      channelId: focusSessions.channelId,
      outputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, p.userId))
    )
    .limit(1);
  if (!held) return null;

  // Asked again in the same words: the same ask, never a second card.
  const slots = slotsOf(held.outputs);
  const wanted = normalizeExpectedLabel(label);
  const at = slots.findIndex(
    (o) =>
      o?.kind === "ask" &&
      !o.retiredAt &&
      o.status !== "done" &&
      normalizeExpectedLabel(o.label) === wanted
  );
  const key =
    deduped?.slot.key ??
    (at >= 0 ? deriveSlotKeys(slots)[at] : undefined) ??
    `question-${p.messageId.slice(0, 8)}`;

  const elsewhere = held.channelId !== p.channelId;
  // Before the slot exists, so the projector's first run sees this room.
  if (elsewhere) await rememberAskRoom(sessionId, p.channelId);

  return {
    status: "file",
    sessionId,
    elsewhere,
    slot: { ...slot, key },
    ...(life.status === "ok" || life.status === "already"
      ? {
          askLife: [
            {
              label,
              resolvesWhen: life.resolvesWhen,
              ...(life.status === "already"
                ? { resolvedBy: life.resolvedBy }
                : {}),
            },
          ],
        }
      : {}),
    ...(life.status === "already" ? { notAsked: life.line } : {}),
  };
}

export interface SlotlessFiling {
  /**
   * `blocked`: the person has the ask. `proposed` / `denied` / `refused` /
   * `failed`: a plain question. `merged` / `not_asked`: closed, the person is
   * asked elsewhere or not at all.
   */
  status:
    | "blocked"
    | "proposed"
    | "denied"
    | "refused"
    | "failed"
    | "merged"
    | "not_asked";
  sessionId?: string;
  key?: string;
  proposalId?: string;
  warnings?: string[];
  askCost?: AskCost;
}

/** Nothing to tell the person: they are asked on another card, or not at all. */
export const slotlessFilingIsQuiet = (f: SlotlessFiling): boolean =>
  f.status === "merged" || f.status === "not_asked";

async function writeSlot(
  plan: Extract<SlotlessQuestionPlan, { status: "file" }>,
  who: { userId: string; agentUserId: string }
): Promise<SlotlessFiling & { askVersion?: number }> {
  const { sessionId, slot } = plan;
  const { updateFocusSession, expectedOutputWireSchema } =
    await import("./update-session.js");
  const result = await updateFocusSession({
    sessionId,
    ...who,
    expectedOutputs: [
      { ...expectedOutputWireSchema.parse(slot), key: slot.key },
    ],
    ...(plan.askLife ? { askLife: plan.askLife } : {}),
  });
  if (result.status === "proposed") {
    return { status: "proposed", sessionId, proposalId: result.proposalId };
  }
  if (result.status === "denied") return { status: "denied", sessionId };
  if (result.status !== "updated") return { status: "failed", sessionId };

  const said = {
    sessionId,
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    ...(result.askCost ? { askCost: result.askCost } : {}),
  };
  if (plan.notAsked) return { status: "not_asked", ...said };
  const stored = slotsOf(result.session?.expectedOutputs);
  const i = findSlotIndex(stored, { key: slot.key, label: slot.label });
  const filed = stored[i];
  if (!filed || filed.retiredAt) {
    return {
      status:
        filed?.retiredReason === "merged"
          ? "merged"
          : filed?.retiredReason === "answered_elsewhere"
            ? "not_asked"
            : "refused",
      ...said,
    };
  }
  return {
    status: "blocked",
    key: deriveSlotKeys(stored)[i] ?? slot.key,
    ...(typeof filed.askVersion === "number"
      ? { askVersion: filed.askVersion }
      : {}),
    ...said,
  };
}

/** File the planned ask, then settle the message's stamp on what happened. */
export async function fileSlotlessRoomQuestion(
  plan: Extract<SlotlessQuestionPlan, { status: "file" }>,
  p: {
    channelId: string;
    messageId: string;
    userId: string;
    agentUserId: string;
    /** The open card was edited, not posted: it keeps its stamp if not filed. */
    edited: boolean;
  }
): Promise<SlotlessFiling> {
  let filed: SlotlessFiling & { askVersion?: number };
  try {
    filed = await writeSlot(plan, {
      userId: p.userId,
      agentUserId: p.agentUserId,
    });
  } catch (err) {
    logger.warn(
      { err, channelId: p.channelId, messageId: p.messageId },
      "question post: filing its ask failed — the post stands"
    );
    filed = { status: "failed", sessionId: plan.sessionId };
  }

  const { askVersion, ...result } = filed;
  if (p.edited && result.status !== "blocked") return result;
  const post = drizzleSql`(${messages.metadata} -> ${ROOM_POST_META_KEY}::text)`;
  const stamp =
    result.status === "blocked"
      ? drizzleSql`(${post} - 'askSessionId') || ${JSON.stringify({
          slotKey: result.key,
          ...(askVersion !== undefined ? { askVersion } : {}),
          ...(plan.elsewhere ? { askSessionId: plan.sessionId } : {}),
        })}::jsonb`
      : drizzleSql`(${post} - 'slotLabel' - 'slotKey' - 'askVersion' - 'askSessionId') || ${JSON.stringify(
          slotlessFilingIsQuiet(result)
            ? {
                closed: { reason: "withdrawn", at: new Date().toISOString() },
              }
            : {}
        )}::jsonb`;
  const rows = await db
    .update(messages)
    .set({
      metadata: drizzleSql`jsonb_set(${messages.metadata}, ${`{${ROOM_POST_META_KEY}}`}::text[], ${stamp}, true)`,
    })
    .where(
      and(
        eq(messages.id, p.messageId),
        eq(messages.channelId, p.channelId),
        drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`
      )
    )
    .returning({ id: messages.id });
  if (rows.length > 0 && result.status !== "blocked") {
    emitPodMessageChanged({
      channelId: p.channelId,
      messageId: p.messageId,
      change: "edited",
    });
  }
  return result;
}
