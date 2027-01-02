/**
 * Pod admin's frames read through THE frame read door (Surfaces P6a):
 * `surfaces.frameRead`, the tRPC twin of Hub `POST /api/hub/frame/read`.
 * Every `synap:query` of a running frame (a stored HTML page, an HTML cell,
 * a module cell) is forwarded there with the surface the frame draws; the
 * pod checks it against what that surface declares, runs it as the viewer
 * and logs it. The console no longer maps an op to a procedure itself.
 *
 * The lens is the door's: a cell reads in the host's space (`workspaceId`),
 * a page in its own space (the door ignores any other). A cell on a project
 * (the space map on a project's page) also names the project (`projectId`,
 * frame contract 7): the door reads each space op in every space of the
 * project the caller reads. The params go as the frame host picked them;
 * never a `workspaceId` or `projectId` among them.
 *
 * A cell drawn for a document (the document page's editor) also names that
 * document (`documentId`, frame contract 68) on the one read about it,
 * `comments.threads`: the host's word, as its room is, never the frame's.
 *
 * A cell may instead carry the host's project FILTER (`projectFilter`, frame
 * contract 18): the read stays in the one space and answers only what is
 * filed in that project. The host stamps it, never the cell's params; it is
 * never sent with a project lens (a read that names both is refused, not
 * narrowed).
 *
 * Each read also carries its frame LOAD (`loadId`, `depth`: the leaf's
 * `read-load.ts`, stamped by the frame host): the door logs them to measure
 * reads per load, never uses them for access. A read with no load (a caller
 * outside a frame host) sends neither.
 *
 * A refusal (403 `FRAME_READ_UNDECLARED` / `FRAME_SPACE_FORBIDDEN`, 400
 * `FRAME_READ_UNKNOWN_OP`, 404) throws: the frame host answers the frame with
 * the error, never with an empty answer.
 */

import {
  CELL_FRAME_NO_READS,
  isCellBridgePersonOnlyReadOp,
  type CellBridgeParamValue,
  type CellBridgeReadLoad,
  type CellBridgeReadOp,
  type CellFrameReview,
  type FileMediaRow,
} from "@synap-core/types/cell-bridge";
import type { BridgeClient } from "./html-bridge-reads";
import {
  cachedFrameRead,
  type FrameReadCache,
  type FrameReadInput,
} from "./frame-read-cache";
import type { KeptPageReads } from "./kept-page-reads";
import { frameMediaFile } from "./frame-media";

/** The host's lens: its space, and the project a cell on a project reads across. */
export interface FrameReadLens {
  workspaceId: string | null;
  projectId?: string | null;
  /** This space, only what is filed in this project (a cell with a space). */
  projectFilter?: string | null;
  /**
   * A review surface only (a kept cell version, previewed): the PERSON chose
   * "Run with my data" after the permissions card. The door then answers the
   * reads that version declares, as the viewer; without it the pod refuses
   * every read of a review surface (`FRAME_READ_REVIEW_SAMPLE_ONLY`) and the
   * host answers from sample data (`review-mode.ts`).
   */
  withMyData?: boolean;
  /**
   * The document the host draws this cell for (frame contract 68): the
   * page's own, whose room it relays (`room.documentId`). It rides only the
   * read about that document (`comments.threads`), never as the frame's
   * word: the door reads that document's comments, not one the frame names.
   */
  documentId?: string | null;
  /**
   * The command bar's pod-wide read (frame contract 39): the frame asked
   * (`lens: "pod"`) and its host is the command bar slot's
   * (`createModuleFrameHost` `podLens`). The door reads the viewer's whole
   * floor, and refuses it for any cell but the command bar's.
   */
  podWide?: boolean;
}

/**
 * The surface a frame draws, as the door names it. `cell-version`: one kept
 * version of a cell (a draft, the live one, an earlier one), previewed on the
 * cell's page in Display; it reads in the cell's own space, only what THAT
 * version declares (backend#1676).
 */
export type FrameSurface =
  | { kind: "cell"; typeKey: string }
  | { kind: "document"; id: string }
  | { kind: "cell-version"; cellId: string; version: number }
  /**
   * A local pack's cell (`local-pack/`): code from the person's own
   * computer that the pod never stored, read as THEIR unsaved draft (the
   * door's preview surface: it reads with their access, in the host's lens,
   * logged as a preview). One draft id per tab (a uuid the door claims for
   * them on first read).
   */
  | { kind: "draft"; draftId: string };

/**
 * A surface by value, as ONE string (`cell:<typeKey>`, `document:<id>`,
 * `cell-version:<cellId>@<version>`, `draft:<draftId>`): what a frame keys its bridge on (a
 * caller's new but equal object keeps it) and marks itself with. Both frames
 * (page and module) key on it; {@link frameSurfaceOfKey} reads it back.
 */
export function frameSurfaceKey(surface: FrameSurface): string {
  switch (surface.kind) {
    case "cell":
      return `cell:${surface.typeKey}`;
    case "document":
      return `document:${surface.id}`;
    case "cell-version":
      return `cell-version:${surface.cellId}@${surface.version}`;
    case "draft":
      return `draft:${surface.draftId}`;
  }
}

/** The surface a {@link frameSurfaceKey} names, or null for any other string. */
export function frameSurfaceOfKey(key: string): FrameSurface | null {
  const colon = key.indexOf(":");
  const kind = key.slice(0, colon);
  const rest = key.slice(colon + 1);
  if (colon <= 0 || rest === "") return null;
  if (kind === "cell") return { kind: "cell", typeKey: rest };
  if (kind === "document") return { kind: "document", id: rest };
  if (kind === "draft") return { kind: "draft", draftId: rest };
  if (kind !== "cell-version") return null;
  const at = rest.lastIndexOf("@");
  const version = Number(rest.slice(at + 1));
  return at > 0 && Number.isInteger(version) && version > 0
    ? { kind: "cell-version", cellId: rest.slice(0, at), version }
    : null;
}

/**
 * Did the person choose "Run with my data" for a frame in review? Only a
 * candidate of this pod, and only `withMyData === true` (`review-mode.ts`).
 */
export function reviewRunsOnMyData(
  review: CellFrameReview | null | undefined
): boolean {
  return review?.source === "pod" && review.withMyData === true;
}

/**
 * A review by value: "" out of review, else its source and whether it runs
 * on the person's data. A frame keys its bridge and its link door on it.
 */
export function frameReviewKey(
  review: CellFrameReview | null | undefined
): string {
  if (!review) return "";
  return `${review.source}:${reviewRunsOnMyData(review) ? "mine" : "sample"}`;
}

/** The lens field a review carries to the door: the opt-in, only when given. */
export function reviewLens(
  review: CellFrameReview | null | undefined
): Pick<FrameReadLens, "withMyData"> {
  return reviewRunsOnMyData(review) ? { withMyData: true } : {};
}

export type FrameRead = (
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>,
  load?: CellBridgeReadLoad,
  /** Only from a command bar's host whose frame asked (frame contract 39). */
  lens?: { podWide: true }
) => Promise<unknown>;

/** The code the door answers (400) to a project filter it cannot narrow a read to. */
export const FRAME_PROJECT_FILTER_UNSUPPORTED =
  "FRAME_PROJECT_FILTER_UNSUPPORTED";

/**
 * Whether a failed frame read is the door REFUSING the host's project filter
 * (`FRAME_PROJECT_FILTER_UNSUPPORTED`, typed as `data.reasonCode` by the
 * pod's error formatter). Any other failure is not this refusal: the page
 * says "can't be narrowed" only when the pod said so.
 */
export function isProjectFilterRefusal(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const data = (err as { data?: unknown }).data;
  return (
    !!data &&
    typeof data === "object" &&
    (data as { reasonCode?: unknown }).reasonCode ===
      FRAME_PROJECT_FILTER_UNSUPPORTED
  );
}

/**
 * One frame read, through the door. `cache`: the console's query cache, which
 * keeps a map's answer between visits (`frame-read-cache.ts`); absent, every
 * read goes to the pod.
 */
export function readThroughFrameDoor(
  client: BridgeClient,
  surface: FrameSurface,
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>,
  lens: FrameReadLens,
  cache?: FrameReadCache | null,
  /** The frame load this read belongs to (logged, never used for access). */
  load?: CellBridgeReadLoad,
  /** A running page's kept reads: the kept answer at once, refreshed behind it. */
  kept?: KeptPageReads | null
): Promise<unknown> {
  // The door answers 400 to a project lens with a project filter: refuse here
  // too, loudly, never by quietly reading the whole space.
  if (surface.kind === "cell" && lens.projectId && lens.projectFilter) {
    return Promise.reject(
      new Error(
        "A frame cannot carry a project lens (projectId) and a project filter (projectFilter) together."
      )
    );
  }
  const input = {
    surface,
    op,
    params,
    // A cell reads in the host's lens; a page and a cell version read in
    // their own space.
    ...(surface.kind === "cell" && lens.podWide === true
      ? // Pod-wide (the command bar): the page's space only names which
        // cell row is meant; no project narrows it (the door refuses both).
        { workspaceId: lens.workspaceId, podWide: true }
      : surface.kind === "cell" || surface.kind === "draft"
        ? {
            workspaceId: lens.workspaceId,
            ...(lens.projectId ? { projectId: lens.projectId } : {}),
            ...(lens.projectFilter
              ? { projectFilter: lens.projectFilter }
              : {}),
            // The document the host draws the cell for, on the read about it
            // only: every other read keeps its input (and its cache key).
            ...(op === "comments.threads" && lens.documentId
              ? { documentId: lens.documentId }
              : {}),
          }
        : {}),
    // Only a review surface carries the person's opt-in, and only when given.
    ...(surface.kind === "cell-version" && lens.withMyData === true
      ? { withMyData: true }
      : {}),
    // The frame load this read belongs to (logged, never used for access;
    // `frameReadQueryKey` leaves it out of the cache key).
    ...(load ? { loadId: load.loadId, depth: load.depth } : {}),
  };
  const run = (asked: FrameReadInput) =>
    client.surfaces.frameRead.query(asked as typeof input);
  // A video or a sound: the door says the person may play it, then this host
  // fetches it. Never kept: a file of 200 MB has no place in a query cache.
  if (op === "files.media") {
    return run(input as FrameReadInput).then((row) =>
      frameMediaFile(row as FileMediaRow)
    );
  }
  // A running page keeps its answers between visits (`kept-page-reads.ts`);
  // never a review surface's (sample or opt-in reads, not the page's own),
  // and never a read the frame asks with its own `version`: that one wants
  // the pod's own "unchanged". Never a live source's: its service forbids
  // keeping it, and its Retry must reach the pod.
  if (
    kept &&
    surface.kind !== "cell-version" &&
    !("version" in params) &&
    !isCellBridgePersonOnlyReadOp(op)
  ) {
    return kept.read(input as FrameReadInput, run);
  }
  return cachedFrameRead(cache, input as FrameReadInput, run);
}

/**
 * The read a frame host hands its bridge. A frame whose surface the host
 * cannot name cannot be checked by the door, so it reads nothing: every read
 * is answered with the frame's "cannot read here" error.
 */
export function frameReadFor(
  client: BridgeClient,
  surface: FrameSurface | null | undefined,
  lens: FrameReadLens,
  cache?: FrameReadCache | null,
  kept?: KeptPageReads | null
): FrameRead {
  if (!surface) {
    return async () => {
      throw new Error(CELL_FRAME_NO_READS);
    };
  }
  return (op, params, load, asked) =>
    readThroughFrameDoor(
      client,
      surface,
      op,
      params,
      asked?.podWide ? { ...lens, podWide: true } : lens,
      cache,
      load,
      kept
    );
}
