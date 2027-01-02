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
 * An ask asked in a comment stands at its passage too: that thread root
 * (`metadata.askRef`, written by `askInComment`, its room in `askRooms`) is
 * stamped the same way, BESIDE the session room's card, never instead of it.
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
 *            handed back by the person          state withdrawn, closed withdrawn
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
 *   DECIDED  a slot that asks a decision entity (`slot.decisionId`): its card
 *            is the WHOLE decision as text and as data (`roomPost.decision`:
 *            the question, its summary, the options, the recommended one
 *            marked), so an AI reading the room's text gets it (founder, 28
 *            Dec 2026). Once settled by an answer (a tap, a typed reply) or
 *            decided on the decision itself (`decision_resolved`), the card is
 *            rewritten ONCE to say "Decided: <title> → <choice>, by <name>,
 *            <date>"; a decision settled away from its card also says that one
 *            line in the room (the tap's own post already says it).
 *
 * Still written by their own doors: a room reply that answers no slot (a
 * question about none, or one whose slot stays owed), an agent's own word
 * on a question (its note is on no slot), and "Not what I said" (an un-stamp).
 */

import {
  db,
  entities,
  focusSessions,
  messages,
  users,
  and,
  eq,
  ne,
  notInArray,
  inArray,
  asc,
  drizzleSql,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput, OutputRetiredReason } from "@synap/playbooks";
import {
  ASK_CONFIRM_KEYS,
  DECLINED_ANSWER_TYPE,
  askCardSlotOf,
  askCardView,
  askOptionKey,
  decisionCardText,
  decisionChoiceLabel,
  decisionDecidedLine,
  decisionRoomOptions,
  type AskSettledBy,
  type QuestionClosed,
  type QuestionState,
  type RoomPostDecision,
  type RoomPostMeta,
} from "@synap-core/types/ask";
import type { Locale } from "@synap-core/types/i18n";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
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
  /** The session's own room, or one its question was asked in (`askRooms`). */
  channelId: string;
  meta: RoomPostMeta;
  timestamp: Date;
  deleted: boolean;
  askedBy: string | null;
  /** A thread root asked at a passage: the object whose comments rail draws it. */
  thread: { type: "document" | "entity" | "view"; id: string } | null;
}

/** The object a thread root that asks sits on (`metadata.askRef` + anchor). */
function threadOf(metadata: unknown): {
  sessionId: string;
  object: NonNullable<Card["thread"]>;
} | null {
  const { askRef, anchor } = (metadata ?? {}) as {
    askRef?: { sessionId?: string };
    anchor?: {
      kind?: string;
      documentId?: string;
      entityId?: string;
      viewId?: string;
    };
  };
  const type =
    anchor?.kind === "document" || anchor?.kind === "view"
      ? anchor.kind
      : "entity";
  const id = anchor?.[`${type}Id` as const];
  if (!askRef?.sessionId || !id) return null;
  return {
    sessionId: askRef.sessionId,
    object: {
      type,
      id,
    },
  };
}

/** A thread's state moved: open comment rails refetch. */
async function tellRail(card: Card, userId: string): Promise<void> {
  if (!card.thread) return;
  // Lazy: the comments service imports the message door.
  const { broadcastComment } = await import("../comments/comments.js");
  broadcastComment({
    channelId: card.channelId,
    object: card.thread,
    rootId: card.id,
    userId,
  });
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
  settledBy?: AskSettledBy;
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
      settledBy: "answer",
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
      settledBy: "attested",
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
    const settledBy = "withdrawn" as const;
    if (!state) {
      return { settledBy, closed: { reason: "session_ended", at } };
    }
    if (slot.retiredReason !== "withdrawn") {
      return { settledBy, state, closed: { reason: "withdrawn", at } };
    }
    // Another agent's own words on the slot are not the asker's to withdraw.
    const others =
      !card.meta.slotCopy &&
      !!card.askedBy &&
      !!slot.askedBy &&
      card.askedBy !== slot.askedBy;
    if (!others) {
      return {
        settledBy,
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
  // "Not mine": no longer the person's, with no answer of theirs.
  const back = slot?.owner !== "human" ? slot?.handedBackAt : undefined;
  if (
    back &&
    !slot?.answer &&
    slot?.status !== "done" &&
    isBefore(card, back)
  ) {
    return {
      settledBy: "handed_back",
      state: "withdrawn",
      closed: { reason: "withdrawn", at: back },
    };
  }
  return p.endedAt
    ? {
        settledBy: "withdrawn",
        closed: { reason: "session_ended", at: p.endedAt },
      }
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
  for (const key of ["answer", "closed", "state", "settledBy"] as const) {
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

/** The owner's language and time zone, for a decision's words. */
type OwnerWords = { locale: Locale; timeZone: string | null };

/**
 * The decision a slot asks, as its open card says it (`roomPost.decision`):
 * the card's heading, what the decision says beyond it (the slot's `why`),
 * and what the ask offers. `null` for a slot that asks no decision. Pure.
 */
function decisionOfSlot(
  slot: ExpectedOutput,
  locale?: Locale
): RoomPostDecision | null {
  if (!slot.decisionId) return null;
  const { heading } = askCardView(askCardSlotOf(slot));
  const summary = slot.why?.trim();
  return {
    entityId: slot.decisionId,
    title: heading,
    ...(summary && summary !== heading ? { summary } : {}),
    options: decisionRoomOptions(slot.ask, locale),
  };
}

/**
 * The words of the pod's own card: the question, and its why when it adds;
 * a decision's card says the whole decision (`decisionCardText`).
 */
function cardContent(slot: ExpectedOutput, words?: OwnerWords): string {
  const decision = decisionOfSlot(slot, words?.locale);
  if (decision) return decisionCardText(decision, words);
  const { heading } = askCardView(askCardSlotOf(slot));
  const why = slot.why?.trim();
  return why && why !== heading ? `${heading}\n\n${why}` : heading;
}

/** The label of an option a decision stored by its key (`chosenOption`). */
function optionLabelOf(
  ask: ExpectedOutput["ask"],
  key: unknown,
  locale?: Locale
): string | null {
  if (typeof key !== "string" || !ask) return null;
  if (ask.mode === "confirm") {
    if (key !== ASK_CONFIRM_KEYS.yes && key !== ASK_CONFIRM_KEYS.no) {
      return null;
    }
    return decisionChoiceLabel(
      ask,
      { type: "confirm", confirmed: key === ASK_CONFIRM_KEYS.yes },
      null,
      locale
    );
  }
  if (ask.mode === "choose") {
    return ask.options.find((o) => askOptionKey(o) === key)?.label ?? null;
  }
  return null;
}

interface Decided {
  chosen: string;
  by: string;
  at: string;
  /** Decided away from its card (on the decision itself): said in the room. */
  elsewhere: boolean;
}

/**
 * What decided a settled decision card, or `null` when it was not decided
 * (withdrawn, lapsed, ended, refused). An answer: the person's pick, in the
 * card's words. `decision_resolved`: the decision's own status and pick, as
 * the entity holds them; a status move on a decision is the person's
 * (founder D1), so the decider is the session's owner.
 */
async function decidedOf(
  card: Card,
  slot: ExpectedOutput,
  ownerId: string,
  locale?: Locale
): Promise<Decided | null> {
  const answer = card.meta.answer;
  if (answer && card.meta.settledBy !== "attested") {
    const own =
      slot.answer?.answeredAt === answer.answeredAt ? slot.answer : null;
    if (own?.value?.type === DECLINED_ANSWER_TYPE) return null;
    const state = card.meta.state;
    const chosen =
      state === "approved" || state === "rejected"
        ? decisionChoiceLabel(
            slot.ask,
            { type: "confirm", confirmed: state === "approved" },
            null,
            locale
          )
        : decisionChoiceLabel(
            slot.ask,
            own?.value ?? null,
            own?.text ?? answer.text,
            locale
          );
    return chosen
      ? {
          chosen,
          by: answer.answeredBy,
          at: answer.answeredAt,
          elsewhere: false,
        }
      : null;
  }
  if (
    card.meta.state !== "resolved" ||
    slot.retiredReason !== "decision_resolved" ||
    !slot.decisionId
  ) {
    return null;
  }
  const [row] = await db
    .select({ properties: entities.properties })
    .from(entities)
    .where(eq(entities.id, slot.decisionId))
    .limit(1);
  const props = (row?.properties ?? {}) as Record<string, unknown>;
  const status =
    typeof props.decisionStatus === "string" ? props.decisionStatus : null;
  if (!status || status === "proposed") return null;
  const chosen =
    (status === "accepted"
      ? optionLabelOf(slot.ask, props.chosenOption, locale)
      : null) ?? resolveStatusLabel(status, locale);
  return {
    chosen,
    by: ownerId,
    at:
      typeof props.decidedAt === "string"
        ? props.decidedAt
        : (slot.retiredAt ?? new Date().toISOString()),
    elsewhere: true,
  };
}

/**
 * Each settled card of a decision says what was decided, once: its words and
 * `roomPost.decision` rewritten, and one room line when it was decided away
 * from the card. The pod's own cards in the session's room only (an agent's
 * card keeps its words). Throws on a failure: the job retries.
 */
async function sayDecided(
  session: { id: string; userId: string; channelId: string },
  cards: readonly Card[],
  outputs: readonly ExpectedOutput[],
  keys: readonly (string | null | undefined)[],
  words: OwnerWords | undefined
): Promise<boolean> {
  let wrote = false;
  for (const card of cards) {
    if (card.deleted || card.thread || card.channelId !== session.channelId)
      continue;
    if (!card.meta.slotCopy || card.meta.decision?.chosen) continue;
    if (!card.meta.answer && !card.meta.state) continue;
    const slot = outputs[slotIndexOf(card, outputs, keys)];
    if (!slot?.decisionId) continue;
    const decided = await decidedOf(card, slot, session.userId, words?.locale);
    if (!decided) continue;
    const [person] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, decided.by))
      .limit(1);
    const decision: RoomPostDecision = {
      ...(card.meta.decision ?? decisionOfSlot(slot, words?.locale)!),
      chosen: decided.chosen,
      decidedBy: { id: decided.by, name: person?.name?.trim() || null },
      decidedAt: decided.at,
    };
    // Said when it happened: an old settle (a card from before this rule) is
    // only rewritten, never announced late.
    const age = Date.now() - Date.parse(String(slot.retiredAt ?? ""));
    if (decided.elsewhere && age < CLOSE_LINE_WINDOW_MS) {
      const { roomLine } = await import("../playbooks/stage-child.js");
      const posted = await roomLine(
        session,
        decisionDecidedLine(decision, words)!,
        `decision-decided:${session.id}:${card.id}`
      );
      if (posted === null) throw new Error("decision decided line not posted");
    }
    const door = await import("../messaging/post-message.js");
    const rewritten = await door.rewriteDecidedRoomCard({
      messageId: card.id,
      channelId: card.channelId,
      userId: session.userId,
      content: decisionCardText(decision, words),
      decision,
    });
    card.meta = { ...card.meta, decision };
    if (rewritten) wrote = true;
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
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session) return false;
  const rawRooms = (session.metadata as { askRooms?: unknown } | null)
    ?.askRooms;
  const askRooms = Array.isArray(rawRooms)
    ? rawRooms.filter((r): r is string => typeof r === "string")
    : [];
  const rooms = [
    ...new Set([
      ...(session.channelId ? [session.channelId] : []),
      ...askRooms,
    ]),
  ];
  if (rooms.length === 0) return false;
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
  // A decision's card speaks the owner's language (lazy: the closer imports
  // this module).
  const words: OwnerWords | undefined = outputs.some((o) => o?.decisionId)
    ? await (await import("./close-ask.js")).ownerWords(session.userId)
    : undefined;

  const channelId = session.channelId;
  const rows = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      metadata: messages.metadata,
      timestamp: messages.timestamp,
      deletedAt: messages.deletedAt,
      askedBy: messages.routedTeammateId,
    })
    .from(messages)
    .where(
      and(
        inArray(messages.channelId, rooms),
        drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`
      )
    )
    .orderBy(asc(messages.timestamp));
  const cards = rows.flatMap((r): Card[] => {
    const meta = readRoomPostMeta(r.metadata);
    // A card is this session's when it says so, else when it is in its room.
    const thread = threadOf(r.metadata);
    const mine = thread
      ? thread.sessionId === sessionId
      : meta?.askSessionId
        ? meta.askSessionId === sessionId
        : r.channelId === channelId;
    return meta && mine
      ? [
          {
            id: r.id,
            channelId: r.channelId!,
            meta,
            timestamp: r.timestamp,
            deleted: !!r.deletedAt,
            askedBy: r.askedBy,
            thread: thread?.object ?? null,
          },
        ]
      : [];
  });

  const door = await import("../messaging/post-message.js");

  // ── Ended cards, converged from their slots ──
  // A room another live session uses is not this one's to close.
  let endedAt: string | null = null;
  if (ended && channelId) {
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
    const at = slotIndexOf(card, outputs, keys);
    // An agent taking its room question back closes that one card itself
    // (`closed.by`); the thread at the passage is the same question.
    const takenBack = card.thread
      ? cards.find(
          (c) =>
            !c.thread &&
            c.meta.closed?.by &&
            slotIndexOf(c, outputs, keys) === at &&
            isBefore(card, c.meta.closed.at)
        )?.meta.closed
      : undefined;
    const stamp = takenBack
      ? {
          settledBy: "withdrawn" as const,
          state: "withdrawn" as const,
          closed: takenBack,
        }
      : terminalStamp(card, outputs[at], {
          sessionId,
          // Another room is nobody else's to keep open.
          endedAt:
            card.channelId === channelId || !ended
              ? endedAt
              : (session.closedAt ?? now).toISOString(),
          receiptId: (key) => door.postedMessageIdFor(card.channelId, key),
        });
    if (stamp && (await stampCard(card.channelId, card, stamp))) {
      wrote = true;
      await tellRail(card, session.userId);
    }
  }
  for (const [i, slot] of outputs.entries()) {
    const mine = slotCards.filter(
      (c) => isOpen(c) && slotIndexOf(c, outputs, keys) === i
    );
    if (mine.length === 0) continue;
    // The newest of each rendering waits for the tap.
    const targets = [false, true].map((atPassage) =>
      cardOf(
        mine.filter((c) => !!c.thread === atPassage),
        slot,
        keys[i] ?? ""
      )
    );
    for (const card of mine) {
      const mirrored = await mirrorPendingRelay(
        card.channelId,
        card,
        targets.includes(card) ? slot.pendingRelay : undefined
      );
      if (mirrored) {
        wrote = true;
        await tellRail(card, session.userId);
      }
    }
    // A revised ask moves its thread to the new version; the words stay.
    for (const card of mine) {
      if (!card.thread || !isOpen(card)) continue;
      if ((slot.askVersion ?? 1) === (card.meta.askVersion ?? 1)) continue;
      const owed = await db.transaction((tx) =>
        door.editRoomAskCard(tx, {
          messageId: card.id,
          channelId: card.channelId,
          userId: session.userId,
          slotRef: roomPostSlotRef(slot, keys[i]),
        })
      );
      if (!owed) continue;
      wrote = true;
      await door.announceRoomAskCardEdit(owed, {
        channelId: card.channelId,
        messageId: card.id,
      });
      await tellRail(card, session.userId);
    }
  }
  if (channelId) {
    await sayCloses(
      { id: sessionId, userId: session.userId, channelId },
      outputs,
      keys
    );
    if (words) {
      const decided = await sayDecided(
        { id: sessionId, userId: session.userId, channelId },
        cards,
        outputs,
        keys,
        words
      );
      if (decided) wrote = true;
    }
  }

  // ── Cards owed: an ended session gets no new one ──
  if (ended) return wrote;
  const asks = outputs.flatMap((slot, i) => {
    const key = keys[i];
    return key && wantsCard(slot, outputs, now) ? [{ slot, key }] : [];
  });
  const claimed = new Set<string>();
  for (const { slot, key } of asks) {
    // A thread at a passage never stands for the session room's card.
    const card = cardOf(
      cards.filter((c) => !c.thread && !claimed.has(c.id)),
      slot,
      key
    );
    const slotRef = roomPostSlotRef(slot, key);

    if (!card) {
      if (!channelId) continue;
      const agentUserId = slot.askedBy;
      const decision = decisionOfSlot(slot, words?.locale);
      await door.postChannelMessage({
        channelId,
        content: cardContent(slot, words),
        ...(decision ? { decision } : {}),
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
          channelId: card.channelId,
          userId: session.userId,
          slotRef,
          ...(card.meta.slotCopy
            ? {
                content: cardContent(slot, words),
                ...(slot.decisionId
                  ? { decision: decisionOfSlot(slot, words?.locale)! }
                  : {}),
              }
            : {}),
        })
      );
      if (owed) {
        wrote = true;
        await door.announceRoomAskCardEdit(owed, {
          channelId: card.channelId,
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
