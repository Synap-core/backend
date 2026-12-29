/**
 * The tldraw 2.4.6 records a placement writes, built OUTSIDE the editor.
 *
 * ONE pure builder for every writer that is not a live editor (the backend
 * place door today; the browser placer can move onto it later): the same
 * sizes, layouts, artboard deck and frame reparenting as synap-app
 * `whiteboard/placement/placeResourcesOnWhiteboard.ts`, written as the records
 * tldraw itself would store.
 *
 * WHY THE ENVELOPE MATTERS. A record in the board's Y.Map is `store.put` by
 * every client as it arrives. tldraw validates the envelope of every shape
 * (`createShapeValidator`: id `shape:…`, typeName, x, y, rotation, a valid
 * fractional `index`, a `page:`/`shape:` parentId, isLocked, opacity in 0..1,
 * props and meta as JSON). Synap's own shapes declare no prop validators
 * (props are any JSON), so their props must match what their ShapeUtil
 * renders: the defaults below are copied from each `getDefaultProps`. JSON
 * means no `undefined` anywhere.
 *
 * PERSISTED NAMES ARE FROZEN. Shape types, the meta keys and the id prefix are
 * stored in boards; renaming any of them orphans every board that holds it.
 */

import { indexAbove, isValidIndexKey } from "./fractional-index.js";
import { BOARD_SPACING } from "./spacing.js";
import type {
  AutomationEmbedMode,
  BoardPlacementOptions,
  BoardResourceRef,
} from "./resources.js";

// ── Frozen persisted names ───────────────────────────────────────────────────

/** Synap's shape types as stored in boards. FROZEN. */
export const BOARD_SHAPE_TYPES = {
  entityCard: "entityCard",
  view: "view",
  cell: "cell",
  sticky: "sticky",
  artboard: "artboard",
  /** Another board's card (synap-app `BoardCardShapeUtil`). */
  boardCard: "boardCard",
  /** Legacy Synap frame (tldraw's native section is `frame`). */
  synapFrame: "synap-frame",
} as const;

/** Shape `meta` keys the place door writes. FROZEN. */
export const BOARD_PLACEMENT_META_KEYS = {
  /** `true` while an agent's shape waits for the person to keep it. */
  pending: "pending",
  /** Who placed it: `BoardPlacedBy`. */
  placedBy: "placedBy",
  /** ISO time it was placed. */
  placedAt: "placedAt",
  /** synap-app's "fit me to my media once" flag on a default-size card. */
  fitToMedia: "fitToMedia",
} as const;

/** Shape `meta` keys of a conversation frame (the chat app's own). FROZEN. */
export const BOARD_CONVERSATION_FRAME_META_KEYS = {
  channelId: "channelId",
  lastActiveAt: "lastActiveAt",
} as const;

/** The id of a conversation's frame (`options.frame.key` = the channel id). FROZEN. */
export function boardFrameShapeId(key: string): string {
  return `shape:conv-${key}`;
}

/** Prefix of every shape id the place door makes. FROZEN. */
export const PLACED_SHAPE_ID_PREFIX = "shape:synap-placed-";

/** The realtime room of a board document. FROZEN. */
export function boardRoomId(documentId: string): string {
  return `whiteboard-${documentId}`;
}

/** The Y.Map that holds a board's tldraw records. FROZEN. */
export function boardStoreMapName(documentId: string): string {
  return `tl_map_${documentId}`;
}

/** `meta.placedBy`. */
export interface BoardPlacedBy {
  /** The person the placement was made for. */
  userId: string;
  /** The agent that placed it, when an agent did. */
  agentUserId?: string;
  /** The proposal it was approved through, when one was filed. */
  proposalId?: string;
}

// ── What the builder places ──────────────────────────────────────────────────

/**
 * A resource with everything it needs on the board. The door turns `html`,
 * `url`, `automation`, `cellDefinition` and `artboard-deck` resources into
 * cell instances first (as the browser placer does), so only these remain.
 */
export type PlaceableBoardResource =
  | {
      kind: "entity";
      entityId: string;
      entityType?: string | null;
      profileId?: string | null;
      title?: string | null;
      properties?: Record<string, unknown>;
      status?: string;
      updatedAt?: string;
    }
  | {
      kind: "view";
      viewId: string;
      viewType?: string | null;
      title?: string | null;
    }
  | {
      kind: "cellInstance";
      cellInstanceId: string;
      cellKey?: string;
      props?: Record<string, unknown>;
      title?: string | null;
      defaultSize?: { w: number; h: number };
    }
  | {
      kind: "artboard-deck-materialized";
      preset: string;
      title?: string;
      slides: Array<{
        cellInstanceId: string;
        /** The slide's page, written on its cell shape. */
        sourceDocumentId?: string;
        title?: string;
      }>;
    }
  | {
      /**
       * An inline SVG, checked by the door: written as tldraw's `image`
       * shape and an `asset` record holding it as a `data:` URL. (A stored
       * file's image is placed as its `entity` card.)
       */
      kind: "image";
      /** `data:<mimeType>;base64,…` */
      src: string;
      mimeType: string;
      /** Intrinsic size in pixels. */
      w: number;
      h: number;
      name: string;
      /** Bytes of the picture. */
      fileSize: number;
    }
  | {
      /** Another board's card: a `boardCard` shape. */
      kind: "board";
      viewId: string;
      title?: string | null;
    }
  | {
      /** A document card: a `cell` shape drawn by the `document` cell. */
      kind: "document";
      documentId: string;
      title?: string | null;
    }
  /** Board content with no pod object behind it: placed as asked. */
  | Extract<BoardResourceRef, { kind: "note" | "text" | "section" | "arrow" }>;

/** The cell each automation mode is shown as (synap-app AUTOMATION_CELL_BY_MODE). */
export const AUTOMATION_CELL_BY_MODE: Record<
  AutomationEmbedMode,
  { cellKey: string; title: string; defaultSize: { w: number; h: number } }
> = {
  flow: {
    cellKey: "automation-flow",
    title: "Automation flow",
    defaultSize: { w: 5, h: 4 },
  },
  detail: {
    cellKey: "automation-detail",
    title: "Automation detail",
    defaultSize: { w: 4, h: 4 },
  },
  status: {
    cellKey: "automation-status",
    title: "Automation status",
    defaultSize: { w: 3, h: 2 },
  },
  trigger: {
    cellKey: "trigger-button",
    title: "Automation trigger",
    defaultSize: { w: 2, h: 2 },
  },
};

/**
 * The cell a document piece is drawn by (synap-app `registerCoreCells`, key
 * "document": it reads `cellProps.documentId`). Placed inline: no cell row.
 */
export const DOCUMENT_CELL_KEY = "document";
/** Grid size of a document card. */
export const DOCUMENT_CELL_GRID_SIZE = { w: 6, h: 5 } as const;
/** A board card's size (synap-app `BOARD_CARD_SIZE`). */
export const BOARD_CARD_SIZE = { w: 280, h: 120 } as const;
/** A sticky's size (synap-app's sticky tool). */
export const BOARD_STICKY_SIZE = { w: 240, h: 160 } as const;
/** A text piece's default wrap width. */
export const BOARD_TEXT_WIDTH = 320;
/** An empty section's default size; one with children is fitted to them. */
export const BOARD_SECTION_SIZE = { w: 560, h: 360 } as const;
/** tldraw 2.4.6 `FONT_SIZES` (line height 1.35). */
const TEXT_FONT_SIZES: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 };
/** Prefix of every binding id the place door makes. FROZEN. */
export const PLACED_BINDING_ID_PREFIX = "binding:synap-placed-";
/** Longest side an image piece is drawn at by default (the board's drop rule). */
export const BOARD_IMAGE_DISPLAY_MAX_SIDE = 640;
/** Prefix of every asset id the place door makes. FROZEN. */
export const PLACED_ASSET_ID_PREFIX = "asset:synap-placed-";

/** The cell a materialized html / url resource becomes. */
export const HTML_CELL_KEY = "html-embed";
export const URL_CELL_KEY = "iframe-embed";
/** Grid size of an html / url cell (synap-app `defaultSize: { w: 6, h: 4 }`). */
export const EMBED_CELL_GRID_SIZE = { w: 6, h: 4 } as const;
/** The cells a board shows as a preview card (synap-app `isEmbedPieceKey`). */
const PAGE_CELL_KEYS: ReadonlySet<string> = new Set([
  HTML_CELL_KEY,
  URL_CELL_KEY,
]);

// ── Artboard presets (synap-app `artboards/model.ts`) ────────────────────────

export const ARTBOARD_PRESET_SIZES: Record<
  string,
  { label: string; outputWidth: number; outputHeight: number }
> = {
  "slide-16-9": { label: "Slide", outputWidth: 1920, outputHeight: 1080 },
  "slide-4-3": { label: "Slide 4:3", outputWidth: 1024, outputHeight: 768 },
  "a4-portrait": {
    label: "A4 Portrait",
    outputWidth: 2480,
    outputHeight: 3508,
  },
  letter: { label: "Letter", outputWidth: 2550, outputHeight: 3300 },
  "social-square": {
    label: "Social Square",
    outputWidth: 1080,
    outputHeight: 1080,
  },
  story: { label: "Story / Reel", outputWidth: 1080, outputHeight: 1920 },
  "linkedin-carousel": {
    label: "LinkedIn Carousel",
    outputWidth: 1080,
    outputHeight: 1350,
  },
  "web-hero": { label: "Web Hero", outputWidth: 1600, outputHeight: 900 },
};
const DEFAULT_ARTBOARD_PRESET = "slide-16-9";

function artboardDisplaySize(outputWidth: number, outputHeight: number) {
  const safeW = Math.max(1, outputWidth);
  const safeH = Math.max(1, outputHeight);
  const ratio = safeW / safeH;
  if (ratio >= 1) return { w: 640, h: Math.round(640 / ratio) };
  return { w: Math.round(640 * ratio), h: 640 };
}

/** synap-app `createArtboardProps` (background "paper"). */
export function artboardProps(input: {
  presetId: string;
  pageIndex: number;
  title?: string;
}): Record<string, unknown> {
  // An unknown preset (and "custom") is sized as the default one
  // (`getArtboardPreset`); the id is kept as given, as the browser does.
  const preset =
    ARTBOARD_PRESET_SIZES[input.presetId] ??
    ARTBOARD_PRESET_SIZES[DEFAULT_ARTBOARD_PRESET];
  const size = artboardDisplaySize(preset.outputWidth, preset.outputHeight);
  return {
    w: size.w,
    h: size.h,
    title:
      input.title ??
      (input.presetId === "custom"
        ? `Custom artboard ${input.pageIndex}`
        : `${preset.label} ${input.pageIndex}`),
    presetId: input.presetId,
    outputWidth: preset.outputWidth,
    outputHeight: preset.outputHeight,
    pageIndex: input.pageIndex,
    background: "paper",
    showSafeArea: true,
    safeInset: Math.max(18, Math.round(Math.min(size.w, size.h) * 0.07)),
    showBleed: false,
    bleed: 18,
  };
}

// ── Sizes and layout (synap-app placeResourcesOnWhiteboard) ──────────────────

const ENTITY_CARD_SIZE = { w: 240, h: 160 };
const DEFAULT_VIEW_SIZE = { w: 600, h: 400 };
const DEFAULT_CELL_SIZE = { w: 360, h: 240 };
/** Space between a conversation frame's edge and its shapes. */
const FRAME_PADDING = 24;
const MIN_FRAME_SIZE = { w: 320, h: 200 };

function cellPixels(defaultSize?: { w: number; h: number }) {
  if (!defaultSize) return DEFAULT_CELL_SIZE;
  return {
    w: Math.max(defaultSize.w * 60, 240),
    h: Math.max(defaultSize.h * 60, 160),
  };
}

function sizeFor(
  resource: PlaceableBoardResource,
  options: BoardPlacementOptions
): { w: number; h: number } {
  if (options.w && options.h) return { w: options.w, h: options.h };
  if (resource.kind === "entity") return ENTITY_CARD_SIZE;
  if (resource.kind === "view") return DEFAULT_VIEW_SIZE;
  if (resource.kind === "cellInstance") return cellPixels(resource.defaultSize);
  if (resource.kind === "document") return cellPixels(DOCUMENT_CELL_GRID_SIZE);
  if (resource.kind === "board") return BOARD_CARD_SIZE;
  if (resource.kind === "image") return imageDisplaySize(resource);
  if (resource.kind === "note") return BOARD_STICKY_SIZE;
  if (resource.kind === "section") return BOARD_SECTION_SIZE;
  if (resource.kind === "text") {
    const w = options.w ?? BOARD_TEXT_WIDTH;
    return { w, h: boardTextHeight(resource.text, w, resource.size) };
  }
  return DEFAULT_CELL_SIZE;
}

/**
 * A text shape stores no height (tldraw measures it in the browser): estimated
 * here so layout and sections leave room for it.
 */
export function boardTextHeight(
  text: string,
  wrapAt: number,
  size: unknown
): number {
  const font = TEXT_FONT_SIZES[String(size)] ?? TEXT_FONT_SIZES.m;
  const perLine = Math.max(1, Math.floor(wrapAt / (font * 0.55)));
  const lines = text
    .split("\n")
    .reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  return Math.ceil(lines * font * 1.35);
}

/** The room a shape takes, from what its record holds. */
function extentOf(type: unknown, props: unknown): { w: number; h: number } {
  const p = isRec(props) ? props : {};
  const w = num(p.w) ?? 0;
  if (type === "text" && typeof p.text === "string") {
    const wrapAt = p.autoSize === true ? Infinity : w;
    return { w, h: boardTextHeight(p.text, wrapAt, p.size) };
  }
  return { w, h: num(p.h) ?? 0 };
}

/** An image's drawn size: its own, its longest side brought to at most 640. */
export function imageDisplaySize(image: { w: number; h: number }): {
  w: number;
  h: number;
} {
  const w = Math.max(1, image.w);
  const h = Math.max(1, image.h);
  const scale = Math.min(1, BOARD_IMAGE_DISPLAY_MAX_SIDE / Math.max(w, h));
  return {
    w: Math.max(1, Math.round(w * scale)),
    h: Math.max(1, Math.round(h * scale)),
  };
}

/**
 * The gap between the pieces of one call: wider when an arrow of the call joins
 * two of them, wide enough for its label on one line.
 */
function pieceGap(resources: BuildPlacementInput["resources"]): number {
  let gap: number = BOARD_SPACING.insideGroup;
  for (const r of resources) {
    if (r.kind !== "arrow") continue;
    if (!r.from.startsWith("ref:") || !r.to.startsWith("ref:")) continue;
    // About 12 page units per letter of an `m` label, plus the visible line.
    const need = r.label
      ? Math.min(
          400,
          Math.max(160, r.label.length * 12 + BOARD_SPACING.alongArrow)
        )
      : BOARD_SPACING.alongArrow;
    gap = Math.max(gap, need);
  }
  return gap;
}

function positionFor(
  index: number,
  size: { w: number; h: number },
  anchor: { x: number; y: number },
  layout: BoardPlacementOptions["layout"],
  gap: number
) {
  if (layout === "grid") {
    return {
      x: anchor.x + (index % 2) * (size.w + gap) - size.w / 2,
      y: anchor.y + Math.floor(index / 2) * (size.h + gap) - size.h / 2,
    };
  }
  if (layout === "flow") {
    return {
      x: anchor.x + index * (size.w + gap) - size.w / 2,
      y: anchor.y - size.h / 2,
    };
  }
  if (layout === "freeform") {
    return { x: anchor.x - size.w / 2, y: anchor.y - size.h / 2 };
  }
  return {
    x: anchor.x + index * 24 - size.w / 2,
    y: anchor.y + index * 24 - size.h / 2,
  };
}

// ── Reading the board the placement lands on ────────────────────────────────

/** A tldraw record as stored: an object with at least an id. */
export type BoardRecord = { id: string; typeName: string } & Record<
  string,
  unknown
>;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** What the builder needs to know about the board it writes into. */
export interface BoardPlacementContext {
  /** The page new top-level shapes go on. */
  pageId: string;
  /** No page record exists yet: the builder writes one. */
  needsPage: boolean;
  /** The highest sibling index under each parent (page or shape id). */
  topIndexByParent: Record<string, string>;
  /** The highest artboard `pageIndex` on the board (0 = none). */
  maxArtboardPageIndex: number;
  /** Page-space position of every shape (for frame reparenting). */
  pagePosition: Record<string, { x: number; y: number }>;
  /** Shape type by id. */
  shapeType: Record<string, string>;
  /** Size (`props.w` / `props.h`, 0 when absent) of every shape. */
  shapeSize: Record<string, { w: number; h: number }>;
  /** The parent (page or shape id) of every shape. */
  parentOf: Record<string, string>;
  /** Page-space bounds of what the page holds; null when empty. */
  bounds: { x: number; y: number; w: number; h: number } | null;
}

/** The default page id tldraw creates (`PageRecordType.createId("page")`). */
export const DEFAULT_PAGE_ID = "page:page";

/**
 * Read a board's records (the map's JSON: id → record) into what the builder
 * needs. Tolerant: a record that is not a well-formed shape is skipped.
 */
export function boardPlacementContext(
  records: Record<string, unknown>
): BoardPlacementContext {
  const shapes = new Map<string, Rec>();
  const pages: Array<{ id: string; index: string }> = [];
  for (const [key, value] of Object.entries(records)) {
    if (!isRec(value)) continue;
    const id = typeof value.id === "string" ? value.id : key;
    if (value.typeName === "page") {
      pages.push({
        id,
        index: typeof value.index === "string" ? value.index : "a0",
      });
    } else if (value.typeName === "shape") {
      shapes.set(id, value);
    }
  }
  pages.sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
  const pageId = pages[0]?.id ?? DEFAULT_PAGE_ID;

  const topIndexByParent: Record<string, string> = {};
  const shapeType: Record<string, string> = {};
  const shapeSize: Record<string, { w: number; h: number }> = {};
  const parentOf: Record<string, string> = {};
  let maxArtboardPageIndex = 0;
  for (const [id, s] of shapes) {
    shapeType[id] = typeof s.type === "string" ? s.type : "";
    shapeSize[id] = extentOf(s.type, s.props);
    const parent = typeof s.parentId === "string" ? s.parentId : null;
    if (parent) parentOf[id] = parent;
    if (parent && isValidIndexKey(s.index)) {
      const top = topIndexByParent[parent];
      if (top === undefined || s.index > top)
        topIndexByParent[parent] = s.index;
    }
    if (s.type === BOARD_SHAPE_TYPES.artboard && isRec(s.props)) {
      const p = num(s.props.pageIndex);
      if (p !== undefined && p > maxArtboardPageIndex) maxArtboardPageIndex = p;
    }
  }

  // Page-space positions: a child's x/y are relative to its parent shape
  // (rotation ignored: placement never rotates and frames rarely are).
  const pagePosition: Record<string, { x: number; y: number }> = {};
  const resolve = (id: string, depth: number): { x: number; y: number } => {
    const cached = pagePosition[id];
    if (cached) return cached;
    const s = shapes.get(id);
    if (!s || depth > 64) return { x: 0, y: 0 };
    const own = { x: num(s.x) ?? 0, y: num(s.y) ?? 0 };
    const parent = typeof s.parentId === "string" ? s.parentId : "";
    const base = shapes.has(parent)
      ? resolve(parent, depth + 1)
      : { x: 0, y: 0 };
    const at = { x: base.x + own.x, y: base.y + own.y };
    pagePosition[id] = at;
    return at;
  };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [id, s] of shapes) {
    const at = resolve(id, 0);
    const { w, h } = extentOf(s.type, s.props);
    minX = Math.min(minX, at.x);
    minY = Math.min(minY, at.y);
    maxX = Math.max(maxX, at.x + w);
    maxY = Math.max(maxY, at.y + h);
  }
  return {
    pageId,
    needsPage: pages.length === 0,
    topIndexByParent,
    maxArtboardPageIndex,
    pagePosition,
    shapeType,
    shapeSize,
    parentOf,
    bounds:
      shapes.size > 0
        ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
        : null,
  };
}

// ── Deterministic ids ────────────────────────────────────────────────────────

/** FNV-1a, two independent 32-bit lanes: a stable, dependency-free digest. */
export function stableDigest(input: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b = (b ^ (b >>> 15)) >>> 0;
  }
  return a.toString(36).padStart(7, "0") + b.toString(36).padStart(7, "0");
}

/**
 * The id of a placed shape: fixed by the placement key, the resource's index
 * in the call and its part (a deck slide's artboard or its cell). The same
 * call retried writes the same ids, so it REPLACES, never duplicates.
 */
export function placedShapeId(
  placementKey: string,
  resourceIndex: number,
  part: string = "main"
): string {
  return `${PLACED_SHAPE_ID_PREFIX}${stableDigest(placementKey)}-${resourceIndex}-${part}`;
}

/** The id of a placed image's asset record (same key as its shape). */
export function placedAssetId(
  placementKey: string,
  resourceIndex: number
): string {
  return `${PLACED_ASSET_ID_PREFIX}${stableDigest(placementKey)}-${resourceIndex}`;
}

// ── The builder ──────────────────────────────────────────────────────────────

export class BoardBuildError extends Error {
  constructor(
    readonly reason: "frame_not_found" | "shape_not_found" | "bad_request",
    message: string
  ) {
    super(message);
    this.name = "BoardBuildError";
  }
}

/**
 * Refuse a call whose links do not resolve: a `ref` used twice, a `parent`
 * that names no section of the call, an arrow end that is neither a shape the
 * board holds nor a `ref` of the call (or is itself an arrow: tldraw binds no
 * arrow to an arrow). `shapeType` is the board's (`boardPlacementContext`).
 */
export function assertBoardLinks(
  resources: ReadonlyArray<BoardResourceRef | PlaceableBoardResource>,
  shapeType: Record<string, string>
): void {
  const refs = new Map<string, string>();
  for (const r of resources) {
    if (!("ref" in r) || r.ref === undefined) continue;
    if (refs.has(r.ref)) {
      throw new BoardBuildError(
        "bad_request",
        `ref "${r.ref}" is used twice in this call. Nothing was placed.`
      );
    }
    refs.set(r.ref, r.kind);
  }
  resources.forEach((r, i) => {
    if (
      "parent" in r &&
      r.parent !== undefined &&
      refs.get(r.parent.slice("ref:".length)) !== "section"
    ) {
      throw new BoardBuildError(
        "bad_request",
        `resources[${i}]: parent ${r.parent} names no section of this call. Nothing was placed.`
      );
    }
    if (r.kind !== "arrow") return;
    if (r.from === r.to) {
      throw new BoardBuildError(
        "bad_request",
        `resources[${i}]: an arrow needs two different ends; from and to are both ${r.from}. Nothing was placed.`
      );
    }
    for (const end of [r.from, r.to]) {
      if (end.startsWith("ref:")) {
        if (refs.has(end.slice("ref:".length))) continue;
      } else if (shapeType[end] === "arrow") {
        throw new BoardBuildError(
          "bad_request",
          `resources[${i}]: ${end} is an arrow; an arrow cannot point at one. Nothing was placed.`
        );
      } else if (shapeType[end] !== undefined) continue;
      throw new BoardBuildError(
        "shape_not_found",
        `The board holds no shape ${end} and no resource of this call has that ref (read the board for its shape ids). Nothing was placed.`
      );
    }
  });
}

export interface BuildPlacementInput {
  resources: PlaceableBoardResource[];
  options?: BoardPlacementOptions;
  /** Fixes the ids (`placedShapeId`). */
  placementKey: string;
  context: BoardPlacementContext;
  placedBy: BoardPlacedBy;
  /** ISO time. */
  placedAt: string;
  /** Mark the shapes pending (an agent placed them; the person keeps them). */
  pending: boolean;
}

export interface BuiltPlacement {
  /** Every record to write (a page when the board has none, then shapes). */
  records: BoardRecord[];
  /** The top-level shape of each resource (an artboard per deck slide). */
  shapeIds: string[];
  /**
   * Changes to shapes the board already holds, to apply with the records:
   * `meta.lastActiveAt` of a reused conversation frame, and `w` / `h` of a
   * section the placement went into when it had to grow to hold it. At most
   * one entry per shape.
   */
  touch: BoardPlacementTouch[];
}

/** One change to a shape the board holds (a `BoardShapePatch`). */
export interface BoardPlacementTouch {
  shapeId: string;
  meta?: Record<string, unknown>;
  w?: number;
  h?: number;
}

/** Drop `undefined` (tldraw props are JSON; `undefined` fails validation). */
function json<T extends Rec>(record: T): T {
  return Object.fromEntries(
    Object.entries(record).filter(([, v]) => v !== undefined)
  ) as T;
}

/** What a cell shape carries beside its instance: its page's id, when it has one. */
function cellReference(sourceDocumentId: unknown, previewId?: unknown): string {
  return JSON.stringify(
    typeof sourceDocumentId === "string" && sourceDocumentId
      ? {
          sourceDocumentId,
          // The page had a picture when it was placed (optional).
          ...(typeof previewId === "string" && previewId ? { previewId } : {}),
        }
      : {}
  );
}

/** Grow a new frame to hold its direct children, with padding. */
function fitFrameToChildren(frame: BoardRecord, records: BoardRecord[]): void {
  let w = 0;
  let h = 0;
  for (const r of records) {
    if (r.typeName !== "shape" || r.parentId !== frame.id) continue;
    const size = extentOf(r.type, r.props);
    w = Math.max(w, (num(r.x) ?? 0) + size.w);
    h = Math.max(h, (num(r.y) ?? 0) + size.h);
  }
  const props = frame.props as Rec;
  props.w = Math.max(MIN_FRAME_SIZE.w, w + FRAME_PADDING);
  props.h = Math.max(MIN_FRAME_SIZE.h, h + FRAME_PADDING);
}

/** Shape types that are sections: they grow to hold what is placed in them. */
const SECTION_TYPES: ReadonlySet<string> = new Set([
  "frame",
  BOARD_SHAPE_TYPES.synapFrame,
]);

/**
 * The lowest edge (relative to the section) of what a section the board
 * holds already contains, leaving out the shapes this same call placed
 * before (a retry replaces them in place). Null when it holds nothing else.
 */
function sectionContentBottom(
  ctx: BoardPlacementContext,
  sectionId: string,
  ownPrefix: string
): number | null {
  const at = ctx.pagePosition[sectionId] ?? { x: 0, y: 0 };
  let bottom: number | null = null;
  for (const [id, parent] of Object.entries(ctx.parentOf)) {
    if (parent !== sectionId || id.startsWith(ownPrefix)) continue;
    const pos = ctx.pagePosition[id];
    if (!pos) continue;
    const y = pos.y - at.y + (ctx.shapeSize[id]?.h ?? 0);
    bottom = bottom === null ? y : Math.max(bottom, y);
  }
  return bottom;
}

/**
 * The size a section the board holds must take to hold its children (the
 * ones it keeps and the ones placed now), never smaller than it is.
 */
function grownSectionSize(
  ctx: BoardPlacementContext,
  sectionId: string,
  ownPrefix: string,
  placed: BoardRecord[]
): { w: number; h: number } | null {
  const at = ctx.pagePosition[sectionId] ?? { x: 0, y: 0 };
  const current = ctx.shapeSize[sectionId] ?? { w: 0, h: 0 };
  let w = 0;
  let h = 0;
  for (const [id, parent] of Object.entries(ctx.parentOf)) {
    if (parent !== sectionId || id.startsWith(ownPrefix)) continue;
    const pos = ctx.pagePosition[id];
    if (!pos) continue;
    const size = ctx.shapeSize[id] ?? { w: 0, h: 0 };
    w = Math.max(w, pos.x - at.x + size.w);
    h = Math.max(h, pos.y - at.y + size.h);
  }
  for (const r of placed) {
    if (r.typeName !== "shape" || r.parentId !== sectionId) continue;
    const size = extentOf(r.type, r.props);
    w = Math.max(w, (num(r.x) ?? 0) + size.w);
    h = Math.max(h, (num(r.y) ?? 0) + size.h);
  }
  const need = { w: w + FRAME_PADDING, h: h + FRAME_PADDING };
  if (need.w <= current.w && need.h <= current.h) return null;
  return { w: Math.max(current.w, need.w), h: Math.max(current.h, need.h) };
}

/** Move the top-level shapes so their bounding box is centred on (0, 0). */
function centreOnOrigin(records: BoardRecord[], pageId: string): void {
  const top = records.filter(
    (r) => r.typeName === "shape" && r.parentId === pageId
  );
  if (top.length === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of top) {
    const size = extentOf(r.type, r.props);
    const x = num(r.x) ?? 0;
    const y = num(r.y) ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + size.w);
    maxY = Math.max(maxY, y + size.h);
  }
  const dx = (minX + maxX) / 2;
  const dy = (minY + maxY) / 2;
  for (const r of top) {
    r.x = (num(r.x) ?? 0) - dx;
    r.y = (num(r.y) ?? 0) - dy;
  }
}

/**
 * Build the records of a placement against the board as it is now.
 *
 * Where new shapes go, when the caller gives no point (`options.x`/`y`):
 *  - an EMPTY board: centred on (0, 0), where a board opens;
 *  - into a section the board holds (`options.frameId`, or the frame
 *    `options.frame` names): the next free spot inside it, below what it
 *    holds, and the section grows to fit (an artboard keeps its size);
 *  - otherwise: to the right of what the page holds.
 * A second placement never overlaps the first. A retry (same placement key)
 * replaces its own shapes where they were.
 */
export function buildPlacementRecords(
  input: BuildPlacementInput
): BuiltPlacement {
  const options = input.options ?? {};
  const ctx = input.context;
  assertBoardLinks(input.resources, ctx.shapeType);
  const records: BoardRecord[] = [];
  // The top-level shape(s) of each resource, by its index in the call.
  const idsByResource: string[][] = input.resources.map(() => []);

  // Which resources go into a section of this call, and which are laid out on
  // their own (not those, and not arrows: they follow their ends).
  const refIndex = new Map<string, number>();
  input.resources.forEach((r, i) => {
    if ("ref" in r && r.ref !== undefined) refIndex.set(r.ref, i);
  });
  const childrenOf = new Map<number, number[]>();
  const loose: number[] = [];
  input.resources.forEach((r, i) => {
    if (r.kind === "arrow") return;
    if ("parent" in r && r.parent !== undefined) {
      const section = refIndex.get(r.parent.slice("ref:".length)) as number;
      childrenOf.set(section, [...(childrenOf.get(section) ?? []), i]);
    } else {
      loose.push(i);
    }
  });
  const sizes = input.resources.map((r) => sizeFor(r, options));
  const gap = pieceGap(input.resources);
  // A section's children in a two-column grid (one row for `flow`); the
  // section takes the size that holds them.
  const childAt: Record<number, { x: number; y: number }> = {};
  for (const [section, kids] of childrenOf) {
    const cols =
      options.layout === "flow" ? kids.length : Math.min(2, kids.length);
    const rows = Math.ceil(kids.length / cols);
    const w = Math.max(...kids.map((k) => sizes[k].w));
    const h = Math.max(...kids.map((k) => sizes[k].h));
    kids.forEach((k, n) => {
      childAt[k] = {
        x: FRAME_PADDING + (n % cols) * (w + gap),
        y: FRAME_PADDING + Math.floor(n / cols) * (h + gap),
      };
    });
    const need = {
      w: FRAME_PADDING * 2 + cols * w + (cols - 1) * gap,
      h: FRAME_PADDING * 2 + rows * h + (rows - 1) * gap,
    };
    const asked = options.w && options.h ? sizes[section] : MIN_FRAME_SIZE;
    sizes[section] = {
      w: Math.max(asked.w, need.w),
      h: Math.max(asked.h, need.h),
    };
  }

  // `options.frame` names a conversation's frame: reused when the board holds
  // it, made when it does not. `options.frameId` wins when both are given.
  const convFrameId = options.frame
    ? boardFrameShapeId(options.frame.key)
    : undefined;
  const convFrameExists =
    convFrameId !== undefined && ctx.pagePosition[convFrameId] !== undefined;
  const frameId =
    options.frameId ?? (convFrameExists ? convFrameId : undefined);
  const newFrameId =
    options.frameId === undefined && !convFrameExists ? convFrameId : undefined;
  if (frameId !== undefined && ctx.pagePosition[frameId] === undefined) {
    throw new BoardBuildError(
      "frame_not_found",
      `frameId ${frameId} names no shape on this board (read the board for its frame ids).`
    );
  }
  const touch: BuiltPlacement["touch"] = [];
  if (convFrameExists && frameId === convFrameId && convFrameId) {
    touch.push({
      shapeId: convFrameId,
      meta: {
        [BOARD_CONVERSATION_FRAME_META_KEYS.lastActiveAt]: input.placedAt,
      },
    });
  }
  // A frame made now is a child of the page; its shapes are its children.
  let parentId = frameId ?? ctx.pageId;
  let origin = frameId ? ctx.pagePosition[frameId] : { x: 0, y: 0 };

  if (ctx.needsPage && !frameId) {
    records.push({
      id: ctx.pageId,
      typeName: "page",
      name: "Page 1",
      index: "a1",
      meta: {},
    });
  }

  const tops: Record<string, string> = {};
  const nextIndexIn = (parent: string) =>
    (tops[parent] = indexAbove(tops[parent] ?? ctx.topIndexByParent[parent]));

  const baseMeta = (): Rec => ({
    [BOARD_PLACEMENT_META_KEYS.placedBy]: json({ ...input.placedBy }),
    [BOARD_PLACEMENT_META_KEYS.placedAt]: input.placedAt,
    ...(input.pending ? { [BOARD_PLACEMENT_META_KEYS.pending]: true } : {}),
  });

  const shape = (
    id: string,
    type: string,
    pageX: number,
    pageY: number,
    props: Rec,
    meta: Rec,
    parent: string = parentId,
    index: string = nextIndexIn(parent)
  ): BoardRecord => ({
    id,
    typeName: "shape",
    type,
    x: parent === parentId ? pageX - origin.x : pageX,
    y: parent === parentId ? pageY - origin.y : pageY,
    rotation: 0,
    index,
    parentId: parent,
    isLocked: false,
    opacity: 1,
    props: json(props),
    meta,
  });

  // This call's own shape ids (a retry replaces them where they were).
  const ownPrefix = `${PLACED_SHAPE_ID_PREFIX}${stableDigest(input.placementKey)}-`;

  // Anchor: the caller's point; else the next free spot inside the section;
  // else to the right of what the page holds; else (an empty board) the
  // origin, the group is centred on it below.
  const firstSize = loose.length > 0 ? sizes[loose[0]] : DEFAULT_CELL_SIZE;
  const callerPoint = options.x !== undefined && options.y !== undefined;
  const centreOnEmpty = !callerPoint && !frameId && !ctx.bounds;
  let anchor: { x: number; y: number };
  if (callerPoint) {
    // The caller gives the first shape's top-left corner, as `update` does and
    // as the board reads back; `positionFor` works from its centre.
    anchor = {
      x: (options.x as number) + firstSize.w / 2,
      y: (options.y as number) + firstSize.h / 2,
    };
  } else if (frameId) {
    const bottom = sectionContentBottom(ctx, frameId, ownPrefix);
    anchor = {
      x: origin.x + FRAME_PADDING + firstSize.w / 2,
      y:
        origin.y +
        (bottom === null ? FRAME_PADDING : bottom + BOARD_SPACING.insideGroup) +
        firstSize.h / 2,
    };
  } else if (ctx.bounds) {
    anchor = {
      x:
        ctx.bounds.x +
        ctx.bounds.w +
        BOARD_SPACING.betweenSections +
        firstSize.w / 2,
      y: ctx.bounds.y + firstSize.h / 2,
    };
  } else {
    anchor = { x: 0, y: 0 };
  }

  // Make the conversation's frame: its corner sits 24 left of and above the
  // first shape, so the shapes keep the positions the anchor gave them (now
  // relative to the frame). Its size is fitted to its children below.
  let newFrame: BoardRecord | undefined;
  if (newFrameId !== undefined && options.frame) {
    const corner = {
      x: anchor.x - firstSize.w / 2 - FRAME_PADDING,
      y: anchor.y - firstSize.h / 2 - FRAME_PADDING,
    };
    newFrame = shape(
      newFrameId,
      "frame",
      corner.x,
      corner.y,
      {
        w: MIN_FRAME_SIZE.w,
        h: MIN_FRAME_SIZE.h,
        name: options.frame.title ?? "",
      },
      {
        ...baseMeta(),
        [BOARD_CONVERSATION_FRAME_META_KEYS.channelId]: options.frame.key,
        [BOARD_CONVERSATION_FRAME_META_KEYS.lastActiveAt]: input.placedAt,
      },
      ctx.pageId
    );
    records.push(newFrame);
    parentId = newFrameId;
    origin = corner;
  }

  let nextArtboardPage = ctx.maxArtboardPageIndex + 1;

  // Stacked 24 apart, sections would bury each other and an arrow between two
  // pieces would not show: with either in the call and no layout asked, the
  // pieces go side by side.
  const sideBySide =
    options.layout === undefined &&
    (gap > BOARD_SPACING.insideGroup ||
      input.resources.some((r) => r.kind === "section"));
  let cursorRight = anchor.x - firstSize.w / 2;
  let slot = 0;

  const place = (index: number, at: { x: number; y: number }, into: string) => {
    const resource = input.resources[index];
    if (
      resource.kind === "arrow" ||
      resource.kind === "artboard-deck-materialized"
    )
      return;
    const size = sizes[index];
    const id = placedShapeId(input.placementKey, index);
    idsByResource[index].push(id);
    const add = (type: string, props: Rec, meta: Rec = baseMeta()) =>
      records.push(shape(id, type, at.x, at.y, props, meta, into));

    if (resource.kind === "note") {
      add(BOARD_SHAPE_TYPES.sticky, {
        w: size.w,
        h: size.h,
        content: resource.text,
        color: resource.color ?? "yellow",
      });
    } else if (resource.kind === "text") {
      // Every prop `textShapeProps` validates, and no other.
      add("text", {
        color: resource.color ?? "black",
        size: resource.size ?? "m",
        font: "draw",
        textAlign: "start",
        w: size.w,
        text: resource.text,
        scale: 1,
        autoSize: false,
      });
    } else if (resource.kind === "section") {
      add("frame", { w: size.w, h: size.h, name: resource.title });
      for (const child of childrenOf.get(index) ?? []) {
        place(child, childAt[child], id);
      }
    } else if (resource.kind === "entity") {
      const fit = !(options.w && options.h);
      add(
        BOARD_SHAPE_TYPES.entityCard,
        {
          w: size.w,
          h: size.h,
          entityId: resource.entityId,
          entityType: resource.entityType ?? "entity",
          profileId: resource.profileId ?? null,
          title: resource.title ?? "Untitled",
          properties: resource.properties ?? {},
          status: resource.status ?? "active",
          progress: 0,
          updatedAt: resource.updatedAt,
        },
        {
          ...(fit ? { [BOARD_PLACEMENT_META_KEYS.fitToMedia]: true } : {}),
          ...baseMeta(),
        }
      );
    } else if (resource.kind === "image") {
      // tldraw 2.4.6 `TLImageAsset` + `TLImageShape`, every prop its
      // validator requires; the asset is written first so the shape never
      // points at nothing.
      const assetId = placedAssetId(input.placementKey, index);
      records.push({
        id: assetId,
        typeName: "asset",
        type: "image",
        props: {
          name: resource.name,
          src: resource.src,
          w: resource.w,
          h: resource.h,
          mimeType: resource.mimeType,
          isAnimated: resource.mimeType === "image/gif",
          ...(resource.fileSize > 0 ? { fileSize: resource.fileSize } : {}),
        },
        meta: {},
      });
      add("image", {
        w: size.w,
        h: size.h,
        playing: true,
        url: "",
        assetId,
        crop: null,
        flipX: false,
        flipY: false,
      });
    } else if (resource.kind === "board") {
      // synap-app `BoardCardShape` props: { w, h, viewId, title? }.
      add(BOARD_SHAPE_TYPES.boardCard, {
        w: size.w,
        h: size.h,
        viewId: resource.viewId,
        ...(resource.title ? { title: resource.title } : {}),
      });
    } else if (resource.kind === "document") {
      add(BOARD_SHAPE_TYPES.cell, {
        w: size.w,
        h: size.h,
        // No instance: the cell is drawn inline from its key and props.
        cellInstanceId: "",
        cellKey: DOCUMENT_CELL_KEY,
        cellProps: JSON.stringify({ documentId: resource.documentId }),
        title: resource.title ?? "",
      });
    } else if (resource.kind === "view") {
      add(BOARD_SHAPE_TYPES.view, {
        w: size.w,
        h: size.h,
        // The reference only: a reader's client reads the view by id.
        referenceMode: "live",
        viewId: resource.viewId,
      });
    } else {
      add(BOARD_SHAPE_TYPES.cell, {
        w: size.w,
        h: size.h,
        cellInstanceId: resource.cellInstanceId,
        cellKey: resource.cellKey ?? "",
        // The instance holds its own name and settings.
        cellProps: cellReference(
          resource.props?.sourceDocumentId,
          resource.props?.previewId
        ),
        // A page's preview card reads its words off the shape.
        ...(PAGE_CELL_KEYS.has(resource.cellKey ?? "") && resource.title
          ? { title: resource.title }
          : {}),
      });
    }
  };

  input.resources.forEach((resource, index) => {
    if (resource.kind === "arrow") return;
    if ("parent" in resource && resource.parent !== undefined) return;
    if (resource.kind === "artboard-deck-materialized") {
      // N artboards left to right, each holding its slide's html cell
      // (same as the browser placer: the cell is the artboard's child at 0,0).
      let cursorX = sideBySide ? cursorRight : anchor.x - firstSize.w / 2;
      resource.slides.forEach((slide, i) => {
        const props = artboardProps({
          presetId: resource.preset,
          // Its default name: a slide's own name is its page's, read by id.
          pageIndex: nextArtboardPage++,
        });
        const artboardId = placedShapeId(
          input.placementKey,
          index,
          `slide-${i}`
        );
        records.push(
          shape(
            artboardId,
            BOARD_SHAPE_TYPES.artboard,
            cursorX,
            anchor.y - firstSize.h / 2,
            props,
            baseMeta()
          )
        );
        records.push(
          shape(
            placedShapeId(input.placementKey, index, `slide-${i}-cell`),
            BOARD_SHAPE_TYPES.cell,
            0,
            0,
            {
              w: props.w,
              h: props.h,
              cellInstanceId: slide.cellInstanceId,
              cellKey: HTML_CELL_KEY,
              cellProps: cellReference(slide.sourceDocumentId),
              ...(slide.title ? { title: slide.title } : {}),
            },
            baseMeta(),
            artboardId,
            "a1"
          )
        );
        idsByResource[index].push(artboardId);
        cursorX += (props.w as number) + BOARD_SPACING.betweenGroups;
      });
      cursorRight = cursorX - BOARD_SPACING.betweenGroups + gap;
      slot++;
      return;
    }

    const size = sizes[index];
    const at = sideBySide
      ? { x: cursorRight, y: anchor.y - firstSize.h / 2 }
      : positionFor(slot, size, anchor, options.layout ?? "stack", gap);
    cursorRight += size.w + gap;
    slot++;
    place(index, at, parentId);
  });

  if (newFrame) fitFrameToChildren(newFrame, records);
  if (centreOnEmpty) centreOnOrigin(records, ctx.pageId);

  // Arrows last: their ends are where the shapes finally landed.
  const own = (id: string) =>
    records.find((r) => r.typeName === "shape" && r.id === id);
  const parentOfEnd = (id: string): string =>
    (own(id)?.parentId as string | undefined) ?? ctx.parentOf[id] ?? ctx.pageId;
  const pageAt = (id: string): { x: number; y: number } => {
    const r = own(id);
    if (!r) return ctx.pagePosition[id] ?? { x: 0, y: 0 };
    const parent = String(r.parentId);
    const base = parent.startsWith("page:") ? { x: 0, y: 0 } : pageAt(parent);
    return { x: base.x + (num(r.x) ?? 0), y: base.y + (num(r.y) ?? 0) };
  };
  const centreOf = (id: string) => {
    const at = pageAt(id);
    const r = own(id);
    const size = r
      ? extentOf(r.type, r.props)
      : (ctx.shapeSize[id] ?? { w: 0, h: 0 });
    return { x: at.x + size.w / 2, y: at.y + size.h / 2 };
  };
  const endId = (end: string) =>
    end.startsWith("ref:")
      ? placedShapeId(
          input.placementKey,
          refIndex.get(end.slice("ref:".length)) as number
        )
      : end;
  input.resources.forEach((resource, index) => {
    if (resource.kind !== "arrow") return;
    const id = placedShapeId(input.placementKey, index);
    const ends = { start: endId(resource.from), end: endId(resource.to) };
    const from = centreOf(ends.start);
    const to = centreOf(ends.end);
    // In the section both ends share (as tldraw reparents it), else the page.
    const shared = parentOfEnd(ends.start);
    const into = shared === parentOfEnd(ends.end) ? shared : ctx.pageId;
    // `shape` itself makes page coordinates relative to `parentId`.
    const base =
      into === parentId || into.startsWith("page:")
        ? { x: 0, y: 0 }
        : pageAt(into);
    idsByResource[index].push(id);
    records.push(
      shape(
        id,
        "arrow",
        from.x - base.x,
        from.y - base.y,
        {
          labelColor: "black",
          color: "black",
          fill: "none",
          dash: "draw",
          size: "m",
          arrowheadStart: "none",
          arrowheadEnd: "arrow",
          font: "draw",
          start: { x: 0, y: 0 },
          end: { x: to.x - from.x, y: to.y - from.y },
          bend: 0,
          text: resource.label ?? "",
          labelPosition: 0.5,
          scale: 1,
        },
        baseMeta(),
        into
      )
    );
    for (const terminal of ["start", "end"] as const) {
      records.push({
        id: `${PLACED_BINDING_ID_PREFIX}${stableDigest(input.placementKey)}-${index}-${terminal}`,
        typeName: "binding",
        type: "arrow",
        fromId: id,
        toId: ends[terminal],
        props: {
          terminal,
          normalizedAnchor: { x: 0.5, y: 0.5 },
          isExact: false,
          isPrecise: false,
        },
        meta: {},
      });
    }
  });

  // A section the board holds grows to hold what went into it (one touch
  // per shape: a reused conversation frame's meta and size travel together).
  if (frameId && SECTION_TYPES.has(ctx.shapeType[frameId] ?? "")) {
    const grown = grownSectionSize(ctx, frameId, ownPrefix, records);
    if (grown) {
      const existing = touch.find((t) => t.shapeId === frameId);
      if (existing) Object.assign(existing, grown);
      else touch.push({ shapeId: frameId, ...grown });
    }
  }

  return { records, shapeIds: idsByResource.flat(), touch };
}

// ── Reading the marks, walking the tree ──────────────────────────────────────

/** Is this shape one an agent placed and the person has not yet kept? */
export function isPendingPlacement(shape: { meta?: unknown }): boolean {
  return (
    isRec(shape.meta) && shape.meta[BOARD_PLACEMENT_META_KEYS.pending] === true
  );
}

/** `meta.placedBy`, or null when missing or malformed. */
export function readPlacedBy(shape: { meta?: unknown }): BoardPlacedBy | null {
  if (!isRec(shape.meta)) return null;
  const by = shape.meta[BOARD_PLACEMENT_META_KEYS.placedBy];
  if (!isRec(by) || typeof by.userId !== "string") return null;
  return {
    userId: by.userId,
    ...(typeof by.agentUserId === "string"
      ? { agentUserId: by.agentUserId }
      : {}),
    ...(typeof by.proposalId === "string" ? { proposalId: by.proposalId } : {}),
  };
}

/** The shape records of a board, by id, and the shapes each parent holds. */
function shapeTree(records: Record<string, unknown>): {
  shapes: Map<string, Rec>;
  children: Map<string, string[]>;
} {
  const shapes = new Map<string, Rec>();
  const children = new Map<string, string[]>();
  for (const [key, value] of Object.entries(records)) {
    if (!isRec(value) || value.typeName !== "shape") continue;
    const id = typeof value.id === "string" ? value.id : key;
    shapes.set(id, value);
    if (typeof value.parentId === "string") {
      const list = children.get(value.parentId) ?? [];
      list.push(id);
      children.set(value.parentId, list);
    }
  }
  return { shapes, children };
}

/** The shapes among `shapeIds` plus everything they hold, at any depth. */
export function shapeDescendantIds(
  records: Record<string, unknown>,
  shapeIds: readonly string[]
): string[] {
  const { shapes, children } = shapeTree(records);
  const out = new Set<string>();
  const walk = (id: string) => {
    if (out.has(id)) return;
    out.add(id);
    for (const child of children.get(id) ?? []) walk(child);
  };
  for (const id of shapeIds) if (shapes.has(id)) walk(id);
  return [...out];
}

/**
 * The pending shapes with no pending ancestor: what a person keeps or rejects
 * as ONE decision (an artboard and its slide cell are one).
 */
export function pendingPlacementRootIds(
  records: Record<string, unknown>
): string[] {
  const { shapes } = shapeTree(records);
  const pending = (id: string) => {
    const s = shapes.get(id);
    return s !== undefined && isPendingPlacement(s);
  };
  const hasPendingAncestor = (id: string): boolean => {
    let parent = shapes.get(id)?.parentId;
    for (let depth = 0; typeof parent === "string" && depth < 64; depth++) {
      if (pending(parent)) return true;
      parent = shapes.get(parent)?.parentId;
    }
    return false;
  };
  return [...shapes.keys()].filter(
    (id) => pending(id) && !hasPendingAncestor(id)
  );
}

/**
 * The records that keeping `shapeIds` writes: the pending shapes among them
 * and what they hold, with `meta.pending` dropped and everything else (the
 * `placedBy` / `placedAt` marks included) kept.
 */
export function approvedPlacementRecords(
  records: Record<string, unknown>,
  shapeIds: readonly string[]
): BoardRecord[] {
  const out: BoardRecord[] = [];
  for (const id of shapeDescendantIds(records, shapeIds)) {
    const shape = records[id];
    if (!isRec(shape) || !isPendingPlacement(shape)) continue;
    const { [BOARD_PLACEMENT_META_KEYS.pending]: _kept, ...meta } =
      shape.meta as Rec;
    out.push({ ...(shape as BoardRecord), meta });
  }
  return out;
}

/**
 * Every record id a removal deletes: the shapes, everything they hold (a
 * frame's or artboard's children, at any depth) and the bindings (arrow ends)
 * that point at any of them, so no record is left pointing at nothing.
 */
export function shapeRemovalIds(
  records: Record<string, unknown>,
  shapeIds: readonly string[]
): { ids: string[]; missing: string[] } {
  const { shapes } = shapeTree(records);
  const missing = shapeIds.filter((id) => !shapes.has(id));
  const removed = new Set(
    shapeDescendantIds(
      records,
      shapeIds.filter((id) => shapes.has(id))
    )
  );
  for (const [key, value] of Object.entries(records)) {
    if (!isRec(value) || value.typeName !== "binding") continue;
    const id = typeof value.id === "string" ? value.id : key;
    if (
      (typeof value.fromId === "string" && removed.has(value.fromId)) ||
      (typeof value.toId === "string" && removed.has(value.toId))
    ) {
      removed.add(id);
    }
  }
  return { ids: [...removed], missing };
}
