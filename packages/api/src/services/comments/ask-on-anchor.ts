/**
 * A QUESTION ASKED IN A COMMENT is ONE session ask, anchored at the passage
 * (plan 9a8aa325 D5). This files it where `synap_ask_person` would
 * (`ask-session.ts`, then the standing session) through the same slot writer as a
 * `:::synap-ask` block (`ask-slots.ts`); the comments door then posts the
 * thread root that points to it (`askRef`). No second store: the room card and
 * the thread both draw the slot.
 */
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_LIMITS,
  isAskAnswerByPast,
  type Ask,
} from "@synap-core/types/ask";
import { slotKeyBase } from "@synap-core/types/units";
import { isDeepStrictEqual } from "node:util";
import type { ExpectedOutput } from "@synap/playbooks";
import type { ObjectCommentAnchor } from "../../utils/message-anchor.js";
import {
  findBoundAskSession,
  findDedupedAsk,
} from "../focus-sessions/ask-session.js";
import { openStandingAskSession } from "../focus-sessions/standing-sessions.js";
import { isTerminalSessionStatus } from "../focus-sessions/session-statuses.js";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import { deriveSlotKeys, findSlotIndex } from "../focus-sessions/slot-keys.js";
import { stampSlotAnchors } from "../focus-sessions/slot-anchor.js";
import {
  buildAskSlot,
  fileAskSlots,
  readAskSession,
  type AskSlotSpec,
} from "../document-patch/ask-slots.js";

/** What the thread root carries (`messages.metadata`). */
export interface CommentAskRef {
  sessionId: string;
  slotKey: string;
  slotLabel: string;
  askVersion: number;
}

export type CommentAskResult =
  | { status: "asked"; askRef: CommentAskRef }
  /** Nothing is posted: why, and what to do instead. */
  | {
      status: "not_asked" | "proposed" | "refused";
      message: string;
      sessionId?: string;
    };

type Home =
  | { sessionId: string; slotKey?: string }
  | Extract<CommentAskResult, { message: string }>;

/**
 * The session the ask files on, first that applies: the open ask of the same
 * `dedupeKey`; the session the call names (the caller's own, open); the one
 * bound to this caller; its standing "Asks from <agent>" one.
 */
async function askHome(p: {
  userId: string;
  agentUserId: string;
  dedupeKey?: string;
  namedSessionId?: string;
  verifiedSessionId?: string | null;
}): Promise<Home> {
  const deduped = p.dedupeKey
    ? await findDedupedAsk({ ...p, dedupeKey: p.dedupeKey })
    : null;
  if (deduped) {
    return { sessionId: deduped.sessionId, slotKey: deduped.slot.key };
  }
  const named = p.namedSessionId?.trim();
  if (named) {
    const session =
      named === p.verifiedSessionId
        ? await readAskSession({ sessionId: named, userId: p.userId })
        : null;
    if (!session || isTerminalSessionStatus(session.status)) {
      return {
        status: "refused",
        message: `Focus session ${named} is not an open session of yours, so nothing was filed. Omit sessionId.`,
      };
    }
    return { sessionId: named };
  }
  const bound = await findBoundAskSession(p.userId, p.agentUserId);
  if (bound) return { sessionId: bound };
  const standing = await openStandingAskSession(p);
  return standing.status === "proposed"
    ? {
        status: "proposed",
        message: `Opening the session that holds your asks needs the person's approval first (${standing.reviewUrl ?? standing.proposalId}): nothing was asked.`,
      }
    : { sessionId: standing.sessionId };
}

/** The question as one card heading, and the rest of the words as its why. */
function questionOf(content: string): { label: string; why?: string } {
  const first = content
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  const label = (first ?? "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/[*_`]/g, "")
    .slice(0, ASK_LIMITS.questionMaxChars)
    .trim();
  const whole = content.trim();
  return {
    label,
    ...(whole !== label ? { why: whole.slice(0, ASK_LIMITS.whyMaxChars) } : {}),
  };
}

/** The same passage: the offset and the revision seen do not move a question. */
function samePlace(
  stored: ExpectedOutput["anchor"],
  asked: ObjectCommentAnchor
): boolean {
  const place = (a: NonNullable<ExpectedOutput["anchor"]>) =>
    a.kind === "document"
      ? [a.kind, a.documentId, a.blockRef ?? null, a.quote ?? null]
      : a.kind === "view"
        ? [a.kind, a.viewId]
        : [a.kind, a.entityId, a.field ?? null, a.locator ?? null];
  return !!stored && isDeepStrictEqual(place(stored), place(asked));
}

export async function fileAskForComment(p: {
  userId: string;
  agentUserId: string;
  anchor: ObjectCommentAnchor;
  content: string;
  ask?: Ask;
  /**
   * The slot's own words, when the caller already has them (`synap_ask_person`
   * with `about`): they replace what is derived from the comment text, so a
   * question filed here reads as it would filed there.
   */
  slot?: Pick<
    AskSlotSpec,
    "label" | "why" | "unblocks" | "blockedReason" | "subjectKey"
  >;
  namedSessionId?: string;
  verifiedSessionId?: string | null;
}): Promise<CommentAskResult> {
  const { label, why } = p.slot ?? questionOf(p.content);
  if (!label) {
    return { status: "refused", message: "The question has no words." };
  }
  if (isAskAnswerByPast(p.ask?.answerBy)) {
    return { status: "refused", message: ASK_ANSWER_BY_PAST_MESSAGE };
  }
  const home = await askHome({ ...p, dedupeKey: p.ask?.dedupeKey });
  if ("status" in home) return home;
  const { sessionId } = home;
  const before =
    (await readAskSession({ sessionId, userId: p.userId }))?.expectedOutputs ??
    [];

  // The slot's key: a dedupe hit's, else the live namesake's, else a free one.
  // Outputs are upserted by label, so the same words on another passage would
  // silently move the first question there: refused.
  const keys = deriveSlotKeys(before);
  const namesake = before.findIndex(
    (o) =>
      !o.retiredAt &&
      normalizeExpectedLabel(o.label) === normalizeExpectedLabel(label)
  );
  let key = home.slotKey ?? (namesake === -1 ? undefined : keys[namesake]);
  if (!home.slotKey && namesake !== -1) {
    const taken = before[namesake]!;
    if (taken.answer) {
      return {
        status: "not_asked",
        sessionId,
        message: `Already answered on this session: ${taken.answer.text}`,
      };
    }
    if (!samePlace(taken.anchor, p.anchor)) {
      return {
        status: "refused",
        message: `Session ${sessionId} already has an output worded "${label}" that is not this passage's question. Word this one for its passage.`,
      };
    }
  }
  if (!key) {
    const base = slotKeyBase(label);
    key = base;
    for (let n = 2; keys.includes(key); n++) {
      key = `${base.slice(0, 56)}-${n}`;
    }
  }

  let slot: ExpectedOutput;
  try {
    slot = await buildAskSlot({
      key,
      label,
      ...(p.ask ? { ask: p.ask } : {}),
      ...(why ? { why } : {}),
      ...(p.slot?.unblocks ? { unblocks: p.slot.unblocks } : {}),
      ...(p.slot?.blockedReason ? { blockedReason: p.slot.blockedReason } : {}),
      ...(p.slot?.subjectKey ? { subjectKey: p.slot.subjectKey } : {}),
    });
  } catch (err) {
    return {
      status: "refused",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  const filed = await fileAskSlots({
    sessionId,
    userId: p.userId,
    agentUserId: p.agentUserId,
    slots: [slot],
  });
  if (filed.status === "proposed") {
    return {
      status: "proposed",
      sessionId,
      message: `Filing the question needs a person's approval (proposal ${filed.proposalId}${filed.reviewUrl ? `, ${filed.reviewUrl}` : ""}). Send it again once it is approved.`,
    };
  }
  if (filed.status === "refused") {
    return { status: "refused", sessionId, message: filed.reason };
  }

  const after =
    (await readAskSession({ sessionId, userId: p.userId }))?.expectedOutputs ??
    [];
  const at = findSlotIndex(after, { key, label });
  const stored = after[at];
  if (!stored || stored.retiredAt) {
    return {
      status: "not_asked",
      sessionId,
      message: `Not asked: the pod closed it at filing (${stored?.retiredReason ?? "not stored"}). Read the session before asking again.`,
    };
  }
  const slotKey = deriveSlotKeys(after)[at]!;
  await stampSlotAnchors({
    sessionId,
    stamps: [{ key: slotKey, anchor: p.anchor }],
  });
  return {
    status: "asked",
    askRef: {
      sessionId,
      slotKey,
      slotLabel: stored.label,
      askVersion: stored.askVersion ?? 1,
    },
  };
}
