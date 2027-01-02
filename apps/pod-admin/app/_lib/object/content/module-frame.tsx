"use client";

/**
 * A MODULE cell, RUNNING: an ES module (a React component) in an isolated
 * frame, drawn with the host modules of the pod's renderer bundle
 * (`use-host-modules`), reading and writing pod objects only through the
 * bridge. The second and last frame of pod admin, beside `html-frame` (a
 * stored HTML page). Its contract (sandbox, srcdoc, message rules, typed
 * writes) is the shared leaf `@synap-core/types/cell-bridge`; its header
 * holds the security model and what it does NOT cover.
 *
 *   <iframe sandbox="allow-scripts allow-modals" allow=""
 *           referrerpolicy="no-referrer"
 *           srcdoc={policy meta + tokens + host modules + SDK + cell}>
 *
 * Never `allow-same-origin`, never a `src` URL, never a token, pod URL or
 * key inside. A message is handled only from THIS frame's window with the
 * opaque origin "null" (`createCellFrameHost`). Reads go through THE frame
 * read door (`surfaces.frameRead`, `frame-read-door.ts`) as the cell's type,
 * in the host's lens: the pod checks them against what the cell declares; a
 * frame with no type reads nothing. Writes go through the pod's governed
 * doors (`writeForFrame`), stamped with the frame's type and view: the pod
 * answers approved, proposed or denied. A proposed write gets a receipt
 * with its Review door, a denied or failed one a failure receipt, and an
 * approved one refreshes the page's own reads of what it touched. A frame
 * that navigates away (a second `load`, `useFrameLoad`) is torn down; the
 * reader can run it again.
 *
 * A frame carries megabytes of srcdoc, so it mounts only when it nears the
 * viewport (`observeNear`), and starts hidden under its cover (a skeleton of
 * its first height, or the page's own content for a record) until the cell
 * says it is ready, then fades in (the `fade` motion preset).
 */

import {
  CELL_FRAME_MOUNT_TIMEOUT_MS,
  CELL_FRAME_READY_TIMEOUT_MS,
  buildCellModuleFrameSrcdoc,
  cellFrameSandbox,
  cellModuleHostModulesRefusal,
  cellModuleNeedsKit,
  cellModuleNetworkRefusal,
  createCellFrameHost,
  postToFrame,
  surfaceContextInitFields,
  type CellBridgeEventLike,
  type CellBridgeMutateResult,
  type CellBridgeTarget,
  type CellBridgeWriteOp,
  type CellFrameHostInset,
  type CellFrameHostModules,
  type CellFrameViewNarrow,
  type CellFrameInitContext,
  type CellFrameLens,
  type CellFramePlacement,
  type CellFrameProposed,
  type CellFrameReview,
  type CellFrameStatus,
  type CellFrameWorkspaceScope,
  type CellFrameWriteRequest,
  type SurfaceContext,
} from "@synap-core/types/cell-bridge";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactEventHandler,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { Button } from "@heroui/react";
import { Maximize2, MousePointerClick } from "lucide-react";
import { useTheme } from "next-themes";
import type { Locale } from "@synap-core/types/i18n";
import { QueryClientContext } from "@tanstack/react-query";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { personThemeFrameCss } from "../../../../lib/theme-frame";
import { useThemeFrameCss } from "../../../../lib/use-theme-frame-css";
import { useFrameNarrow } from "./use-frame-narrow";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { PreviewState } from "../../../(admin)/display/_lib/console/preview-state";
import { iconChangedBy } from "../../identity-mark/icon-act";
import { showReceipt } from "../../receipt/decision-receipt-toast";
import { typedDetail, type Receipt } from "../../receipt/decision-receipt";
import {
  REFUSED_WRITE_ANSWER,
  UNREAD_WRITE_ANSWER,
  proposalDecidedBy,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";
import { markFrameReadsStale, type FrameReadCache } from "./frame-read-cache";
import {
  frameReadFor,
  frameReviewKey,
  frameSurfaceKey,
  frameSurfaceOfKey,
  isProjectFilterRefusal,
  reviewLens,
  type FrameRead,
  type FrameSurface,
} from "./frame-read-door";
import type { PageStarts } from "./page-starts";
import { useFrameBesideKinds, useFrameLinkDoor } from "./frame-link-door";
import { useFrameHotkeyDoor, useFrameHotkeys } from "./frame-hotkey-door";
import { useFrameModuleDoor } from "./frame-module-door";
import { FrameUnsavedGuard } from "./frame-unsaved";
import { NotRun, useFrameLoad, useFullSize } from "./html-frame";
import {
  FillGrowsContext,
  FillRegionContext,
  filledHeightOf,
  useFillHeight,
} from "./fill-height";
import { EmbedBodyContext } from "./embed-context";
import { frameT, type RendererWordSubject } from "./frame-copy";
import type { DrawFailure } from "./draw-failure";
import { objectPage } from "./markdown-model";
import {
  contextRequired,
  frameBrandCss,
  frameContextAnswer,
  frameLensFor,
  moduleFrameAnchor,
  useFrameContext,
  withHostFilters,
  type FrameAnchor,
} from "./use-frame-context";
import { useFrameRoom, type FrameRoomTarget } from "./use-frame-room";
import { useFrameTurn, type FrameTurnTarget } from "./use-frame-turn";
import { useFrameRoomEvents } from "./use-frame-room-events";
import { FrameDictationSlot } from "./use-frame-dictation";
import { usePresence } from "../../presence/presence-provider";
import type { ProvePresence } from "../../presence/presence-model";
import type { FrameRoomRelayEnd } from "./frame-room-relay";

/**
 * What a page cell's init carries beyond every cell's (frame contract 37), as
 * the host builds it with `pageCellInitFields`: only for a cell that declared
 * `presentation: page`.
 */
export interface CellFramePageInit {
  placement?: CellFramePlacement;
  hostInset?: CellFrameHostInset;
}

/** What the frame IS: the pod resolves a write's trust from it. */
export interface ModuleFrameIdentity {
  /** The cell's type key; a frame without one cannot write. */
  typeKey?: string;
  /** The view it draws, when it draws one. */
  viewId?: string;
  /** The entity it draws, when it draws one (init context only). */
  entityId?: string;
  profileSlug?: string;
  /** The document it draws, when it draws one (its context's anchor). */
  documentId?: string;
  /**
   * The space or project it draws WHOLE (the space map on its console page,
   * a scope's Home), or the engine object its page draws (a playbook, an
   * automation, a run): its context's anchor, read before the frame runs. A
   * project reads with the project lens (`frameLensFor`).
   */
  anchor?: FrameAnchor;
  /** The host's filters on what it shows (`?layer=`), over the context's. */
  filters?: Record<string, unknown>;
  /**
   * The host's project FILTER (frame contract 18): this space, only what is
   * filed in this project (the space's start page, picked by project). The
   * host stamps it on every read, never the cell's params; another project
   * is another frame (the host keys the cell on it).
   */
  projectFilter?: string;
  /**
   * Called when the pod refuses a read of this frame because it cannot narrow
   * it to `projectFilter` (`isProjectFilterRefusal`). The page says so with
   * "Show all"; the frame itself still gets the error.
   */
  onProjectFilterRefused?: () => void;
}

/**
 * The host's filters as `synap:init` carries them for a frame that has no
 * context (no anchor: the room names its channel only as `filters.channelId`).
 * None: nothing. PURE.
 */
export function hostFiltersOf(identity: Pick<ModuleFrameIdentity, "filters">): {
  filters?: Record<string, unknown>;
} {
  const filters = identity.filters;
  return filters && Object.keys(filters).length > 0 ? { filters } : {};
}

/**
 * What the running frame's host is told of its identity: what it draws and
 * the host's filters, by value (a new but equal filter object is the same
 * frame). PURE.
 */
export function moduleFrameHostIdentity(
  identity: ModuleFrameIdentity
): ModuleFrameIdentity {
  const { typeKey, viewId, entityId, profileSlug } = identity;
  return {
    ...(typeKey ? { typeKey } : {}),
    ...(viewId ? { viewId } : {}),
    ...(entityId ? { entityId } : {}),
    ...(profileSlug ? { profileSlug } : {}),
    ...hostFiltersOf(identity),
  };
}

/** A save of what a person edits by hand: its editor says what became of it. */
const savesByHand = (
  request: CellFrameWriteRequest
): request is Extract<
  CellFrameWriteRequest,
  { op: "save_slides" | "save_page" }
> => request.op === "save_slides" || request.op === "save_page";

/**
 * The message handler of one running module frame, wired to pod admin's
 * doors. Pure of React: the component below runs it, tests drive it with a
 * fake window and a recording client.
 */
export function createModuleFrameHost(options: {
  frameWindow: () => CellBridgeTarget | null;
  client: BridgeClient;
  /**
   * The console's proof of presence (`usePresence().prove`): a proposal
   * card's Approve asks the person when the pod refuses it for a proof
   * (`FrameWriteDoors`). Absent: the approval goes without one.
   */
  prove?: ProvePresence;
  /**
   * The console's query cache: a map's read is kept between visits
   * (`frame-read-cache.ts`), and a write from the frame marks every kept
   * frame read stale. Absent: every read goes to the pod.
   */
  readCache?: FrameReadCache | null;
  lens: CellFrameLens;
  identity: ModuleFrameIdentity;
  /** The host's project filter (`ModuleFrameIdentity.projectFilter`). */
  projectFilter?: string;
  /**
   * The document the page draws this cell for: the one whose room it relays
   * (`room.documentId`). A read about it (`comments.threads`, frame contract
   * 68) names it to the door; the frame never does.
   */
  documentId?: string;
  /**
   * The document the frame DRAWS (`ModuleFrameIdentity.documentId`), as the
   * page says it: the only one it may save (`save_slides`, `save_page`). Not the room's
   * above, and never the frame's word. Absent: every such save is refused.
   */
  drawnDocumentId?: string;
  /** See `ModuleFrameIdentity.onProjectFilterRefused`. */
  onProjectFilterRefused?: () => void;
  theme: () => "light" | "dark";
  /** The console's language: the frame's words follow it (`synap:init` `locale`). */
  locale?: () => Locale;
  /**
   * The host's search and stage filter on the view the frame draws (frame
   * contract 55), read when the init is built: a restarted frame starts on
   * the current narrow. A later change is a `synap:update`, never a rebuild
   * (`useFrameNarrow`). Absent or `undefined`: no narrowing.
   */
  narrow?: () => CellFrameViewNarrow | null | undefined;
  /** `page` refuses every write (a stored HTML page's rule). Default `module`. */
  mechanism?: "module" | "page";
  /**
   * The frame may send a block's action (`act`, frame contract 23): only
   * for a cell whose INSTALLED row declares it (`cellMayAct`), which
   * only a renderer bundle from Synap may. Absent: every `act` is denied.
   * A LIST allows those person-gesture ops alone (the bar's `send_line`).
   */
  acts?: boolean | readonly CellBridgeWriteOp[];
  /**
   * The command bar slot's host (frame contract 39), or a page or slides
   * editor's (78): the frame's `lens: "pod"` on a search reaches the door as
   * `podWide`. Absent: the ask is dropped (`createCellFrameHost`).
   */
  podLens?: boolean;
  /**
   * No write door at all: every write the frame asks is answered denied (a
   * local pack's cell while the person has not turned writes on for the
   * tab, `local-pack/`). Reads are unchanged.
   */
  readOnly?: boolean;
  /**
   * The object as a pending request would leave it (frame contract v9), for
   * a cell that DECLARED the `proposed` input (its cell read checks it): it
   * rides `synap:init`, and every write from the frame is answered denied.
   */
  proposed?: CellFrameProposed | null;
  /**
   * The cell is not approved yet (`review-mode.ts` in the leaf): no write, no
   * link, and sample reads unless the person chose "Run with my data". The
   * caller also runs the frame in the review sandbox (`cellFrameSandbox`).
   */
  review?: CellFrameReview;
  /**
   * The surface its reads are checked as, when it is not the cell's type
   * (a kept version, `{kind: "cell-version"}`). Default: `{kind: "cell"}`.
   */
  readSurface?: FrameSurface | null;
  /**
   * What a PAGE cell is told (frame contract 37, `pageCellInitFields`):
   * where the host placed it and how much of its top row the host's window
   * controls take. Rides `synap:init`; absent for every other cell.
   */
  pageInit?: CellFramePageInit | null;
  /**
   * The HTML pages this browser does not start by itself, and where the notes
   * of a page's start go: ONLY for Synap's own board (`keepsPageStarts`).
   * Absent: the frame is told of none and its notes go nowhere.
   */
  pageStarts?: PageStarts;
  /**
   * The kinds the host opens beside the page (frame contract 64,
   * `useFrameBesideKinds`). Absent: the frame is told of none.
   */
  besideKinds?: readonly string[];
  /**
   * What the frame is about (frame contract v3): its fields ride `synap:init`
   * and answer `SynapWidget.context()`. A failed read answers its error;
   * absent: the frame has no context.
   */
  context?: {
    value: SurfaceContext | null;
    answer?: () => Promise<SurfaceContext>;
  };
  onStatus?: (status: CellFrameStatus) => void;
  onResize?: (height: number) => void;
  /** What the pod answered a write the host sent: the receipt is the host's. */
  onWriteAnswer?: (
    result: CellBridgeMutateResult,
    request: CellFrameWriteRequest
  ) => void;
  /** A write the pod's door threw on (the frame reads it as denied). */
  onWriteError?: (err: unknown, request: CellFrameWriteRequest) => void;
}): (event: CellBridgeEventLike) => Promise<void> {
  const { identity, lens, client } = options;
  const readSurface =
    options.readSurface ??
    (identity.typeKey
      ? { kind: "cell" as const, typeKey: identity.typeKey }
      : null);
  const workspaceScope: CellFrameWorkspaceScope = lens.workspaceId
    ? { type: "workspace", workspaceId: lens.workspaceId }
    : { type: "pod" };
  return createCellFrameHost({
    frameWindow: options.frameWindow,
    mechanism: options.mechanism ?? "module",
    ...(options.acts ? { acts: options.acts } : {}),
    ...(options.podLens === true ? { podLens: true } : {}),
    lens,
    // Named in the leaf's read-budget warning (observe only).
    ...(readSurface ? { surfaceLabel: frameSurfaceKey(readSurface) } : {}),
    identity: {
      ...(identity.typeKey ? { typeKey: identity.typeKey } : {}),
      ...(identity.viewId ? { viewId: identity.viewId } : {}),
    },
    init: (): Omit<CellFrameInitContext, "sdkVersion"> => {
      const narrow = options.narrow?.();
      const about: Pick<CellFrameInitContext, "filters"> = options.context
        ?.value
        ? surfaceContextInitFields(options.context.value)
        : hostFiltersOf(identity);
      const held = options.pageStarts?.held() ?? {};
      return {
        workspaceId: lens.workspaceId ?? "",
        workspaceScope,
        ...(identity.viewId ? { viewId: identity.viewId } : {}),
        ...(identity.entityId ? { entityId: identity.entityId } : {}),
        ...(identity.profileSlug ? { profileSlug: identity.profileSlug } : {}),
        theme: options.theme(),
        ...(options.locale ? { locale: options.locale() } : {}),
        ...(narrow ? { narrow } : {}),
        // The context carries the host's filters (`withHostFilters`). A frame
        // with no anchor has no context: its filters ride alone, or a cell
        // that reads only them (the room's `channelId`) opens on nothing.
        ...about,
        ...(Object.keys(held).length > 0
          ? { filters: { ...about.filters, ...held } }
          : {}),
        ...(options.proposed ? { proposed: options.proposed } : {}),
        ...(options.pageInit ?? {}),
        ...(options.besideKinds ? { besideKinds: options.besideKinds } : {}),
      };
    },
    ...(options.context?.answer ? { context: options.context.answer } : {}),
    // THE frame read door, as this cell's type in the host's lens (or the
    // surface the caller names: a kept version, previewed).
    read: refusalAware(
      frameReadFor(
        client,
        readSurface,
        {
          workspaceId: lens.workspaceId,
          projectId: lens.projectId ?? null,
          ...(options.projectFilter
            ? { projectFilter: options.projectFilter }
            : {}),
          ...(options.documentId ? { documentId: options.documentId } : {}),
          // The person's opt-in rides the read only when they gave it.
          ...reviewLens(options.review),
        },
        options.readCache
      ),
      options.projectFilter ? options.onProjectFilterRefused : undefined
    ),
    // In review the leaf denies every write and every link, and reads sample
    // data unless the person opted in (`cellFrameReviewRead`).
    ...(options.review ? { review: options.review } : {}),
    // Read-only: no write door, so the leaf answers every write denied.
    ...(options.readOnly
      ? {}
      : {
          write: async (request: CellFrameWriteRequest) => {
            let result: CellBridgeMutateResult;
            try {
              result = await writeForFrame(client, request, {
                ...(options.prove ? { prove: options.prove } : {}),
                documentId: options.drawnDocumentId ?? null,
              });
            } catch (err) {
              options.onWriteError?.(err, request);
              throw err;
            }
            // What the frame changed may be on a map: the next visit reads anew.
            markFrameReadsStale(options.readCache);
            options.onWriteAnswer?.(result, request);
            return result;
          },
        }),
    on: {
      status: options.onStatus,
      contextUpdate: options.pageStarts?.note,
      resize: options.onResize,
    },
  });
}

/** A read that tells the host when the pod refused its project filter, then fails as before. */
function refusalAware(
  read: FrameRead,
  onRefused: (() => void) | undefined
): FrameRead {
  if (!onRefused) return read;
  return async (op, params, load, asked) => {
    try {
      return await read(op, params, load, asked);
    } catch (err) {
      if (isProjectFilterRefusal(err)) onRefused();
      throw err;
    }
  };
}

/** Our own words for a denial: the receipt says the hint, never these. */
const OWN_DENIALS: ReadonlySet<string> = new Set([
  UNREAD_WRITE_ANSWER,
  REFUSED_WRITE_ANSWER,
]);

/**
 * The receipt of a frame's write, from what the pod answered (rule
 * feedback-and-forms §1): sent for review, with its one door to the request;
 * refused, with the pod's sentence only when the pod typed it. An applied
 * write gets none: the frame redraws the object itself.
 */
export function writeReceipt(result: CellBridgeMutateResult): Receipt | null {
  const t = frameT();
  if (result.status === "proposed") {
    const href = result.proposalId
      ? objectPage("proposal", result.proposalId)
      : null;
    return {
      title: t("renderer.write.proposed"),
      description: t("renderer.write.proposedBody"),
      tone: "default",
      undo: false,
      ...(href ? { action: { label: t("renderer.write.review"), href } } : {}),
    };
  }
  if (result.status === "denied") {
    const typed =
      result.error && !OWN_DENIALS.has(result.error) ? result.error : null;
    return {
      title: t("renderer.write.failed"),
      description: typed ?? t("renderer.write.failedHint"),
      tone: "danger",
      undo: false,
    };
  }
  return null;
}

/** A write whose door threw: the pod's sentence only when it is typed. */
export function writeErrorReceipt(err: unknown): Receipt {
  const t = frameT();
  return {
    title: t("renderer.write.failed"),
    description:
      typedDetail(err as Parameters<typeof typedDetail>[0]) ??
      t("renderer.write.failedHint"),
    tone: "danger",
    undo: false,
  };
}

/** The host's reads an applied write made stale: the page draws them again. */
export interface StaleReads {
  entityIds: string[];
  viewId?: string;
}

/**
 * What an APPLIED write touched, among what the host page reads: the
 * records it wrote (and both ends of a new link), the record the frame
 * draws, and the view it draws. Anything else answers nothing.
 */
export function readsToRefresh(
  request: CellFrameWriteRequest,
  result: CellBridgeMutateResult,
  identity: ModuleFrameIdentity
): StaleReads {
  if (result.status !== "approved") return { entityIds: [] };
  const ids = new Set<string>();
  switch (request.op) {
    case "update_entity":
    case "delete_entity":
      ids.add(request.payload.id);
      break;
    case "create_relation":
      ids.add(request.payload.sourceEntityId);
      ids.add(request.payload.targetEntityId);
      break;
    case "create_entity": {
      const id = (result.data as { id?: unknown } | undefined)?.id;
      if (typeof id === "string") ids.add(id);
      break;
    }
  }
  if (identity.entityId) ids.add(identity.entityId);
  return {
    entityIds: [...ids],
    ...(identity.viewId ? { viewId: identity.viewId } : {}),
  };
}

/**
 * What the frame's status makes the host draw: the cell, the failed state,
 * (a cell that says it does not draw this object) the page's own content, or
 * (a cell opened without the record, view or document it draws:
 * `needs-subject`) "needs input", never a failure with a Retry that cannot
 * succeed. Any other reason, or none, is a failure.
 */
export function moduleFrameStatusOf(
  status: CellFrameStatus
): "ready" | "failed" | "not-drawn" | "needs-input" {
  if (status.state === "ready") return "ready";
  if (status.reason === "not-drawn") return "not-drawn";
  if (status.reason === "needs-subject") return "needs-input";
  return "failed";
}

/**
 * The cause a frame's own failure carries (`synap:error`, neither
 * `not-drawn` nor `needs-subject`): step `stopped`, with the frame's words
 * for Details. Null for any other status.
 */
export function moduleFrameFailure(
  status: CellFrameStatus
): DrawFailure | null {
  if (status.state !== "error" || moduleFrameStatusOf(status) !== "failed")
    return null;
  return {
    step: "stopped",
    ...(status.message ? { message: status.message } : {}),
  };
}

/** How long one start of a frame has to say it mounted. */
export const FRAME_START_TIMEOUT_MS =
  CELL_FRAME_READY_TIMEOUT_MS + CELL_FRAME_MOUNT_TIMEOUT_MS;

/** How many times a frame that never starts is started again by itself. */
export const FRAME_START_RETRIES = 1;

/**
 * A start that timed out: start again while the frame has retries left
 * (`stallsSoFar` counts the restarts already made), else fail. Never a loop.
 */
export function afterFrameStall(stallsSoFar: number): "restart" | "fail" {
  return stallsSoFar < FRAME_START_RETRIES ? "restart" : "fail";
}

/** The step that failed, in one plain line. */
export function drawStepLine(failure: DrawFailure): string {
  const t = frameT();
  switch (failure.step) {
    case "resolve":
      return t("renderer.failed.step.resolve");
    case "cell":
      return t("renderer.failed.step.cell");
    case "modules":
      return t("renderer.failed.step.modules");
    case "start":
      return t("renderer.failed.step.start", {
        seconds: FRAME_START_TIMEOUT_MS / 1000,
      });
    case "stopped":
      return t("renderer.failed.step.stopped");
    case "context":
      return t("renderer.failed.step.context");
  }
}

/**
 * Which renderer failed and what it was opened on, from the frame's
 * identity: the cell's type key (null: not known yet, a failure before the
 * cell was read) and the object's kind and id (an entity by its kind's
 * slug; a room by its channel; null: opened on nothing). PURE.
 */
export function frameFailureSubject(identity: ModuleFrameIdentity): {
  renderer: string | null;
  kind: string | null;
  id: string | null;
} {
  const renderer = identity.typeKey ?? null;
  const anchor = moduleFrameAnchor(identity);
  if (anchor) {
    const kind =
      anchor.kind === "entity" && identity.profileSlug
        ? identity.profileSlug
        : anchor.kind;
    return { renderer, kind, id: anchor.id };
  }
  const channelId = identity.filters?.channelId;
  if (typeof channelId === "string" && channelId)
    return { renderer, kind: "channel", id: channelId };
  return { renderer, kind: null, id: null };
}

/**
 * The cause behind "Details": each a label and its value, as it was said;
 * with the frame's identity, first the renderer and what it was opened on.
 */
export function drawFailureDetails(
  failure: DrawFailure,
  identity?: ModuleFrameIdentity
): { label: string; value: string }[] {
  const t = frameT();
  const rows: { label: string; value: string }[] = [];
  const add = (label: string, value: string | number | undefined) => {
    if (value === undefined || value === "") return;
    rows.push({ label, value: String(value) });
  };
  if (identity) {
    const drawn = frameFailureSubject(identity);
    add(t("renderer.failed.detail.renderer"), drawn.renderer ?? undefined);
    add(
      t("renderer.failed.detail.on"),
      drawn.kind && drawn.id
        ? `${drawn.kind} ${drawn.id}`
        : t("renderer.failed.detail.onNothing")
    );
  }
  add(t("renderer.failed.detail.code"), failure.code);
  add(t("renderer.failed.detail.status"), failure.httpStatus);
  add(t("renderer.failed.detail.message"), failure.message);
  add(t("renderer.failed.detail.attempts"), failure.attempts);
  return rows;
}

/** The prefix of the one console line a failed draw writes. */
export const RENDERER_FAILED_LOG_PREFIX = "[synap renderer failed]";

/**
 * A draw that failed: the one headline, the STEP that failed in one quiet
 * line under it, its cause behind "Details" (which renderer, what it was
 * opened on, the pod's code and status, the frame's own words: never in the
 * line), then Retry. Logged once per failure in the console:
 * `[synap renderer failed] {renderer, kind, id, reason}`.
 */
export function DrawFailed({
  subject,
  failure,
  identity,
  onRetry,
}: {
  subject: RendererWordSubject;
  failure: DrawFailure;
  /** The frame that failed (its cell and what it draws); absent before a frame ran. */
  identity?: ModuleFrameIdentity;
  onRetry?: () => void;
}) {
  const t = frameT();
  const details = drawFailureDetails(failure, identity);
  const drawn = identity
    ? frameFailureSubject(identity)
    : { renderer: null, kind: null, id: null };
  const reason = failure.message
    ? `${failure.step}: ${failure.message}`
    : failure.step;
  useEffect(() => {
    console.error(RENDERER_FAILED_LOG_PREFIX, {
      renderer: drawn.renderer,
      kind: drawn.kind,
      id: drawn.id,
      reason,
    });
  }, [drawn.renderer, drawn.kind, drawn.id, reason]);
  return (
    <ResourceRowError
      message={t("renderer.failed", { subject })}
      hint={
        <div className="flex max-w-prose flex-col items-center gap-1 text-center text-tiny text-foreground/65">
          <p>{drawStepLine(failure)}</p>
          {(details.length > 0 || failure.unusable) && (
            <details>
              <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                {t("renderer.failed.details")}
              </summary>
              <div className="mt-1 flex flex-col gap-0.5 text-left">
                {failure.unusable && (
                  <p>{t("renderer.failed.detail.unusable")}</p>
                )}
                {details.length > 0 && (
                  <dl className="flex flex-col gap-0.5">
                    {details.map((d) => (
                      <div key={d.label} className="flex gap-2">
                        <dt className="shrink-0 text-foreground/50">
                          {d.label}
                        </dt>
                        <dd className="min-w-0 break-words font-mono">
                          {d.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </details>
          )}
        </div>
      }
      onRetry={onRetry}
    />
  );
}

/**
 * What a frame that is not running draws. A cell that declines this object
 * (`not-drawn`) is not a failure: the page's own content (`notDrawn`), or,
 * with none, one quiet "doesn't draw this" beside the door. A cell opened
 * without what it draws (`needs-input`) is not a failure either: Display's
 * NOTHING TO SHOW state (`PreviewState` empty), no Retry, the door beside
 * it and the page's own content under it. A frame that
 * left, or failed, says so (the failure with its step and cause), the door
 * beside it, and the page's own content under it (`failedContent`) so the
 * way out stays on the page.
 */
export function ModuleFrameEnd({
  end,
  failure,
  roomEnd,
  subject = "cell",
  notDrawn,
  failedContent,
  door,
  onRetry,
  identity,
}: {
  end: "not-drawn" | "needs-input" | "left" | "failed" | "room";
  failure?: DrawFailure | null;
  /** The frame that ended: a failure names its renderer and what it was opened on. */
  identity?: ModuleFrameIdentity;
  /** Why the live room ended (`end: "room"`). */
  roomEnd?: FrameRoomRelayEnd | null;
  subject?: RendererWordSubject;
  notDrawn?: ReactNode;
  failedContent?: ReactNode;
  door?: ReactNode;
  onRetry?: () => void;
}) {
  const t = frameT();
  if (end === "not-drawn") {
    if (notDrawn !== undefined) return <>{notDrawn}</>;
    return (
      <NotRun
        mark={t("renderer.refused.mark")}
        line={t("renderer.declined.line")}
        action={door}
      />
    );
  }
  if (end === "needs-input") {
    return (
      <div className="flex flex-col gap-3">
        <PreviewState
          kind="empty"
          Icon={MousePointerClick}
          title={t("renderer.needsInput")}
          door={door}
        />
        {failedContent}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col items-center gap-1">
        {end === "left" ? (
          <ResourceRowError message={t("left.line")} onRetry={onRetry} />
        ) : end === "room" ? (
          <ResourceRowError
            message={t("room.failed")}
            hint={
              <p className="max-w-prose text-center text-tiny text-foreground/65">
                {roomEndLine(roomEnd ?? null)}
              </p>
            }
            onRetry={onRetry}
          />
        ) : (
          <DrawFailed
            subject={subject}
            failure={failure ?? { step: "stopped" }}
            identity={identity}
            onRetry={onRetry}
          />
        )}
        {door}
      </div>
      {failedContent}
    </div>
  );
}

/**
 * Why the live room ended, in one quiet line under "The live document
 * couldn't open". The body under it is the saved text, read-only.
 */
export function roomEndLine(end: FrameRoomRelayEnd | null): string {
  const t = frameT();
  if (end?.reason === "refused") {
    switch (end.refusal) {
      case "unauthorized":
        return t("room.failed.unauthorized");
      case "not-found":
        return t("room.failed.notFound");
      case "failed":
        return t("room.failed.failed");
    }
  }
  if (end?.reason === "violation") return t("room.failed.violation");
  return t("room.failed.failed");
}

/** The reader's theme as the frame takes it. */
function frameTheme(resolved: string | undefined): "light" | "dark" {
  return resolved === "dark" ? "dark" : "light";
}

/** Why this cell cannot run with these modules, in the reader's words. */
export function moduleFrameRefusal(
  code: string,
  hostModules: CellFrameHostModules,
  deps?: Record<string, string>
): { line: string; why: string } | null {
  const t = frameT();
  const network = cellModuleNetworkRefusal(code, deps);
  if (network) return { line: t("renderer.refused.line"), why: network };
  const missing = cellModuleHostModulesRefusal(code, hostModules);
  if (!missing) return null;
  return {
    line:
      cellModuleNeedsKit(code) && !hostModules.kit
        ? t("renderer.needsKit")
        : t("renderer.refused.line"),
    why: missing,
  };
}

/**
 * An inline frame's height before its cell says its own, and its skeleton's:
 * ONE number, so the frame takes the skeleton's place without a jump.
 */
export const FRAME_INITIAL_HEIGHT = 320;
/**
 * An engine object's first height (a playbook's flow, a rule's conditions, a
 * run's steps): a canvas that reads its whole frame needs room to show more
 * than a few nodes. Full size stays one press away.
 */
export const ENGINE_FRAME_HEIGHT = 560;
/** How near the viewport a frame mounts: about a screen ahead. */
export const FRAME_NEAR_MARGIN = "600px 0px";

/**
 * Calls `onChange(true)` each time `el` comes near the viewport (within
 * `margin`) and `onChange(false)` each time it leaves, until the returned
 * stop is called: for a frame that should UNMOUNT off screen (a Display
 * gallery's previews). Without an observer (a static render, an old browser)
 * it is near at once, and stays near.
 */
export function observeNearness(
  el: Element,
  onChange: (near: boolean) => void,
  Observer:
    typeof IntersectionObserver | undefined = globalThis.IntersectionObserver,
  margin: string = FRAME_NEAR_MARGIN
): (() => void) | undefined {
  if (!Observer) {
    onChange(true);
    return undefined;
  }
  const io = new Observer(
    (entries) => onChange(entries.some((e) => e.isIntersecting)),
    { rootMargin: margin }
  );
  io.observe(el);
  return () => io.disconnect();
}

/**
 * Calls `onNear` once `el` nears the viewport, then stops looking. Without an
 * observer (a static render, an old browser) it is near at once.
 */
export function observeNear(
  el: Element,
  onNear: () => void,
  Observer:
    typeof IntersectionObserver | undefined = globalThis.IntersectionObserver
): (() => void) | undefined {
  // Held outside the call: without an observer `onChange` runs inside it,
  // before the stop is returned.
  const handle: { stop?: () => void; done: boolean } = { done: false };
  handle.stop = observeNearness(
    el,
    (near) => {
      if (!near || handle.done) return;
      handle.done = true;
      handle.stop?.();
      onNear();
    },
    Observer
  );
  // Near before the call returned: stop looking now.
  if (handle.done) handle.stop?.();
  return handle.stop;
}

function useNearViewport(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(
    () => typeof globalThis.IntersectionObserver === "undefined"
  );
  useEffect(() => {
    if (near || !ref.current) return;
    return observeNear(ref.current, () => setNear(true));
  }, [near, ref]);
  return near;
}

/**
 * Focus moves to the area a Retry redraws (rule keyboard-and-focus §4): the
 * reader who pressed it is not left on a button that is gone.
 */
export function useFocusAfterRetry<T extends HTMLElement>(): {
  ref: RefObject<T | null>;
  retrying: (retry?: () => void) => (() => void) | undefined;
} {
  const ref = useRef<T | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    if (!pending.current || !ref.current) return;
    pending.current = false;
    ref.current.focus();
  });
  return {
    ref,
    retrying: (retry) =>
      retry
        ? () => {
            pending.current = true;
            retry();
          }
        : undefined,
  };
}

/**
 * The loading state, in the frame's shape and at its first height. Outside a
 * body it is its own status region; inside one, the body's single region
 * speaks for every frame in it (`EmbedBodyContext`). `announce={false}` is a
 * frame waiting to come into view: not loading, so never announced.
 */
export function RendererSkeleton({
  fill = false,
  subject = "cell",
  announce = true,
  height,
}: {
  fill?: boolean;
  /** Its own height instead of `FRAME_INITIAL_HEIGHT` (a frame that starts small). */
  height?: number;
  subject?: RendererWordSubject;
  announce?: boolean;
}) {
  const t = frameT();
  const body = useContext(EmbedBodyContext);
  const ref = useRef<HTMLDivElement | null>(null);
  // A filling skeleton takes the height its frame will: no jump on swap.
  const fillHeight = useFillHeight(ref, fill);
  const stretch = useContext(FillRegionContext) && fill;
  useEffect(() => {
    if (!announce || !body) return;
    return body.busy();
  }, [announce, body]);
  const label = t("renderer.loading", { subject });
  const speaks = announce && !body;
  return (
    <div
      ref={ref}
      {...(speaks
        ? { role: "status", "aria-busy": true, "aria-label": label }
        : { "aria-hidden": true })}
      style={
        stretch
          ? undefined
          : { height: fillHeight ?? height ?? FRAME_INITIAL_HEIGHT }
      }
      className={`w-full rounded-lg bg-foreground/[0.05] shimmer-pulse${stretch ? " h-full min-h-0 flex-1" : ""}`}
    />
  );
}

/**
 * What a frame wears around its cell, decided ONCE (pure, so a test reads it):
 * the ring on the iframe, the Full size row above it, and whether its
 * skeleton starts at the frame's own first height. `chrome: "none"` is a
 * placed control cell shown directly; every other combination is what each
 * caller already got (ring unless `bare` or `fill`, Full size unless `fill`).
 */
export function moduleFrameChrome(o: {
  fill: boolean;
  bare: boolean;
  chrome: "card" | "none";
  starting: boolean;
}): { sandboxBare: boolean; sizeRow: boolean; ownSkeletonHeight: boolean } {
  const none = o.chrome === "none";
  return {
    sandboxBare: o.fill || o.bare || none,
    sizeRow: !o.fill && !none && !o.starting,
    ownSkeletonHeight: none,
  };
}

/** The sandboxed element itself. Presentational: no bridge, no data. */
export function ModuleSandbox({
  srcDoc,
  title,
  frameRef,
  onLoad,
  height,
  full = false,
  bare = false,
  hidden = false,
  review,
}: {
  srcDoc: string;
  title: string;
  frameRef?: Ref<HTMLIFrameElement>;
  onLoad?: ReactEventHandler<HTMLIFrameElement>;
  height?: number;
  /**
   * It fills its box: the box the browser made full screen, or a bounded
   * region's (`FillRegionContext`).
   */
  full?: boolean;
  /**
   * The frame IS the page's body (a filling frame on the reader): no ring and
   * no rounded box around it, never a box inside a box.
   */
  bare?: boolean;
  /** Starting: laid out but unseen, under its cover, until the cell is ready. */
  hidden?: boolean;
  /**
   * A cell not approved yet: the leaf's review sandbox (scripts only, no
   * dialogs) instead of the module frame's (`cellFrameSandbox`).
   */
  review?: CellFrameReview | null;
}) {
  return (
    <iframe
      ref={frameRef}
      title={title}
      srcDoc={srcDoc}
      sandbox={cellFrameSandbox("module", review ?? undefined)}
      allow=""
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      aria-hidden={hidden || undefined}
      style={{
        ...(full ? {} : { height: height ?? FRAME_INITIAL_HEIGHT }),
        transition: "opacity var(--synap-transition-fade-enter)",
      }}
      className={`block w-full ${full ? "h-full" : bare ? "" : "rounded-lg ring-1 ring-inset ring-foreground/10"} ${hidden ? "invisible absolute inset-x-0 top-0 opacity-0" : "visible opacity-100"}`}
    />
  );
}

/** The newest value, or the one it had when `keep` began, for as long as it holds. */
export function useKept<T>(newest: T, keep: boolean): T {
  const kept = useRef(newest);
  if (!keep) kept.current = newest;
  return kept.current;
}

/**
 * A module cell running in its frame, with the bridge answering its reads
 * and sending its writes to the pod. A cell that needs code from the network,
 * or a module this pod's bundle does not have (the kit), is not run: the
 * reader is told why, next to the host's door (`refusedAction`), which also
 * stays beside a frame that failed or left.
 */
export function ModuleFrame({
  code,
  deps,
  externalHosts,
  hostModules,
  identity,
  workspaceId,
  title,
  fill = false,
  bare = false,
  chrome = "card",
  refusedAction,
  subject = "cell",
  cover,
  notDrawn,
  failedContent,
  room,
  turn,
  dictate = false,
  acts = false,
  podLens = false,
  media = false,
  proposed,
  review,
  readSurface,
  initialHeight,
  readOnly = false,
  bundleSlug,
  pageInit,
  pageStarts,
  narrow,
  onRunning,
}: {
  code: string;
  deps?: Record<string, string>;
  externalHosts?: readonly string[];
  hostModules: CellFrameHostModules;
  /**
   * The installed pack whose set `hostModules` is (decision d69849d3): a kit
   * layer asked on demand comes from the same pack. Absent: the default pack.
   */
  bundleSlug?: string;
  identity: ModuleFrameIdentity;
  /** The lens every read and write is stamped with. */
  workspaceId: string | null;
  title: string;
  /** Fill the height left under it (a view's page) instead of its own. */
  fill?: boolean;
  /**
   * Inline but with no ring of its own: the section around it is the only
   * box (Storage's forecast, whose cards are boxes already).
   */
  bare?: boolean;
  /**
   * `"none"`: a placed CONTROL cell (the icon picker) shown directly: no ring,
   * no Full size row, and the skeleton in the frame's own first height. Pod
   * admin places it; the cell is the whole UI. Default `"card"` is every
   * other cell's look (ring unless `bare`, Full size row).
   */
  chrome?: "card" | "none";
  refusedAction?: ReactNode;
  /** What it draws, for its words. */
  subject?: RendererWordSubject;
  /** Drawn until the cell is ready (default: the skeleton). */
  cover?: ReactNode;
  /**
   * What the host shows when the cell says it does not draw this object
   * (`synap:error` reason `not-drawn`): the page's own content, as with no
   * renderer. Absent: one quiet line that it does not draw this, never the
   * failed state.
   */
  notDrawn?: ReactNode;
  /** Under a failed draw: the page's own content, so its door stays. */
  failedContent?: ReactNode;
  /**
   * The live room this frame may join (its cell declares `document.room`
   * and the page shows a document): relayed by the host, never opened by
   * the frame. Absent: the frame's room messages go unanswered.
   */
  room?: FrameRoomTarget | null;
  /**
   * The channel this frame may send in (its cell declares `chat.send` and
   * the page shows a channel, `turnTargetFor`): the host sends as the person
   * and relays the turn, never the frame. Absent: the frame's turn messages
   * go unanswered.
   */
  turn?: FrameTurnTarget | null;
  /**
   * The frame is lent the microphone (its cell declares `dictate`,
   * `cellMayDictate`): the host records and transcribes, only the words
   * cross (`use-frame-dictation`). Absent: its dictate messages go
   * unanswered.
   */
  dictate?: boolean;
  /**
   * The frame may send a block's action (`act`): its installed cell declares
   * it (`cellMayAct`). Default false: every `act` is denied.
   */
  acts?: boolean;
  /** The frame may search the whole pod: it edits by hand (`cellEditsByHand`). */
  podLens?: boolean;
  /** The frame may play what it is handed: the pod says so (`cellPlaysMedia`). */
  media?: boolean;
  /**
   * The object as a pending request would leave it (frame contract v9): only
   * for a cell that declared the `proposed` input. Its frame writes nothing.
   */
  proposed?: CellFrameProposed | null;
  /**
   * A cell not approved yet, run in REVIEW MODE (`review-mode.ts`): the
   * review sandbox (no dialogs), no network grant, no write, no link, and
   * the host's sample data unless the person chose "Run with my data".
   */
  review?: CellFrameReview | null;
  /** The surface its reads are checked as (a kept version); default its type. */
  readSurface?: FrameSurface | null;
  /** Its height until the cell says its own (default `FRAME_INITIAL_HEIGHT`). */
  initialHeight?: number;
  /** Every write answered denied (a local pack's cell with writes off). */
  readOnly?: boolean;
  /** A page cell's place, for its init (`createModuleFrameHost`). */
  pageInit?: CellFramePageInit | null;
  /** Synap's own board only (`createModuleFrameHost`); a stable value. */
  pageStarts?: PageStarts;
  /**
   * The host's search and stage filter on the view it draws (frame contract
   * 54). Kept OUT of the frame's identity: a change is posted to the running
   * frame, never a reload.
   */
  narrow?: CellFrameViewNarrow | null;
  /**
   * An editor somebody works in (`ModuleCell`): while it runs it keeps the
   * brand it opened with, as its caller keeps its code, and says here whether
   * it does run. One that is starting, failed or left does not.
   */
  onRunning?: (running: boolean) => void;
}) {
  const utils = trpc.useUtils();
  const client = utils.client;
  // The proof of presence a proposal card's Approve may need, read per call
  // so the host is not rebuilt when the dialog's state changes.
  const { prove } = usePresence();
  const proveRef = useRef(prove);
  proveRef.current = prove;
  // The console's query cache (none when a test renders the frame bare):
  // a map's read is kept between visits (`frame-read-cache.ts`).
  const queryClient = useContext(QueryClientContext) ?? null;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [run, setRun] = useState(0);
  const [left, setLeft] = useState(false);
  const [status, setStatus] = useState<
    "starting" | "ready" | "failed" | "not-drawn" | "needs-input"
  >("starting");
  const [failure, setFailure] = useState<DrawFailure | null>(null);
  // Restarts made by itself after a start that timed out (`afterFrameStall`).
  const stalls = useRef(0);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const { resolvedTheme } = useTheme();
  const theme = frameTheme(resolvedTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const themeCss = useThemeFrameCss();
  // A change of language remounts the console's pages (`ConsoleLocaleProvider`),
  // so the frame is rebuilt and reads the new one at its next init.
  const locale = useConsoleLocale();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  // The narrow rides the init through this ref and changes as a live update.
  const narrowRef = useFrameNarrow(frameRef, narrow);
  const area = useFocusAfterRetry<HTMLDivElement>();
  const near = useNearViewport(area.ref);
  const fillHeight = useFillHeight(area.ref, fill);
  const grows = useContext(FillGrowsContext);
  // In a bounded region the frame stretches: no height of its own.
  const stretch = useContext(FillRegionContext) && fill;
  const fullSize = useFullSize();
  // What the cell draws (an entity, else a view) and its project's brand
  // (contract v3), read once: the srcdoc is built with the brand after it.
  // Asked at the first theme only: the brand CSS carries both modes on the
  // frame's `data-theme`, so a theme flip is still posted, never rebuilt.
  const [contextTheme] = useState(themeRef.current);
  const anchor = moduleFrameAnchor(identity);
  const readContext = useFrameContext(anchor, contextTheme, localeRef.current);
  // The host's filters (`?layer=`) ride the context, keyed by value.
  const filtersKey = JSON.stringify(identity.filters ?? {});
  const frameContext = useMemo(
    () => withHostFilters(readContext, JSON.parse(filtersKey)),
    [readContext, filtersKey]
  );
  const running = status === "ready" && !left;
  const brandCss = useKept(
    frameBrandCss(frameContext),
    onRunning !== undefined && running
  );
  useEffect(() => {
    onRunning?.(running);
    return () => onRunning?.(false);
  }, [onRunning, running]);
  const contextWaits = frameContext.state === "loading";
  // A frame that draws a space or a project does not run without its context.
  const contextFailed =
    contextRequired(anchor) && frameContext.state === "failed"
      ? frameContext
      : null;

  // Keyed by value: a caller that hands a new but equal array must not
  // rebuild the srcdoc, which would reload (and so tear down) the frame.
  const depsKey = JSON.stringify(deps ?? {});
  // The proposed state rides init, which a frame reads once: another state
  // is another frame load (it rebuilds the srcdoc below); an equal one is not.
  const proposedKey = proposed ? JSON.stringify(proposed) : "";
  // Review mode and the read surface, by value: an equal one keeps the frame.
  // The sample read is the caller's stable function, read through a ref.
  const reviewKey = frameReviewKey(review);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const readSurfaceKey = readSurface ? frameSurfaceKey(readSurface) : "";
  // A page cell's place rides init, by value (its caller keys the cell on it).
  const pageInitKey =
    pageInit && Object.keys(pageInit).length > 0
      ? JSON.stringify(pageInit)
      : "";
  const hostsKey = (externalHosts ?? []).join(" ");
  // ⌘K inside the cell opens the console's command bar (`frame-hotkey-door`).
  const hotkeys = useFrameHotkeys();
  const refusal = useMemo(
    () => moduleFrameRefusal(code, hostModules, JSON.parse(depsKey)),
    [code, hostModules, depsKey]
  );
  // Built once per cell and run, and only once the frame nears the viewport:
  // a theme change is POSTED to the running frame (`synap:theme`) instead of
  // rebuilding megabytes of srcdoc.
  // The frame's context comes first, so it is built once, in its brand.
  const srcDoc = useMemo(
    () =>
      refusal || !near
        ? ""
        : contextWaits
          ? ""
          : buildCellModuleFrameSrcdoc({
              code,
              language: "react",
              theme: themeRef.current,
              externalHosts: hostsKey ? hostsKey.split(" ") : [],
              hostModules,
              brandCss,
              // The person's theme, before the brand (`frameTokensWithBrand`).
              themeCss: personThemeFrameCss(),
              hotkeys,
              // A clicked link comes to `useFrameLinkDoor`, below.
              links: true,
              media,
              // A cell in review reaches no host, whatever it is granted.
              ...(reviewKey ? { review: true } : {}),
            }),
    // The theme is read through its ref: a change is posted, not rebuilt.
    [
      hotkeys,
      code,
      hostsKey,
      media,
      hostModules,
      refusal,
      run,
      near,
      contextWaits,
      brandCss,
      proposedKey,
      reviewKey,
    ]
  );

  // Another srcdoc (a new version of the cell, its brand) is another frame
  // element, started like the first: what follows one frame follows `load`.
  const { load, onLoad } = useFrameLoad(srcDoc, run, () => setLeft(true));
  useLayoutEffect(() => {
    setStatus("starting");
    setFailure(null);
  }, [load]);

  const lens = frameLensFor(
    anchor,
    workspaceId,
    frameContext,
    identity.projectFilter
  );
  const lensKey = lens.workspaceId ?? "";
  const projectKey = lens.projectId ?? "";
  const filterKey = lens.projectFilter ?? "";
  // The document the page draws this cell for: the one whose room it relays.
  const documentKey = room?.documentId ?? "";
  // The document it draws: the only one it may save.
  const drawnDocumentKey = identity.documentId ?? "";
  // What the host is told the frame draws, its filters included, by value.
  const hostIdentityKey = JSON.stringify(moduleFrameHostIdentity(identity));
  const live = near && !left && !refusal && !contextWaits && !contextFailed;
  // The page's live room, relayed to this frame run (`use-frame-room`).
  const liveRoom = useFrameRoom({
    target: room ?? null,
    frame: () => frameRef.current?.contentWindow ?? null,
    active: live,
    run: load,
    client,
  });
  // What it is told opens beside; none in review, where no link leaves it.
  const opensBeside = useFrameBesideKinds();
  const besideKinds = reviewKey ? undefined : opensBeside;
  const filterRefusedRef = useRef(identity.onProjectFilterRefused);
  filterRefusedRef.current = identity.onProjectFilterRefused;
  const roomGateRef = useRef(liveRoom.gate);
  roomGateRef.current = liveRoom.gate;
  // The page's channel, where the frame's messages are sent as the person
  // (`use-frame-turn`).
  const liveTurn = useFrameTurn({
    target: readOnly || review ? null : (turn ?? null),
    frame: () => frameRef.current?.contentWindow ?? null,
    active: live,
    run: load,
  });
  const turnGateRef = useRef(liveTurn.gate);
  turnGateRef.current = liveTurn.gate;
  // What others do in that channel (a message, an agent answering, a branch,
  // a route), relayed to the frame as it happens (`use-frame-room-events`,
  // frame contract 46). A frame in review hears nothing; a read-only one
  // still hears the room it shows.
  useFrameRoomEvents({
    channelId: review ? null : (turn?.channelId ?? null),
    frame: () => frameRef.current?.contentWindow ?? null,
    active: live,
    run: load,
  });
  useEffect(() => {
    if (!live) return;
    const frameIdentity = JSON.parse(hostIdentityKey) as ModuleFrameIdentity;
    const host = createModuleFrameHost({
      frameWindow: () => frameRef.current?.contentWindow ?? null,
      client,
      prove: (...args) => proveRef.current(...args),
      readCache: queryClient,
      lens: { workspaceId: lensKey || null, projectId: projectKey || null },
      ...(filterKey ? { projectFilter: filterKey } : {}),
      ...(documentKey ? { documentId: documentKey } : {}),
      ...(drawnDocumentKey ? { drawnDocumentId: drawnDocumentKey } : {}),
      onProjectFilterRefused: () => filterRefusedRef.current?.(),
      identity: frameIdentity,
      ...(acts ? { acts: true } : {}),
      ...(podLens ? { podLens: true } : {}),
      ...(proposedKey
        ? { proposed: JSON.parse(proposedKey) as CellFrameProposed }
        : {}),
      ...(reviewKey && reviewRef.current ? { review: reviewRef.current } : {}),
      ...(readSurfaceKey
        ? { readSurface: frameSurfaceOfKey(readSurfaceKey) }
        : {}),
      ...(readOnly ? { readOnly: true } : {}),
      ...(pageInitKey
        ? { pageInit: JSON.parse(pageInitKey) as CellFramePageInit }
        : {}),
      theme: () => themeRef.current,
      locale: () => localeRef.current,
      narrow: () => narrowRef.current,
      ...(pageStarts ? { pageStarts } : {}),
      ...(besideKinds ? { besideKinds } : {}),
      context: {
        value: frameContext.state === "ready" ? frameContext.context : null,
        answer: frameContextAnswer(frameContext),
      },
      onStatus: (s) => {
        setFailure(moduleFrameFailure(s));
        setStatus(moduleFrameStatusOf(s));
      },
      onResize: (h) => setHeight(h),
      onWriteAnswer: (result, request) => {
        // A block's action draws its own result in the frame (an error with
        // a retry, a stale card redrawn): no second word from the host.
        // So do slides: their editor says what was saved, and what was not.
        const receipt =
          request.op === "act" || savesByHand(request)
            ? null
            : writeReceipt(result);
        if (receipt) showReceipt(receipt);
        const stale = readsToRefresh(request, result, frameIdentity);
        for (const id of stale.entityIds) {
          void utils.entities.get.invalidate({ id });
        }
        if (stale.viewId) {
          void utils.views.get.invalidate({ id: stale.viewId });
          void utils.views.execute.invalidate();
        }
        // An icon the picker changed: what draws that place's mark reads again.
        const icon = iconChangedBy(request, result);
        if (icon?.kind === "workspace") {
          void utils.workspaces.adminGet.invalidate({ id: icon.id });
          void utils.workspaces.list.invalidate();
        } else if (icon?.kind === "project") {
          void utils.projects.get.invalidate({ id: icon.id });
          void utils.projects.list.invalidate();
        }
        // Saved by hand: the page written from it is read again.
        if (savesByHand(request) && result.status === "approved") {
          void utils.documents.get.invalidate({
            documentId: request.payload.documentId,
          });
        }
        // A request a card decided: the Review list and needs-you read again.
        if (proposalDecidedBy(request, result)) {
          void utils.proposals.invalidate();
          void utils.signals.invalidate();
        }
      },
      onWriteError: (err, request) => {
        // The editor keeps trying, and says so itself.
        if (savesByHand(request)) return;
        showReceipt(writeErrorReceipt(err));
      },
    });
    const onMessage = (event: MessageEvent) => {
      // A room message from THIS frame's window (opaque origin) goes to its
      // relay; every other message, and a room message of a frame with no
      // room, to the bridge (which answers no room message).
      const frame = frameRef.current?.contentWindow ?? null;
      const gate = roomGateRef.current;
      const fromFrame =
        !!frame && event.source === frame && event.origin === "null";
      if (gate && fromFrame && gate.receive(event.data)) return;
      // A turn message from this frame goes to its turn relay, the same way.
      const turnGate = turnGateRef.current;
      if (turnGate && fromFrame && turnGate.receive(event.data)) return;
      void host(event);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    utils,
    client,
    queryClient,
    lensKey,
    projectKey,
    filterKey,
    documentKey,
    drawnDocumentKey,
    hostIdentityKey,
    live,
    load,
    frameContext,
    acts,
    podLens,
    proposedKey,
    reviewKey,
    readSurfaceKey,
    readOnly,
    pageInitKey,
    pageStarts,
    besideKinds,
  ]);

  // Leaving the board while a page starts is no freeze (`page-starts.ts`).
  useEffect(() => {
    if (!pageStarts) return;
    window.addEventListener("pagehide", pageStarts.left);
    return () => {
      window.removeEventListener("pagehide", pageStarts.left);
      pageStarts.left();
    };
  }, [pageStarts]);

  // A fresh start of the same cell: a new run of the frame.
  const restart = () => {
    setStatus("starting");
    setFailure(null);
    setHeight(undefined);
    setLeft(false);
    setRun((n) => n + 1);
  };

  // A frame that never says it mounted is failed, not "still loading": it is
  // started again ONCE by itself (`FRAME_START_RETRIES`), then fails naming
  // the step.
  useEffect(() => {
    if (!live || status !== "starting") return;
    const timer = setTimeout(() => {
      if (afterFrameStall(stalls.current) === "restart") {
        stalls.current += 1;
        restart();
        return;
      }
      setFailure({ step: "start", attempts: stalls.current + 1 });
      setStatus((s) => (s === "starting" ? "failed" : s));
    }, FRAME_START_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [live, status, load]);

  // The link door and "open this", as for a stored page (`html-frame`). In
  // review no link leaves the frame: the door does not listen.
  const linkDoor = useFrameLinkDoor(frameRef, live && !reviewKey, load);
  // A kit layer the frame asks for on demand (the diagram engine): contract v12.
  useFrameModuleDoor(frameRef, live, load, bundleSlug);
  // ⌘K inside the cell opens the console's command bar (`frame-hotkey-door`;
  // not `on.hotkey` of the bridge host, which a cell in review or a preview
  // might not have running).
  useFrameHotkeyDoor(frameRef, live, load);

  // The mode or the theme changed: the running frame repaints itself (on its
  // reply port, never on its window: `postToFrame`).
  useEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (frame) postToFrame(frame, { type: "synap:theme", theme, themeCss });
  }, [theme, themeCss, status]);

  // The reader's Retry: a fresh start, with its own one restart.
  const again = area.retrying(() => {
    stalls.current = 0;
    restart();
  });

  const t = frameT();
  if (refusal) {
    return (
      <NotRun
        mark={t("renderer.refused.mark")}
        line={refusal.line}
        why={refusal.why}
        action={refusedAction}
      />
    );
  }
  if (contextFailed) {
    // What it draws could not be read: the failure with its step and Retry
    // (which reads the context again), never a frame running on nothing.
    return (
      <ModuleFrameEnd
        end="failed"
        failure={{ step: "context", message: contextFailed.error }}
        subject={subject}
        identity={identity}
        failedContent={failedContent}
        door={refusedAction}
        onRetry={contextFailed.retry}
      />
    );
  }
  if (liveTurn.end) {
    // The frame broke the turn contract: said, with Retry (a new run).
    return (
      <ModuleFrameEnd
        end="failed"
        failure={{ step: "stopped", message: liveTurn.end.violation }}
        subject={subject}
        identity={identity}
        failedContent={failedContent}
        door={refusedAction}
        onRetry={again}
      />
    );
  }
  if (liveRoom.end) {
    // The live document could not open (or broke its rules): the saved text,
    // read-only, under the failure and its Retry. Never an empty editor.
    return (
      <ModuleFrameEnd
        end="room"
        roomEnd={liveRoom.end}
        subject={subject}
        identity={identity}
        failedContent={failedContent}
        door={refusedAction}
        onRetry={again}
      />
    );
  }
  if (
    left ||
    status === "failed" ||
    status === "not-drawn" ||
    status === "needs-input"
  ) {
    return (
      <ModuleFrameEnd
        end={
          left
            ? "left"
            : status === "failed"
              ? "failed"
              : status === "needs-input"
                ? "needs-input"
                : "not-drawn"
        }
        failure={failure}
        subject={subject}
        identity={identity}
        notDrawn={notDrawn}
        failedContent={failedContent}
        door={refusedAction}
        onRetry={again}
      />
    );
  }
  const starting = status !== "ready";
  const look = moduleFrameChrome({ fill, bare, chrome, starting });
  const coverNode = cover ?? (
    <RendererSkeleton
      fill={fill}
      subject={subject}
      height={look.ownSkeletonHeight ? initialHeight : undefined}
    />
  );
  return (
    <div
      ref={area.ref}
      tabIndex={-1}
      role="group"
      aria-label={title}
      className={`flex flex-col gap-2 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40${stretch ? " min-h-0 flex-1" : ""}`}
      data-reads-wide={fill ? "" : undefined}
    >
      {/* The microphone the host lends it (frame contract 57): a child that
          runs the dictation hooks only for a cell that declares `dictate`, so
          every other frame mounts none of them. */}
      <FrameDictationSlot
        enabled={dictate && !readOnly && !review}
        frame={() => frameRef.current?.contentWindow ?? null}
        active={live && status === "ready"}
      />
      {/* Only a cell that writes can hold what is not saved. */}
      {acts && live && !readOnly && !review && (
        <FrameUnsavedGuard
          key={load}
          frame={() => frameRef.current?.contentWindow ?? null}
        />
      )}
      {look.sizeRow && (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="light"
            radius="md"
            startContent={<Maximize2 aria-hidden size={14} />}
            onPress={fullSize.enter}
          >
            {t("fullSize")}
          </Button>
        </div>
      )}
      {/* The box goes full screen, never the frame: it is neither moved nor
          remounted, so the cell keeps its state and its bridge. */}
      <div
        ref={fullSize.boxRef}
        className={`relative ${fullSize.isFull ? "h-full w-full bg-background" : ""}${stretch ? " min-h-0 flex-1" : ""}`}
      >
        {!near || contextWaits ? (
          (cover ?? (
            <RendererSkeleton fill={fill} subject={subject} announce={false} />
          ))
        ) : (
          <>
            {starting && coverNode}
            <ModuleSandbox
              key={load}
              frameRef={frameRef}
              title={title}
              srcDoc={srcDoc}
              height={
                fill
                  ? filledHeightOf({
                      fill: fillHeight,
                      reported: height,
                      grows,
                    })
                  : (height ?? initialHeight)
              }
              full={fullSize.isFull || stretch}
              bare={look.sandboxBare}
              hidden={starting}
              review={reviewKey ? reviewRef.current : null}
              onLoad={onLoad}
            />
            {linkDoor}
          </>
        )}
      </div>
    </div>
  );
}
