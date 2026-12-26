/**
 * The image and document pieces of the place door (`synap_place_on_board`,
 * Hub `POST /whiteboards/…/placements`): what is checked before anything is
 * written, and what the board receives.
 *
 * IMAGE.
 *  - `{kind:'image', fileId}`: a stored file read through the ONE file read
 *    door (`readableFileEntity`: the entity's read floor, a key's grant ANDed,
 *    the owner lock on the blob), placed as the FILE ENTITY'S CARD
 *    (`entityCard`): each viewer then reads it through their own access, its
 *    still drawn by the board's one media door; no bytes are copied. Only
 *    PNG, JPEG, GIF and WebP; a trashed file is refused.
 *  - `{kind:'image', svg}`: tldraw's `image` shape over an `asset` whose
 *    source is a `data:` URL (`buildPlacementRecords`). REFUSED, never
 *    cleaned, when it holds a script, an event handler, `javascript:`, an
 *    outside reference (an `href` that is not `#…`, a `url(…)` that is not
 *    `url(#…)`, `@import`), a DOCTYPE or entity, or an element that embeds
 *    other content. A browser draws an `<img>` SVG without scripts or fetches
 *    already; this is the second wall.
 *
 * DOCUMENT. A document the caller can read (the registered `documents` rule
 * through `scopedDb`, a key's grant ANDed), drawn as a `cell` shape of the
 * `document` cell with `cellProps.documentId` (no cell row).
 *
 * Every check below runs in linear time on an SVG at the size cap
 * (`board-pieces.linear.test.ts`). Watch for two shapes when adding one: two
 * runs that can share the same characters (`\s*x?\s*`), and a scan to a closing
 * character that many start positions would each repeat.
 */

import { inArray } from "@synap/database";
import { documents } from "@synap/database";
import { BOARD_IMAGE_FILE_TYPES } from "@synap-core/types/whiteboard";
import { AccessContext, scopedDb } from "../../access/index.js";

/** A piece the board cannot take, or a reference that does not resolve. */
export interface BoardPieceRefusal {
  ok: false;
  reason: "reference_not_found" | "image_refused";
  message: string;
}

// ── SVG ─────────────────────────────────────────────────────────────────────

/** Default size of an SVG that names none (width/height or viewBox). */
const SVG_DEFAULT_SIZE = { w: 400, h: 300 };

/** What an SVG may never hold, each with the words of its refusal. */
const SVG_REFUSALS: ReadonlyArray<[RegExp, string]> = [
  [/<\s*script\b/i, "a <script> element"],
  [/<\s*foreignObject\b/i, "a <foreignObject> element"],
  [/<\s*(?:iframe|embed|object|audio|video|canvas)\b/i, "an embedded element"],
  [/<!\s*(?:doctype|entity)\b/i, "a DOCTYPE or entity declaration"],
  [/<\?\s*xml-stylesheet\b/i, "an xml-stylesheet instruction"],
  [/[\s"'/]on[a-z]+\s*=/i, "an event handler attribute (on…=)"],
  [/javascript\s*:/i, "a javascript: address"],
  [/@import\b/i, "a CSS @import"],
  [/url\((?!\s*#|['"]\s*#)/i, "a url(…) that is not a #fragment"],
  [/\ssrc\s*=/i, "a src attribute"],
  [
    /attributeName\s*=\s*(?:["']\s*)?(?:xlink:)?href\b/i,
    "an animation of an href",
  ],
];

/** Every `href=` / `xlink:href=` value: each must name a #fragment. */
const SVG_HREF = /(?:^|[\s"'])(?:xlink:)?href\s*=\s*(["']?)\s*([^"'\s>]*)/gi;

function svgNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:px\s*)?$/.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The first `<svg …>` tag. Its end is searched once, from the first `<svg`:
 * if no `>` follows that one, none follows a later one either.
 */
function svgOpenTag(svg: string): string | null {
  const start = /<\s*svg\b/i.exec(svg);
  if (!start) return null;
  const end = svg.indexOf(">", start.index + start[0].length);
  return end === -1 ? null : svg.slice(start.index, end + 1);
}

function svgAttribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag);
  return m?.[1];
}

/**
 * Is this SVG one the board takes? Its intrinsic size when it is (width and
 * height, else the viewBox, else 400x300), or why not.
 */
export function checkBoardSvg(
  svg: string
): { ok: true; w: number; h: number } | { ok: false; error: string } {
  const tag = svgOpenTag(svg);
  if (tag === null) return { ok: false, error: "it holds no <svg> element" };
  for (const [pattern, what] of SVG_REFUSALS) {
    if (pattern.test(svg)) return { ok: false, error: `it holds ${what}` };
  }
  for (const m of svg.matchAll(SVG_HREF)) {
    const value = m[2] ?? "";
    if (!value.startsWith("#")) {
      return {
        ok: false,
        error:
          "it holds an href that is not a #fragment (an outside reference)",
      };
    }
  }
  const w = svgNumber(svgAttribute(tag, "width"));
  const h = svgNumber(svgAttribute(tag, "height"));
  if (w && h) return { ok: true, w, h };
  const box = svgAttribute(tag, "viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box && box.length === 4 && box[2]! > 0 && box[3]! > 0) {
    return { ok: true, w: box[2]!, h: box[3]! };
  }
  return { ok: true, ...SVG_DEFAULT_SIZE };
}

/** The `data:` URL of a checked SVG. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf-8").toString("base64")}`;
}

// ── Stored files ────────────────────────────────────────────────────────────

const FILE_TYPES: ReadonlySet<string> = new Set(BOARD_IMAGE_FILE_TYPES);

/** A stored file the caller may put on a board as its card. */
export interface BoardImageFile {
  ok: true;
  id: string;
  title: string | null;
}

/**
 * May `userId` put this stored file on a board as an image? Through the ONE
 * file read door; then it must be a picture (PNG, JPEG, GIF or WebP, by the
 * stored type the door returns) and not in the trash.
 */
export async function readBoardImageFile(
  userId: string,
  fileId: string,
  at: string
): Promise<BoardImageFile | BoardPieceRefusal> {
  const { readableFileEntity } = await import("../../routers/file-upload.js");
  const readable = await readableFileEntity(userId, fileId);
  if (!readable.ok) {
    return {
      ok: false,
      reason: "reference_not_found",
      message: `${at}: file ${fileId} does not exist, or you cannot read it${readable.status === 403 ? ` (${readable.error})` : ""}. Nothing was placed.`,
    };
  }
  const file = readable.entity;
  if (file.deletedAt) {
    return {
      ok: false,
      reason: "image_refused",
      message: `${at}: file ${fileId} is in the trash; restore it first. Nothing was placed.`,
    };
  }
  if (!file.mimeType || !FILE_TYPES.has(file.mimeType)) {
    return {
      ok: false,
      reason: "image_refused",
      message: `${at}: file ${fileId} is ${file.mimeType ?? "of no known type"}; a board image is a PNG, JPEG, GIF or WebP (or send an \`svg\`). Nothing was placed.`,
    };
  }
  return { ok: true, id: file.id, title: file.title };
}

// ── Documents ───────────────────────────────────────────────────────────────

/** The documents of `ids` that `userId` may read (a key's grant ANDed). */
export async function readableBoardDocuments(
  userId: string,
  ids: readonly string[]
): Promise<Array<{ id: string; title: string; workspaceId: string | null }>> {
  if (ids.length === 0) return [];
  return scopedDb(AccessContext.operator({ userId })).findMany<{
    id: string;
    title: string;
    workspaceId: string | null;
  }>(documents, {
    where: inArray(documents.id, [...ids]),
    columns: { id: true, title: true, workspaceId: true },
  });
}

/** The stored page pictures of the documents this caller can read (same rule). */
export async function readableBoardPagePictures(
  userId: string,
  ids: readonly string[]
): Promise<Array<{ id: string; metadata: unknown; contentRevision: number }>> {
  if (ids.length === 0) return [];
  return scopedDb(AccessContext.operator({ userId })).findMany<{
    id: string;
    metadata: unknown;
    contentRevision: number;
  }>(documents, {
    where: inArray(documents.id, [...ids]),
    columns: { id: true, metadata: true, contentRevision: true },
  });
}
