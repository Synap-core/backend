/**
 * THE record of what a materialization produced — built once, written once.
 *
 * `data.materialized` on a proposal is what `revert` reads to compute the
 * inverse. Four doors materialize (approve, capture auto-apply, text-lane
 * `capture.execute`, `import.apply`/`applyLarge`) and each used to hand-write
 * its own record — entity ids only. Relations, facets, config rows and what a
 * merge overwrote on an existing entity were never recorded, so an undo could
 * only ever be partial, and the import door recorded nothing at all.
 *
 * `buildMaterializedRecord` turns a `MaterializeResult` into the complete
 * record; `stampMaterialized` MERGES it into the row. Merging, not replacing:
 * a retried apply links what the first attempt created (idempotency), so its
 * own result lists those entities as linked — replacing would erase the first
 * attempt's record and make the created rows unrevertable.
 *
 * `stampedAt` is the moment the record was written. Revert treats a row
 * written after it as touched by someone else and leaves it alone.
 */

import {
  and,
  db,
  documents,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  inArray,
  isNull,
  ne,
  links,
  LINK_UNIQUE_EDGE_CONFLICT,
  proposals,
  transitionProposal,
  type ProposalTransitionSet,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { ProposalMaterializedRecord } from "@synap-core/types";
import { opRef } from "@synap-core/types/proposals";
import { readMaterializedOps } from "@synap-core/types/proposals/landed";
import { createLogger } from "@synap-core/core";
import {
  CompositePlanApplyError,
  linkRemovalId,
  readFailedPlanRun,
  readPartialMaterialization,
  type MaterializeResult,
  type PartialMaterialization,
} from "../../utils/materialize-composite.js";
import {
  computeEntityUpdateDiff,
  diffTargetKey,
  entityBodyChange,
  entityBodyFields,
  type EntityDiffField,
  type EntityPropertyDiff,
  type EntityUndoSnapshot,
} from "../../utils/entity-property-diff.js";
import {
  classifyThrownFailure,
  failureRecord,
  safeFailureSentence,
  type ProposalFailureMeta,
} from "../../routers/proposals/failure-classification.js";
import { redactForStorage, redactSecrets } from "../../utils/redact-secrets.js";
// The entity property naming the file an import record came from.
import { IMPORT_SOURCE_DOCUMENT_PROPERTY } from "../../import/import-stable-identity.js";
import { recordProposalFault } from "../server-faults/record.js";
import type { KindMissingDetail } from "../../utils/kind-missing.js";
import {
  SESSION_UNDO_COLUMNS,
  type SessionUndoColumn,
} from "../focus-sessions/session-undo.js";
import { isUuid } from "@synap-core/types/property-render";
import type { DocumentEditRecord } from "../document-patch/document-edit-undo.js";
import type { BoardPiecesRecord } from "../whiteboards/undo-own-pending.js";

const logger = createLogger({ module: "stamp-materialized" });

/**
 * The complete created-rows record. Extends the shared
 * `ProposalMaterializedRecord` (`@synap-core/types`, which carries every id
 * list a reader needs) with the fields only the api writes and reads.
 */
export interface CompleteMaterializedRecord extends ProposalMaterializedRecord {
  /** Facets attached by the run (revert re-checks each row's lineage). */
  facetIds?: string[];
  /** Renderer bindings a `bind_renderer` op wrote (revert revokes them while active). */
  rendererBindingIds?: string[];
  /**
   * Body documents created WITH an entity. They ride the entity's soft delete
   * (a restored entity keeps its body), so revert never deletes them on their
   * own — unlike `documentIds`, which a document-create proposal owns.
   */
  entityDocumentIds?: string[];
  /** What merges overwrote on PRE-EXISTING entities, with prior values. */
  propertyDiffs?: EntityPropertyDiff[];
  /** Connected plan: session edges created by the run. */
  linkIds?: string[];
  /**
   * Goals a plan started (`create_track`). A failed plan's compensation drops
   * them (`plan-callers.ts`); like the plan's sessions, a later whole revert
   * does not.
   */
  trackIds?: string[];
  /** projectId → the subject entity the run bound it to (its own edge, see safe-revert). */
  projectSubjectIds?: Record<string, string>;
  /**
   * Config rows an `update_*` op CHANGED (a Library rebuild): the patched
   * columns as they were right before the write and right after. Revert
   * restores `before` only while every column still holds `after`.
   */
  rowPatches?: RowPatchRecord[];
  /**
   * A document patch's text changes, before and after (`document-edit-undo.ts`):
   * Undo puts each `before` back only while the document still holds `after`.
   */
  documentEdit?: DocumentEditRecord;
  /**
   * Entity BODIES a composite's `update_entity` rewrote (`patch.body`, a
   * re-import of a changed file): each body's text before and after, put
   * back the same way (`undoDocumentEdit`). Present only when some.
   */
  documentEdits?: DocumentEditRecord[];
  /**
   * An agent's change to its own pending whiteboard pieces, before and after:
   * Undo puts each back only while the board still holds `after`.
   */
  boardPieces?: BoardPiecesRecord;
  /** ISO time the record was last stamped. */
  stampedAt?: string;
  /**
   * The same rows, keyed by the op that produced them — what an undo of ONE
   * item reads. Key: the op's `ref` (a ref-less entity: the canonical
   * `opRef(n)`, n = its ordinal among create_entity ops); a relation
   * op has no ref, so it is keyed by the edge it asked for
   * (`<sourceRef>-><targetRef>:<type>`), which survives chunking and retries.
   */
  byOp?: Record<string, MaterializedOpRecord>;
  /**
   * How many ops a run that STOPPED part-way was given (a non-plan graph
   * whose op threw). Only such a run stamps it and the three fields below,
   * together with what DID land (the fields above, the shape a complete run
   * stamps), so "N of M filed" is derived from the record, never from the
   * status (which stays `approval_failed`). A later stamp without it (a
   * complete run) drops all four.
   */
  opCount?: number;
  /** The op that threw: what it was and why, in the person's words. */
  failedOp?: MaterializedFailedOp;
  /** Ops the run never reached, because it stopped at `failedOp`. */
  notRun?: MaterializedOpRef[];
  /** Ops that ran and were left out without stopping the run (a relation that did not resolve, a twin left out). */
  skipped?: MaterializedSkippedOp[];
  /**
   * A capture that applied what it could (`applyWhatItCan`): EVERY member
   * that could not be filed, each with its own reason and class (`failedOp`
   * is the first of them). They stay pending on the request: approving it
   * again (after a fix) files them, and links what already landed
   * ({@link resumeStoppedOperations}).
   */
  failedOps?: MaterializedFailedOp[];
  /** Ops not tried because they wait on a failed member: `on` = its keys. */
  waiting?: MaterializedWaitingOp[];
  /**
   * How EVERY op of the plan ended, one entry per op in plan order. Stamped by
   * every run, a fully successful one included (the four fields above exist
   * only for a stopped one). The newest run's is kept, except that an op an
   * earlier attempt landed stays `landed` while its row is there. It says how
   * the apply ended: an op undone later is marked on its `byOp` entry.
   */
  receipt?: MaterializedReceiptEntry[];
}

/** One op of a run, addressed the way `byOp` keys it. */
export interface MaterializedOpRef {
  /** The `byOp` key (its `ref`, `opRef(n)` for a ref-less entity, the edge for a relation). */
  key: string;
  /** Its index in the ops the run was given. */
  opIndex: number;
  op: string;
  /** Its title or name as the op carried it, when it has one. */
  title?: string;
}

export interface MaterializedFailedOp extends MaterializedOpRef {
  /** The SAFE, classified sentence (the row's `rejectionReason`). */
  reason: string;
  /** `data.failure.errorClass` of the same failure. */
  errorClass: string;
  /** For `kind_missing`: the kind, the space, where it exists (what its fix reads). */
  kindMissing?: KindMissingDetail;
  /** For a connection class: the provider to connect. */
  providerRef?: string;
}

export interface MaterializedWaitingOp extends MaterializedOpRef {
  /** The `byOp` keys of the failed members it waits on. */
  on: string[];
}

export interface MaterializedSkippedOp extends MaterializedOpRef {
  /** Why it was left out — redacted at write. */
  reason: string;
}

/** How one op of the plan ended: its line on the receipt. */
export interface MaterializedReceiptEntry {
  /** As {@link MaterializedOpRef.key}; the op's row, when it has one, is `byOp[key]`. */
  key: string;
  /** Its index in the plan's `operations`. */
  opIndex: number;
  op: string;
  /**
   * `landed`: applied. `linked`: it matched an object that already existed.
   * `skipped`: left out, the run went on. `not_run`: it did not apply, because
   * it failed (`failed`) or because of a step that did.
   */
  state: "landed" | "linked" | "skipped" | "not_run";
  /**
   * Always set for `skipped` and `not_run`; on `landed`, only for a failed
   * plan's row that could not be rolled back. Safe to show.
   */
  reason?: string;
  /** Set on a `not_run` op that was tried and failed itself. */
  failed?: true;
  /**
   * On a `landed` or `linked` op: the parts of it that did NOT apply, each a
   * safe sentence (a role it carried that did not attach, a stage move that
   * did not happen). The op landed; these did not, and the person is told.
   */
  notApplied?: string[];
}

/** The fields only a stopped run stamps — owned by the NEWEST stamp. */
const STOPPED_RUN_FIELDS = [
  "opCount",
  "failedOp",
  "notRun",
  "skipped",
  "failedOps",
  "waiting",
] as const satisfies ReadonlyArray<keyof CompleteMaterializedRecord>;

/**
 * The rows a `row_patch` may restore: the config tables an `update_*` op may
 * change (entities use `propertyDiffs`), and a session's undoable columns
 * (`focus_session`, stamped by `stampSessionUpdate`).
 */
export const ROW_PATCH_KINDS = [
  "skill",
  "rule",
  "automation",
  "playbook",
  "view",
  "focus_session",
] as const;
export type RowPatchKind = (typeof ROW_PATCH_KINDS)[number];

/** One config row an update changed, with the columns it rewrote. */
export interface RowPatchRecord {
  kind: RowPatchKind;
  id: string;
  /** Column → value right before the write (only the patched columns). */
  before: Record<string, unknown>;
  /** Column → value right after the write. */
  after: Record<string, unknown>;
}

const UPDATE_OP_ROW_KIND: Record<
  Exclude<UpdateOpName, "update_entity">,
  RowPatchKind
> = {
  update_skill: "skill",
  update_rule: "rule",
  update_automation: "automation",
  update_playbook: "playbook",
  update_view: "view",
};

type UpdateOpName = MaterializeResult["updates"][number]["op"];

/** What one op produced. `linked`/`preExisting` rows were never this run's. */
export interface MaterializedOpRecord {
  op:
    | "create_entity"
    | "create_relation"
    | "create_skill"
    | "create_automation"
    | "create_rule"
    | "create_playbook"
    | "create_workspace"
    | "define_kind"
    | "declare_lifecycle"
    | "create_view"
    | "create_cell"
    | "bind_renderer"
    | "create_session"
    | "create_document"
    | "create_project"
    | "create_link"
    | "create_track"
    | "update_session"
    | UpdateOpName;
  entityId?: string;
  linked?: boolean;
  relationId?: string;
  preExisting?: boolean;
  facetIds?: string[];
  skillId?: string;
  automationId?: string;
  ruleId?: string;
  /** `create_playbook`: the playbook it created. */
  playbookId?: string;
  /** `create_workspace`: the space it created. */
  workspaceId?: string;
  /** `define_kind` / `declare_lifecycle`: the kind. */
  profileId?: string;
  /** `declare_lifecycle`: the status field it declared. */
  propertyDefId?: string;
  /** `create_view`: the List it created. */
  viewId?: string;
  /** `create_cell`: the cell row it created. */
  cellId?: string;
  /** `bind_renderer`: the binding row it wrote. */
  rendererBindingId?: string;
  sessionId?: string;
  projectId?: string;
  documentId?: string;
  linkId?: string;
  /** `create_track`: the goal it started. */
  trackId?: string;
  /**
   * `update_*`: the row it changed and the fields' values before and after
   * (`{before, patch}` — `after` is the patch as it landed). An
   * `update_entity` names its row in `entityId` and keeps its diff in the
   * record's `propertyDiffs`; a config update carries it here.
   */
  update?: RowPatchRecord;
  /** `update_entity` with a body rewrite: what it changed in the body. */
  documentEdit?: DocumentEditRecord;
  /** Set when THIS op was reverted on its own (`proposals.revert` with `opKey`). */
  revertedAt?: string;
  revertedBy?: string;
}

/** Mark ops reverted — a second revert of the same op is then a no-op. */
export function markOpsReverted(
  record: CompleteMaterializedRecord,
  keys: string[],
  by: string,
  at: string
): CompleteMaterializedRecord {
  if (!record.byOp) return record;
  const byOp = { ...record.byOp };
  for (const key of keys) {
    if (byOp[key]) byOp[key] = { ...byOp[key], revertedAt: at, revertedBy: by };
  }
  return { ...record, byOp };
}

/** The `byOp` key of a relation op. */
export function relationOpKey(op: {
  sourceRef: string;
  targetRef: string;
  type: string;
}): string {
  return `${op.sourceRef}->${op.targetRef}:${op.type}`;
}

type RecordSource = Pick<MaterializeResult, "entities" | "relations"> &
  Partial<
    Pick<
      MaterializeResult,
      | "facets"
      | "skills"
      | "automations"
      | "rules"
      | "playbooks"
      | "workspaces"
      | "kinds"
      | "lifecycles"
      | "views"
      | "cells"
      | "renderers"
      | "updates"
      | "projects"
      | "sessions"
      | "links"
      | "documents"
      | "tracks"
      | "crossLinks"
      | "sessionUpdates"
      | "linkRemovals"
      | "operations"
      | "opNotes"
    >
  >;

/** The `byOp` key of a plan session edge (a link op has no ref). */
export function linkOpKey(link: {
  requested: { from: string; to: string };
  type: string;
}): string {
  return `${link.requested.from}->${link.requested.to}:${link.type}`;
}

function unique(ids: Iterable<string>): string[] {
  return [...new Set(ids)];
}

/** Upper bound on `materializedIds` entries on a BASIC row — a list stays bounded. */
export const PROPOSAL_MATERIALIZED_IDS_MAX = 200;

/** One op's real id in an applied composite, by its ref. */
export type MaterializedIds = Record<
  string,
  { op: string; id: string; linked?: true; revertedAt?: string }
>;

/**
 * ref → the REAL id each op of an applied composite produced, lifted from the
 * record the materializer stamps (`data.materialized.byOp`). This is how an
 * agent that filed a plan by REF reads the ids once it applies: on a proposal
 * read, on a revision reply, and on the receipt of a plan applied at once
 * (report 251a3e). Before approval there is no record, so the key is absent —
 * never a guessed id. Bounded by {@link PROPOSAL_MATERIALIZED_IDS_MAX}.
 */
export function materializedIdsOf(
  data: Record<string, unknown>
): MaterializedIds | undefined {
  const ops = readMaterializedOps(data.materialized).slice(
    0,
    PROPOSAL_MATERIALIZED_IDS_MAX
  );
  if (ops.length === 0) return undefined;
  return Object.fromEntries(
    ops.map((o) => [
      o.ref,
      {
        op: o.op,
        id: o.id,
        ...(o.linked ? { linked: true as const } : {}),
        ...(o.revertedAt ? { revertedAt: o.revertedAt } : {}),
      },
    ])
  );
}

/**
 * Build the complete record from a materializer result. `extra` carries writes
 * a door made OUTSIDE the materializer (the text lane attaches facets and
 * enriches identity matches itself).
 */
export function buildMaterializedRecord(
  result: RecordSource,
  extra?: {
    facetIds?: string[];
    propertyDiffs?: EntityPropertyDiff[];
    /** The plan as filed, when per-item choices dropped ops from the run. */
    reviewed?: ReviewedPlan;
  }
): CompleteMaterializedRecord {
  const operations = result.operations as unknown as LooseOp[] | undefined;
  const keys = operations ? runKeys(operations, extra?.reviewed) : undefined;
  // A retry's link to a row THIS proposal created (lineage-checked by the
  // materializer) is the run's own creation — a crash before the stamp.
  const created = result.entities.filter((e) => !e.linked || e.linkedByRetry);
  const record: CompleteMaterializedRecord = {
    entityIds: unique(created.map((e) => e.entityId)),
    relationIds: unique(
      result.relations
        .filter((r) => !r.preExisting && r.relationId)
        .map((r) => r.relationId as string)
    ),
    entityDocumentIds: unique(
      created.flatMap((e) => (e.documentId ? [e.documentId] : []))
    ),
    facetIds: unique([
      ...(result.facets ?? []).map((f) => f.facetId),
      ...(extra?.facetIds ?? []),
    ]),
    skillIds: unique((result.skills ?? []).map((s) => s.skillId)),
    automationIds: unique(
      (result.automations ?? []).map((a) => a.automationId)
    ),
    ruleIds: unique((result.rules ?? []).map((r) => r.ruleId)),
    propertyDiffs: [
      ...result.entities.flatMap((e) =>
        e.linked && e.propertyDiff ? [e.propertyDiff] : []
      ),
      ...entityUpdateDiffs(result),
      ...(extra?.propertyDiffs ?? []),
    ],
    ...rowPatchFields(result),
    ...documentEditFields(result),
    ...planRecordFields(result),
    byOp: buildByOp(result, keys),
    ...(operations
      ? { receipt: buildReceipt(operations, result, extra?.reviewed) }
      : {}),
  };
  // A relation op that landed as THE dependency edge (`blocks` /
  // `depends_on` → links `blocked_by`) is a link this run created.
  const relationLinkIds = result.relations
    .filter((r) => !r.preExisting && r.linkId)
    .map((r) => r.linkId as string);
  if (relationLinkIds.length > 0) {
    record.linkIds = unique([...(record.linkIds ?? []), ...relationLinkIds]);
  }
  return record;
}

/** `update_entity` results as the ONE entity diff shape revert already reads. */
function entityUpdateDiffs(result: RecordSource): EntityPropertyDiff[] {
  return (result.updates ?? []).flatMap((u) => {
    if (u.op !== "update_entity") return [];
    const diff = computeEntityUpdateDiff(
      u.targetId,
      u.before as unknown as EntityUndoSnapshot,
      u.after as unknown as EntityUndoSnapshot
    );
    return diff ? [diff] : [];
  });
}

function rowPatchOf(
  u: MaterializeResult["updates"][number]
): RowPatchRecord | null {
  if (u.op === "update_entity") return null;
  // A write that changed nothing leaves nothing to undo.
  if (JSON.stringify(u.before) === JSON.stringify(u.after)) return null;
  return {
    kind: UPDATE_OP_ROW_KIND[u.op],
    id: u.targetId,
    before: u.before,
    after: u.after,
  };
}

/** Bodies `update_entity` ops rewrote. Present only when there are some. */
function documentEditFields(
  result: RecordSource
): Partial<CompleteMaterializedRecord> {
  const documentEdits = (result.updates ?? []).flatMap((u) =>
    u.documentEdit ? [u.documentEdit] : []
  );
  return documentEdits.length > 0 ? { documentEdits } : {};
}

/** Config rows `update_*` ops changed. Present only when there are some. */
function rowPatchFields(
  result: RecordSource
): Partial<CompleteMaterializedRecord> {
  const rowPatches = (result.updates ?? []).flatMap((u) => {
    const patch = rowPatchOf(u);
    return patch ? [patch] : [];
  });
  return rowPatches.length > 0 ? { rowPatches } : {};
}

/**
 * A connected plan's rows. Present ONLY when the run carried plan results, so
 * an entity/relation graph's record keeps exactly the shape it always had.
 */
function planRecordFields(
  result: RecordSource
): Partial<CompleteMaterializedRecord> {
  // Draft playbooks and lists are resilient config ops, not plan ops — but
  // they are rows this run CREATED, so the record names them or a revert
  // leaves them behind. Present only when the run made some.
  const playbookIds = unique((result.playbooks ?? []).map((p) => p.playbookId));
  const viewIds = unique((result.views ?? []).map((v) => v.viewId));
  const cellIds = unique(
    (result.cells ?? []).filter((c) => c.created).map((c) => c.cellId)
  );
  const rendererBindingIds = unique(
    (result.renderers ?? []).map((r) => r.bindingId)
  );
  const workspaceIds = unique(
    (result.workspaces ?? []).filter((w) => !w.linked).map((w) => w.workspaceId)
  );
  const profileIds = unique(
    (result.kinds ?? []).filter((k) => !k.linked).map((k) => k.profileId)
  );
  const configRows: Partial<CompleteMaterializedRecord> = {
    ...(workspaceIds.length > 0 ? { workspaceIds } : {}),
    ...(profileIds.length > 0 ? { profileIds } : {}),
    ...(playbookIds.length > 0 ? { playbookIds } : {}),
    ...(viewIds.length > 0 ? { viewIds } : {}),
    ...(cellIds.length > 0 ? { cellIds } : {}),
    ...(rendererBindingIds.length > 0 ? { rendererBindingIds } : {}),
  };
  return { ...configRows, ...planOnlyRecordFields(result) };
}

function planOnlyRecordFields(
  result: RecordSource
): Partial<CompleteMaterializedRecord> {
  const sessions = result.sessions ?? [];
  const projects = result.projects ?? [];
  const links = result.links ?? [];
  const documents = result.documents ?? [];
  const tracks = result.tracks ?? [];
  const crossLinks = result.crossLinks ?? [];
  if (
    sessions.length +
      projects.length +
      links.length +
      documents.length +
      tracks.length +
      crossLinks.length ===
    0
  ) {
    return {};
  }
  // A goal the start door handed back (a live one of that name) is not ours.
  const ownTracks = tracks.filter((t) => !t.linked);
  // A project the door REUSED (exact-name match) is not this run's row.
  const ownProjects = projects.filter((p) => !p.linked);
  // Same for a session the door REUSED (open twin of the same goal + scope):
  // cancelling it on compensation or revert would close someone's live work.
  const ownSessions = sessions.filter((s) => !s.linked);
  return {
    sessionIds: unique(ownSessions.map((s) => s.sessionId)),
    projectIds: unique(ownProjects.map((p) => p.projectId)),
    linkIds: unique([
      ...links
        .filter((l) => !l.preExisting && l.linkId)
        .map((l) => l.linkId as string),
      // Goal → goal edges the run wrote for its goals.
      ...tracks.flatMap((t) => t.blockerLinkIds ?? []),
      // Step → decision / goal edges.
      ...crossLinks
        .filter((l) => !l.preExisting && l.linkId)
        .map((l) => l.linkId as string),
    ]),
    ...(ownTracks.length > 0
      ? { trackIds: unique(ownTracks.map((t) => t.trackId)) }
      : {}),
    projectSubjectIds: Object.fromEntries(
      ownProjects.flatMap((p) =>
        p.subjectEntityId ? [[p.projectId, p.subjectEntityId]] : []
      )
    ),
    // Plan documents are standalone rows (not entity bodies): revert deletes
    // them through the governed document door, exactly like a document-create
    // proposal's own `documentIds`.
    documentIds: unique(documents.map((d) => d.documentId)),
  };
}

/** `keys`: each op's key ({@link runKeys}); absent on a result built by hand. */
function buildByOp(
  result: RecordSource,
  keys?: readonly string[]
): Record<string, MaterializedOpRecord> {
  const byOp: Record<string, MaterializedOpRecord> = {};
  // A ref-less entity is keyed by the CANONICAL positional ref — `opRef(n)` is
  // the Nth create_entity op, the id space dispositions and the scanner use —
  // never by its index among ALL ops (a rule op before it would shift it).
  //
  // Read from `keys`, the ONE derivation the receipt uses too. LIMIT of a
  // result with no `operations`: its ordinal counts entity RESULTS, so a
  // ref-less entity after a skipped one is keyed one too low.
  const entityKeyByIndex = new Map<number, string>();
  let entityOrdinal = 0;
  for (const e of [...result.entities].sort((a, b) => a.opIndex - b.opIndex)) {
    const key = keys?.[e.opIndex] ?? e.ref ?? opRef(entityOrdinal);
    entityOrdinal++;
    entityKeyByIndex.set(e.opIndex, key);
    byOp[key] = {
      op: "create_entity",
      entityId: e.entityId,
      linked: e.linked && !e.linkedByRetry,
    };
  }
  for (const f of result.facets ?? []) {
    const key = f.ref ?? entityKeyByIndex.get(f.opIndex);
    const entry = key ? byOp[key] : undefined;
    if (entry) entry.facetIds = unique([...(entry.facetIds ?? []), f.facetId]);
  }
  for (const r of result.relations) {
    if (!r.requested) continue;
    byOp[relationOpKey(r.requested)] = {
      op: "create_relation",
      ...(r.relationId ? { relationId: r.relationId } : {}),
      ...(r.preExisting ? { preExisting: true } : {}),
    };
  }
  for (const s of result.skills ?? []) {
    byOp[s.ref] = { op: "create_skill", skillId: s.skillId };
  }
  for (const a of result.automations ?? []) {
    byOp[a.ref] = { op: "create_automation", automationId: a.automationId };
  }
  for (const r of result.rules ?? []) {
    byOp[r.ref] = { op: "create_rule", ruleId: r.ruleId };
  }
  for (const p of result.playbooks ?? []) {
    byOp[p.ref] = { op: "create_playbook", playbookId: p.playbookId };
  }
  for (const v of result.views ?? []) {
    byOp[v.ref] = { op: "create_view", viewId: v.viewId };
  }
  for (const w of result.workspaces ?? []) {
    byOp[w.ref] = {
      op: "create_workspace",
      workspaceId: w.workspaceId,
      linked: w.linked,
    };
  }
  for (const k of result.kinds ?? []) {
    byOp[k.ref] = {
      op: "define_kind",
      profileId: k.profileId,
      linked: k.linked,
    };
  }
  for (const l of result.lifecycles ?? []) {
    byOp[l.ref] = {
      op: "declare_lifecycle",
      profileId: l.profileId,
      propertyDefId: l.propertyDefId,
    };
  }
  for (const c of result.cells ?? []) {
    // A cell the door UPDATED was somebody's already: recorded as linked.
    byOp[c.ref] = c.created
      ? { op: "create_cell", cellId: c.cellId }
      : { op: "create_cell", linked: true };
  }
  for (const r of result.renderers ?? []) {
    byOp[r.ref] = { op: "bind_renderer", rendererBindingId: r.bindingId };
  }
  for (const u of result.updates ?? []) {
    byOp[u.ref] =
      u.op === "update_entity"
        ? {
            op: u.op,
            entityId: u.targetId,
            ...(u.documentEdit ? { documentEdit: u.documentEdit } : {}),
          }
        : {
            op: u.op,
            update: {
              kind: UPDATE_OP_ROW_KIND[u.op],
              id: u.targetId,
              before: u.before,
              after: u.after,
            },
          };
  }
  for (const p of result.projects ?? []) {
    byOp[p.ref] = {
      op: "create_project",
      projectId: p.projectId,
      linked: p.linked,
    };
  }
  for (const s of result.sessions ?? []) {
    byOp[s.ref] = {
      op: "create_session",
      sessionId: s.sessionId,
      ...(s.linked ? { linked: true } : {}),
    };
  }
  for (const d of result.documents ?? []) {
    byOp[d.ref] = { op: "create_document", documentId: d.documentId };
  }
  for (const t of result.tracks ?? []) {
    byOp[t.ref] = {
      op: "create_track",
      trackId: t.trackId,
      ...(t.linked ? { linked: true } : {}),
    };
  }
  for (const l of result.crossLinks ?? []) {
    byOp[linkOpKey({ requested: l.requested, type: "blocked_by" })] = {
      op: "create_link",
      ...(l.linkId ? { linkId: l.linkId } : {}),
      ...(l.preExisting ? { preExisting: true } : {}),
    };
  }
  // A re-plan's step update: the step it changed (the change itself is put
  // back by a failed plan's compensation, not by a later revert).
  for (const u of result.sessionUpdates ?? []) {
    byOp[u.ref] = { op: "update_session", sessionId: u.sessionId };
  }
  // An edge has no ref of its own — keyed by what it asked for, like a relation.
  for (const l of result.links ?? []) {
    byOp[linkOpKey(l)] = {
      op: "create_link",
      ...(l.linkId ? { linkId: l.linkId } : {}),
      ...(l.preExisting ? { preExisting: true } : {}),
    };
  }
  return byOp;
}

/**
 * A retry links what the first attempt created, so its entry says `linked`.
 * The first attempt's "created" stands — otherwise the row reads as never ours.
 */
function mergeOpRecord(
  older: MaterializedOpRecord | undefined,
  newer: MaterializedOpRecord
): MaterializedOpRecord {
  if (!older) return newer;
  // The op was reverted and has run again (re-approve after reopen): the old
  // entry names rows that are gone — the new run's entry is the record.
  if (older.revertedAt) return newer;
  // A relation the first attempt created keeps its id and ownership.
  if (older.relationId) return older;
  const facetIds = unique([
    ...(older.facetIds ?? []),
    ...(newer.facetIds ?? []),
  ]);
  // A re-applied update keeps the FIRST write's `before` (the value to restore).
  const update =
    older.update && newer.update
      ? {
          ...newer.update,
          before: { ...newer.update.before, ...older.update.before },
        }
      : (newer.update ?? older.update);
  return {
    ...older,
    ...newer,
    ...(older.linked === false ? { linked: false } : {}),
    ...(facetIds.length > 0 ? { facetIds } : {}),
    ...(update ? { update } : {}),
  };
}

/** Fold two diffs of the SAME entity: the OLDER prior value wins, the newer written value wins. */
function mergeDiff(
  older: EntityPropertyDiff,
  newer: EntityPropertyDiff
): EntityPropertyDiff {
  const before = { ...older.before };
  const after = { ...older.after };
  const absentBefore = new Set(older.absentBefore);
  const absentAfter = new Set(older.absentAfter ?? []);
  const olderTouched = (key: string) =>
    key in older.after || absentAfter.has(key);
  for (const [key, value] of Object.entries(newer.after)) {
    if (!olderTouched(key)) {
      if (newer.absentBefore.includes(key)) absentBefore.add(key);
      else before[key] = newer.before[key];
    }
    absentAfter.delete(key);
    after[key] = value;
  }
  // A key the newer write REMOVED: the older prior value still wins.
  for (const key of newer.absentAfter ?? []) {
    if (!olderTouched(key)) before[key] = newer.before[key];
    delete after[key];
    if (absentBefore.has(key)) {
      // Absent before the first write and absent now: nothing to restore.
      absentBefore.delete(key);
      delete before[key];
      absentAfter.delete(key);
    } else {
      absentAfter.add(key);
    }
  }
  const fieldsBefore = {
    ...(newer.fields?.before ?? {}),
    ...(older.fields?.before ?? {}),
  };
  const fieldsAfter = {
    ...(older.fields?.after ?? {}),
    ...(newer.fields?.after ?? {}),
  };
  // The body link: the first write's BEFORE, the last write's AFTER.
  const olderBody = entityBodyChange(older);
  const newerBody = entityBodyChange(newer);
  const body =
    olderBody && newerBody
      ? { before: olderBody.before, after: newerBody.after }
      : (olderBody ?? newerBody);
  return {
    entityId: older.entityId,
    before,
    after,
    absentBefore: [...absentBefore],
    ...(absentAfter.size > 0 ? { absentAfter: [...absentAfter] } : {}),
    ...(Object.keys(fieldsAfter).length > 0
      ? { fields: { before: fieldsBefore, after: fieldsAfter } }
      : {}),
    ...entityBodyFields(body),
  };
}

const ID_FIELDS = [
  "entityIds",
  "relationIds",
  "documentIds",
  "facetIds",
  "skillIds",
  "automationIds",
  "ruleIds",
  "playbookIds",
  "viewIds",
  "cellIds",
  "rendererBindingIds",
  "entityDocumentIds",
  "sessionIds",
  "projectIds",
  "linkIds",
  "trackIds",
] as const satisfies ReadonlyArray<keyof CompleteMaterializedRecord>;

/**
 * The newest run's receipt, except that an op an earlier attempt LANDED stays
 * `landed` while its row is still there, however the retry ended it: linked it,
 * left it out, or never reached it. "Still there" is read from the older
 * record: its own `byOp` row, not reverted alone (`revertedAt`) nor with the
 * whole proposal (an undo takes the id out of the record's lists). A run that
 * stopped while the request stayed undecided kept its receipt and no rows
 * (`stampStoppedReceipt`): then the older receipt says it.
 */
function mergeReceipt(
  older: CompleteMaterializedRecord | null | undefined,
  newer: MaterializedReceiptEntry[]
): MaterializedReceiptEntry[] {
  if (!older) return newer;
  const live = new Set<string>([
    ...ID_FIELDS.flatMap((field) => older[field] ?? []),
    ...(older.workspaceIds ?? []),
    ...(older.profileIds ?? []),
    ...(older.propertyDiffs ?? []).map((d) => d.entityId),
    ...(older.rowPatches ?? []).map((p) => p.id),
  ]);
  const landedBefore = new Set(
    (older.receipt ?? []).flatMap((e) =>
      e.state === "landed" && !older.byOp?.[e.key] ? [e.key] : []
    )
  );
  for (const [key, row] of Object.entries(older.byOp ?? {})) {
    if (row.revertedAt || row.linked || row.preExisting) continue;
    // Nothing undoes a declared lifecycle, so no list names one.
    if (
      row.op === "declare_lifecycle" ||
      opRowIds(row).some((id) => live.has(id))
    ) {
      landedBefore.add(key);
    }
  }
  return newer.map((entry) =>
    entry.state !== "landed" && landedBefore.has(entry.key)
      ? {
          key: entry.key,
          opIndex: entry.opIndex,
          op: entry.op,
          state: "landed" as const,
        }
      : entry
  );
}

/** The ids of the row an op made or changed. */
function opRowIds(row: MaterializedOpRecord): string[] {
  return [
    row.entityId,
    row.relationId,
    row.linkId,
    row.skillId,
    row.automationId,
    row.ruleId,
    row.playbookId,
    row.workspaceId,
    row.profileId,
    row.propertyDefId,
    row.viewId,
    row.cellId,
    row.rendererBindingId,
    row.sessionId,
    row.projectId,
    row.documentId,
    row.trackId,
    row.update?.id,
  ].filter((id): id is string => typeof id === "string");
}

/** Union two records. Keeps any fields a record carries that this module does not own (e.g. `merge`). */
export function mergeMaterializedRecords(
  older: CompleteMaterializedRecord | null | undefined,
  newer: CompleteMaterializedRecord
): CompleteMaterializedRecord {
  const merged: CompleteMaterializedRecord = { ...(older ?? {}), ...newer };
  for (const field of ID_FIELDS) {
    const ids = unique([...(older?.[field] ?? []), ...(newer[field] ?? [])]);
    if (ids.length > 0 || older?.[field] || newer[field]) merged[field] = ids;
  }
  const diffs = new Map<string, EntityPropertyDiff>();
  for (const diff of [
    ...(older?.propertyDiffs ?? []),
    ...(newer.propertyDiffs ?? []),
  ]) {
    const target = diffTargetKey(diff);
    const prior = diffs.get(target);
    diffs.set(target, prior ? mergeDiff(prior, diff) : diff);
  }
  merged.propertyDiffs = [...diffs.values()];
  if (older?.rowPatches || newer.rowPatches) {
    // One entry per row: the OLDER `before` wins (the value to restore), the
    // NEWER `after` wins (what the row holds now).
    const patches = new Map<string, RowPatchRecord>();
    for (const patch of [
      ...(older?.rowPatches ?? []),
      ...(newer.rowPatches ?? []),
    ]) {
      const key = `${patch.kind}:${patch.id}`;
      const prior = patches.get(key);
      patches.set(
        key,
        prior
          ? {
              ...patch,
              before: { ...patch.before, ...prior.before },
              after: { ...prior.after, ...patch.after },
            }
          : patch
      );
    }
    merged.rowPatches = [...patches.values()];
  }
  if (older?.documentEdits || newer.documentEdits) {
    // The same write stamped twice (a re-stamp) is one edit.
    const edits = new Map<string, DocumentEditRecord>();
    for (const edit of [
      ...(older?.documentEdits ?? []),
      ...(newer.documentEdits ?? []),
    ]) {
      edits.set(JSON.stringify(edit), edit);
    }
    merged.documentEdits = [...edits.values()];
  }
  if (older?.byOp || newer.byOp) {
    const byOp = { ...(older?.byOp ?? {}) };
    for (const [key, entry] of Object.entries(newer.byOp ?? {})) {
      byOp[key] = mergeOpRecord(byOp[key], entry);
    }
    merged.byOp = byOp;
  }
  if (newer.receipt) merged.receipt = mergeReceipt(older, newer.receipt);
  merged.stampedAt = newer.stampedAt ?? older?.stampedAt;
  // How the LATEST run ended is the newer stamp's to say: a retry that
  // completed must not keep reading "1 could not be filed".
  // A newer stopped run says it whole: a field it does not carry (no member
  // failed this time) does not keep the older run's.
  for (const field of STOPPED_RUN_FIELDS) {
    if (newer.opCount === undefined || newer[field] === undefined) {
      delete merged[field];
    }
  }
  return merged;
}

type LooseOp = { op: string } & Record<string, unknown>;

function opTitle(op: LooseOp): string | undefined {
  for (const field of ["title", "name", "goal"] as const) {
    const v = op[field];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
  }
  return undefined;
}

/**
 * Every op's `byOp` key, the way `buildByOp` keys a result: a create_entity
 * by its ref or `opRef(n)` (n = its ordinal among ALL create_entity ops, those
 * with a ref counted), a relation or a link by the edge it asked for, anything
 * else by its ref.
 */
function opKeys(operations: readonly LooseOp[]): string[] {
  let entityOrdinal = 0;
  return operations.map((op, index) => {
    const ref = typeof op.ref === "string" && op.ref ? op.ref : undefined;
    if (op.op === "create_entity") {
      const positional = opRef(entityOrdinal++);
      return ref ?? positional;
    }
    if (op.op === "create_link") {
      const crossKind =
        op.toEntityRef || op.toEntityId || op.toTrackRef || op.toTrackId;
      return linkOpKey({
        requested: {
          from: String(op.fromRef || op.fromSessionId || ""),
          to: String(crossKind || op.toRef || op.toSessionId || ""),
        },
        // A step's wait on a decision or a goal is always `blocked_by`.
        type: crossKind ? "blocked_by" : String(op.type ?? ""),
      });
    }
    if (op.op === "create_relation") {
      return relationOpKey({
        sourceRef: String(op.sourceRef ?? ""),
        targetRef: String(op.targetRef ?? ""),
        type: String(op.type ?? ""),
      });
    }
    return ref ?? `$${op.op}${index}`;
  });
}

/** The plan as it was filed, when the reviewer's per-item choices dropped ops from it. */
export interface ReviewedPlan {
  operations: readonly { op: string }[];
  /** For each op the run was given, its index in `operations`. */
  keptIndexes: readonly number[];
}

/**
 * The key of each op a run was given. The PLAN is canonical: a run given only
 * the ops a reviewer kept keys them as the whole plan does, so a dropped op
 * never lends its key to a kept one. `byOp`, the stopped-run lists and the
 * receipt all take their keys from here.
 */
function runKeys(
  operations: readonly LooseOp[],
  reviewed?: ReviewedPlan
): string[] {
  if (!reviewed) return opKeys(operations);
  const plan = opKeys(reviewed.operations as unknown as LooseOp[]);
  return reviewed.keptIndexes.map((at) => plan[at]!);
}

/**
 * How each op of a run ended, by its index: its row was made (`landed`) or
 * matched one that existed (`linked`), or it was left out with a reason. An op
 * in none of them did not run. The ONE reading: a stopped run's `notRun` /
 * `skipped` and every run's receipt both come from it.
 */
function settleOps(
  operations: readonly LooseOp[],
  result: RecordSource
): {
  landed: Set<number>;
  linked: Set<number>;
  skippedAt: Map<number, string>;
  /** A landed op's parts that did not apply (a role, a stage move). */
  partsAt: Map<number, string[]>;
} {
  const landed = new Set<number>();
  const linked = new Set<number>();
  const skippedAt = new Map<number, string>();
  const partsAt = new Map<number, string[]>();
  const settle = (
    rows: ReadonlyArray<{ opIndex: number }> | undefined,
    matched = false
  ) => {
    for (const row of rows ?? []) {
      (matched ? linked : landed).add(row.opIndex);
    }
  };
  const settleMatched = (
    rows: ReadonlyArray<{ opIndex: number; linked?: boolean }> | undefined
  ) => {
    settle(rows?.filter((r) => !r.linked));
    settle(
      rows?.filter((r) => r.linked),
      true
    );
  };

  settleMatched(
    result.entities.map((e) => ({
      opIndex: e.opIndex,
      // A retry's link to a row this proposal made is its own creation.
      linked: e.linked && !e.linkedByRetry,
    }))
  );
  settleMatched(result.workspaces);
  settleMatched(result.kinds);
  settleMatched(result.projects);
  settleMatched(result.sessions);
  settleMatched(result.tracks);
  settleMatched(
    result.cells?.map((c) => ({ opIndex: c.opIndex, linked: !c.created }))
  );
  // A `create_session` op declares edges too: only a link op ends as its edge.
  settleMatched(
    [...(result.links ?? []), ...(result.crossLinks ?? [])]
      .filter((l) => operations[l.opIndex]?.op === "create_link")
      .map((l) => ({ opIndex: l.opIndex, linked: l.preExisting === true }))
  );
  settle(result.lifecycles);
  settle(result.skills);
  settle(result.automations);
  settle(result.rules);
  settle(result.playbooks);
  settle(result.views);
  settle(result.renderers);
  settle(result.updates);
  settle(result.documents);
  settle(result.sessionUpdates);
  for (const r of result.linkRemovals ?? []) {
    if (r.removed) landed.add(r.opIndex);
    else skippedAt.set(r.opIndex, "There was no such link to remove.");
  }

  // Edges this proposal made: a repeat that finds one is not someone else's.
  const ownEdges = new Set(
    result.relations.flatMap((r) =>
      r.requested && !r.preExisting ? [relationOpKey(r.requested)] : []
    )
  );
  const keys = opKeys(operations);
  for (const note of result.opNotes ?? []) {
    const at = note.opIndex;
    // The op's own row wins (an entity whose facet did not attach landed),
    // and what of it did not apply is said, never dropped.
    if (landed.has(at) || linked.has(at)) {
      if (note.outcome === "skipped" || note.outcome === "failed") {
        partsAt.set(at, [
          ...(partsAt.get(at) ?? []),
          redactForStorage(
            note.reason ?? "Part of it was left out.",
            SKIPPED_REASON_MAX
          ),
        ]);
      }
      continue;
    }
    if (note.outcome === "created") landed.add(at);
    else if (note.outcome === "linked") {
      (ownEdges.has(keys[at]!) ? landed : linked).add(at);
    } else {
      skippedAt.set(
        at,
        redactForStorage(note.reason ?? "It was left out.", SKIPPED_REASON_MAX)
      );
    }
  }
  return { landed, linked, skippedAt, partsAt };
}

/**
 * One entry per op of the plan, in plan order. With `reviewed`, the ops the
 * reviewer dropped before the run are on it as `skipped`; they have no `byOp`
 * row. `unrun` says why an unsettled op did not run.
 */
function buildReceipt(
  operations: readonly LooseOp[],
  result: RecordSource,
  reviewed?: ReviewedPlan,
  unrun?: ReadonlyMap<number, { reason: string; failed?: true }>
): MaterializedReceiptEntry[] {
  const { landed, linked, skippedAt, partsAt } = settleOps(operations, result);
  const keys = runKeys(operations, reviewed);
  const ran = operations.map((op, opIndex): MaterializedReceiptEntry => {
    const base = { key: keys[opIndex]!, opIndex, op: op.op };
    const parts = partsAt.get(opIndex);
    const notApplied = parts?.length ? { notApplied: parts } : {};
    if (landed.has(opIndex)) return { ...base, state: "landed", ...notApplied };
    if (linked.has(opIndex)) return { ...base, state: "linked", ...notApplied };
    const skipped = skippedAt.get(opIndex);
    if (skipped !== undefined) {
      return { ...base, state: "skipped", reason: skipped };
    }
    return {
      ...base,
      state: "not_run",
      ...(unrun?.get(opIndex) ?? {
        reason: "It was not applied, and the run recorded no reason.",
      }),
    };
  });
  if (!reviewed) return ran;
  const ranAt = new Map(ran.map((e) => [reviewed.keptIndexes[e.opIndex], e]));
  const planKeys = opKeys(reviewed.operations as unknown as LooseOp[]);
  return reviewed.operations.map((op, opIndex) => {
    const entry = ranAt.get(opIndex);
    return entry
      ? { ...entry, opIndex }
      : {
          key: planKeys[opIndex]!,
          opIndex,
          op: op.op,
          state: "skipped" as const,
          reason: "Left out in the review.",
        };
  });
}

/**
 * The record of a run that STOPPED part-way: what landed (the same shape
 * {@link buildMaterializedRecord} stamps for a complete run), the op that
 * threw, the ops it never reached, and the ops it left out on the way.
 *
 * What landed is read by {@link settleOps}, the same reading a complete run's
 * receipt uses.
 */
export function buildStoppedRunRecord(
  partial: PartialMaterialization,
  failure: { reason: string; errorClass: string },
  /**
   * How one failed member's error reads (sentence, class, fix inputs), for a
   * capture that applied what it could. Absent: each reads as `failure`.
   */
  classifyMember?: (err: unknown) => MemberFailureReading,
  reviewed?: ReviewedPlan
): CompleteMaterializedRecord {
  const operations = partial.operations as unknown as LooseOp[];
  const { result } = partial;
  const keys = runKeys(operations, reviewed);
  const ref = (index: number): MaterializedOpRef => {
    const op = operations[index]!;
    const title = opTitle(op);
    return {
      key: keys[index]!,
      opIndex: index,
      op: op.op,
      ...(title ? { title } : {}),
    };
  };

  const { landed, linked, skippedAt } = settleOps(operations, result);
  // Its row is there, made or matched: neither left out nor still to do.
  const settled = (i: number): boolean =>
    landed.has(i) || linked.has(i) || skippedAt.has(i);

  const failedAt =
    partial.failedOpIndex >= 0 &&
    partial.failedOpIndex < operations.length &&
    !settled(partial.failedOpIndex)
      ? partial.failedOpIndex
      : undefined;
  // A capture that applied what it could: every member that failed, and
  // every op that waits on one. Neither is "not run".
  const failedMembers = (partial.memberFailures ?? []).filter(
    (m) =>
      m.opIndex >= 0 && m.opIndex < operations.length && !settled(m.opIndex)
  );
  const failedSet = new Set(failedMembers.map((m) => m.opIndex));
  const waiting: MaterializedWaitingOp[] = (partial.waiting ?? [])
    .filter((w) => w.opIndex >= 0 && w.opIndex < operations.length)
    .map((w) => ({ ...ref(w.opIndex), on: w.on.map((at) => keys[at]!) }));
  const waitingSet = new Set(waiting.map((w) => w.opIndex));
  const notRun: MaterializedOpRef[] = [];
  operations.forEach((_, i) => {
    if (
      !settled(i) &&
      i !== failedAt &&
      !failedSet.has(i) &&
      !waitingSet.has(i)
    ) {
      notRun.push(ref(i));
    }
  });
  const failedOps: MaterializedFailedOp[] = failedMembers.map((m) => {
    const own: MemberFailureReading = classifyMember
      ? classifyMember(m.error)
      : { ...failure };
    // The first one IS the request's failure: its sentence and class are the
    // ones the row stores (`rejectionReason`, `data.failure`).
    const reading = m.opIndex === failedAt ? { ...own, ...failure } : own;
    return {
      ...ref(m.opIndex),
      reason: reading.reason,
      errorClass: reading.errorClass,
      ...(reading.kindMissing ? { kindMissing: reading.kindMissing } : {}),
      ...(reading.providerRef ? { providerRef: reading.providerRef } : {}),
    };
  });

  const nameOf = (index: number): string => {
    const { key, title } = ref(index);
    return `"${title ?? key}"`;
  };
  // Why each op that neither landed nor was left out did not run.
  const unrun = new Map<number, { reason: string; failed?: true }>();
  for (const op of notRun) {
    unrun.set(op.opIndex, {
      reason:
        failedAt !== undefined
          ? `An earlier step failed: ${nameOf(failedAt)}.`
          : "The run stopped before this step.",
    });
  }
  for (const w of partial.waiting ?? []) {
    unrun.set(w.opIndex, {
      reason: `It waits for ${w.on.map(nameOf).join(" and ")}, which could not be filed.`,
    });
  }
  if (failedAt !== undefined) {
    unrun.set(failedAt, { reason: failure.reason, failed: true });
  }
  for (const f of failedOps) {
    unrun.set(f.opIndex, { reason: f.reason, failed: true });
  }

  return {
    ...buildMaterializedRecord(result, reviewed ? { reviewed } : undefined),
    receipt: buildReceipt(operations, result, reviewed, unrun),
    opCount: operations.length,
    // The op being applied is unknown when the throw came between ops (the
    // index then names one that landed): no failedOp is better than a wrong one.
    ...(failedAt !== undefined
      ? {
          failedOp: {
            ...ref(failedAt),
            reason: failure.reason,
            errorClass: failure.errorClass,
          },
        }
      : {}),
    notRun,
    skipped: [...skippedAt.entries()]
      .sort(([a], [b]) => a - b)
      .map(([i, reason]) => ({ ...ref(i), reason })),
    ...(failedOps.length > 0 ? { failedOps } : {}),
    ...(waiting.length > 0 ? { waiting } : {}),
  };
}

/**
 * The record of a connected PLAN that failed: the row's own record with the
 * receipt, and no rows, because every step that had applied was rolled back.
 * The step that failed says why; the others name it. A row compensation could
 * NOT take back is still live, so its op reads `landed`, with that reason; one
 * an earlier attempt left live keeps reading `landed` (`mergeReceipt`).
 */
export function failedPlanRecord(
  err: CompositePlanApplyError,
  operations: readonly { op: string }[],
  older: unknown
): CompleteMaterializedRecord {
  const ops = operations as unknown as LooseOp[];
  const keys = opKeys(ops);
  const run = readFailedPlanRun(err);
  const stayed = new Set(err.compensation.notCompensated.map((r) => r.id));
  const byOp = run && stayed.size > 0 ? buildByOp(run.applied, keys) : {};
  // A dropped edge has no `byOp` row: its op is found by the id it is named by.
  const edgesStillGone = new Set(
    (run?.applied.linkRemovals ?? []).flatMap((r) =>
      r.removed && stayed.has(linkRemovalId(r)) ? [r.opIndex] : []
    )
  );
  const failedAt = err.steps[0]?.opIndex ?? -1;
  const failedOp = ops[failedAt];
  const others = failedOp
    ? `The plan applies as a whole, and "${opTitle(failedOp) ?? keys[failedAt]}" failed.`
    : "The plan applies as a whole, and a step of it failed.";
  const before =
    older && typeof older === "object"
      ? (older as CompleteMaterializedRecord)
      : undefined;
  const receipt = ops.map((op, opIndex): MaterializedReceiptEntry => {
    const base = { key: keys[opIndex]!, opIndex, op: op.op };
    if (opIndex === failedAt) {
      return {
        ...base,
        state: "not_run",
        reason: run?.shown ?? "This step failed.",
        failed: true,
      };
    }
    const row = byOp[base.key];
    if (
      edgesStillGone.has(opIndex) ||
      (row && opRowIds(row).some((id) => stayed.has(id)))
    ) {
      return {
        ...base,
        state: "landed",
        reason: "The plan failed, and this could not be rolled back.",
      };
    }
    return { ...base, state: "not_run", reason: others };
  });
  return { ...before, receipt: mergeReceipt(before, receipt) };
}

/**
 * Keep the receipt of a graph that stopped while its request stays UNDECIDED:
 * an import or a rebuild whose op threw, a same-name twin the reviewer must
 * answer. The door re-throws and the status does not move.
 *
 * ONLY the receipt, not the stopped-run record: `opCount` / `byOp` would make
 * the next approval resume by id (`resumeStoppedOperations`), where these
 * graphs resume by idempotency key, which is also what tells a file's sibling
 * from a twin. Written into the row in place: a revision made while it ran is
 * kept. Best-effort: it never replaces the error the caller is about to throw.
 */
export async function stampStoppedReceipt(args: {
  proposalId: string;
  err: unknown;
  older: unknown;
  reviewed?: ReviewedPlan;
  database?: Pick<typeof db, "update">;
}): Promise<void> {
  try {
    const meta = classifyThrownFailure(args.err);
    const receipt = stoppedRunRecordOf(
      args.err,
      meta,
      safeFailureSentence(args.err, meta),
      args.older,
      args.reviewed
    )?.receipt;
    if (!receipt) return;
    await (args.database ?? db)
      .update(proposals)
      .set({
        data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('materialized', COALESCE(${proposals.data} -> 'materialized', '{}'::jsonb) || jsonb_build_object('receipt', ${JSON.stringify(receipt)}::jsonb))`,
      })
      // Like the other failure writers: a concurrent approval that won keeps
      // its own receipt.
      .where(
        and(
          eq(proposals.id, args.proposalId),
          ne(proposals.status, ProposalStatus.APPROVED)
        )
      );
  } catch (stampErr) {
    logger.warn(
      { err: stampErr, proposalId: args.proposalId },
      "a stopped graph's receipt was not stored (the approval's own error is unchanged)"
    );
  }
}

/** One failed member's error, as its record entry carries it. */
export interface MemberFailureReading {
  /** The SAFE, classified sentence. */
  reason: string;
  errorClass: string;
  kindMissing?: KindMissingDetail;
  providerRef?: string;
}

/**
 * The ops to apply when a request whose capture applied part of itself is
 * approved again: the same ops, in the same order, with every member that
 * LANDED turned into a link to the record it made (`existingEntityId`). So a
 * second apply files only what failed and what waited, links the rest by the
 * id the record names (never by an idempotency key, which differs between the
 * auto-apply and the approval doors), and creates nothing twice. A member
 * whose row was undone since (`revertedAt`) is filed again.
 *
 * Unchanged when the record names no stopped run (`opCount`).
 */
export function resumeStoppedOperations<T extends { op: string }>(
  operations: readonly T[],
  record: unknown
): T[] {
  const r =
    record && typeof record === "object"
      ? (record as CompleteMaterializedRecord)
      : undefined;
  if (!r || typeof r.opCount !== "number" || !r.byOp) return [...operations];
  const keys = opKeys(operations as unknown as LooseOp[]);
  return operations.map((op, i) => {
    if (op.op !== "create_entity") return op;
    if ((op as { existingEntityId?: unknown }).existingEntityId) return op;
    const entry = r.byOp?.[keys[i]!];
    if (!entry || entry.revertedAt || typeof entry.entityId !== "string") {
      return op;
    }
    return { ...op, existingEntityId: entry.entityId };
  });
}

const SKIPPED_REASON_MAX = 300;

/**
 * The stopped-run record a thrown materialization carries, merged over the
 * row's own record — or undefined when the throw carried no partial result
 * (a refusal before any op, a non-graph door). A failed plan kept no rows: its
 * record is its receipt ({@link failedPlanRecord}).
 */
export function stoppedRunRecordOf(
  err: unknown,
  meta: ProposalFailureMeta,
  sentence: string,
  older: unknown,
  reviewed?: ReviewedPlan
): CompleteMaterializedRecord | undefined {
  const partial = readPartialMaterialization(err);
  if (!partial) {
    const plan =
      err instanceof CompositePlanApplyError
        ? readFailedPlanRun(err)?.applied.operations
        : undefined;
    return plan
      ? failedPlanRecord(err as CompositePlanApplyError, plan, older)
      : undefined;
  }
  const record = buildStoppedRunRecord(
    partial,
    {
      reason: sentence,
      errorClass: meta.errorClass ?? "unknown",
    },
    (memberErr) => {
      const memberMeta = classifyThrownFailure(memberErr);
      return {
        reason: safeFailureSentence(memberErr, memberMeta),
        errorClass: memberMeta.errorClass ?? "unknown",
        ...(memberMeta.kindMissing
          ? { kindMissing: memberMeta.kindMissing }
          : {}),
        ...(memberMeta.providerRef
          ? { providerRef: memberMeta.providerRef }
          : {}),
      };
    },
    reviewed
  );
  return mergeMaterializedRecords(
    older && typeof older === "object"
      ? (older as CompleteMaterializedRecord)
      : undefined,
    {
      ...record,
      stampedAt: new Date().toISOString(),
    }
  );
}

/**
 * Remove what a revert undid from a record, so the record keeps naming only
 * what is still live (the items revert skipped). A later re-approval then
 * merges onto the leftovers, not onto rows that are already gone.
 */
export function subtractFromRecord(
  record: CompleteMaterializedRecord,
  undone: CompleteMaterializedRecord
): CompleteMaterializedRecord {
  const remaining: CompleteMaterializedRecord = { ...record };
  for (const field of ID_FIELDS) {
    if (!record[field]) continue;
    const drop = new Set(undone[field] ?? []);
    remaining[field] = record[field]!.filter((id) => !drop.has(id));
  }
  if (record.rowPatches) {
    const gone = new Set(
      (undone.rowPatches ?? []).map((p) => `${p.kind}:${p.id}`)
    );
    remaining.rowPatches = record.rowPatches.filter(
      (p) => !gone.has(`${p.kind}:${p.id}`)
    );
  }
  const undoneDiffs = new Map(
    (undone.propertyDiffs ?? []).map((d) => [diffTargetKey(d), d])
  );
  remaining.propertyDiffs = (record.propertyDiffs ?? []).flatMap((diff) => {
    const gone = undoneDiffs.get(diffTargetKey(diff));
    if (!gone) return [diff];
    const keys = Object.keys(diff.after).filter((k) => !(k in gone.after));
    const goneAbsentAfter = new Set(gone.absentAfter ?? []);
    const absentAfter = (diff.absentAfter ?? []).filter(
      (k) => !goneAbsentAfter.has(k)
    );
    const fieldKeys = (
      Object.keys(diff.fields?.after ?? {}) as EntityDiffField[]
    ).filter((f) => !(f in (gone.fields?.after ?? {})));
    // The body link stays only when the undo did not take it back.
    const diffBody = entityBodyChange(diff);
    const goneBody = entityBodyChange(gone);
    const body =
      diffBody && !(goneBody && goneBody.after === diffBody.after)
        ? diffBody
        : null;
    if (
      keys.length === 0 &&
      absentAfter.length === 0 &&
      fieldKeys.length === 0 &&
      !body
    )
      return [];
    const beforeKeys = [...keys, ...absentAfter];
    return [
      {
        entityId: diff.entityId,
        ...(diff.facetId ? { facetId: diff.facetId } : {}),
        before: Object.fromEntries(
          beforeKeys
            .filter((k) => k in diff.before)
            .map((k) => [k, diff.before[k]])
        ),
        after: Object.fromEntries(keys.map((k) => [k, diff.after[k]])),
        absentBefore: diff.absentBefore.filter((k) => keys.includes(k)),
        ...(absentAfter.length > 0 ? { absentAfter } : {}),
        ...(fieldKeys.length > 0
          ? {
              fields: {
                before: Object.fromEntries(
                  fieldKeys.map((f) => [f, diff.fields?.before[f] ?? null])
                ),
                after: Object.fromEntries(
                  fieldKeys.map((f) => [f, diff.fields?.after[f] ?? null])
                ),
              },
            }
          : {}),
        ...entityBodyFields(body),
      },
    ];
  });
  return remaining;
}

type StampDatabase = Pick<typeof db, "query" | "update" | "select" | "insert">;

/** A status move that rides the stamp's UPDATE (through the status door). */
export interface StampTransition {
  to: ProposalStatus;
  set?: Omit<ProposalTransitionSet, "data">;
}

/**
 * Merge `record` into `proposals.data.materialized` and write it — the ONE
 * writer every materializer uses. `transition` rides the same UPDATE so a door
 * that moves the status at the same moment (approve) stays a single statement;
 * it goes through the status door (`transitionProposal`), like every status
 * write.
 *
 * `baseData` is the row's data as the caller already holds it (approve loaded
 * the proposal; the capture receipt insert returned its row) — the write merges
 * over it so fields other writers folded in (correlationId, requestedEventId,
 * idempotencyKey) survive. Without it the row is read first (the import door
 * holds only an id).
 */
export async function stampMaterialized(args: {
  proposalId: string;
  record: CompleteMaterializedRecord;
  database?: StampDatabase;
  baseData?: Record<string, unknown> | null;
  dataPatch?: Record<string, unknown>;
  transition?: StampTransition;
  /**
   * What commits with the record's UPDATE or not at all: a fact this record is
   * the write of. The two then share one transaction of the pod db, so a caller
   * naming its own `database` runs its own.
   */
  alsoInTransaction?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
  ) => Promise<void>;
}): Promise<CompleteMaterializedRecord> {
  const database = args.database ?? db;
  const currentData = (args.baseData ??
    ((
      await database.query.proposals.findFirst({
        where: eq(proposals.id, args.proposalId),
        columns: { data: true },
      })
    )?.data as Record<string, unknown> | undefined) ??
    {}) as Record<string, unknown>;
  const merged = mergeMaterializedRecords(
    currentData.materialized as CompleteMaterializedRecord | undefined,
    { ...args.record, stampedAt: new Date().toISOString() }
  );
  const nextData: Record<string, unknown> = {
    ...currentData,
    ...(args.dataPatch ?? {}),
    materialized: merged,
  };
  const write = async (on: StampDatabase) => {
    if (args.transition) {
      await transitionProposal(on, {
        to: args.transition.to,
        set: { ...(args.transition.set ?? {}), data: nextData },
        where: eq(proposals.id, args.proposalId),
      });
    } else {
      await on
        .update(proposals)
        .set({ data: nextData })
        .where(eq(proposals.id, args.proposalId));
    }
  };
  const alsoInTransaction = args.alsoInTransaction;
  if (alsoInTransaction) {
    await db.transaction(async (tx) => {
      await write(tx);
      await alsoInTransaction(tx);
    });
  } else {
    await write(database);
  }

  const sourceDocumentIds = readSourceDocumentIds(nextData.sourceDocumentIds);
  if (sourceDocumentIds.length > 0 && (merged.entityIds ?? []).length > 0) {
    try {
      // The receipt's owner (`subject_user_id`, the effective user every door
      // stamps) is who the documents must belong to. No owner links nothing.
      const receipt = await database.query.proposals.findFirst({
        where: eq(proposals.id, args.proposalId),
        columns: { subjectUserId: true },
      });
      if (!receipt?.subjectUserId) {
        logger.warn(
          { proposalId: args.proposalId },
          "stampMaterialized: receipt has no owner (subject_user_id) — source documents not linked"
        );
      } else {
        await writeProducedEdges({
          database,
          proposalId: args.proposalId,
          userId: receipt.subjectUserId,
          sourceDocumentIds,
          entityIds: merged.entityIds ?? [],
        });
      }
    } catch (err) {
      // The record above is committed and is what revert reads; a lineage
      // edge failing must not read as the materialization failing. Loud, and
      // the next stamp of the same receipt retries (the write is idempotent).
      logger.error(
        { err, proposalId: args.proposalId },
        "stampMaterialized: capture→entity `produced` edges NOT written — entities will not show what they were made from"
      );
    }
  }
  return merged;
}

/** The entity slice an update diff is computed from — read around the write. */
export async function readEntityUndoSnapshot(
  database: Pick<typeof db, "query">,
  entityId: string
): Promise<EntityUndoSnapshot | null> {
  const row = await database.query.entities.findFirst({
    where: eq(entities.id, entityId),
    // `documentId` too: a body attach/replace is undoable (B9g).
    columns: {
      title: true,
      preview: true,
      properties: true,
      documentId: true,
      // A pod-wide record's home: an update that sets it is undoable too.
      homeWorkspaceId: true,
    },
  });
  return row ?? null;
}

/**
 * Stamp what an entity UPDATE changed onto the proposal (or auto-approve
 * receipt) that governed it — the APPLY-time record revert undoes from. The
 * propose-time `previousData` is display only: it can be stale by approval.
 *
 * A write that changed nothing stamps an empty record, so revert answers
 * "nothing to undo" instead of reading as a legacy, never-stamped row.
 */
export async function stampEntityUpdate(args: {
  proposalId: string;
  entityId: string;
  before: EntityUndoSnapshot;
  after: EntityUndoSnapshot;
  database?: StampDatabase;
  baseData?: Record<string, unknown> | null;
  transition?: StampTransition;
}): Promise<CompleteMaterializedRecord> {
  const diff = computeEntityUpdateDiff(args.entityId, args.before, args.after);
  return stampMaterialized({
    proposalId: args.proposalId,
    record: { propertyDiffs: diff ? [diff] : [] },
    ...(args.database ? { database: args.database } : {}),
    ...(args.baseData !== undefined ? { baseData: args.baseData } : {}),
    ...(args.transition ? { transition: args.transition } : {}),
  });
}

/**
 * Stamp what a change to a ROLE's fields changed: the role twin of
 * {@link stampEntityUpdate}, the same record with the role's row named.
 */
export async function stampFacetUpdate(args: {
  proposalId: string;
  entityId: string;
  facetId: string;
  before: unknown;
  after: unknown;
  database?: StampDatabase;
  baseData?: Record<string, unknown> | null;
  transition?: StampTransition;
}): Promise<CompleteMaterializedRecord> {
  const columns = { title: null, preview: null };
  const diff = computeEntityUpdateDiff(
    args.entityId,
    { ...columns, properties: args.before },
    { ...columns, properties: args.after }
  );
  return stampMaterialized({
    proposalId: args.proposalId,
    record: { propertyDiffs: diff ? [{ ...diff, facetId: args.facetId }] : [] },
    ...(args.database ? { database: args.database } : {}),
    ...(args.baseData !== undefined ? { baseData: args.baseData } : {}),
    ...(args.transition ? { transition: args.transition } : {}),
  });
}

/** A session's undoable columns as they are now — read right before the write. */
export async function readSessionUndoSnapshot(
  database: Pick<typeof db, "select">,
  sessionId: string
): Promise<Record<SessionUndoColumn, unknown> | null> {
  const [row] = await database
    .select({
      title: focusSessions.title,
      goal: focusSessions.goal,
      progress: focusSessions.progress,
      projectId: focusSessions.projectId,
      criteria: focusSessions.criteria,
      trackId: focusSessions.trackId,
      trackStage: focusSessions.trackStage,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

/**
 * Stamp what a session UPDATE changed onto the receipt or approved proposal
 * that governed it — the session twin of `stampEntityUpdate`. Call it ONLY for
 * an update `isUndoableSessionPatch` accepts: the stamp is what makes revert
 * offer an Undo, so it must never cover a change the row patch cannot restore.
 *
 * Records the columns whose value changed, before and after; revert restores
 * them only while every one still holds what this write put there. A write
 * that changed nothing stamps an empty list ("nothing to undo"). Best-effort:
 * the write is committed, so a failed stamp is logged and leaves the row
 * unstamped (revert then says it cannot be undone) — it never fails the write.
 */
export async function stampSessionUpdate(args: {
  proposalId: string | undefined;
  sessionId: string;
  before: Record<SessionUndoColumn, unknown> | null;
  after: Partial<Record<SessionUndoColumn, unknown>> | undefined;
  database?: StampDatabase;
  transition?: StampTransition;
}): Promise<void> {
  if (!args.proposalId || !args.before || !args.after) return;
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const column of SESSION_UNDO_COLUMNS) {
    const was = args.before[column] ?? null;
    const now = args.after[column] ?? null;
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    before[column] = was;
    after[column] = now;
  }
  const changed = Object.keys(after).length > 0;
  try {
    await stampMaterialized({
      proposalId: args.proposalId,
      record: {
        rowPatches: changed
          ? [{ kind: "focus_session", id: args.sessionId, before, after }]
          : [],
      },
      ...(args.database ? { database: args.database } : {}),
      ...(args.transition ? { transition: args.transition } : {}),
    });
  } catch (err) {
    logger.error(
      { err, proposalId: args.proposalId, sessionId: args.sessionId },
      "session update: undo record NOT stamped — this change cannot be undone"
    );
  }
}

/**
 * An edge a goal filing wrote (`project --uses--> space`, or the session's own
 * to the goal's project), on the receipt that already holds the session's
 * columns: one Undo takes both back. Best effort,
 * like {@link stampSessionUpdate}: unrecorded, the edge outlives an Undo.
 */
export async function recordFilingLink(
  proposalId: string,
  linkId: string
): Promise<void> {
  try {
    await stampMaterialized({ proposalId, record: { linkIds: [linkId] } });
  } catch (err) {
    logger.error(
      { err, proposalId, linkId },
      "goal filing: an edge it wrote was NOT recorded for its undo"
    );
  }
}

/**
 * Stamp what an AUTO-APPROVED create actually wrote onto its receipt — the
 * create-side twin of `stampEntityUpdate`. The document patch door stamps its
 * receipt's `documentEdit` through it too (the same best-effort contract).
 *
 * The gate (`checkPermissionOrPropose`) mints the `<subject>.create` receipt
 * BEFORE the write, with `targetId = data.id ?? random`. That id is a guess
 * the door is not bound by (`entities.create` writes its own id; a dedup or
 * an existing edge writes nothing), so the ONLY trustworthy record of the
 * created row is the one the door stamps AFTER it wrote. Revert reads exactly
 * this (`planProposalRevert` never falls back to a receipt's `targetId`).
 *
 * Pass the EMPTY record when the write created nothing (it returned a row that
 * already existed): `materialized: {}` is the existing convention for "created
 * nothing", so revert answers "nothing to undo" instead of deleting a row this
 * write never made.
 *
 * Best-effort by the same contract as the update stamp: the write is already
 * committed, so a failed stamp is logged loudly and leaves the receipt
 * unstamped (revert then fails loud) — it never fails the write. No receipt id
 * (a human write, or the receipt insert failed) ⇒ nothing to stamp.
 */
export async function stampAutoApprovedCreate(args: {
  receiptId: string | undefined;
  record: CompleteMaterializedRecord;
  /** The door, for the log line. */
  door: string;
  database?: StampDatabase;
}): Promise<void> {
  if (!args.receiptId) return;
  try {
    await stampMaterialized({
      proposalId: args.receiptId,
      record: args.record,
      ...(args.database ? { database: args.database } : {}),
    });
  } catch (err) {
    logger.error(
      { err, proposalId: args.receiptId, door: args.door },
      "auto-approved create: undo record NOT stamped on the receipt — this write cannot be undone"
    );
  }
}

/** `data.sourceDocumentIds` as written by the capture doors: uuid strings only. */
function readSourceDocumentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return unique(
    value.filter((v): v is string => typeof v === "string" && isUuid(v))
  );
}

/**
 * `document --produced--> entity` for every raw capture and every entity given
 * — THE one writer of that edge. `stampMaterialized` calls it with a receipt's
 * `data.sourceDocumentIds`; a door with no proposal (steady sync) calls it
 * directly.
 *
 * The ids are never trusted as-is: a document links only when it exists, is
 * not deleted, and belongs to `userId` (for a receipt, its
 * `subject_user_id`). Non-uuid ids are dropped. Each edge carries its ENTITY's
 * workspace, so it is visible exactly where the entity is; the document end
 * is owner-floored again when the graph hydrates it.
 *
 * Idempotent on the links unique edge — a re-stamp (retry, reopen) inserts
 * nothing new. Returns how many edges were actually inserted.
 */
export async function writeProducedEdges(args: {
  sourceDocumentIds: readonly string[];
  entityIds: readonly string[];
  userId: string;
  /** The receipt that recorded the write, when there is one. */
  proposalId?: string;
  database?: Pick<typeof db, "select" | "insert">;
}): Promise<{ inserted: number }> {
  const database = args.database ?? db;
  const sourceDocumentIds = readSourceDocumentIds(args.sourceDocumentIds);
  const entityIds = readSourceDocumentIds(args.entityIds);
  if (!args.userId || sourceDocumentIds.length === 0 || entityIds.length === 0)
    return { inserted: 0 };

  const ownedDocuments = await database
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        inArray(documents.id, sourceDocumentIds),
        eq(documents.userId, args.userId),
        isNull(documents.deletedAt)
      )
    );
  if (ownedDocuments.length === 0) return { inserted: 0 };
  const liveEntities = await database
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      sourceDocumentId: drizzleSql<
        string | null
      >`${entities.properties} ->> ${IMPORT_SOURCE_DOCUMENT_PROPERTY}`,
    })
    .from(entities)
    .where(inArray(entities.id, entityIds));
  if (liveEntities.length === 0) return { inserted: 0 };

  // An import names, on each record, the ONE file it was read or drawn from
  // (`importSourceDocumentId`): that file produced it, not every file of the
  // run (a 12-file run gave every record 12 "produced" edges). When the run's
  // records carry it, each links to its own document only and a record that
  // names none gets no document edge. A capture (one text, no such property)
  // links every document to every entity, as before.
  const owned = new Set(ownedDocuments.map((d) => d.id));
  const perRecord = liveEntities.some(
    (e) => e.sourceDocumentId !== null && owned.has(e.sourceDocumentId)
  );
  const pairs = perRecord
    ? liveEntities.flatMap((entity) =>
        entity.sourceDocumentId !== null && owned.has(entity.sourceDocumentId)
          ? [{ doc: { id: entity.sourceDocumentId }, entity }]
          : []
      )
    : ownedDocuments.flatMap((doc) =>
        liveEntities.map((entity) => ({ doc, entity }))
      );
  if (pairs.length === 0) return { inserted: 0 };

  const inserted = await database
    .insert(links)
    .values(
      pairs.map(({ doc, entity }) => ({
        workspaceId: entity.workspaceId,
        fromType: "document" as const,
        fromId: doc.id,
        toType: "entity" as const,
        toId: entity.id,
        linkType: "produced" as const,
        metadata: args.proposalId ? { proposalId: args.proposalId } : {},
      }))
    )
    .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
    .returning({ id: links.id });
  return { inserted: inserted.length };
}

/**
 * Run a materialization under a receipt that was inserted BEFORE it (the
 * receipt id is a foreign key the created rows carry). If materialization
 * throws, the receipt is marked `approval_failed` so it never reads as a
 * success that created nothing. The throw is re-raised.
 *
 * The ONE copy: `capture.execute` and `submit-capture-graph.ts` both import it
 * (the latter's private duplicate was removed 2026-09-13). Why a receipt is
 * marked and never deleted: a partially-materialized graph may already have
 * rows pointing at it, and the FK is ON DELETE SET NULL — deleting it would
 * erase the provenance the linkage exists for.
 */
export async function runMaterializationUnderReceipt<T>(
  receipt:
    | {
        id?: string;
        data?: Record<string, unknown>;
        // Present when the caller passes the receipt ROW (the agent capture
        // door does): who the owner-only fault record names.
        createdBy?: string | null;
        agentUserId?: string | null;
      }
    | undefined,
  run: () => Promise<T>,
  database: Pick<typeof db, "update"> = db
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (receipt?.id) {
      try {
        // A failed row ALWAYS carries a safe `rejectionReason` and a
        // `data.failure.errorClass` — whichever of the three writers made it.
        // This one wrote NEITHER: it stamped `materializationError` (the RAW
        // text, on a field every user-facing door projects verbatim) and left
        // `rejectionReason` null, so a failed receipt rendered with no reason
        // at all on every surface and no class for the AI to explain.
        // `materializationError` is kept for the existing readers; the raw text
        // it holds is now ALSO the redacted `detail`, and the class + safe
        // sentence ride alongside.
        const meta = classifyThrownFailure(err);
        const sentence = safeFailureSentence(err, meta);
        // The cause, in the server log, under the row it failed. The approve
        // door logs its failures with the proposal id
        // (`dispatchProposalApproval`); this path logged nothing (its callers
        // re-throw to their door), so a receipt that failed as "an internal
        // error occurred" left no trace to diagnose (finding 7ca4953f, 16 Nov
        // 2026). Redacted like the approve door's line: a log is shipped. The
        // stack's frames say where it threw.
        logger.warn(
          {
            proposalId: receipt.id,
            errorClass: meta.errorClass,
            err:
              meta.detail ??
              redactForStorage(
                err instanceof Error ? err.message : String(err)
              ),
            stack:
              err instanceof Error && err.stack
                ? redactSecrets(err.stack)
                : undefined,
          },
          "materialization under a receipt failed"
        );
        // What DID land before the throw (a non-plan graph keeps it), in the
        // shape a complete run stamps, plus the op that threw and the ops it
        // never reached. Without it the receipt kept its placeholder
        // `materialized: { entityIds: [] }` and read "nothing was created"
        // while the landed rows carried its id (proposal e8fc00d6).
        // Best-effort: describing what landed must never stop the row from
        // being marked failed.
        let stopped: CompleteMaterializedRecord | undefined;
        try {
          stopped = stoppedRunRecordOf(
            err,
            meta,
            sentence,
            receipt.data?.materialized
          );
        } catch (recordErr) {
          logger.warn(
            { err: recordErr, proposalId: receipt.id },
            "materialization failed and what landed could not be described — the receipt records the failure only"
          );
        }
        // The exact cause for the pod's owner only; the row keeps its id
        // (plan 8032a127 D5, finding 7ca4953f).
        const errorId = await recordProposalFault({
          proposalId: receipt.id,
          err,
          meta,
          userId: receipt.createdBy,
          agentUserId: receipt.agentUserId,
        });
        await transitionProposal(database, {
          to: ProposalStatus.APPROVAL_FAILED,
          set: {
            rejectionReason: sentence,
            data: {
              ...(receipt.data ?? {}),
              // Its reasons are the safe sentence above and `skipped` reasons
              // redacted at build: classified in failure-projection.ts.
              ...(stopped ? { materialized: stopped } : {}),
              // REDACTED at write. This field is projected VERBATIM by every
              // user-facing door (`projectProposalDataForViewer` only reaches
              // inside `data.failure`), so storing the raw message here put the
              // exact text `detail` is redacted from on the approver's screen.
              materializationError: redactForStorage(
                err instanceof Error ? err.message : String(err)
              ),
              failure: failureRecord({ ...meta, errorId }),
            },
          },
          where: eq(proposals.id, receipt.id),
        });
        // An agent's receipt failed with no person in the loop: tell its
        // owner (plan 8032a127 D6). Fire-and-forget; loaded lazily, as it
        // reaches the notification and naming doors.
        const failedId = receipt.id;
        void import("./unseen-approval-failure.js")
          .then((m) =>
            m.notifyUnseenApprovalFailure(failedId, { agentReceipt: true })
          )
          .catch((notifyErr) =>
            logger.warn(
              { err: notifyErr, proposalId: failedId },
              "receipt failure: the owner could not be notified"
            )
          );
      } catch (markErr) {
        logger.error(
          { err: markErr, proposalId: receipt.id },
          "materialization failed and the receipt could not be marked approval_failed — row may overstate what landed"
        );
      }
    }
    throw err;
  }
}
