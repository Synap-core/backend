/**
 * A LIVE source in a frame (frame contract 62): what `source.live` and
 * `source.image` answer. A service may let the pod SHOW its content and forbid
 * keeping it, analysing it or giving it to an AI; the pod reads it for the
 * signed-in person who opened the page (`CELL_BRIDGE_PERSON_ONLY_READ_OPS`)
 * and keeps nothing.
 *
 * Every state is its own `status`: a failure, a paused source and a service
 * the person has not connected are never an empty list. A page that gets
 * `not_connected` asks its host to connect one
 * (`FRAME_CONNECT_SOURCE_KIND`, `frame-links.ts`).
 */

/** One listed item, shaped by the source's mapping. */
export interface SourceLiveItem {
  id: string;
  title: string;
  /** Its page at the service (https), or null. */
  url: string | null;
  /**
   * The address of its picture, or null when it has none. A frame's policy
   * loads no outside picture: read the bytes with `source.image`. Two items
   * with the same address have the same picture.
   */
  image: string | null;
  fields: Record<string, string | number | boolean>;
}

/** Why a live read failed: its class, the way out, and when to ask again. */
export interface SourceLiveFailure {
  errorClass: string;
  remedy?: string;
  /** ISO time before which asking again gets the same (a rate limit). */
  retryAt?: string;
}

export type SourceLiveAnswer =
  | { status: "ok"; items: SourceLiveItem[]; nextCursor: string | null }
  | { status: "not_connected" }
  | { status: "paused" }
  | { status: "failed"; failure: SourceLiveFailure };

/**
 * The largest picture a frame is handed: its base64 fits the bridge's 1 M
 * answer cap (`CELL_BRIDGE_MAX_ANSWER_CHARS`), inside a `page.read` too.
 */
export const SOURCE_IMAGE_MAX_BYTES = 700 * 1024;

/**
 * `source.image`' answer: the bytes of ONE item's picture, which the frame
 * turns into a blob. `not_listed`: the pod did not list this item for this
 * person in the last minutes (or it has no picture): list it again, then ask.
 */
export type SourceImageAnswer =
  | {
      status: "ok";
      id: string;
      mimeType: string;
      size: number;
      base64: string;
    }
  | { status: "not_connected" }
  | { status: "paused" }
  | { status: "not_listed" }
  | { status: "failed"; reason: string };
