/**
 * The host's side of the page bridge: one `message` handler per running HTML
 * page. ONE implementation for every host (pod admin's `html-frame.tsx`, the
 * desktop's `HtmlPageFrame.tsx`); each host only supplies its frame's window
 * and its own read door. Pure, like the rest of this leaf: no React, no DOM
 * types (the frame is anything with `postMessage`), no fetch — so every
 * refusal is testable with a fake window.
 *
 * A message is answered only when ALL hold:
 *   - its `source` is THIS frame's window (`frameWindow()`), so another frame,
 *     a browser extension or the host app itself can never ask;
 *   - its `origin` is "null": the opaque origin of the sandboxed srcdoc. A
 *     page that navigated its frame to a real address (https://…) no longer
 *     has it, so the bridge is shut to it even before the host notices;
 *   - it parses as a bridge message (`parseCellBridgeMessage`), or it is the
 *     frame's `synap:hello` handing over its reply port (`frame-channel.ts`).
 * Then: `synap:context` is answered with the host's context (`context()`,
 * frame contract v3), or an error when the host gives none; every write is
 * refused (`CELL_BRIDGE_WRITE_REFUSED`); an op outside
 * the shared table is refused; an allowed op is read with only its own params
 * (`pickBridgeParams`), by `read` (the viewer's own session, the host's lens).
 * The answer goes back on the PORT the asking document handed over in its
 * hello (`frameReplyTo`), only while the frame is still this host's: never
 * to the frame's window with targetOrigin "*", which a page that navigated
 * its own frame away would still receive (security review H1, 27 Nov 2026).
 *
 * A failed read is answered as an ERROR the page can show, never as an empty
 * answer, with the code the door typed it with (`error-codes.ts`). An answer too large to hand over is an error too, never a cut list.
 * A read the page asks again while it runs (the SDK's retry) is read and
 * counted once, and answered once (`cellBridgeReadKey`).
 *
 * LOADS (`read-load.ts`, observe only): one host is one load of its page. It
 * mints a load id, gives every read it hands to `read` its depth, and passes
 * both as `read`'s third argument (`CellBridgeReadLoad`) for the host's door
 * to log. A review's sample read reaches no door and is not measured. Past
 * `CELL_BRIDGE_DEFAULT_READ_BUDGET` it warns once per load, naming
 * `surfaceLabel`; it never refuses a read for it.
 *
 * REVIEW MODE (`review`, `review-mode.ts`): a page that is not approved yet.
 * A page writes nothing anyway; it reads only `review.sample`, never `read`,
 * unless it is this pod's and the person chose "Run with my data"
 * (`cellFrameReviewRead`).
 */

import {
  CELL_BRIDGE_WRITE_REFUSED,
  cellBridgeUnknownOp,
  parseCellBridgeMessage,
  type CellBridgeHostMessage,
} from "./protocol.js";
import {
  FRAME_NO_CONTEXT,
  parseSurfaceContext,
  type SurfaceContext,
} from "./surface-context.js";
import {
  isCellBridgeReadOp,
  pickBridgeParams,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
} from "./read-ops.js";
import { acceptFrameHello, frameReplyTo } from "./frame-channel.js";
import { cellBridgeErrorCode } from "./error-codes.js";
import { CELL_FRAME_MAX_BYTES } from "./frame-size.js";
import { GRAPH_SKELETON_ANSWER_MAX_CHARS } from "./graph-skeleton.js";
import { FILE_IMAGE_FRAME_ANSWER_MAX_CHARS } from "./room-doors.js";
import { FILE_MEDIA_NO_BYTES, fileMediaAnswer } from "./file-media.js";
import { CELL_BRIDGE_MAX_STRUCTURE_CHARS } from "./write-ops.js";
import {
  cellFrameReviewRead,
  type CellFrameReview,
  type CellFrameSampleRead,
} from "./review-mode.js";
import { createFrameLoadMeter, type CellBridgeReadLoad } from "./read-load.js";

/** What the host posts to: the frame's `contentWindow`. */
export interface CellBridgeTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** The slice of a `MessageEvent` the host reads. */
export interface CellBridgeEventLike {
  source: unknown;
  origin: string;
  data: unknown;
  /** The ports the message transferred: a hello's reply port. */
  ports?: ReadonlyArray<unknown>;
}

export interface CellBridgeHostOptions {
  /** The running frame's window, or null when there is none. Read per message. */
  frameWindow: () => CellBridgeTarget | null;
  /**
   * One allowed read, as the viewer. Throws on a failed read. `load` is this
   * page load's id and the read's depth (`read-load.ts`): the host's door
   * sends them on to the frame read door, which logs them.
   */
  read: (
    op: CellBridgeReadOp,
    params: Record<string, CellBridgeParamValue>,
    load: CellBridgeReadLoad
  ) => Promise<unknown>;
  /**
   * The surface the page draws, as the host names it (pod admin's
   * `frameSurfaceKey`): named in the read-budget warning. Absent: "a frame".
   */
  surfaceLabel?: string;
  /**
   * What the page is about (`window.synap.context()`): the anchor, its space,
   * project and goal, the host's filters and the project's brand. Absent: the
   * page reads an error. Throws on a failed read.
   */
  context?: () => SurfaceContext | Promise<SurfaceContext>;
  /**
   * The page is not approved yet (`review-mode.ts`): sample data unless the
   * person opted in to their own. Absent: the page is not in review.
   */
  review?: CellFrameReview;
}

/**
 * The answer to `synap:context`: the context as plain contract data, or why
 * there is none (no context here, a failed read, something that is not one).
 */
export async function cellBridgeContextAnswer(
  id: string,
  context: (() => SurfaceContext | Promise<SurfaceContext>) | undefined
): Promise<CellBridgeHostMessage> {
  if (!context)
    return { type: "synap:context:result", id, error: FRAME_NO_CONTEXT };
  try {
    const data = parseSurfaceContext(await context());
    return data
      ? { type: "synap:context:result", id, data }
      : {
          type: "synap:context:result",
          id,
          error: "The frame's context could not be handed over.",
        };
  } catch (err) {
    return {
      type: "synap:context:result",
      id,
      error: cellBridgeErrorText(err),
    };
  }
}

/** The largest answer handed to a page: 1 M characters of JSON. */
export const CELL_BRIDGE_MAX_ANSWER_CHARS = 1_000_000;
const STRUCTURE_ANSWER_MAX_CHARS = CELL_BRIDGE_MAX_STRUCTURE_CHARS + 64 * 1024;
/** The answer cap of `documents.get`: the largest page, escaped, and its fields. */
const DOCUMENT_ANSWER_MAX_CHARS = CELL_FRAME_MAX_BYTES * 2 + 64 * 1024;
/**
 * A read whose answer is bounded by its own ceilings, not by the 1 M cap:
 * `graph.skeleton` (every thing of the lens, columnar, at most
 * `GRAPH_SKELETON_MAX_NODES`; `graph-skeleton.ts`), `files.image` and
 * `documents.image` (one image's bytes, at most `FILE_IMAGE_FRAME_MAX_BYTES`;
 * `room-doors.ts`).
 * `documents.get` carries one whole document: an html page may weigh
 * `CELL_FRAME_MAX_BYTES`, and JSON writes a quote, a backslash or a line
 * break as two characters, so a page made of them takes twice its size.
 */
export const CELL_BRIDGE_ANSWER_MAX_CHARS_BY_OP: Readonly<
  Partial<Record<CellBridgeReadOp, number>>
> = {
  "graph.skeleton": GRAPH_SKELETON_ANSWER_MAX_CHARS,
  "files.image": FILE_IMAGE_FRAME_ANSWER_MAX_CHARS,
  // As large as they may be saved (`structure!`), and what is said around them.
  "slides.get": STRUCTURE_ANSWER_MAX_CHARS,
  "pageLayout.get": STRUCTURE_ANSWER_MAX_CHARS,
  "documents.image": FILE_IMAGE_FRAME_ANSWER_MAX_CHARS,
  "documents.get": DOCUMENT_ANSWER_MAX_CHARS,
};

/** The most JSON characters an answer to `op` may take (a write's result: the 1 M cap). */
export function cellBridgeAnswerCap(op?: CellBridgeReadOp): number {
  return (
    (op ? CELL_BRIDGE_ANSWER_MAX_CHARS_BY_OP[op] : undefined) ??
    CELL_BRIDGE_MAX_ANSWER_CHARS
  );
}
/** Reads one page may have in flight at once. */
export const CELL_BRIDGE_MAX_IN_FLIGHT = 8;

const MAX_ERROR_CHARS = 300;

/** A thrown read's message for the page: its own words, capped; never empty. */
export function cellBridgeErrorText(err: unknown): string {
  const message =
    err instanceof Error && err.message.trim()
      ? err.message.trim()
      : "The read failed.";
  return message.length > MAX_ERROR_CHARS
    ? `${message.slice(0, MAX_ERROR_CHARS - 1)}…`
    : message;
}

/**
 * A failed read's answer: its words, and the code the door typed it with
 * (`cellBridgeErrorCode`, frame contract 36) when it is one a frame may read.
 * No code: any other failure, as before.
 */
export function cellBridgeFailure(
  id: string,
  err: unknown
): Extract<CellBridgeHostMessage, { type: "synap:query:result" }> {
  const code = cellBridgeErrorCode(err);
  return {
    type: "synap:query:result",
    id,
    error: cellBridgeErrorText(err),
    ...(code ? { code } : {}),
  };
}

/**
 * The answer as plain JSON data (dates → strings, no functions, no class
 * instances), or the reason it cannot be handed over. `op`: the read it
 * answers, for its own cap (`cellBridgeAnswerCap`); absent: the 1 M cap.
 * `files.media` alone carries a `Blob`, which JSON would drop: its four fields
 * are picked by `fileMediaAnswer`, which holds its own size cap.
 */
export function cellBridgeAnswer(
  id: string,
  data: unknown,
  op?: CellBridgeReadOp
): CellBridgeHostMessage {
  if (op === "files.media") {
    const media = fileMediaAnswer(data);
    return media
      ? { type: "synap:query:result", id, data: media }
      : { type: "synap:query:result", id, error: FILE_MEDIA_NO_BYTES };
  }
  let json: string;
  try {
    json = JSON.stringify(data ?? null);
  } catch {
    return {
      type: "synap:query:result",
      id,
      error: "The answer could not be handed to the page.",
    };
  }
  if (json.length > cellBridgeAnswerCap(op)) {
    const mb = (json.length / 1_000_000).toFixed(1);
    return {
      type: "synap:query:result",
      id,
      error: `The answer is too large to hand to the page (${mb} MB). Ask for fewer items.`,
      code: "ANSWER_TOO_LARGE",
    };
  }
  return { type: "synap:query:result", id, data: JSON.parse(json) as unknown };
}

/**
 * What makes two read messages the SAME read: its id, its op and the params
 * it is read with (`pickBridgeParams`: primitives in the op's own order, so
 * the text is stable). The page SDK asks an unanswered read again with the
 * same message (`sdk.ts` `RETRY_AFTER_MS`, `__synapOnChannelReady`); a host
 * that read each copy again counted one slow read up to five times toward
 * `CELL_BRIDGE_MAX_IN_FLIGHT`, and the cap's error for a copy failed the
 * page's real read while it still ran (document 01593925, 3 Dec 2026). A copy
 * that arrives while its read runs is ignored: the read in flight answers
 * that id. Not the id alone: a module frame's two SDKs (`frame-sdks.ts`)
 * number their calls from 1 each, so two different reads can share an id,
 * and both still run.
 */
export function cellBridgeReadKey(
  id: string,
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>
): string {
  return JSON.stringify([id, op, params]);
}

/** The `message` handler for one running page. */
export function createCellBridgeHost(options: CellBridgeHostOptions) {
  let inFlight = 0;
  // The reads running now, by `cellBridgeReadKey`.
  const running = new Set<string>();
  // In review, sample data unless the person chose "Run with my data".
  const read = cellFrameReviewRead(options.review, options.read);
  // A sample read reaches no door: it is not a pod read, and not measured.
  const sample = read === options.read ? null : (read as CellFrameSampleRead);
  // This host is one load of its page: its id, each read's depth.
  const meter = createFrameLoadMeter(options.surfaceLabel);
  return async function onMessage(event: CellBridgeEventLike): Promise<void> {
    const frame = options.frameWindow();
    if (!frame || event.source !== frame) return;
    if (event.origin !== "null") return;
    if (acceptFrameHello(frame, event)) return;
    const msg = parseCellBridgeMessage(event.data);
    if (!msg) return;

    // The asking document's own port, captured before the read runs.
    const answer = frameReplyTo(frame);
    const reply = (message: CellBridgeHostMessage) => {
      // The frame may have been reloaded or torn down while the read ran.
      if (options.frameWindow() !== frame) return;
      answer(message);
    };

    if (msg.type === "synap:context") {
      reply(await cellBridgeContextAnswer(msg.id, options.context));
      return;
    }
    if (msg.type === "synap:mutate") {
      reply({
        type: "synap:mutate:result",
        id: msg.id,
        status: "denied",
        error: CELL_BRIDGE_WRITE_REFUSED,
      });
      return;
    }
    if (!isCellBridgeReadOp(msg.operation)) {
      reply({
        type: "synap:query:result",
        id: msg.id,
        error: cellBridgeUnknownOp(msg.operation),
      });
      return;
    }
    const params = pickBridgeParams(msg.operation, msg.params);
    const key = cellBridgeReadKey(msg.id, msg.operation, params);
    // A copy of a read that is running: the read in flight answers it.
    if (running.has(key)) return;
    if (inFlight >= CELL_BRIDGE_MAX_IN_FLIGHT) {
      reply({
        type: "synap:query:result",
        id: msg.id,
        error: "Too many reads at once. Wait for the others to finish.",
        code: "TOO_MANY_REQUESTS",
      });
      return;
    }
    inFlight += 1;
    running.add(key);
    const measured = sample ? null : meter.begin();
    try {
      const data = measured
        ? await options.read(msg.operation, params, measured.load)
        : await sample!(msg.operation, params);
      reply(cellBridgeAnswer(msg.id, data, msg.operation));
    } catch (err) {
      reply(cellBridgeFailure(msg.id, err));
    } finally {
      measured?.end();
      inFlight -= 1;
      running.delete(key);
    }
  };
}
