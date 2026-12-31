/**
 * THE frame read door: a framed surface's read, checked by the
 * SERVER against what the surface declares, run as the viewer, and logged.
 * tRPC `surfaces.frameRead` and Hub `POST /frame/read` both call `frameRead`.
 *
 * A host (the web ViewFrame, the desktop's frames, pod admin's HTML and
 * module frames, relay, the renderer bundle) forwards each
 * `window.synap.query(op, params)` of a frame here, naming the surface the
 * frame draws: `{kind: "cell", typeKey}`, `{kind: "document", id}`, or
 * `{kind: "draft", draftId}` for a person's own unsaved draft (a preview).
 *
 *   1. The op must be in the ceiling (`CELL_BRIDGE_READ_OPS`), its params are
 *      narrowed to the op's own list (`pickBridgeParams`).
 *   2. The surface is loaded AS THE VIEWER: a cell type in the frame's space
 *      (or pod-wide), an html page the viewer may read (`isFramePage`: an
 *      `html` document, or an html-embed cell's source). Not found → 404.
 *   3. Its declaration (`widget_definitions.reads`, `documents.metadata.reads`)
 *      decides: a read outside it is REFUSED (403 `FRAME_READ_UNDECLARED`),
 *      whatever the host checked. A CELL that declares nothing reads
 *      nothing (403 `FRAME_READ_UNDECLARED`, logged `declared: false`,
 *      finding e8258461): every cell write stores a declaration. A PAGE
 *      that declares nothing is still answered (backward compatible, logged
 *      `declared: false`; finding 39e50788 closes it the same way).
 *   4. Every call is logged (`frame_read_log`) BEFORE it is answered or
 *      refused; a log that cannot be written fails the read.
 *   5. The read runs with the viewer's own context (`runFrameReadOp`): the
 *      pod floors it to what this viewer may see. The lens is the door's: an
 *      html page reads in its own space; a cell or a draft in the space the
 *      host named, which the viewer must be able to read.
 *   6. The space the read runs in is judged as the CALLER, not only the
 *      person: a key bound to one space (`ctx.keyWorkspaceId`) reads in that
 *      space only (a page of another space: 403 `FRAME_SPACE_FORBIDDEN`,
 *      whatever the person may read), and a host-named lens is read with the
 *      key's grant (`canRead` with the caller's principal).
 *   7. A PROJECT lens (frame contract 7, the space map): a cell or a draft
 *      whose host names `projectId` reads each op of
 *      `CELL_BRIDGE_PROJECT_SPACE_OPS` in every space of that project
 *      (`listProjectSpaceIds`: its home space, then the spaces it uses) that
 *      the CALLER reads (`callerReadsLens`, one check per space: a key bound
 *      to one space, or granted some, reads those only; a space the person
 *      is not in is never read). Never wider than the host's single-space
 *      read could be. The spaces run together; the answer is a
 *      `CellBridgeProjectAnswer` (one entry per space, a failed space said
 *      as `unavailable`). A project the caller cannot see: 403
 *      `FRAME_SPACE_FORBIDDEN`. Every other op reads in `workspaceId` as
 *      before; a page ignores the project (it reads in its own space). The
 *      caller's project spaces are kept a few seconds
 *      (`PROJECT_SPACES_MEMO_MS`), and the log line names the project and
 *      how many spaces the read ran in.
 *   8. A BATCH read (frame contract 8): `flow.of` and `attention.needsYou`
 *      with `profileSlugs`, `playbook.process` with `playbookIds`, answer a
 *      `CellBridgeBatchAnswer` (one item per key, each its own outcome;
 *      on a project, one per space). One call, one log line, one count
 *      against the budget.
 *   9. A BOARD (`{kind: "board", documentId}`): the board a pod app draws
 *      (`<SynapBoard>` through `createBoardHandlers`) on its document. The
 *      door loads the whiteboard VIEW that owns the document as the viewer
 *      (a view they cannot read: 404), reads in the view's own space, which
 *      the caller must read (the key's binding and grant: 403
 *      `FRAME_SPACE_FORBIDDEN`), and answers only the board's read set
 *      (`BOARD_FRAME_READS`): any other op is 403 `FRAME_READ_UNDECLARED`.
 *      Same budget, log and floor as every frame read.
 *  10. A PROPOSAL (`{kind: "proposal", proposalId}`, plan 98b7dd37 wave 1):
 *      a cell that is not approved yet, run live in review. Only a PENDING
 *      `cell/define` proposal the viewer may see (`assertProposalVisibleTo`,
 *      the floor the review page reads) is a surface; anything else is 404,
 *      nothing logged. It declares what its payload declares (`reads`, the
 *      same field its approval writes onto the cell's row) and nothing more:
 *      a candidate that declares NO reads reads nothing (403
 *      `FRAME_READ_UNDECLARED`, logged `declared: false`), never "everything
 *      the viewer can", unlike a stored cell. It reads in the proposal's own
 *      space, which the CALLER must read (403 `FRAME_SPACE_FORBIDDEN`); a
 *      pod-wide candidate reads in the host's lens, as a cell. No project
 *      lens. Same budget, log and floor as every frame read. The host runs
 *      its frame in review mode (`@synap-core/types/cell-bridge`
 *      `review-mode.ts`: no write, no network, no link, no dialog).
 *      SAMPLE DATA BY DEFAULT (founder, 7 Dec 2026, review ea11811e B1):
 *      until a proposal's reads are limited to what its PROPOSER could read,
 *      the door serves NO real row to a review frame unless the call says
 *      the viewer chose "Run with my data" (`withMyData: true`); without it
 *      every read of a proposal surface is refused (403
 *      `FRAME_READ_REVIEW_SAMPLE_ONLY`, logged refused) and the host answers
 *      from its sample data. The opt-in never widens the declaration: an
 *      undeclared read is still 403 `FRAME_READ_UNDECLARED`. Other surfaces
 *      ignore the flag. The proposal is loaded ONCE per read, projected to
 *      the fields the door and the visibility rule read (never its payload,
 *      which holds the cell's source).
 *  11. A CELL VERSION (`{kind: "cell-version", cellId, version}`, cell map
 *      96e557eb slice C3): one kept version of a cell (`cell-versions.ts`:
 *      a draft, the live one or a superseded one), previewed. NO HOST USES
 *      IT YET (7 Dec 2026): the pod admin cell page will. It is a REVIEW
 *      surface, the same rule as a proposal (10): it declares what THAT
 *      version declares (`definition.reads`; none declared, or `[]`: it
 *      reads nothing), never what the live cell declares; it reads in the
 *      cell's own space (a pod-wide cell in the host's lens), which the
 *      CALLER must read (403 `FRAME_SPACE_FORBIDDEN`); sample data unless
 *      `withMyData: true`. Who sees it: whoever may read the cell's space
 *      (any person for a pod-wide cell), as the `cells.versions.get` door
 *      (`cell-version-lifecycle.ts`). Every hidden case (no such cell, no
 *      such version, a cell of a space the person cannot read, a draft
 *      included) is the same 404, nothing logged. One projected read: the
 *      cell's space and the version's `reads`, never its source.
 *  12. THE OPT-IN IS A PERSON'S (founder, 7 Dec 2026): on a review surface
 *      (10, 11), `withMyData: true` from an agent caller (an agent key, the
 *      Intelligence Service's key, an acting agent) or from a key handed to
 *      another app (a non-CLI integration key, as `rejectAgentReviewer`) is
 *      refused (403 `FRAME_READ_PERSON_ONLY`, logged refused): code nobody
 *      approved never reads a person's data on an agent's say-so. A
 *      person's own session (tRPC) or own key (a PAT, the CLI) may opt in.
 *      Principled default, named so it can be overridden.
 *  13. THE LOAD (design aa6166ee, observe only): the host may send the
 *      frame load a read belongs to (`loadId`) and its depth in it
 *      (`depth`, `@synap-core/types/cell-bridge` `read-load.ts`). The door
 *      logs them as sent, each kept only when valid
 *      (`sanitizeFrameReadLoad`: else null, never an error), and never uses
 *      them for access or the budget. The surface inspect and the
 *      `surface-over-budget` space health check read them per load.
 *  14. SYNAP-ONLY READS (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`: `chat.channel`,
 *      `chat.messages`, `chat.members`, and from frame contract 37 the
 *      room's `chat.mentionables` and `chat.search`; `proposals.get`; from
 *      frame contract 49 a session room's cards, `sessions.room`;
 *      founder default of the renderers
 *      wave review, 15 Dec 2026, open to override): the same fence as
 *      `chat.send`. Only an installed cell of a renderer bundle from Synap
 *      (`FRAME_ROOM_SOURCE`: its pod-wide `installed` row under
 *      `cell:<slug>:<key>`, the bundle's source `synap`), the person's own
 *      draft (a local pack on their own computer) or an app's ROOM (15)
 *      reads a conversation; any other surface (a third-party pack, an HTML
 *      page, a generated cell, a review, a board) is refused 403
 *      `FRAME_READ_SYNAP_ONLY`, logged refused, even when it declares the
 *      read. The install door refuses such a bundle first
 *      (`RENDERER_BUNDLE_ROOM_NOT_SYNAP`). A read any surface may make whose
 *      procedure also carries a conversation (`FRAME_READS_WITH_WORDS`) is
 *      answered whole to those three, and without what was said to the rest
 *      (`frame-said.ts`).
 *  15. A ROOM (`{kind: "room", channelId}`, founder, 20 Dec 2026, the room
 *      package, plan 958051ce): the room a pod app draws on its own site
 *      (the SDK's room handlers) for ONE conversation. The door reads the
 *      channel as the CALLER (the person's channel visibility rule, the
 *      key's binding and grant: `canRead` of its `channel:` room); one the
 *      caller cannot read is 404, nothing logged. It reads in the channel's
 *      own space and answers only the room's read set
 *      (`roomFrameReads(channelId)`: every read that names a channel pinned
 *      to THIS channel, the question, the request and who the viewer is):
 *      any other op, or a read of another channel, is 403
 *      `FRAME_READ_UNDECLARED`. A conversation is the room's to read, so the
 *      Synap-only fence (14) admits it: an app reads the one conversation
 *      the person opened in it, never another. Same budget, log and floor
 *      as every frame read.
 *  16. THE COMMAND BAR FOR A KEY PINNED TO SPACES (plan "one input", lane
 *      E; `frame-bar-grant.ts`): the Hub REST door admits such a key (the
 *      fence's room arm) to one more surface, the pod's command bar cell,
 *      and says so (`frameBarArm`). Then only the bar's pod-wide installed
 *      row is read (a space's row under its key: 403 `FRAME_ROOM_ONLY`), in
 *      a space where the key reads every subject of the frame floor whole
 *      (`barReadsSpace`; else 403 `FRAME_SPACE_FORBIDDEN` with `missing`), a
 *      project's reads across only those of its spaces, and never pod-wide
 *      or with no lens (403 `FRAME_SPACE_FORBIDDEN`). Its declared reads,
 *      the budget, the log and every op's own floor are as for any frame.
 *
 *  17. A PAGE ON A BOARD (`page.read`, frame contract 60): a Synap frame asks
 *      one read AS an html page it draws. The outer call is judged as any
 *      frame's (Synap-only, declared) and hands over to {@link readAsPage}:
 *      the page's own floor, declaration, space and log. Two rules of its
 *      own. THE PAGE PAYS: the read is counted against that page on that
 *      frame, never the frame's own budget (a looping page would leave the
 *      board none), and every page of one frame shares a ceiling
 *      ({@link FRAME_PAGES_READ_LIMIT}), so naming many pages is no way
 *      around it. And a page that declares NOTHING reads nothing here (403
 *      `FRAME_READ_UNDECLARED`): it runs without anyone opening it, unlike on
 *      its own page (3).
 *
 *  18. A LIVE SOURCE (`CELL_BRIDGE_PERSON_ONLY_READ_OPS`: `source.live`,
 *      `source.image`, frame contract 62): what a service lets the pod show
 *      and forbids it to keep or give to an AI. Answered for a signed-in
 *      PERSON's own session only: an agent, any key and every caller of the
 *      Hub REST door are refused (403 `FRAME_READ_PERSON_ONLY`, logged
 *      refused, nothing read). And only for a surface that DECLARES it: a
 *      page or a draft that declares nothing, answered for other reads, is
 *      refused here (403 `FRAME_READ_UNDECLARED`). The log keeps the params'
 *      hash, never an answer.
 *
 *  19. THE SURFACE'S DOCUMENT (`comments.threads`, frame contract 68): a read
 *      about the document a frame is drawn for takes that document from the
 *      SURFACE, never from the frame's params
 *      (`frameSurfaceDocumentId`): an html page is its own id; a cell or a
 *      draft takes the host's `documentId` (pod admin's document page: its
 *      route's document, the one whose room it relays to the frame), as the
 *      host stamps a project filter. Any other surface has none, and the op
 *      is refused. The read itself is the viewer's (the document's floor).
 *
 * PREVIEWS. A person's OWN unsaved draft (the desktop's Cell Studio) is
 * `{kind: "draft", draftId}`: nothing of it is stored, so it declares nothing
 * and reads live with that person's access, logged `surface_kind = "draft"`
 * (the preview mark) and `declared = false`. The draft id is the host's (one
 * per draft); the first person whose read reaches it claims it
 * (`frame_drafts`, one insert on its key, kept past the log's retention), and
 * anyone else naming it is refused (403 `FRAME_DRAFT_NOT_YOURS`, logged
 * refused). A candidate cell someone PROPOSED is not a draft: it reads as
 * `{kind: "proposal"}` (10), declared reads only. A marketplace
 * preview of code from outside the pod never comes here: its host answers
 * from a sample dataset. A frame with no surface reads nothing (its host).
 */

import { createHash } from "node:crypto";
import {
  db,
  and,
  drizzleSql,
  eq,
  getActingAgentUserId,
  getRequestGrant,
  inArray,
  isNull,
  or,
} from "@synap/database";
import {
  channels,
  frameDrafts,
  frameReadLog,
  projects,
  proposals,
  ProposalStatus,
  rendererBundles,
  views,
  widgetDefinitions,
  widgetDefinitionVersions,
  workspaces,
} from "@synap/database/schema";
import {
  BOARD_FRAME_READS,
  roomFrameReads,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MAX_SPACES,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PROJECT_REFUSED_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_SPACE_NARROW_OPS,
  CELL_BRIDGE_SPACE_NARROW_PARAM,
  COMMAND_BAR_SLOT,
  FRAME_READ_UNDECLARED,
  FRAME_ROOM_SOURCE,
  isCellBridgePersonOnlyReadOp,
  CELL_BRIDGE_EDITOR_POD_LENS_OPS,
  cellEditsByHand,
  isCellBridgePodLensOp,
  isCellBridgeReadOp,
  isCellBridgeSynapOnlyReadOp,
  isReadDeclared,
  pickBridgeParams,
  sanitizeFrameReadLoad,
  storedDeclaredReads,
  type CellBridgeDeclaredReads,
  isWholeGraphCellKey,
} from "@synap-core/types/cell-bridge";
import type { Context } from "../../types/context.js";
import { canRead, userPrincipal, type Principal } from "../../access/door.js";
import { isAgentCaller } from "../library/agent-door.js";
import { isPersonSession } from "../capabilities/market-source-visibility.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import { assertLoadedProposalVisibleTo } from "../../utils/proposal-visibility.js";
import {
  hydrateUsedWorkspaces,
  listProjectSpaceIds,
} from "../../utils/project-workspace.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { isUuid } from "@synap-core/types/property-render";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  readActiveRendererBundleSlug,
  readDefaultCommandBarCellKey,
} from "../renderers/read-renderer-bundle.js";
import {
  runAcrossProjectSpaces,
  readProjectDataKinds,
  readProjectDataSpaces,
  readProjectGraphSkeleton,
  readProjectWorkGraph,
  readProjectOpenAsks,
  frameSurfaceDocumentId,
  readProjectEntitiesCount,
  readProjectEntitiesAggregate,
  readProjectEntitiesWindow,
  readProjectAskAnswer,
  readProjectFindThings,
  readProjectMentionables,
  readProjectPaletteSearch,
  readProjectPaletteRoute,
  readProjectSearchRecords,
  runEngineAcrossProjectSpaces,
  runFrameReadOp,
} from "./frame-read-ops.js";
import { shortMemo } from "./short-memo.js";
import { judgeRoomRead, type RoomVerdict } from "./frame-room-grant.js";
import { barMissingIn, barReadsSpace } from "./frame-bar-grant.js";
import { FRAME_READS_WITH_WORDS } from "./frame-said.js";
import { TRPCError } from "@trpc/server";
import {
  assertUserRateLimit,
  type UserRateLimit,
} from "../../middleware/ai-rate-limit.js";
import { isLabPreviewSource } from "../renderers/lab-preview-source.js";

/** The surface a frame draws, as its host names it. */
export type FrameSurface =
  | { kind: "cell"; typeKey: string }
  | { kind: "document"; id: string }
  | { kind: "draft"; draftId: string }
  | { kind: "board"; documentId: string }
  | { kind: "room"; channelId: string }
  | { kind: "proposal"; proposalId: string }
  | { kind: "cell-version"; cellId: string; version: number };

export const FRAME_SURFACE_KINDS = [
  "cell",
  "document",
  "draft",
  "board",
  "room",
  "proposal",
  "cell-version",
] as const;

/** Another person's draft: refused, whatever it asks. */
export const FRAME_DRAFT_NOT_YOURS = "FRAME_DRAFT_NOT_YOURS" as const;

/**
 * A Synap-only read (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`) from a surface that is
 * neither a Synap bundle's installed cell nor the person's own draft (14).
 */
export const FRAME_READ_SYNAP_ONLY = "FRAME_READ_SYNAP_ONLY" as const;

/**
 * `withMyData: true` on a review surface from a caller that is not a person
 * (an agent, or a key handed to another app): refused (12). Also a live
 * source read by anyone but a signed-in person (18).
 */
export const FRAME_READ_PERSON_ONLY = "FRAME_READ_PERSON_ONLY" as const;

/**
 * A proposal surface read without the viewer's "Run with my data" opt-in
 * (`withMyData: true`): refused, so a review frame gets no real row; its host
 * answers from sample data (`review-mode.ts`).
 */
export const FRAME_READ_REVIEW_SAMPLE_ONLY =
  "FRAME_READ_REVIEW_SAMPLE_ONLY" as const;

/**
 * A project filter the door will not answer (400): on a surface that is not a
 * cell in a space, given with a project lens, or on an op that is a set of
 * the space's records the pod cannot narrow to the project
 * (`CELL_BRIDGE_PROJECT_FILTER_OPS`). Never the whole space dressed as the
 * project's.
 */
export const FRAME_PROJECT_FILTER_UNSUPPORTED =
  "FRAME_PROJECT_FILTER_UNSUPPORTED" as const;

/**
 * A project the caller sees, filtered into a space it is neither homed in nor
 * used by (403). A project the caller cannot see is `FRAME_SPACE_FORBIDDEN`
 * instead, the same answer as a project that does not exist.
 */
export const FRAME_PROJECT_NOT_IN_SPACE = "FRAME_PROJECT_NOT_IN_SPACE" as const;
/**
 * An op whose records are not filed by project (`CELL_BRIDGE_PROJECT_REFUSED_OPS`:
 * activity), read on a project, lens or filter (400): the frame says the
 * reason, never shows an empty list as the project's.
 */
export const FRAME_READ_NOT_BY_PROJECT = "FRAME_READ_NOT_BY_PROJECT" as const;

/**
 * A pod-wide read (`podWide: true`, frame contract 39) the door will not
 * answer: from any surface but the command bar slot's cell
 * (`COMMAND_BAR_SLOT`), on an op a host may not stamp pod-wide
 * (`CELL_BRIDGE_POD_LENS_OPS`), or with a project lens or filter. A key
 * bound to one space reads no pod-wide floor either (`FRAME_SPACE_FORBIDDEN`,
 * as any lens it does not reach).
 */
export const FRAME_POD_LENS_REFUSED = "FRAME_POD_LENS_REFUSED" as const;

/**
 * A read narrowed to one space (`space`, frame contract 40,
 * `CELL_BRIDGE_SPACE_NARROW_OPS`) the door will not answer: a value that is
 * not a space id, from a surface that is not a cell or a draft, with a
 * project lens or filter or the pod-wide stamp, or in a host-named space
 * other than the one it names (400). A space the caller cannot read is
 * `FRAME_SPACE_FORBIDDEN` (403), as any lens it does not reach.
 */
export const FRAME_SPACE_NARROW_REFUSED = "FRAME_SPACE_NARROW_REFUSED" as const;

/** Too many reads by one caller for one surface: 429, try again shortly. */
export const FRAME_READ_RATE_LIMITED = "FRAME_READ_RATE_LIMITED" as const;

/**
 * The frame read door's budget, per caller (the person, and the agent when
 * one acts) and per SURFACE (security review M4, code-quality S1,
 * architecture S5): every read costs a log row and a pod read, and a frame
 * in a loop must not flood either. Counted before anything is loaded or
 * logged. 240 a minute is four a second for ONE surface: a bento of many
 * tiles of one cell shares it, a page's normal reads stay far under it.
 * A batch read (a list param, frame contract 8: several kinds or playbooks,
 * at most `CELL_BRIDGE_BATCH_MAX`) counts once: what a map of a project
 * reads per kind and per playbook fits in a few reads, not tens.
 */
export const FRAME_READ_LIMIT: UserRateLimit = {
  name: "frame-read",
  max: 240,
  windowMs: 60_000,
};

/**
 * What every page drawn in ONE frame may read together (17): eight pages at
 * the page's own budget. A page at its limit is refused before this counts,
 * so one looping page never spends it for the others.
 */
export const FRAME_PAGES_READ_LIMIT: UserRateLimit = {
  name: "frame-pages-read",
  max: FRAME_READ_LIMIT.max * 8,
  windowMs: FRAME_READ_LIMIT.windowMs,
};

/** Count one read, or refuse it (429) before anything is loaded or logged. */
function chargeFrameRead(key: string, limit: UserRateLimit): void {
  try {
    assertUserRateLimit(key, limit);
  } catch (err) {
    if (err instanceof TRPCError && err.code === "TOO_MANY_REQUESTS") {
      throw new FrameReadError(429, FRAME_READ_RATE_LIMITED, err.message);
    }
    throw err;
  }
}

/** The page a `page.read` names, or null (another op, or not a page's id). */
function pageReadTarget(op: string, params: unknown): string | null {
  if (op !== "page.read") return null;
  const id = (params as { documentId?: unknown } | null | undefined)
    ?.documentId;
  return typeof id === "string" && isUuid(id) ? id.toLowerCase() : null;
}

/** The surface as the budget counts it: the host's own name for it. */
function surfaceBudgetKey(surface: FrameSurface): string {
  switch (surface.kind) {
    case "cell":
      return `cell:${surface.typeKey}`;
    case "document":
      return `document:${surface.id}`;
    case "draft":
      return `draft:${surface.draftId}`;
    case "board":
      return `board:${surface.documentId}`;
    case "room":
      return `room:${surface.channelId}`;
    case "proposal":
      return `proposal:${surface.proposalId}`;
    case "cell-version":
      return `cell-version:${cellVersionKey(surface.cellId, surface.version)}`;
  }
}

/** A kept version's key in the log and the budget: `<cellId>@<version>`. */
function cellVersionKey(cellId: string, version: number): string {
  return `${cellId}@${version}`;
}

/** A refusal of the door, with the HTTP status Hub REST answers. */
export class FrameReadError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429,
    readonly code:
      | typeof FRAME_READ_UNDECLARED
      | typeof FRAME_DRAFT_NOT_YOURS
      | typeof FRAME_READ_RATE_LIMITED
      | typeof FRAME_READ_REVIEW_SAMPLE_ONLY
      | typeof FRAME_READ_PERSON_ONLY
      | typeof FRAME_READ_SYNAP_ONLY
      | "FRAME_READ_UNKNOWN_OP"
      | typeof FRAME_PROJECT_FILTER_UNSUPPORTED
      | typeof FRAME_PROJECT_NOT_IN_SPACE
      | typeof FRAME_READ_NOT_BY_PROJECT
      | typeof FRAME_POD_LENS_REFUSED
      | typeof FRAME_SPACE_NARROW_REFUSED
      | "FRAME_SURFACE_NOT_FOUND"
      | "FRAME_SPACE_FORBIDDEN"
      | "FRAME_ROOM_PERMISSION"
      | "FRAME_ROOM_ONLY",
    message: string,
    /** The permissions a refused key lacks, when permissions would open it. */
    readonly missing?: string[]
  ) {
    super(message);
    this.name = "FrameReadError";
  }
}

/** What the door knows about the surface once loaded. */
interface LoadedSurface {
  key: string;
  /** The space the read runs in. */
  workspaceId: string | null;
  /** null = declares nothing (answered: a page or a draft). */
  declared: CellBridgeDeclaredReads | null;
  /**
   * What the log says about the declaration when it is not `declared !==
   * null`: a proposal or a cell that declares nothing is checked against
   * an empty list (it reads nothing) and logged `declared: false`.
   */
  logDeclared?: boolean;
  /**
   * Set on a candidate run in review (a proposal, a kept cell version), and
   * only by `reviewSurface`: how its refusals name it. Sample data unless a
   * person opted in (`withMyData`).
   */
  reviewNoun?: ReviewCandidate["noun"];
  /** A cell's resolved row: where it lives, its trust (14) and what it renders. */
  cellRow?: {
    workspaceId: string | null;
    trustLevel: string;
    contentKind?: string | null;
    /** What it declares it writes, as its install stored it. */
    writes?: unknown;
  };
}

/** A cell type as the catalog stores it (what the door and inspect read). */
export interface ResolvedCellType {
  typeKey: string;
  workspaceId: string | null;
  rendererType: string;
  rendererSource: string | null;
  source: string | null;
  reads: unknown;
  trustLevel: string;
  /** What the cell renders (`widget_definitions.content_kind`). */
  contentKind?: string | null;
  writes?: unknown;
}

/**
 * THE cell-type resolution of a frame: the most specific active row, the
 * space's own over the pod-wide one (the same resolution as
 * `resolveViewTrust`). With no space, the pod-wide row only. The frame read
 * door and the surface inspect both read a cell type here.
 */
export async function resolveCellType(
  typeKey: string,
  workspaceId: string | null
): Promise<ResolvedCellType | null> {
  const rows = await db
    .select({
      typeKey: widgetDefinitions.typeKey,
      workspaceId: widgetDefinitions.workspaceId,
      rendererType: widgetDefinitions.rendererType,
      rendererSource: widgetDefinitions.rendererSource,
      source: widgetDefinitions.source,
      reads: widgetDefinitions.reads,
      trustLevel: widgetDefinitions.trustLevel,
      contentKind: widgetDefinitions.contentKind,
      writes: widgetDefinitions.writes,
    })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, typeKey),
        eq(widgetDefinitions.isActive, true),
        workspaceId
          ? or(
              eq(widgetDefinitions.workspaceId, workspaceId),
              isNull(widgetDefinitions.workspaceId)
            )
          : isNull(widgetDefinitions.workspaceId)
      )
    );
  return rows.find((r) => r.workspaceId === workspaceId) ?? rows[0] ?? null;
}

async function loadCellSurface(
  typeKey: string,
  workspaceId: string | null
): Promise<LoadedSurface | null> {
  const chosen = await resolveCellType(typeKey, workspaceId);
  if (!chosen) return null;
  // A cell that declares nothing reads NOTHING (finding e8258461), never
  // "every op the viewer can": checked against `[]`, logged `declared:
  // false`. Every cell write stores a declaration (`defineCell`
  // `readsAsWritten`); a NULL is a row written before that and not yet
  // backfilled (conversion `d1.surfaces.cell-reads`).
  const declared = storedDeclaredReads(chosen.reads);
  return {
    key: typeKey,
    workspaceId,
    declared: declared ?? [],
    logDeclared: declared !== null,
    cellRow: {
      workspaceId: chosen.workspaceId,
      trustLevel: chosen.trustLevel,
      contentKind: chosen.contentKind ?? null,
      writes: chosen.writes,
    },
  };
}

/**
 * Whether a cell is the COMMAND BAR slot's (frame contract 39, the pod-wide
 * lens): its row renders `command-bar` (a bar a bundle ships or a space
 * binds), or it is the default pack's `defaults["command-bar"]` cell (a pod
 * that installed its bundle before `command-bar` was a content kind lists
 * that cell as a `widget`). One small read of the packs, made only for a
 * pod-wide read.
 */
export async function isCommandBarCell(
  typeKey: string,
  row: LoadedSurface["cellRow"]
): Promise<boolean> {
  if (!row) return false;
  if (row.contentKind === COMMAND_BAR_SLOT) return true;
  return (await readDefaultCommandBarCellKey()) === typeKey;
}

/**
 * Whether a cell is an installed cell of a renderer bundle from Synap (14):
 * its resolved row is pod-wide and `installed` (a later define demotes it to
 * `generated`), its key is `cell:<slug>:<key>`, and that bundle's source is
 * `synap` (`FRAME_ROOM_SOURCE`), or, on a lab pod only, a preview of it
 * (`isLabPreviewSource`). One small read of the bundles table, made only for a
 * Synap-only op, or one that also carries words (`FRAME_READS_WITH_WORDS`).
 */
export async function isSynapBundleCell(
  typeKey: string,
  row: LoadedSurface["cellRow"]
): Promise<boolean> {
  if (!row || row.workspaceId !== null || row.trustLevel !== "installed") {
    return false;
  }
  const match = /^cell:([^:]+):.+$/.exec(typeKey);
  if (!match) return false;
  const [bundle] = await db
    .select({ source: rendererBundles.source })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, match[1]!))
    .limit(1);
  return (
    bundle?.source === FRAME_ROOM_SOURCE || isLabPreviewSource(bundle?.source)
  );
}

/**
 * Pod-wide is the command bar slot's, and, for the reads of
 * `CELL_BRIDGE_EDITOR_POD_LENS_OPS` alone, that of the cells of Synap's own
 * pack a page or slides are edited in (frame contract 75). Any other cell is
 * refused, whatever it declares: a declared save counts only on a cell whose
 * bundle is Synap's.
 */
async function mayReadPodWide(
  op: CellBridgeReadOp,
  typeKey: string,
  row: LoadedSurface["cellRow"]
): Promise<boolean> {
  // Negative control: slides are lent nothing; another pack's cell and a
  // space's row are not checked for their bundle; the rest are not checked.
  if (typeKey.endsWith(":slides")) return isCommandBarCell(typeKey, row);
  const bundleUnchecked =
    typeKey.startsWith("cell:acme-pack:page") ||
    typeKey.endsWith(":space-page");
  if (
    CELL_BRIDGE_EDITOR_POD_LENS_OPS.has(op) &&
    (bundleUnchecked
      ? cellEditsByHand(row)
      : typeKey.startsWith("cell:synap-renderers:"))
  )
    return true;
  return isCommandBarCell(typeKey, row);
}

/**
 * A document that runs as a page in a frame: an `html` document (what the
 * HTML page door writes, for every entry point since 27 Nov 2026), or the
 * source of an html-embed cell written before that, stored as a `text`
 * document with mime type `text/html` (kept readable, never written again).
 * Nothing wider: any other text document (markdown, plain text) is not a page.
 */
export function isFramePage(doc: {
  type: string | null;
  mimeType: string | null;
}): boolean {
  return (
    doc.type === "html" || (doc.type === "text" && doc.mimeType === "text/html")
  );
}

async function loadPageSurface(
  userId: string,
  documentId: string
): Promise<LoadedSurface | null> {
  let doc: Awaited<ReturnType<typeof loadReadableDocument>>;
  try {
    doc = await loadReadableDocument(userId, documentId);
  } catch (err) {
    // Only "not readable by this viewer" is a not-found; a failed read throws.
    if ((err as { code?: string }).code === "NOT_FOUND") return null;
    throw err;
  }
  if (!isFramePage(doc) || doc.deletedAt) return null;
  const metadata = (doc.metadata ?? null) as Record<string, unknown> | null;
  return {
    key: doc.id,
    // A page reads in its own space: the host cannot choose another.
    workspaceId: doc.workspaceId ?? null,
    declared: storedDeclaredReads(metadata?.reads),
  };
}

/**
 * The board drawn on `documentId`: the whiteboard view that owns it, read as
 * the viewer (`scopedDb`, the `views` rule: their own, their space's, or one
 * shared with them). Not readable, or no board on that document: null (404).
 * It reads in the view's own space and declares the board's read set.
 */
async function loadBoardSurface(
  userId: string,
  documentId: string
): Promise<LoadedSurface | null> {
  const view = await scopedDb(AccessContext.operator({ userId })).findFirst<{
    id: string;
    workspaceId: string | null;
  }>(views, {
    where: and(eq(views.documentId, documentId), eq(views.type, "whiteboard")),
    columns: { id: true, workspaceId: true },
  });
  if (!view) return null;
  return {
    key: documentId,
    // A board reads in its own space: the app cannot choose another.
    workspaceId: view.workspaceId ?? null,
    declared: BOARD_FRAME_READS,
  };
}

/**
 * The room of `channelId` (15): the channel, read as the CALLER (`canRead`
 * of its `channel:` room: the person's channel visibility rule, then the
 * key's binding and grant). Not readable, or no such channel: null (404). It
 * reads in the channel's own space and declares the room's read set, each
 * channel read pinned to this channel.
 */
async function loadRoomSurface(
  principal: Principal,
  channelId: string
): Promise<LoadedSurface | null> {
  if (!(await canRead(principal, { room: `channel:${channelId}` }))) {
    return null;
  }
  const [channel] = await db
    .select({ workspaceId: channels.workspaceId })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  if (!channel) return null;
  return {
    key: channelId,
    // A room reads in its channel's space: the app cannot choose another.
    workspaceId: channel.workspaceId ?? null,
    declared: roomFrameReads(channelId),
  };
}

/**
 * A cell someone PROPOSED, for its review: the pending `cell/define` proposal
 * `proposalId`, when the viewer may see it (`assertLoadedProposalVisibleTo`,
 * the floor of the review page). Anything else (no such proposal, another
 * kind, decided, not the viewer's to see) is null (404). It declares what its
 * payload declares (`data.data.reads`, what the approval writes onto the row,
 * `applyCellDefineProposal`); a payload that declares nothing reads NOTHING:
 * code nobody approved never reads "whatever the viewer can".
 *
 * ONE read of the row, projected (review ea11811e B2): the payload holds the
 * cell's source (up to 2 MB), and this runs on every read of a review frame,
 * so only `data.data.reads` and `data.sourceId` leave the database, and the
 * visibility rule judges the row already loaded instead of loading it again.
 */
async function loadProposalCandidate(
  userId: string,
  proposalId: string
): Promise<ReviewCandidate | null> {
  const [row] = await db
    .select({
      targetType: proposals.targetType,
      proposalType: proposals.proposalType,
      status: proposals.status,
      workspaceId: proposals.workspaceId,
      agentUserId: proposals.agentUserId,
      subjectUserId: proposals.subjectUserId,
      createdBy: proposals.createdBy,
      sourceId: drizzleSql<string | null>`${proposals.data} ->> 'sourceId'`,
      reads:
        drizzleSql<unknown>`${proposals.data} -> 'data' -> 'reads'`.mapWith(
          proposals.data
        ),
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  if (
    !row ||
    row.targetType !== "cell" ||
    row.proposalType !== "define" ||
    row.status !== ProposalStatus.PENDING
  ) {
    return null;
  }
  try {
    await assertLoadedProposalVisibleTo(row, userId, { db });
  } catch (err) {
    // Only "not this viewer's to see" is a not-found; a failed read throws.
    if (
      err instanceof TRPCError &&
      (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")
    ) {
      return null;
    }
    throw err;
  }
  return {
    key: proposalId,
    space: row.workspaceId ?? null,
    reads: row.reads,
    noun: "proposed cell",
  };
}

/**
 * A kept VERSION of a cell, for its preview (11): version `version` of the
 * cell row `cellId`, when the person may read the cell (its space's readers;
 * any person for a pod-wide cell: the rule of `cells.versions.get`). Anything
 * else (no such cell or version, a space the person cannot read) is null
 * (404), the same for a draft, the live version or a superseded one. It
 * declares what THAT version keeps in `definition.reads`.
 *
 * ONE read, projected: the cell's space and the version's `reads`, never the
 * definition's source (up to 2 MB), on every read of a preview frame.
 */
async function loadCellVersionCandidate(
  userId: string,
  cellId: string,
  version: number
): Promise<ReviewCandidate | null> {
  const [row] = await db
    .select({
      workspaceId: widgetDefinitions.workspaceId,
      reads:
        drizzleSql<unknown>`${widgetDefinitionVersions.definition} -> 'reads'`.mapWith(
          widgetDefinitionVersions.definition
        ),
    })
    .from(widgetDefinitionVersions)
    .innerJoin(
      widgetDefinitions,
      eq(widgetDefinitions.id, widgetDefinitionVersions.widgetDefinitionId)
    )
    .where(
      and(
        eq(widgetDefinitionVersions.widgetDefinitionId, cellId),
        eq(widgetDefinitionVersions.version, version)
      )
    )
    .limit(1);
  if (!row) return null;
  if (
    row.workspaceId &&
    !(await canRead(userPrincipal(userId), { workspace: row.workspaceId }))
  ) {
    return null;
  }
  return {
    key: cellVersionKey(cellId, version),
    space: row.workspaceId ?? null,
    reads: row.reads,
    noun: "cell version",
  };
}

/** A candidate run in review, as its loader found it. */
interface ReviewCandidate {
  key: string;
  /** Its own space; null = pod-wide (it reads in the host's lens). */
  space: string | null;
  /** Its declared reads as stored (null/absent = declares nothing). */
  reads: unknown;
  /** How the refusals name it. */
  noun: "proposed cell" | "cell version";
}

/**
 * THE review rule, shared by a proposal (10) and a cell version (11): the
 * candidate reads in its own space (a pod-wide one in the host's lens), which
 * the CALLER must read (the key's binding and grant: 403
 * `FRAME_SPACE_FORBIDDEN`), and declares what it declares: nothing declared
 * reads nothing (checked against `[]`, logged `declared: false`), never
 * "everything the viewer can". Sample data and the person-only opt-in are
 * judged in `frameRead` on the `reviewNoun` mark.
 */
async function reviewSurface(
  principal: Principal,
  candidate: ReviewCandidate,
  hostLens: string | null
): Promise<LoadedSurface> {
  const lens = candidate.space ?? hostLens;
  if (!(await callerReadsLens(principal, lens))) {
    throw new FrameReadError(
      403,
      "FRAME_SPACE_FORBIDDEN",
      `This ${candidate.noun} is in a space this caller cannot read.`
    );
  }
  const declared = storedDeclaredReads(candidate.reads);
  return {
    key: candidate.key,
    workspaceId: lens,
    declared: declared ?? [],
    logDeclared: declared !== null,
    reviewNoun: candidate.noun,
  };
}

/**
 * May this caller opt into real data on a review surface (12)? A person's
 * own session or own key: yes. An agent caller (its key, the Intelligence
 * Service's, an acting agent) or a key handed to another app: no.
 */
function personMayOptIn(ctx: {
  agentUserId?: string | null;
  keyType?: string | null;
  keyHandedToApp?: boolean;
}): boolean {
  return (
    !isAgentCaller(ctx) &&
    !getActingAgentUserId() &&
    ctx.keyHandedToApp !== true
  );
}

/**
 * A person's own unsaved draft (a preview): nothing stored, so it declares
 * nothing and reads in the host's lens. The first caller claims the draft id
 * (one insert on its key: two first reads at once cannot both win); it is
 * `mine: false` when another person holds it.
 */
async function loadDraftSurface(
  userId: string,
  draftId: string,
  workspaceId: string | null
): Promise<LoadedSurface & { mine: boolean }> {
  await db
    .insert(frameDrafts)
    .values({ draftId, userId })
    .onConflictDoNothing({ target: frameDrafts.draftId });
  const [owner] = await db
    .select({ userId: frameDrafts.userId })
    .from(frameDrafts)
    .where(eq(frameDrafts.draftId, draftId))
    .limit(1);
  return {
    key: draftId,
    workspaceId,
    declared: null,
    mine: owner?.userId === userId,
  };
}

/**
 * The caller as the access door judges it: the person, the acting agent, the
 * calling key's grant (entered by the key-auth door for this request) and the
 * space the key is bound to. A person's own session has no key: no grant, no
 * binding. Shared with `inspect.ts`, so both doors floor on the same caller.
 */
export function callerPrincipal(ctx: {
  userId: string;
  agentUserId?: string | null;
  keyWorkspaceId?: string | null;
}): Principal {
  return {
    userId: ctx.userId,
    ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
    grant: getRequestGrant() ?? null,
    ...(ctx.keyWorkspaceId
      ? { key: { userId: ctx.userId, workspaceId: ctx.keyWorkspaceId } }
      : {}),
  };
}

/**
 * Does the caller's key reach `workspaceId`? A key bound to one space reaches
 * that space only (never a pod-wide row: null is another space). No binding:
 * yes, the person's floor and the key's grant judge the rest.
 */
export function keyBindingReaches(
  principal: Principal,
  workspaceId: string | null
): boolean {
  const bound = principal.key?.workspaceId ?? null;
  return !bound || bound === workspaceId;
}

/**
 * May the caller read in the host-named lens `workspaceId`? The key's binding,
 * then `canRead` with the caller's principal (membership, and the key's grant
 * when there is one). null with no binding: the caller's own floor.
 */
export async function callerReadsLens(
  principal: Principal,
  workspaceId: string | null
): Promise<boolean> {
  if (!keyBindingReaches(principal, workspaceId)) return false;
  if (!workspaceId) return true;
  return canRead(principal, { workspace: workspaceId });
}

/**
 * How long the door keeps a caller's project spaces: one render of a
 * project's map asks for them on every space op (tens within a second), and
 * each answer costs 1 + 2 + N queries. A membership or grant change shows
 * within this window.
 */
export const PROJECT_SPACES_MEMO_MS = 5_000;
/** A project's spaces the caller reads, in its order, and their names. */
export interface CallerProjectSpaces {
  ids: string[];
  /** Each space's name, read on the person's floor (frame contract 8). */
  names: ReadonlyMap<string, string>;
}

/**
 * The composer's `@` and `#` with no room (the command bar, wave 6f5b924c):
 * a project lens scopes it like the project's other palette reads. With a
 * channel, the room scopes it whatever the lens (`chat.mentionables` is
 * `unaffected`).
 */
function isChannelLessMentionables(
  op: string,
  params: Record<string, unknown>
): boolean {
  return (
    op === "chat.mentionables" &&
    !(typeof params.channelId === "string" && params.channelId.length > 0)
  );
}

/**
 * Whether a project lens reads `op` across the project's spaces: per space
 * (`CELL_BRIDGE_PROJECT_SPACE_OPS`), once over the project
 * (`CELL_BRIDGE_PROJECT_MERGED_OPS`), or the room-less `chat.mentionables`.
 * Every other op reads in the host's one space.
 */
function readsAcrossProject(
  op: string,
  params: Record<string, unknown>
): boolean {
  return (
    (CELL_BRIDGE_PROJECT_SPACE_OPS as ReadonlySet<string>).has(op) ||
    (CELL_BRIDGE_PROJECT_MERGED_OPS as ReadonlySet<string>).has(op) ||
    isChannelLessMentionables(op, params)
  );
}

const projectSpacesMemo = shortMemo<CallerProjectSpaces | null>(
  PROJECT_SPACES_MEMO_MS,
  1_000
);

/** Who asks, as the project spaces depend on it: person, agent, key, grant. */
function callerKey(principal: Principal, projectId: string): string {
  const grant = principal.grant
    ? createHash("sha256")
        .update(stableStringify(principal.grant))
        .digest("hex")
    : "-";
  return [
    principal.userId,
    principal.agentUserId ?? "",
    principal.key ? (principal.key.workspaceId ?? "pod") : "",
    grant,
    projectId,
  ].join("|");
}

/**
 * {@link readCallerProjectSpaces}, kept {@link PROJECT_SPACES_MEMO_MS} per
 * caller (person, agent, key binding and grant) and project.
 */
export function callerProjectSpaces(
  principal: Principal,
  projectId: string
): Promise<CallerProjectSpaces | null> {
  return projectSpacesMemo.get(callerKey(principal, projectId), async () => {
    const ids = await readCallerProjectSpaces(principal, projectId);
    if (!ids) return null;
    // Named once per (caller, project) read: only the spaces read, on the
    // person's floor (`hydrateUsedWorkspaces`), never a space not listed.
    const named = await hydrateUsedWorkspaces(
      db,
      ids.slice(0, CELL_BRIDGE_PROJECT_MAX_SPACES),
      principal.userId
    );
    return { ids, names: new Map(named.map((w) => [w.id, w.name])) };
  });
}

/** Forget the kept project spaces (tests). */
export function clearCallerProjectSpaces(): void {
  projectSpacesMemo.clear();
}

/**
 * The spaces of the project `projectId` that the caller reads, in the
 * project's order (its home space, then the spaces it uses), or null when the
 * caller cannot see the project. Each space is judged as the caller
 * (`callerReadsLens`: the key's binding and grant, then the person's
 * membership), so a project never widens what a frame reads.
 */
export async function readCallerProjectSpaces(
  principal: Principal,
  projectId: string
): Promise<string[] | null> {
  const project = await scopedDb(
    AccessContext.agent({
      userId: principal.userId,
      agentUserId: principal.agentUserId ?? null,
    })
  ).findFirst<{ id: string; workspaceId: string | null }>(projects, {
    where: eq(projects.id, projectId),
    columns: { id: true, workspaceId: true },
  });
  if (!project) return null;
  const listed = await listProjectSpaceIds(db, project, principal.userId);
  // An archived space answers every op "This workspace has been archived.":
  // it is not read, not counted, not named. Filtered here (this door only),
  // not in `listProjectSpaceIds`, whose other caller (the anchor context)
  // keeps listing a project's archived spaces.
  const liveRows =
    listed.length === 0
      ? []
      : await db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(
            and(inArray(workspaces.id, listed), isNull(workspaces.archivedAt))
          );
  const live = new Set(liveRows.map((w) => w.id));
  const spaces = listed.filter((ws) => live.has(ws));
  const readable = await Promise.all(
    spaces.map((ws) => callerReadsLens(principal, ws))
  );
  return spaces.filter((_, i) => readable[i]);
}

/** sha256 of the forwarded params, canonical (sorted keys). */
function frameParamsHash(params: Record<string, unknown>): string {
  return createHash("sha256").update(stableStringify(params)).digest("hex");
}

/**
 * Read `op` for the frame drawing `surface`, as the viewer in `ctx`.
 * `workspaceId` is the host's lens (used for a cell; a page reads in its own
 * space). Throws `FrameReadError` for a refusal; a failed read throws as is.
 */
export async function frameRead(
  ctx: Context & {
    /**
     * Set by the Hub REST door: the calling key was handed to another app
     * (a non-CLI integration key, `isNonCliIntegrationKey`). It may not opt
     * a review surface into real data (12).
     */
    keyHandedToApp?: boolean;
    /**
     * Set by the Hub REST door only: a key that does not read the whole frame
     * floor was admitted to read the pod's command bar cell (16,
     * `frame-bar-grant.ts`). Its lens is then judged against its grant, space
     * by space; in-process callers never set it.
     */
    frameBarArm?: boolean;
  },
  input: {
    surface: FrameSurface;
    op: string;
    params?: unknown;
    workspaceId?: string | null;
    /** The host's project lens (a cell or a draft on a project). */
    projectId?: string | null;
    /**
     * The host's project FILTER (frame contract 18): this space, only what
     * is filed in this project. A cell with a space only; never with
     * `projectId`.
     */
    projectFilter?: string | null;
    /**
     * The host's DOCUMENT (frame contract 68, 19): the document it draws a
     * cell or a draft for (pod admin's document page: its route's id, whose
     * room it relays), never the frame's word. Only a read about the
     * surface's document uses it (`comments.threads`); a page is its own
     * document, and every other surface ignores it.
     */
    documentId?: string | null;
    /**
     * The host's POD-WIDE lens (frame contract 39): the viewer's whole floor
     * instead of the page's space, stamped by the command bar's host on
     * its searches only (`CELL_BRIDGE_POD_LENS_OPS`), and by the host of a
     * page or slides editor on one (`mayReadPodWide`).
     * Only `true` counts; refused for any other surface or op, and with a
     * project lens or filter (`FRAME_POD_LENS_REFUSED`).
     */
    podWide?: boolean;
    /**
     * A review surface only (a proposal, a cell version): the viewer chose
     * "Run with my data" (only `true` counts, and only from a person). Without
     * it a review frame reads no real row.
     */
    withMyData?: boolean;
    /**
     * The frame load this read belongs to, and its depth in it, as the host
     * sent them (13): logged when valid, dropped otherwise, never used for
     * access.
     */
    loadId?: unknown;
    depth?: unknown;
  },
  /** In process only, never from a route: how {@link readAsPage} calls it. */
  asPage?: { inFrame: true }
): Promise<unknown> {
  const userId = ctx.userId;
  if (!userId) {
    throw new FrameReadError(403, "FRAME_SPACE_FORBIDDEN", "Sign in to read.");
  }
  // The budget first: a refused read of a looping frame costs no row. A read
  // made as a page is counted here, on the page (17), and not again when the
  // door runs it as that page.
  if (!asPage) {
    const caller = ctx.agentUserId ? `${userId}/${ctx.agentUserId}` : userId;
    const asker = `${caller}:${surfaceBudgetKey(input.surface)}`;
    const page = pageReadTarget(input.op, input.params);
    if (page) {
      chargeFrameRead(`${asker}/page:${page}`, FRAME_READ_LIMIT);
      chargeFrameRead(asker, FRAME_PAGES_READ_LIMIT);
    } else {
      chargeFrameRead(asker, FRAME_READ_LIMIT);
    }
  }
  const { op } = input;
  if (!isCellBridgeReadOp(op)) {
    throw new FrameReadError(
      400,
      "FRAME_READ_UNKNOWN_OP",
      `"${String(op)}" is not a read a frame can ask for.`
    );
  }
  const params = pickBridgeParams(op, input.params ?? {});
  // The document the frame is drawn for (19): the surface's, never a param,
  // and only for the read about it (no other read's log line carries it).
  const surfaceDocumentId =
    op === "comments.threads"
      ? frameSurfaceDocumentId(input.surface, input.documentId)
      : null;
  // Admitted through the command bar arm (16): a cell only (the REST door
  // decided it is the bar); every lens below is judged against the grant.
  const barArm = ctx.frameBarArm === true;
  if (barArm && input.surface.kind !== "cell") {
    throw new FrameReadError(
      403,
      "FRAME_ROOM_ONLY",
      "This key reads a room or the pod's command bar through this door."
    );
  }
  const principal = callerPrincipal({
    userId,
    agentUserId: ctx.agentUserId,
    keyWorkspaceId: ctx.keyWorkspaceId,
  });
  // The project filter (frame contract 18): a cell in a space, alone, on an op
  // the pod can narrow. Judged by shape here; the project itself below, after
  // the space (so a refusal never tells a project exists).
  const projectFilter = input.projectFilter ?? null;
  if (projectFilter) {
    if (input.surface.kind !== "cell" || !input.workspaceId) {
      throw new FrameReadError(
        400,
        FRAME_PROJECT_FILTER_UNSUPPORTED,
        "A project filter is for a cell drawn in a space."
      );
    }
    if (input.projectId) {
      throw new FrameReadError(
        400,
        FRAME_PROJECT_FILTER_UNSUPPORTED,
        "A project filter and a project lens cannot be given together."
      );
    }
  }
  // The pod-wide lens (frame contract 39): the command bar's host may stamp
  // it on the two searches, for its cell alone. Judged by shape here; the
  // cell itself once loaded, below.
  const podWide = input.podWide === true;
  if (podWide) {
    if (input.surface.kind !== "cell") {
      throw new FrameReadError(
        403,
        FRAME_POD_LENS_REFUSED,
        "Only the command bar reads pod-wide."
      );
    }
    if (input.projectId || projectFilter) {
      throw new FrameReadError(
        400,
        FRAME_POD_LENS_REFUSED,
        "A pod-wide read and a project lens or filter cannot be given together."
      );
    }
    if (!isCellBridgePodLensOp(op)) {
      throw new FrameReadError(
        400,
        FRAME_POD_LENS_REFUSED,
        `"${op}" is not read pod-wide: only the find and the record search are.`
      );
    }
  }
  // An op whose records carry no project (frame contract 33): on a project,
  // lens or filter, the pod cannot narrow it, and the whole floor under a
  // project's heading would be wrong. Refused, never answered unnarrowed.
  if (
    (input.projectId || projectFilter) &&
    CELL_BRIDGE_PROJECT_REFUSED_OPS.has(op)
  ) {
    throw new FrameReadError(
      400,
      FRAME_READ_NOT_BY_PROJECT,
      `Activity is not filed by project, so "${op}" cannot be read on one. Read what is dated in the project (entities.window), or name its things (subjectIds).`
    );
  }

  let surface: LoadedSurface | null;
  let notYours = false;
  /** The project's spaces the caller reads, for a project-lensed space op. */
  let projectSpaces: CallerProjectSpaces | null = null;
  if (input.surface.kind === "document") {
    surface = await loadPageSurface(userId, input.surface.id);
    // A page reads in its own space: a key bound to another space does not
    // reach it, whatever the person behind it may read. (The page itself was
    // loaded through `scopedDb`, so the key's grant already floors it.)
    if (surface && !keyBindingReaches(principal, surface.workspaceId)) {
      throw new FrameReadError(
        403,
        "FRAME_SPACE_FORBIDDEN",
        "This page is in another space than the one this key is bound to."
      );
    }
  } else if (input.surface.kind === "board") {
    surface = await loadBoardSurface(userId, input.surface.documentId);
    // A board reads in its view's space, which the CALLER must read: the
    // key's binding, then its grant and the person's membership.
    if (surface && !(await callerReadsLens(principal, surface.workspaceId))) {
      throw new FrameReadError(
        403,
        "FRAME_SPACE_FORBIDDEN",
        "This board is in a space this caller cannot read."
      );
    }
  } else if (input.surface.kind === "room") {
    // A room is judged as the caller when it is loaded (the channel's rule,
    // the key's binding and grant): one it cannot read is not found.
    surface = await loadRoomSurface(principal, input.surface.channelId);
  } else if (
    input.surface.kind === "proposal" ||
    input.surface.kind === "cell-version"
  ) {
    // A candidate in review: a proposed cell, or a kept version of a cell.
    // Hidden from the person: null (404); then the one review rule.
    const candidate =
      input.surface.kind === "proposal"
        ? await loadProposalCandidate(userId, input.surface.proposalId)
        : await loadCellVersionCandidate(
            userId,
            input.surface.cellId,
            input.surface.version
          );
    surface = candidate
      ? await reviewSurface(principal, candidate, input.workspaceId ?? null)
      : null;
  } else {
    // A cell or a draft reads in the host's lens, which the caller must read.
    // Pod-wide: the viewer's whole floor (a key bound to one space does not
    // reach it, `keyBindingReaches`).
    const lens = podWide ? null : (input.workspaceId ?? null);
    // The command bar for a key pinned to spaces (16): never pod-wide, and
    // only in a space the key reads whole; with no space, only a project's
    // reads across its spaces (narrowed to those spaces below).
    if (barArm) {
      if (podWide) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "A key pinned to spaces reads no pod-wide floor through the command bar: name one of its spaces."
        );
      }
      if (lens !== null && !barReadsSpace(principal.grant, lens)) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "This key's grant does not let it read the command bar in this space: it reads it only in a space where it reads every kind of the frame floor. Nothing was read: this is a refusal, not an empty answer. The person can widen this access in pod admin.",
          barMissingIn(principal.grant, lens)
        );
      }
      if (
        lens === null &&
        !(input.projectId && readsAcrossProject(op, params))
      ) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "A key pinned to spaces reads the command bar in one of its spaces: name it."
        );
      }
    }
    if (!(await callerReadsLens(principal, lens))) {
      throw new FrameReadError(
        403,
        "FRAME_SPACE_FORBIDDEN",
        "You cannot read this space."
      );
    }
    // A project lens: the space ops read across the project's spaces the
    // caller reads. A project the caller cannot see reads nothing.
    if (input.projectId && readsAcrossProject(op, params)) {
      projectSpaces = await callerProjectSpaces(principal, input.projectId);
      // The command bar's key (16): the project's spaces it reads whole only.
      if (projectSpaces && barArm) {
        const ids = projectSpaces.ids.filter((ws) =>
          barReadsSpace(principal.grant, ws)
        );
        projectSpaces = ids.length > 0 ? { ...projectSpaces, ids } : null;
      }
      if (!projectSpaces) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "You cannot read this project."
        );
      }
    }
    // A project filter: the project must be visible to the caller (the same
    // 403 as a project that does not exist) and homed in or used by THIS
    // space (`listProjectSpaceIds`, narrowed to the spaces the caller reads),
    // so a key bound to space A cannot filter space B. Then the op: one that
    // is a set of records the pod cannot narrow is refused, never answered
    // for the whole space.
    if (projectFilter) {
      const spaces = await callerProjectSpaces(principal, projectFilter);
      if (!spaces) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "You cannot read this project."
        );
      }
      if (!lens || !spaces.ids.includes(lens)) {
        throw new FrameReadError(
          403,
          FRAME_PROJECT_NOT_IN_SPACE,
          "This project is neither homed in nor used by this space."
        );
      }
      if (CELL_BRIDGE_PROJECT_FILTER_OPS[op] === "refused") {
        throw new FrameReadError(
          400,
          FRAME_PROJECT_FILTER_UNSUPPORTED,
          `Project filter not supported for "${op}".`
        );
      }
    }
    if (input.surface.kind === "cell") {
      // Pod-wide, the cell is still the one the page's space resolves (a bar
      // a space binds is that space's row), when the caller reads that
      // space; its read then runs with no space.
      const cellLens =
        podWide &&
        input.workspaceId &&
        (await callerReadsLens(principal, input.workspaceId))
          ? input.workspaceId
          : lens;
      surface = await loadCellSurface(input.surface.typeKey, cellLens);
      // The command bar's key (16): the bar's own pod-wide installed row,
      // never a row a space keeps under the same key.
      if (
        surface &&
        barArm &&
        (surface.cellRow?.workspaceId !== null ||
          surface.cellRow?.trustLevel !== "installed")
      ) {
        throw new FrameReadError(
          403,
          "FRAME_ROOM_ONLY",
          "This key reads the pod's own command bar through this door, never a space's cell under its name."
        );
      }
      if (surface && podWide) {
        if (
          !(await mayReadPodWide(op, input.surface.typeKey, surface.cellRow))
        ) {
          throw new FrameReadError(
            403,
            FRAME_POD_LENS_REFUSED,
            "Only the command bar, and the search of Synap's page and slides editors, read pod-wide."
          );
        }
        surface = { ...surface, workspaceId: null };
      }
    } else {
      const draft = await loadDraftSurface(userId, input.surface.draftId, lens);
      notYours = !draft.mine;
      surface = draft;
    }
  }
  if (!surface) {
    throw new FrameReadError(
      404,
      "FRAME_SURFACE_NOT_FOUND",
      "Nothing to read for: this cell, page, board, room, proposal or cell version was not found."
    );
  }

  // A read narrowed to one space (frame contract 40): from a pod-wide lens
  // (or the host's own space), to a space the CALLER reads. Judged before
  // anything is logged as answered: a refusal reads no row.
  const narrowSpace = await spaceNarrowOf(op, params, {
    surfaceKind: input.surface.kind,
    lens: surface.workspaceId,
    projectId: input.projectId ?? null,
    projectFilter,
    principal,
  });

  const declared = surface.logDeclared ?? surface.declared !== null;
  // A live source: a signed-in person's alone, and only when declared (18).
  const personOnly = isCellBridgePersonOnlyReadOp(op);
  const personOnlyRefused =
    personOnly && !(isPersonSession(ctx) && personMayOptIn(ctx));
  // A page drawn in a frame that declares nothing reads nothing (17).
  const undeclaredInFrame = asPage !== undefined && surface.declared === null;
  const inDeclaration =
    !undeclaredInFrame &&
    ((surface.declared === null && !personOnly) ||
      isReadDeclared(surface.declared ?? [], op, params));
  // A review frame reads sample data unless the viewer opted in (B1), and
  // only a person may opt in (12).
  const reviewNoun = surface.reviewNoun;
  const optedIn = reviewNoun !== undefined && input.withMyData === true;
  const notAPerson = optedIn && !personMayOptIn(ctx);
  const sampleOnly = reviewNoun !== undefined && !optedIn;
  // A conversation is read only by Synap's own bundle, the person's own
  // draft (14) or an app's room of that one conversation (15, its reads
  // pinned to its channel), whatever the surface declares.
  // The same three get what was said in a read any surface may make
  // (`frame-said.ts`); another gets that read without it.
  const synapOnly = isCellBridgeSynapOnlyReadOp(op);
  const synapOwn =
    (synapOnly || FRAME_READS_WITH_WORDS.has(op)) &&
    (input.surface.kind === "draft" ||
      input.surface.kind === "room" ||
      (input.surface.kind === "cell" &&
        (await isSynapBundleCell(input.surface.typeKey, surface.cellRow))));
  const synapOnlyRefused = synapOnly && !synapOwn;
  // A room read: the key's permissions for the op and the tie of an object it
  // names to this room, judged only for a declared read (an undeclared one is
  // refused below, reading nothing), and before the log, so a refusal is
  // logged refused.
  const roomVerdict: RoomVerdict =
    input.surface.kind === "room" && inDeclaration
      ? await judgeRoomRead({
          op,
          params,
          channelId: input.surface.channelId,
          grant: principal.grant,
        })
      : { ok: true };
  const allowed =
    !notYours &&
    inDeclaration &&
    roomVerdict.ok &&
    !sampleOnly &&
    !notAPerson &&
    !personOnlyRefused &&
    !synapOnlyRefused;

  // Logged before anything is answered: a refused read is a fact too.
  // A read across a project names the project and how many spaces it reads.
  // The load and depth are the host's, kept only when valid (13).
  const load = sanitizeFrameReadLoad(input.loadId, input.depth);
  await db.insert(frameReadLog).values({
    userId,
    // A read narrowed to one space is logged in that space.
    workspaceId: narrowSpace ?? surface.workspaceId,
    // A project filter is logged in the same column (its `spacesRead` stays
    // null: one space, narrowed, not read across the project).
    projectId:
      input.surface.kind === "cell" || input.surface.kind === "draft"
        ? (input.projectId ?? projectFilter)
        : null,
    spacesRead: projectSpaces
      ? Math.min(projectSpaces.ids.length, CELL_BRIDGE_PROJECT_MAX_SPACES)
      : null,
    surfaceKind: input.surface.kind,
    surfaceKey: surface.key,
    op,
    // A host-stamped narrowing or widening is part of what was read.
    paramsHash: frameParamsHash({
      ...params,
      ...(projectFilter ? { "~projectFilter": projectFilter } : {}),
      ...(podWide ? { "~podWide": true } : {}),
      ...(surfaceDocumentId ? { "~documentId": surfaceDocumentId } : {}),
    }),
    allowed,
    declared,
    loadId: load.loadId,
    depth: load.depth,
  });

  if (notYours) {
    throw new FrameReadError(
      403,
      FRAME_DRAFT_NOT_YOURS,
      "This draft is another person's, so the pod refuses its reads."
    );
  }
  if (!roomVerdict.ok) {
    throw new FrameReadError(
      roomVerdict.status,
      roomVerdict.code,
      roomVerdict.message,
      roomVerdict.missing
    );
  }
  if (personOnlyRefused) {
    throw new FrameReadError(
      403,
      FRAME_READ_PERSON_ONLY,
      `Only a person signed in to this pod reads a live source ("${op}" refused): the service does not let an agent or a key read it.`
    );
  }
  if (notAPerson) {
    throw new FrameReadError(
      403,
      FRAME_READ_PERSON_ONLY,
      `Only a person, signed in or with their own key, may run this ${reviewNoun} with their data: an agent or an app's key reads sample data only ("${op}" refused).`
    );
  }
  if (synapOnlyRefused) {
    throw new FrameReadError(
      403,
      FRAME_READ_SYNAP_ONLY,
      `Only Synap's own renderers read a conversation ("${op}" refused): this ${reviewNoun ?? (input.surface.kind === "document" ? "page" : input.surface.kind)} is not a cell of a renderer bundle from Synap.`
    );
  }
  if (inDeclaration && sampleOnly) {
    throw new FrameReadError(
      403,
      FRAME_READ_REVIEW_SAMPLE_ONLY,
      `This ${reviewNoun} runs on sample data until you choose to run it with your data ("${op}" refused).`
    );
  }
  if (!allowed) {
    throw new FrameReadError(
      403,
      FRAME_READ_UNDECLARED,
      undeclaredInFrame
        ? "This page does not say what it reads, so it reads nothing on a board. Open the page on its own, or save it again with its reads listed."
        : reviewNoun && !declared
          ? `This ${reviewNoun} declares no reads, so in review it reads nothing ("${op}" refused).`
          : `This ${reviewNoun ?? (input.surface.kind === "document" ? "page" : input.surface.kind)} does not declare the read "${op}" with these params, so the pod refuses it.`
    );
  }
  // A project's maps (`CELL_BRIDGE_PROJECT_MERGED_OPS`): Data and the whole
  // graph are what is filed in the project, read once; Engine one map of
  // its spaces; the work graph the project's sessions and goals, read once.
  if (
    projectSpaces &&
    input.projectId &&
    (CELL_BRIDGE_PROJECT_MERGED_OPS.has(op) ||
      isChannelLessMentionables(op, params))
  ) {
    // A key bound to a space or granted some reads the project's spaces it
    // reads, never the person's whole floor narrowed to the project.
    const limited = Boolean(principal.key) || principal.grant != null;
    const inSpaces = limited ? projectSpaces.ids : undefined;
    // The command bar's reads on a project's page (wave 6f5b924c): the
    // project's scope, read once, in the op's own shape.
    if (op === "find.things") {
      // The runnables and skills are a space's: the page's, or on a project
      // with no home space the first of its spaces the caller reads, never
      // the caller's whole floor (as `ask.answer` for a limited caller).
      const lens = surface.workspaceId ?? projectSpaces.ids[0] ?? null;
      if (!lens) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "You read none of this project's spaces."
        );
      }
      return readProjectFindThings(
        ctx,
        input.projectId,
        projectSpaces.ids,
        limited,
        lens,
        params
      );
    }
    if (op === "palette.search") {
      return readProjectPaletteSearch(
        ctx,
        input.projectId,
        projectSpaces.ids,
        limited,
        surface.workspaceId ?? projectSpaces.ids[0] ?? null,
        params
      );
    }
    if (op === "palette.route") {
      return readProjectPaletteRoute(
        ctx,
        input.projectId,
        projectSpaces.ids,
        limited,
        surface.workspaceId ?? projectSpaces.ids[0] ?? null,
        params
      );
    }
    if (op === "search.records") {
      return readProjectSearchRecords(
        ctx,
        input.projectId,
        projectSpaces.ids,
        limited,
        params
      );
    }
    if (op === "ask.answer") {
      // A person asks on their own floor; a limited caller in the page's
      // space (one it reads), never its person's whole floor.
      const lens = limited
        ? (surface.workspaceId ?? projectSpaces.ids[0] ?? null)
        : null;
      if (limited && !lens) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "You cannot read this project."
        );
      }
      return readProjectAskAnswer(ctx, input.projectId, lens, params);
    }
    if (op === "chat.mentionables") {
      return readProjectMentionables(
        ctx,
        input.projectId,
        projectSpaces.ids,
        limited,
        params
      );
    }
    if (op === "data.kinds") {
      return readProjectDataKinds(ctx, input.projectId, inSpaces);
    }
    if (op === "data.spaces") {
      // The bubbles ARE the project's spaces: always the ones the caller reads.
      return readProjectDataSpaces(ctx, input.projectId, projectSpaces.ids);
    }
    if (op === "graph.skeleton") {
      return readProjectGraphSkeleton(
        ctx,
        input.projectId,
        params,
        inSpaces,
        await placedWholeGraphFor(op, input.surface)
      );
    }
    if (op === "work.graph") {
      return readProjectWorkGraph(ctx, input.projectId, params);
    }
    if (op === "sessions.openAsks") {
      // The questions waiting on the viewer in the project's sessions (frame
      // contract 63): read once by the sessions' project.
      return readProjectOpenAsks(ctx, input.projectId, params, inSpaces);
    }
    if (op === "entities.count") {
      return readProjectEntitiesCount(ctx, input.projectId, params, inSpaces);
    }
    if (op === "entities.aggregate") {
      return readProjectEntitiesAggregate(
        ctx,
        input.projectId,
        params,
        inSpaces
      );
    }
    if (op === "entities.window") {
      return readProjectEntitiesWindow(ctx, input.projectId, params, inSpaces);
    }
    return runEngineAcrossProjectSpaces(projectSpaces.ids, (ws) =>
      runFrameReadOp(ctx, op, params, ws)
    );
  }
  if (projectSpaces && input.projectId) {
    return runAcrossProjectSpaces(
      input.projectId,
      projectSpaces.ids,
      (ws) => runFrameReadOp(ctx, op, params, ws, null, { synapOwn }),
      projectSpaces.names
    );
  }
  return runFrameReadOp(
    ctx,
    op,
    params,
    narrowSpace ?? surface.workspaceId,
    projectFilter,
    {
      synapOwn,
      placedWholeGraph: await placedWholeGraphFor(op, input.surface),
      ...(surfaceDocumentId ? { documentId: surfaceDocumentId } : {}),
      ...(op === "data.spaces" && !surface.workspaceId
        ? await callerSpacesOf(principal)
        : {}),
      // In a space, ⌘K also names the other spaces: the command bar's alone,
      // so no other block learns them.
      ...(op === "palette.search" &&
      input.surface.kind === "cell" &&
      surface.workspaceId &&
      (await isCommandBarCell(input.surface.typeKey, surface.cellRow))
        ? { commandBar: true }
        : {}),
    }
  );
}

/**
 * The space a read of `CELL_BRIDGE_SPACE_NARROW_OPS` is narrowed to (its
 * `space` param, frame contract 40), or null when it names none. Refused
 * (`FRAME_SPACE_NARROW_REFUSED`) for a value that is not a space id, a
 * surface that is not a cell or a draft, a project lens or filter, the
 * pod-wide stamp, or a host-named space other than the one named; a space
 * the CALLER does not read (the key's binding and grant, then the person's
 * membership) is `FRAME_SPACE_FORBIDDEN`. A narrowing only: never another
 * lens than one the caller reads.
 */
async function spaceNarrowOf(
  op: string,
  params: Record<string, unknown>,
  at: {
    surfaceKind: FrameSurface["kind"];
    lens: string | null;
    projectId: string | null;
    projectFilter: string | null;
    principal: Principal;
  }
): Promise<string | null> {
  const raw = params[CELL_BRIDGE_SPACE_NARROW_PARAM];
  if (raw === undefined || raw === null) return null;
  if (!(CELL_BRIDGE_SPACE_NARROW_OPS as ReadonlySet<string>).has(op))
    return null;
  if (typeof raw !== "string" || !isUuid(raw)) {
    throw new FrameReadError(
      400,
      FRAME_SPACE_NARROW_REFUSED,
      `"${op}": \`space\` names a space by its id.`
    );
  }
  if (at.surfaceKind !== "cell" && at.surfaceKind !== "draft") {
    throw new FrameReadError(
      400,
      FRAME_SPACE_NARROW_REFUSED,
      "Only a cell or a draft narrows a read to one space."
    );
  }
  // (The pod-wide stamp never reaches here: the door refuses it for every op
  // but the command bar's two searches, which do not narrow.)
  if (at.projectId || at.projectFilter) {
    throw new FrameReadError(
      400,
      FRAME_SPACE_NARROW_REFUSED,
      "A read narrowed to one space takes no project lens or filter."
    );
  }
  if (at.lens && at.lens !== raw) {
    throw new FrameReadError(
      400,
      FRAME_SPACE_NARROW_REFUSED,
      "This frame reads in another space: it narrows only to its own."
    );
  }
  if (!(await callerReadsLens(at.principal, raw))) {
    throw new FrameReadError(
      403,
      "FRAME_SPACE_FORBIDDEN",
      "You cannot read this space."
    );
  }
  return raw;
}

/**
 * `data.spaces` read pod-wide by a caller whose key is granted some spaces
 * (frame contract 40): the spaces the person reads that the CALLER reads
 * (`callerReadsLens`, one check per space), so the bubbles are never wider
 * than the caller's single-space reads; pod-wide things are left out. A
 * person's own session (no key, no grant): the whole floor, nothing passed.
 * A key bound to one space never gets here pod-wide (it reads no pod-wide
 * lens, `keyBindingReaches`).
 */
async function callerSpacesOf(
  principal: Principal
): Promise<{ inSpaces?: string[] }> {
  if (!principal.key && principal.grant == null) return {};
  const ids = await getUserWorkspaceIds(principal.userId);
  const reads = await Promise.all(
    ids.map((id) => callerReadsLens(principal, id))
  );
  return { inSpaces: ids.filter((_, i) => reads[i]) };
}

/**
 * Is this frame the Entities page's own placed whole-graph cell? Only a
 * `cell` surface naming the active renderer bundle's `entity-graph`
 * (`isWholeGraphCellKey` with `bundleSlug`). A proposal or a cell version
 * under review ("Run with my data" included), a draft, a page, a board or
 * another package's cell is not: there a pod admin reads what they read as
 * a person (founder, 9 Dec 2026: "No, own floor only").
 */
export function placedWholeGraph(
  surface: FrameSurface,
  bundleSlug: string | null
): boolean {
  return (
    surface.kind === "cell" && isWholeGraphCellKey(surface.typeKey, bundleSlug)
  );
}

/** `placedWholeGraph` for a `graph.skeleton` read, the bundle read once, only then. */
async function placedWholeGraphFor(
  op: string,
  surface: FrameSurface
): Promise<boolean> {
  if (op !== "graph.skeleton" || surface.kind !== "cell") return false;
  return placedWholeGraph(surface, await readActiveRendererBundleSlug());
}

/**
 * One read made AS the html page `documentId`, for a Synap frame that draws it
 * (17, the op `page.read`): the door again on that page, already counted.
 */
export function readAsPage(
  ctx: Parameters<typeof frameRead>[0],
  input: { documentId: string; op: string; params: Record<string, unknown> }
): Promise<unknown> {
  return frameRead(
    ctx,
    {
      surface: { kind: "document", id: input.documentId },
      op: input.op,
      params: input.params,
    },
    { inFrame: true }
  );
}
