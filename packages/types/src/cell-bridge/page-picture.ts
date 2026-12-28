/**
 * The picture of an HTML page in a frame (`documents.picture`, frame contract
 * 64): the small JPEG the pod draws of each version, so a card shows the page
 * without running it. The answer is for the version the viewer reads now (a
 * project guest: the released one), never an older one passed off as it.
 */

/** Why a page has no picture. A word the host says in its own copy. */
export const PAGE_PICTURE_NONE_REASONS = [
  /** The document is not an HTML page. */
  "not-a-page",
  /** This pod draws no pictures. */
  "off",
  /** The pod tried to draw this version and could not; it tries again later. */
  "failed",
  /** The stored picture is over what the read hands to a frame. */
  "too-large",
  /** A released version the pod never drew (it draws the current one). */
  "not-drawn",
] as const;
export type PagePictureNoneReason = (typeof PAGE_PICTURE_NONE_REASONS)[number];

/**
 * `documents.picture`' answer. `pending`: the pod is drawing it, ask again in
 * a while. `versionId` names the version's CONTENT (its checksum, the same id
 * a board's shape carries as `previewId`): it changes when the page changes,
 * and two versions with the same content share it.
 */
export type PagePictureAnswer =
  | {
      status: "ready";
      versionId: string;
      width: number;
      height: number;
      /** `data:image/jpeg;base64,…`: a frame loads no pod address. */
      dataUrl: string;
    }
  | { status: "pending" }
  | { status: "none"; reason: PagePictureNoneReason };
