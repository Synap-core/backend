/**
 * `comments.threads` (frame contract 65): the comment threads of THE document
 * a frame is drawn for, LEAN. The renderer bundle's document page (pod
 * admin's markdown document, `frame-document-page.ts` in the app) draws them
 * as the browser's comment rail does (`CommentsTab`, `ThreadQuestion`): who
 * said what, where in the document, its replies, and the question a thread
 * asks (a comment whose root carries an ask, D5).
 *
 * The pod reads the viewer's own `comments.list` (the document's read floor
 * and its room's visibility, `listObjectComments`) and names each author
 * (`resolveActorNames`), then projects here: never a thread's room-message
 * fields the rail does not draw, never the anchor's document (it is the
 * frame's own) or the revision it was written at, and never a resolve right
 * (a frame resolves nothing).
 */

/** The most replies one thread carries; `replyCount` still counts them all. */
export const DOCUMENT_THREADS_REPLIES_MAX = 20;

/** Who wrote a comment: the id the rail colours by, a name, the author type. */
export interface DocumentThreadAuthor {
  /** The agent's user id when an agent wrote it, else the person's. */
  authorId: string;
  /** Their display name; null when the pod cannot name them (never the id). */
  authorName: string | null;
  /** As stored: `human`, `ai_agent`, ... */
  authorType: string;
}

export interface DocumentThreadReply extends DocumentThreadAuthor {
  id: string;
  /** ISO time. */
  timestamp: string;
  content: string;
}

/**
 * Where in the document a thread sits: what the rail's chip shows and jumps
 * to (`placeOfAnchor`). None of `blockRef`, `quote`, `offset`: the whole
 * document.
 */
export interface DocumentThreadAnchor {
  /** `document` for a document's own threads. */
  kind: string;
  /** The heading it sits under, by text and occurrence. */
  blockRef?: { kind: "heading"; text: string; occurrence: number };
  /** The passage it is about. */
  quote?: string;
  /** The markdown range when written: a hint (an older anchor has only it). */
  offset?: { start: number; end: number };
}

/** The question a thread asks, as `comments.list` answers it (`ThreadQuestion`). */
export interface DocumentThreadAsk {
  sessionId: string;
  slotKey: string;
  askVersion: number;
  state: string | null;
  answer: unknown;
  closed: unknown;
  settledBy: string | null;
  /** May the viewer answer it: the asking session's owner, while it is open. */
  canAnswer: boolean;
}

export interface DocumentThread extends DocumentThreadReply {
  anchor: DocumentThreadAnchor;
  /** ISO time it was resolved; null while open. */
  resolvedAt: string | null;
  /** Every reply, even past {@link DOCUMENT_THREADS_REPLIES_MAX}. */
  replyCount: number;
  /** The first replies, oldest first, at most {@link DOCUMENT_THREADS_REPLIES_MAX}. */
  replies: DocumentThreadReply[];
  /** Present only on a thread that asks a question. */
  ask?: DocumentThreadAsk;
}

export interface DocumentThreadsAnswer {
  /** The state read: `open` or `resolved`. */
  state: "open" | "resolved";
  /** The document's room (the "Open conversation" door); null before anyone spoke. */
  channelId: string | null;
  counts: { open: number; resolved: number };
  /** Oldest first, as the listing reads them. */
  threads: DocumentThread[];
}

/** One message of a `comments.list` thread, as the projection reads it. */
export interface DocumentThreadsMessageRow {
  id: string;
  content: string;
  userId: string;
  authorType: string;
  agentUserId?: string | null;
  timestamp: Date | string;
}

/** One `comments.list` thread, as the projection reads it. */
export interface DocumentThreadsThreadRow extends DocumentThreadsMessageRow {
  anchor?: unknown;
  resolvedAt?: Date | string | null;
  replyCount?: number;
  replies?: readonly DocumentThreadsMessageRow[];
  ask?: unknown;
}

/** The `comments.list` answer, as the projection reads it. */
export interface DocumentThreadsListingRow {
  channelId: string | null;
  counts: { open: number; resolved: number };
  threads: readonly DocumentThreadsThreadRow[];
}

const iso = (d: Date | string | null | undefined): string | null => {
  if (d == null) return null;
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

function author(
  m: DocumentThreadsMessageRow,
  names: ReadonlyMap<string, string>
): DocumentThreadAuthor {
  const authorId = m.agentUserId || m.userId;
  return {
    authorId,
    authorName: names.get(authorId) ?? null,
    authorType: m.authorType,
  };
}

function reply(
  m: DocumentThreadsMessageRow,
  names: ReadonlyMap<string, string>
): DocumentThreadReply {
  return {
    id: m.id,
    ...author(m, names),
    timestamp: iso(m.timestamp) ?? "",
    content: m.content,
  };
}

/** The anchor's place only: never its document, revision or anything else. */
function leanAnchor(raw: unknown): DocumentThreadAnchor {
  const a = record(raw) ?? {};
  const out: DocumentThreadAnchor = {
    kind: typeof a.kind === "string" ? (a.kind as string) : "document",
  };
  const ref = record(a.blockRef);
  const text = ref?.text;
  const occurrence = ref?.occurrence;
  if (
    ref?.kind === "heading" &&
    typeof text === "string" &&
    typeof occurrence === "number"
  ) {
    out.blockRef = { kind: "heading", text, occurrence };
  }
  const quote = a.quote;
  if (typeof quote === "string" && quote) out.quote = quote;
  const off = record(a.offset);
  const start = off?.start;
  const end = off?.end;
  if (typeof start === "number" && typeof end === "number") {
    out.offset = { start, end };
  }
  return out;
}

/** The ask as the listing answers it; anything malformed is no ask. */
function leanAsk(raw: unknown): DocumentThreadAsk | undefined {
  const a = record(raw);
  if (!a) return undefined;
  const { sessionId, slotKey, askVersion, state, settledBy } = a;
  if (
    typeof sessionId !== "string" ||
    typeof slotKey !== "string" ||
    typeof askVersion !== "number"
  ) {
    return undefined;
  }
  return {
    sessionId,
    slotKey,
    askVersion,
    state: typeof state === "string" ? state : null,
    answer: a.answer ?? null,
    closed: a.closed ?? null,
    settledBy: typeof settledBy === "string" ? settledBy : null,
    canAnswer: a.canAnswer === true,
  };
}

/**
 * The viewer's `comments.list` of one document → the lean answer. `names`:
 * the display name of each author id (`resolveActorNames`); an id it lacks
 * reads `authorName: null`. Replies are cut to
 * {@link DOCUMENT_THREADS_REPLIES_MAX}, `replyCount` is never cut.
 */
export function documentThreadsAnswer(
  listing: DocumentThreadsListingRow,
  state: "open" | "resolved",
  names: ReadonlyMap<string, string> = new Map()
): DocumentThreadsAnswer {
  return {
    state,
    channelId: listing.channelId ?? null,
    counts: {
      open: listing.counts?.open ?? 0,
      resolved: listing.counts?.resolved ?? 0,
    },
    threads: listing.threads.map((t) => {
      const replies = t.replies ?? [];
      const ask = leanAsk(t.ask);
      return {
        ...reply(t, names),
        anchor: leanAnchor(t.anchor),
        resolvedAt: iso(t.resolvedAt),
        replyCount:
          typeof t.replyCount === "number" ? t.replyCount : replies.length,
        replies: replies
          .slice(0, DOCUMENT_THREADS_REPLIES_MAX)
          .map((r) => reply(r, names)),
        ...(ask ? { ask } : {}),
      };
    }),
  };
}

/** Every author id a listing names (the agent when one wrote, else the person). */
export function documentThreadsAuthorIds(
  listing: DocumentThreadsListingRow
): string[] {
  const ids = new Set<string>();
  for (const t of listing.threads) {
    ids.add(t.agentUserId || t.userId);
    for (const r of (t.replies ?? []).slice(0, DOCUMENT_THREADS_REPLIES_MAX)) {
      ids.add(r.agentUserId || r.userId);
    }
  }
  return [...ids].filter(Boolean);
}
