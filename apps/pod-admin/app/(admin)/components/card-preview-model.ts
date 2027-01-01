/**
 * What a card's type mark and its thumbnail say, as pure functions so the
 * rules run in a test (founder, 20 Dec 2026): every card and list row of
 * Documents, Views and Pages carries its type's glyph, its TONE and its type
 * WORD, and a thumbnail that is honest about what it is.
 *
 * Thumbnail states, one at a time:
 *   loading     a skeleton in the SHAPE of the content, only while a real
 *               preview source is still being read, and only for a few
 *               seconds (`PREVIEW_GIVE_UP_MS`): it never spins for ever.
 *   drawn       ONLY where a real preview source gave a picture (a cell
 *               thumb, a renderer thumbnail). Nothing here invents one.
 *   cant-draw   no tile: the card stays compact (its header carries the
 *               type's mark and word). The state of every card whose read
 *               returns no preview source.
 *
 * "Out of date" belongs to generated views, which do not exist yet: it is
 * not a state here.
 */

/** The kinds a card list draws. */
export type CardKind = "document" | "view";

// The tone of a type is the vocabulary's (`resolveObjectTone`,
// `@synap-core/types/vocabulary`), shared with the palette: never mapped here.

/** What a thumbnail's skeleton is shaped like. */
export type SkeletonShape =
  "lines" | "page" | "grid" | "columns" | "calendar" | "canvas";

/**
 * The skeleton's shape for a type: text reads as lines, a page as a header
 * and blocks, a table as a grid, a board as columns, a time layout as a month
 * grid, anything else (whiteboard, bento, graph, files) as an open canvas.
 */
export function skeletonShapeOf(
  kind: CardKind,
  subtype?: string | null
): SkeletonShape {
  const sub = (subtype ?? "").trim();
  if (kind === "document") {
    if (sub === "html" || sub === "slides" || sub === "page") return "page";
    if (sub === "markdown" || sub === "text" || sub === "document")
      return "lines";
    return "canvas";
  }
  switch (sub) {
    case "table":
    case "sheet":
    case "list":
    case "gallery":
    case "grid":
    case "masonry":
      return "grid";
    case "kanban":
    case "pipeline":
      return "columns";
    case "calendar":
    case "gantt":
    case "timeline":
      return "calendar";
    default:
      return "canvas";
  }
}

/** A preview source a card's read gave, or `null` when its read gives none. */
export type PreviewSourceStatus = "pending" | "ready" | "failed";

export type PreviewState = "loading" | "drawn" | "cant-draw";

/** How long a skeleton may stand before it gives up to "can't draw". */
export const PREVIEW_GIVE_UP_MS = 4000;

/**
 * Which state a thumbnail is in. No source = can't draw at once (never a
 * skeleton for something that is not coming); pending = loading until it
 * gives up; ready = drawn; failed = can't draw.
 */
export function resolvePreviewState(
  source: PreviewSourceStatus | null | undefined,
  gaveUp: boolean
): PreviewState {
  if (source === "ready") return "drawn";
  if (source === "pending" && !gaveUp) return "loading";
  return "cant-draw";
}
