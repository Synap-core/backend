/**
 * comment-anchor — the ONE contract for what a comment is about, and the ONE
 * parser every reader of a stored anchor goes through.
 *
 * A comment is a message in ONE room (an object's room, or a work session's
 * room), never a second store. A thread ROOT carries `metadata.anchor`, which
 * says what the thread is about; replies carry `parent_id`. These schemas were
 * born in the API (`packages/api/src/utils/message-anchor.ts`, which still
 * re-exports them and keeps the server-only checks); they live here so pod
 * admin, the bridge and any other reader parse a stored anchor exactly as the
 * door that wrote it.
 *
 * KINDS (`COMMENT_ANCHOR_KINDS`, derived from `COMMENT_ANCHOR_SCHEMAS`):
 *   - `proposal`     — the D19 run anchor (`MessageAnchorSchema`, no `kind`
 *                      key): a block / proposal of a session, in its room.
 *   - `document`     — part of a document, in the document's room.
 *   - `entity`       — an entity (a field, a pin on a design), in its room.
 *   - `view`         — a saved view (a list, a board, a whiteboard), in its
 *                      room.
 *   - `session_slot` — "ask about it" on a slot, in the session's room
 *                      (server-minted only).
 *   - `session`      — a comment the person made on a SCREEN (a local-pack
 *                      render or a preview) while a work session ran, in that
 *                      session's room, stamped with what was on screen and
 *                      the build seen (founder decision a918b09c, 26 Dec 2026).
 *                      A comment on a record's CONTENT stays on the record
 *                      (`entity` / `document`).
 *
 * `readCommentAnchor` classifies a stored anchor into exactly one kind, or
 * null. A new kind is a new schema in `COMMENT_ANCHOR_SCHEMAS`; the API's
 * tripwire then fails until it has a sample, and every reader that switches
 * on the kind gets a type error until it handles it.
 *
 * Pure, zod only: safe in a browser, React Native, the CLI or the server.
 */

import { z } from "zod";

// ─── The D19 run anchor (a block / proposal of a session) ───────────────────

/** Longest `opRef` / `field` accepted. Refs are `$rel3`-shaped tokens and field
 *  keys are property slugs — 200 is generous for both and bounds the row. */
export const MESSAGE_ANCHOR_TOKEN_MAX = 200;

export const MessageAnchorSchema = z
  .object({
    proposalId: z.string().uuid().optional(),
    opRef: z.string().trim().min(1).max(MESSAGE_ANCHOR_TOKEN_MAX).optional(),
    field: z.string().trim().min(1).max(MESSAGE_ANCHOR_TOKEN_MAX).optional(),
    contentVersion: z.number().int().min(0).max(1_000_000),
  })
  .strict();
export type MessageAnchor = z.infer<typeof MessageAnchorSchema>;

// ─── Object anchors (document / entity, Documents v2) ───────────────────────

/** Longest `quote` / heading text a document anchor may carry. */
export const DOCUMENT_ANCHOR_QUOTE_MAX = 500;

/**
 * A comment on a DOCUMENT (Documents v2, 2026-09-26) — the D19 contract
 * extended to every object: the comment is a message in the document's ONE
 * object room, and this anchor says which part of the document it is about.
 *
 *   - `blockRef` — the heading the comment sits under, by TEXT + occurrence
 *     (the n-th heading with that text). Survives edits above it, unlike a
 *     character offset. Future block ids join as another `kind`.
 *   - `quote`    — the selected passage, bounded; shown when the anchor no
 *     longer resolves (an orphaned comment still says what it was about).
 *   - `offset`   — the markdown range at comment time, a hint only.
 *   - `revision` — the document revision the commenter saw (the stale mark,
 *     mirroring the proposal anchor's `contentVersion`).
 *
 * WHOLE DOCUMENT = none of blockRef / quote / offset. It is never inferred
 * from `offset.start === 0`: a heading at offset 0 (most documents open with
 * `# Title`) is a section, not the whole document.
 */
export const DocumentAnchorSchema = z
  .object({
    kind: z.literal("document"),
    documentId: z.string().uuid(),
    blockRef: z
      .object({
        kind: z.literal("heading"),
        text: z.string().trim().min(1).max(DOCUMENT_ANCHOR_QUOTE_MAX),
        occurrence: z.number().int().min(0).max(10_000),
      })
      .strict()
      .optional(),
    quote: z.string().trim().min(1).max(DOCUMENT_ANCHOR_QUOTE_MAX).optional(),
    offset: z
      .object({
        start: z.number().int().min(0),
        end: z.number().int().min(0),
      })
      .strict()
      .optional(),
    revision: z.number().int().min(0).optional(),
    /** A picture the person added: a pod file id. Shape only: a reader fetches
     *  it through the file door, under that reader's own floor. */
    screenshot: z
      .string()
      .uuid("screenshot is a pod file id (a uuid)")
      .optional(),
  })
  .strict();
export type DocumentAnchor = z.infer<typeof DocumentAnchorSchema>;

/** Longest frame / block / story id and `contentVersion` a locator carries. */
export const COMMENT_LOCATOR_TOKEN_MAX = 200;

const locatorToken = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} is empty`)
    .max(
      COMMENT_LOCATOR_TOKEN_MAX,
      `${what} is longer than ${COMMENT_LOCATOR_TOKEN_MAX} characters`
    );

const locatorFraction = (axis: "x" | "y") =>
  z
    .number()
    .min(0, `point.${axis} is a fraction of the frame, from 0 to 1`)
    .max(1, `point.${axis} is a fraction of the frame, from 0 to 1`);

/** What every pin carries, whatever surface it sits on. */
const locatorPlace = {
  /** The viewport the commenter saw the surface at. */
  viewport: z.enum(["desktop", "tablet", "phone"]),
  /** Where on the frame or story, as fractions: survives resizing. */
  point: z
    .object({ x: locatorFraction("x"), y: locatorFraction("y") })
    .strict(),
  /** The design revision or the component's source hash the commenter saw;
   *  a later reader marks the pin stale when it differs (the stale mark, like
   *  a document anchor's `revision`). */
  contentVersion: locatorToken("contentVersion"),
  /** A pod file (its id) holding the crop around the pin. Shape only: a
   *  reader fetches it through the file door, under that reader's own floor. */
  screenshot: z
    .string()
    .uuid("screenshot is a pod file id (a uuid)")
    .optional(),
};

/**
 * WHERE on a designed surface an entity comment is pinned (Design app board
 * annotations, plan 48854969 §10.1). A pin sits EITHER on a design (a frame,
 * optionally one block in it) OR on a story (a component or page story),
 * never both: each branch is strict, so a design pin naming a `storyId` (or a
 * story pin naming a frame) is refused.
 */
export const CommentLocatorSchema = z.discriminatedUnion("surface", [
  z
    .object({
      surface: z.literal("design"),
      frameId: locatorToken("frameId"),
      blockId: locatorToken("blockId").optional(),
      ...locatorPlace,
    })
    .strict(),
  z
    .object({
      surface: z.literal("story"),
      storyId: locatorToken("storyId"),
      ...locatorPlace,
    })
    .strict(),
]);
export type CommentLocator = z.infer<typeof CommentLocatorSchema>;

/**
 * A comment on an ENTITY: the entity's object room, optionally one field, and
 * optionally the exact place on a designed surface (`locator`).
 */
export const EntityAnchorSchema = z
  .object({
    kind: z.literal("entity"),
    entityId: z.string().uuid(),
    field: z.string().trim().min(1).max(MESSAGE_ANCHOR_TOKEN_MAX).optional(),
    locator: CommentLocatorSchema.optional(),
  })
  .strict();
export type EntityAnchor = z.infer<typeof EntityAnchorSchema>;

/**
 * A comment on a SAVED VIEW (a list, a board, a whiteboard): the view's object
 * room. `screenshot` is a picture the person added (a pod file id).
 */
export const ViewAnchorSchema = z
  .object({
    kind: z.literal("view"),
    viewId: z.string().uuid(),
    screenshot: z
      .string()
      .uuid("screenshot is a pod file id (a uuid)")
      .optional(),
  })
  .strict();
export type ViewAnchor = z.infer<typeof ViewAnchorSchema>;

// ─── Session anchors (in the session's own room) ────────────────────────────

/**
 * A thread about ONE SLOT of a session (`ExpectedOutput`, by its declared
 * label) — "ask about it" on something an agent asked of the person. The
 * thread lives in the session's OWN room (one room per session, filtered by
 * anchor, like document comments), never a room per slot.
 *
 * SERVER-MINTED ONLY, by `askAboutSlot` (services/focus-sessions), after the
 * owner floor: no send door and not the comments door accepts it.
 * `askFingerprint` is the ask the person was looking at — the stale mark,
 * like a proposal anchor's `contentVersion`.
 */
export const SessionSlotAnchorSchema = z
  .object({
    kind: z.literal("session_slot"),
    sessionId: z.string().uuid(),
    label: z.string().trim().min(1).max(500),
    askFingerprint: z.string().min(1).max(64),
  })
  .strict();
export type SessionSlotAnchor = z.infer<typeof SessionSlotAnchorSchema>;

/** Longest route a screen locator carries. */
export const SCREEN_ROUTE_MAX = 2_000;
/** Longest selected text a screen locator carries. */
export const SCREEN_SELECTION_MAX = 500;

const screenToken = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} is empty`)
    .max(
      COMMENT_LOCATOR_TOKEN_MAX,
      `${what} is longer than ${COMMENT_LOCATOR_TOKEN_MAX} characters`
    );

const ROUTE_BASE = "https://pod.invalid";

/**
 * Is `route` a path on the pod's OWN origin? A leading `/`, no `//` anywhere
 * (no protocol-relative or embedded URL), no quote, `<`, `>`, backslash,
 * whitespace or control character — and `new URL` agrees: resolved against a
 * base, it stays on that base's origin and reads back as itself. A reader may
 * render it as a link without escaping surprises.
 */
export function isPodRoute(route: string): boolean {
  if (!route.startsWith("/") || route.includes("//")) return false;
  // eslint-disable-next-line no-control-regex
  if (/["'<>\\\s\u0000-\u001f\u007f]/.test(route)) return false;
  try {
    const url = new URL(route, ROUTE_BASE);
    return (
      url.origin === ROUTE_BASE &&
      `${url.pathname}${url.search}${url.hash}` === route
    );
  } catch {
    return false;
  }
}

/** The build the person saw: a local pack (the dev server) or a preview slot. */
export const ScreenBuildSchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("local-pack"),
      /** The pack's version, when it declares one. */
      version: screenToken("build.version").optional(),
      /** The sha256 of the pack's file set, when the dev server knows it. */
      setSha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/, "build.setSha256 is a lowercase sha256")
        .optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal("preview"),
      /** The preview slot's tag. */
      tag: screenToken("build.tag"),
      /** The commit the slot was built from. */
      sha: z
        .string()
        .regex(/^[0-9a-f]{7,40}$/, "build.sha is a git sha (7 to 40 hex)")
        .optional(),
    })
    .strict(),
]);
export type ScreenBuild = z.infer<typeof ScreenBuildSchema>;

/** What was shown: a whole page, or one object (`{kind, id}`). */
export const ScreenShownSchema = z.union([
  z.object({ kind: z.literal("page") }).strict(),
  z
    .object({ kind: screenToken("shown.kind"), id: screenToken("shown.id") })
    .strict(),
]);
export type ScreenShown = z.infer<typeof ScreenShownSchema>;

/**
 * WHAT WAS ON SCREEN when the person commented: what was shown, the route on
 * the pod's own origin, the build seen and the viewport (CSS pixels).
 * `selection` is the text the person had selected, when the frame sends it.
 * `screenshot` is a picture the person added (founder decision 83a6e701).
 */
export const ScreenLocatorSchema = z
  .object({
    shown: ScreenShownSchema,
    route: z
      .string()
      .min(1, "route is empty")
      .max(SCREEN_ROUTE_MAX, `route is longer than ${SCREEN_ROUTE_MAX}`)
      .refine(isPodRoute, "route is a path on the pod's own origin"),
    build: ScreenBuildSchema,
    viewport: z
      .object({
        w: z.number().int().min(1).max(100_000),
        h: z.number().int().min(1).max(100_000),
      })
      .strict(),
    selection: z
      .object({
        text: z.string().trim().min(1).max(SCREEN_SELECTION_MAX),
      })
      .strict()
      .optional(),
    /** A pod file (its id). Shape only: a reader fetches it through the file
     *  door, under that reader's own floor. */
    screenshot: z
      .string()
      .uuid("screenshot is a pod file id (a uuid)")
      .optional(),
  })
  .strict();
export type ScreenLocator = z.infer<typeof ScreenLocatorSchema>;

/**
 * A comment on a SCREEN while a work session ran: the session's own room,
 * stamped with what was on screen (`screen`).
 */
export const SessionAnchorSchema = z
  .object({
    kind: z.literal("session"),
    sessionId: z.string().uuid(),
    screen: ScreenLocatorSchema,
  })
  .strict();
export type SessionAnchor = z.infer<typeof SessionAnchorSchema>;

// ─── The door's unions ──────────────────────────────────────────────────────

/** Every anchor a comment in an OBJECT ROOM may carry. */
export const ObjectCommentAnchorSchema = z.discriminatedUnion("kind", [
  DocumentAnchorSchema,
  EntityAnchorSchema,
  ViewAnchorSchema,
]);
export type ObjectCommentAnchor = z.infer<typeof ObjectCommentAnchorSchema>;

/** Every anchor the COMMENTS DOOR accepts to open a thread. */
export const CommentDoorAnchorSchema = z.discriminatedUnion("kind", [
  DocumentAnchorSchema,
  EntityAnchorSchema,
  ViewAnchorSchema,
  SessionAnchorSchema,
]);
export type CommentDoorAnchor = z.infer<typeof CommentDoorAnchorSchema>;

/** The object an object-room anchor names. */
export function anchorObjectRef(anchor: ObjectCommentAnchor): {
  type: "document" | "entity" | "view";
  id: string;
} {
  switch (anchor.kind) {
    case "document":
      return { type: "document", id: anchor.documentId };
    case "view":
      return { type: "view", id: anchor.viewId };
    case "entity":
      return { type: "entity", id: anchor.entityId };
  }
}

// ─── The ONE parser ─────────────────────────────────────────────────────────

/** Every stored anchor kind, with the schema that reads it. */
export const COMMENT_ANCHOR_SCHEMAS = {
  proposal: MessageAnchorSchema,
  document: DocumentAnchorSchema,
  entity: EntityAnchorSchema,
  view: ViewAnchorSchema,
  session_slot: SessionSlotAnchorSchema,
  session: SessionAnchorSchema,
} as const;

export type CommentAnchorKind = keyof typeof COMMENT_ANCHOR_SCHEMAS;

/** Every stored anchor kind, derived from the schemas (never a second list). */
export const COMMENT_ANCHOR_KINDS = Object.keys(
  COMMENT_ANCHOR_SCHEMAS
) as CommentAnchorKind[];

/** A stored anchor, classified: its kind and its parsed value. */
export type ReadCommentAnchor = {
  [K in CommentAnchorKind]: {
    kind: K;
    anchor: z.infer<(typeof COMMENT_ANCHOR_SCHEMAS)[K]>;
  };
}[CommentAnchorKind];

/**
 * Classify a stored anchor (`messages.metadata.anchor`) into exactly one kind,
 * or null when it is none of them (absent, malformed, a kind this build does
 * not know). Never throws on a JSON value. Exactly one: every schema is
 * strict, the kinded ones on a literal `kind`, and the proposal anchor has no
 * `kind` key at all, so no value satisfies two of them (the API tripwire
 * checks it on one sample per kind).
 */
export function readCommentAnchor(raw: unknown): ReadCommentAnchor | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  for (const kind of COMMENT_ANCHOR_KINDS) {
    const parsed = COMMENT_ANCHOR_SCHEMAS[kind].safeParse(raw);
    if (parsed.success) {
      return { kind, anchor: parsed.data } as ReadCommentAnchor;
    }
  }
  return null;
}

// ─── The wake ───────────────────────────────────────────────────────────────

/** The Hub path that takes a reply in a thread (`POST`, body `parentId`). */
export const COMMENT_REPLY_HUB_PATH = "/api/hub/comments";

/**
 * What a session's change feed adds to an `owner_message` event when the
 * owner's message is a SCREEN COMMENT (a `session` thread root) or a reply in
 * one: the thread, what was on screen, and how the agent replies in it.
 */
export interface SessionCommentWake {
  /** The thread's root message id. */
  threadId: string;
  /** True when the owner's message is a reply in the thread, not its root. */
  reply: boolean;
  /** What was on screen when the thread was opened. */
  screen: ScreenLocator;
  /** How to reply IN the thread (never a new message in the room). */
  replyWith: {
    mcp: {
      tool: "synap_post_message";
      arguments: { comment: { replyTo: string } };
    };
    hub: {
      method: "POST";
      path: typeof COMMENT_REPLY_HUB_PATH;
      body: { parentId: string };
    };
  };
}

/** The wake for one owner message in a `session` thread. */
export function sessionCommentWake(p: {
  threadId: string;
  reply: boolean;
  screen: ScreenLocator;
}): SessionCommentWake {
  return {
    threadId: p.threadId,
    reply: p.reply,
    screen: p.screen,
    replyWith: {
      mcp: {
        tool: "synap_post_message",
        arguments: { comment: { replyTo: p.threadId } },
      },
      hub: {
        method: "POST",
        path: COMMENT_REPLY_HUB_PATH,
        body: { parentId: p.threadId },
      },
    },
  };
}
