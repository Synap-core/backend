"use client";

/**
 * An object drawn by a renderer cell, or its identity card when none draws
 * it. The one place pod admin mounts a module frame (`ModuleFrame`): a cell
 * embedded in a body, a cell's own page, a view's page and an entity's
 * detail all come through here.
 *
 *   RenderedObject  which renderer draws it (`use-object-renderer`), then
 *                   that cell, else the page's own fallback
 *   CellByKey       one cell by its type key: its source on the viewer's
 *                   floor (`widgetDefinitions.get`), then `ModuleCell`
 *   ModuleCell      a module cell's source + the bundle's host modules
 *                   (`use-host-modules`) → the frame
 *
 * Every state is its own drawing, never folded into another:
 *   loading        a view: a skeleton in the frame's shape. A record (its
 *                  card or detail): the page's OWN content, swapped only
 *                  once a cell is ready, so a pod with no bundle never sees a
 *                  skeleton at all
 *   failed         the failure (`DrawFailed`): its headline, the STEP that
 *                  failed and its cause behind Details (`draw-failure.ts`),
 *                  Try again, and the page's own content under it so its
 *                  door stays; a page that asks `failureAlone` (a view's)
 *                  gets the failure, Try again and the basic look only. A
 *                  record whose renderer could not even be chosen: its own
 *                  content with one quiet line
 *   partly read    the bindings read failed (`readFailed`): one quiet line,
 *                  "Showing the default", never an error above a drawn cell
 *   not installed  the page's own content; `fallback` is told, so a view's
 *                  hand-off card can say it to a pod admin
 *   refused        the cell needs the network or a module the bundle lacks
 *                  (`ModuleFrame`'s own state)
 *   not drawn      the cell says it does not draw this object: the page's
 *                  own content, as with no renderer, never a failure
 *   attached       the object opens on a surface attached to it (the
 *                  resolution's `surface`): the page's `attachedLook` draws
 *                  it (a record's page: its HTML page run in the isolated
 *                  frame), else the page's own content
 *
 * A PROPOSED state (frame contract v9, `proposed`): the object as a pending
 * request would leave it. Only a cell that DECLARED the `proposed` input
 * (`cellDeclaresInput`, its installed config) is mounted with it; any other
 * cell is never mounted for it, the page's own content is drawn instead: it
 * would draw the request's values as the object's real ones, or the object
 * as it is where the change belongs.
 */

import {
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Button } from "@heroui/react";
import type {
  AttachedSurfaceRef,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import {
  CELL_FRAME_MAX_BYTES,
  MAP_HOST_SELECTS,
  cellDeclaresInput,
  cellEditsByHand,
  cellMayAct,
  cellPlaysMedia,
  cellMayDictate,
  cellPresentation,
  declaresFrameDictation,
  pageCellInitFields,
  type CellFrameProposed,
  type CellFrameReview,
  type CellFrameViewNarrow,
} from "@synap-core/types/cell-bridge";
import { proposedInputOf } from "./proposed-input-name";
import type { PageCellPlace } from "../views/page-window";
import type { FrameSurface } from "./frame-read-door";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { frameT, type RendererWordSubject } from "./frame-copy";
import { readFailure, type DrawFailure } from "./draw-failure";
import {
  HIDDEN_CODES,
  cellEmbedRead,
  moduleCellSource,
  type ModuleCellSource,
} from "./markdown-model";
import { HtmlFrame, NotRun } from "./html-frame";
import { keepsPageStarts, pageStartsOf, type PageStarts } from "./page-starts";
import { trpc } from "../../../../lib/trpc";
import { humanizeBytes } from "../../../../lib/format";
import { moduleFrameAnchor } from "./use-frame-context";
import {
  DrawFailed,
  ENGINE_FRAME_HEIGHT,
  ModuleFrame,
  RendererSkeleton,
  useFocusAfterRetry,
  useKept,
  type CellFramePageInit,
  type ModuleFrameIdentity,
} from "./module-frame";
import { FillRegionContext } from "./fill-height";
import { useHostModules, type HostModuleSource } from "./use-host-modules";
import {
  localCellFrameHost,
  useCellDefinition,
} from "./local-pack/local-pack-provider";
import { roomCellKey } from "./local-pack/local-pack-model";
import {
  BASIC_PICK,
  choosePick,
  pickKeyOf,
  useDrawnRenderer,
} from "./renderer-pick";
import { rendererSwitchT } from "./renderer-switch-copy";
import { framePackOf } from "./use-object-renderer";
import { roomTargetFor, type FrameRoomTarget } from "./use-frame-room";
import { turnTargetFor, type FrameTurnTarget } from "./use-frame-turn";
import type { FrameAnchor } from "./use-frame-context";

export { RendererSkeleton };

/**
 * Synap's renderers are not on this pod: a mark and one line, beside the
 * door. For a cell that only a renderer can run (an embedded module cell, a
 * cell's own page).
 */
export function RendererNotice({ action }: { action?: ReactNode }) {
  const t = frameT();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-content2 px-3 py-2">
      <StatusPill kind="unknown" label={t("renderer.refused.mark")} />
      <p className="text-small text-foreground/85">
        {t("renderer.notInstalled")}
      </p>
      {action}
    </div>
  );
}

/** The quiet line over the default when the kind's choice could not be read. */
function PartlyRead({ retry }: { retry?: () => void }) {
  return (
    <p className="text-tiny text-foreground/65">
      {frameT()("renderer.partly")}
      {retry && (
        <>
          {" "}
          <button
            type="button"
            onClick={retry}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {frameT()("renderer.partly.retry")}
          </button>
        </>
      )}
    </p>
  );
}

/**
 * The door from a failed draw to the basic look: the same pick as Basic in
 * the header's switch (`renderer-switch.tsx`), for this person and this
 * object only. Once picked the failure goes and the page's own content
 * draws, with the switch's "Not your default" mark and its Reset.
 */
function BasicLookDoor({ subject }: { subject: RendererSubject }) {
  return (
    <Button
      size="sm"
      variant="flat"
      onPress={() => choosePick(pickKeyOf(subject), BASIC_PICK, null)}
    >
      {rendererSwitchT()("failed.basic")}
    </Button>
  );
}

/**
 * A failed draw with its step and cause and Retry, the door beside it; focus
 * returns to it after Retry. `content` (the page's own) sits under it.
 */
export function FailedWithDoor({
  subject,
  failure,
  retry,
  door,
  content,
}: {
  subject: RendererWordSubject;
  failure: DrawFailure;
  retry?: () => void;
  door?: ReactNode;
  content?: ReactNode;
}) {
  const area = useFocusAfterRetry<HTMLDivElement>();
  return (
    <div className="flex flex-col gap-3">
      <div
        ref={area.ref}
        tabIndex={-1}
        className="flex flex-col items-center gap-1 rounded-lg focus:outline-none"
      >
        <DrawFailed
          subject={subject}
          failure={failure}
          onRetry={area.retrying(retry)}
        />
        {door}
      </div>
      {content}
    </div>
  );
}

/**
 * What a placed cell's init is told of its place (frame contract 37): the
 * place a page gave it (`ObjectFrame.page`), only when the cell's installed
 * definition declares `presentation: page` (`pageCellInitFields`, the one
 * rule); null for any other cell, or a cell no page placed. Pure.
 */
export function cellPageInit(
  definition: unknown,
  place: PageCellPlace | null | undefined
): CellFramePageInit | null {
  if (!place) return null;
  const fields = pageCellInitFields(cellPresentation(definition), place);
  return Object.keys(fields).length > 0 ? fields : null;
}

/** A module cell's source + the bundle's host modules → the running frame. */
export function ModuleCell({
  source,
  identity,
  workspaceId,
  title,
  fill = false,
  bare = false,
  chrome,
  door,
  subject = "cell",
  cover,
  notDrawn,
  failedContent,
  room,
  turn,
  dictate,
  acts,
  podLens,
  media,
  proposed,
  review,
  readSurface,
  initialHeight,
  local,
  bundleSlug,
  pageInit,
  pageStarts,
  narrow,
  keepsVersion = false,
}: {
  source: ModuleCellSource;
  identity: ModuleFrameIdentity;
  /** The host's lens; the cell's own space when omitted. */
  workspaceId?: string | null;
  title: string;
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
  /** The host's door beside a cell that does not run (its page, the app). */
  door?: ReactNode;
  subject?: RendererWordSubject;
  /** Drawn while it loads and starts (default: the skeleton). */
  cover?: ReactNode;
  /** The page's own content, when the cell says it does not draw this object. */
  notDrawn?: ReactNode;
  /** Under a failed draw: the page's own content, so its door stays. */
  failedContent?: ReactNode;
  /** The page's live room, when the cell declares one (`roomTargetFor`). */
  room?: FrameRoomTarget | null;
  /** The page's channel, when the cell may send in it (`turnTargetFor`). */
  turn?: FrameTurnTarget | null;
  /** The frame may be lent the microphone: its cell declares `dictate` (`cellMayDictate`). */
  dictate?: boolean;
  /** The frame may send a block's action: its installed cell declares `act` (`cellMayAct`). */
  acts?: boolean;
  /** The frame may search the whole pod: it edits a page or slides by hand (`cellEditsByHand`). */
  podLens?: boolean;
  /** The frame may play a video or a sound it is handed (`cellPlaysMedia`). */
  media?: boolean;
  /** A proposed state, for a cell that declared it (`CellByKey` checks). */
  proposed?: CellFrameProposed | null;
  /** A cell not approved yet: run in review mode (`ModuleFrame`). */
  review?: CellFrameReview | null;
  /** The surface its reads are checked as (a kept version). */
  readSurface?: FrameSurface | null;
  /** Its height until the cell says its own (`ModuleFrame`). */
  initialHeight?: number;
  /**
   * A local pack's cell (`local-pack/`): its frame runs on the local pack's
   * own host modules, reads as the person's draft, and writes nothing while
   * writes are off for the tab. Absent: the pod's set, read as its type.
   */
  local?: {
    modules: HostModuleSource;
    draftId: string;
    readOnly: boolean;
  } | null;
  /**
   * The installed pack that owns the cell (`packOfCell`): the frame runs on
   * that pack's host modules. Absent: the default pack's set.
   */
  bundleSlug?: string;
  /** A page cell's place, for its init (`ModuleFrame`). */
  pageInit?: CellFramePageInit | null;
  /** Synap's own board only (`page-starts.ts`). */
  pageStarts?: PageStarts;
  /** The host's search and stage filter (`ModuleFrame`): not part of the frame's key. */
  narrow?: CellFrameViewNarrow | null;
  /**
   * An editor somebody works in, that saves by hand: while it runs it keeps
   * the version it opened with (its code, its modules, its brand). Another
   * one would take its place, and with it the words not saved yet. The newest
   * is taken when it is opened again, or started again (Retry).
   */
  keepsVersion?: boolean;
}) {
  // The kit layers the cell reaches (`@synap/kit/editor`, and the ones its
  // kit and layers import: frame contract 10), read on demand; a local
  // pack's cell from the local pack's own set.
  const newest = useHostModules(
    true,
    source.code,
    local?.modules ?? null,
    local ? undefined : bundleSlug
  );
  const [running, setRunning] = useState(false);
  const { cell, modules } = useKept(
    { cell: source, modules: newest },
    keepsVersion && running
  );
  const localHost = localCellFrameHost(local ?? null);
  switch (modules.state) {
    case "loading":
      return (
        <>
          {cover ?? (
            <RendererSkeleton
              fill={fill}
              subject={subject}
              height={chrome === "none" ? initialHeight : undefined}
            />
          )}
        </>
      );
    case "failed":
      return (
        <FailedWithDoor
          subject={subject}
          failure={modules.failure}
          retry={modules.retry}
          door={door}
          content={failedContent}
        />
      );
    case "none":
      return <RendererNotice action={door} />;
    case "ready":
      return (
        <ModuleFrame
          code={cell.code}
          deps={cell.deps}
          externalHosts={cell.externalHosts}
          hostModules={modules.modules}
          identity={identity}
          workspaceId={
            workspaceId === undefined ? source.workspaceId : workspaceId
          }
          title={title}
          fill={fill}
          bare={bare}
          chrome={chrome}
          refusedAction={door}
          subject={subject}
          cover={cover}
          notDrawn={notDrawn}
          failedContent={failedContent}
          room={room}
          turn={turn}
          dictate={dictate}
          acts={acts}
          podLens={podLens}
          media={media}
          proposed={proposed}
          review={review}
          readSurface={readSurface ?? localHost.readSurface}
          initialHeight={initialHeight}
          readOnly={localHost.readOnly}
          {...(!local && bundleSlug ? { bundleSlug } : {})}
          {...(pageInit ? { pageInit } : {})}
          {...(pageStarts ? { pageStarts } : {})}
          {...(narrow ? { narrow } : {})}
          {...(keepsVersion ? { onRunning: setRunning } : {})}
        />
      );
  }
}

/**
 * Synap's own board: a `ModuleCell` whose frame keeps the notes of its pages'
 * starts for the person reading (`page-starts.ts`). It waits to know who that
 * is; when that read fails the board runs without the notes.
 */
function BoardCell(props: ComponentProps<typeof ModuleCell>) {
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const userId = me.data?.id;
  const pageStarts = useMemo(
    () => (userId ? pageStartsOf(userId) : undefined),
    [userId]
  );
  if (me.isLoading)
    return (
      <>
        {props.cover ?? (
          <RendererSkeleton
            fill={props.fill}
            subject={props.subject ?? "cell"}
          />
        )}
      </>
    );
  return <ModuleCell {...props} {...(pageStarts ? { pageStarts } : {})} />;
}

/**
 * One cell by its type key, read on the viewer's own floor, drawn as the
 * cell's own page draws it (`CellRun`, `cell-view.tsx`): a module cell in the
 * module frame, an HTML page cell (a kind's card written for the widget host,
 * `generated:company-card`) in the page frame, its reads asked as the cell
 * (`{kind: "cell", typeKey}`) and anchored to what it draws, so the widget
 * host's `context.entityId` is the record (founder dogfood, 7 Dec 2026: every
 * HTML card on a record drew Synap's default look). A cell pod admin cannot
 * run (no source, a page too large to run) or cannot see draws `fallback`; a
 * failed read is an error with Try again and its cause, never the fallback
 * alone: the fallback sits under it, so the page's door stays.
 */
export function CellByKey({
  cellKey,
  identity,
  workspaceId,
  title,
  fill,
  bare,
  fallback,
  footer,
  subject = "cell",
  cover,
  roomDocumentId,
  roomChannelId,
  proposed,
  basicDoor,
  fit = false,
  initialHeight,
  sayTooLarge = false,
  bundleSlug,
  failedContent = fallback,
  review,
  page,
  narrow,
  inUse = true,
}: {
  cellKey: string;
  /** The installed pack that owns the cell (`packOfCell`); absent: the default pack. */
  bundleSlug?: string;
  identity: Omit<ModuleFrameIdentity, "typeKey">;
  workspaceId: string | null;
  title: string;
  fill?: boolean;
  /**
   * Inline but with no ring of its own: the section around it is the only
   * box (Storage's forecast, whose cards are boxes already).
   */
  bare?: boolean;
  fallback: ReactNode;
  /** Under the cell when it runs (the object's own door). */
  footer?: ReactNode;
  subject?: RendererWordSubject;
  /** Drawn while it loads and starts (default: the skeleton). */
  cover?: ReactNode;
  /**
   * The document the PAGE shows (its route): the live room the cell joins
   * when it declares `document.room`. Never taken from the frame.
   */
  roomDocumentId?: string | null;
  /**
   * The channel the PAGE shows (its route): where the cell's messages are
   * sent, as the person, when it declares `chat.send` (`turnTargetFor`).
   * Never taken from the frame.
   */
  roomChannelId?: string | null;
  /**
   * The object as a pending request would leave it: the cell runs with it
   * only when it declared the `proposed` input; otherwise `fallback` is drawn
   * and the cell never runs (it would draw the request as the real object).
   */
  proposed?: CellFrameProposed | null;
  /** Beside a failed draw: the door to the page's basic look (`BasicLookDoor`). */
  basicDoor?: ReactNode;
  /**
   * An HTML page cell takes its page's own height, capped (`fit-height`): a
   * record's card. A page or a record's detail keeps the inline height.
   */
  fit?: boolean;
  /** A module cell's height until it says its own (`ModuleFrame`). */
  initialHeight?: number;
  /**
   * Say so above the fallback when the cell is an HTML page too large to run
   * (`CELL_FRAME_MAX_BYTES`): a page where an editor checks a look (Looks'
   * Real data). Elsewhere the fallback stands alone.
   */
  sayTooLarge?: boolean;
  /** Under a failed draw (default: `fallback`); null: the failure alone. */
  failedContent?: ReactNode;
  /**
   * Draw it in REVIEW MODE (`review-mode.ts`): the review sandbox, no write,
   * no link, and NO live room, channel or action, whatever the cell declares
   * (a look previewed in a picker: the page's own editor stays the one that
   * edits). Absent: the cell runs as installed.
   */
  review?: CellFrameReview | null;
  /**
   * Where a page placed it (`ObjectFrame.page`): a cell that declared
   * `presentation: page` is told `placement` and `hostInset` in its init
   * (`pageCellInitFields`, the one rule); any other cell, nothing.
   */
  page?: PageCellPlace | null;
  /**
   * The host's search and stage filter on the view the cell draws (frame
   * contract 55): sent in its init and, when it changes, as a live update.
   */
  narrow?: CellFrameViewNarrow | null;
  /** `RenderedObject`'s `inUse`. */
  inUse?: boolean;
}) {
  // In a bounded region a filling cell's box stretches with its frame.
  const stretch = useContext(FillRegionContext) && fill;
  // The pod's cell, or a local pack's (`local:<slug>:<key>`): the seam.
  const query = useCellDefinition(cellKey);
  // How the cell is presented is the CELL's declaration (`presentation`,
  // `cellPresentation`), read once here: a control is shown directly (no
  // ring, no Full size row, the skeleton in the frame's own first height);
  // a content cell wears the card. A call site only places (fill, fit,
  // initialHeight), never picks the chrome.
  const chrome = cellPresentation(query.data) === "control" ? "none" : "card";
  // A page cell's place rides its init: only a page cell gets it.
  const pageInit = cellPageInit(query.data, page);
  const source = useMemo(() => moduleCellSource(query.data), [query.data]);
  // A local cell with writes on joins the room under its OWN key, never the
  // installed cell's (`roomCellKey`); with writes off it declares none.
  const roomKey = roomCellKey(cellKey);
  // In review the cell joins no room and sends nothing.
  const room = useMemo(
    () => (review ? null : roomTargetFor(query.data, roomKey, roomDocumentId)),
    [query.data, roomKey, roomDocumentId, review]
  );
  const turn = useMemo(
    () =>
      review
        ? null
        : turnTargetFor(query.data, roomKey, roomChannelId, !!query.local),
    [query.data, roomKey, roomChannelId, query.local, review]
  );
  // The microphone is lent only to a cell that declares `dictate` (installed
  // as a person did; a local pack's while its writes are on), never in review.
  const dictate = review
    ? false
    : query.local
      ? declaresFrameDictation((query.data as { writes?: unknown })?.writes)
      : cellMayDictate(query.data);
  if (query.error) {
    const code = query.error.data?.code;
    if (code && HIDDEN_CODES.has(code)) return <>{fallback}</>;
    return (
      <FailedWithDoor
        subject={subject}
        failure={readFailure("cell", query.error)}
        retry={() => void query.refetch()}
        door={
          basicDoor || footer ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {basicDoor}
              {footer}
            </div>
          ) : undefined
        }
        content={failedContent}
      />
    );
  }
  if (query.isLoading) {
    return (
      <>
        {cover ?? (
          <RendererSkeleton
            fill={fill}
            subject={subject}
            height={chrome === "none" ? initialHeight : undefined}
          />
        )}
      </>
    );
  }
  // Not a module: an HTML page small enough to run, or nothing pod admin runs.
  const read = source
    ? null
    : cellEmbedRead({ isLoading: false, error: null, data: query.data });
  // (`htmlPage`, not `page`: `page` is the place a page gave the cell.)
  const htmlPage = read?.state === "page" && !read.tooLarge ? read : null;
  // A proposed state goes ONLY to a cell that declared it can draw one (a
  // document edit: the `proposed-edit` input, `proposedInputOf`).
  if (proposed && !cellDeclaresInput(query.data, proposedInputOf(proposed)))
    return <>{fallback}</>;
  if (sayTooLarge && read?.state === "page" && read.tooLarge) {
    const t = frameT();
    return (
      <div className="flex flex-col gap-2">
        <NotRun
          mark={t("tooLarge.here")}
          line={t("tooLarge.line", {
            size: humanizeBytes(read.bytes),
            max: humanizeBytes(CELL_FRAME_MAX_BYTES),
          })}
        />
        {fallback}
      </div>
    );
  }
  const boxClass = `flex flex-col gap-2${stretch ? " min-h-0 flex-1" : ""}`;
  if (htmlPage) {
    return (
      <div className={boxClass}>
        <HtmlFrame
          html={htmlPage.html}
          // The host's lens (the record's space); else the cell's own.
          workspaceId={workspaceId ?? htmlPage.workspaceId}
          title={title}
          fill={fill}
          surface={{ kind: "cell", typeKey: cellKey }}
          anchor={moduleFrameAnchor(identity)}
          refusedAction={basicDoor}
          fit={fit}
          {...(review ? { review } : {})}
        />
        {footer && <div className="flex justify-end">{footer}</div>}
      </div>
    );
  }
  if (!source) return <>{fallback}</>;
  const Cell = keepsPageStarts({
    cellKey,
    row: query.data,
    review: !!review,
    local: !!query.local,
  })
    ? BoardCell
    : ModuleCell;
  // It edits a page or slides by hand, as the installed cell does.
  const byHand =
    !review && !proposed && !query.local && cellEditsByHand(query.data);
  return (
    <div className={boxClass}>
      <Cell
        // Another document is another editor: nothing of the first one stays.
        key={byHand ? `by hand ${identity.documentId ?? ""}` : undefined}
        source={source}
        identity={{ ...identity, typeKey: cellKey }}
        workspaceId={workspaceId}
        title={title}
        fill={fill}
        bare={bare}
        chrome={chrome}
        subject={subject}
        cover={cover}
        notDrawn={fallback}
        failedContent={failedContent}
        door={basicDoor}
        // A proposed state never writes the live room: it joins the room
        // the PAGE names read-only (a board draws its pending change over
        // the board as it is), and none when the page names none.
        room={proposed ? (room ? { ...room, readOnly: true } : null) : room}
        // A proposed state sends nothing.
        turn={proposed ? null : turn}
        // The microphone is lent to a declared cell only; a proposed state records nothing.
        dictate={!proposed && dictate}
        // A block's action only from a cell whose installed row declares it
        // (only a bundle from Synap may); a proposed state never acts.
        // A local pack's cell never acts: its code is not the pod's verified
        // bundle (`cellMayAct` trusts the INSTALLED row).
        acts={!review && !proposed && !query.local && cellMayAct(query.data)}
        // The same row, for its search (frame contract 78); the pod checks it.
        podLens={byHand}
        // It plays what it is handed (`files.media`): on the pod's word.
        media={!review && !query.local && cellPlaysMedia(query.data)}
        keepsVersion={byHand && inUse}
        {...(narrow ? { narrow } : {})}
        proposed={proposed ?? null}
        review={review ?? null}
        initialHeight={initialHeight}
        local={query.local}
        {...(bundleSlug ? { bundleSlug } : {})}
        {...(pageInit ? { pageInit } : {})}
      />
      {/* The door stays under the cell in every state it draws. */}
      {footer && <div className="flex justify-end">{footer}</div>}
    </div>
  );
}

/**
 * Whether a renderer cell will draw `subject` here (the resolution picked a
 * frame cell this pod runs, or the person picked one; their Basic draws
 * none). A page reads it to place what sits around the drawing (its
 * header's door), from the same reads `RenderedObject` makes.
 */
export function useDrawsCell(
  subject: RendererSubject,
  workspaceId: string | null
): boolean {
  const { state, drawn } = useDrawnRenderer(subject, { workspaceId });
  return state.state === "resolved" && drawn.cellKey !== null;
}

/**
 * Whether the cell drawing `subject` declared it draws a document edit over
 * the document (`proposed-edit`, frame contract 54): the check `CellByKey`
 * makes before it hands one over, from the same read. False while it is read.
 */
export function useDrawsProposedEdit(
  subject: RendererSubject,
  workspaceId: string | null
): boolean {
  const { state, drawn } = useDrawnRenderer(subject, { workspaceId });
  const cellKey = state.state === "resolved" ? drawn.cellKey : null;
  const cell = useCellDefinition(cellKey ?? "");
  return cellKey !== null && cellDeclaresInput(cell.data, "proposed-edit");
}

/**
 * A frame identity naming only its anchor (none: an empty identity), and,
 * when the page shows the selected step beside the flow (`hostSelects`), the
 * host filter that asks the frame for it (`MAP_HOST_SELECTS`: a frame that
 * does not know the filter draws as it always did).
 */
export function frameAnchorIdentity(
  anchor: FrameAnchor | null,
  hostSelects = false
): Omit<ModuleFrameIdentity, "typeKey"> {
  return {
    ...(anchor ? { anchor } : {}),
    ...(hostSelects ? { filters: { ...MAP_HOST_SELECTS } } : {}),
  };
}

/** What a cell drawing `subject` is told it draws. */
export function subjectIdentity(
  subject: RendererSubject,
  anchor?: FrameAnchor | null,
  hostSelects = false
): Omit<ModuleFrameIdentity, "typeKey"> {
  switch (subject.kind) {
    case "view":
      return { viewId: subject.viewId };
    case "document":
      // A document a request would create has no id yet: its frame is anchored
      // to nothing and draws its proposed body.
      return subject.documentId ? { documentId: subject.documentId } : {};
    case "entity":
      return { entityId: subject.entityId, profileSlug: subject.profileSlug };
    default:
      return frameAnchorIdentity(
        subjectFrameAnchor(subject, anchor),
        hostSelects
      );
  }
}

/** A surface the object opens on, as the page is handed it to draw. */
export interface AttachedLookToDraw {
  surface: AttachedSurfaceRef;
  /** Its body: `html`, `document`, `view`, `bento`… */
  body: string;
  title: string | null;
}

/**
 * What the page's own content is told: whether no bundle is on this pod, and
 * whether the person picked the basic look for this object.
 */
export interface FallbackContext {
  notInstalled: boolean;
  basic: boolean;
}

/**
 * The anchor a cell drawing `subject` is opened on (its `synap:init`
 * `anchor`, frame contract v3): a scope's Home on the space or project
 * itself; an engine object on itself, by the anchor kind the pod places
 * (`surfaces.context`): a playbook, an automation, and a run by the table it
 * lives in, which only its page knows (`anchor`). A capability has no anchor
 * the pod places: its cell gets none. Anything else: none (its init names it).
 */
export function subjectFrameAnchor(
  subject: RendererSubject,
  anchor?: FrameAnchor | null
): FrameAnchor | null {
  if (anchor !== undefined) return anchor;
  if (subject.kind === "home") {
    // A kind's Home is anchored on no scope: its cell's init names it.
    return subject.of === "profile"
      ? null
      : { kind: subject.of, id: subject.id };
  }
  if (subject.kind === "engine") {
    if (
      subject.objectKind === "playbook" ||
      subject.objectKind === "automation"
    ) {
      return { kind: subject.objectKind, id: subject.objectId };
    }
  }
  return null;
}

/**
 * An object drawn by whichever renderer the one resolution picks, else the
 * page's own `fallback` (its identity card, or a record's fields).
 */
export function RenderedObject({
  subject,
  workspaceId,
  title,
  fill,
  fallback,
  drawnFooter,
  roomDocumentId,
  proposed,
  attachedLook,
  anchor,
  sayTooLarge = false,
  hostSelects = false,
  failureAlone = false,
  narrow,
  inUse = true,
}: {
  subject: RendererSubject;
  workspaceId: string | null;
  title: string;
  fill?: boolean;
  fallback: ReactNode | ((context: FallbackContext) => ReactNode);
  /** Under a drawn cell (the object's own door). */
  drawnFooter?: ReactNode;
  /**
   * The document whose live room a drawing cell may join (it must declare
   * `document.room`): the page's own (a document's route, a canvas view's
   * document). Absent: no room.
   */
  roomDocumentId?: string | null;
  /**
   * Draw the object as a pending request would leave it (frame contract v9):
   * only a cell that declared the `proposed` input draws it; otherwise the
   * page's own `fallback` does.
   */
  proposed?: CellFrameProposed | null;
  /**
   * The object opens on a surface attached to it (the one resolution's
   * `surface` answer: a page in its `detail` slot, or its kind's attached
   * page): what the page draws for it, or null to keep its own `fallback`.
   * Absent: the fallback.
   */
  attachedLook?: (look: AttachedLookToDraw) => ReactNode | null;
  /**
   * The object a drawing cell is anchored to, when the subject alone cannot
   * say it (a run: `playbook_run` or `automation_run`); `subjectFrameAnchor`.
   */
  anchor?: FrameAnchor | null;
  /** `CellByKey`'s `sayTooLarge`: an editor's check of a look. */
  sayTooLarge?: boolean;
  /**
   * The page shows the step selected on an engine object's flow beside it
   * (its `FrameSelectionProvider`): the frame is asked to say which one.
   */
  hostSelects?: boolean;
  /**
   * A failed draw shows only its failure, Try again and the basic look,
   * never the page's own content under it. A view's page asks it: pod admin
   * is where its views are drawn (decisions 544dfb81, c91d26dc), so the card
   * that sent the reader elsewhere does not belong under a failure.
   */
  failureAlone?: boolean;
  /**
   * The host's search and stage filter on the view a cell draws (frame
   * contract 55): they narrow the saved view, never replace it. NOT part of
   * the frame's key: a change is posted to the running frame as an update,
   * so typing in a search box never reloads the frame.
   */
  narrow?: CellFrameViewNarrow | null;
  /**
   * False while the page keeps it out of sight (an editor the person is done
   * with): it then takes a new version like any other cell.
   */
  inUse?: boolean;
}) {
  const { state, drawn } = useDrawnRenderer(
    subject,
    { workspaceId },
    { asChosen: Boolean(proposed) }
  );
  const words: RendererWordSubject =
    subject.kind === "view"
      ? "view"
      : subject.kind === "entity"
        ? "entity"
        : "cell";
  const own = (notInstalled: boolean, basic = false): ReactNode =>
    typeof fallback === "function"
      ? fallback({ notInstalled, basic })
      : fallback;
  // A record's own content is complete without a renderer: it is drawn
  // while the reads load, and stays when they fail. So is an engine object's
  // hand-drawn page (its playbook, automation, run or capability body).
  const record = subject.kind === "entity" || subject.kind === "engine";
  // The person picked the basic look (the switch, or a failed draw's door):
  // the page's own content, whatever the renderers' reads say.
  if (drawn.applied?.kind === "basic") return <>{own(false, true)}</>;
  const basicDoor = <BasicLookDoor subject={subject} />;
  if (state.state === "loading") {
    return record ? (
      <>{own(false)}</>
    ) : (
      <RendererSkeleton fill={fill} subject={words} />
    );
  }
  if (state.state === "failed") {
    if (record) {
      return (
        <div className="flex flex-col gap-3">
          <PartlyRead retry={state.retry} />
          {own(false)}
        </div>
      );
    }
    return (
      <FailedWithDoor
        subject={words}
        failure={state.failure}
        retry={state.retry}
        door={basicDoor}
        content={failureAlone ? null : own(false)}
      />
    );
  }
  const { resolution, status } = state;
  if (resolution.kind === "surface" && attachedLook) {
    const look = attachedLook({
      surface: resolution.surface,
      body: resolution.body,
      title: resolution.title ?? null,
    });
    if (look) return <>{look}</>;
  }
  const partly = resolution.readFailed ? <PartlyRead /> : null;
  // The one resolution's cell, or the one the person picked over it.
  const cellKey = drawn.cellKey;
  if (cellKey) {
    const identity = subjectIdentity(subject, anchor, hostSelects);
    const fallbackNode = own(false);
    return (
      <div className="flex flex-col gap-3">
        {partly}
        <CellByKey
          // A new pick is a new frame, never the old one fed another cell.
          key={cellKey}
          cellKey={cellKey}
          identity={identity}
          workspaceId={workspaceId}
          title={title}
          fill={fill}
          fallback={fallbackNode}
          footer={drawnFooter}
          subject={words}
          roomDocumentId={roomDocumentId}
          proposed={proposed ?? null}
          basicDoor={basicDoor}
          failedContent={failureAlone ? null : fallbackNode}
          // A record's card is drawn at its own height, not a page's.
          fit={subject.kind === "entity" && subject.slot === "entity-card"}
          // An engine object's canvas (a flow) gets room before it says
          // its own height.
          {...(subject.kind === "engine"
            ? { initialHeight: ENGINE_FRAME_HEIGHT }
            : {})}
          sayTooLarge={sayTooLarge}
          inUse={inUse}
          {...(narrow ? { narrow } : {})}
          {...(record ? { cover: fallbackNode } : {})}
          // A cell of another pack than the default runs on its own kit.
          {...(framePackOf(status, cellKey)
            ? { bundleSlug: framePackOf(status, cellKey) }
            : {})}
        />
      </div>
    );
  }
  const node = own(!status.bundle);
  if (!partly) return <>{node}</>;
  return (
    <div className="flex flex-col gap-3">
      {partly}
      {node}
    </div>
  );
}
