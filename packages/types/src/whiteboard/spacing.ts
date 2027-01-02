/**
 * The ONE table of board spacing and readable sizes (board units, tldraw page
 * units at 100%). The place door lays pieces out with it, the layout check
 * (`layout-check.ts`) judges with it; the app reads the same table. Never
 * write one of these numbers a second time.
 */

/** The room between things on a board. */
export const BOARD_SPACING = {
  /** Between two pieces of one group or section. */
  insideGroup: 32,
  /** Between two groups of one placement (the slides of a deck). */
  betweenGroups: 48,
  /** Between two pieces an arrow joins: less does not read as an arrow. */
  alongArrow: 96,
  /** Between what the board holds and a new section or placement beside it. */
  betweenSections: 120,
} as const;

/** The kinds of piece that have a smallest readable size. */
export type BoardPieceKind =
  "record" | "file" | "page" | "view" | "document" | "note";

interface Size {
  readonly w: number;
  readonly h: number;
}

/**
 * Per kind of piece: `min`, the smallest size at which what it holds can be
 * read, and `good`, the size to ask for.
 *
 *  - `record`: under 136 high a card drops its facts.
 *  - `file` (a picture or file card): the app itself fits a picture's card
 *    down to 160 wide, and both doors make it 240 x 160, so `min` is not
 *    above what they produce.
 *  - `page` (an HTML or web page): at 170 high and under, no preview.
 *  - `view`, `document`: estimates, no limit in the app's code.
 *  - `note`: the sticky tool's own size.
 */
export const BOARD_PIECE_SIZES: Readonly<
  Record<BoardPieceKind, { readonly min: Size; readonly good: Size }>
> = {
  record: { min: { w: 200, h: 136 }, good: { w: 240, h: 160 } },
  file: { min: { w: 160, h: 160 }, good: { w: 320, h: 240 } },
  page: { min: { w: 240, h: 171 }, good: { w: 360, h: 240 } },
  view: { min: { w: 480, h: 320 }, good: { w: 600, h: 400 } },
  document: { min: { w: 300, h: 240 }, good: { w: 360, h: 300 } },
  note: { min: { w: 240, h: 160 }, good: { w: 240, h: 160 } },
};

/** At this height and under, an HTML page draws as a label, not a preview. */
export const BOARD_PAGE_LABEL_MAX_HEIGHT = 130;

/** The window a board is assumed to be seen whole in. */
export const BOARD_SEEN_IN: Size = { w: 1320, h: 640 };
/** A title's size on a card, and the least it may be drawn at to be read. */
export const BOARD_TITLE_SIZE = 14;
export const BOARD_TITLE_MIN_SIZE = 10;
/** The most columns a section is asked for, or tried with. */
export const BOARD_MAX_COLUMNS = 12;
/** How much larger than its kind's size the main piece is. */
export const BOARD_MAIN_SCALE = 1.5;
