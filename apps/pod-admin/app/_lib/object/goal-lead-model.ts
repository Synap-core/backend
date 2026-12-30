/**
 * What a goal page's "lead's word" block decides (founder, "C. The lead's
 * word on top"): which message is the lead's latest word, which one of the
 * person's own is still waiting for an answer, whether the block and its
 * composer show at all, who may be put in charge, which sentence says where a
 * line went, and the id a retry of the same text reuses. PURE: no React, no
 * tRPC; the page only draws what this returns.
 */

import { openRoomQuestion } from "./views/owed-act";

/** The slice of a `chat.getMessages` row this reads. */
export interface LeadMessage {
  id: string;
  role: string;
  authorType?: string | null;
  /** Who wrote it, as an id (a person's own, compared with the reader's). */
  userId?: string | null;
  metadata?: unknown;
  content: string;
  timestamp: Date | string;
}

/** An agent wrote it: the room's marker, or an assistant turn that is not the pod's own. */
export function isAgentMessage(m: LeadMessage): boolean {
  if (m.authorType === "ai_agent") return true;
  return m.role === "assistant" && m.authorType !== "bot";
}

/** A person wrote it in the pod: not an agent, not the pod, not an outside contact. */
export function isPersonMessage(m: LeadMessage): boolean {
  return m.role === "user" && m.authorType !== "external";
}

export interface LeadWord {
  /** The newest message an agent wrote, or null when none is in the read. */
  agent: LeadMessage | null;
  /** That message is a question still open. */
  asking: boolean;
  /** The person's newest message sent after `agent`: not answered yet. */
  waiting: LeadMessage | null;
}

/** The lead's word, from the room's latest messages, newest first (the read's order). */
export function leadWord(newestFirst: readonly LeadMessage[]): LeadWord {
  const at = newestFirst.findIndex(isAgentMessage);
  const agent = at >= 0 ? (newestFirst[at] ?? null) : null;
  const newer = at >= 0 ? newestFirst.slice(0, at) : newestFirst;
  return {
    agent,
    asking: agent !== null && openRoomQuestion(newestFirst)?.id === agent.id,
    waiting: newer.find(isPersonMessage) ?? null,
  };
}

/**
 * The question a line may answer from here: the pod's own open question (it
 * says which kind a line may answer), when it is the word drawn right above.
 */
export function answerableHere(
  word: LeadWord,
  question: { id: string; kind: string } | null | undefined
): string | null {
  if (!word.asking || !word.agent) return null;
  return question?.kind === "question" && question.id === word.agent.id
    ? question.id
    : null;
}

/** A word longer than this is clamped, with a way to read it whole. */
export const WORD_CLAMP_CHARS = 600;
export const WORD_CLAMP_LINES = 8;

export function needsClamp(content: string): boolean {
  return (
    content.length > WORD_CLAMP_CHARS ||
    content.split("\n").length > WORD_CLAMP_LINES
  );
}

/** What the block draws, from the goal's state and what the pod said it holds. */
export type LeadBlock = "hidden" | "door" | "full";

/**
 * `conversationId` undefined: the pod did not say (an older pod): nothing is
 * drawn rather than a guess. `null`: nobody has spoken there yet, which a line
 * from the person fixes. A closed goal keeps its transcript door and takes no
 * new line.
 */
export function leadBlock(p: {
  closed: boolean;
  conversationId: string | null | undefined;
}): LeadBlock {
  if (p.closed) return p.conversationId ? "door" : "hidden";
  return p.conversationId === undefined ? "hidden" : "full";
}

/** The block's composer shows: the goal is open and the block is drawn in full. */
export const composerShows = (block: LeadBlock): boolean => block === "full";

/** What `tracks.get` says of the lead. */
export interface GoalLead {
  sessionId: string;
  title: string;
  channelId: string | null;
  status: string;
}

export interface ChargeChoice {
  id: string;
  title: string;
}

/**
 * The goal's ACTIVE sessions a person may put in charge (the door takes only an
 * active one), the lead itself left out. Empty: no menu is drawn.
 */
export function chargeChoices(
  rows: ReadonlyArray<{ id: string; status: string; title: string }>,
  lead: { sessionId: string } | null | undefined
): ChargeChoice[] {
  return rows
    .filter((r) => r.status === "active" && r.id !== lead?.sessionId)
    .map((r) => ({ id: r.id, title: r.title }));
}

/** The shape of `sendLine.preview` this reads. */
export interface PreviewFacts {
  holder:
    | { kind: "session"; title: string }
    | { kind: "somebody" }
    | null
    | undefined;
}

/** Who gets the line, as a catalog key and its params. */
export function previewLine(p: PreviewFacts): {
  key: "goal.lead.to.session" | "goal.lead.to.somebody" | "goal.lead.to.nobody";
  name?: string;
} {
  if (p.holder?.kind === "session") {
    return { key: "goal.lead.to.session", name: p.holder.title };
  }
  if (p.holder?.kind === "somebody") return { key: "goal.lead.to.somebody" };
  return { key: "goal.lead.to.nobody" };
}

export type Delivery =
  "woken" | "delivered" | "nobody_to_wake" | "unknown" | "answered";

/** What became of a sent line, in the catalog's words (never a raw token). */
export const DELIVERY_KEY: Record<
  Delivery,
  | "goal.lead.sent.woken"
  | "goal.lead.sent.delivered"
  | "goal.lead.sent.nobody"
  | "goal.lead.sent.unknown"
  | "goal.lead.sent.answered"
> = {
  woken: "goal.lead.sent.woken",
  delivered: "goal.lead.sent.delivered",
  nobody_to_wake: "goal.lead.sent.nobody",
  unknown: "goal.lead.sent.unknown",
  answered: "goal.lead.sent.answered",
};

/** The delivery as the pod said it; a value this page does not know is "unknown". */
export function deliveryKey(delivery: string): (typeof DELIVERY_KEY)[Delivery] {
  return Object.hasOwn(DELIVERY_KEY, delivery)
    ? DELIVERY_KEY[delivery as Delivery]
    : DELIVERY_KEY.unknown;
}

/** The id of the attempt in flight: the text it carries, and the id it was sent under. */
export interface Attempt {
  text: string;
  /** The question it answers, or null: sent beside. */
  answering: string | null;
  id: string;
}

/**
 * The id a send of `text` goes out under: the previous attempt's when it was
 * the same words to the same end (a retry of a send that may have landed),
 * else a new one: the same words as an answer are another message.
 * The server keeps ONE message per id, so a retry never says it twice.
 */
export function attemptFor(
  previous: Attempt | null,
  text: string,
  answering: string | null,
  mint: () => string
): Attempt {
  const words = text.trim();
  return previous?.text === words && previous.answering === answering
    ? previous
    : { text: words, answering, id: mint() };
}
