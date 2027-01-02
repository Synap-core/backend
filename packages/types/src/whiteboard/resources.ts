/**
 * What an agent asks to place on a whiteboard, and what it asks to change:
 * the ONE schema of the place door (Hub `POST /api/hub/whiteboards/:viewId/placements`,
 * MCP `synap_place_on_board`, the IS place tools, the browser placer).
 *
 * It replaces four hand copies of `BoardResourceRef` (backend route, builtin
 * verb, IS tool, synap-app placer). The union is the one the browser placer
 * has always accepted, so a payload that placed before still parses.
 *
 * Schemas are exported WHOLE (`PlaceOnBoardRequestSchema`) so a caller parses
 * with them and never composes them into its own zod instance (this package
 * and its consumers may resolve different zod majors).
 */

import { z } from "zod";

const BOARD_LAYOUTS = ["stack", "grid", "flow", "freeform"] as const;

// ── Size limits: checked before any work (a cell, an upload) is done ────────

/** Longest html a resource or deck slide carries (chars). */
export const BOARD_HTML_MAX_CHARS = 400_000;
/** Longest title / name (chars). */
export const BOARD_TITLE_MAX_CHARS = 500;
/** Largest props / properties object (serialized chars). */
export const BOARD_PROPS_MAX_CHARS = 20_000;
/**
 * The most cells one call may create (html, url, automation, deck slides…).
 * It also bounds the records: a deck slide is two (artboard + cell), so a call
 * stays far under the realtime server's apply cap and a call it would refuse
 * is refused before any cell is made.
 */
export const BOARD_PLACE_MAX_NEW_CELLS = 100;
/** Largest serialized request body the doors take (bytes). */
export const BOARD_PLACE_MAX_BODY_BYTES = 8 * 1024 * 1024;

// ── Image pieces ────────────────────────────────────────────────────────────
// A STORED FILE is placed as the file entity's card (`entityCard`): each
// viewer reads it through their own access, its still drawn by the board's
// one media door; nothing is copied. An inline SVG is tldraw's own `image`
// shape over an `asset` record whose source is a `data:` URL (drawn as an
// `<img>`: no script runs, nothing is fetched).

/** Longest SVG an image piece carries (chars). */
export const BOARD_SVG_MAX_CHARS = 100_000;
/** Most SVG one call copies onto the board (bytes). */
export const BOARD_IMAGE_CALL_MAX_BYTES = 1024 * 1024;
/** The stored-file types an image piece takes (the board's own drop rule). */
export const BOARD_IMAGE_FILE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

/** Props that point at something else: set when a shape is placed, never
 * patched (placing a new shape is the way to point elsewhere). */
export const BOARD_REFERENCE_PROP_KEYS = [
  "entityId",
  "viewId",
  "cellInstanceId",
  "cellKey",
  "cellProps",
  "automationId",
] as const;

const title = z.string().max(BOARD_TITLE_MAX_CHARS);
const html = z.string().max(BOARD_HTML_MAX_CHARS);
const props = z
  .record(z.string(), z.unknown())
  .refine((v) => jsonSize(v) <= BOARD_PROPS_MAX_CHARS, {
    message: `Props must serialize to at most ${BOARD_PROPS_MAX_CHARS} characters.`,
  });

function jsonSize(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return Infinity;
  }
}

/** Longest text a sticky or a text piece carries (chars). */
export const BOARD_TEXT_MAX_CHARS = 5_000;
/** synap-app's sticky hues (`STICKY_PALETTE`): any other breaks its card. */
export const BOARD_STICKY_COLORS = [
  "yellow",
  "pink",
  "blue",
  "green",
  "orange",
  "purple",
] as const;
/** tldraw 2.4.6 `defaultColorNames`. */
export const BOARD_TEXT_COLORS = [
  "black",
  "grey",
  "light-violet",
  "violet",
  "blue",
  "light-blue",
  "yellow",
  "orange",
  "green",
  "light-green",
  "light-red",
  "red",
  "white",
] as const;

/** The most a single call may create, change, arrange or remove (each). */
export const BOARD_PLACE_LIMIT = 50;

const pieceText = z.string().min(1).max(BOARD_TEXT_MAX_CHARS);
/** A name other resources of the same call point at (`ref:<key>`). */
const ref = z.string().min(1).max(100);
/** The section to go into: of the same call (`ref:<key>`) or on the board. */
const parent = z
  .string()
  .max(200)
  .regex(/^(shape|ref):./, "Use ref:<a section> or a section's id (shape:…).");
/**
 * How a piece fits in the board: where it belongs, never where it lies (the
 * door computes every size and position).
 */
const structure = {
  ref: ref.optional(),
  parent: parent.optional(),
  /** The one piece that matters most: larger, and first. */
  main: z.boolean().optional(),
};
/** How many columns a section's pieces take (default: chosen to read well). */
const columns = z.number().int().min(1).max(12);
/** A shape on the board (`shape:…`) or a resource of this call (`ref:<key>`). */
const arrowEnd = z
  .string()
  .max(200)
  .regex(/^(shape|ref):./, "Use a shape id (shape:…) or ref:<key>.");

export const AUTOMATION_EMBED_MODES = [
  "flow",
  "detail",
  "status",
  "trigger",
] as const;
export type AutomationEmbedMode = (typeof AUTOMATION_EMBED_MODES)[number];

/** Where and how to lay the new shapes out (page units). */
export const BoardPlacementOptionsSchema = z.object({
  /** Anchor. Omitted: to the right of what the board already holds. */
  x: z.number().finite().min(-1e7).max(1e7).optional(),
  y: z.number().finite().min(-1e7).max(1e7).optional(),
  /** Size of every placed shape (both or neither; else each kind's default). */
  w: z.number().finite().positive().max(100_000).optional(),
  h: z.number().finite().positive().max(100_000).optional(),
  /** A frame or artboard on the board to place INTO (a shape id from a read). */
  frameId: z.string().min(1).optional(),
  /**
   * A conversation's frame, made when the board has none: the frame
   * `shape:conv-<key>` (title in its name, `meta.channelId` = key). The shapes
   * go inside it; when it exists already it is reused and its
   * `meta.lastActiveAt` is touched. `frameId` wins when both are given.
   */
  frame: z
    .object({
      key: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, - and _ only."),
      title: z.string().max(200).optional(),
    })
    .optional(),
  /**
   * For callers written before structure: `grid` is two columns, `flow` one
   * row; `stack` and `freeform` are laid out like a call that names none.
   */
  layout: z.enum(BOARD_LAYOUTS).optional(),
});
export type BoardPlacementOptions = z.infer<typeof BoardPlacementOptionsSchema>;

const sizeHint = z.object({
  w: z.number().positive().max(100),
  h: z.number().positive().max(100),
});

export const ArtboardDeckSlideSchema = z.object({
  html,
  title: title.optional(),
});

/** The `artboard-deck` resource without its `kind` (the deck verb's input). */
export const ArtboardDeckSchema = z.object({
  preset: z.string().max(64),
  title: title.optional(),
  slides: z.array(ArtboardDeckSlideSchema).min(1).max(50),
});
export type ArtboardDeck = z.infer<typeof ArtboardDeckSchema>;

/** One thing to put on a board. */
export const BoardResourceRefSchema = z.discriminatedUnion("kind", [
  z.object({
    /** A card for a pod entity. */
    kind: z.literal("entity"),
    entityId: z.string().uuid(),
    entityType: z.string().max(100).nullable().optional(),
    profileId: z.string().uuid().nullable().optional(),
    title: title.nullable().optional(),
    properties: props.optional(),
    status: z.string().max(100).optional(),
    updatedAt: z.string().max(100).optional(),
    ...structure,
  }),
  z.object({
    /** A live embed of a saved view (always rendered by id). */
    kind: z.literal("view"),
    viewId: z.string().uuid(),
    viewType: z.string().max(100).nullable().optional(),
    title: title.nullable().optional(),
    ...structure,
  }),
  z.object({
    /** An existing cell instance. */
    kind: z.literal("cellInstance"),
    cellInstanceId: z.string().uuid(),
    cellKey: z.string().max(100).optional(),
    props: props.optional(),
    title: title.nullable().optional(),
    defaultSize: sizeHint.optional(),
    ...structure,
  }),
  z.object({
    /** A new cell of a registered cell type (an instance is created). */
    kind: z.literal("cellDefinition"),
    cellKey: z.string().min(1).max(100),
    props: props.optional(),
    name: title.optional(),
    defaultSize: sizeHint.optional(),
    ...structure,
  }),
  z.object({
    /** HTML, kept as a versioned html-embed cell. */
    kind: z.literal("html"),
    name: title.min(1),
    html,
    ...structure,
  }),
  z.object({
    /** A multi-slide deck or carousel: one artboard per slide. */
    kind: z.literal("artboard-deck"),
    ...ArtboardDeckSchema.shape,
    ...structure,
  }),
  z.object({
    /** An automation, shown as one of its cells. */
    kind: z.literal("automation"),
    automationId: z.string().uuid(),
    mode: z.enum(AUTOMATION_EMBED_MODES),
    title: title.optional(),
    ...structure,
  }),
  z.object({
    /** A web page, embedded (iframe-embed cell). */
    kind: z.literal("url"),
    url: z.string().url().max(2048),
    title: title.optional(),
    ...structure,
  }),
  z.object({
    /**
     * A picture: EITHER a stored file the caller can read (`fileId`: the
     * file entity's id; PNG, JPEG, GIF or WebP), placed as its file card, OR
     * an `svg` (no script, no event handler, no outside reference; at most
     * `BOARD_SVG_MAX_CHARS`), copied onto the board as tldraw's `image`
     * shape. Exactly one of the two.
     */
    kind: z.literal("image"),
    fileId: z.string().uuid().optional(),
    svg: z.string().min(1).max(BOARD_SVG_MAX_CHARS).optional(),
    /** The picture's name (its alt text); default the file's name. */
    title: title.optional(),
    ...structure,
  }),
  z.object({
    /**
     * A card of another board the caller can read (`boardCard` shape: its
     * name and live counts; a double-click opens it). Never its canvas.
     */
    kind: z.literal("board"),
    viewId: z.string().uuid(),
    title: title.optional(),
    ...structure,
  }),
  z.object({
    /**
     * A card of a document the caller can read: a `cell` shape drawn by the
     * `document` cell (`cellProps.documentId`). Its title is the document's.
     */
    kind: z.literal("document"),
    documentId: z.string().uuid(),
    title: title.nullable().optional(),
    ...structure,
  }),
  z.object({
    /** A sticky note, as the board's own sticky tool makes it. */
    kind: z.literal("note"),
    text: pieceText,
    color: z.enum(BOARD_STICKY_COLORS).optional(),
    ...structure,
  }),
  z.object({
    /** Free text (tldraw `text`). */
    kind: z.literal("text"),
    text: pieceText,
    color: z.enum(BOARD_TEXT_COLORS).optional(),
    size: z.enum(["s", "m", "l", "xl"]).optional(),
    ...structure,
  }),
  z.object({
    /** A titled section (tldraw `frame`). */
    kind: z.literal("section"),
    title,
    ref: ref.optional(),
    columns: columns.optional(),
  }),
  z.object({
    /** An arrow bound to two shapes. */
    kind: z.literal("arrow"),
    from: arrowEnd,
    to: arrowEnd,
    label: title.optional(),
  }),
]);
export type BoardResourceRef = z.infer<typeof BoardResourceRefSchema>;

/** The structure a resource carries, whatever its kind (`structureOf`). */
export interface BoardPieceStructure {
  ref?: string;
  parent?: string;
  main?: boolean;
}

/** A resource's structure: what resolving and materializing it must keep. */
export function structureOf(
  r: BoardPieceStructure & { kind: string }
): BoardPieceStructure {
  return {
    ...(r.ref !== undefined ? { ref: r.ref } : {}),
    ...(r.parent !== undefined ? { parent: r.parent } : {}),
    ...(r.main !== undefined ? { main: r.main } : {}),
  };
}

/**
 * A change to a shape already on the board. Fields left out are kept; `props`
 * is merged into the shape's props key by key (its type and id never change).
 */
export const BoardShapeUpdateSchema = z.object({
  shapeId: z.string().startsWith("shape:").max(200),
  x: z.number().finite().min(-1e7).max(1e7).optional(),
  y: z.number().finite().min(-1e7).max(1e7).optional(),
  w: z.number().finite().positive().max(100_000).optional(),
  h: z.number().finite().positive().max(100_000).optional(),
  /**
   * Only props the shape already has, of the type they have (checked on the
   * live board), and never a reference prop (`BOARD_REFERENCE_PROP_KEYS`).
   */
  props: props
    .refine((v) => BOARD_REFERENCE_PROP_KEYS.every((k) => !(k in v)), {
      message: `Props that point at something (${BOARD_REFERENCE_PROP_KEYS.join(", ")}) cannot be changed: place a new shape instead.`,
    })
    .optional(),
});
export type BoardShapeUpdate = z.infer<typeof BoardShapeUpdateSchema>;

/**
 * A change as the door governs, files and applies it: an update, or a piece
 * that changes section. `parentId` (a section or the page) comes only from
 * arranging (`planBoardArrange`), with `x` and `y` from the new parent's
 * corner; a caller's `update` has no such field.
 */
export const BoardShapeChangeSchema = BoardShapeUpdateSchema.extend({
  parentId: z
    .string()
    .max(200)
    .regex(/^(shape|page):./)
    .optional(),
});
export type BoardShapeChange = z.infer<typeof BoardShapeChangeSchema>;

/**
 * One section and the pieces already on the board that go in it, in order.
 * The section and all it holds are laid out again; with no `pieces`, just that.
 */
export const BoardArrangeSchema = z.object({
  /** A section on the board (`shape:…`) or of this call (`ref:<key>`). */
  section: parent,
  pieces: z
    .array(z.string().startsWith("shape:").max(200))
    .max(BOARD_PLACE_LIMIT)
    .optional(),
  columns: columns.optional(),
});
export type BoardArrange = z.infer<typeof BoardArrangeSchema>;

/** Why an image piece was refused for naming no source, or two. */
export const BOARD_IMAGE_ONE_SOURCE_MESSAGE =
  "An image piece names exactly one source: `fileId` (a stored file) or `svg`.";

/**
 * Cells a resource list creates (entity, view, cellInstance, image, document,
 * board, note, text, section and arrow create none).
 */
export function placementCellCount(
  resources: ReadonlyArray<{ kind: string; slides?: unknown[] }>
): number {
  return resources.reduce(
    (n, r) =>
      n +
      (r.kind === "artboard-deck"
        ? (r.slides?.length ?? 0)
        : r.kind === "entity" ||
            r.kind === "view" ||
            r.kind === "cellInstance" ||
            r.kind === "image" ||
            r.kind === "document" ||
            r.kind === "board" ||
            r.kind === "note" ||
            r.kind === "text" ||
            r.kind === "section" ||
            r.kind === "arrow"
          ? 0
          : 1),
    0
  );
}

/**
 * The place door's request. `resources` CREATES shapes (no approval by
 * default: they appear at once, marked pending for the person to keep or
 * reject); `update`, `arrange` and `remove` CHANGE what is already there and go
 * through governance (a proposal by default). At least one of the four.
 */
export const PlaceOnBoardRequestObject = z.object({
  resources: z.array(BoardResourceRefSchema).max(BOARD_PLACE_LIMIT).optional(),
  options: BoardPlacementOptionsSchema.optional(),
  update: z.array(BoardShapeUpdateSchema).max(BOARD_PLACE_LIMIT).optional(),
  arrange: z.array(BoardArrangeSchema).max(BOARD_PLACE_LIMIT).optional(),
  remove: z
    .array(z.string().startsWith("shape:").max(200))
    .max(BOARD_PLACE_LIMIT)
    .optional(),
  /**
   * Retry key. The same key (or, without one, the same request) places the
   * same shape ids, so a retry REPLACES what the first call placed, never
   * duplicates it.
   */
  idempotencyKey: z.string().min(1).max(200).optional(),
  /** The space the caller acts in: must be the board's own space. */
  workspaceId: z.string().uuid().optional(),
  reasoning: z.string().max(2000).optional(),
  sourceMessageId: z.string().max(200).optional(),
});

export const PlaceOnBoardRequestSchema = PlaceOnBoardRequestObject.refine(
  (r) =>
    (r.resources?.length ?? 0) +
      (r.update?.length ?? 0) +
      (r.arrange?.length ?? 0) +
      (r.remove?.length ?? 0) >
    0,
  { message: "Nothing to do: pass resources, update, arrange or remove." }
)
  .refine(
    // The anchor is a point: a lone x or y used to be dropped silently (the
    // placer takes the anchor only when BOTH are given), so the shapes landed
    // somewhere the caller never asked for. No default for the missing axis
    // exists, so the call is refused.
    (r) => (r.options?.x === undefined) === (r.options?.y === undefined),
    {
      path: ["options"],
      message:
        "options.x and options.y go together: the anchor is a point (the top-left corner of the first shape). Send both, or neither to place to the right of what the board holds.",
    }
  )
  .refine(
    (r) =>
      (r.resources ?? []).every(
        (x) =>
          x.kind !== "image" ||
          (x.fileId === undefined) !== (x.svg === undefined)
      ),
    {
      path: ["resources"],
      message: BOARD_IMAGE_ONE_SOURCE_MESSAGE,
    }
  )
  .refine(
    (r) => (r.resources ?? []).filter((x) => "main" in x && x.main).length <= 1,
    { path: ["resources"], message: "Mark at most one piece `main`." }
  )
  .refine(
    (r) =>
      (r.arrange ?? []).reduce((n, a) => n + (a.pieces?.length ?? 0), 0) <=
      BOARD_PLACE_LIMIT,
    {
      path: ["arrange"],
      message: `A call arranges at most ${BOARD_PLACE_LIMIT} pieces. Split it.`,
    }
  )
  .refine(
    (r) => placementCellCount(r.resources ?? []) <= BOARD_PLACE_MAX_NEW_CELLS,
    {
      message: `A call creates at most ${BOARD_PLACE_MAX_NEW_CELLS} cells (html, url, automation, cell and deck-slide resources). Split it.`,
    }
  );
export type PlaceOnBoardRequest = z.infer<typeof PlaceOnBoardRequestSchema>;

/** What one part of a place call did. */
export type BoardPlacePartResult =
  | {
      status: "applied";
      /** Top-level shape ids written (an artboard per deck slide). */
      shapeIds: string[];
      /** Where it was written: the open board, or its saved file. */
      target: "live" | "stored";
      /** Created shapes carry `meta.pending` until the person keeps them. */
      pending?: boolean;
      /**
       * Top-level shape ids NOT written because the board already holds
       * them and the person has kept (or moved) them: a repeat never resets
       * what a person kept.
       */
      skipped?: string[];
    }
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl?: string;
      /** The shape ids the approval will write (create) or touch. */
      shapeIds: string[];
    };

export interface PlaceOnBoardResult {
  viewId: string;
  documentId: string;
  workspaceId: string | null;
  created?: BoardPlacePartResult;
  updated?: BoardPlacePartResult;
  removed?: BoardPlacePartResult;
}

/**
 * Why a place call was refused. A MACHINE code (the doors map it to an HTTP
 * status); a refused call wrote nothing. Never "empty".
 */
export const BOARD_PLACE_FAILURES = {
  /** No such board, or the caller may not see it (no existence oracle). */
  not_found: 404,
  /** The view is not a whiteboard. */
  not_a_board: 400,
  /** The board has no content document. */
  not_initialized: 409,
  /** The caller may read the board but not change it. */
  read_only: 403,
  /** The board lives in another space than the one the caller acts in. */
  wrong_workspace: 404,
  /** The request is malformed (bad frame, unknown shape, …). */
  bad_request: 400,
  /** `frameId` names no frame or artboard on the board. */
  frame_not_found: 400,
  /** An `update`/`remove` names a shape the board does not hold. */
  shape_not_found: 400,
  /**
   * The call changed only the agent's own pending pieces when it was checked,
   * and no longer did when it was written (the person kept one meanwhile).
   */
  not_own_pending: 409,
  /**
   * An entity, view, cell or automation the call names does not exist, is not
   * readable by the person, or is not in the board's space.
   */
  reference_not_found: 400,
  /** Governance said never. */
  denied: 403,
  /** The open board failed to load its saved content: it takes no write. */
  load_failed: 409,
  /** The realtime server or storage did not answer. */
  unavailable: 503,
  /**
   * The write took too long: it MAY have landed. Retry is safe (the same
   * records replace themselves, a kept shape is never reset).
   */
  timeout: 504,
  /** The board's content could not be read or decoded. */
  unreadable: 502,
  /** The write was applied in memory but could not be saved. */
  save_failed: 503,
  /** A cell the placement needs could not be created. */
  materialize_failed: 502,
  /**
   * A url embed that is not a website (`classifyEmbedUrl`,
   * `@synap-core/types/embed-url`): not https, a stored file, the pod itself.
   */
  embed_refused: 400,
  /**
   * An image piece the board cannot take: an SVG with a script, an event
   * handler or an outside reference, or too much SVG in one call; a stored
   * file that is not a PNG, JPEG, GIF or WebP, or is in the trash.
   */
  image_refused: 400,
} as const;
export type BoardPlaceFailure = keyof typeof BOARD_PLACE_FAILURES;
