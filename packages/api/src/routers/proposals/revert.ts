/**
 * Proposal revert planning — pure, DB-free decision of the inverse of an
 * approved proposal (extracted verbatim from proposals.ts, Wave 5
 * router-decomposition). Only `planProposalRevert` is imported outside this
 * module: by the `revert` router procedure and by `proposals-revert.test.ts`
 * (re-exported from the proposals.ts barrel).
 */

import type { MergeMaterializedStamp } from "@synap/database";
import { assertUnmergeable } from "@synap/database";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import type { StoredProposalData } from "@synap-core/types";
import {
  isRequestShapedProposalData,
  isCompositeProposalData,
  isNestedEnvelope,
} from "@synap-core/types/proposals";
import type {
  CompleteMaterializedRecord,
  RowPatchRecord,
} from "../../services/proposals/stamp-materialized.js";
import type { EntityPropertyDiff } from "../../utils/entity-property-diff.js";
import { isUndoableSessionPatch } from "../../services/focus-sessions/session-undo.js";
import {
  documentEditUndoBlocker,
  type DocumentEditRecord,
} from "../../services/document-patch/document-edit-undo.js";
import type { BoardPiecesRecord } from "../../services/whiteboards/undo-own-pending.js";
import { DOCUMENT_PATCH_PROPOSAL_TYPES } from "@synap-core/types/proposals/intent";
import {
  readDeletePack,
  removedByDeletePack,
  type RemovedRecord,
} from "@synap-core/types/proposals/item-pack";
import { readAppliedMove } from "./applied-move.js";

// ---------------------------------------------------------------------------
// Revert planning (pure — no DB, fully unit-testable)
// ---------------------------------------------------------------------------

/**
 * The concrete inverse a `revert` must apply. Either a list of soft-deletes /
 * deletes of the rows the proposal created, or `unsupported` with a loud reason.
 *
 * Effect verbs:
 *   - "delete-creations" → the proposal CREATED rows; the inverse is to delete
 *     them (entities/relations/documents the approval produced).
 *
 * Entity updates reuse "delete-creations" with ONLY `propertyDiffs`: the
 * apply-time before/after the write stamped (`stampEntityUpdate`), restored
 * compare-and-set — nothing is ever deleted for an update.
 *
 *   - "restore-delete" → the proposal DELETED an entity; entity deletes in this
 *     codebase are SOFT deletes (`entities.deletedAt`), so the inverse is to
 *     clear `deletedAt` — the row survives unless it was later hard-purged.
 */
export type ProposalRevertPlan =
  | {
      kind: "delete-creations";
      entityIds: string[];
      relationIds: string[];
      documentIds: string[];
      /** Facets, config rows and merge overwrites — the complete record. */
      facetIds: string[];
      skillIds: string[];
      automationIds: string[];
      ruleIds: string[];
      propertyDiffs: EntityPropertyDiff[];
      /** Draft playbooks / lists a bundle created — optional, like the plan rows. */
      playbookIds?: string[];
      viewIds?: string[];
      /** A playbook's UI: the cells it created and the bindings it wrote. */
      cellIds?: string[];
      rendererBindingIds?: string[];
      /** Config rows a rebuild's `update_*` ops changed — restored, never deleted. */
      rowPatches?: RowPatchRecord[];
      /** Connected plan rows — optional so every older plan literal still types. */
      sessionIds?: string[];
      projectIds?: string[];
      linkIds?: string[];
      projectSubjectIds?: Record<string, string>;
      /**
       * Entity bodies an `update_entity` rewrote: each put back only while
       * the body still holds what the write left (`undoDocumentEdit`).
       */
      documentEdits?: DocumentEditRecord[];
    }
  | { kind: "restore-delete"; entityId: string }
  /** An approved `document/delete`: the document comes back (`restoreDocument`). */
  | { kind: "restore-document"; documentId: string }
  /** Many records one approval removed (`entity/delete_pack`), put back together. */
  | { kind: "restore-records"; records: RemovedRecord[] }
  /**
   * A lifecycle STATUS move (FB1020 B3): its inverse is a NEW move back
   * through the one status door (`moveStatus`, as the person undoing it) —
   * never a column restore, which would skip the door's checks, its event and
   * the automations that listen to it. Compare-and-set: only while the thing
   * still holds `movedTo`.
   */
  | {
      kind: "move-status-back";
      entityId: string;
      role: string | null;
      facetId: string | null;
      /** What the move set — the status Undo expects to find. */
      movedTo: string;
      /** What it was before — the status Undo moves back to. */
      restoreTo: string;
    }
  /**
   * Full entity-merge inverse: reverse signals/relations/links/facets and
   * restore both entities from pre-merge snapshots via `unmergeEntities`.
   */
  | {
      kind: "unmerge";
      winnerId: string;
      loserId: string;
    }
  /**
   * A document patch (decision 6c5e9642): put back each recorded part's text
   * — a section, or the whole body, and the name — ONLY where the document
   * still holds what the edit wrote; every other part is skipped and named.
   * Written through the one content door as a new revision, never a version
   * restore (`undo-document-edit.ts`).
   */
  | { kind: "restore-document-edit"; edit: DocumentEditRecord }
  /**
   * An agent's change to its own pending whiteboard pieces: each put back only
   * while the board still holds what the change left (`undoBoardPieces`).
   */
  | { kind: "restore-board-pieces"; record: BoardPiecesRecord }
  | { kind: "unsupported"; reason: string };

/**
 * Minimal projection of a proposal row the planner needs. Keeps the planner
 * decoupled from drizzle's `$inferSelect` so it can be unit-tested with a
 * plain object.
 */
export interface RevertPlannerInput {
  status: string;
  targetType: string;
  targetId: string;
  proposalType: string;
  data: unknown;
}

/**
 * Decide the inverse of an approved proposal, reading ONLY the proposal's own
 * stored data — no schema change. The created ids come from:
 *   - `data.materialized.{entityIds,relationIds,documentIds}` — the canonical
 *     record the approve flow stamps (REQUIRED for inline-create + composite,
 *     whose ids are minted fresh and are otherwise unrecoverable);
 *   - falling back to `targetId` for the branches whose materialized id is the
 *     proposal target itself (generic `.validated` create where subjectId is the
 *     target; document create where documentId === targetId).
 *
 * Returns `unsupported` (→ fail loud) for an update with no apply-time stamp
 * (legacy rows, non-entity updates) and for anything we cannot positively map
 * to created rows.
 */
export function planProposalRevert(
  proposal: RevertPlannerInput
): ProposalRevertPlan {
  const data =
    proposal.data && typeof proposal.data === "object"
      ? (proposal.data as StoredProposalData)
      : undefined;
  const materialized = data?.materialized;

  // Normalize the change kind. proposalType is a free string ("create",
  // "update", "edit", "delete", "create_branch", …) and request-shaped data
  // carries a `changeType`. Prefer changeType, fall back to proposalType.
  const changeType =
    (data && isRequestShapedProposalData(data) ? data.changeType : undefined) ??
    proposal.proposalType;
  // An auto-approve RECEIPT names its type `<subject>.<action>` (the gate's
  // event key — `permission-check.ts`), a pending proposal the bare verb. The
  // receipt of a create is a create, of a delete a delete: without this the
  // `@reversible` lane's creates all fell to `unsupported` ("Can't be undone")
  // while the lane promised every change comes with Undo.
  const isDottedReceipt = (action: string) =>
    proposal.proposalType === `${proposal.targetType}.${action}`;
  const isCreate =
    proposal.proposalType === "create" ||
    changeType === "create" ||
    isDottedReceipt("create") ||
    isCompositeProposalData(data ?? null);
  const isUpdate =
    !isCreate &&
    (proposal.proposalType === "update" ||
      proposal.proposalType === "edit" ||
      proposal.proposalType === "user_edit" ||
      isDottedReceipt("update") ||
      changeType === "update");
  const isDelete =
    !isCreate &&
    !isUpdate &&
    (proposal.proposalType === "delete" ||
      changeType === "delete" ||
      isDottedReceipt("delete"));
  const isMerge =
    !isCreate &&
    !isUpdate &&
    !isDelete &&
    (proposal.proposalType === "merge" || changeType === "merge");

  // A document patch (a section write, a text edit, a person's suggestion, or
  // their receipts): undone from the text record its write stamped
  // (`documentEdit`, `applyDocumentPatch` / `applyApprovedDocumentPatch`).
  if (isDocumentPatch(proposal) && !isCompositeProposalData(data ?? null)) {
    const blocker = documentEditUndoBlocker(proposal.data);
    if (blocker) return { kind: "unsupported", reason: blocker };
    const edit = (materialized as CompleteMaterializedRecord | undefined)
      ?.documentEdit;
    if (edit && (edit.changes.length > 0 || edit.rename)) {
      return { kind: "restore-document-edit", edit };
    }
    return {
      kind: "unsupported",
      reason: edit
        ? "Revert of this document edit is not supported: it changed nothing, so there is nothing to undo."
        : "Revert of this document edit is not supported: it was applied before undo records were kept, so what it changed was never recorded.",
    };
  }

  // Many records removed at once: exactly the ones the approval recorded.
  if (readDeletePack(proposal.data)) {
    const records = removedByDeletePack(proposal.data);
    return records.length > 0
      ? { kind: "restore-records", records }
      : {
          kind: "unsupported",
          reason:
            "Revert of this removal is not supported: it removed nothing, so there is nothing to undo.",
        };
  }

  // Update/edit: undo reads ONLY the APPLY-time record the write stamped
  // (`stampEntityUpdate` — the `entity/update` executor and the auto-approve
  // receipt in `entities.update`): per key, the value before and the value
  // written. Revert restores a key only while it still holds the written value
  // — a key edited since is kept and named in the result's `skipped`. The
  // propose-time `previousData` is never used: it is for display, and goes
  // stale if the entity changes between propose and approve.
  //
  // A row with no stamp (written before this existed, or a non-entity update)
  // has no before-state, so it stays `unsupported` and the mutation fails loud.
  if (isUpdate) {
    // A session update: the apply site stamps a `focus_session` row patch
    // ONLY when every change is one undo can restore (`session-undo.ts`).
    if (proposal.targetType === "focus_session") {
      const stamped = (materialized as CompleteMaterializedRecord | undefined)
        ?.rowPatches;
      const patches = (stamped ?? []).filter((p) => p.kind === "focus_session");
      if (patches.length > 0) {
        // With it, the edge a goal filing wrote (`recordFilingLink`).
        const linkIds = (materialized as CompleteMaterializedRecord).linkIds;
        return creationsPlanFromRecord({
          rowPatches: patches,
          ...(linkIds?.length ? { linkIds } : {}),
        });
      }
      return {
        kind: "unsupported",
        reason: stamped
          ? "Revert of this session update is not supported: it changed nothing, so there is nothing to undo."
          : "Revert of this session update is not supported: undo restores a session's title, goal, progress, project and goal filing only, and this change also touched something else (or was applied before undo records were kept).",
      };
    }
    if (
      proposal.targetType === "entity" &&
      carriesUnrevertableEntityChange(proposal.data)
    ) {
      return {
        kind: "unsupported",
        reason:
          "Revert of this update is not supported: it changes the entity's kind, scope or linked file, which undo cannot restore.",
      };
    }
    // A role's fields are recorded the same way (`stampFacetUpdate`).
    const diffs =
      proposal.targetType === "entity" || proposal.targetType === "facet"
        ? (materialized as CompleteMaterializedRecord | undefined)
            ?.propertyDiffs
        : undefined;
    if (diffs && diffs.length > 0) {
      // Only the diffs — an update never deletes a row, whatever else a
      // record might name.
      return creationsPlanFromRecord({ propertyDiffs: diffs });
    }
    return {
      kind: "unsupported",
      reason: diffs
        ? "Revert of this update is not supported: it changed nothing, so there is nothing to undo."
        : "Revert of an update/edit proposal is not supported without a before-snapshot (none was recorded when it was applied).",
    };
  }

  // Delete/archive: undoing a delete means RESTORING the target. Entity deletes
  // in this codebase are SOFT deletes (entities.ts sets `deletedAt`, the row
  // survives) — so an entity delete can be reverted by clearing `deletedAt`.
  // Whether the row is STILL restorable (not later hard-purged) is checked at
  // execution time in the `revert` mutation, since that requires a DB read.
  // A document delete is soft too (`document/delete`): `restoreDocument`.
  // A relation delete is a hard delete: no recoverable target.
  if (isDelete) {
    if (proposal.targetType === "document" && proposal.targetId) {
      return { kind: "restore-document", documentId: proposal.targetId };
    }
    if (proposal.targetType === "entity" && proposal.targetId) {
      return { kind: "restore-delete", entityId: proposal.targetId };
    }
    return {
      kind: "unsupported",
      reason: `Revert of a '${proposal.targetType}' delete proposal is not supported: no recoverable soft-delete for this target type.`,
    };
  }

  // Entity merge: prefer FULL unmerge when invertibility stamp + snapshots are
  // present; fall back to soft-undelete of the loser for legacy stamps that
  // only recorded loserId (pre-B2 partial unmerge).
  if (isMerge) {
    const mergeStamp = materialized?.merge;
    const winnerId =
      (mergeStamp?.winnerId as string | undefined) ??
      (data &&
      typeof data === "object" &&
      typeof (data as { winnerId?: unknown }).winnerId === "string"
        ? ((data as { winnerId: string }).winnerId as string)
        : undefined);
    const loserId =
      (mergeStamp?.loserId as string | undefined) ??
      (data &&
      typeof data === "object" &&
      typeof (data as { loserId?: unknown }).loserId === "string"
        ? ((data as { loserId: string }).loserId as string)
        : undefined);

    const previousWinnerSnapshot =
      data &&
      typeof data === "object" &&
      (data as { previousWinnerSnapshot?: unknown }).previousWinnerSnapshot &&
      typeof (data as { previousWinnerSnapshot?: unknown })
        .previousWinnerSnapshot === "object"
        ? ((data as { previousWinnerSnapshot: unknown })
            .previousWinnerSnapshot as {
            title?: string | null;
            preview?: string | null;
            properties?: Record<string, unknown>;
            documentId?: string | null;
            systemData?: Record<string, unknown>;
          })
        : undefined;

    // Full unmerge when stamp has invertibility fields (rewiredRelations etc.).
    if (winnerId && loserId && previousWinnerSnapshot && mergeStamp) {
      try {
        assertUnmergeable({
          winnerId,
          loserId,
          previousWinnerSnapshot,
          materialized: mergeStamp as MergeMaterializedStamp,
        });
        return { kind: "unmerge", winnerId, loserId };
      } catch {
        // Incomplete stamp — fall through to legacy restore-delete if possible.
      }
    }

    if (loserId) {
      return { kind: "restore-delete", entityId: loserId };
    }
    return {
      kind: "unsupported",
      reason:
        "Revert of an entity merge requires materialized.merge.loserId (approve stamp missing).",
    };
  }

  if (isCreate) {
    const plan = creationsPlanFromRecord(
      (materialized ?? {}) as CompleteMaterializedRecord
    );
    const isEmpty = () =>
      plan.entityIds.length === 0 &&
      plan.relationIds.length === 0 &&
      plan.documentIds.length === 0 &&
      plan.facetIds.length === 0 &&
      plan.skillIds.length === 0 &&
      plan.automationIds.length === 0 &&
      plan.ruleIds.length === 0 &&
      plan.propertyDiffs.length === 0 &&
      (plan.playbookIds?.length ?? 0) === 0 &&
      (plan.viewIds?.length ?? 0) === 0 &&
      (plan.cellIds?.length ?? 0) === 0 &&
      (plan.rendererBindingIds?.length ?? 0) === 0 &&
      (plan.sessionIds?.length ?? 0) === 0 &&
      (plan.projectIds?.length ?? 0) === 0 &&
      (plan.linkIds?.length ?? 0) === 0 &&
      (plan.documentEdits?.length ?? 0) === 0;

    // Fallback for LEGACY branches whose created id IS the proposal target and
    // which never stamped `materialized` at all (generic `.validated` entity
    // create; document create where documentId === targetId).
    //
    // ABSENT ONLY — never present-but-empty. `materialized: {}` is not "no
    // record", it is the executor SAYING it created nothing: `entity/create`
    // stamps exactly that when the create DEDUPED onto a pre-existing entity
    // ("revert can never delete a row this proposal did not create" —
    // `executors/entity.ts`). Re-adding the pre-minted `targetId` there made
    // `revertable` true both before AND after approval, and the real revert
    // then deleted an id that was never created → NOT_FOUND → "Revert failed".
    // An explicit empty record must fail LOUD (`unsupported`), which is the
    // same stance the composite branch below already takes.
    //
    // NEVER for a composite graph: its `targetId` is a placeholder minted at
    // propose time, not a created row. Falling back to it is how an import
    // with no record reverted by deleting a random id → NOT_FOUND → "Revert
    // failed". A graph with no record says so instead.
    //
    // NEVER for an auto-approve RECEIPT (`<subject>.create`) either. The gate
    // mints the receipt BEFORE the write with `targetId = data.id ?? random`,
    // and the door does not have to honour that id: `entities.create` writes a
    // row with its own id (live receipt 3b0d64cb… named c3d53123…, which does
    // not exist; the entity created was 8059774b…). The receipt's created ids
    // are stamped by the door AFTER the write (`stampAutoApprovedCreate`);
    // an older receipt with no stamp has no trustworthy id, so it says so.
    const stampedNothing = materialized !== undefined;
    if (
      isEmpty() &&
      !stampedNothing &&
      !isDottedReceipt("create") &&
      !isCompositeProposalData(data ?? null)
    ) {
      if (proposal.targetType === "entity" && proposal.targetId) {
        plan.entityIds.push(proposal.targetId);
      } else if (proposal.targetType === "document" && proposal.targetId) {
        plan.documentIds.push(proposal.targetId);
      }
    }

    if (isEmpty()) {
      return {
        kind: "unsupported",
        reason: stampedNothing
          ? `Revert of a '${proposal.targetType}' create proposal is not supported: it created no new rows (it matched something that already existed), so there is nothing to undo.`
          : isDottedReceipt("create")
            ? `Revert of this '${proposal.targetType}' create is not supported: it was applied before undo records were kept, so which row it created was never recorded.`
            : `Revert of a '${proposal.targetType}' create proposal is not supported: no materialized record of created rows.`,
      };
    }

    return plan;
  }

  // Project filing: the filing door stamps the `belongs_to_project` edges it
  // WROTE (`materialized.relationIds`, on the approval or the receipt). Undo
  // deletes exactly those — a record that was already in the project stays.
  if (isProjectFiling(proposal)) {
    const relationIds =
      (materialized as CompleteMaterializedRecord | undefined)?.relationIds ??
      [];
    if (relationIds.length > 0) return creationsPlanFromRecord({ relationIds });
    return {
      kind: "unsupported",
      reason: materialized
        ? "Revert of this filing is not supported: every record was already in the project, so there is nothing to undo."
        : "Revert of this filing is not supported: it was applied before undo records were kept, so which links it added was never recorded.",
    };
  }

  // A status move (FB1020 B3: an agent closing its own task comes with
  // Undo): moved back through the status door. A move from NO status cannot
  // be moved back — there is no option to move into.
  if (isStatusMove(proposal)) {
    const move = (
      isNestedEnvelope(proposal.data)
        ? (proposal.data as { data: unknown }).data
        : proposal.data
    ) as Record<string, unknown> | null | undefined;
    const entityId = move?.entityId ?? move?.id;
    // What the approval really moved, when it says (it applied from where
    // the thing stood, or stopped part-way): else the move as filed.
    const applied = readAppliedMove(proposal.data);
    const movedTo = applied ? applied.to : move?.to;
    const restoreTo = applied ? applied.from : move?.expectedFrom;
    if (
      typeof entityId === "string" &&
      typeof movedTo === "string" &&
      typeof restoreTo === "string" &&
      restoreTo !== movedTo
    ) {
      return {
        kind: "move-status-back",
        entityId,
        role: typeof move?.role === "string" ? move.role : null,
        facetId: typeof move?.facetId === "string" ? move.facetId : null,
        movedTo,
        restoreTo,
      };
    }
    return {
      kind: "unsupported",
      reason:
        "Revert of this status move is not supported: it moved from no status, so there is no status to move back to.",
    };
  }

  // A board change records its before-state only when it touched the agent's
  // own pending pieces; an approved change to kept ones has none.
  if (proposal.targetType === "whiteboard") {
    const record = (materialized as CompleteMaterializedRecord | undefined)
      ?.boardPieces;
    if (record && record.pieces.length > 0) {
      return { kind: "restore-board-pieces", record };
    }
  }

  return {
    kind: "unsupported",
    reason: `Revert of proposal type '${proposal.targetType}/${proposal.proposalType}' is not supported.`,
  };
}

/** A lifecycle status move — the proposal (`transition`) or its receipt (`entity.transition`). */
function isStatusMove(
  proposal: Pick<RevertPlannerInput, "targetType" | "proposalType">
): boolean {
  return (
    proposal.targetType === "entity" &&
    (proposal.proposalType === "transition" ||
      proposal.proposalType === "entity.transition")
  );
}

/**
 * A document patch — a proposal of one of `DOCUMENT_PATCH_PROPOSAL_TYPES` on a
 * document, or the auto-approved receipt of one (`document.<action>`, the
 * gate's event key: `document.update`, `document.section_update`, …).
 */
function isDocumentPatch(
  proposal: Pick<RevertPlannerInput, "targetType" | "proposalType">
): boolean {
  if (proposal.targetType !== "document") return false;
  const type = proposal.proposalType.startsWith("document.")
    ? proposal.proposalType.slice("document.".length)
    : proposal.proposalType;
  return (DOCUMENT_PATCH_PROPOSAL_TYPES as readonly string[]).includes(type);
}

/** A project filing — the proposal (`file_entities`) or its receipt (`project.file_entities`). */
function isProjectFiling(
  proposal: Pick<RevertPlannerInput, "targetType" | "proposalType">
): boolean {
  return (
    proposal.targetType === "project" &&
    (proposal.proposalType === "file_entities" ||
      proposal.proposalType === "project.file_entities")
  );
}

/**
 * The entity-update payload keys an apply-time stamp cannot undo. The stamp
 * (`computeEntityUpdateDiff`) records title, description, properties and the
 * body link (`documentId` — attach, replace or unlink, undone by putting the
 * previous body back; decision B9g), but not:
 *
 *   - `profileSlug` — a KIND change (force-proposed as `SCOPE_IDENTITY_CHANGE`);
 *   - `global`      — a promotion to pod-wide (a SCOPE change);
 *   - `sourceFile`  — a governed file attach, which takes the `document_id`
 *     link on approval OUTSIDE the stamped write (`attachSourceBlob`).
 *
 * A proposal carrying any of them is therefore never revertable — neither
 * predicted pending nor planned applied — so it is never swipe-safe: the one
 * class of update governance insists a person reads is not waved through.
 */
const UNREVERTABLE_ENTITY_UPDATE_KEYS = [
  "profileSlug",
  "global",
  "sourceFile",
] as const;

function carriesUnrevertableEntityChange(data: unknown): boolean {
  const payload = isNestedEnvelope(data)
    ? (data as { data: Record<string, unknown> }).data
    : data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : undefined;
  if (!payload) return false;
  return UNREVERTABLE_ENTITY_UPDATE_KEYS.some(
    (key) => payload[key] !== undefined
  );
}

/**
 * Would `revert` succeed for this proposal ONCE IT IS APPLIED? — the answer a
 * reviewer needs BEFORE deciding (swipe or tap? warn "can't be undone"?).
 *
 * `planProposalRevert` reads the record approval stamps (`data.materialized`),
 * which a pending proposal does not have yet, so it cannot be asked as-is about
 * a live row. It CAN be asked about everything that does not need that record:
 * a non-entity delete has no recoverable target, an unmapped type is
 * unsupported — all knowable from the type alone. Five cases the planner
 * decides from the record, which approval writes, are predicted from what
 * approval WILL stamp: a composite graph (created ids minted and stamped at
 * approval), an entity update (the `entity/update` executor stamps its
 * apply-time diff), a project filing (its executor stamps the edges it
 * wrote), a session update carrying only undoable changes (its executor
 * stamps the columns) and a document patch that sets no scope or refresher
 * (its executor stamps the text it changed). Every other update/edit is
 * stamped by nothing, so it stays false.
 *
 * The planner stays the ONE place the kind→inverse rule lives: this asks it,
 * with the status it will have, rather than mirroring its branches. `status` is
 * not read by the planner; `"approved"` names the hypothetical.
 */
export function wouldBeRevertable(
  proposal: Omit<RevertPlannerInput, "status">
): boolean {
  const data =
    proposal.data && typeof proposal.data === "object"
      ? (proposal.data as StoredProposalData)
      : null;
  if (isCompositeProposalData(data)) return true;
  // Its approval records what it removes.
  if (readDeletePack(proposal.data)) return true;
  // Exactly the rows the `entity/update` executor (key `entity/update`) runs —
  // unless the payload carries a change its stamp cannot record, which the
  // planner will refuse once applied (`carriesUnrevertableEntityChange`).
  if (proposal.targetType === "entity" && proposal.proposalType === "update") {
    return !carriesUnrevertableEntityChange(proposal.data);
  }
  // The `project/file_entities` executor stamps the edges it writes.
  if (isProjectFiling(proposal)) return true;
  // The `document/<type>` executors stamp the text they change — unless the
  // patch carries a change no record covers, which the planner refuses.
  if (isDocumentPatch(proposal) && !isCompositeProposalData(data)) {
    return documentEditUndoBlocker(proposal.data) === null;
  }
  // A PENDING status move is not predicted revertable: the prediction feeds
  // the swipe/batch gate, and a person decides a status move by reading it
  // (founder B3e: no batch approval beyond routine). Once applied, the
  // planner offers its Undo.
  if (isStatusMove(proposal)) return false;
  // The `focus_session/update` executor stamps an undoable patch, and only one.
  if (
    proposal.targetType === "focus_session" &&
    proposal.proposalType === "update"
  ) {
    return (
      isNestedEnvelope(proposal.data) &&
      isUndoableSessionPatch(
        (proposal.data as { data: Record<string, unknown> }).data
      )
    );
  }
  return (
    planProposalRevert({ ...proposal, status: "approved" }).kind !==
    "unsupported"
  );
}

/**
 * The list's per-row `revertable` — the ONE status matrix, called by
 * `proposals.list` so a test can drive exactly the code the wire uses.
 *
 *   - applied (approved / auto_approved): would `revert` succeed NOW — the
 *     planner over the stamped record;
 *   - live (pending / approval_failed): would it succeed ONCE APPLIED —
 *     {@link wouldBeRevertable}. This is the population a reviewer decides on;
 *     answering `false` for it made every pending card read as irreversible and
 *     left swipe-to-approve permanently off;
 *   - every other status (rejected, withdrawn, expired, reverted): `false` —
 *     nothing was applied, or it was already undone.
 */
export function revertableForRow(row: RevertPlannerInput): boolean {
  // Records it removed can be put back whatever became of the request: a
  // removal that stopped midway may be failed, rejected, withdrawn or expired.
  if (row.status !== "reverted" && removedByDeletePack(row.data).length > 0) {
    return readDeletePack(row.data) !== null;
  }
  if (row.status === "approved" || row.status === "auto_approved") {
    return planProposalRevert(row).kind !== "unsupported";
  }
  if (isProposalUndecided(row.status)) {
    return wouldBeRevertable(row);
  }
  return false;
}

/**
 * The body rewrites still standing: an edit whose op was already undone on its
 * own (`byOp[...].revertedAt`) is not put back a second time (it would read as
 * "changed since" and be named as a skip for nothing).
 */
function liveDocumentEdits(
  record: CompleteMaterializedRecord
): DocumentEditRecord[] {
  const undone = new Set(
    Object.values(record.byOp ?? {})
      .filter((entry) => entry.revertedAt && entry.documentEdit)
      .map((entry) => JSON.stringify(entry.documentEdit))
  );
  return (record.documentEdits ?? []).filter(
    (edit) => !undone.has(JSON.stringify(edit))
  );
}

/**
 * The `delete-creations` plan for a materialized record — shared by
 * `planProposalRevert` (undo an approved proposal) and a connected plan's
 * COMPENSATION (undo what a failed plan had applied), so both undo from the
 * same record the same way.
 */
export function creationsPlanFromRecord(
  record: CompleteMaterializedRecord
): Extract<ProposalRevertPlan, { kind: "delete-creations" }> {
  return {
    kind: "delete-creations",
    entityIds: [...(record.entityIds ?? [])],
    relationIds: [...(record.relationIds ?? [])],
    documentIds: [...(record.documentIds ?? [])],
    facetIds: [...(record.facetIds ?? [])],
    skillIds: [...(record.skillIds ?? [])],
    automationIds: [...(record.automationIds ?? [])],
    ruleIds: [...(record.ruleIds ?? [])],
    propertyDiffs: [...(record.propertyDiffs ?? [])],
    playbookIds: [...(record.playbookIds ?? [])],
    viewIds: [...(record.viewIds ?? [])],
    cellIds: [...(record.cellIds ?? [])],
    rendererBindingIds: [...(record.rendererBindingIds ?? [])],
    rowPatches: [...(record.rowPatches ?? [])],
    sessionIds: [...(record.sessionIds ?? [])],
    projectIds: [...(record.projectIds ?? [])],
    linkIds: [...(record.linkIds ?? [])],
    projectSubjectIds: { ...(record.projectSubjectIds ?? {}) },
    ...(liveDocumentEdits(record).length
      ? { documentEdits: liveDocumentEdits(record) }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Single-item revert — ONE op of a composite proposal
// ---------------------------------------------------------------------------

export type ProposalOpRevertPlan =
  | {
      kind: "op";
      /** The narrowed inverse, same shape the whole-proposal revert runs. */
      plan: Extract<ProposalRevertPlan, { kind: "delete-creations" }>;
      /** The op itself plus the run's own links to it that go with it. */
      opKeys: string[];
    }
  | { kind: "already_reverted"; opKey: string; revertedAt: string }
  | { kind: "unknown_op"; opKey: string; available: string[] }
  /** Refused on purpose: undoing this item alone would also undo another live item's change. */
  | { kind: "refused"; reason: string }
  | { kind: "unsupported"; reason: string };

/** `<sourceRef>-><targetRef>:<type>` → its two refs (see `relationOpKey`). */
function relationRefs(
  key: string
): { sourceRef: string; targetRef: string } | null {
  const arrow = key.indexOf("->");
  const colon = key.lastIndexOf(":");
  if (arrow <= 0 || colon <= arrow + 2) return null;
  return {
    sourceRef: key.slice(0, arrow),
    targetRef: key.slice(arrow + 2, colon),
  };
}

/**
 * The inverse of ONE op, read from `data.materialized.byOp` — never re-derived
 * from the operations. An entity op takes its facets, what a merge overwrote on
 * a matched entity, and the run's OWN links to that entity (a link left
 * pointing at a retired entity is a dangling edge). Rows the op merely linked
 * (`linked` / `preExisting`) were never this run's and are not in the plan.
 */
export function planProposalOpRevert(
  proposal: RevertPlannerInput,
  opKey: string
): ProposalOpRevertPlan {
  const whole = planProposalRevert(proposal);
  if (whole.kind !== "delete-creations") {
    return whole.kind === "unsupported"
      ? whole
      : {
          kind: "unsupported",
          reason: `Only a proposal that created rows can be reverted one item at a time (this one is '${whole.kind}').`,
        };
  }
  const record = ((proposal.data as { materialized?: unknown } | null)
    ?.materialized ?? {}) as CompleteMaterializedRecord;
  const byOp = record.byOp ?? {};
  const entry = byOp[opKey];
  if (!entry) {
    return { kind: "unknown_op", opKey, available: Object.keys(byOp) };
  }
  if (entry.revertedAt) {
    return { kind: "already_reverted", opKey, revertedAt: entry.revertedAt };
  }

  const plan: Extract<ProposalRevertPlan, { kind: "delete-creations" }> = {
    kind: "delete-creations",
    entityIds: [],
    relationIds: [],
    documentIds: [],
    facetIds: [...(entry.facetIds ?? [])],
    skillIds: entry.skillId ? [entry.skillId] : [],
    automationIds: entry.automationId ? [entry.automationId] : [],
    ruleIds: entry.ruleId ? [entry.ruleId] : [],
    propertyDiffs: [],
    playbookIds: entry.playbookId ? [entry.playbookId] : [],
    viewIds: entry.viewId ? [entry.viewId] : [],
    rendererBindingIds: entry.rendererBindingId
      ? [entry.rendererBindingId]
      : [],
    // A cell alone: undo refuses it while a page still shows it (its own
    // binding is undone on its own item, or with the whole proposal).
    cellIds: entry.cellId ? [entry.cellId] : [],
  };
  const opKeys = [opKey];

  if (entry.op === "update_entity" && entry.entityId) {
    // An entity a rebuild CHANGED: its diff lives in the record's one
    // per-entity diff — undoing it alone is safe only while no other live
    // item touched the same entity (the shared-diff rule below).
    const sharing = Object.entries(byOp)
      .filter(
        ([key, other]) =>
          key !== opKey &&
          !other.revertedAt &&
          other.entityId === entry.entityId
      )
      .map(([key]) => `'${key}'`);
    if (sharing.length > 0) {
      return {
        kind: "refused",
        reason: `Item '${opKey}' changed entity ${entry.entityId}, and so did ${sharing.join(", ")}. Their changes are recorded together, so undoing '${opKey}' alone would also undo theirs — revert the whole proposal instead.`,
      };
    }
    plan.propertyDiffs.push(
      ...(record.propertyDiffs ?? []).filter(
        (d) => d.entityId === entry.entityId
      )
    );
    if (entry.documentEdit) plan.documentEdits = [entry.documentEdit];
  } else if (entry.update) {
    // A config row a rebuild CHANGED: restore its own before, and only that.
    plan.rowPatches = (record.rowPatches ?? []).filter(
      (p) => p.kind === entry.update!.kind && p.id === entry.update!.id
    );
  } else if (entry.op === "create_relation") {
    if (entry.relationId && !entry.preExisting)
      plan.relationIds.push(entry.relationId);
  } else if (entry.op === "create_entity" && entry.entityId) {
    // Two live items on ONE entity share its record: `stampMaterialized` keeps
    // one merged property diff per entity, so undoing this item alone would
    // restore (or retire) what the other item changed too. Refuse, and say so.
    const sharing = Object.entries(byOp)
      .filter(
        ([key, other]) =>
          key !== opKey &&
          !other.revertedAt &&
          other.op === "create_entity" &&
          other.entityId === entry.entityId
      )
      .map(([key]) => `'${key}'`);
    if (sharing.length > 0) {
      return {
        kind: "refused",
        reason: `Item '${opKey}' changed entity ${entry.entityId}, and so did ${sharing.join(", ")}. Their changes are recorded together, so undoing '${opKey}' alone would also undo theirs — revert the whole proposal instead.`,
      };
    }
    if (entry.linked) {
      plan.propertyDiffs.push(
        ...(record.propertyDiffs ?? []).filter(
          (d) => d.entityId === entry.entityId
        )
      );
    } else {
      plan.entityIds.push(entry.entityId);
    }
    for (const [key, other] of Object.entries(byOp)) {
      if (other.op !== "create_relation" || other.revertedAt) continue;
      if (!other.relationId || other.preExisting) continue;
      const refs = relationRefs(key);
      if (refs && (refs.sourceRef === opKey || refs.targetRef === opKey)) {
        plan.relationIds.push(other.relationId);
        opKeys.push(key);
      }
    }
  }

  const empty =
    plan.entityIds.length +
      plan.relationIds.length +
      plan.facetIds.length +
      plan.skillIds.length +
      plan.automationIds.length +
      plan.ruleIds.length +
      (plan.playbookIds?.length ?? 0) +
      (plan.viewIds?.length ?? 0) +
      (plan.cellIds?.length ?? 0) +
      (plan.rendererBindingIds?.length ?? 0) +
      (plan.rowPatches?.length ?? 0) +
      (plan.documentEdits?.length ?? 0) +
      plan.propertyDiffs.length ===
    0;
  if (empty) {
    return {
      kind: "unsupported",
      reason: `Op '${opKey}' created nothing this proposal owns — it linked something that already existed and changed nothing on it.`,
    };
  }
  return { kind: "op", plan, opKeys };
}
