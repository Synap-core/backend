/**
 * THE DOOR of a block a client opens elsewhere, and the words of an image it
 * names instead of showing (plan 34bf6393 §4, preview 40e45d6c; founder,
 * 6 Dec 2026). The door is the `unsupported` placeholder (`./block-placeholder`)
 * for a client that KNOWS why it does not draw the block: it keeps the block's
 * name and opens it where it draws, and says why in one line:
 *
 *   needs-read  a live block whose data this client cannot read yet;
 *   own-page    a block that runs as its own page (a generated or installed
 *               cell: a sandboxed frame cannot hold a frame);
 *   web-page    an embedded web page (the client loads nothing from the web):
 *               its act opens the page, after the host asks;
 *   layout      a view whose layout this client does not draw.
 *
 * An image is either from the web (named, never fetched: a remote load leaks
 * who is reading), a stored image whose read failed (retry), or one the reader
 * may not read (no act). A stored image that reads is simply drawn.
 *
 * The words are `./block-copy` (en + fr); which reason applies and how "Open"
 * opens are each client's. Pure.
 */
import type { Locale } from "../i18n/index.js";
import { lensBlockT, type en } from "./block-copy.js";

export const BLOCK_DOOR_REASONS = [
  "needs-read",
  "own-page",
  "web-page",
  "layout",
] as const;
export type BlockDoorReason = (typeof BLOCK_DOOR_REASONS)[number];

/** The one act each reason offers: open the thing where it draws, or open the web page. */
export const BLOCK_DOOR_ACT = {
  "needs-read": "open",
  "own-page": "open",
  "web-page": "open-page",
  layout: "open",
} as const satisfies Record<BlockDoorReason, "open" | "open-page">;
export type BlockDoorAct = (typeof BLOCK_DOOR_ACT)[BlockDoorReason];

/** The why of each reason: a new reason without its words fails the build. */
export const BLOCK_DOOR_WHY_KEY = {
  "needs-read": "block.door.why.needsRead",
  "own-page": "block.door.why.ownPage",
  "web-page": "block.door.why.webPage",
  layout: "block.door.why.layout",
} as const satisfies Record<BlockDoorReason, keyof typeof en>;

const DOOR_ACT_KEY = {
  open: "block.placeholder.open",
  "open-page": "block.door.openPage",
} as const satisfies Record<BlockDoorAct, keyof typeof en>;

/** What the door says for `reason`: why, and its one act with that act's label. */
export interface BlockDoorWords {
  reason: BlockDoorReason;
  why: string;
  act: { kind: BlockDoorAct; label: string };
}

/** The door's words for `reason`, in `locale` (else the ambient catalog locale). */
export function blockDoor(
  reason: BlockDoorReason,
  locale?: Locale
): BlockDoorWords {
  const t = lensBlockT(locale);
  const act = BLOCK_DOOR_ACT[reason];
  return {
    reason,
    why: t(BLOCK_DOOR_WHY_KEY[reason]),
    act: { kind: act, label: t(DOOR_ACT_KEY[act]) },
  };
}

export const BLOCK_IMAGE_STATES = ["web", "failed", "no-access"] as const;
export type BlockImageState = (typeof BLOCK_IMAGE_STATES)[number];

/** The one act each image state offers: open it, try again, or none. */
export const BLOCK_IMAGE_ACT = {
  web: "open",
  failed: "retry",
  "no-access": null,
} as const satisfies Record<BlockImageState, "open" | "retry" | null>;
export type BlockImageAct = NonNullable<
  (typeof BLOCK_IMAGE_ACT)[BlockImageState]
>;

const IMAGE_LINE_KEY = {
  web: "block.image.why.web",
  failed: "block.image.failed",
  "no-access": "block.image.noAccess",
} as const satisfies Record<BlockImageState, keyof typeof en>;

const IMAGE_ACT_KEY = {
  open: "block.image.open",
  retry: "block.placeholder.retry",
} as const satisfies Record<BlockImageAct, keyof typeof en>;

/** What an image that is not drawn says: its one line, and its one act (or none). */
export interface BlockImageWords {
  state: BlockImageState;
  line: string;
  act: { kind: BlockImageAct; label: string } | null;
}

/** An image's words in `state`, in `locale` (else the ambient catalog locale). */
export function blockImage(
  state: BlockImageState,
  locale?: Locale
): BlockImageWords {
  const t = lensBlockT(locale);
  const act = BLOCK_IMAGE_ACT[state];
  return {
    state,
    line: t(IMAGE_LINE_KEY[state]),
    act: act ? { kind: act, label: t(IMAGE_ACT_KEY[act]) } : null,
  };
}
