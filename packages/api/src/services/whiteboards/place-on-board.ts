/**
 * placeOnBoard — the ONE governed door for an agent (or a person) to put
 * things on a whiteboard and to change or remove what is there.
 *
 * Doors: Hub `POST /api/hub/whiteboards/:viewId/placements` (and
 * `POST /api/hub/whiteboards/placements`, the board named by its PLACE and
 * made by the first placement), MCP `synap_place_on_board` (`viewId` or
 * `place`), the builtin `output.generate` verb, and the
 * `whiteboard/*` proposal executors (approval replays `applyPlacement` /
 * `applyShapeChanges`). Nothing else writes board records from the server;
 * the old `board:place` socket fan-out is retired (it duplicated shapes on
 * every open browser and lost them when none was open).
 *
 * FLOOR: the board's own room (`resolveBoardView`, shared with the read door):
 * `edit` on `resolveDocumentRoomAccess`; a key bound to a space only reaches
 * that space's boards, and a caller naming the space it acts in
 * (`workspaceId`) is refused on a board of another space.
 *
 * GOVERNANCE (founder decision, 13 Nov 2026), through `checkPermissionOrPropose`:
 *  - CREATE (`whiteboard/place`, classed reversible): by default applied at
 *    once; an agent's shapes are marked `meta.pending` (the person keeps or
 *    rejects them on the board) with `meta.placedBy` / `meta.placedAt`. Where
 *    the person made it a proposal, nothing is written until approval.
 *  - CHANGE (`whiteboard/update_shapes`, disruptive) and REMOVE
 *    (`whiteboard/delete_shapes`, destructive): proposals by default.
 *    ARRANGE (existing pieces put in sections, `planBoardArrange`) becomes
 *    changes to shapes and is governed as such.
 *  - An agent's change to ITS OWN pieces the person has not kept (founder,
 *    28 Dec 2026) is judged as a placement, so it applies at once by default.
 *    The board says whose they are, and whether the person moved, resized or
 *    edited one since (`ownPendingBlockers`), here and again under the board's
 *    lock; one such piece, or one other, sends the whole change to the gates
 *    above, as before. A piece the person changed stays pending.
 *
 * WRITE: the realtime bridge `POST /yjs/:roomId/apply` (open room: one Y
 * transaction, saved at once; closed: the stored file, under the room's lock).
 * Ids are fixed by the placement key, so a retry REPLACES.
 *
 * A refusal is a `BoardPlaceError` with a reason (`BOARD_PLACE_FAILURES`);
 * a failed read or write is never reported as done.
 */

import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  and,
  inArray,
  cellInstances,
  entities,
  views,
  automations,
  getActingAgentUserId,
  ownerPrivateVisibleWhere,
  latestPagePreview,
} from "@synap/database";
import { readHtmlPage } from "../document-patch/html-page-check.js";
import {
  AUTOMATION_CELL_BY_MODE,
  BOARD_NAMED_TWICE_MESSAGE,
  BOARD_PLACE_FAILURES,
  BOARD_IMAGE_CALL_MAX_BYTES,
  BOARD_IMAGE_ONE_SOURCE_MESSAGE,
  BoardApplyError,
  BoardBuildError,
  EMBED_CELL_GRID_SIZE,
  HTML_CELL_KEY,
  URL_CELL_KEY,
  assertBoardLinks,
  boardAfterArranging,
  boardPlacementContext,
  boxesBeforeArranging,
  buildPlacementRecords,
  planBoardApply,
  describeOwnPendingBlockers,
  duplicateShapeIds,
  ownPendingBlockers,
  placedShapeId,
  planBoardArrange,
  structureOf,
  type BoardArrange,
  type BoardArrangePlan,
  type BoardLayoutReport,
  type BoardPlaceFailure,
  type BoardPlacePartResult,
  type BoardPlace,
  type BoardPlacedBy,
  type BoardPlacementOptions,
  type BoardPlacementTouch,
  type BoardRecord,
  type BoardResourceRef,
  type BoardShapeChange,
  type PlaceOnBoardRequest,
  type PlaceOnBoardResult,
  type PlaceableBoardResource,
  type PlacementBox,
} from "@synap-core/types/whiteboard";
import type {
  YjsRoomApplyError,
  YjsRoomApplyReply,
  YjsRoomApplyRequest,
} from "@synap/events/realtime-schemas";
import {
  classifyEmbedUrl,
  embedUrlRefusalMessage,
} from "@synap-core/types/embed-url";
import { bridgeRequestHeaders } from "../../utils/chat-realtime-broadcast.js";
import { podPublicOrigin } from "../../utils/deep-links.js";
import type { PermissionResult } from "../../utils/permission-check.js";
import type { CompleteMaterializedRecord } from "../proposals/stamp-materialized.js";
import {
  BoardSceneReadError,
  loadBoardRecords,
  resolveBoardView,
  type ResolvedBoard,
} from "./read-board-scene.js";
import {
  LAYOUT_NOT_WRITTEN,
  boxesAfterWrite,
  layoutAfterWrite,
} from "./board-layout.js";
import { ScopedBoardError, resolveBoardOfPlace } from "./scoped-board.js";
import {
  createHtmlCellInstance,
  insertCellInstance,
} from "../cells/create-cell-instance.js";
import {
  checkBoardSvg,
  readBoardImageFile,
  readableBoardDocuments,
  readableBoardPagePictures,
  svgDataUrl,
} from "./board-pieces.js";

const logger = createLogger({ module: "place-on-board" });

/** How long the bridge write may take before it is a failure (ms). */
export const BOARD_APPLY_TIMEOUT_MS = 20_000;

export class BoardPlaceError extends Error {
  readonly status: (typeof BOARD_PLACE_FAILURES)[BoardPlaceFailure];
  constructor(
    readonly reason: BoardPlaceFailure,
    message: string
  ) {
    super(message);
    this.name = "BoardPlaceError";
    this.status = BOARD_PLACE_FAILURES[reason];
  }
}

/** A place-door refusal as a tRPC error (the one status → code map). */
export function boardPlaceErrorToTrpc(err: BoardPlaceError): TRPCError {
  const code =
    err.status === 404
      ? "NOT_FOUND"
      : err.status === 403
        ? "FORBIDDEN"
        : err.status === 409
          ? "CONFLICT"
          : err.status === 400
            ? "BAD_REQUEST"
            : err.status === 504
              ? "TIMEOUT"
              : "INTERNAL_SERVER_ERROR";
  return new TRPCError({
    code,
    message: `${err.message} (reason: ${err.reason})`,
  });
}

/** The read door's reasons, as the place door words them. */
function fromReadError(err: BoardSceneReadError): BoardPlaceError {
  const reason: BoardPlaceFailure =
    err.reason === "live_unavailable" || err.reason === "stored_unavailable"
      ? "unavailable"
      : err.reason === "live_unreadable" || err.reason === "stored_unreadable"
        ? "unreadable"
        : err.reason;
  return new BoardPlaceError(reason, err.message);
}

async function readBoard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BoardSceneReadError) throw fromReadError(err);
    throw err;
  }
}

function realtimeUrl(): string {
  return process.env.REALTIME_URL || "http://localhost:4001";
}

// ── The one write: the realtime bridge ──────────────────────────────────────

/**
 * Write to the board (`POST /yjs/:roomId/apply`): create records, patch and
 * remove shapes, decided against the board AS IT IS under the room's lock.
 * Any answer but a 200 is a refusal with a reason; a realtime server that
 * does not answer is `unavailable`; one that answers too late is `timeout`
 * (the write MAY have landed). Retry is safe either way (records replace
 * themselves by id while pending; a shape kept or changed is never reset).
 */
export async function applyToBoard(
  board: Pick<ResolvedBoard, "roomId" | "documentId">,
  request: Omit<YjsRoomApplyRequest, "documentId">
): Promise<YjsRoomApplyReply> {
  let res: Response;
  try {
    res = await fetch(
      `${realtimeUrl()}/yjs/${encodeURIComponent(board.roomId)}/apply`,
      {
        method: "POST",
        headers: bridgeRequestHeaders(),
        body: JSON.stringify({ ...request, documentId: board.documentId }),
        signal: AbortSignal.timeout(BOARD_APPLY_TIMEOUT_MS),
      }
    );
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    logger.warn(
      { err, roomId: board.roomId, timedOut },
      "board apply: realtime did not answer"
    );
    throw timedOut
      ? new BoardPlaceError(
          "timeout",
          "The realtime server did not answer in time. The write may or may not have landed: retry is safe (the same call replaces itself, a shape you kept is never reset)."
        )
      : new BoardPlaceError(
          "unavailable",
          "The realtime server could not be reached, so nothing was written. Retry shortly: the same call replaces itself."
        );
  }
  const body = (await res.json().catch(() => null)) as
    (YjsRoomApplyReply & Partial<YjsRoomApplyError>) | null;
  if (res.ok && body?.applied === true) {
    const moves =
      (request.move?.length ?? 0) + (request.own?.move?.length ?? 0);
    // An older realtime server drops the field: it moved none of them.
    if (moves > 0 && body.moved === undefined) {
      throw new BoardPlaceError(
        "unavailable",
        "The realtime server does not know how to put a piece in another section yet, so no piece was arranged. Retry shortly: the same call replaces what it placed."
      );
    }
    return body;
  }
  const reason = body?.reason;
  if (
    reason === "load_failed" ||
    reason === "not_found" ||
    reason === "save_failed" ||
    reason === "bad_request" ||
    reason === "shape_not_found" ||
    reason === "not_own_pending" ||
    reason === "timeout" ||
    reason === "unavailable"
  ) {
    throw new BoardPlaceError(
      reason,
      body?.error ?? `The board refused the write (${reason}).`
    );
  }
  logger.warn(
    { status: res.status, roomId: board.roomId },
    "board apply: unexpected answer"
  );
  throw new BoardPlaceError(
    "unavailable",
    `The realtime server answered ${res.status} without applying the write (an older realtime server has no apply route). Nothing was written.`
  );
}

/**
 * Changes as the write carries them: with a piece that changes section among
 * them they all go as `move`, which an older realtime server drops whole.
 */
function asWrite(changes: readonly BoardShapeChange[] | undefined): {
  patch?: BoardShapeChange[];
  move?: BoardShapeChange[];
} {
  if (!changes?.length) return {};
  return changes.some((c) => c.parentId !== undefined)
    ? { move: [...changes] }
    : { patch: [...changes] };
}

/** A refused patch or removal, as the place door words it. */
function fromApplyError(err: unknown): unknown {
  return err instanceof BoardApplyError
    ? new BoardPlaceError(err.reason, err.message)
    : err;
}

/**
 * Did a write whose answer was lost (`timeout`) land? Read the board: the
 * shapes it creates are there / the shapes it removes are gone.
 */
export async function writeLanded(
  board: Pick<ResolvedBoard, "roomId" | "documentId">,
  expect: { present?: readonly string[]; absent?: readonly string[] }
): Promise<boolean> {
  try {
    const { records } = await loadBoardRecords(board.roomId, board.documentId);
    return (
      (expect.present ?? []).every((id) => id in records) &&
      (expect.absent ?? []).every((id) => !(id in records)) &&
      (expect.present?.length ?? 0) + (expect.absent?.length ?? 0) > 0
    );
  } catch {
    return false;
  }
}

// ── Materializing resources into what the board can hold ────────────────────

/**
 * A cell instance id fixed by the placement AND the cell's content: a retry
 * reuses the same cell; the same key reused with different content makes a
 * new one (the second call's html is never dropped for the first's).
 */
export function placedCellId(
  placementKey: string,
  resourceIndex: number,
  part: string,
  content: unknown
): string {
  const h = createHash("sha256")
    .update(
      `synap-placed-cell:${placementKey}:${resourceIndex}:${part}:${JSON.stringify(content)}`
    )
    .digest("hex");
  // A v4-shaped uuid (version and variant nibbles set) from the digest.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${(
    (parseInt(h.slice(16, 17), 16) & 0x3) |
    0x8
  ).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface MaterializeContext {
  placementKey: string;
  userId: string;
  agentUserId?: string | null;
  workspaceId: string | null;
}

/** The existing cell with this id, or a new one made by `create`. */
async function ensureCell(
  id: string,
  ctx: MaterializeContext,
  create: () => Promise<{ id: string; sourceDocumentId?: string | null }>
): Promise<{ id: string; sourceDocumentId?: string | null }> {
  const [existing] = await db
    .select({
      id: cellInstances.id,
      workspaceId: cellInstances.workspaceId,
      sourceDocumentId: cellInstances.sourceDocumentId,
    })
    .from(cellInstances)
    .where(eq(cellInstances.id, id))
    .limit(1);
  if (existing) {
    if (existing.workspaceId !== ctx.workspaceId) {
      throw new BoardPlaceError(
        "materialize_failed",
        "A cell this placement would reuse belongs to another space."
      );
    }
    return existing;
  }
  return create();
}

/**
 * The page's document, written on the board's own record: a board drawn where
 * no cell row can be read (a sandboxed frame) opens the page from it.
 */
function sourceOf(cell: { sourceDocumentId?: string | null }): {
  sourceDocumentId?: string;
} {
  return cell.sourceDocumentId
    ? { sourceDocumentId: cell.sourceDocumentId }
    : {};
}

/**
 * Turn the resources the board cannot hold as they are (html, url,
 * automation, a new cell, a deck) into cell instances, as the browser placer
 * does, with ids fixed by the placement so a retry reuses them. A cell that
 * cannot be created is an error: never placed as an empty shape.
 */
export async function materializeBoardResources(
  resources: readonly BoardResourceRef[],
  ctx: MaterializeContext
): Promise<PlaceableBoardResource[]> {
  const needsCell = resources.some(
    (r) =>
      r.kind !== "entity" &&
      r.kind !== "view" &&
      r.kind !== "cellInstance" &&
      r.kind !== "image" &&
      r.kind !== "document" &&
      r.kind !== "board" &&
      r.kind !== "note" &&
      r.kind !== "text" &&
      r.kind !== "section" &&
      r.kind !== "arrow"
  );
  if (needsCell && !ctx.workspaceId) {
    throw new BoardPlaceError(
      "bad_request",
      "This board is in no space, so html, url, automation, cell and deck resources (cells) cannot be created on it. Place entities, views, images or documents."
    );
  }
  const workspaceId = ctx.workspaceId as string;
  const base = {
    workspaceId,
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
  };
  const out: PlaceableBoardResource[] = [];
  try {
    for (const [i, r] of resources.entries()) {
      if (
        r.kind === "entity" ||
        r.kind === "view" ||
        r.kind === "cellInstance" ||
        r.kind === "note" ||
        r.kind === "text" ||
        r.kind === "section" ||
        r.kind === "arrow"
      ) {
        out.push(r);
      } else if (r.kind === "board") {
        out.push({ kind: "board", viewId: r.viewId, title: r.title ?? null });
      } else if (r.kind === "document") {
        out.push({
          kind: "document",
          documentId: r.documentId,
          title: r.title ?? null,
        });
      } else if (r.kind === "image") {
        out.push(materializeSvgImage(r, i));
      } else if (r.kind === "cellDefinition") {
        const id = placedCellId(ctx.placementKey, i, "main", {
          k: r.cellKey,
          p: r.props,
          n: r.name,
        });
        await ensureCell(id, ctx, () =>
          insertCellInstance({
            ...base,
            id,
            cellType: r.cellKey,
            config: r.props,
            name: r.name,
          })
        );
        out.push({
          kind: "cellInstance",
          cellInstanceId: id,
          cellKey: r.cellKey,
          props: r.props,
          title: r.name,
          defaultSize: r.defaultSize,
        });
      } else if (r.kind === "html") {
        const id = placedCellId(ctx.placementKey, i, "main", {
          h: r.html,
          n: r.name,
        });
        const cell = await ensureCell(id, ctx, () =>
          createHtmlCellInstance({ ...base, id, html: r.html, name: r.name })
        );
        out.push({
          kind: "cellInstance",
          cellInstanceId: id,
          cellKey: HTML_CELL_KEY,
          props: sourceOf(cell),
          title: r.name,
          defaultSize: { ...EMBED_CELL_GRID_SIZE },
        });
      } else if (r.kind === "automation") {
        const def = AUTOMATION_CELL_BY_MODE[r.mode];
        const props = { automationId: r.automationId };
        const id = placedCellId(ctx.placementKey, i, "main", {
          a: r.automationId,
          m: r.mode,
          t: r.title,
        });
        await ensureCell(id, ctx, () =>
          insertCellInstance({
            ...base,
            id,
            cellType: def.cellKey,
            config: props,
            name: r.title ?? def.title,
          })
        );
        out.push({
          kind: "cellInstance",
          cellInstanceId: id,
          cellKey: def.cellKey,
          props,
          title: r.title ?? def.title,
          defaultSize: def.defaultSize,
        });
      } else if (r.kind === "url") {
        const props = {
          url: r.url,
          ...(r.title !== undefined ? { title: r.title } : {}),
        };
        const id = placedCellId(ctx.placementKey, i, "main", props);
        await ensureCell(id, ctx, () =>
          insertCellInstance({
            ...base,
            id,
            cellType: URL_CELL_KEY,
            config: props,
            name: r.title ?? r.url,
          })
        );
        out.push({
          kind: "cellInstance",
          cellInstanceId: id,
          cellKey: URL_CELL_KEY,
          props,
          // Untitled: the card names the site itself.
          title: r.title,
          defaultSize: { ...EMBED_CELL_GRID_SIZE },
        });
      } else {
        // artboard-deck: one html-embed cell per slide.
        const slides: Array<{
          cellInstanceId: string;
          sourceDocumentId?: string;
          title?: string;
        }> = [];
        for (const [j, slide] of r.slides.entries()) {
          const id = placedCellId(ctx.placementKey, i, `slide-${j}`, {
            h: slide.html,
            n: slide.title ?? r.title,
          });
          const cell = await ensureCell(id, ctx, () =>
            createHtmlCellInstance({
              ...base,
              id,
              html: slide.html,
              name: slide.title ?? r.title,
            })
          );
          slides.push({
            cellInstanceId: id,
            ...sourceOf(cell),
            ...(slide.title !== undefined ? { title: slide.title } : {}),
          });
        }
        out.push({
          kind: "artboard-deck-materialized",
          preset: r.preset,
          ...(r.title !== undefined ? { title: r.title } : {}),
          slides,
        });
      }
    }
  } catch (err) {
    if (err instanceof BoardPlaceError) throw err;
    logger.error({ err }, "board placement: a cell could not be created");
    throw new BoardPlaceError(
      "materialize_failed",
      `A cell the placement needs could not be created: ${err instanceof Error ? err.message : String(err)}. Nothing was placed.`
    );
  }
  return out.map((piece, i) => ({ ...piece, ...structureOf(resources[i]) }));
}

/**
 * An inline SVG image piece, checked again, as the placeable the builder
 * writes (tldraw's `image` shape over a `data:` asset). A stored file's image
 * never reaches here: `resolveBoardReferences` turned it into its file card.
 */
function materializeSvgImage(
  r: Extract<BoardResourceRef, { kind: "image" }>,
  index: number
): PlaceableBoardResource {
  const at = `resources[${index}]`;
  if (r.svg === undefined)
    throw new BoardPlaceError(
      "bad_request",
      `${at}: ${BOARD_IMAGE_ONE_SOURCE_MESSAGE}`
    );
  const checked = checkBoardSvg(r.svg);
  if (!checked.ok)
    throw new BoardPlaceError(
      "image_refused",
      `${at}: the SVG cannot go on a board: ${checked.error}. Nothing was placed.`
    );
  return {
    kind: "image",
    src: svgDataUrl(r.svg),
    mimeType: "image/svg+xml",
    w: checked.w,
    h: checked.h,
    name: r.title ?? "image.svg",
    fileSize: Buffer.byteLength(r.svg, "utf-8"),
  };
}

/**
 * The image pieces' checks that need no read, refused BEFORE governance or
 * any write: one source each, every SVG safe for a board, and the call's SVG
 * under `BOARD_IMAGE_CALL_MAX_BYTES`.
 */
export function assertImageResources(
  resources: readonly BoardResourceRef[]
): void {
  let bytes = 0;
  resources.forEach((r, i) => {
    if (r.kind !== "image") return;
    const at = `resources[${i}]`;
    if ((r.fileId === undefined) === (r.svg === undefined)) {
      throw new BoardPlaceError(
        "bad_request",
        `${at}: ${BOARD_IMAGE_ONE_SOURCE_MESSAGE} Nothing was placed.`
      );
    }
    if (r.svg !== undefined) {
      const checked = checkBoardSvg(r.svg);
      if (!checked.ok) {
        throw new BoardPlaceError(
          "image_refused",
          `${at}: the SVG cannot go on a board: ${checked.error}. Send it without scripts, event handlers or outside references (an href or url() names only a #fragment). Nothing was placed.`
        );
      }
      bytes += Buffer.byteLength(r.svg, "utf-8");
    }
  });
  if (bytes > BOARD_IMAGE_CALL_MAX_BYTES) {
    throw new BoardPlaceError(
      "image_refused",
      `A call copies at most ${BOARD_IMAGE_CALL_MAX_BYTES / (1024 * 1024)} MB of SVG onto a board: split the images across calls. Nothing was placed.`
    );
  }
}

/** The url a resource would embed in an iframe, if any. */
function embeddedUrlOf(r: BoardResourceRef): string | null {
  if (r.kind === "url") return r.url;
  if (
    (r.kind === "cellDefinition" && r.cellKey === URL_CELL_KEY) ||
    (r.kind === "cellInstance" && r.cellKey === URL_CELL_KEY)
  ) {
    const url = r.props?.url;
    return typeof url === "string" ? url : null;
  }
  return null;
}

/**
 * The browser's embed rule, on the server (`classifyEmbedUrl`, shared from
 * `@synap-core/types/embed-url`): an agent's url embed must be a website
 * (https, not a stored file, not the pod itself) before it reaches a board.
 * HTML is not a url embed: it renders as a sandboxed `srcdoc` (scripts, no
 * same origin), so this rule does not apply to it.
 */
export function assertEmbeddableResources(
  resources: readonly BoardResourceRef[]
): void {
  const podUrl = podPublicOrigin() ?? null;
  resources.forEach((r, i) => {
    const url = embeddedUrlOf(r);
    if (url === null) return;
    const verdict = classifyEmbedUrl(url, { podUrl });
    if (verdict.kind === "website") return;
    throw new BoardPlaceError(
      "embed_refused",
      `resources[${i}]: ${embedUrlRefusalMessage(verdict)} (${verdict.kind === "refused" ? verdict.reason : verdict.kind}). Nothing was placed.`
    );
  });
}

/**
 * Every html page a placement would write (an html resource, a deck's
 * slides), through the HTML page door's checks (`readHtmlPage` →
 * `checkHtmlPage`: the size cap), refused BEFORE governance or any write. The
 * page itself is written by the door (`createHtmlCellInstance` →
 * `createHtmlPage`), which checks again.
 *
 * Returns each page's advisory warnings (what will not run in a frame, a
 * `synap.query` call: a board page declares no reads, so it reads nothing),
 * prefixed with where the page is, for the receipt: the same sentences the
 * `synap_create_document` receipt carries. Never a refusal.
 */
export function assertHtmlResources(
  resources: readonly BoardResourceRef[]
): string[] {
  const warnings: string[] = [];
  resources.forEach((r, i) => {
    const pages =
      r.kind === "html"
        ? [{ at: `resources[${i}]`, html: r.html }]
        : r.kind === "artboard-deck"
          ? r.slides.map((slide, j) => ({
              at: `resources[${i}].slides[${j}]`,
              html: slide.html,
            }))
          : [];
    for (const page of pages) {
      const checked = readHtmlPage({ content: page.html });
      if (!checked.ok) {
        throw new BoardPlaceError(
          "bad_request",
          `${page.at}: ${checked.error} Nothing was placed.`
        );
      }
      for (const w of checked.warnings) warnings.push(`${page.at}: ${w}`);
    }
  });
  return warnings;
}

// ── The cores the door and the executors share ──────────────────────────────

/**
 * The placement key: the caller's idempotency key, else the request itself.
 * Both are scoped to the board AND the actor, so two actors using the key
 * "1" never share shape ids or cells.
 */
export function placementKeyFor(input: {
  viewId: string;
  actorId: string;
  idempotencyKey?: string;
  resources: readonly BoardResourceRef[];
  options?: BoardPlacementOptions;
  /** What goes in the sections it makes: another list, another placement. */
  arrange?: readonly BoardArrange[];
}): string {
  if (input.idempotencyKey)
    return `${input.viewId}:${input.actorId}:key:${input.idempotencyKey}`;
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        actor: input.actorId,
        resources: input.resources,
        options: input.options ?? {},
        ...(input.arrange?.length ? { arrange: input.arrange } : {}),
      })
    )
    .digest("hex")
    .slice(0, 32);
  return `${input.viewId}:req:${digest}`;
}

/** The top-level shape ids a placement writes (known before it runs). */
export function predictedShapeIds(
  placementKey: string,
  resources: readonly BoardResourceRef[]
): string[] {
  return resources.flatMap((r, i) =>
    r.kind === "artboard-deck"
      ? r.slides.map((_, j) => placedShapeId(placementKey, i, `slide-${j}`))
      : [placedShapeId(placementKey, i)]
  );
}

// ── References: every id a resource names is checked and its card filled ──

/**
 * Resolve the ids a resource points at, as the person: it must exist, be
 * readable by them, and (for a key bound to a space) lie in that space; a
 * cell or automation must belong to the board's own space. The shape shows
 * what the ROW says (an entity card's title and type), never what the agent
 * wrote. A reference that does not resolve refuses the whole call.
 */
export async function resolveBoardReferences(
  resources: readonly BoardResourceRef[],
  ctx: {
    userId: string;
    boardWorkspaceId: string | null;
    confinedWorkspaceId?: string | null;
  }
): Promise<BoardResourceRef[]> {
  const entityIds = new Set<string>();
  const viewIds = new Set<string>();
  const cellIds = new Set<string>();
  const automationIds = new Set<string>();
  for (const r of resources) {
    if (r.kind === "entity") entityIds.add(r.entityId);
    else if (r.kind === "view" || r.kind === "board") viewIds.add(r.viewId);
    else if (r.kind === "cellInstance") cellIds.add(r.cellInstanceId);
    else if (r.kind === "automation") automationIds.add(r.automationId);
  }
  const confined = ctx.confinedWorkspaceId ?? null;
  const inConfined = (ws: string | null, home?: string | null) =>
    !confined || ws === confined || (ws === null && home === confined);
  const notFound = (what: string, id: string) =>
    new BoardPlaceError(
      "reference_not_found",
      `${what} ${id} does not exist, or you cannot read it from this board's space. Nothing was placed.`
    );

  const entityRows = entityIds.size
    ? await db
        .select({
          id: entities.id,
          type: entities.type,
          title: entities.title,
          profileId: entities.profileId,
          workspaceId: entities.workspaceId,
          homeWorkspaceId: entities.homeWorkspaceId,
        })
        .from(entities)
        .where(
          and(
            inArray(entities.id, [...entityIds]),
            ownerPrivateVisibleWhere(
              entities.workspaceId,
              entities.userId,
              ctx.userId
            )
          )
        )
    : [];
  const entityById = new Map(entityRows.map((r) => [r.id, r]));
  const viewRows = viewIds.size
    ? await db
        .select({
          id: views.id,
          type: views.type,
          name: views.name,
          workspaceId: views.workspaceId,
        })
        .from(views)
        .where(
          and(
            inArray(views.id, [...viewIds]),
            ownerPrivateVisibleWhere(
              views.workspaceId,
              views.userId,
              ctx.userId
            )
          )
        )
    : [];
  const viewById = new Map(viewRows.map((r) => [r.id, r]));
  const cellRows = cellIds.size
    ? await db
        .select({
          id: cellInstances.id,
          cellType: cellInstances.cellType,
          name: cellInstances.name,
          workspaceId: cellInstances.workspaceId,
          sourceDocumentId: cellInstances.sourceDocumentId,
        })
        .from(cellInstances)
        .where(inArray(cellInstances.id, [...cellIds]))
    : [];
  const cellById = new Map(cellRows.map((r) => [r.id, r]));
  // The pictures of the html pages those cells draw (a hint on the shape).
  const pageIds = cellRows.flatMap((r) =>
    r.cellType === HTML_CELL_KEY && r.sourceDocumentId
      ? [r.sourceDocumentId]
      : []
  );
  const previewByDocument = new Map(
    (await readableBoardPagePictures(ctx.userId, pageIds)).map((d) => [
      d.id,
      latestPagePreview(d.metadata, d.contentRevision),
    ])
  );
  const automationRows = automationIds.size
    ? await db
        .select({ id: automations.id, workspaceId: automations.workspaceId })
        .from(automations)
        .where(inArray(automations.id, [...automationIds]))
    : [];
  const automationById = new Map(automationRows.map((r) => [r.id, r]));
  // Documents through their registered read rule (a key's grant ANDed);
  // stored files through the ONE file read door.
  const documentIds = [
    ...new Set(
      resources.flatMap((r) => (r.kind === "document" ? [r.documentId] : []))
    ),
  ];
  const documentById = new Map(
    (await readableBoardDocuments(ctx.userId, documentIds)).map((d) => [
      d.id,
      d,
    ])
  );
  const fileById = new Map<string, { id: string; title: string | null }>();
  for (const [i, r] of resources.entries()) {
    if (r.kind !== "image" || r.fileId === undefined) continue;
    const file = await readBoardImageFile(
      ctx.userId,
      r.fileId,
      `resources[${i}]`
    );
    if (!file.ok) throw new BoardPlaceError(file.reason, file.message);
    fileById.set(file.id, file);
  }

  const resolve = (r: BoardResourceRef): BoardResourceRef => {
    if (r.kind === "image" && r.fileId !== undefined) {
      // A stored file's image is the FILE ENTITY'S CARD: each viewer reads it
      // through their own access; the board's media door draws its still.
      const file = fileById.get(r.fileId)!;
      return {
        kind: "entity",
        entityId: file.id,
        entityType: "file",
        title: r.title ?? file.title,
      };
    }
    if (r.kind === "board") {
      // Another board: a whiteboard the person reads, from this board's reach.
      const row = viewById.get(r.viewId);
      if (!row || row.type !== "whiteboard" || !inConfined(row.workspaceId))
        throw notFound("Board", r.viewId);
      return {
        kind: "board",
        viewId: row.id,
        title: r.title ?? row.name ?? undefined,
      };
    }
    if (r.kind === "document") {
      const row = documentById.get(r.documentId);
      if (!row || !inConfined(row.workspaceId))
        throw notFound("Document", r.documentId);
      return { kind: "document", documentId: row.id, title: row.title };
    }
    if (r.kind === "entity") {
      const row = entityById.get(r.entityId);
      if (!row || !inConfined(row.workspaceId, row.homeWorkspaceId))
        throw notFound("Entity", r.entityId);
      return {
        kind: "entity",
        entityId: row.id,
        entityType: row.type,
        profileId: row.profileId,
        title: row.title,
      };
    }
    if (r.kind === "view") {
      const row = viewById.get(r.viewId);
      if (!row || !inConfined(row.workspaceId))
        throw notFound("View", r.viewId);
      return {
        kind: "view",
        viewId: row.id,
        viewType: row.type,
        title: row.name,
      };
    }
    if (r.kind === "cellInstance") {
      const row = cellById.get(r.cellInstanceId);
      if (!row || row.workspaceId !== ctx.boardWorkspaceId)
        throw notFound("Cell", r.cellInstanceId);
      // `previewId` is the pod's word, never the caller's.
      const { previewId: _claimed, ...props } = r.props ?? {};
      const preview =
        row.sourceDocumentId && props.sourceDocumentId === row.sourceDocumentId
          ? previewByDocument.get(row.sourceDocumentId)
          : null;
      return {
        ...r,
        ...(r.props
          ? {
              props: preview
                ? { ...props, previewId: preview.previewId }
                : props,
            }
          : {}),
        cellKey: row.cellType,
        title: row.name ?? r.title ?? null,
      };
    }
    if (r.kind === "automation") {
      const row = automationById.get(r.automationId);
      if (!row || row.workspaceId !== ctx.boardWorkspaceId)
        throw notFound("Automation", r.automationId);
    }
    return r;
  };
  return resources.map((r) => ({ ...resolve(r), ...structureOf(r) }));
}

// ── The cores the door and the executors share ──────────────────────────────

/**
 * Materialize and build a placement's records against the board as it is now
 * (new shapes stack above what it holds). Shared by the door (granted) and
 * the `whiteboard/place` executor (approved): the same records either way.
 */
export async function buildPlacement(input: {
  board: ResolvedBoard;
  userId: string;
  agentUserId?: string | null;
  confinedWorkspaceId?: string | null;
  resources: readonly BoardResourceRef[];
  options?: BoardPlacementOptions;
  placementKey: string;
  placedBy: BoardPlacedBy;
  pending: boolean;
  /** Pieces this call arranges: `waits` while that is a proposal. */
  arranged?: BoardArrangePlan & { waits: boolean; removed: string[] };
}): Promise<{
  records: BoardRecord[];
  shapeIds: string[];
  /**
   * Changes to shapes the board holds: a reused conversation frame's meta,
   * and a section's size when it grew to hold the placement.
   */
  touch: BoardPlacementTouch[];
  /** Shapes a section had to grow over (nobody else's piece is moved). */
  covered: string[];
  /** The board as it was when the records were built. */
  before: Record<string, unknown>;
}> {
  assertEmbeddableResources(input.resources);
  assertHtmlResources(input.resources);
  assertImageResources(input.resources);
  const workspaceId = input.board.view.workspaceId ?? null;
  const resolved = await resolveBoardReferences(input.resources, {
    userId: input.userId,
    boardWorkspaceId: workspaceId,
    confinedWorkspaceId: input.confinedWorkspaceId,
  });
  const placeable = await materializeBoardResources(resolved, {
    placementKey: input.placementKey,
    userId: input.userId,
    agentUserId: input.agentUserId,
    workspaceId,
  });
  // Read the board AFTER the cells exist, as close to the write as possible.
  const current = await readBoard(() =>
    loadBoardRecords(input.board.roomId, input.board.documentId)
  );
  const {
    changes = [],
    newSections = [],
    waits,
    removed,
  } = input.arranged ?? {};
  const toNew = changes.filter((c) => newSections.includes(c.parentId ?? ""));
  try {
    const built = buildPlacementRecords({
      resources: placeable,
      options: input.options,
      placementKey: input.placementKey,
      // While arranging waits, only the sections made for it know of it: they
      // have its pieces' room, clear of where those still are.
      context: boardAfterArranging(
        current.records,
        waits ? toNew : changes,
        removed
      ),
      ...(waits
        ? { keepClear: boxesBeforeArranging(current.records, toNew) }
        : {}),
      placedBy: input.placedBy,
      placedAt: new Date().toISOString(),
      pending: input.pending,
    });
    return {
      records: built.records,
      shapeIds: built.shapeIds,
      touch: built.touch,
      covered: built.covered,
      before: current.records,
    };
  } catch (err) {
    if (err instanceof BoardBuildError)
      throw new BoardPlaceError(err.reason, err.message);
    throw err;
  }
}

/** What a create wrote: its top-level shapes, minus those the board kept. */
function createdPart(
  shapeIds: string[],
  reply: YjsRoomApplyReply,
  pending: boolean
): BoardPlacePartResult {
  const skipped = shapeIds.filter((id) => reply.skipped.includes(id));
  return {
    status: "applied",
    shapeIds: shapeIds.filter((id) => !reply.skipped.includes(id)),
    target: reply.target,
    pending,
    ...(skipped.length > 0 ? { skipped } : {}),
  };
}

/** Build and write an approved placement (the `whiteboard/place` executor). */
export async function applyPlacement(
  input: Parameters<typeof buildPlacement>[0]
): Promise<BoardPlacePartResult> {
  const built = await buildPlacement(input);
  const reply = await applyToBoard(input.board, {
    put: built.records,
    ...(built.touch.length > 0
      ? { patch: built.touch, ...agentMark(input.placedBy.agentUserId) }
      : {}),
    origin: placeOrigin(input.placedBy),
  });
  return createdPart(built.shapeIds, reply, input.pending);
}

/** Apply approved (or granted) changes to existing shapes. */
export async function applyShapeChanges(input: {
  board: ResolvedBoard;
  update?: readonly BoardShapeChange[];
  remove?: readonly string[];
  actor: BoardPlacedBy;
}): Promise<{ target: "live" | "stored"; shapeIds: string[] }> {
  const reply = await applyToBoard(input.board, {
    ...asWrite(input.update),
    ...agentMark(input.actor.agentUserId),
    ...(input.remove?.length ? { remove: [...input.remove] } : {}),
    origin: placeOrigin(input.actor),
  });
  return {
    target: reply.target,
    shapeIds: [
      ...(input.update ?? []).map((u) => u.shapeId),
      ...(input.remove ?? []),
    ],
  };
}

/** Whether an agent makes the changes (`BoardApplyOps.byAgent`). */
const agentMark = (
  agentUserId: string | null | undefined
): Pick<YjsRoomApplyRequest, "byAgent"> =>
  agentUserId ? { byAgent: true } : {};

function placeOrigin(by: BoardPlacedBy): string {
  return `synap-place:${by.agentUserId ?? by.userId}`;
}

// ── The door ────────────────────────────────────────────────────────────────

export interface PlaceOnBoardInput {
  /** The board, by its view id. Exactly one of `viewId` and `place`. */
  viewId?: string;
  /**
   * The board, by the place it belongs to (`BoardPlace`): resolved through
   * the one resolver, and MADE by the first placement when the place has none
   * (a call that only updates or removes never makes one).
   */
  place?: BoardPlace;
  /** The person the call is for (the key's linked user). */
  userId: string;
  /** The agent acting, when one is. */
  agentUserId?: string | null;
  /** A key bound to one space reaches only that space's boards. */
  confinedWorkspaceId?: string | null;
  request: PlaceOnBoardRequest;
}

/**
 * What `placeOnBoard` answers: the result, plus the html pages' advisory
 * warnings (`assertHtmlResources`), absent when there are none, and `layout`:
 * the layout faults of what was written and its neighbours.
 */
export type PlaceOnBoardReceipt = PlaceOnBoardResult & {
  warnings?: string[];
  layout: BoardLayoutReport;
  /** Each written piece's box on the page, by shape id (not arrows). */
  boxes?: Record<string, PlacementBox>;
};

/** Say which pieces a section grew over: the check judges only agents' ones. */
function warnCovered(
  result: PlaceOnBoardReceipt,
  covered: readonly string[]
): void {
  if (covered.length === 0) return;
  result.warnings = [
    ...(result.warnings ?? []),
    `A section grew over ${covered.join(", ")}: there was no room beside it, and another piece is never moved for it.`,
  ];
}

type Gate = PermissionResult;

function proposedPart(perm: Gate, shapeIds: string[]): BoardPlacePartResult {
  return {
    status: "proposed",
    proposalId: "proposalId" in perm ? perm.proposalId : "",
    ...("reviewUrl" in perm ? { reviewUrl: perm.reviewUrl } : {}),
    shapeIds,
  };
}

function deniedError(perm: Gate): BoardPlaceError | null {
  if ("denied" in perm && perm.denied) {
    return new BoardPlaceError("denied", perm.reason);
  }
  return null;
}

/** The receipt a granted gate filed, when it filed one. */
const receiptOf = (perm: Gate): string | undefined =>
  "granted" in perm && perm.granted ? perm.autoApprovedProposalId : undefined;

/**
 * After a change to the agent's own pending pieces: each receipt keeps what it
 * changed, before and after, so the person can undo it.
 */
async function stampOwnUndo(
  viewId: string,
  undo: NonNullable<YjsRoomApplyReply["undo"]>,
  receipts: { update?: string; remove?: string }
): Promise<void> {
  const { stampAutoApprovedCreate } =
    await import("../proposals/stamp-materialized.js");
  for (const [receiptId, pieces] of [
    [receipts.update, undo.filter((e) => e.after !== null)],
    [receipts.remove, undo.filter((e) => e.after === null)],
  ] as const) {
    const record: CompleteMaterializedRecord = {
      boardPieces: { viewId, pieces },
    };
    await stampAutoApprovedCreate({ receiptId, record, door: "whiteboard" });
  }
}

/** A write that did not land leaves no receipt reading "applied". */
async function failOwnReceipts(
  receipts: { update?: string; remove?: string },
  err: unknown
): Promise<void> {
  const { runMaterializationUnderReceipt } =
    await import("../proposals/stamp-materialized.js");
  for (const id of [receipts.update, receipts.remove]) {
    if (!id) continue;
    await runMaterializationUnderReceipt({ id }, () =>
      Promise.reject(err)
    ).catch(() => undefined);
  }
}

/**
 * The view id the call names: `viewId`, or the board of `place` (made now
 * when the call creates shapes and the place has none). The checks that need
 * no board run first, so a call refused on its own never makes an empty board.
 */
async function boardViewIdOf(input: PlaceOnBoardInput): Promise<string> {
  if (input.viewId && input.place) {
    throw new BoardPlaceError("bad_request", BOARD_NAMED_TWICE_MESSAGE);
  }
  if (input.viewId) return input.viewId;
  if (!input.place) {
    throw new BoardPlaceError(
      "bad_request",
      "Name the board: viewId (synap_list_views) or place."
    );
  }
  const resources = input.request.resources ?? [];
  assertEmbeddableResources(resources);
  assertHtmlResources(resources);
  assertImageResources(resources);
  let found: Awaited<ReturnType<typeof resolveBoardOfPlace>>;
  try {
    found = await resolveBoardOfPlace({
      userId: input.userId,
      place: input.place,
      create: resources.length > 0,
      confinedWorkspaceId: input.confinedWorkspaceId,
    });
  } catch (err) {
    if (err instanceof ScopedBoardError) {
      throw new BoardPlaceError(
        err.reason === "forbidden" ? "denied" : "not_found",
        err.message
      );
    }
    throw err;
  }
  if (!found.viewId) {
    throw new BoardPlaceError(
      "not_found",
      "This place has no board yet, so it holds no shape to change. Place something on it first."
    );
  }
  return found.viewId;
}

/**
 * Place on a board, or change what it holds.
 *
 * Order: (1) the floor and every check that needs no write (frame, shapes,
 * references, embeds); (2) EVERY governance gate; (3) ONE write that carries
 * every granted part (a create, patches and removals land in one Y
 * transaction). A refusal anywhere in (1) or (2) wrote nothing to the board;
 * a proposal filed before a later refusal stays reviewable. A write whose
 * answer was lost is `timeout`: it may have landed, retry is safe.
 */
export async function placeOnBoard(
  input: PlaceOnBoardInput
): Promise<PlaceOnBoardReceipt> {
  const { request } = input;
  // The same identity governance uses (`getActingAgentUserId() ?? supplied`):
  // an agent acting through a key is pending-marked and governed as an agent.
  const agentUserId = getActingAgentUserId() ?? input.agentUserId ?? null;
  const viewId = await boardViewIdOf(input);
  const board = await readBoard(() =>
    resolveBoardView({
      viewId,
      userId: input.userId,
      confinedWorkspaceId: input.confinedWorkspaceId,
    })
  );
  const workspaceId = board.view.workspaceId ?? null;
  // The write-side fence: a caller acting in one space never writes a board of
  // another (no oracle: the same answer as an unknown board).
  if (request.workspaceId && request.workspaceId !== workspaceId) {
    throw new BoardPlaceError(
      "wrong_workspace",
      "Board not found in the space you act in. List boards with synap_list_views."
    );
  }
  if (board.access !== "edit") {
    throw new BoardPlaceError(
      "read_only",
      "You can read this board but not change it."
    );
  }

  const resources = request.resources ?? [];
  const arrange = request.arrange ?? [];
  const remove = request.remove ?? [];

  // (1) Check the whole call against the board BEFORE governance or any
  // write: a bad frame, reference, embed or unknown shape refuses everything.
  assertEmbeddableResources(resources);
  const pageWarnings = assertHtmlResources(resources);
  assertImageResources(resources);
  await resolveBoardReferences(resources, {
    userId: input.userId,
    boardWorkspaceId: workspaceId,
    confinedWorkspaceId: input.confinedWorkspaceId,
  });
  const current = await readBoard(() =>
    loadBoardRecords(board.roomId, board.documentId)
  );
  if (resources.length > 0) {
    try {
      assertBoardLinks(
        resources,
        boardPlacementContext(current.records).shapeType
      );
    } catch (err) {
      if (err instanceof BoardBuildError)
        throw new BoardPlaceError(err.reason, err.message);
      throw err;
    }
  }
  const frameId = request.options?.frameId;
  if (frameId && resources.length > 0) {
    const ctx = boardPlacementContext(current.records);
    if (ctx.pagePosition[frameId] === undefined) {
      throw new BoardPlaceError(
        "frame_not_found",
        `frameId ${frameId} names no shape on this board (read the board for its frame ids). Nothing was placed.`
      );
    }
  }
  const placementKey = placementKeyFor({
    viewId: board.view.id,
    actorId: agentUserId ?? input.userId,
    idempotencyKey: request.idempotencyKey,
    resources,
    options: request.options,
    arrange,
  });
  // A shape named twice makes an item ambiguous (a proposal's items are keyed
  // by shape id: "leave this one out" could not say which entry). Refused at
  // filing, whole, before governance: nothing is written or proposed.
  for (const [what, ids] of [
    ["update", (request.update ?? []).map((u) => u.shapeId)],
    ["remove", remove],
  ] as const) {
    const repeated = duplicateShapeIds(ids);
    if (repeated.length > 0) {
      throw new BoardPlaceError(
        "bad_request",
        `duplicate_shape_id: \`${what}\` lists ${repeated.join(", ")} more than once. List each shape once (merge its changes into one entry). Nothing was changed or proposed.`
      );
    }
  }
  /** The arranging, on the board as the call's other changes leave it. */
  const planArrange = (removing: string[]): BoardArrangePlan | undefined => {
    if (arrange.length === 0) return undefined;
    try {
      return planBoardArrange({
        records: current.records,
        arrange,
        resources,
        placementKey,
        update: request.update,
        remove: removing,
      });
    } catch (err) {
      if (err instanceof BoardBuildError)
        throw new BoardPlaceError(err.reason, err.message);
      throw fromApplyError(err);
    }
  };
  let arranged = planArrange(remove);
  let update: BoardShapeChange[] = [
    ...(arranged?.changes ?? request.update ?? []),
  ];
  if (update.length > 0 || remove.length > 0) {
    try {
      planBoardApply(current.records, {
        // The sections this call makes, for the pieces that go in them.
        create: arranged?.newSections.map((id) => ({
          id,
          typeName: "shape",
          type: "frame",
          parentId: boardPlacementContext(current.records).pageId,
        })),
        patch: update,
        remove,
      });
    } catch (err) {
      throw fromApplyError(err);
    }
  }

  // (2) Every gate, before any write.
  const { checkPermissionOrPropose, previewPermissionDecision } =
    await import("../../utils/permission-check.js");
  const gateBase = {
    userId: input.userId,
    ...(agentUserId ? { agentUserId, source: "intelligence" } : {}),
    workspaceId,
    reasoning: request.reasoning,
    sourceMessageId: request.sourceMessageId,
  };
  const actor: BoardPlacedBy = {
    userId: input.userId,
    ...(agentUserId ? { agentUserId } : {}),
  };
  const result: PlaceOnBoardReceipt = {
    viewId: board.view.id,
    documentId: board.documentId,
    workspaceId,
    layout: LAYOUT_NOT_WRITTEN,
    ...(pageWarnings.length > 0 ? { warnings: pageWarnings } : {}),
  };

  let create:
    { placementKey: string; shapeIds: string[]; pending: boolean } | undefined;
  let patch: BoardShapeChange[] | undefined;
  let removal: string[] | undefined;
  // The agent's own pending pieces: judged on the board just read, over the
  // WHOLE call (one other piece touched and none of it takes this lane).
  const own: { patch?: BoardShapeChange[]; remove?: string[] } = {};
  const ownReceipts: { update?: string; remove?: string } = {};

  if (resources.length > 0) {
    const perm = await checkPermissionOrPropose({
      ...gateBase,
      subjectType: "whiteboard",
      action: "place",
      data: {
        viewId: board.view.id,
        documentId: board.documentId,
        resources,
        options: request.options,
        placementKey,
        resourceCount: resources.length,
      },
    });
    const denied = deniedError(perm);
    if (denied) throw denied;
    const shapeIds = predictedShapeIds(placementKey, resources);
    if ("proposalId" in perm) {
      result.created = proposedPart(perm, shapeIds);
    } else {
      create = { placementKey, shapeIds, pending: agentUserId !== null };
    }
  }

  if (
    arranged &&
    arranged.newSections.length > 0 &&
    result.created?.status === "proposed"
  ) {
    update = [...(request.update ?? [])];
    result.warnings = [
      ...(result.warnings ?? []),
      `Nothing was arranged: ${arranged.newSections.join(", ")} must be approved first. Then call again with \`arrange\` and these section ids.`,
    ];
    arranged = undefined;
  }

  const changes = update.length > 0 || remove.length > 0;
  const blockers =
    agentUserId && changes
      ? ownPendingBlockers(current.records, {
          by: actor,
          patch: update,
          remove,
        })
      : [];
  const isOwn = agentUserId !== null && changes && blockers.length === 0;
  /**
   * The own-pending option for one gate, only where the gate would then let
   * the change through; otherwise the change is asked for exactly as any other.
   */
  const ownGate = async (
    opts: Parameters<typeof checkPermissionOrPropose>[0]
  ): Promise<{ changesOwnPendingPieces?: true }> => {
    if (!isOwn) return {};
    const lane = { changesOwnPendingPieces: true } as const;
    const preview = await previewPermissionDecision({ ...opts, ...lane });
    return preview.decision === "execute" ? lane : {};
  };

  const askRemoval = async (): Promise<void> => {
    if (remove.length === 0) return;
    const gate = {
      ...gateBase,
      proposeBeyondGrant: true,
      subjectType: "whiteboard" as const,
      action: "delete_shapes" as const,
      data: {
        viewId: board.view.id,
        documentId: board.documentId,
        shapeIds: remove,
        shapeCount: remove.length,
      },
    };
    const lane = await ownGate(gate);
    const perm = await checkPermissionOrPropose({ ...gate, ...lane });
    const denied = deniedError(perm);
    if (denied) throw denied;
    if ("proposalId" in perm) {
      result.removed = proposedPart(perm, [...remove]);
    } else if (lane.changesOwnPendingPieces) {
      own.remove = [...remove];
      ownReceipts.remove = receiptOf(perm);
    } else {
      removal = [...remove];
    }
  };
  const removalFirst = arranged !== undefined;
  if (removalFirst) {
    // Before the arranging: a piece that waits to be removed keeps its place.
    await askRemoval();
    if (result.removed?.status === "proposed") {
      arranged = planArrange([]);
      update = [...(arranged?.changes ?? [])];
    }
  }

  if (update.length > 0) {
    // An agent's change beyond its key's grant is a proposal, not a refusal.
    const gate = {
      ...gateBase,
      proposeBeyondGrant: true,
      subjectType: "whiteboard" as const,
      action: "update_shapes" as const,
      data: {
        viewId: board.view.id,
        documentId: board.documentId,
        update,
        shapeCount: update.length,
      },
    };
    const lane = await ownGate(gate);
    const perm = await checkPermissionOrPropose({ ...gate, ...lane });
    const denied = deniedError(perm);
    if (denied) throw denied;
    if ("proposalId" in perm) {
      result.updated = proposedPart(
        perm,
        update.map((u) => u.shapeId)
      );
    } else if (lane.changesOwnPendingPieces) {
      own.patch = [...update];
      ownReceipts.update = receiptOf(perm);
    } else {
      patch = [...update];
    }
  }

  if (!removalFirst) await askRemoval();

  // A change that mixes the agent's own pending pieces with others: say which
  // others sent it to review.
  const blocked = new Set(blockers.map((b) => b.shapeId));
  if (
    blockers.length > 0 &&
    [...update.map((u) => u.shapeId), ...remove].some(
      (id) =>
        !blocked.has(id) ||
        blockers.some(
          (b) =>
            b.shapeId === id &&
            (b.reason === "repoints" || b.reason === "changed")
        )
    ) &&
    [result.updated, result.removed].some((p) => p?.status === "proposed")
  ) {
    result.warnings = [
      ...(result.warnings ?? []),
      `This change goes to review whole, because it touches more than your own pending pieces as you left them: ${describeOwnPendingBlockers(blockers)}.`,
    ];
  }

  // (3) One write for everything granted.
  const ownChange = own.patch || own.remove ? own : undefined;
  if (!create && !patch && !removal && !ownChange) return result;
  const built = create
    ? await buildPlacement({
        board,
        userId: input.userId,
        agentUserId,
        confinedWorkspaceId: input.confinedWorkspaceId,
        resources,
        options: request.options,
        placementKey: create.placementKey,
        placedBy: actor,
        pending: create.pending,
        ...(arranged
          ? {
              arranged: {
                ...arranged,
                waits: result.updated?.status === "proposed",
                removed: removal ?? own.remove ?? [],
              },
            }
          : {}),
      })
    : undefined;
  const direct = asWrite(patch);
  const patches = [...(direct.patch ?? []), ...(built?.touch ?? [])];
  const ownWrite = ownChange && {
    by: actor,
    ...asWrite(own.patch),
    ...(own.remove ? { remove: own.remove } : {}),
  };
  let reply: YjsRoomApplyReply;
  try {
    reply = await applyToBoard(board, {
      ...(built ? { put: built.records } : {}),
      ...(patches.length > 0 ? { patch: patches } : {}),
      ...(direct.move ? { move: direct.move } : {}),
      ...agentMark(agentUserId),
      ...(removal ? { remove: removal } : {}),
      ...(ownWrite ? { own: ownWrite } : {}),
      origin: placeOrigin(actor),
    });
    if (ownChange && !reply.undo) {
      // An older realtime server drops the field: it changed none of them.
      throw new BoardPlaceError(
        "unavailable",
        "The realtime server does not know how to change your own pending pieces yet, so they were left as they are. Retry shortly."
      );
    }
  } catch (err) {
    // `timeout` may have landed: its receipt stands, with no undo record.
    if (!(err instanceof BoardPlaceError && err.reason === "timeout"))
      await failOwnReceipts(ownReceipts, err);
    throw err instanceof BoardPlaceError && err.reason === "not_own_pending"
      ? new BoardPlaceError(
          "not_own_pending",
          `${err.message} Read the board again: a change to a piece the person kept, moved or changed is a proposal.`
        )
      : err;
  }
  if (reply.undo) await stampOwnUndo(board.view.id, reply.undo, ownReceipts);
  // The board as it is now, an agent's own corrections included.
  const wrote = [
    built?.before ?? current.records,
    {
      create: built?.records,
      // A section grows once arranged, as the realtime server orders them.
      move: [...(own.patch ?? []), ...(direct.move ?? [])],
      patch: patches,
      remove: removal ?? own.remove,
    },
    [
      ...(built?.shapeIds ?? []),
      ...(patch ?? own.patch ?? []).map((u) => u.shapeId),
    ],
  ] as const;
  result.layout = layoutAfterWrite(...wrote);
  const boxes = boxesAfterWrite(...wrote);
  if (boxes) result.boxes = boxes;
  warnCovered(result, [
    ...(arranged?.covered ?? []),
    ...(built?.covered ?? []),
  ]);
  if (create && built) {
    result.created = createdPart(built.shapeIds, reply, create.pending);
  }
  const changed = patch ?? own.patch;
  const taken = removal ?? own.remove;
  if (changed) {
    result.updated = {
      status: "applied",
      shapeIds: changed.map((u) => u.shapeId),
      target: reply.target,
    };
  }
  if (taken) {
    result.removed = {
      status: "applied",
      shapeIds: taken,
      target: reply.target,
    };
  }
  return result;
}

/**
 * The board a proposal names, for the person approving it: their own floor
 * (`edit`), never the proposer's. Used by the `whiteboard/*` executors.
 */
export async function resolveBoardForApprover(
  viewId: string,
  approverUserId: string
): Promise<ResolvedBoard> {
  const board = await readBoard(() =>
    resolveBoardView({ viewId, userId: approverUserId })
  );
  if (board.access !== "edit") {
    throw new BoardPlaceError(
      "read_only",
      "You can read this board but not change it, so you cannot approve a change to it."
    );
  }
  return board;
}
