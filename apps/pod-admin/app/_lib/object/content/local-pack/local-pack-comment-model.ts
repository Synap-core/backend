/**
 * The banner's Comment (plan bef48f0d P2, founder decision a918b09c, 26 Dec
 * 2026): what the person comments FROM. A comment made while a local pack
 * draws becomes a thread in the work session's own room (`comments.create`
 * with a `session` anchor), stamped with what was on screen: the object the
 * page renders (or the page), its route, the build seen, the viewport.
 *
 * Pure, so each answer is tested alone: `commentTargetOf` (is there a
 * session to comment to), `sessionCommentInput` (what is sent) and
 * `commentListView` (what the popover draws from `comments.list`).
 */

import {
  isPodRoute,
  readCommentAnchor,
  ObjectCommentAnchorSchema,
  SessionAnchorSchema,
  type ObjectCommentAnchor,
  type ScreenBuild,
  type ScreenShown,
  type SessionAnchor,
} from "@synap-core/types/comment-anchor";
import { isUuid } from "@synap-core/types/property-render";
import { parseOpenParams } from "../../../../open/open-params";
import {
  sessionFileLanding,
  uploadRefusal,
  type SentFile,
  type Words,
} from "../../../command-bar/attach-model";
import { drawnRead, type LocalPackConnection } from "./local-pack-model";

/** Who a comment goes to: the work session, and the build seen. */
export interface CommentTarget {
  sessionId: string;
  build: ScreenBuild;
}

/** A comment on the thing itself: a saved view or a page, in its own conversation. */
export interface ObjectCommentTarget {
  object: { type: "view" | "document"; id: string };
}

const SHA256 = /^[0-9a-f]{64}$/;
const VERSION_MAX = 200;

/**
 * The session a comment goes to, from the dev server's `/status` (`session`,
 * `bundle`), or null: no read yet, or a server started without `--session`.
 * Null means NO Comment button (ui-composition §12: absent, never disabled).
 */
export function commentTargetOf(
  connection: LocalPackConnection
): CommentTarget | null {
  const read = drawnRead(connection);
  const sessionId = read?.status.session?.id;
  if (!read || !sessionId || !isUuid(sessionId)) return null;
  const version = read.status.bundle.version.trim();
  const { setSha256 } = read.status.bundle;
  return {
    sessionId,
    build: {
      source: "local-pack",
      ...(version && version.length <= VERSION_MAX ? { version } : {}),
      ...(SHA256.test(setSha256) ? { setSha256 } : {}),
    },
  };
}

/**
 * What the page shows: the object of an object page (`/open/<kind>/<id>`,
 * read by the route's own parser), else the page itself.
 */
export function screenShownOf(pathname: string): ScreenShown {
  const match = /^\/open\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (match) {
    const parsed = parseOpenParams(match[1]!, match[2]!);
    if (parsed.status === "host" || parsed.status === "bounce") {
      return { kind: parsed.type, id: parsed.id };
    }
  }
  return { kind: "page" };
}

/** The route on the pod's own origin: with its query when that reads back. */
export function screenRouteOf(pathname: string, search: string): string {
  const full = `${pathname}${search}`;
  return isPodRoute(full) ? full : pathname;
}

/** The screen as the window has it when Send is pressed. */
export interface ScreenNow {
  pathname: string;
  search: string;
  width: number;
  height: number;
  /** The stored picture's file id, when the person added one. */
  screenshot?: string;
}

/** The picture on a clipboard; null when it holds words (they are pasted). */
export function pastedPicture(
  data: Pick<DataTransfer, "files" | "getData">
): File | null {
  if (data.getData("text/plain")) return null;
  return [...data.files].find((f) => f.type.startsWith("image/")) ?? null;
}

export type StoredPicture =
  { ok: true; fileId: string } | { ok: false; words: Words };

/**
 * Stores the picture in the work session's space, before the comment that
 * names it. No room is passed: the comment is what speaks there. Rejects only
 * when the session cannot be read.
 */
export async function storePicture(p: {
  readSession: () => Promise<{ workspaceId?: string | null }>;
  upload: (workspaceId: string) => Promise<SentFile>;
}): Promise<StoredPicture> {
  const landing = sessionFileLanding(await p.readSession());
  if (!landing.ok) return { ok: false, words: { key: "attach.noSpace" } };
  const sent = await p.upload(landing.workspaceId);
  return sent.ok ? sent : { ok: false, words: uploadRefusal(sent.status) };
}

export interface SessionCommentInput {
  anchor: SessionAnchor;
  content: string;
  clientRequestId: string;
}

/**
 * The `comments.create` input: the session anchor stamped with the screen,
 * checked by the contract's own schema. Null when there is nothing to send
 * or the screen cannot be described (the panel says so, never sends blind).
 */
export function sessionCommentInput(
  target: CommentTarget,
  screen: ScreenNow,
  content: string,
  clientRequestId: string
): SessionCommentInput | null {
  const text = content.trim();
  if (!text) return null;
  const parsed = SessionAnchorSchema.safeParse({
    kind: "session",
    sessionId: target.sessionId,
    screen: {
      shown: screenShownOf(screen.pathname),
      route: screenRouteOf(screen.pathname, screen.search),
      build: target.build,
      viewport: {
        w: Math.max(1, Math.round(screen.width)),
        h: Math.max(1, Math.round(screen.height)),
      },
      ...(screen.screenshot ? { screenshot: screen.screenshot } : {}),
    },
  });
  if (!parsed.success) return null;
  return { anchor: parsed.data, content: text, clientRequestId };
}

/** The `comments.create` input of a comment on a view or a page; null: nothing to send. */
export function objectCommentInput(
  { object }: ObjectCommentTarget,
  screenshot: string | undefined,
  content: string,
  clientRequestId: string
): {
  anchor: ObjectCommentAnchor;
  content: string;
  clientRequestId: string;
} | null {
  const text = content.trim();
  if (!text) return null;
  const parsed = ObjectCommentAnchorSchema.safeParse({
    ...(object.type === "view"
      ? { kind: "view", viewId: object.id }
      : { kind: "document", documentId: object.id }),
    ...(screenshot ? { screenshot } : {}),
  });
  return parsed.success
    ? { anchor: parsed.data, content: text, clientRequestId }
    : null;
}

// ── The list (`comments.list` for the session) ─────────────────────────────

/** Threads the popover shows; the rest are in the session room. */
export const SCREEN_THREADS_SHOWN = 3;

/** The slice of a `comments.list` message the popover reads. */
export interface CommentMessageFacts {
  id: string;
  content: string;
  userId: string;
  authorType: string;
  agentUserId: string | null;
  timestamp: Date | string;
}

export interface CommentThreadFacts extends CommentMessageFacts {
  anchor?: unknown;
  replies: CommentMessageFacts[];
}

export interface CommentListFacts {
  counts: { open: number };
  threads: CommentThreadFacts[];
}

export type CommentAuthor = "agent" | "you" | "person";

export interface CommentLine {
  id: string;
  content: string;
  at: string;
  author: CommentAuthor;
}

export interface CommentThreadRow extends CommentLine {
  /** The file id of the picture the comment was sent with. */
  picture: string | null;
  replies: CommentLine[];
}

export type CommentListView =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "empty" }
  | {
      state: "threads";
      threads: CommentThreadRow[];
      /** Every open thread of the session (the "Show all" count). */
      total: number;
      /** A refetch failed: the threads shown are the last ones read. */
      stale: boolean;
    };

const iso = (d: Date | string): string => {
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? "" : t.toISOString();
};

/**
 * Who wrote a message. An agent's reply is filed under its person's user id
 * (the owner, often the viewer), so the agent attribution is read FIRST.
 */
export function commentAuthor(
  m: Pick<CommentMessageFacts, "userId" | "authorType" | "agentUserId">,
  viewerId: string | null
): CommentAuthor {
  if (m.agentUserId || m.authorType === "ai_agent") return "agent";
  return viewerId !== null && m.userId === viewerId ? "you" : "person";
}

function pictureOf(anchor: unknown): string | null {
  const read = readCommentAnchor(anchor);
  switch (read?.kind) {
    case "session":
      return read.anchor.screen.screenshot ?? null;
    case "view":
    case "document":
      return read.anchor.screenshot ?? null;
    default:
      return null;
  }
}

function lineOf(m: CommentMessageFacts, viewerId: string | null): CommentLine {
  return {
    id: m.id,
    content: m.content,
    at: iso(m.timestamp),
    author: commentAuthor(m, viewerId),
  };
}

/**
 * What the popover draws. A failed read is `failed`, never `empty`
 * (ui-composition §2); a failed refetch keeps the threads read and says so.
 * Threads come newest first, capped at `SCREEN_THREADS_SHOWN`.
 */
export function commentListView(
  query: { isError: boolean; data: CommentListFacts | undefined },
  viewerId: string | null,
  /** How many threads are drawn: all of them where no other page holds the rest. */
  shown: number = SCREEN_THREADS_SHOWN
): CommentListView {
  if (!query.data)
    return query.isError ? { state: "failed" } : { state: "loading" };
  if (query.data.threads.length === 0) {
    return query.isError ? { state: "failed" } : { state: "empty" };
  }
  const threads = query.data.threads
    .map((t) => ({
      ...lineOf(t, viewerId),
      picture: pictureOf(t.anchor),
      replies: t.replies.map((r) => lineOf(r, viewerId)),
    }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, shown);
  return {
    state: "threads",
    threads,
    total: Math.max(query.data.counts.open, query.data.threads.length),
    stale: query.isError,
  };
}
