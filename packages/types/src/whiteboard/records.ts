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
import {
  FRAME_PADDING,
  fillSection,
  layoutPieces,
  linkGap,
  overlaps,
  placementAnchor,
  type PiecesToLayOut,
  type PlacementBox,
  type PlacementPoint,
} from "./layout.js";
import {
  BOARD_MAIN_SCALE,
  BOARD_PIECE_SIZES,
  BOARD_SPACING,
  BOARD_TITLE_SIZE,
} from "./spacing.js";
import type {
  AutomationEmbedMode,
  BoardPieceStructure,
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
  /** How an agent left its pending piece (`own-pending.ts`). */
  wrote: "wrote",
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
export type PlaceableBoardResource = BoardPieceStructure &
  PlaceableBoardResourceKind;

type PlaceableBoardResourceKind =
  | {
      kind: "entity";
      entityId: string;
      entityType?: string | null;
      profileId?: string | null;
      title?: string | null;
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
export const BOARD_STICKY_SIZE: { readonly w: number; readonly h: number } =
  BOARD_PIECE_SIZES.note.good;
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

const DEFAULT_CELL_SIZE = BOARD_PIECE_SIZES.page.good;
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
  if (resource.kind === "artboard-deck-materialized") {
    const { w, h } = deckSlideSize(resource.preset);
    const n = resource.slides.length;
    return { w: n * w + (n - 1) * BOARD_SPACING.betweenGroups, h };
  }
  if (options.w && options.h) return { w: options.w, h: options.h };
  const scale = resource.main ? BOARD_MAIN_SCALE : 1;
  if (resource.kind === "text") {
    const w = (options.w ?? BOARD_TEXT_WIDTH) * scale;
    return { w, h: boardTextHeight(resource.text, w, textSizeOf(resource)) };
  }
  const { w, h } = kindSize(resource);
  const size = { w: Math.round(w * scale), h: Math.round(h * scale) };
  return resource.kind === "note"
    ? { w: size.w, h: Math.max(size.h, boardNoteHeight(resource.text, size.w)) }
    : size;
}

function kindSize(resource: PlaceableBoardResource): { w: number; h: number } {
  if (resource.kind === "entity") return BOARD_PIECE_SIZES.record.good;
  if (resource.kind === "view") return BOARD_PIECE_SIZES.view.good;
  if (resource.kind === "cellInstance") return cellPixels(resource.defaultSize);
  if (resource.kind === "document") return cellPixels(DOCUMENT_CELL_GRID_SIZE);
  if (resource.kind === "board") return BOARD_CARD_SIZE;
  if (resource.kind === "image") return imageDisplaySize(resource);
  if (resource.kind === "note") return BOARD_STICKY_SIZE;
  if (resource.kind === "section") return BOARD_SECTION_SIZE;
  return DEFAULT_CELL_SIZE;
}

/** The size an artboard of this preset is drawn at. */
function deckSlideSize(presetId: string): { w: number; h: number } {
  const { w, h } = artboardProps({ presetId, pageIndex: 1 });
  return { w: w as number, h: h as number };
}

/** The main piece's words are large, unless the caller chose. */
const textSizeOf = (r: { size?: string; main?: boolean }) =>
  r.size ?? (r.main ? "xl" : "m");

/** Letters that fit on one line (estimated: about 0.55 of the font size each). */
export const lettersPerLine = (width: number, font: number): number =>
  Math.max(1, Math.floor(width / (font * 0.55)));

const linesOf = (text: string, perLine: number): number =>
  text
    .split("\n")
    .reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);

/** Room around a card's or a note's words (synap-app `space150`). */
export const BOARD_CARD_PADDING = 12;

/**
 * The height a note needs for its words: an estimate of what synap-app
 * measures in the browser (`stickyTextHeight`, line height 1.6).
 */
export function boardNoteHeight(text: string, w: number): number {
  const perLine = lettersPerLine(w - BOARD_CARD_PADDING * 2, BOARD_TITLE_SIZE);
  return Math.ceil(
    linesOf(text, perLine) * BOARD_TITLE_SIZE * 1.6 + BOARD_CARD_PADDING * 2
  );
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
  return Math.ceil(linesOf(text, lettersPerLine(wrapAt, font)) * font * 1.35);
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
 * that names no section (of the call or the board), an arrow end that is neither a shape the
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
    if ("parent" in r && r.parent !== undefined) {
      const ofCall = r.parent.startsWith("ref:");
      if (
        ofCall
          ? refs.get(r.parent.slice("ref:".length)) !== "section"
          : !isBoardSection(shapeType[r.parent])
      )
        throw new BoardBuildError(
          "bad_request",
          `resources[${i}]: parent ${r.parent} names no section of ${ofCall ? "this call" : "this board"}. Nothing was placed.`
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
  /** Page boxes to keep clear of, beside what `context` holds. */
  keepClear?: readonly PlacementBox[];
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
  /** Shapes a section grew over, because no way in cleared them. */
  covered: string[];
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

/** Shape types that are sections: they grow to hold what is placed in them. */
const SECTION_TYPES: ReadonlySet<string> = new Set([
  "frame",
  BOARD_SHAPE_TYPES.synapFrame,
]);
export const isBoardSection = (type: unknown): boolean =>
  typeof type === "string" && SECTION_TYPES.has(type);

/** The shapes `parentId` holds that take room (an arrow follows its ends). */
export function heldShapeIds(
  ctx: BoardPlacementContext,
  parentId: string
): string[] {
  return Object.keys(ctx.parentOf).filter(
    (id) => ctx.parentOf[id] === parentId && ctx.shapeType[id] !== "arrow"
  );
}

/** A shape's box on its page. */
export function pageBox(ctx: BoardPlacementContext, id: string): PlacementBox {
  return {
    ...(ctx.pagePosition[id] ?? { x: 0, y: 0 }),
    ...(ctx.shapeSize[id] ?? { w: 0, h: 0 }),
  };
}

/**
 * A section took a new size (`sizes`): what holds it grows to hold it still,
 * and so on up. Nothing moves; answers the shapes this covers. `holderOf` and
 * `beside` say what holds a shape, and what is next to it, once all is written.
 */
export function growHolders(input: {
  ctx: BoardPlacementContext;
  sectionId: string;
  sizes: Map<string, { w: number; h: number }>;
  holderOf: (id: string) => string | undefined;
  beside: (id: string) => readonly string[];
}): string[] {
  const { ctx, sizes, holderOf, beside } = input;
  const boxNow = (id: string) => ({ ...pageBox(ctx, id), ...sizes.get(id) });
  const covered: string[] = [];
  let inner = input.sectionId;
  for (let depth = 0; depth < 64; depth++) {
    const holder = holderOf(inner);
    if (holder === undefined || !isBoardSection(ctx.shapeType[holder])) break;
    const now = boxNow(holder);
    const child = boxNow(inner);
    const size = {
      w: Math.max(now.w, child.x + child.w + FRAME_PADDING - now.x),
      h: Math.max(now.h, child.y + child.h + FRAME_PADDING - now.y),
    };
    if (size.w === now.w && size.h === now.h) break;
    sizes.set(holder, size);
    covered.push(
      ...beside(holder).filter((id) => {
        const box = boxNow(id);
        return overlaps({ ...now, ...size }, box) && !overlaps(now, box);
      })
    );
    inner = holder;
  }
  return covered;
}

/** How many shapes hold this one, one in the other. */
export function shapeDepth(
  id: string,
  holderOf: (id: string) => string | undefined
): number {
  let depth = 0;
  for (
    let up = holderOf(id);
    up?.startsWith("shape:") && depth < 64;
    up = holderOf(up)
  )
    depth++;
  return depth;
}

/**
 * Build the records of a placement against the board as it is now.
 *
 * Where new shapes go, when the caller gives no point (`options.x`/`y`):
 *  - an EMPTY board: centred on (0, 0), where a board opens;
 *  - into a section the board holds (a piece's `parent`, `options.frameId`, or
 *    the frame `options.frame` names): inside it, clear of what it holds, and
 *    the section grows to fit (an artboard keeps its size), over nothing
 *    beside it when there is a way (`fillSection`, `covered`);
 *  - otherwise: to the right of what the page holds.
 * Each group (a section's pieces, the loose ones) is laid out by
 * `layoutPieces`, so nothing of one call covers anything. A second placement
 * never overlaps the first. A retry (same placement key) replaces its own
 * shapes where they were.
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
    x: number,
    y: number,
    props: Rec,
    meta: Rec,
    parent: string,
    index: string = nextIndexIn(parent)
  ): BoardRecord => ({
    id,
    typeName: "shape",
    type,
    x,
    y,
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
  const isOwn = (id: string) => id.startsWith(ownPrefix);

  // ── What goes together: each section's pieces, and the loose ones ──
  /** A section of the call (its index), a shape on the board, or the page. */
  type Group = number | string;
  const PAGE = "";
  const refIndex = new Map<string, number>();
  input.resources.forEach((r, i) => {
    if (r.ref !== undefined) refIndex.set(r.ref, i);
  });
  const indexOfRef = (name: string | undefined) =>
    name?.startsWith("ref:")
      ? refIndex.get(name.slice("ref:".length))
      : undefined;
  const groupOf = input.resources.map(
    (r): Group => indexOfRef(r.parent) ?? r.parent ?? frameId ?? PAGE
  );
  const groups = new Map<Group, number[]>();
  input.resources.forEach((r, i) => {
    if (r.kind === "arrow") return;
    groups.set(groupOf[i], [...(groups.get(groupOf[i]) ?? []), i]);
  });
  const sizes = input.resources.map((r) => sizeFor(r, options));

  /** The member of `group` that is this end of an arrow, or holds it. */
  const memberAt = (end: string, group: Group): number | undefined => {
    let at = indexOfRef(end);
    while (at !== undefined && groupOf[at] !== group) {
      const holder: Group = groupOf[at];
      at = typeof holder === "number" ? holder : undefined;
    }
    return at;
  };
  const toLayOut = (group: Group, ids: readonly number[]): PiecesToLayOut => {
    const links: Array<[number, number]> = [];
    const labels: Array<string | undefined> = [];
    for (const r of input.resources) {
      if (r.kind !== "arrow") continue;
      const from = memberAt(r.from, group);
      const to = memberAt(r.to, group);
      if (from === undefined || to === undefined || from === to) continue;
      links.push([ids.indexOf(from), ids.indexOf(to)]);
      labels.push(r.label);
    }
    const section =
      typeof group === "number" ? input.resources[group] : undefined;
    const asked = section?.kind === "section" ? section.columns : undefined;
    const main = ids.findIndex((i) => input.resources[i].main);
    return {
      sizes: ids.map((i) => sizes[i]),
      gap: linkGap(labels),
      links,
      columns:
        asked ??
        (options.layout === "grid"
          ? 2
          : options.layout === "flow"
            ? ids.length
            : undefined),
      ...(main >= 0 ? { main } : {}),
      sections: new Set(
        ids.flatMap((i, n) =>
          input.resources[i].kind === "section" ? [n] : []
        )
      ),
    };
  };
  /** Where each resource goes, from the corner of what holds it. */
  const position: PlacementPoint[] = [];
  const settle = (
    ids: readonly number[],
    at: readonly PlacementPoint[],
    from: PlacementPoint = { x: 0, y: 0 }
  ) =>
    ids.forEach((id, n) => {
      position[id] = { x: from.x + at[n].x, y: from.y + at[n].y };
    });
  /** Sizes of sections the board holds, once grown. */
  const grown = new Map<string, { w: number; h: number }>();
  const boxNow = (id: string): PlacementBox => ({
    ...pageBox(ctx, id),
    ...grown.get(id),
  });
  /** What a section keeps besides this call's own shapes, from its corner. */
  const holdsIn = (sectionId: string) => {
    const corner = ctx.pagePosition[sectionId] ?? { x: 0, y: 0 };
    const boxes = heldShapeIds(ctx, sectionId)
      .filter((id) => !isOwn(id))
      .map(boxNow);
    return boxes.length === 0
      ? null
      : {
          w: Math.max(...boxes.map((b) => b.x + b.w)) - corner.x,
          h: Math.max(...boxes.map((b) => b.y + b.h)) - corner.y,
        };
  };

  // The sections of this call take the size that holds their pieces: the ones
  // arranged into them already, then the new ones.
  input.resources.forEach((r, i) => {
    if (r.kind !== "section") return;
    const ids = groups.get(i) ?? [];
    const holds = holdsIn(placedShapeId(input.placementKey, i));
    if (ids.length === 0 && !holds) return;
    const least = options.w && options.h ? sizes[i] : MIN_FRAME_SIZE;
    if (ids.length === 0 && holds) {
      sizes[i] = {
        w: Math.max(least.w, holds.w + FRAME_PADDING),
        h: Math.max(least.h, holds.h + FRAME_PADDING),
      };
      return;
    }
    const filled = fillSection({
      section: { x: 0, y: 0, ...least },
      holds,
      pieces: toLayOut(i, ids),
      neighbours: [],
    });
    settle(ids, filled.at);
    sizes[i] = filled.size;
  });

  // The ones the board holds grow to hold theirs, the innermost first: what
  // holds one that grew grows with it.
  const covered: string[] = [];
  const holderOnBoard = (id: string): string | undefined => ctx.parentOf[id];
  const beside = (id: string) =>
    heldShapeIds(ctx, ctx.parentOf[id]).filter((other) => {
      const { w, h } = pageBox(ctx, other);
      return other !== id && !isOwn(other) && w > 0 && h > 0;
    });
  const callerPoint =
    options.x !== undefined && options.y !== undefined
      ? { x: options.x, y: options.y }
      : undefined;
  const onBoard = [...groups]
    .flatMap(([group, ids]) =>
      typeof group === "number" || group === PAGE ? [] : [{ group, ids }]
    )
    .sort(
      (a, b) =>
        shapeDepth(b.group, holderOnBoard) - shapeDepth(a.group, holderOnBoard)
    );
  for (const { group, ids } of onBoard) {
    const grows = isBoardSection(ctx.shapeType[group]);
    const section = boxNow(group);
    const pieces = toLayOut(group, ids);
    let size: { w: number; h: number } = section;
    if (callerPoint && group === frameId) {
      const lay = layoutPieces(pieces);
      // The caller's point is the first piece's corner.
      const anchor = {
        x: callerPoint.x - lay.at[0].x,
        y: callerPoint.y - lay.at[0].y,
      };
      settle(ids, lay.at, {
        x: anchor.x - section.x,
        y: anchor.y - section.y,
      });
      size =
        placementAnchor({
          group: { x: 0, y: 0, w: lay.w, h: lay.h },
          at: anchor,
          frame: section,
          occupied: [],
        }).frame ?? section;
    } else {
      const next = beside(group);
      const filled = fillSection({
        section,
        holds: holdsIn(group),
        pieces,
        neighbours: grows ? next.map(boxNow) : [],
      });
      settle(ids, filled.at);
      size = filled.size;
      covered.push(...filled.covers.map((n) => next[n]));
    }
    if (grows && (size.w > section.w || size.h > section.h)) {
      grown.set(group, { w: size.w, h: size.h });
      covered.push(
        ...growHolders({
          ctx,
          sectionId: group,
          sizes: grown,
          holderOf: holderOnBoard,
          beside,
        })
      );
    }
  }
  // One touch per shape: a reused conversation frame's meta and size together.
  for (const [shapeId, size] of grown) {
    const existing = touch.find((t) => t.shapeId === shapeId);
    if (existing) Object.assign(existing, size);
    else touch.push({ shapeId, ...size });
  }

  // The rest goes on the page, or in the conversation's frame made now: at the
  // caller's point, else where the shared rule puts a group.
  const loose = groups.get(PAGE) ?? [];
  let newFrame: BoardRecord | undefined;
  if (loose.length > 0 || newFrameId !== undefined) {
    const lay = layoutPieces(toLayOut(PAGE, loose));
    const inset = newFrameId === undefined ? 0 : FRAME_PADDING;
    const box =
      newFrameId === undefined
        ? { w: lay.w, h: lay.h }
        : {
            w: Math.max(MIN_FRAME_SIZE.w, lay.w + FRAME_PADDING * 2),
            h: Math.max(MIN_FRAME_SIZE.h, lay.h + FRAME_PADDING * 2),
          };
    // Not this call's own (a retry goes back where it was), nor what is in a
    // section this call makes.
    const inTheWay = (id: string): boolean => {
      let at: string | undefined = id;
      for (let depth = 0; at?.startsWith("shape:") && depth < 64; depth++) {
        if (isOwn(at) || ctx.shapeType[at] === undefined) return false;
        at = ctx.parentOf[at];
      }
      return true;
    };
    const first = lay.at[0] ?? { x: 0, y: 0 };
    const corner = callerPoint
      ? {
          x: callerPoint.x - first.x - inset,
          y: callerPoint.y - first.y - inset,
        }
      : placementAnchor({
          group: { x: 0, y: 0, ...box },
          occupied: [
            ...Object.keys(ctx.pagePosition).filter(inTheWay).map(boxNow),
            ...(input.keepClear ?? []),
          ],
        }).anchor;
    if (newFrameId !== undefined && options.frame) {
      newFrame = shape(
        newFrameId,
        "frame",
        corner.x,
        corner.y,
        { ...box, name: options.frame.title ?? "" },
        {
          ...baseMeta(),
          [BOARD_CONVERSATION_FRAME_META_KEYS.channelId]: options.frame.key,
          [BOARD_CONVERSATION_FRAME_META_KEYS.lastActiveAt]: input.placedAt,
        },
        ctx.pageId
      );
      records.push(newFrame);
      settle(loose, lay.at, { x: inset, y: inset });
    } else {
      settle(loose, lay.at, corner);
    }
  }
  const holderOf = (i: number): string => {
    const group = groupOf[i];
    if (typeof group === "number")
      return placedShapeId(input.placementKey, group);
    return group === PAGE ? (newFrame?.id ?? ctx.pageId) : group;
  };

  let nextArtboardPage = ctx.maxArtboardPageIndex + 1;

  /**
   * N artboards left to right, each holding its slide's html cell (same as the
   * browser placer: the cell is the artboard's child at 0,0).
   */
  const placeDeck = (
    index: number,
    deck: Extract<
      PlaceableBoardResource,
      { kind: "artboard-deck-materialized" }
    >,
    at: PlacementPoint,
    into: string
  ) => {
    let cursorX = at.x;
    deck.slides.forEach((slide, i) => {
      const props = artboardProps({
        presetId: deck.preset,
        // Its default name: a slide's own name is its page's, read by id.
        pageIndex: nextArtboardPage++,
      });
      const artboardId = placedShapeId(input.placementKey, index, `slide-${i}`);
      records.push(
        shape(
          artboardId,
          BOARD_SHAPE_TYPES.artboard,
          cursorX,
          at.y,
          props,
          baseMeta(),
          into
        ),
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
  };

  const place = (index: number) => {
    const resource = input.resources[index];
    if (resource.kind === "arrow") return;
    const size = sizes[index];
    const at = position[index];
    const into = holderOf(index);
    if (resource.kind === "artboard-deck-materialized") {
      placeDeck(index, resource, at, into);
      return;
    }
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
        size: textSizeOf(resource),
        font: "draw",
        textAlign: "start",
        w: size.w,
        text: resource.text,
        scale: 1,
        autoSize: false,
      });
    } else if (resource.kind === "section") {
      add("frame", { w: size.w, h: size.h, name: resource.title });
      for (const child of groups.get(index) ?? []) place(child);
    } else if (resource.kind === "entity") {
      // A size somebody chose is kept, the main piece's included.
      const fit = !(options.w && options.h) && !resource.main;
      add(
        BOARD_SHAPE_TYPES.entityCard,
        {
          w: size.w,
          h: size.h,
          entityId: resource.entityId,
          entityType: resource.entityType ?? "entity",
          profileId: resource.profileId ?? null,
          title: resource.title ?? "Untitled",
          // Nothing else of the record (`record-copy.ts`).
          properties: {},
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

  input.resources.forEach((_, index) => {
    // A section of the call places its own.
    if (typeof groupOf[index] !== "number") place(index);
  });

  // Arrows last: their ends are where the shapes finally landed.
  const own = (id: string) =>
    records.find((r) => r.typeName === "shape" && r.id === id);
  const parentOfEnd = (id: string): string =>
    (own(id)?.parentId as string | undefined) ?? ctx.parentOf[id] ?? ctx.pageId;
  const pageAt = (id: string): { x: number; y: number } => {
    const r = own(id);
    if (!r) {
      // Arranged into a section of this call: its place counts from there.
      const at = ctx.pagePosition[id] ?? { x: 0, y: 0 };
      const section = own(ctx.parentOf[id]);
      return section && ctx.shapeType[section.id] === undefined
        ? { x: num(section.x)! + at.x, y: num(section.y)! + at.y }
        : at;
    }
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
  // A deck is pointed at by its first slide.
  const endId = (end: string) => {
    const index = indexOfRef(end);
    return index === undefined ? end : idsByResource[index][0];
  };
  input.resources.forEach((resource, index) => {
    if (resource.kind !== "arrow") return;
    const id = placedShapeId(input.placementKey, index);
    const ends = { start: endId(resource.from), end: endId(resource.to) };
    const from = centreOf(ends.start);
    const to = centreOf(ends.end);
    // In the section both ends share (as tldraw reparents it), else the page.
    const shared = parentOfEnd(ends.start);
    const into = shared === parentOfEnd(ends.end) ? shared : ctx.pageId;
    const base = into.startsWith("page:") ? { x: 0, y: 0 } : pageAt(into);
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

  return {
    records,
    shapeIds: idsByResource.flat(),
    touch,
    covered: [...new Set(covered)],
  };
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
