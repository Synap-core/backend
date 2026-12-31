/**
 * The cell version LIFECYCLE (slice V3 of the cell map 96e557eb, founder
 * decisions 6 and 7 Dec 2026): draft → in review → live, on top of the
 * versions store (`cell-versions.ts`, 0480 + 0482). Served by tRPC
 * `cells.versions.*` (`routers/cell-versions.ts`).
 *
 *  - saveDraft: keep a DRAFT version (the base version with the person's
 *    changes). The cell row and its live pointer do not move.
 *  - revise: a new draft that copies a kept version (a way back, or the start
 *    of the next change).
 *  - sendForReview: file a `cell/define` proposal that NAMES the draft
 *    (`cellVersion`), through the governance gate (`personRequestsReview`).
 *    Its approval (`routers/proposals/executors/cell.ts`) applies the draft
 *    through {@link approveCellDraft}, as the approver.
 *  - approve: an OWNER or ADMIN of the cell's space (a pod admin for a
 *    pod-wide cell) makes the draft live: `defineCell` writes the row and
 *    keeps a NEW live version naming the draft (`approved_from`).
 *  - list / get: the versions and where each stands. "In review" is derived
 *    from the pending proposals that name a draft; no status is stored.
 *
 * Who: a draft is a PERSON's (an agent uses `synap_create_cell`). A
 * person who may write in the cell's space keeps drafts and sends them for
 * review; a pod-wide cell's drafts are a pod admin's (as defining one is).
 * Only `cellLiveRefusal` decides who makes one live.
 */

import {
  and,
  db as defaultDb,
  desc,
  drizzleSql,
  eq,
  getActingAgentUserId,
  proposals,
  widgetDefinitionVersions,
  type WidgetDefinition,
} from "@synap/database";
import {
  CONTENT_KINDS,
  ProposalStatus,
  widgetDefinitions,
  type ContentKind,
} from "@synap/database/schema";
import { isHtmlPageSource } from "@synap-core/types/renderables";
import {
  CELL_FRAME_MAX_BYTES,
  type CellBridgeDeclaredReads,
  type CellBridgeDeclaredWrites,
} from "@synap-core/types/cell-bridge";
import { canRead, canWrite, userPrincipal } from "../../access/door.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { readDeclaredFrameIo } from "./declared-frame-io.js";
import { cellContentFingerprint } from "./cell-content-fingerprint.js";
import {
  cellVersionDefinition,
  recordCellDraft,
  type CellVersionField,
} from "./cell-versions.js";
import { cellLiveRefusal } from "./cell-live-authority.js";
import type { DefineCellInput } from "./define-cell.js";
import { askForLostSites } from "./ask-for-lost-sites.js";
import { confineCellScope } from "../../routers/hub-protocol/confine-workspace.js";

/** A refusal the tRPC door turns into its error code. */
export class CellVersionError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT",
    message: string
  ) {
    super(message);
    this.name = "CellVersionError";
  }
}

/** What a person may change in a draft: the fields `defineCell` takes. */
export interface CellDraftChanges {
  name?: string;
  description?: string | null;
  icon?: string | null;
  rendererSource?: string;
  configSchema?: Record<string, unknown>;
  defaultConfig?: Record<string, unknown>;
  minSize?: { w: number; h: number } | null;
  contentKind?: ContentKind;
  viewTypes?: string[] | null;
  reads?: unknown;
  writes?: unknown;
}

/** Where a kept version stands. Derived on read, never stored. */
export type CellVersionState =
  "live" | "superseded" | "draft" | "in_review" | "approved";

type CellRow = WidgetDefinition;
type Definition = Record<CellVersionField, unknown>;

const AGENT_DRAFT_REFUSAL =
  "A cell draft is a person's. An agent defines a cell with synap_create_cell " +
  "(REST: POST /api/hub/cells/define).";

async function loadCell(cellId: string): Promise<CellRow> {
  const [row] = await defaultDb
    .select()
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cellId))
    .limit(1);
  if (!row) throw new CellVersionError("NOT_FOUND", "Cell not found");
  return row;
}

/** May `userId` read this cell? A space cell: its readers; a pod-wide one: any person. */
async function assertMayRead(userId: string, cell: CellRow): Promise<void> {
  if (
    cell.workspaceId &&
    !(await canRead(userPrincipal(userId), { workspace: cell.workspaceId }))
  ) {
    throw new CellVersionError("NOT_FOUND", "Cell not found");
  }
}

/**
 * May `userId` keep drafts of this cell and send them for review? A person
 * (never an acting agent) who may write in its space; a pod admin for a
 * pod-wide cell. A retired cell takes no draft (approving would revive it).
 */
/**
 * A key bound to one space writes that space's cells only, never a pod-wide
 * one (security review H3; the same check as every cell write door).
 */
function assertKeyConfined(
  cell: CellRow,
  keyWorkspaceId: string | null | undefined
): void {
  const scope = confineCellScope(keyWorkspaceId, cell.workspaceId ?? null);
  if (!scope.ok) throw new CellVersionError("FORBIDDEN", scope.error);
}

/** The calling key's grant names `cell.define` in the cell's space. */
async function assertGrantAllowsDefine(cell: CellRow): Promise<void> {
  const grantDenied = await grantWriteDenial({
    subjectType: "cell",
    action: "define",
    workspaceId: cell.workspaceId ?? null,
  });
  if (grantDenied) throw new CellVersionError("FORBIDDEN", grantDenied);
}

async function assertMayDraft(
  userId: string,
  cell: CellRow,
  agentUserId: string | null | undefined,
  keyWorkspaceId?: string | null
): Promise<void> {
  if (agentUserId || getActingAgentUserId()) {
    throw new CellVersionError("FORBIDDEN", AGENT_DRAFT_REFUSAL);
  }
  assertKeyConfined(cell, keyWorkspaceId);
  await assertMayRead(userId, cell);
  if (cell.workspaceId) {
    if (
      !(await canWrite(userPrincipal(userId), { workspace: cell.workspaceId }))
    ) {
      throw new CellVersionError(
        "FORBIDDEN",
        "Only a person who may write in this cell's space keeps drafts of it."
      );
    }
  } else if (!(await isPodAdmin(userId))) {
    throw new CellVersionError(
      "FORBIDDEN",
      "Only a pod admin keeps drafts of a pod-wide cell: every space draws it."
    );
  }
  await assertGrantAllowsDefine(cell);
  if (!cell.isActive) {
    throw new CellVersionError(
      "CONFLICT",
      "This cell is retired: it takes no new version."
    );
  }
}

interface KeptVersion {
  version: number;
  definition: Definition;
  contentSha256: string | null;
  draft: boolean;
  approvedFrom: number | null;
  createdBy: string | null;
  proposalId: string | null;
  createdAt: Date;
}

async function loadVersion(
  cellId: string,
  version: number
): Promise<KeptVersion> {
  const [row] = await defaultDb
    .select()
    .from(widgetDefinitionVersions)
    .where(
      and(
        eq(widgetDefinitionVersions.widgetDefinitionId, cellId),
        eq(widgetDefinitionVersions.version, version)
      )
    )
    .limit(1);
  if (!row) {
    throw new CellVersionError("NOT_FOUND", `Version ${version} not found`);
  }
  return { ...row, definition: row.definition as Definition };
}

/** The pending `cell/define` proposals naming a draft of this cell: version → proposal id. */
async function pendingReviewsOf(cell: CellRow): Promise<Map<number, string>> {
  const rows = await defaultDb
    .select({
      id: proposals.id,
      version: drizzleSql<
        string | null
      >`${proposals.data} -> 'data' -> 'cellVersion' ->> 'version'`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "cell"),
        eq(proposals.proposalType, "define"),
        eq(proposals.status, ProposalStatus.PENDING),
        // Not filtered on the proposal's space: a `revise` can move it, and
        // it still names this draft (the executor refuses it in another
        // space).
        drizzleSql`${proposals.data} -> 'data' -> 'cellVersion' ->> 'cellId' = ${cell.id}`
      )
    );
  const out = new Map<number, string>();
  for (const r of rows) {
    const n = Number(r.version);
    if (Number.isInteger(n) && !out.has(n)) out.set(n, r.id);
  }
  return out;
}

function stateOf(
  v: Pick<KeptVersion, "version" | "draft">,
  live: number | null,
  approvedDrafts: ReadonlySet<number>,
  inReview: ReadonlyMap<number, string>
): CellVersionState {
  if (v.version === live) return "live";
  if (!v.draft) return "superseded";
  if (approvedDrafts.has(v.version)) return "approved";
  return inReview.has(v.version) ? "in_review" : "draft";
}

/** Every kept version of a cell, newest first, without its source. */
export async function listCellVersions(input: {
  cellId: string;
  userId: string;
}) {
  const cell = await loadCell(input.cellId);
  await assertMayRead(input.userId, cell);
  const [rows, inReview] = await Promise.all([
    defaultDb
      .select({
        version: widgetDefinitionVersions.version,
        name: drizzleSql<
          string | null
        >`${widgetDefinitionVersions.definition} ->> 'name'`,
        draft: widgetDefinitionVersions.draft,
        approvedFrom: widgetDefinitionVersions.approvedFrom,
        contentSha256: widgetDefinitionVersions.contentSha256,
        createdBy: widgetDefinitionVersions.createdBy,
        proposalId: widgetDefinitionVersions.proposalId,
        createdAt: widgetDefinitionVersions.createdAt,
      })
      .from(widgetDefinitionVersions)
      .where(eq(widgetDefinitionVersions.widgetDefinitionId, cell.id))
      .orderBy(desc(widgetDefinitionVersions.version)),
    pendingReviewsOf(cell),
  ]);
  const approvedDrafts = new Set(
    rows.map((r) => r.approvedFrom).filter((n): n is number => n != null)
  );
  const liveVersion = cell.liveVersion ?? null;
  return {
    cellId: cell.id,
    typeKey: cell.typeKey,
    workspaceId: cell.workspaceId ?? null,
    liveVersion,
    versions: rows.map((r) => ({
      ...r,
      state: stateOf(r, liveVersion, approvedDrafts, inReview),
      reviewProposalId: inReview.get(r.version) ?? null,
    })),
  };
}

/** One kept version, with its whole definition. */
export async function getCellVersion(input: {
  cellId: string;
  version: number;
  userId: string;
}) {
  const cell = await loadCell(input.cellId);
  await assertMayRead(input.userId, cell);
  const [v, inReview, approved] = await Promise.all([
    loadVersion(cell.id, input.version),
    pendingReviewsOf(cell),
    defaultDb
      .select({ version: widgetDefinitionVersions.version })
      .from(widgetDefinitionVersions)
      .where(
        and(
          eq(widgetDefinitionVersions.widgetDefinitionId, cell.id),
          eq(widgetDefinitionVersions.approvedFrom, input.version)
        )
      )
      .limit(1),
  ]);
  const approvedDrafts = new Set(approved.length > 0 ? [input.version] : []);
  const liveVersion = cell.liveVersion ?? null;
  return {
    cellId: cell.id,
    typeKey: cell.typeKey,
    workspaceId: cell.workspaceId ?? null,
    liveVersion,
    ...v,
    state: stateOf(v, liveVersion, approvedDrafts, inReview),
    reviewProposalId: inReview.get(v.version) ?? null,
  };
}

/**
 * The draft definition: `base` with `changes` applied, checked the way
 * `defineCell` checks a write (declared reads and writes inside the ceiling,
 * a content kind that exists and agrees with the view types, a source within
 * the frame's size). Whether the source mounts is checked when it is sent for
 * review or approved (`assertCellSourceMounts`): a draft may be unfinished.
 */
export function draftDefinition(
  base: Definition,
  changes: CellDraftChanges
): Definition {
  const next: Definition = { ...base };
  const set = <K extends CellVersionField>(k: K, v: unknown) => {
    if (v !== undefined) next[k] = v;
  };
  if (changes.name !== undefined && changes.name.trim() === "") {
    throw new CellVersionError("BAD_REQUEST", "A cell needs a name.");
  }
  set("name", changes.name);
  set("description", changes.description);
  set("icon", changes.icon);
  set("configSchema", changes.configSchema);
  set("defaultConfig", changes.defaultConfig);
  set("minSize", changes.minSize);
  if (changes.rendererSource !== undefined) {
    if (changes.rendererSource === "") {
      throw new CellVersionError("BAD_REQUEST", "A cell needs a source.");
    }
    if (
      Buffer.byteLength(changes.rendererSource, "utf8") > CELL_FRAME_MAX_BYTES
    ) {
      throw new CellVersionError(
        "BAD_REQUEST",
        `A cell source is at most ${CELL_FRAME_MAX_BYTES} bytes.`
      );
    }
    next.rendererSource = changes.rendererSource;
    // The mechanism describes the source (as `defineCell` re-derives it):
    // between frame and iframe only; a builtin or mcp-app cell keeps its own.
    if (base.rendererType === "frame" || base.rendererType === "iframe") {
      next.rendererType = isHtmlPageSource(changes.rendererSource)
        ? "iframe"
        : "frame";
    }
  }
  if (changes.contentKind !== undefined) {
    if (!(CONTENT_KINDS as readonly string[]).includes(changes.contentKind)) {
      throw new CellVersionError(
        "BAD_REQUEST",
        `"${changes.contentKind}" is not a content kind (${CONTENT_KINDS.join(", ")}).`
      );
    }
    next.contentKind = changes.contentKind;
  }
  if (changes.viewTypes !== undefined) {
    const cleaned = [
      ...new Set(
        (changes.viewTypes ?? []).map((t) => t.trim()).filter((t) => t !== "")
      ),
    ];
    next.viewRendererViewTypes = cleaned.length > 0 ? cleaned : null;
  }
  const io = readDeclaredFrameIo({
    reads: changes.reads,
    writes: changes.writes,
  });
  if (!io.ok) throw new CellVersionError("BAD_REQUEST", io.error);
  if (io.reads !== undefined) next.reads = io.reads;
  if (io.writes !== undefined) next.writes = io.writes;
  const views = (next.viewRendererViewTypes as string[] | null) ?? [];
  if (
    next.contentKind &&
    next.contentKind !== "collection" &&
    views.length > 0
  ) {
    throw new CellVersionError(
      "BAD_REQUEST",
      `contentKind "${String(next.contentKind)}" contradicts viewTypes [${views.join(", ")}]: ` +
        'a cell that declares view types is a "collection" renderer. Clear viewTypes or set contentKind "collection".'
    );
  }
  next.contentSha256 = draftFingerprint(next);
  return next;
}

function draftFingerprint(d: Definition): string | null {
  if (
    typeof d.rendererSource !== "string" ||
    typeof d.rendererType !== "string"
  ) {
    return null;
  }
  return cellContentFingerprint({
    rendererType: d.rendererType,
    rendererSource: d.rendererSource,
    deps: (d.deps as Record<string, string> | null) ?? null,
    externalHosts: (d.externalHosts as string[] | null) ?? null,
    reads: d.reads,
  });
}

/**
 * Keep a draft: `baseVersion` (default: the live version, else the row as it
 * stands) with `changes`. The row and its live pointer do not move.
 */
export async function saveCellDraft(input: {
  cellId: string;
  userId: string;
  agentUserId?: string | null;
  keyWorkspaceId?: string | null;
  baseVersion?: number;
  changes: CellDraftChanges;
}): Promise<{ cellId: string; version: number }> {
  const cell = await loadCell(input.cellId);
  await assertMayDraft(
    input.userId,
    cell,
    input.agentUserId,
    input.keyWorkspaceId
  );
  const baseNumber = input.baseVersion ?? cell.liveVersion ?? null;
  const base =
    baseNumber != null
      ? (await loadVersion(cell.id, baseNumber)).definition
      : cellVersionDefinition(cell);
  const definition = draftDefinition(base, input.changes);
  const { version } = await defaultDb.transaction((tx) =>
    recordCellDraft(tx, cell.id, {
      definition,
      contentSha256: (definition.contentSha256 as string | null) ?? null,
      createdBy: input.userId,
    })
  );
  return { cellId: cell.id, version };
}

/** A new draft that copies kept version `version` (live, superseded or a draft). */
export async function reviseCellVersion(input: {
  cellId: string;
  version: number;
  userId: string;
  agentUserId?: string | null;
  keyWorkspaceId?: string | null;
}) {
  return saveCellDraft({
    cellId: input.cellId,
    userId: input.userId,
    agentUserId: input.agentUserId,
    keyWorkspaceId: input.keyWorkspaceId,
    baseVersion: input.version,
    changes: {},
  });
}

async function loadDraft(cell: CellRow, version: number) {
  const v = await loadVersion(cell.id, version);
  if (!v.draft) {
    throw new CellVersionError(
      "CONFLICT",
      `Version ${version} is not a draft: revise it to start a new draft.`
    );
  }
  return v;
}

/**
 * The `cell/define` payload that names a draft: what the reviewer reads and
 * what the approval re-checks against the draft before it applies it
 * (`cellDefinePayloadMatchesDraft`). Same field names as the other
 * `cell/define` doors, plus `cellVersion`.
 */
export function cellDefinePayloadOfDraft(
  cell: Pick<CellRow, "id" | "typeKey" | "workspaceId">,
  version: number,
  d: Definition
): Record<string, unknown> {
  return {
    name: d.name,
    rendererSource: d.rendererSource,
    workspaceId: cell.workspaceId ?? null,
    typeKey: cell.typeKey,
    description: d.description ?? null,
    ...(typeof d.rendererType === "string"
      ? { rendererType: d.rendererType }
      : {}),
    ...(typeof d.icon === "string" ? { icon: d.icon } : {}),
    ...(d.configSchema ? { configSchema: d.configSchema } : {}),
    ...(d.defaultConfig ? { defaultConfig: d.defaultConfig } : {}),
    viewTypes: d.viewRendererViewTypes ?? null,
    ...(typeof d.contentKind === "string"
      ? { contentKind: d.contentKind }
      : {}),
    reads: d.reads ?? null,
    writes: d.writes ?? null,
    cellVersion: { cellId: cell.id, version },
  };
}

/** The draft a `cell/define` payload names, or null when it names none. */
export function draftNamedBy(
  payload: Record<string, unknown>
): { cellId: string; version: number } | null {
  const ref = payload.cellVersion as
    { cellId?: unknown; version?: unknown } | undefined;
  if (!ref || typeof ref !== "object") return null;
  if (typeof ref.cellId !== "string" || !Number.isInteger(ref.version)) {
    throw new CellVersionError(
      "BAD_REQUEST",
      "This cell proposal names a version it cannot read."
    );
  }
  return { cellId: ref.cellId, version: ref.version as number };
}

/** Send a draft for review: a `cell/define` proposal naming it. */
export async function sendCellDraftForReview(input: {
  cellId: string;
  version: number;
  userId: string;
  agentUserId?: string | null;
  keyWorkspaceId?: string | null;
  reasoning?: string;
}): Promise<{
  status: "proposed";
  proposalId: string;
  reviewPath?: string;
  reviewUrl?: string;
  deduped?: boolean;
}> {
  const cell = await loadCell(input.cellId);
  await assertMayDraft(
    input.userId,
    cell,
    input.agentUserId,
    input.keyWorkspaceId
  );
  const draft = await loadDraft(cell, input.version);
  const pending = await pendingReviewsOf(cell);
  const already = pending.get(input.version);
  if (already) {
    return { status: "proposed", proposalId: already, deduped: true };
  }
  const { assertCellSourceMounts } = await import("./define-cell.js");
  await assertCellSourceMounts({
    name: String(draft.definition.name),
    rendererSource: String(draft.definition.rendererSource),
    typeKey: cell.typeKey,
    workspaceId: cell.workspaceId ?? null,
    rendererType: draft.definition.rendererType as
      "builtin" | "iframe" | "frame" | "mcp-app" | undefined,
  });
  const { checkPermissionOrPropose } =
    await import("../../utils/permission-check.js");
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    workspaceId: cell.workspaceId ?? null,
    subjectType: "cell",
    action: "define",
    source: "api",
    personRequestsReview: true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    data: cellDefinePayloadOfDraft(cell, input.version, draft.definition),
  });
  if ("denied" in perm && perm.denied) {
    throw new CellVersionError("FORBIDDEN", perm.reason);
  }
  if (!("proposalId" in perm) || !perm.proposalId) {
    // `personRequestsReview` files for every person the gate admits; a grant
    // here would be a gate that applied a cell without a review.
    throw new CellVersionError(
      "CONFLICT",
      "The review could not be filed, and nothing was made live."
    );
  }
  return {
    status: "proposed",
    proposalId: perm.proposalId,
    reviewPath: perm.reviewPath,
    reviewUrl: perm.reviewUrl,
    ...(perm.deduped ? { deduped: true } : {}),
  };
}

/**
 * Does the approved payload still say what the draft holds? A `revise` of the
 * proposal can change its payload; the draft cannot change (versions are only
 * added). Approving applies the DRAFT, so a payload that drifted from it is
 * refused: nobody reviewed the draft it would now apply.
 */
export function cellDefinePayloadMatchesDraft(
  payload: Record<string, unknown>,
  cell: Pick<CellRow, "id" | "typeKey" | "workspaceId">,
  version: number,
  d: Definition
): boolean {
  const expected = cellDefinePayloadOfDraft(cell, version, d);
  return Object.entries(expected).every(
    ([k, v]) =>
      JSON.stringify(canonical(payload[k] ?? null)) ===
      JSON.stringify(canonical(v ?? null))
  );
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((v as Record<string, unknown>)[k])])
    );
  }
  return v;
}

/**
 * Make a draft live: an OWNER or ADMIN of the cell's space (a pod admin for a
 * pod-wide cell). `defineCell` writes the row from the draft and keeps a new
 * live version naming it. With `proposalId`: the approval of the proposal
 * that named it (the executor marks the proposal approved).
 */
export async function approveCellDraft(input: {
  cellId: string;
  version: number;
  userId: string;
  agentUserId?: string | null;
  /** The calling key's space (a tRPC door); an approval passes none. */
  keyWorkspaceId?: string | null;
  proposalId?: string;
  /**
   * The websites the review listed and the person allowed for this draft. With
   * none, the draft follows the writer's rule: other code or more reads start
   * without the ones the cell had.
   */
  allowed?: Pick<DefineCellInput, "externalHosts" | "sitesAllowedBy">;
}) {
  if (input.agentUserId || getActingAgentUserId()) {
    throw new CellVersionError("FORBIDDEN", AGENT_DRAFT_REFUSAL);
  }
  const cell = await loadCell(input.cellId);
  await assertMayRead(input.userId, cell);
  assertKeyConfined(cell, input.keyWorkspaceId);
  await assertGrantAllowsDefine(cell);
  if (!cell.isActive) {
    throw new CellVersionError(
      "CONFLICT",
      "This cell is retired: it takes no new version."
    );
  }
  const refusal = await cellLiveRefusal(input.userId, cell.workspaceId ?? null);
  if (refusal) throw new CellVersionError("FORBIDDEN", refusal.error);
  const draft = await loadDraft(cell, input.version);
  // A version made live AFTER this draft was saved would be overwritten by
  // it, with nobody having compared the two: refused. Numbers only grow, so
  // a live version above the draft's number is one written since. (A draft
  // based on an OLDER version, a way back, has a higher number than the live
  // one and goes through.)
  if (cell.liveVersion != null && cell.liveVersion > input.version) {
    throw new CellVersionError(
      "CONFLICT",
      `Version ${cell.liveVersion} went live after draft ${input.version} was saved. ` +
        `Nothing was made live: revise version ${cell.liveVersion} (or this draft) into a new draft and approve that.`
    );
  }
  const d = draft.definition;
  const { assertMayWriteNamespacedTypeKey } =
    await import("./namespaced-type-key.js");
  await assertMayWriteNamespacedTypeKey(cell.typeKey, cell.workspaceId ?? null);
  const { defineCell } = await import("./define-cell.js");
  const written = await defineCell({
    name: String(d.name),
    rendererSource: String(d.rendererSource),
    workspaceId: cell.workspaceId ?? null,
    typeKey: cell.typeKey,
    description: (d.description as string | null) ?? null,
    icon: (d.icon as string | null) ?? null,
    rendererType: d.rendererType as
      "builtin" | "iframe" | "frame" | "mcp-app" | undefined,
    // Not omit-is-silence in `defineCell` (an omitted `deps` is written `{}`).
    deps: (d.deps as Record<string, string> | null) ?? undefined,
    ...(d.configSchema
      ? { configSchema: d.configSchema as Record<string, unknown> }
      : {}),
    ...(d.defaultConfig
      ? { defaultConfig: d.defaultConfig as Record<string, unknown> }
      : {}),
    ...(d.minSize ? { minSize: d.minSize as { w: number; h: number } } : {}),
    ...(typeof d.contentKind === "string"
      ? { contentKind: d.contentKind as ContentKind }
      : {}),
    viewTypes: (d.viewRendererViewTypes as string[] | null) ?? null,
    // READS = WHAT REVIEW SHOWED (FX-5, as the `cell/define` executor): a
    // draft approved through its review proposal that declares none stores
    // `[]` (reads nothing), never NULL (undeclared). An owner's own approve,
    // with no review, keeps the draft's declaration, or (none) the read ops
    // its source names (`defineCell` restates a `null` from the source).
    reads:
      (d.reads as CellBridgeDeclaredReads | null) ??
      (input.proposalId ? [] : null),
    writes: (d.writes as CellBridgeDeclaredWrites | null) ?? null,
    approvedFromVersion: input.version,
    ...(input.proposalId ? { proposalId: input.proposalId } : {}),
    ...input.allowed,
    userId: input.userId,
  });
  await askForLostSites(written, input.userId);
  // The pointer as the write left it (a draft equal to the live version
  // keeps no new one), read back rather than assumed.
  const [after] = await defaultDb
    .select({ liveVersion: widgetDefinitions.liveVersion })
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, cell.id))
    .limit(1);
  const liveVersion = after?.liveVersion ?? null;
  return { cellId: cell.id, typeKey: cell.typeKey, liveVersion };
}
