/**
 * A room post's persisted marker (`messages.metadata.roomPost`) and its ONE
 * reader — here, not in the api, so every surface reads a room question's
 * state (`questionDisposition`) off the same shape the pod stamps. The api's
 * `services/messaging/room-post-kind.ts` re-exports these and keeps the
 * writers (stamp, strip). Type-only imports from `./index.js`: no ESM cycle.
 */
import type {
  AnswerProvenance,
  PendingRelayedAnswer,
  QuestionClosed,
  QuestionState,
} from "./index.js";

/**
 * What an agent's room post IS — the `kind` param on MCP `synap_post_message`
 * and Hub REST `POST /threads/:id/messages`. Pure (no I/O) so the tool schema
 * and the Hub codec can derive their enums from it.
 *
 * `question` — the person is needed; in a session room it pushes once per
 * session window (`session.needs_you`). `update` (default) — progress and
 * results; NO notification at all (founder decision F, 2026-09-25) — it
 * lives only in the room and the session's state mark.
 *
 * Its sibling, for a message to ANOTHER SESSION's agent rather than the
 * person, is the coordination post's `intent` (`metadata.sessionPost`,
 * `@synap-core/types/agents` session-post, built by `session-post.ts`). Such
 * a post is always an `update` here and never notifies anyone.
 */
export const ROOM_POST_KINDS = ["question", "update"] as const;
export type RoomPostKind = (typeof ROOM_POST_KINDS)[number];

/**
 * WHERE an agent post's kind is PERSISTED — `messages.metadata[ROOM_POST_META_KEY]`.
 *
 * The kind used to route the notification and then vanish, so nothing could
 * later ask "which message was a question, and has it been answered?" — the
 * foundation the answer loop (`services/focus-sessions/session-answer.ts`)
 * stands on. SERVER-OWNED: stamped only for an AGENT's post (the door's
 * verified `agentUserId`), and stripped from any client-supplied metadata, so
 * a caller can neither forge a question nor forge its answer.
 */
export const ROOM_POST_META_KEY = "roomPost" as const;

/** Bound on a slot label carried by a question post (matches the slot doors). */
export const ROOM_POST_SLOT_LABEL_MAX = 500;

/**
 * The pod's own record line in a session room ("Created task …", "Added link
 * …"): what was made, so a surface can draw the line as a door to it.
 * `id` of a `link` is its url; only a `link` carries a `url`.
 */
export interface RoomPostRecord {
  action: "created";
  object: {
    kind: "entity" | "document" | "view" | "link";
    id: string;
    title: string;
    url?: string;
  };
  /** An entity's profile slug (`"decision"`, `"task"`), so a surface can draw it as one. */
  objectKind?: string;
}

/**
 * A DECISION's card in the room, as data (founder, 28 Dec 2026: the room shows
 * the whole decision and what the person decided). Server-owned, stamped by
 * the room projector on the card of a slot that asks a decision entity
 * (`slot.decisionId`), and rewritten once it is decided. The card's text says
 * the same words, so an AI reading the room's text gets them too.
 */
export interface RoomPostDecision {
  /** The `decision` entity. */
  entityId: string;
  title: string;
  /** What the decision says beyond its title. */
  summary?: string;
  /** What the person chooses between, as the card offers it. */
  options: Array<{ label: string; recommended?: true }>;
  /** Set once decided: the choice, in the card's words. */
  chosen?: string;
  decidedBy?: { id: string; name: string | null };
  /** ISO. */
  decidedAt?: string;
}

/**
 * How a slot's card was settled: the person answered it (typed, tapped,
 * relayed, or refused), did it ("I did this"), handed it back ("Not mine"),
 * or it closed with no answer (`state` / `closed` say why).
 */
export type AskSettledBy = "answer" | "attested" | "handed_back" | "withdrawn";

export interface RoomPostMeta {
  kind: RoomPostKind;
  /** Server-owned, on the pod's own system line (`kind: "update"`). */
  record?: RoomPostRecord;
  /** Server-owned, on the card of a slot asking a decision (`RoomPostDecision`). */
  decision?: RoomPostDecision;
  /** The owed slot a `question` is about — its declared label. */
  slotLabel?: string;
  /**
   * The same slot's stable key. A label can be renamed, a key cannot: a reader
   * matching a card to its slot prefers it and falls back to `slotLabel`.
   */
  slotKey?: string;
  /**
   * The session holding the slot, when it is NOT the room's own: a question
   * asked in a room of no session (or of an ended one). Absent: the room's.
   */
  askSessionId?: string;
  /** The version of the ask this card shows. Absent = 1. */
  askVersion?: number;
  /**
   * The provider tool call a dispatched agent is blocked on (e.g. a Managed
   * Agents `always_ask` push) — the event id its binding's `status` verb
   * reported. Set ONLY by the pod's status poll on the approval card it posts;
   * a typed approve / reject of THAT card is the only answer that settles the
   * call (`wakeExternalAgent` → the binding's `send`). Free words never do.
   */
  confirmationId?: string;
  /**
   * The pod's copy of an ask already on its slot (the room projector). The
   * slot carries the debt: the copy is not the agent's to settle at close.
   */
  slotCopy?: true;
  /**
   * Stamped once, atomically, when the session OWNER's reply answered this
   * question. Its presence is what makes a question no longer open.
   */
  answer?: {
    messageId: string;
    answeredBy: string;
    answeredAt: string;
    text: string;
  } & AnswerProvenance;
  /**
   * A relayed answer to a `commitment` question, waiting for the owner's tap
   * (`PendingRelayedAnswer`, `@synap-core/types/ask`, says why it is not
   * `answer`). Its presence leaves the question OPEN.
   */
  pendingRelay?: PendingRelayedAnswer;
  /**
   * Stamped once when the question stopped being open WITHOUT an answer: its
   * session ended or its agent withdrew it. Never deleted.
   */
  closed?: QuestionClosed;
  /**
   * How a slot's card ended (the room projector), beside `answer` / `closed`.
   * Its presence leaves the question not open.
   */
  state?: QuestionState;
  /** Stamped by the room projector with `state`: what settled it. */
  settledBy?: AskSettledBy;
}

/** Read the marker back off a message's metadata. Pure; `null` when absent. */
export function readRoomPostMeta(metadata: unknown): RoomPostMeta | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = (metadata as Record<string, unknown>)[ROOM_POST_META_KEY];
  if (!raw || typeof raw !== "object") return null;
  const kind = (raw as { kind?: unknown }).kind;
  if (kind !== "question" && kind !== "update") return null;
  return raw as RoomPostMeta;
}
