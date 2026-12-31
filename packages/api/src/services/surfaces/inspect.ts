/**
 * THE surface inspect: what a framed surface does, read before
 * it is handed over. tRPC `surfaces.inspect`, Hub `GET /surfaces/inspect` and
 * MCP `synap_inspect_surface` all call `inspectSurface`.
 *
 * The surface: `{kind: "cell", typeKey}` (a cell type), `{kind: "cell", id}`
 * (a cell instance: its type, or its page when it is an html-embed),
 * `{kind: "document", id}` (an HTML page) or `{kind: "view", id}` (a view:
 * the cells it places). Loaded AS THE CALLER: one it cannot see is a
 * NOT_FOUND.
 *
 * Four sections, each `{status: "ok", …}` or `{status: "unavailable",
 * reason}`: a check that could not run says so, never an empty pass.
 *   reads   what the frame read door logged for it (`frame_read_log`, the
 *           last `days` days, at most the log's retention): ops answered,
 *           ops refused (FRAME_READ_UNDECLARED), declared but never used,
 *           asked but not declared. Only rows the caller may see: a row in a
 *           space it reads, or its own. And per LOAD (`loads`, the last
 *           {@link LOAD_WINDOW_DAYS} days whatever `days` says): how many
 *           frame loads (distinct `load_id`; a row without one is not a
 *           load, counted apart as `readsWithoutLoad`), the p50 and max
 *           calls per load, the p50 and max depth per load, and the default
 *           budget they are compared with (observe only). ONE grouped read
 *           for every surface of the inspection.
 *   tokens  hard-coded colours and fonts in the stored code (inspect-lint).
 *   a11y    static accessibility lint of the stored HTML (inspect-lint).
 *   layout  a whiteboard view only: its layout faults (`checkBoardLayout`),
 *           what `synap_read_board` answers.
 *   render  always unavailable here: the pod has no browser. A screenshot
 *           and the console errors come from the person's computer.
 */

import { TRPCError } from "@trpc/server";
import { db, and, drizzleSql, eq, or, inArray } from "@synap/database";
import {
  cellInstances,
  documents,
  frameReadLog,
  views,
  FRAME_READ_LOG_RETENTION_DAYS,
} from "@synap/database/schema";
import { storage } from "@synap/storage";
import { count, gte, max, type SQL } from "drizzle-orm";
import {
  CELL_BRIDGE_DEFAULT_READ_BUDGET,
  CELL_FRAME_MAX_BYTES,
  FRAME_READ_UNDECLARED,
  storedDeclaredReads,
  type CellBridgeDeclaredReads,
} from "@synap-core/types/cell-bridge";
import { blockCellKey, readLegacyBlock } from "@synap-core/types/blocks";
import { permits } from "@synap/governance-policy/grants";
import type { BoardLayoutReport } from "@synap-core/types/whiteboard";
import { scopedDb } from "../../access/scoped-db.js";
import type { AccessContext } from "../../access/context.js";
import type { Principal } from "../../access/door.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { rowsOf } from "../../utils/execute-rows.js";
import { releasedBodyFor } from "../document-patch/read-document-at.js";
import {
  callerPrincipal,
  callerReadsLens,
  isFramePage,
  keyBindingReaches,
  resolveCellType,
  type ResolvedCellType,
} from "./frame-read.js";
import {
  lintA11y,
  lintTokens,
  type A11yFinding,
  type LintSource,
  type TokenFinding,
} from "./inspect-lint.js";

export const INSPECT_SURFACE_KINDS = ["cell", "document", "view"] as const;
export type InspectSurfaceKind = (typeof INSPECT_SURFACE_KINDS)[number];

export interface InspectSurfaceInput {
  surface: { kind: InspectSurfaceKind; id?: string; typeKey?: string };
  /** A cell type's space (its lens); ignored for a document or a view. */
  workspaceId?: string | null;
  /** How far back the read log is read (1 to the log's retention). */
  days?: number;
}

export interface InspectContext {
  userId: string;
  access: AccessContext;
  /** The acting agent, when an agent calls. */
  agentUserId?: string | null;
  /**
   * The space the calling key is bound to (null/absent: no key, or a
   * pod-wide one). A surface of another space is refused (403), and the read
   * log is read in that space only, whatever the person may read.
   */
  keyWorkspaceId?: string | null;
}

export type Section<T> =
  ({ status: "ok" } & T) | { status: "unavailable"; reason: string };

export interface OpCount {
  op: string;
  count: number;
  lastAt: string;
}

/** What one logged surface (a cell type or a page) read. */
export interface SurfaceReads {
  surfaceKind: "cell" | "document";
  key: string;
  /** What it declares; null = it declares nothing (every read answered). */
  declared: CellBridgeDeclaredReads | null;
  used: OpCount[];
  refused: Array<OpCount & { code: typeof FRAME_READ_UNDECLARED }>;
  declaredUnused: string[];
  /** Ops it asked for that the declaration does not name (all, when it declares nothing). */
  usedUndeclared: string[];
  /** Its reads per frame LOAD, the last {@link LOAD_WINDOW_DAYS} days. */
  loads: SurfaceLoads;
}

/** How many reads one frame load of a surface makes, and how deep (observe only). */
export interface SurfaceLoads {
  days: number;
  since: string;
  /** Frame loads seen (distinct load ids). A read logged without one is not a load. */
  loads: number;
  /** Reads logged without a load id in the window (a host older than the load measure). */
  readsWithoutLoad: number;
  /** Calls per load; null when there is no load. */
  calls: { p50: number; max: number } | null;
  /** Depth per load (its deepest read); null when no load carried a depth. */
  depth: { p50: number; max: number } | null;
  /** What these are compared with: the default read budget of one load. */
  budget: { calls: number; depth: number };
}

export interface ReadsReport {
  days: number;
  since: string;
  surfaces: SurfaceReads[];
  /** Cells whose reads do not go through the frame read door. */
  notLogged: Array<{ key: string; reason: string }>;
}

export interface LintReport<F> {
  findings: F[];
  linted: string[];
  notLinted: Array<{ source: string; reason: string }>;
}

export interface SurfaceInspection {
  surface: {
    kind: InspectSurfaceKind;
    id: string | null;
    typeKey: string | null;
    title: string;
    workspaceId: string | null;
    /** view: the cell types it places. */
    cellKeys?: string[];
  };
  reads: Section<ReadsReport>;
  tokens: Section<LintReport<TokenFinding>>;
  a11y: Section<LintReport<A11yFinding>>;
  render: { status: "unavailable"; reason: string };
  /** A whiteboard only: its layout faults. */
  layout?: BoardLayoutReport;
}

const RENDER_UNAVAILABLE_REASON =
  "no headless renderer on the pod: the screenshot and console errors come from the person's computer";

const BOARD_CELLS_NOT_INSPECTED =
  "a whiteboard's cells are not inspected from the board: inspect one by its cell id (synap_read_board gives it as `cellInstanceId`)";

const notFound = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `${what} not found.` });

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// ── What is inspected ──────────────────────────────────────────────────────

/** A cell type as the catalog stores it. */
type CellType = ResolvedCellType;

/** A page: an html document, or an html-embed cell's source. */
interface Page {
  id: string;
  title: string;
  workspaceId: string | null;
  storageKey: string | null;
  size: number;
  metadata: Record<string, unknown> | null;
  /** The release's text, for a reader of released versions only; else null. */
  releasedText: string | null;
}

interface Target {
  surface: SurfaceInspection["surface"];
  /** The cell types it draws with (one for a cell, the placed ones for a view). */
  cells: Array<{ key: string; type: CellType | null }>;
  page: Page | null;
  /** The view is a whiteboard: its pieces are on the board, not in its config. */
  board?: true;
  /** The space the read log is read in (a view's, a cell lens); null = every space the caller reads. */
  logSpace: string | null;
}

/**
 * The page at the version its reader gets (`releasedBodyFor`): with no release
 * for a reader of releases only, the read's own NOT_FOUND (NO_RELEASE).
 */
async function loadPage(
  access: AccessContext,
  documentId: string
): Promise<Page | null> {
  const doc = await scopedDb(access).findFirst<{
    id: string;
    userId: string;
    title: string;
    type: string;
    mimeType: string | null;
    workspaceId: string | null;
    storageKey: string | null;
    size: number;
    metadata: unknown;
    deletedAt: Date | null;
  }>(documents, {
    where: eq(documents.id, documentId),
    columns: {
      id: true,
      userId: true,
      title: true,
      type: true,
      mimeType: true,
      workspaceId: true,
      storageKey: true,
      size: true,
      metadata: true,
      deletedAt: true,
    },
  });
  if (!doc || doc.deletedAt) return null;
  if (!isFramePage(doc)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This document is not a page: only an HTML page (type html) runs in a frame and can be inspected.",
    });
  }
  const released = await releasedBodyFor(access.userId, doc);
  return {
    id: doc.id,
    title: doc.title,
    workspaceId: doc.workspaceId,
    storageKey: doc.storageKey,
    size: released ? Buffer.byteLength(released.content) : doc.size,
    metadata: (doc.metadata ?? null) as Record<string, unknown> | null,
    releasedText: released?.content ?? null,
  };
}

/** The cell types a view places (`config.blocks`: cell keys and legacy widget tiles). */
function viewCellKeys(config: unknown): string[] {
  const blocks = (config as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks)) return [];
  const keys = new Set<string>();
  for (const raw of blocks) {
    // The one block reader (`@synap-core/types/blocks`): a `cell` block, a
    // legacy `widget` tile, a whiteboard shape's props.
    const block = readLegacyBlock(raw);
    const key = block ? blockCellKey(block) : undefined;
    if (key) keys.add(key);
  }
  return [...keys];
}

/** A surface in another space than the calling key's: refused. */
function assertKeyReaches(principal: Principal, workspaceId: string | null) {
  if (!keyBindingReaches(principal, workspaceId)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This surface is in another space than the one this key is bound to.",
    });
  }
}

async function resolveTarget(
  ctx: InspectContext,
  input: InspectSurfaceInput
): Promise<Target> {
  const { kind, id, typeKey } = input.surface;
  const principal = callerPrincipal(ctx);
  if (kind === "document") {
    if (!id) throw badRequest("Pass the document's id.");
    const page = await loadPage(ctx.access, id);
    if (!page) throw notFound("Page");
    assertKeyReaches(principal, page.workspaceId);
    return {
      surface: {
        kind,
        id: page.id,
        typeKey: null,
        title: page.title,
        workspaceId: page.workspaceId,
      },
      cells: [],
      page,
      logSpace: null,
    };
  }

  if (kind === "view") {
    if (!id) throw badRequest("Pass the view's id.");
    const view = await scopedDb(ctx.access).findFirst<{
      id: string;
      name: string;
      type: string;
      config: unknown;
      workspaceId: string | null;
    }>(views, {
      where: eq(views.id, id),
      columns: {
        id: true,
        name: true,
        type: true,
        config: true,
        workspaceId: true,
      },
    });
    if (!view) throw notFound("View");
    assertKeyReaches(principal, view.workspaceId);
    const keys = viewCellKeys(view.config);
    const cells = await Promise.all(
      keys.map(async (key) => ({
        key,
        type: await resolveCellType(key, view.workspaceId),
      }))
    );
    return {
      surface: {
        kind,
        id: view.id,
        typeKey: null,
        title: view.name,
        workspaceId: view.workspaceId,
        cellKeys: keys,
      },
      cells,
      page: null,
      ...(view.type === "whiteboard" ? { board: true as const } : {}),
      logSpace: view.workspaceId,
    };
  }

  // A cell: by its instance, or by its type key.
  if (id) {
    const instance = await scopedDb(ctx.access).findFirst<{
      id: string;
      cellType: string;
      name: string | null;
      workspaceId: string;
      sourceDocumentId: string | null;
    }>(cellInstances, {
      where: eq(cellInstances.id, id),
      columns: {
        id: true,
        cellType: true,
        name: true,
        workspaceId: true,
        sourceDocumentId: true,
      },
    });
    if (!instance) throw notFound("Cell");
    assertKeyReaches(principal, instance.workspaceId);
    // An html-embed draws its source document as a page: that is what runs.
    const page = instance.sourceDocumentId
      ? await loadPage(ctx.access, instance.sourceDocumentId)
      : null;
    if (instance.sourceDocumentId && !page) throw notFound("Cell's page");
    if (page) assertKeyReaches(principal, page.workspaceId);
    const type = page
      ? null
      : await resolveCellType(instance.cellType, instance.workspaceId);
    return {
      surface: {
        kind,
        id: instance.id,
        typeKey: instance.cellType,
        title: instance.name || instance.cellType,
        workspaceId: instance.workspaceId,
      },
      cells: page ? [] : [{ key: instance.cellType, type }],
      page,
      logSpace: instance.workspaceId,
    };
  }
  if (!typeKey) throw badRequest("Pass the cell's typeKey or its id.");
  const lens = input.workspaceId ?? null;
  // The caller reads the lens: the key's binding and grant, not only the person.
  if (!(await callerReadsLens(principal, lens))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You cannot read this space.",
    });
  }
  const type = await resolveCellType(typeKey, lens);
  if (!type) throw notFound("Cell type");
  return {
    surface: {
      kind,
      id: null,
      typeKey,
      title: typeKey,
      workspaceId: type.workspaceId,
    },
    cells: [{ key: typeKey, type }],
    page: null,
    logSpace: lens,
  };
}

function badRequest(message: string) {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

/** A cell type that runs in a frame (its reads go through the frame read door). */
const isFramed = (type: CellType) => type.rendererType !== "builtin";

// ── Reads ──────────────────────────────────────────────────────────────────

async function readLog(
  ctx: InspectContext,
  surfaceKind: "cell" | "document",
  key: string,
  logSpace: string | null,
  since: Date,
  readable: string[],
  boundSpace: string | null
) {
  const floor: SQL | undefined =
    readable.length > 0
      ? or(
          inArray(frameReadLog.workspaceId, readable),
          eq(frameReadLog.userId, ctx.userId)
        )
      : eq(frameReadLog.userId, ctx.userId);
  return db
    .select({
      op: frameReadLog.op,
      allowed: frameReadLog.allowed,
      n: count(),
      lastAt: max(frameReadLog.at),
    })
    .from(frameReadLog)
    .where(
      and(
        eq(frameReadLog.surfaceKind, surfaceKind),
        eq(frameReadLog.surfaceKey, key),
        gte(frameReadLog.at, since),
        logSpace ? eq(frameReadLog.workspaceId, logSpace) : undefined,
        // A bound key reads its own space's rows only, its person's included.
        boundSpace ? eq(frameReadLog.workspaceId, boundSpace) : undefined,
        floor
      )
    )
    .groupBy(frameReadLog.op, frameReadLog.allowed);
}

/** The per-load window: a constant bound, whatever the inspection's `days`. */
export const LOAD_WINDOW_DAYS = 7;

/** One surface whose loads are read, in the space its reads are floored to. */
interface LoadTarget {
  surfaceKind: "cell" | "document";
  key: string;
  logSpace: string | null;
}

const loadKey = (surfaceKind: string, key: string) =>
  `${surfaceKind}\u0000${key}`;

/**
 * Reads per frame load of every surface in `targets`, in ONE grouped read:
 * rows of the window grouped by (surface, load id), then per surface the
 * loads counted (rows with no load id form one group of their own, counted
 * apart, never a load), the p50 (`percentile_disc`: an observed value) and
 * max of calls and of depth. The same floor as `readLog`.
 */
async function readLoads(
  ctx: InspectContext,
  targets: LoadTarget[],
  since: Date,
  readable: string[],
  boundSpace: string | null
): Promise<Map<string, SurfaceLoads>> {
  const empty = (): SurfaceLoads => ({
    days: LOAD_WINDOW_DAYS,
    since: since.toISOString(),
    loads: 0,
    readsWithoutLoad: 0,
    calls: null,
    depth: null,
    budget: { ...CELL_BRIDGE_DEFAULT_READ_BUDGET },
  });
  const out = new Map<string, SurfaceLoads>(
    targets.map((t) => [loadKey(t.surfaceKind, t.key), empty()])
  );
  if (targets.length === 0) return out;
  const floor: SQL | undefined =
    readable.length > 0
      ? or(
          inArray(frameReadLog.workspaceId, readable),
          eq(frameReadLog.userId, ctx.userId)
        )
      : eq(frameReadLog.userId, ctx.userId);
  const which = or(
    ...targets.map((t) =>
      and(
        eq(frameReadLog.surfaceKind, t.surfaceKind),
        eq(frameReadLog.surfaceKey, t.key),
        t.logSpace ? eq(frameReadLog.workspaceId, t.logSpace) : undefined
      )
    )
  );
  const where = and(
    gte(frameReadLog.at, since),
    which,
    // A bound key reads its own space's rows only, its person's included.
    boundSpace ? eq(frameReadLog.workspaceId, boundSpace) : undefined,
    floor
  );
  const result = await db.execute(drizzleSql`
    with per_load as (
      select
        ${frameReadLog.surfaceKind} as surface_kind,
        ${frameReadLog.surfaceKey} as surface_key,
        ${frameReadLog.loadId} as load_id,
        count(*)::int as calls,
        max(${frameReadLog.depth})::int as depth
      from ${frameReadLog}
      where ${where}
      group by ${frameReadLog.surfaceKind}, ${frameReadLog.surfaceKey}, ${frameReadLog.loadId}
    )
    select
      surface_kind,
      surface_key,
      (count(*) filter (where load_id is not null))::int as loads,
      coalesce(sum(calls) filter (where load_id is null), 0)::int as reads_without_load,
      percentile_disc(0.5) within group (order by calls) filter (where load_id is not null) as p50_calls,
      (max(calls) filter (where load_id is not null))::int as max_calls,
      percentile_disc(0.5) within group (order by depth) filter (where load_id is not null) as p50_depth,
      (max(depth) filter (where load_id is not null))::int as max_depth
    from per_load
    group by surface_kind, surface_key`);
  const num = (v: unknown) =>
    v === null || v === undefined ? null : Number(v);
  for (const r of rowsOf<{
    surface_kind: string;
    surface_key: string;
    loads: number;
    reads_without_load: number;
    p50_calls: unknown;
    max_calls: unknown;
    p50_depth: unknown;
    max_depth: unknown;
  }>(result)) {
    const entry = out.get(loadKey(r.surface_kind, r.surface_key));
    if (!entry) continue;
    const p50Calls = num(r.p50_calls);
    const maxCalls = num(r.max_calls);
    const p50Depth = num(r.p50_depth);
    const maxDepth = num(r.max_depth);
    entry.loads = Number(r.loads);
    entry.readsWithoutLoad = Number(r.reads_without_load);
    entry.calls =
      p50Calls !== null && maxCalls !== null
        ? { p50: p50Calls, max: maxCalls }
        : null;
    entry.depth =
      p50Depth !== null && maxDepth !== null
        ? { p50: p50Depth, max: maxDepth }
        : null;
  }
  return out;
}

/** Compare what a surface declares with what its frame asked for. */
function compareReads(
  declared: CellBridgeDeclaredReads | null,
  rows: Array<{ op: string; allowed: boolean; n: number; lastAt: Date | null }>
): Omit<SurfaceReads, "surfaceKind" | "key" | "declared" | "loads"> {
  const toCount = (r: (typeof rows)[number]): OpCount => ({
    op: r.op,
    count: Number(r.n),
    lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : "",
  });
  const byOp = (a: OpCount, b: OpCount) => a.op.localeCompare(b.op);
  const used = rows
    .filter((r) => r.allowed)
    .map(toCount)
    .sort(byOp);
  const refused = rows
    .filter((r) => !r.allowed)
    .map((r) => ({ ...toCount(r), code: FRAME_READ_UNDECLARED }))
    .sort(byOp);
  const declaredOps = new Set((declared ?? []).map((d) => d.op as string));
  const usedOps = new Set(used.map((u) => u.op));
  const askedOps = new Set(rows.map((r) => r.op));
  return {
    used,
    refused,
    declaredUnused: [...declaredOps].filter((op) => !usedOps.has(op)).sort(),
    usedUndeclared: [...askedOps]
      .filter((op) => declared === null || !declaredOps.has(op))
      .sort(),
  };
}

async function readsSection(
  ctx: InspectContext,
  target: Target,
  days: number
): Promise<Section<ReadsReport>> {
  const since = new Date(Date.now() - days * 86_400_000);
  const logged: Array<{
    surfaceKind: "cell" | "document";
    key: string;
    declared: CellBridgeDeclaredReads | null;
  }> = [];
  const notLogged: ReadsReport["notLogged"] = [];
  if (target.page) {
    logged.push({
      surfaceKind: "document",
      key: target.page.id,
      declared: storedDeclaredReads(target.page.metadata?.reads),
    });
  }
  for (const { key, type } of target.cells) {
    if (!type) {
      notLogged.push({ key, reason: "no active cell type with this key here" });
    } else if (!isFramed(type)) {
      notLogged.push({
        key,
        reason:
          "a built-in cell reads through the app's own hooks, not the frame read door: its reads are not logged",
      });
    } else {
      logged.push({
        surfaceKind: "cell",
        key,
        declared: storedDeclaredReads(type.reads),
      });
    }
  }
  if (logged.length === 0) {
    return {
      status: "unavailable",
      reason:
        notLogged.length > 0
          ? `nothing here reads through the frame read door (${notLogged.map((n) => `${n.key}: ${n.reason}`).join("; ")})`
          : target.board
            ? BOARD_CELLS_NOT_INSPECTED
            : "this view places no cells, so there is no frame read to show",
    };
  }
  try {
    const principal = callerPrincipal(ctx);
    const boundSpace = principal.key?.workspaceId ?? null;
    const readable = (await getUserWorkspaceIds(ctx.userId)).filter(
      (workspaceId) =>
        keyBindingReaches(principal, workspaceId) &&
        // Under a grant, a space's log is read where the grant reads its
        // events (the access door's rule for reading a space).
        (!principal.grant ||
          principal.grant.scopes.some((scope) =>
            permits(scope, { subject: "event", action: "read", workspaceId })
          ))
    );
    // A page reads in its own space; a cell in the host's lens.
    const logSpaceOf = (s: (typeof logged)[number]) =>
      s.surfaceKind === "document" ? null : target.logSpace;
    const loadSince = new Date(Date.now() - LOAD_WINDOW_DAYS * 86_400_000);
    // The per-op reads and the one per-load read run together.
    const [surfaces, loads] = await Promise.all([
      (async () => {
        const out: Array<Omit<SurfaceReads, "loads">> = [];
        for (const s of logged) {
          const rows = await readLog(
            ctx,
            s.surfaceKind,
            s.key,
            logSpaceOf(s),
            since,
            readable,
            boundSpace
          );
          out.push({ ...s, ...compareReads(s.declared, rows) });
        }
        return out;
      })(),
      readLoads(
        ctx,
        logged.map((s) => ({
          surfaceKind: s.surfaceKind,
          key: s.key,
          logSpace: logSpaceOf(s),
        })),
        loadSince,
        readable,
        boundSpace
      ),
    ]);
    return {
      status: "ok",
      days,
      since: since.toISOString(),
      surfaces: surfaces.map((s) => ({
        ...s,
        loads: loads.get(loadKey(s.surfaceKind, s.key))!,
      })),
      notLogged,
    };
  } catch (err) {
    return {
      status: "unavailable",
      reason: `the frame read log could not be read: ${errorText(err)}`,
    };
  }
}

// ── Static lint ────────────────────────────────────────────────────────────

/** The stored code to lint, and what could not be read (never dropped). */
async function lintSources(target: Target): Promise<{
  sources: LintSource[];
  notLinted: Array<{ source: string; reason: string }>;
}> {
  const sources: LintSource[] = [];
  const notLinted: Array<{ source: string; reason: string }> = [];
  if (target.page) {
    const label = `document:${target.page.id}`;
    if (!target.page.storageKey) {
      notLinted.push({ source: label, reason: "the page has no stored body" });
    } else if (target.page.size > CELL_FRAME_MAX_BYTES) {
      notLinted.push({
        source: label,
        reason: `the page is ${target.page.size} bytes, over the frame cap of ${CELL_FRAME_MAX_BYTES}: hosts show it as source only`,
      });
    } else {
      try {
        const text =
          target.page.releasedText ??
          (await storage.downloadBuffer(target.page.storageKey)).toString(
            "utf-8"
          );
        sources.push({ label, text, language: "html" });
      } catch (err) {
        notLinted.push({
          source: label,
          reason: `the page body could not be read: ${errorText(err)}`,
        });
      }
    }
  }
  for (const { key, type } of target.cells) {
    const label = `cell:${key}`;
    if (!type) {
      notLinted.push({
        source: label,
        reason: "no active cell type with this key here",
      });
      continue;
    }
    let any = false;
    if (type.rendererSource) {
      any = true;
      sources.push({
        label: `${label} rendererSource`,
        text: type.rendererSource,
        // `iframe` and `mcp-app` store a page; `frame` stores a module.
        language:
          type.rendererType === "iframe" || type.rendererType === "mcp-app"
            ? "html"
            : "module",
      });
    }
    if (type.source) {
      any = true;
      sources.push({
        label: `${label} source`,
        text: type.source,
        language: "module",
      });
    }
    if (!any) {
      notLinted.push({
        source: label,
        reason:
          type.rendererType === "builtin"
            ? "a built-in cell: its code ships with the app, not stored on the pod"
            : "the cell type stores no source",
      });
    }
  }
  return { sources, notLinted };
}

function lintSection<F>(
  sources: LintSource[],
  notLinted: Array<{ source: string; reason: string }>,
  accepts: (s: LintSource) => boolean,
  lint: (s: LintSource) => F[],
  skippedReason: string,
  emptyReason = "this view places no cells, so there is no code to lint"
): Section<LintReport<F>> {
  const linted = sources.filter(accepts);
  const skipped = sources
    .filter((s) => !accepts(s))
    .map((s) => ({ source: s.label, reason: skippedReason }));
  const all = [...notLinted, ...skipped];
  if (linted.length === 0) {
    return {
      status: "unavailable",
      reason:
        all.length > 0
          ? `nothing could be linted (${all.map((n) => `${n.source}: ${n.reason}`).join("; ")})`
          : emptyReason,
    };
  }
  return {
    status: "ok",
    findings: linted.flatMap(lint),
    linted: linted.map((s) => s.label),
    notLinted: all,
  };
}

// ── A board's layout ───────────────────────────────────────────────────────

/** What `synap_read_board` answers as `layout`; a failed read says so. */
async function boardLayout(
  ctx: InspectContext,
  target: Target
): Promise<BoardLayoutReport> {
  try {
    const { readBoardScene } =
      await import("../whiteboards/read-board-scene.js");
    const read = await readBoardScene({
      viewId: target.surface.id!,
      userId: ctx.userId,
      confinedWorkspaceId: ctx.keyWorkspaceId ?? null,
    });
    return read.layout;
  } catch (err) {
    return {
      status: "unavailable",
      reason: `the board could not be read: ${errorText(err)}`,
    };
  }
}

// ── The door ───────────────────────────────────────────────────────────────

function clampInspectDays(days: number | undefined): number {
  if (days === undefined || !Number.isFinite(days))
    return FRAME_READ_LOG_RETENTION_DAYS;
  return Math.min(FRAME_READ_LOG_RETENTION_DAYS, Math.max(1, Math.floor(days)));
}

export async function inspectSurface(
  ctx: InspectContext,
  input: InspectSurfaceInput
): Promise<SurfaceInspection> {
  const target = await resolveTarget(ctx, input);
  const days = clampInspectDays(input.days);
  const [reads, lint, layout] = await Promise.all([
    readsSection(ctx, target, days),
    lintSources(target),
    target.board ? boardLayout(ctx, target) : undefined,
  ]);
  const emptyReason = target.board ? BOARD_CELLS_NOT_INSPECTED : undefined;
  return {
    surface: target.surface,
    reads,
    tokens: lintSection(
      lint.sources,
      lint.notLinted,
      () => true,
      lintTokens,
      "",
      emptyReason
    ),
    a11y: lintSection(
      lint.sources,
      lint.notLinted,
      (s) => s.language === "html",
      lintA11y,
      "a module (JS/JSX) source: the accessibility lint reads HTML only",
      emptyReason
    ),
    render: { status: "unavailable", reason: RENDER_UNAVAILABLE_REASON },
    ...(layout ? { layout } : {}),
  };
}
