/**
 * The host's side of a MODULE frame: one `message` handler per running frame.
 * ONE implementation for every host (the desktop's ViewFrame, pod admin's
 * module frame); each host supplies only its frame's window, its lens, the
 * frame's identity, its read and write doors, and what to do with the
 * frame's requests (`on.*`). Pure, like the rest of this leaf: no React, no
 * DOM types, no fetch, so every rule is testable with a fake window.
 *
 * Ported from synap-app `ViewFrame.tsx` (its message switch) with the page
 * host's rules (`createCellBridgeHost`, `host.ts`), which are now the rules
 * of both:
 *
 * A message is handled only when ALL hold:
 *   - its `source` is THIS frame's window (`frameWindow()`);
 *   - its `origin` is "null": the opaque origin of the sandboxed srcdoc;
 *   - it parses (`parseCellFrameMessage`).
 *
 * Then:
 *   - `synap:ready` → `synap:init` once, with the host's context (`init()`).
 *     One load sends ready twice (the init queue, then the SDK's onInit), so a
 *     repeat is ignored. A srcdoc reload keeps the same `contentWindow`, so
 *     this host cannot tell one load from the next: ONE host per frame load —
 *     a host that reloads its frame makes a new host (ViewFrame, pod admin's
 *     module frame);
 *   - `synap:mounted` → `on.status({ state: "ready" })`, once;
 *   - `synap:error` → `on.status({ state: "error", message })`;
 *   - `synap:resize` → `on.resize(height)`;
 *   - a read: only an op of `CELL_BRIDGE_READ_OPS`, refused when it reads one
 *     space and the frame has none (`cellBridgeReadRefusal`), with only its
 *     own params (`pickBridgeParams`), at most 8 in flight, an answer of at
 *     most 1 M characters (`cellBridgeAnswer`); a failed read is an ERROR;
 *     a read asked again while it runs (the page SDK's retry) is read,
 *     counted and answered once (`cellBridgeReadKey`); every read handed to
 *     `read` carries this load's id and its depth (`read-load.ts`, observe
 *     only: one warning per load past `CELL_BRIDGE_DEFAULT_READ_BUDGET`,
 *     naming `surfaceLabel`, never a refusal; a review's sample read reaches
 *     no door and is not measured);
 *   - a write: refused, every one, while the frame draws a proposed state
 *     (its init carries `proposed`, contract v9: a pending request is
 *     read-only, deciding it is the host's bar); refused for a page and for
 *     a frame without a type (`cellBridgeWriteRefusal`), only an op of
 *     `CELL_BRIDGE_WRITE_OPS` with a checked payload
 *     (`pickBridgeWritePayload`), stamped by the HOST with
 *     `viewContext`, `source: "user"` and its lens; the frame reads what the
 *     pod answered (approved, proposed or denied), never an optimistic yes;
 *     a person-gesture op (`act`, frame contract 23) only from a frame its
 *     host lets act (`acts`), every other frame is denied `CELL_FRAME_NO_ACTS`;
 *   - `synap:context` → the host's context (`context()`, frame contract v3),
 *     or an error when the host gives none;
 *   - REVIEW MODE (`review`, `review-mode.ts`): a cell not approved yet.
 *     Every write is denied first (`CELL_FRAME_REVIEW_WRITE_REFUSED`);
 *     navigate, open-panel and surface:open reach no `on.*` (links off); it
 *     reads only `review.sample`, never `read`, unless it is this pod's and
 *     the person chose "Run with my data" (`cellFrameReviewRead`);
 *   - `synap:hotkey` (`frame-hotkeys.ts`: the command bar's chord, the only
 *     one a frame forwards) → `on.hotkey`, in review mode too: it carries
 *     nothing out of the frame;
 *   - navigate, toast, open-panel, surface:open, context-update → `on.*`; a
 *     web address is never handed to `on.navigate`: it goes to
 *     `on.openExternal` without its query and fragment, for the host to ask
 *     the reader first.
 *
 * `synap:hello` hands over the document's reply port (`frame-channel.ts`).
 * Every answer goes on that port, only while the frame is still this host's:
 * never to the frame's window with targetOrigin "*", which a document that
 * navigated the frame away would still receive (security review H1).
 */

import {
  CELL_BRIDGE_MAX_IN_FLIGHT,
  cellBridgeAnswer,
  cellBridgeContextAnswer,
  cellBridgeErrorText,
  cellBridgeFailure,
  cellBridgeReadKey,
  type CellBridgeEventLike,
  type CellBridgeTarget,
} from "./host.js";
import {
  cellBridgeErrorCode,
  cellBridgeWriteErrorCode,
  type CellBridgeErrorCode,
} from "./error-codes.js";
import { cellBridgeUnknownOp, type CellBridgeHostMessage } from "./protocol.js";
import { acceptFrameHello, frameReplyTo } from "./frame-channel.js";
import { frameExternalLink, type FrameExternalLink } from "./frame-links.js";
import { FRAME_UNANSWERED_TYPE } from "./frame-open-calls.js";
import {
  cellBridgeReadRefusal,
  isCellBridgeReadOp,
  pickBridgeParams,
  frameAsksPodLens,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
} from "./read-ops.js";
import {
  CELL_BRIDGE_PERSON_WRITE_OPS,
  cellBridgeWriteRefusal,
  pickBridgeWritePayload,
  type CellBridgeMutateResult,
  type CellBridgeWriteOp,
  type CellBridgeWritePayload,
} from "./write-ops.js";
import {
  parseCellFrameMessage,
  type CellFrameNavigationTarget,
  type CellFrameSurfaceRequest,
  type CellFrameErrorReason,
} from "./messages.js";
import type { CellFrameInitContext } from "./module-frame.js";
import { CELL_BRIDGE_CONTRACT_VERSION } from "./contract-version.js";
import { parseFrameHotkey, type FrameHotkey } from "./frame-hotkeys.js";
import { CELL_FRAME_PROPOSED_WRITE_REFUSED } from "./proposed-input.js";
import {
  CELL_FRAME_REVIEW_WRITE_REFUSED,
  cellFrameReviewRead,
  type CellFrameReview,
  type CellFrameSampleRead,
} from "./review-mode.js";
import type { SurfaceContext } from "./surface-context.js";
import { createFrameLoadMeter, type CellBridgeReadLoad } from "./read-load.js";

/** The lens the host stamps on every read and write: never the frame's. */
export interface CellFrameLens {
  workspaceId: string | null;
  projectId?: string | null;
}

/** Who the frame is: what the pod resolves a write's trust from. */
export interface CellFrameIdentity {
  /** The cell's type key (`cell:<package>:<key>`); a frame with none cannot write. */
  typeKey?: string;
  /** The view the frame draws, when it draws one. */
  viewId?: string;
}

/** One write as the host sends it to the pod: checked, and stamped by the host. */
export type CellFrameWriteRequest = {
  [Op in CellBridgeWriteOp]: {
    op: Op;
    payload: CellBridgeWritePayload<Op>;
    viewContext: { typeKey: string; viewId?: string };
    source: "user";
    lens: CellFrameLens;
  };
}[CellBridgeWriteOp];

/** A frame's state, as the host draws it. */
export type CellFrameStatus =
  | { state: "ready" }
  | { state: "error"; message: string; reason?: CellFrameErrorReason };

export interface CellFrameHostOptions {
  /** The running frame's window, or null when there is none. Read per message. */
  frameWindow: () => CellBridgeTarget | null;
  /** `module` (default) writes through the governed doors; `page` refuses every write. */
  mechanism?: "module" | "page";
  lens: CellFrameLens;
  identity: CellFrameIdentity;
  /** The context `synap:init` carries, read when the frame says ready (the theme is current then). */
  init: () => Omit<CellFrameInitContext, "sdkVersion">;
  /**
   * What the frame is about (`synap:context`, frame contract v3). Absent: the
   * frame reads an error. Throws on a failed read.
   */
  context?: () => SurfaceContext | Promise<SurfaceContext>;
  /**
   * One allowed read, as the viewer. Throws on a failed read. Absent: every
   * read is refused. `load` is this frame load's id and the read's depth
   * (`read-load.ts`), for the host's door to send to the frame read door.
   * `lens` is passed only when this host lets the frame read pod-wide
   * (`podLens`) and the frame asked (`frameAsksPodLens`): the host's door
   * then stamps the frame read door's `podWide`.
   */
  read?: (
    op: CellBridgeReadOp,
    params: Record<string, CellBridgeParamValue>,
    load: CellBridgeReadLoad,
    lens?: { podWide: true }
  ) => Promise<unknown>;
  /**
   * This host is the COMMAND BAR slot's (frame contract 39), or that of a
   * cell that edits a page or slides by hand (78): a frame's
   * `lens: "pod"` on `find.things` or `search.records` reaches `read` as
   * `{ podWide: true }`. Absent (every other host): the ask is dropped and
   * the read stays in the host's lens. The pod still refuses it for any
   * other cell, and for an editor on any read but `palette.search`.
   */
  podLens?: boolean;
  /**
   * The surface the frame draws, as the host names it (pod admin's
   * `frameSurfaceKey`): named in the read-budget warning. Absent: "a frame".
   */
  surfaceLabel?: string;
  /** One checked write, through the pod's governed door. Absent: every write is denied. */
  write?: (request: CellFrameWriteRequest) => Promise<CellBridgeMutateResult>;
  /**
   * The frame may send a person-gesture op (`act`,
   * `CELL_BRIDGE_PERSON_WRITE_OPS`: a block's action, such as answering a
   * question, done AS the person at a door that resolves no view trust).
   * A host sets it only for a cell that declares `act`, which only a
   * renderer bundle from Synap may (`parseDeclaredWrites`). Absent: every
   * such op is denied (`CELL_FRAME_NO_ACTS`), and nothing reaches the pod.
   * A LIST allows those ops alone: a host whose frame needs one (the command
   * bar's `send_line`) must not hand it the others (`act` approves requests).
   */
  acts?: boolean | readonly CellBridgeWriteOp[];
  /**
   * The frame runs a cell that is not approved yet (`review-mode.ts`): no
   * write, no link, and sample reads unless the person opted in to their own
   * data. Absent: the frame is not in review.
   */
  review?: CellFrameReview;
  on?: {
    status?: (status: CellFrameStatus) => void;
    resize?: (height: number) => void;
    /** An in-app place (entity, view, channel, document). Never a web address. */
    navigate?: (target: CellFrameNavigationTarget) => void;
    /**
     * A web address the frame asked to open (`navigate({ type: "url" })`),
     * cut to its origin and path (`frameExternalLink`): the host ASKS the
     * reader first, naming `link.host`, and opens `link.href` only on a yes
     * (security review H2). Absent: the frame cannot open a web address.
     */
    openExternal?: (link: FrameExternalLink) => void;
    toast?: (message: string, level: "info" | "error") => void;
    openPanel?: (
      panelType: "entity" | "view" | "document",
      resourceId: string
    ) => void;
    openSurface?: (surface: CellFrameSurfaceRequest) => void;
    contextUpdate?: (meta: Record<string, unknown>) => void;
    /**
     * The reader pressed the command bar's chord inside the frame
     * (`synap:hotkey`): the host opens its command bar. Absent: the chord
     * does nothing.
     */
    hotkey?: (hotkey: FrameHotkey) => void;
  };
}

/** What a frame reads when its host has no read door. */
export const CELL_FRAME_NO_READS = "This view cannot read here.";
/** What a frame reads when its host has no write door. */
export const CELL_FRAME_NO_WRITES = "This view cannot make changes here.";
/** What a frame reads when it sends `act` and its host does not let it act. */
export const CELL_FRAME_NO_ACTS = "This view cannot act for you here.";
const BUSY = "Too many requests at once. Wait for the others to finish.";
const STATUSES = new Set<unknown>(["approved", "proposed", "denied"]);

/** The pod's answer to a write as plain JSON for the frame, or a denial. */
function mutateAnswer(
  id: string,
  result: CellBridgeMutateResult
): CellBridgeHostMessage {
  const status = STATUSES.has(result?.status) ? result.status : "denied";
  const message: Extract<
    CellBridgeHostMessage,
    { type: "synap:mutate:result" }
  > = { type: "synap:mutate:result", id, status };
  if (result?.data !== undefined) {
    const answered = cellBridgeAnswer(id, result.data);
    if (answered.error !== undefined)
      return {
        type: "synap:mutate:result",
        id,
        status: "denied",
        error: answered.error,
      };
    message.data = answered.data;
  }
  if (typeof result?.proposalId === "string")
    message.proposalId = result.proposalId;
  if (typeof result?.error === "string" && result.error.trim())
    message.error = cellBridgeErrorText(new Error(result.error));
  else if (status === "denied" && !STATUSES.has(result?.status))
    message.error = "The pod did not say whether the change was made.";
  // A denial the door typed keeps its code (frame contract 36); never on an
  // approved or proposed answer, and never a code outside the bridge's set.
  const code = cellBridgeWriteErrorCode(result?.code);
  if (message.status === "denied" && code) message.code = code;
  return message;
}

/** The `message` handler for one running module frame (one per frame load). */
export function createCellFrameHost(options: CellFrameHostOptions) {
  let inFlight = 0;
  // The reads running now, by `cellBridgeReadKey`.
  const running = new Set<string>();
  let ready = false;
  let mounted = false;
  const mechanism = options.mechanism ?? "module";
  const review = options.review;
  // In review, sample data unless the person chose "Run with my data".
  const read = cellFrameReviewRead(review, options.read);
  // A sample read reaches no door: it is not a pod read, and not measured.
  const sample = read === options.read ? null : (read as CellFrameSampleRead);
  // This host is one load of its frame: its id, each read's depth.
  const meter = createFrameLoadMeter(options.surfaceLabel);
  // In review, nothing the frame asks leaves it: links reach no host door.
  const on: NonNullable<CellFrameHostOptions["on"]> = review
    ? {
        ...options.on,
        navigate: undefined,
        openExternal: undefined,
        openPanel: undefined,
        openSurface: undefined,
      }
    : (options.on ?? {});

  return async function onMessage(event: CellBridgeEventLike): Promise<void> {
    const frame = options.frameWindow();
    if (!frame || event.source !== frame) return;
    if (event.origin !== "null") return;
    if (acceptFrameHello(frame, event)) return;
    const hotkey = parseFrameHotkey(event.data);
    if (hotkey) {
      on.hotkey?.({ key: hotkey.key, mod: hotkey.mod });
      return;
    }
    const msg = parseCellFrameMessage(event.data);
    if (!msg) return;

    // The asking document's own port, captured before anything runs.
    const answer = frameReplyTo(frame);
    const post = (message: unknown) => {
      // The frame may have been reloaded or torn down meanwhile.
      if (options.frameWindow() !== frame) return;
      answer(message);
    };

    switch (msg.type) {
      case "synap:ready":
        if (ready) return;
        ready = true;
        post({
          type: "synap:init",
          config: {},
          context: {
            ...options.init(),
            sdkVersion: "2",
            // The contract this host answers (from 48): never the host's own word.
            hostContract: CELL_BRIDGE_CONTRACT_VERSION,
          },
        });
        return;
      case "synap:mounted":
        if (mounted) return;
        mounted = true;
        on.status?.({ state: "ready" });
        return;
      case "synap:error":
        on.status?.({
          state: "error",
          message: msg.message,
          ...(msg.reason ? { reason: msg.reason } : {}),
        });
        return;
      case "synap:resize":
        on.resize?.(msg.height);
        return;
      case "synap:navigate": {
        if (msg.target.type !== "url") {
          on.navigate?.(msg.target);
          return;
        }
        const link = msg.target.url ? frameExternalLink(msg.target.url) : null;
        if (link) on.openExternal?.(link);
        return;
      }
      case "synap:toast":
        if (on.toast) on.toast(msg.message, msg.level);
        // Nobody shows it here: the frame's console says so, never silence.
        else post({ type: FRAME_UNANSWERED_TYPE, call: "toast" });
        return;
      case "synap:open-panel":
        on.openPanel?.(msg.panelType, msg.resourceId);
        return;
      case "synap:surface:open":
        on.openSurface?.(msg.surface);
        return;
      case "synap:context-update":
        on.contextUpdate?.(msg.meta);
        return;
      case "synap:context":
        post(await cellBridgeContextAnswer(msg.id, options.context));
        return;
      case "synap:query": {
        const fail = (error: string, code?: CellBridgeErrorCode) =>
          post({
            type: "synap:query:result",
            id: msg.id,
            error,
            ...(code ? { code } : {}),
          });
        if (!isCellBridgeReadOp(msg.operation)) {
          fail(cellBridgeUnknownOp(msg.operation));
          return;
        }
        const refusal = cellBridgeReadRefusal(msg.operation, options.lens);
        if (refusal) {
          fail(refusal);
          return;
        }
        if (!read) {
          fail(CELL_FRAME_NO_READS);
          return;
        }
        const params = pickBridgeParams(msg.operation, msg.params);
        // The pod-wide ask is honoured only by the command bar's host and an editor's.
        const podWide =
          options.podLens === true &&
          frameAsksPodLens(msg.operation, msg.params);
        const key = cellBridgeReadKey(
          msg.id,
          msg.operation,
          podWide ? { ...params, "~podWide": true } : params
        );
        // A copy of a read that is running: the read in flight answers it.
        if (running.has(key)) return;
        if (inFlight >= CELL_BRIDGE_MAX_IN_FLIGHT) {
          fail(BUSY, "TOO_MANY_REQUESTS");
          return;
        }
        inFlight += 1;
        running.add(key);
        const door = sample ? null : options.read;
        const measured = door ? meter.begin() : null;
        try {
          const data =
            door && measured
              ? podWide
                ? await door(msg.operation, params, measured.load, {
                    podWide: true,
                  })
                : await door(msg.operation, params, measured.load)
              : await sample!(msg.operation, params);
          post(cellBridgeAnswer(msg.id, data, msg.operation));
        } catch (err) {
          post(cellBridgeFailure(msg.id, err));
        } finally {
          measured?.end();
          inFlight -= 1;
          running.delete(key);
        }
        return;
      }
      case "synap:mutate": {
        const deny = (error: string) =>
          post({
            type: "synap:mutate:result",
            id: msg.id,
            status: "denied",
            error,
          });
        // A cell under review writes nothing, whatever it asks.
        if (review) {
          deny(CELL_FRAME_REVIEW_WRITE_REFUSED);
          return;
        }
        // A frame drawing a pending request writes nothing (contract v9).
        if (options.init().proposed !== undefined) {
          deny(CELL_FRAME_PROPOSED_WRITE_REFUSED);
          return;
        }
        const refusal = cellBridgeWriteRefusal(msg.operation, {
          mechanism,
          identity: options.identity,
        });
        if (refusal) {
          deny(refusal);
          return;
        }
        const op = msg.operation as CellBridgeWriteOp;
        // A person-gesture op only from a frame its host lets act.
        const mayAct =
          options.acts === true ||
          (Array.isArray(options.acts) && options.acts.includes(op));
        if (CELL_BRIDGE_PERSON_WRITE_OPS.has(op) && !mayAct) {
          deny(CELL_FRAME_NO_ACTS);
          return;
        }
        const picked = pickBridgeWritePayload(op, msg.payload);
        if (!picked.ok) {
          deny(picked.error);
          return;
        }
        if (!options.write) {
          deny(CELL_FRAME_NO_WRITES);
          return;
        }
        if (inFlight >= CELL_BRIDGE_MAX_IN_FLIGHT) {
          deny(BUSY);
          return;
        }
        const { typeKey, viewId } = options.identity;
        inFlight += 1;
        try {
          const result = await options.write({
            op,
            payload: picked.payload,
            viewContext: { typeKey: typeKey!, ...(viewId ? { viewId } : {}) },
            source: "user",
            lens: { ...options.lens },
          } as CellFrameWriteRequest);
          post(mutateAnswer(msg.id, result));
        } catch (err) {
          const code = cellBridgeWriteErrorCode(cellBridgeErrorCode(err));
          post({
            type: "synap:mutate:result",
            id: msg.id,
            status: "denied",
            error: cellBridgeErrorText(err),
            ...(code ? { code } : {}),
          });
        } finally {
          inFlight -= 1;
        }
        return;
      }
    }
  };
}
