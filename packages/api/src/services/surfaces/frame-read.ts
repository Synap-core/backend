/**
 * THE frame read door: a framed surface's read, checked by the
 * SERVER against what the surface declares, run as the viewer, and logged.
 * tRPC `surfaces.frameRead` and Hub `POST /frame/read` both call `frameRead`.
 *
 * A host (the web ViewFrame, the desktop's frames, pod admin's HTML and
 * module frames, relay, the renderer bundle) forwards each
 * `window.synap.query(op, params)` of a frame here, naming the surface the
 * frame draws: `{kind: "cell", typeKey}`, `{kind: "document", id}`,
 * `{kind: "board", documentId}` for a whiteboard drawn outside a renderer
 * frame (an SDK app's `<SynapBoard>`, through its server route), or
 * `{kind: "draft", draftId}` for a person's own unsaved draft (a preview).
 *
 *   1. The op must be in the ceiling (`CELL_BRIDGE_READ_OPS`), its params are
 *      narrowed to the op's own list (`pickBridgeParams`).
 *   2. The surface is loaded AS THE VIEWER: a cell type in the frame's space
 *      (or pod-wide), an html page the viewer may read (`isFramePage`: an
 *      `html` document, or an html-embed cell's source), a board whose
 *      whiteboard view the viewer may read (`loadBoardSurface`, the view's
 *      own access rule). Not found → 404.
 *   3. Its declaration (`widget_definitions.reads`, `documents.metadata.reads`)
 *      decides: a read outside it is REFUSED (403 `FRAME_READ_UNDECLARED`),
 *      whatever the host checked. A board declares nothing (it is drawn by
 *      the `whiteboard` cell, which declares nothing either: the same reads
 *      as pod admin's frame of that board, never more). A surface that
 *      declares nothing is answered
 *      (backward compatible while hosts and authors migrate: a founder-
 *      overridable default) and logged `declared: false`.
 *   4. Every call is logged (`frame_read_log`) BEFORE it is answered or
 *      refused; a log that cannot be written fails the read.
 *   5. The read runs with the viewer's own context (`runFrameReadOp`): the
 *      pod floors it to what this viewer may see. The lens is the door's: an
 *      html page and a board read in their own space; a cell or a draft in
 *      the space the host named, which the viewer must be able to read.
 *   6. The space the read runs in is judged as the CALLER, not only the
 *      person: a key bound to one space (`ctx.keyWorkspaceId`) reads in that
 *      space only (a page or a board of another space: 403
 *      `FRAME_SPACE_FORBIDDEN`, whatever the person may read), and a
 *      host-named lens or a board's space is read with the key's grant
 *      (`canRead` with the caller's principal).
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
 *
 * PREVIEWS. A person's OWN unsaved draft (the desktop's Cell Studio) is
 * `{kind: "draft", draftId}`: nothing of it is stored, so it declares nothing
 * and reads live with that person's access, logged `surface_kind = "draft"`
 * (the preview mark) and `declared = false`. The draft id is the host's (one
 * per draft); the first person whose read reaches it claims it
 * (`frame_drafts`, one insert on its key, kept past the log's retention), and
 * anyone else naming it is refused (403 `FRAME_DRAFT_NOT_YOURS`, logged
 * refused). A marketplace
 * preview of code from outside the pod never comes here: its host answers
 * from a sample dataset. A frame with no surface reads nothing (its host).
 */

import { createHash } from "node:crypto";
import { db, and, eq, getRequestGrant, isNull, or } from "@synap/database";
import {
  frameDrafts,
  frameReadLog,
  projects,
  views,
  widgetDefinitions,
} from "@synap/database/schema";
import {
  CELL_BRIDGE_PROJECT_MAX_SPACES,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  FRAME_READ_UNDECLARED,
  isCellBridgeReadOp,
  isReadDeclared,
  pickBridgeParams,
  storedDeclaredReads,
  type CellBridgeDeclaredReads,
} from "@synap-core/types/cell-bridge";
import type { Context } from "../../types/context.js";
import { canRead, type Principal } from "../../access/door.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import {
  hydrateUsedWorkspaces,
  listProjectSpaceIds,
} from "../../utils/project-workspace.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { runAcrossProjectSpaces, runFrameReadOp } from "./frame-read-ops.js";
import { shortMemo } from "./short-memo.js";
import { TRPCError } from "@trpc/server";
import {
  assertUserRateLimit,
  type UserRateLimit,
} from "../../middleware/ai-rate-limit.js";

/** The surface a frame draws, as its host names it. */
export type FrameSurface =
  | { kind: "cell"; typeKey: string }
  | { kind: "document"; id: string }
  | { kind: "board"; documentId: string }
  | { kind: "draft"; draftId: string };

export const FRAME_SURFACE_KINDS = [
  "cell",
  "document",
  "board",
  "draft",
] as const;

/** Another person's draft: refused, whatever it asks. */
export const FRAME_DRAFT_NOT_YOURS = "FRAME_DRAFT_NOT_YOURS" as const;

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

/** The surface as the budget counts it: the host's own name for it. */
function surfaceBudgetKey(surface: FrameSurface): string {
  switch (surface.kind) {
    case "cell":
      return `cell:${surface.typeKey}`;
    case "document":
      return `document:${surface.id}`;
    case "board":
      return `board:${surface.documentId}`;
    case "draft":
      return `draft:${surface.draftId}`;
  }
}

/** A refusal of the door, with the HTTP status Hub REST answers. */
export class FrameReadError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429,
    readonly code:
      | typeof FRAME_READ_UNDECLARED
      | typeof FRAME_DRAFT_NOT_YOURS
      | typeof FRAME_READ_RATE_LIMITED
      | "FRAME_READ_UNKNOWN_OP"
      | "FRAME_SURFACE_NOT_FOUND"
      | "FRAME_SPACE_FORBIDDEN",
    message: string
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
  /** null = declares nothing. */
  declared: CellBridgeDeclaredReads | null;
}

/** A cell type as the catalog stores it (what the door and inspect read). */
export interface ResolvedCellType {
  typeKey: string;
  workspaceId: string | null;
  rendererType: string;
  rendererSource: string | null;
  source: string | null;
  reads: unknown;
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
  return {
    key: typeKey,
    workspaceId,
    declared: storedDeclaredReads(chosen.reads),
  };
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
 * A board: the saved whiteboard (a `views` row of type "whiteboard") on the
 * board document `documentId`, as an SDK app's `<SynapBoard documentId>`
 * names it (its server route forwards the board's reads here). Loaded as the
 * viewer through the view's own read rule (`assertViewAccess`, what
 * `views.get` checks): a board the viewer may not read is not found, so the
 * door never says it exists. It reads in its own space (the host cannot
 * choose another) and declares nothing: the cell that draws a board
 * (`whiteboard`) declares nothing, so a board read outside a frame is
 * answered exactly as pod admin's frame of it is, never more.
 */
async function loadBoardSurface(
  userId: string,
  documentId: string
): Promise<LoadedSurface | null> {
  const [view] = await db
    .select({
      id: views.id,
      workspaceId: views.workspaceId,
      userId: views.userId,
      projectId: views.projectId,
      exposedAt: views.exposedAt,
    })
    .from(views)
    .where(and(eq(views.documentId, documentId), eq(views.type, "whiteboard")))
    .limit(1);
  if (!view) return null;
  const { assertViewAccess } = await import("../../routers/views.js");
  try {
    await assertViewAccess(view, userId, "read");
  } catch (err) {
    // Only "not allowed" is a not-found; a failed check throws.
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return null;
    throw err;
  }
  return {
    key: documentId,
    workspaceId: view.workspaceId ?? null,
    declared: null,
  };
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
  const spaces = await listProjectSpaceIds(db, project, principal.userId);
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
  ctx: Context,
  input: {
    surface: FrameSurface;
    op: string;
    params?: unknown;
    workspaceId?: string | null;
    /** The host's project lens (a cell or a draft on a project). */
    projectId?: string | null;
  }
): Promise<unknown> {
  const userId = ctx.userId;
  if (!userId) {
    throw new FrameReadError(403, "FRAME_SPACE_FORBIDDEN", "Sign in to read.");
  }
  // The budget first: a refused read of a looping frame costs no row.
  try {
    assertUserRateLimit(
      `${ctx.agentUserId ? `${userId}/${ctx.agentUserId}` : userId}:${surfaceBudgetKey(input.surface)}`,
      FRAME_READ_LIMIT
    );
  } catch (err) {
    if (err instanceof TRPCError && err.code === "TOO_MANY_REQUESTS") {
      throw new FrameReadError(429, FRAME_READ_RATE_LIMITED, err.message);
    }
    throw err;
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
  const principal = callerPrincipal({
    userId,
    agentUserId: ctx.agentUserId,
    keyWorkspaceId: ctx.keyWorkspaceId,
  });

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
    // A board reads in its own space, judged as the CALLER: a key bound to
    // another space, or whose grant does not reach the board's, reads
    // nothing (the view's rule judged the person only).
    if (surface && !(await callerReadsLens(principal, surface.workspaceId))) {
      throw new FrameReadError(
        403,
        "FRAME_SPACE_FORBIDDEN",
        "This board is in a space this key cannot read."
      );
    }
  } else {
    // A cell or a draft reads in the host's lens, which the caller must read.
    const lens = input.workspaceId ?? null;
    if (!(await callerReadsLens(principal, lens))) {
      throw new FrameReadError(
        403,
        "FRAME_SPACE_FORBIDDEN",
        "You cannot read this space."
      );
    }
    // A project lens: the space ops read across the project's spaces the
    // caller reads. A project the caller cannot see reads nothing.
    if (input.projectId && CELL_BRIDGE_PROJECT_SPACE_OPS.has(op)) {
      projectSpaces = await callerProjectSpaces(principal, input.projectId);
      if (!projectSpaces) {
        throw new FrameReadError(
          403,
          "FRAME_SPACE_FORBIDDEN",
          "You cannot read this project."
        );
      }
    }
    if (input.surface.kind === "cell") {
      surface = await loadCellSurface(input.surface.typeKey, lens);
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
      "Nothing to read for: this cell, page or board was not found."
    );
  }

  const declared = surface.declared !== null;
  const allowed =
    !notYours &&
    (surface.declared === null || isReadDeclared(surface.declared, op, params));

  // Logged before anything is answered: a refused read is a fact too.
  // A read across a project names the project and how many spaces it reads.
  await db.insert(frameReadLog).values({
    userId,
    workspaceId: surface.workspaceId,
    projectId:
      input.surface.kind === "document" || input.surface.kind === "board"
        ? null
        : (input.projectId ?? null),
    spacesRead: projectSpaces
      ? Math.min(projectSpaces.ids.length, CELL_BRIDGE_PROJECT_MAX_SPACES)
      : null,
    surfaceKind: input.surface.kind,
    surfaceKey: surface.key,
    op,
    paramsHash: frameParamsHash(params),
    allowed,
    declared,
  });

  if (notYours) {
    throw new FrameReadError(
      403,
      FRAME_DRAFT_NOT_YOURS,
      "This draft is another person's, so the pod refuses its reads."
    );
  }
  if (!allowed) {
    throw new FrameReadError(
      403,
      FRAME_READ_UNDECLARED,
      `This ${input.surface.kind === "cell" ? "cell" : "page"} does not declare the read "${op}" with these params, so the pod refuses it.`
    );
  }
  if (projectSpaces && input.projectId) {
    return runAcrossProjectSpaces(
      input.projectId,
      projectSpaces.ids,
      (ws) => runFrameReadOp(ctx, op, params, ws),
      projectSpaces.names
    );
  }
  return runFrameReadOp(ctx, op, params, surface.workspaceId);
}
