/**
 * Undo what ONE proposal materialized — the rows its record names, and only
 * those still untouched.
 *
 * Reads the complete record (`stamp-materialized.ts`), hands it to the one undo
 * engine (`safeRevert`, one transaction, retire-not-destroy), and owes the
 * delete/detach/update facts of exactly the rows that were retired in that same
 * transaction, delivered after the commit.
 *
 * Documents a document-create proposal made are NOT handled here: they have no
 * soft delete, and the router still removes them through the governed document
 * door (storage cleanup lives there). Body documents created WITH an entity are
 * not deleted at all — they ride the entity's soft delete.
 */

import { db, inArray, entities, relations } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ProposalRevertPlan } from "../../routers/proposals/revert.js";
import type {
  DocumentEditSkip,
  DocumentEditTarget,
} from "../document-patch/document-edit-undo.js";
import { recordDomainMutation } from "../../utils/domain-mutation.js";
import { auditLog } from "../../utils/audit-log.js";
import {
  dispatchOwed,
  oweEvent,
  type OwedEvent,
  type OweExecutor,
} from "@synap/events";
import { syncRelationToPropertyOnDelete } from "../../utils/property-relation-sync.js";
import {
  diffTargetKey,
  entityBodyChange,
  entityFieldApiName,
} from "../../utils/entity-property-diff.js";
import {
  safeRevert,
  type RevertPass,
  type RevertSkip,
  type RevertTarget,
  type RevertTransaction,
  type SafeRevertResult,
} from "../reversibility/safe-revert.js";
import {
  subtractFromRecord,
  type CompleteMaterializedRecord,
} from "./stamp-materialized.js";
import type {
  EntityDiffField,
  EntityPropertyDiff,
} from "../../utils/entity-property-diff.js";

const logger = createLogger({ module: "revert-creations" });

export type CreationsRevertPlan = Extract<
  ProposalRevertPlan,
  { kind: "delete-creations" }
>;

export interface ProposalCreationsRevert {
  /** What was retired, in record shape. */
  undone: CompleteMaterializedRecord;
  /** What was left alone, and why. */
  skipped: RevertSkip[];
  /** The record minus what was undone — the items still live. */
  remaining: CompleteMaterializedRecord;
}

/**
 * The body-link change a diff records, as an undo target: put the previous
 * body back (B9g), or, on a merge record that linked onto an entity with no
 * body, take the link off.
 */
function entityBodyTargets(diff: EntityPropertyDiff): RevertTarget[] {
  const body = entityBodyChange(diff);
  if (!body) return [];
  return [
    {
      kind: "entity_body",
      entityId: diff.entityId,
      documentId: body.after,
      ...(diff.bodyDocumentIdBefore !== undefined
        ? { previousDocumentId: body.before }
        : {}),
    },
  ];
}

/** Every row the plan names, as undo targets (document-create ids excluded — see header). */
export function revertTargetsFromPlan(
  plan: CreationsRevertPlan
): RevertTarget[] {
  return [
    ...plan.relationIds.map((id) => ({ kind: "relation" as const, id })),
    ...plan.facetIds.map((id) => ({ kind: "facet" as const, id })),
    ...plan.propertyDiffs.flatMap((diff): RevertTarget[] => [
      ...Object.keys(diff.after).map((key) => ({
        kind: "property" as const,
        entityId: diff.entityId,
        ...(diff.facetId ? { facetId: diff.facetId } : {}),
        key,
        after: diff.after[key],
        before: diff.before[key],
        absentBefore: diff.absentBefore.includes(key),
      })),
      // Keys an update REMOVED: restored to `before` while still absent.
      ...(diff.absentAfter ?? []).map((key) => ({
        kind: "property" as const,
        entityId: diff.entityId,
        ...(diff.facetId ? { facetId: diff.facetId } : {}),
        key,
        after: undefined,
        before: diff.before[key],
        absentBefore: false,
        absentAfter: true,
      })),
      ...(Object.keys(diff.fields?.after ?? {}) as EntityDiffField[]).map(
        (field) => ({
          kind: "entity_field" as const,
          entityId: diff.entityId,
          field,
          after: diff.fields?.after[field] ?? null,
          before: diff.fields?.before[field] ?? null,
        })
      ),
      ...entityBodyTargets(diff),
    ]),
    ...plan.entityIds.map((id) => ({ kind: "entity" as const, id })),
    ...plan.ruleIds.map((id) => ({ kind: "rule" as const, id })),
    ...plan.automationIds.map((id) => ({ kind: "automation" as const, id })),
    ...plan.skillIds.map((id) => ({ kind: "skill" as const, id })),
    // Draft playbooks and lists a bundle created (absent on older records).
    ...(plan.playbookIds ?? []).map((id) => ({
      kind: "playbook" as const,
      id,
    })),
    ...(plan.viewIds ?? []).map((id) => ({ kind: "view" as const, id })),
    // A playbook's UI: bindings are revoked before the cells they show.
    ...(plan.rendererBindingIds ?? []).map((id) => ({
      kind: "renderer_binding" as const,
      id,
    })),
    ...(plan.cellIds ?? []).map((id) => ({ kind: "cell" as const, id })),
    // Config rows a rebuild's `update_*` ops changed (absent on older records).
    ...(plan.rowPatches ?? []).map((p) => ({
      kind: "row_patch" as const,
      table: p.kind,
      id: p.id,
      before: p.before,
      after: p.after,
    })),
    // A connected plan's non-entity rows (absent on every older record).
    ...(plan.linkIds ?? []).map((id) => ({ kind: "link" as const, id })),
    ...(plan.projectIds ?? []).map((id) => ({
      kind: "project" as const,
      id,
      ...(plan.projectSubjectIds?.[id]
        ? { subjectEntityId: plan.projectSubjectIds[id] }
        : {}),
    })),
  ];
}

/** One short, human-readable name for a target — for skip lines in a receipt. */
export function describeRevertTarget(
  target: RevertTarget | DocumentEditTarget
): string {
  switch (target.kind) {
    case "document_section":
      return target.sectionId
        ? `section "${target.title ?? target.sectionId}" of document ${target.documentId}`
        : `document ${target.documentId}`;
    case "document_title":
      return `name of document ${target.documentId}`;
    case "property":
      return `"${target.key}" on entity ${target.entityId}`;
    case "entity_body":
      return `body of entity ${target.entityId}`;
    case "entity_field":
      return `${entityFieldApiName(target.field)} of entity ${target.entityId}`;
    case "row_patch":
      return `changes to ${target.table} ${target.id}`;
    default:
      return `${target.kind} ${target.id}`;
  }
}

/**
 * The wire shape of a skipped item on a revert receipt — the undo engine's
 * rows and a document edit's parts (`document-edit-undo.ts`) alike.
 */
export function revertSkipView(skip: RevertSkip | DocumentEditSkip): {
  kind: RevertTarget["kind"] | DocumentEditTarget["kind"];
  id: string;
  key?: string;
  reason: RevertSkip["reason"];
  detail: string;
} {
  const target = skip.target;
  if (target.kind === "document_section" || target.kind === "document_title") {
    return {
      kind: target.kind,
      id: target.documentId,
      // The section id: which part of the document was kept.
      ...(target.kind === "document_section" && target.sectionId
        ? { key: target.sectionId }
        : {}),
      reason: skip.reason,
      detail: skip.detail,
    };
  }
  return {
    kind: target.kind,
    id:
      target.kind === "property" ||
      target.kind === "entity_body" ||
      target.kind === "entity_field"
        ? target.entityId
        : target.id,
    ...(target.kind === "property" ? { key: target.key } : {}),
    // The API field name, never the column: the `preview` column is the
    // `description` field on every entity door, so a kept key reads the way
    // the client humanizes every other field (vocabulary `humanizeToken`).
    ...(target.kind === "entity_field"
      ? { key: entityFieldApiName(target.field) }
      : {}),
    reason: skip.reason,
    detail: skip.detail,
  };
}

/** Fold retired targets back into record shape. */
function undoneRecord(reverted: RevertTarget[]): CompleteMaterializedRecord {
  const diffs = new Map<string, EntityPropertyDiff>();
  const diffFor = (entityId: string, facetId?: string) => {
    const target = diffTargetKey({ entityId, facetId });
    const existing = diffs.get(target);
    if (existing) return existing;
    const fresh: EntityPropertyDiff = {
      entityId,
      ...(facetId ? { facetId } : {}),
      before: {},
      after: {},
      absentBefore: [],
    };
    diffs.set(target, fresh);
    return fresh;
  };
  const record: Required<
    Pick<
      CompleteMaterializedRecord,
      | "entityIds"
      | "relationIds"
      | "facetIds"
      | "skillIds"
      | "automationIds"
      | "ruleIds"
      | "playbookIds"
      | "viewIds"
      | "cellIds"
      | "rendererBindingIds"
      | "sessionIds"
      | "projectIds"
      | "linkIds"
    >
  > = {
    entityIds: [],
    relationIds: [],
    facetIds: [],
    skillIds: [],
    automationIds: [],
    ruleIds: [],
    playbookIds: [],
    viewIds: [],
    cellIds: [],
    rendererBindingIds: [],
    sessionIds: [],
    projectIds: [],
    linkIds: [],
  };
  const rowPatches: NonNullable<CompleteMaterializedRecord["rowPatches"]> = [];
  for (const target of reverted) {
    switch (target.kind) {
      case "row_patch":
        rowPatches.push({
          kind: target.table,
          id: target.id,
          before: target.before,
          after: target.after,
        });
        break;
      case "entity":
        record.entityIds.push(target.id);
        break;
      case "relation":
        record.relationIds.push(target.id);
        break;
      case "facet":
        record.facetIds.push(target.id);
        break;
      case "skill":
        record.skillIds.push(target.id);
        break;
      case "automation":
        record.automationIds.push(target.id);
        break;
      case "rule":
        record.ruleIds.push(target.id);
        break;
      case "property": {
        const diff = diffFor(target.entityId, target.facetId);
        if (target.absentAfter) {
          diff.absentAfter = [...(diff.absentAfter ?? []), target.key];
          diff.before[target.key] = target.before;
          break;
        }
        diff.after[target.key] = target.after;
        if (target.absentBefore) diff.absentBefore.push(target.key);
        else diff.before[target.key] = target.before;
        break;
      }
      case "entity_field": {
        const diff = diffFor(target.entityId);
        diff.fields ??= { before: {}, after: {} };
        diff.fields.before[target.field] = target.before;
        diff.fields.after[target.field] = target.after;
        break;
      }
      case "entity_body": {
        const diff = diffFor(target.entityId);
        if (target.documentId) diff.bodyDocumentId = target.documentId;
        if (target.previousDocumentId !== undefined)
          diff.bodyDocumentIdBefore = target.previousDocumentId;
        break;
      }
      case "link":
        record.linkIds.push(target.id);
        break;
      case "project":
        record.projectIds.push(target.id);
        break;
      case "playbook":
        record.playbookIds.push(target.id);
        break;
      case "view":
        record.viewIds.push(target.id);
        break;
      case "cell":
        record.cellIds.push(target.id);
        break;
      case "renderer_binding":
        record.rendererBindingIds.push(target.id);
        break;
    }
  }
  return {
    ...record,
    propertyDiffs: [...diffs.values()],
    ...(rowPatches.length > 0 ? { rowPatches } : {}),
  };
}

export async function revertProposalCreations(args: {
  proposal: {
    id: string;
    workspaceId: string | null;
    sessionId: string | null;
    data: unknown;
  };
  plan: CreationsRevertPlan;
  userId: string;
  /** The enclosing session revert, when there is one (see `RevertPass`). */
  pass?: RevertPass | null;
  /**
   * Sessions the caller ALREADY retired through the one close door (a failed
   * plan's compensation) — excluded from the project in-use check.
   */
  ownSessionIds?: string[];
  /**
   * Write the proposal's own record in the SAME transaction as the undo. A
   * throw (e.g. a lost compare-and-set) rolls the whole undo back.
   */
  writeInTransaction?: (
    tx: RevertTransaction,
    outcome: ProposalCreationsRevert
  ) => Promise<void>;
  database?: typeof db;
}): Promise<ProposalCreationsRevert> {
  const { proposal, userId } = args;
  const database = args.database ?? db;
  const record = ((proposal.data as { materialized?: unknown } | null)
    ?.materialized ?? {}) as CompleteMaterializedRecord;
  // A session taken back out of a goal: what followed it there goes with it,
  // and a goal that has ended refuses (`goal-filing-undo.ts`).
  const { withGoalFilingUndo } = await import("../tracks/goal-filing-undo.js");
  const plan = await withGoalFilingUndo(
    args.plan,
    // A run the pod filed was born in the goal: everything under it followed.
    (proposal.data as { filedBecause?: unknown } | null)?.filedBecause ||
      !record.stampedAt
      ? null
      : new Date(record.stampedAt)
  );
  const outcomeOf = (result: SafeRevertResult): ProposalCreationsRevert => {
    const undone = undoneRecord(result.reverted);
    return {
      undone,
      skipped: result.skipped,
      remaining: subtractFromRecord(record, undone),
    };
  };

  // Snapshots the post-commit events need (the rows are gone or retired after).
  const relationRows =
    plan.relationIds.length > 0
      ? await database
          .select({
            id: relations.id,
            sourceEntityId: relations.sourceEntityId,
            targetEntityId: relations.targetEntityId,
            type: relations.type,
            workspaceId: relations.workspaceId,
          })
          .from(relations)
          .where(inArray(relations.id, plan.relationIds))
      : [];
  const entityRowIds = [
    ...plan.entityIds,
    ...plan.propertyDiffs.map((d) => d.entityId),
  ];
  const entityRows =
    entityRowIds.length > 0
      ? await database
          .select({
            id: entities.id,
            type: entities.type,
            profileId: entities.profileId,
            workspaceId: entities.workspaceId,
          })
          .from(entities)
          .where(inArray(entities.id, entityRowIds))
      : [];

  const writeInTransaction = args.writeInTransaction;
  const entityById = new Map(entityRows.map((e) => [e.id, e]));
  const reason = { reason: "proposal.revert", proposalId: proposal.id };
  // Each record this undo retires OWES `entity.delete.completed` in the
  // undo's own transaction (durable events E-gamma): a rolled-back undo owes
  // nothing, a committed one can never lose its facts. Pod-scoped and
  // session-stamped as the proposal; `profileSlug` is fan-out only.
  let owedDeletes: Array<{ entityId: string; owed: OwedEvent }> = [];
  let owedOthers: OwedEvent[] = [];
  const result = await safeRevert({
    targets: revertTargetsFromPlan(plan),
    mode: "skip_touched",
    // A record written before stamps existed carries no `stampedAt`: edit
    // detection is off for it (the old behaviour), lineage still applies.
    touchedSince: record.stampedAt ? new Date(record.stampedAt) : null,
    sourceProposalId: proposal.id,
    sessionId: proposal.sessionId,
    touchedByPass: args.pass ?? null,
    // Every link it removes owes `link.delete.completed` (reason `undo`) in
    // the undo's transaction, through THE link door, so a rule on
    // `link.delete` also sees an undo.
    actor: {
      userId,
      proposalId: proposal.id,
      sessionId: proposal.sessionId,
    },
    ...(args.ownSessionIds ? { ownSessionIds: args.ownSessionIds } : {}),
    alsoInTransaction: async (tx, inner) => {
      const owed: Array<{ entityId: string; owed: OwedEvent }> = [];
      for (const entityId of undoneRecord(inner.reverted).entityIds ?? []) {
        owed.push({
          entityId,
          owed: await oweEvent(tx, {
            subjectType: "entity",
            action: "delete",
            subjectId: entityId,
            userId,
            workspaceId: proposal.workspaceId ?? null,
            sessionId: proposal.sessionId ?? null,
            data: {
              profileSlug: entityById.get(entityId)?.type ?? undefined,
              ...reason,
            },
            delivery: "full",
          }),
        });
      }
      const others = await oweUndoFacts(tx, {
        undone: undoneRecord(inner.reverted),
        proposal,
        userId,
        relationRows,
        kindOf: (entityId) => entityById.get(entityId)?.type ?? undefined,
      });
      await writeInTransaction?.(tx, outcomeOf(inner));
      owedDeletes = owed;
      owedOthers = others;
    },
    database,
  });

  // Committed: each fact's one `events` row is the audit row under its owed
  // id (the delivery adopts it), its payload as before; then delivered. A
  // throw before the delivery leaves it owed: the outbox sweeper delivers it.
  for (const { entityId, owed } of owedDeletes) {
    await auditLog({
      subjectType: "entity",
      action: "delete",
      phase: "completed",
      subjectId: entityId,
      userId,
      workspaceId: proposal.workspaceId,
      sessionId: proposal.sessionId,
      data: reason,
      id: owed.id,
      timestamp: owed.at,
    });
    await dispatchOwed(owed);
  }
  await dispatchOwed(owedOthers);

  const outcome = outcomeOf(result);
  if (args.pass) {
    // The writes this undo makes to entities it does NOT retire — the
    // relation → property reverse sync (source entity, after the commit) and
    // property / body restores — are the pass's own, never an edit.
    for (const row of relationRows) {
      if (
        (outcome.undone.relationIds ?? []).includes(row.id) &&
        row.sourceEntityId
      ) {
        args.pass.entityIds.add(row.sourceEntityId);
      }
    }
    for (const diff of outcome.undone.propertyDiffs ?? []) {
      args.pass.entityIds.add(diff.entityId);
    }
  }

  emitRevertEvents({
    undone: outcome.undone,
    proposal,
    userId,
    relationRows,
  });
  return outcome;
}

/** The config rows whose update is a catalogued fan-out fact: owed, not emitted. */
const OWED_ROW_KINDS: ReadonlySet<string> = new Set(["skill", "rule", "view"]);

/**
 * Owe one fact per row an undo took back, beside the retired records' own
 * deletes: the relations, the roles, the restored fields, the skills and
 * rules. Each fact's delivery writes its one `events` row.
 */
async function oweUndoFacts(
  tx: OweExecutor,
  args: {
    undone: CompleteMaterializedRecord;
    proposal: {
      id: string;
      workspaceId: string | null;
      sessionId: string | null;
    };
    userId: string;
    relationRows: Array<{
      id: string;
      sourceEntityId: string | null;
      targetEntityId: string | null;
      type: string;
    }>;
    /** An entity's kind: the filter key an entity fact declares. */
    kindOf: (entityId: string) => string | undefined;
  }
): Promise<OwedEvent[]> {
  const { undone, proposal, userId } = args;
  const base = {
    userId,
    workspaceId: proposal.workspaceId,
    sessionId: proposal.sessionId,
  };
  const reason = { reason: "proposal.revert", proposalId: proposal.id };
  const owed: OwedEvent[] = [];

  for (const row of args.relationRows) {
    if (!(undone.relationIds ?? []).includes(row.id)) continue;
    owed.push(
      await oweEvent(tx, {
        ...base,
        subjectType: "relation",
        action: "delete",
        subjectId: row.id,
        data: {
          relationType: row.type,
          fromEntityId: row.sourceEntityId,
          toEntityId: row.targetEntityId,
          ...reason,
        },
        delivery: "full",
      })
    );
  }
  for (const facetId of undone.facetIds ?? []) {
    owed.push(
      await oweEvent(tx, {
        ...base,
        subjectType: "entity_facet",
        action: "detach",
        subjectId: facetId,
        data: reason,
        delivery: "full",
      })
    );
  }
  for (const diff of undone.propertyDiffs ?? []) {
    owed.push(
      await oweEvent(tx, {
        ...base,
        subjectType: diff.facetId ? "entity_facet" : "entity",
        action: "update",
        subjectId: diff.facetId ?? diff.entityId,
        data: {
          changedKeys: [
            ...Object.keys(diff.after),
            ...(diff.absentAfter ?? []),
          ],
          ...(diff.facetId ? {} : { profileSlug: args.kindOf(diff.entityId) }),
          ...reason,
        },
        delivery: "full",
      })
    );
  }
  // A restored config row is an update of it (a rule is a skill row).
  for (const patch of undone.rowPatches ?? []) {
    if (!OWED_ROW_KINDS.has(patch.kind)) continue;
    owed.push(
      await oweEvent(tx, {
        ...base,
        subjectType: patch.kind === "view" ? "view" : "skill",
        action: "update",
        subjectId: patch.id,
        data: { changedKeys: Object.keys(patch.before), ...reason },
        delivery: "full",
      })
    );
  }
  for (const id of [...(undone.skillIds ?? []), ...(undone.ruleIds ?? [])]) {
    owed.push(
      await oweEvent(tx, {
        ...base,
        subjectType: "skill",
        action: "update",
        subjectId: id,
        data: { status: "inactive", ...reason },
        delivery: "full",
      })
    );
  }
  return owed;
}

/**
 * What an undo still does after its commit: the relation → property reverse
 * sync, and the older emit of the config rows whose type the fact catalog
 * does not hold as a fan-out fact (`automation.update`, `playbook.update`,
 * `focus_session.update`: the owe door
 * would refuse it). Never throws.
 */
function emitRevertEvents(args: {
  undone: CompleteMaterializedRecord;
  proposal: {
    id: string;
    workspaceId: string | null;
    sessionId: string | null;
  };
  userId: string;
  relationRows: Array<{
    id: string;
    sourceEntityId: string | null;
    targetEntityId: string | null;
    type: string;
    workspaceId: string | null;
  }>;
}): void {
  const { undone, proposal, userId } = args;
  const base = {
    userId,
    workspaceId: proposal.workspaceId,
    sessionId: proposal.sessionId,
  };
  const reason = { reason: "proposal.revert", proposalId: proposal.id };

  for (const row of args.relationRows) {
    if (!(undone.relationIds ?? []).includes(row.id)) continue;
    if (row.sourceEntityId && row.targetEntityId) {
      syncRelationToPropertyOnDelete(
        row.sourceEntityId,
        row.targetEntityId,
        row.type,
        row.workspaceId
      ).catch((err) =>
        logger.warn(
          { err, relationId: row.id },
          "revert: relation→property reverse sync failed (link removed)"
        )
      );
    }
  }

  // A restored config row, and an automation put away, are UPDATES of that row.
  const configRows = [
    ...(undone.rowPatches ?? []).map((patch) => ({
      kind: patch.kind as string,
      id: patch.id,
      change: { changedKeys: Object.keys(patch.before) } as object,
    })),
    ...(undone.automationIds ?? []).map((id) => ({
      kind: "automation",
      id,
      change: { status: "archived" },
    })),
  ].filter((row) => !OWED_ROW_KINDS.has(row.kind));
  for (const row of configRows) {
    void recordDomainMutation({
      ...base,
      subjectType: row.kind,
      action: "update",
      subjectId: row.id,
      data: { ...row.change, ...reason },
    });
  }
}
