/**
 * SAFE REVERT — the ONE undo engine.
 *
 * Every inverse verb that retires rows a piece of work created goes through
 * here: a proposal revert (the rows an approval or import materialized), a
 * session revert (all of a session's proposals), and a session → playbook /
 * project conversion undo. Three rules, all lifted from the conversion undo
 * (`session-conversion.ts`), where they were first written:
 *
 *  1. UNTOUCHED ONLY. A row somebody used or edited after the work that
 *     created it is not the work's to take back. Such an item is SKIPPED with
 *     a reason the caller can show — never silently deleted, never silently
 *     kept. "Touched" is decided per kind (an automation that has run, an
 *     entity updated or linked to after the record was stamped, a playbook that
 *     has run, a project something else points at).
 *  2. ONE TRANSACTION — checks included. Every target row is read `FOR UPDATE`
 *     inside the same transaction that retires it, so an edit cannot land
 *     between "this is untouched" and the write. A half-applied undo is worse
 *     than one that fails and can be retried.
 *  3. RETIRE, DON'T DESTROY. Entities and facets are soft-deleted, automations
 *     / playbooks / projects archived, skills and rules made inactive — a
 *     restore stays possible. Relations have no soft-delete column and are
 *     deleted, exactly as the relation delete door does.
 *
 * WHAT THE LOCK DOES NOT COVER, stated: the target ROWS are locked; the "linked
 * to something since" / "given a new role since" / "has run" checks are counts
 * read in the same transaction but lock no range, so a link or run inserted by
 * another transaction after the count is not blocked.
 *
 * Two modes: `all_or_nothing` (the conversion undo — one touched object and
 * nothing happens) and `skip_touched` (a run revert — revert what is untouched,
 * report the rest).
 *
 * Events are the caller's job, AFTER this returns — an event for a write that
 * rolled back would be a lie.
 */

import { owePlaybookStatusChanges } from "../playbooks/playbook-status-fact.js";
import {
  db,
  and,
  eq,
  ne,
  not,
  or,
  gt,
  inArray,
  isNull,
  count,
  entities,
  relations,
  entityFacets,
  automations,
  automationRuns,
  skills,
  focusSessions,
  playbooks,
  playbookRuns,
  projects,
  links,
  liveLinkWhere,
  views,
  documents,
  widgetDefinitions,
  rendererBindings,
  drizzleSql,
  ProfileResolutionService,
  columnsForValue,
  setAutomationStatus,
  liveRelationWhere,
} from "@synap/database";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { AUTOMATION_STATUSES } from "@synap-core/types/units";
import {
  entityFieldApiName,
  type EntityDiffField,
} from "../../utils/entity-property-diff.js";
import { SESSION_UNDO_COLUMNS } from "../focus-sessions/session-undo.js";
import { removeProjectPillarEdges } from "../../utils/project-workspace.js";
import {
  deleteLinks,
  mergeLinkWrites,
  type LinkActor,
  type LinkWrite,
} from "../links/links-service.js";
import { documentOwnedByAnotherObject } from "../entity-body/document-ownership.js";
import { notTheirsToUndo } from "./theirs-to-undo.js";

export type RevertTarget =
  | { kind: "entity"; id: string }
  | { kind: "relation"; id: string }
  | { kind: "facet"; id: string }
  | { kind: "automation"; id: string }
  | { kind: "skill"; id: string }
  /** A rule is a `skills` row; kept distinct so outcomes name it as a rule. */
  | { kind: "rule"; id: string }
  | { kind: "playbook"; id: string }
  /** A saved List (`views` row). No soft delete exists: retired by delete. */
  | { kind: "view"; id: string }
  /**
   * A generated cell (`widget_definitions` row) a playbook's UI created.
   * Retired by delete while untouched and shown nowhere else.
   */
  | { kind: "cell"; id: string }
  /** A renderer binding (`renderer_bindings` row). Retired by revoke, kept as history. */
  | { kind: "renderer_binding"; id: string }
  | {
      kind: "project";
      id: string;
      /**
       * The subject the SAME work bound to it — its `project --targets-->
       * entity` edge is the project's own, not a use by something else.
       */
      subjectEntityId?: string;
    }
  /** A `links` row (a plan's `blocked_by` / `spawned_from` edge). Deleted, like a relation. */
  | { kind: "link"; id: string }
  /** One property a merge overwrote on a pre-existing entity. */
  | {
      kind: "property";
      entityId: string;
      /** The key is this role's (`entity_facets`), not the record's own. */
      facetId?: string;
      key: string;
      /** The value the run wrote — restore only while the key still holds it. */
      after: unknown;
      /** Prior value (ignored when `absentBefore`). */
      before: unknown;
      absentBefore: boolean;
      /** The run REMOVED the key — restore only while it is still absent. */
      absentAfter?: boolean;
    }
  /**
   * A body-link change: `documentId` is what the write left (null = it
   * unlinked the body), `previousDocumentId` what it replaced (absent/null =
   * the entity had none — the merge case). Revert puts `previousDocumentId`
   * back only while the entity still points at `documentId` (B9g).
   */
  | {
      kind: "entity_body";
      entityId: string;
      documentId: string | null;
      previousDocumentId?: string | null;
    }
  /**
   * Config columns an `update_*` op (a Library rebuild) rewrote on a row it
   * did NOT create. Restored to `before` only while EVERY column still holds
   * `after` — a column somebody edited since is theirs, and the row is kept.
   */
  | {
      kind: "row_patch";
      table: RowPatchTable;
      id: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }
  /** One entity column (title / preview) an update changed. */
  | {
      kind: "entity_field";
      entityId: string;
      field: EntityDiffField;
      /** The value the run wrote — restore only while the column still holds it. */
      after: string | null;
      before: string | null;
    };

/**
 * The config tables a `row_patch` may restore, and the ONLY columns it may
 * write on each — the fields the `update_*` ops patch. A stored record naming
 * any other column is refused (`not_owned`), never written: the record is
 * data, and data does not get to pick which columns an undo touches.
 */
export type RowPatchTable =
  "skill" | "rule" | "automation" | "playbook" | "view" | "focus_session";

const ROW_PATCH_COLUMNS: Record<
  RowPatchTable,
  {
    table:
      | typeof skills
      | typeof automations
      | typeof playbooks
      | typeof views
      | typeof focusSessions;
    columns: readonly string[];
  }
> = {
  skill: { table: skills, columns: ["name", "description", "body"] },
  rule: {
    table: skills,
    columns: ["name", "description", "body", "metadata"],
  },
  automation: { table: automations, columns: ["name", "description"] },
  playbook: {
    table: playbooks,
    columns: ["name", "description", "goalTemplate"],
  },
  view: { table: views, columns: ["name", "description", "config"] },
  // A session update's undoable columns (`session-undo.ts`), never the rest.
  focus_session: { table: focusSessions, columns: SESSION_UNDO_COLUMNS },
};

/** Key-order-independent JSON (jsonb does not keep key order). */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function rowPatchColumns(
  target: Extract<RevertTarget, { kind: "row_patch" }>
): string[] | null {
  const spec = ROW_PATCH_COLUMNS[target.table];
  if (!spec) return null;
  const allowed = spec.columns;
  const named = Object.keys(target.after);
  return named.every((c) => allowed.includes(c)) &&
    Object.keys(target.before).every((c) => allowed.includes(c))
    ? named
    : null;
}

export type RevertSkipReason =
  /** Changed after the work that created it. */
  | "edited_since"
  /** Something else uses it now (a run, a link, another session). */
  | "in_use"
  /** Already retired — nothing left to undo. */
  | "already_reverted"
  | "not_found"
  /** Not this work's row, and not the person's to change. */
  | "not_owned";

export interface RevertSkip {
  target: RevertTarget;
  reason: RevertSkipReason;
  detail: string;
}

export interface SafeRevertResult {
  reverted: RevertTarget[];
  skipped: RevertSkip[];
}

type Database = typeof db;
export type RevertTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];
type Reader = Database | RevertTransaction;

/**
 * One multi-proposal revert pass (a session revert). Undoing an earlier item
 * can itself bump `updated_at` on an entity a later item still has to judge —
 * the relation → property reverse sync rewrites the link's source entity after
 * the commit. Such a bump is the pass's OWN write, not somebody's edit: an
 * entity named here whose `updated_at` moved no earlier than `startedAt` is not
 * read as `edited_since`. A human edit to the same entity during the pass is
 * indistinguishable and is tolerated too — the window is the pass itself.
 */
export interface RevertPass {
  startedAt: Date;
  entityIds: Set<string>;
}

export interface SafeRevertOptions {
  targets: RevertTarget[];
  mode: "all_or_nothing" | "skip_touched";
  /**
   * When the work's record was written. A row changed after this was touched
   * by someone else. Null ⇒ no edit detection (a legacy record with no stamp).
   */
  touchedSince?: Date | null;
  /**
   * The proposal the rows must name as `source_proposal_id`. A row naming a
   * DIFFERENT proposal is refused as `not_owned`; one that names none is
   * judged on the actor's own right (`theirs-to-undo.ts`).
   */
  sourceProposalId?: string | null;
  /** The session the work ran in — its `produced` edges to retired entities go too. */
  sessionId?: string | null;
  /**
   * Sessions the same work created and ALREADY retired through the one close
   * door. A session's terminal status is never stamped here (that door owns
   * it, `session-terminal-one-door` tripwire); these are only excluded from
   * the "something else uses the project" check.
   */
  ownSessionIds?: string[];
  /** The session's subject entity — the edge a project spawn wrote to it is its own. */
  subjectEntityId?: string | null;
  /** The enclosing multi-proposal pass, when there is one (see `RevertPass`). */
  touchedByPass?: RevertPass | null;
  /**
   * Extra writes that must land in the SAME transaction, given what this undo
   * retired. A throw rolls the whole undo back.
   */
  alsoInTransaction?: (
    tx: RevertTransaction,
    result: SafeRevertResult
  ) => Promise<void>;
  /**
   * Who the undo is for: the links it removes go through THE link door
   * (`links-service.ts`), which owes their `link.delete.completed`
   * (reason `undo`) in this transaction and names this person.
   */
  actor: LinkActor;
  /**
   * The targets come from the run itself, in memory, not from a stored record:
   * a plan that stopped takes back what it just made. Whose they are is then
   * already answered. Never set it for a record read back from a row.
   */
  madeByThisRun?: boolean;
  database?: Database;
}

/**
 * Timestamps come from two clocks (Postgres `now()` in microseconds, JS `Date`
 * in milliseconds) and the record is stamped at the end of the same request
 * that created the rows. A row is only "changed since" when it moved more than
 * this after the stamp.
 */
export const TOUCH_TOLERANCE_MS = 1000;

interface InspectContext {
  since: Date | null;
  sourceProposalId: string | null;
  relationIds: string[];
  facetIds: string[];
  /**
   * Sessions the SAME work created and has already retired through the one
   * close door (`completeFocusSession`) — not a "use" of a project it retires.
   */
  sessionIds: string[];
  /** Sessions whose row THIS undo puts back. */
  patchedSessionIds: string[];
  /** Links retired by THIS undo — never a "use" of a project it also retires. */
  linkIds: string[];
  /** Bindings revoked by THIS undo — never a "use" of a cell it also retires. */
  rendererBindingIds: string[];
  sessionId: string | null;
  subjectEntityId: string | null;
  pass: RevertPass | null;
  actor: LinkActor;
  /** The door's link writes this undo made: their after-commit runs once it commits. */
  linkWrites: LinkWrite[];
}

function changedAfter(ts: Date | null | undefined, since: Date | null) {
  return !!since && !!ts && ts.getTime() > since.getTime() + TOUCH_TOLERANCE_MS;
}

/** The bump came from this pass's own earlier write (see `RevertPass`). */
function bumpedByPass(
  entityId: string,
  ts: Date | null | undefined,
  ctx: InspectContext
): boolean {
  return (
    !!ctx.pass &&
    !!ts &&
    ctx.pass.entityIds.has(entityId) &&
    ts.getTime() >= ctx.pass.startedAt.getTime() - TOUCH_TOLERANCE_MS
  );
}

function foreignLineage(
  rowLineage: string | null | undefined,
  ctx: InspectContext
): boolean {
  return (
    !!ctx.sourceProposalId &&
    !!rowLineage &&
    rowLineage !== ctx.sourceProposalId
  );
}

function skip(
  target: RevertTarget,
  reason: RevertSkipReason,
  detail: string
): RevertSkip {
  return { target, reason, detail };
}

async function inspectEntity(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "entity" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({
      deletedAt: entities.deletedAt,
      updatedAt: entities.updatedAt,
      sourceProposalId: entities.sourceProposalId,
    })
    .from(entities)
    .where(eq(entities.id, target.id))
    .for("update");
  if (!row) return skip(target, "not_found", "the entity no longer exists");
  if (row.deletedAt) {
    return skip(target, "already_reverted", "the entity is already deleted");
  }
  if (foreignLineage(row.sourceProposalId, ctx)) {
    return skip(target, "not_owned", "the entity was created by other work");
  }
  if (
    changedAfter(row.updatedAt, ctx.since) &&
    !bumpedByPass(target.id, row.updatedAt, ctx)
  ) {
    return skip(
      target,
      "edited_since",
      "the entity was edited after it was created"
    );
  }
  if (ctx.since) {
    const relationConditions = [
      or(
        eq(relations.sourceEntityId, target.id),
        eq(relations.targetEntityId, target.id)
      ),
      gt(
        relations.createdAt,
        new Date(ctx.since.getTime() + TOUCH_TOLERANCE_MS)
      ),
    ];
    if (ctx.relationIds.length > 0) {
      relationConditions.push(not(inArray(relations.id, ctx.relationIds)));
    }
    const [linked] = await reader
      .select({ n: count() })
      .from(relations)
      .where(and(...relationConditions, liveRelationWhere()));
    if ((linked?.n ?? 0) > 0) {
      return skip(
        target,
        "in_use",
        "the entity was linked to something else since"
      );
    }
    const facetConditions = [
      eq(entityFacets.entityId, target.id),
      isNull(entityFacets.deletedAt),
      gt(
        entityFacets.createdAt,
        new Date(ctx.since.getTime() + TOUCH_TOLERANCE_MS)
      ),
    ];
    if (ctx.facetIds.length > 0) {
      facetConditions.push(not(inArray(entityFacets.id, ctx.facetIds)));
    }
    const [roles] = await reader
      .select({ n: count() })
      .from(entityFacets)
      .where(and(...facetConditions));
    if ((roles?.n ?? 0) > 0) {
      return skip(target, "in_use", "the entity was given a new role since");
    }
  }
  return null;
}

async function inspectRelation(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "relation" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({ sourceProposalId: relations.sourceProposalId })
    .from(relations)
    .where(eq(relations.id, target.id))
    .for("update");
  // Relations are hard-deleted, so an absent row is indistinguishable from
  // one an earlier revert removed. Either way there is nothing left to undo.
  if (!row) return skip(target, "already_reverted", "the link is already gone");
  if (foreignLineage(row.sourceProposalId, ctx)) {
    return skip(target, "not_owned", "the link was created by other work");
  }
  return null;
}

async function inspectFacet(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "facet" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({
      deletedAt: entityFacets.deletedAt,
      updatedAt: entityFacets.updatedAt,
      sourceProposalId: entityFacets.sourceProposalId,
    })
    .from(entityFacets)
    .where(eq(entityFacets.id, target.id))
    .for("update");
  if (!row) return skip(target, "not_found", "the role no longer exists");
  if (row.deletedAt) {
    return skip(target, "already_reverted", "the role is already removed");
  }
  if (foreignLineage(row.sourceProposalId, ctx)) {
    return skip(target, "not_owned", "the role was attached by other work");
  }
  if (changedAfter(row.updatedAt, ctx.since)) {
    return skip(
      target,
      "edited_since",
      "the role was edited after it was attached"
    );
  }
  return null;
}

async function inspectAutomation(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "automation" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({ status: automations.status, updatedAt: automations.updatedAt })
    .from(automations)
    .where(eq(automations.id, target.id))
    .for("update");
  if (!row) return skip(target, "not_found", "the automation no longer exists");
  if (row.status === "archived") {
    return skip(
      target,
      "already_reverted",
      "the automation is already archived"
    );
  }
  const [runs] = await reader
    .select({ n: count() })
    .from(automationRuns)
    .where(eq(automationRuns.automationId, target.id));
  if ((runs?.n ?? 0) > 0) {
    return skip(target, "in_use", "the automation has already run");
  }
  // Born draft or (approved) active; any move since stamps `updatedAt`.
  if (changedAfter(row.updatedAt, ctx.since)) {
    return skip(
      target,
      "edited_since",
      "the automation was changed after it was created"
    );
  }
  return null;
}

async function inspectSkillRow(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "skill" | "rule" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const noun = target.kind === "rule" ? "rule" : "skill";
  const [row] = await reader
    .select({ status: skills.status, updatedAt: skills.updatedAt })
    .from(skills)
    .where(eq(skills.id, target.id))
    .for("update");
  if (!row) return skip(target, "not_found", `the ${noun} no longer exists`);
  if (row.status === "inactive") {
    return skip(target, "already_reverted", `the ${noun} is already inactive`);
  }
  if (changedAfter(row.updatedAt, ctx.since)) {
    return skip(
      target,
      "edited_since",
      `the ${noun} was changed after it was created`
    );
  }
  return null;
}

/** A playbook that has RUN is somebody's history; a draft still untouched is not. */
async function inspectPlaybook(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "playbook" }>
): Promise<RevertSkip | null> {
  const [runs] = await reader
    .select({ n: count() })
    .from(playbookRuns)
    .where(eq(playbookRuns.playbookId, target.id));
  if ((runs?.n ?? 0) > 0) {
    return skip(target, "in_use", "the playbook has already run");
  }
  const [row] = await reader
    .select({ id: playbooks.id, status: playbooks.status })
    .from(playbooks)
    .where(eq(playbooks.id, target.id))
    .for("update");
  // Still the draft the promote minted, and still present.
  if (!row || row.status !== "draft") {
    return skip(
      target,
      "in_use",
      "the playbook is no longer the untouched draft"
    );
  }
  return null;
}

/** A list someone has since edited (renamed, re-filtered, re-scoped) is theirs now. */
async function inspectView(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "view" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({
      id: views.id,
      updatedAt: views.updatedAt,
      documentId: views.documentId,
    })
    .from(views)
    .where(eq(views.id, target.id))
    .for("update");
  if (!row) return skip(target, "already_reverted", "the list is already gone");
  // A canvas view owns a document + blobs, which only the view door removes.
  if (row.documentId) {
    return skip(target, "in_use", "the list has a canvas document of its own");
  }
  if (changedAfter(row.updatedAt, ctx.since)) {
    return skip(
      target,
      "edited_since",
      "the list was changed after it was created"
    );
  }
  return null;
}

/**
 * A generated cell is the work's to retire only while it is exactly what the
 * work made (not edited since) and nothing else shows it: no binding other
 * than the ones this same undo revokes, and no bento tile.
 */
async function inspectCell(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "cell" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({
      id: widgetDefinitions.id,
      typeKey: widgetDefinitions.typeKey,
      updatedAt: widgetDefinitions.updatedAt,
    })
    .from(widgetDefinitions)
    .where(eq(widgetDefinitions.id, target.id))
    .for("update");
  if (!row) return skip(target, "already_reverted", "the cell is already gone");
  if (changedAfter(row.updatedAt, ctx.since)) {
    return skip(
      target,
      "edited_since",
      "the cell was changed after it was created"
    );
  }
  const bindingConditions = [
    isNull(rendererBindings.revokedAt),
    or(
      drizzleSql`${rendererBindings.ref}->>'cellKey' = ${row.typeKey}`,
      drizzleSql`${rendererBindings.ref}->'props'->>'typeKey' = ${row.typeKey}`
    ),
  ];
  if (ctx.rendererBindingIds.length > 0) {
    bindingConditions.push(
      not(inArray(rendererBindings.id, ctx.rendererBindingIds))
    );
  }
  const [bound] = await reader
    .select({ n: count() })
    .from(rendererBindings)
    .where(and(...bindingConditions));
  if ((bound?.n ?? 0) > 0) {
    return skip(target, "in_use", "a page still shows the cell");
  }
  const [placed] = await reader
    .select({ n: count() })
    .from(views)
    .where(
      // A cell tile in either spelling: legacy `widgetType`, the one Block's `cellKey`.
      drizzleSql`jsonb_path_exists(coalesce(${views.config}, '{}'::jsonb), '$.blocks[*] ? (@.widgetType == $key || @.cellKey == $key)', jsonb_build_object('key', ${row.typeKey}::text))`
    );
  if ((placed?.n ?? 0) > 0) {
    return skip(target, "in_use", "a dashboard places the cell");
  }
  return null;
}

/** A binding somebody replaced (or revoked) since is no longer the work's. */
async function inspectRendererBinding(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "renderer_binding" }>
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({ id: rendererBindings.id, revokedAt: rendererBindings.revokedAt })
    .from(rendererBindings)
    .where(eq(rendererBindings.id, target.id))
    .for("update");
  if (!row) return skip(target, "not_found", "the binding no longer exists");
  if (row.revokedAt) {
    return skip(
      target,
      "already_reverted",
      "the page no longer shows this cell (it was replaced or cleared)"
    );
  }
  return null;
}

/**
 * A project is in use the moment anything ELSE points at it: another session
 * scoped to it, or any link that is not its own lineage edge.
 */
async function inspectProject(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "project" }>,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  const id = target.id;
  const inUse = skip(target, "in_use", "something else uses the project");
  const otherSessionConditions = [eq(focusSessions.projectId, id)];
  if (ctx.sessionId) {
    otherSessionConditions.push(ne(focusSessions.id, ctx.sessionId));
  }
  // Sessions this SAME undo retires (a plan's own sessions) are not a use.
  if (ctx.sessionIds.length > 0) {
    otherSessionConditions.push(not(inArray(focusSessions.id, ctx.sessionIds)));
  }
  const [otherSessions] = await reader
    .select({ n: count() })
    .from(focusSessions)
    .where(and(...otherSessionConditions));
  if ((otherSessions?.n ?? 0) > 0) return inUse;
  const otherLinkConditions = [
    eq(links.toType, "project"),
    eq(links.toId, id),
    ne(links.linkType, "promoted_to"),
  ];
  if (ctx.linkIds.length > 0) {
    otherLinkConditions.push(not(inArray(links.id, ctx.linkIds)));
  }
  const [otherLinks] = await reader
    .select({ n: count() })
    .from(links)
    .where(and(...otherLinkConditions));
  if ((otherLinks?.n ?? 0) > 0) return inUse;
  const outboundConditions = [
    eq(links.fromType, "project"),
    eq(links.fromId, id),
  ];
  const ownSubjectEntityId = target.subjectEntityId ?? ctx.subjectEntityId;
  if (ownSubjectEntityId) {
    // Exclude the subject edge the spawn itself wrote — counting it made every
    // spawn from a subject-bound session unrevertable.
    outboundConditions.push(
      not(
        and(
          eq(links.linkType, "targets"),
          eq(links.toType, "entity"),
          eq(links.toId, ownSubjectEntityId)
        )!
      )
    );
  }
  const [outbound] = await reader
    .select({ n: count() })
    .from(links)
    .where(and(...outboundConditions));
  if ((outbound?.n ?? 0) > 0) return inUse;
  const [row] = await reader
    .select({ id: projects.id, status: projects.status })
    .from(projects)
    .where(eq(projects.id, id))
    .for("update");
  if (!row || row.status !== "active") return inUse;
  return null;
}

async function inspectLink(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "link" }>
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({ id: links.id })
    .from(links)
    .where(eq(links.id, target.id))
    .for("update");
  // Hard-deleted like a relation: absent means nothing left to undo.
  if (!row) return skip(target, "already_reverted", "the link is already gone");
  return null;
}

/**
 * `project --uses--> space` is an index: another session of the project in
 * that space needs it, and a purpose a person wrote on it is theirs. The
 * sessions this undo moves back out are not a use.
 */
async function usesEdgeStillNeeded(
  tx: RevertTransaction,
  linkId: string,
  ctx: InspectContext
): Promise<boolean> {
  const [edge] = await tx
    .select()
    .from(links)
    .where(and(eq(links.id, linkId), liveLinkWhere()));
  if (
    edge?.linkType !== "uses" ||
    edge.fromType !== "project" ||
    edge.toType !== "workspace"
  )
    return false;
  if ((edge.metadata as { purpose?: unknown } | null)?.purpose) return true;
  const [others] = await tx
    .select({ n: count() })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.projectId, edge.fromId),
        eq(focusSessions.workspaceId, edge.toId),
        ctx.patchedSessionIds.length > 0
          ? not(inArray(focusSessions.id, ctx.patchedSessionIds))
          : undefined
      )
    );
  return (others?.n ?? 0) > 0;
}

async function inspectProperty(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "property" | "entity_body" }>
): Promise<RevertSkip | null> {
  if (target.kind === "property" && target.facetId) {
    const [role] = await reader
      .select({
        properties: entityFacets.properties,
        deletedAt: entityFacets.deletedAt,
      })
      .from(entityFacets)
      .where(eq(entityFacets.id, target.facetId))
      .for("update");
    if (!role || role.deletedAt)
      return skip(target, "not_found", "the record no longer wears this role");
    return inspectKey(target, role.properties);
  }
  const [row] = await reader
    .select({
      properties: entities.properties,
      documentId: entities.documentId,
      deletedAt: entities.deletedAt,
    })
    .from(entities)
    .where(eq(entities.id, target.entityId))
    .for("update");
  if (!row || row.deletedAt) {
    return skip(target, "not_found", "the entity no longer exists");
  }
  if (target.kind === "entity_body") {
    if ((row.documentId ?? null) !== target.documentId) {
      return skip(
        target,
        "edited_since",
        "the entity's body was changed since"
      );
    }
    // Re-attach the previous body only while that document still exists —
    // never a link to a deleted document.
    if (target.previousDocumentId) {
      const [previous] = await reader
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.id, target.previousDocumentId),
            isNull(documents.deletedAt)
          )
        )
        .limit(1);
      if (!previous) {
        return skip(
          target,
          "not_found",
          "the previous body document no longer exists"
        );
      }
      // ...and only while nothing else took it since (FB1020 review M10): the
      // attach door's ownership rule. Re-linking a document that is now the
      // body of another entity (or a view's canvas) would make it the body
      // of two objects, shown to both audiences and edited through both.
      if (
        await documentOwnedByAnotherObject(
          reader,
          target.previousDocumentId,
          target.entityId
        )
      ) {
        return skip(
          target,
          "edited_since",
          "the previous body is now the body of another object"
        );
      }
    }
    return null;
  }
  return inspectKey(target, row.properties);
}

/** A key is put back only while it still holds what the run left there. */
function inspectKey(
  target: Extract<RevertTarget, { kind: "property" }>,
  properties: unknown
): RevertSkip | null {
  const props = (properties ?? {}) as Record<string, unknown>;
  if (target.absentAfter) {
    return Object.prototype.hasOwnProperty.call(props, target.key)
      ? skip(target, "edited_since", `"${target.key}" was set again since`)
      : null;
  }
  const current = props[target.key];
  return JSON.stringify(current) === JSON.stringify(target.after)
    ? null
    : skip(target, "edited_since", `"${target.key}" was edited since`);
}

async function inspectRowPatch(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "row_patch" }>
): Promise<RevertSkip | null> {
  const columns = rowPatchColumns(target);
  if (!columns) {
    return skip(
      target,
      "not_owned",
      `the record names a ${target.table} field an update never writes`
    );
  }
  const { table } = ROW_PATCH_COLUMNS[target.table];
  const tableColumns = table as unknown as Record<string, AnyPgColumn>;
  const [row] = await reader
    .select(Object.fromEntries(columns.map((c) => [c, tableColumns[c]!])))
    .from(table)
    .where(eq((table as typeof skills).id, target.id))
    .for("update");
  if (!row) {
    return skip(target, "not_found", `the ${target.table} no longer exists`);
  }
  const current = row as Record<string, unknown>;
  const changed = columns.filter(
    (c) => stableJson(current[c]) !== stableJson(target.after[c])
  );
  return changed.length === 0
    ? null
    : skip(
        target,
        "edited_since",
        `the ${target.table}'s ${changed.join(", ")} was edited since`
      );
}

async function inspectEntityField(
  reader: Reader,
  target: Extract<RevertTarget, { kind: "entity_field" }>
): Promise<RevertSkip | null> {
  const [row] = await reader
    .select({
      title: entities.title,
      preview: entities.preview,
      homeWorkspaceId: entities.homeWorkspaceId,
      deletedAt: entities.deletedAt,
    })
    .from(entities)
    .where(eq(entities.id, target.entityId))
    .for("update");
  if (!row || row.deletedAt) {
    return skip(target, "not_found", "the entity no longer exists");
  }
  return (row[target.field] ?? null) === target.after
    ? null
    : skip(
        target,
        "edited_since",
        `the ${entityFieldApiName(target.field)} was edited since`
      );
}

async function inspect(
  reader: Reader,
  target: RevertTarget,
  ctx: InspectContext
): Promise<RevertSkip | null> {
  switch (target.kind) {
    case "entity":
      return inspectEntity(reader, target, ctx);
    case "relation":
      return inspectRelation(reader, target, ctx);
    case "facet":
      return inspectFacet(reader, target, ctx);
    case "automation":
      return inspectAutomation(reader, target, ctx);
    case "skill":
    case "rule":
      return inspectSkillRow(reader, target, ctx);
    case "playbook":
      return inspectPlaybook(reader, target);
    case "view":
      return inspectView(reader, target, ctx);
    case "cell":
      return inspectCell(reader, target, ctx);
    case "renderer_binding":
      return inspectRendererBinding(reader, target);
    case "project":
      return inspectProject(reader, target, ctx);
    case "link":
      return inspectLink(reader, target);
    case "property":
    case "entity_body":
      return inspectProperty(reader, target);
    case "entity_field":
      return inspectEntityField(reader, target);
    case "row_patch":
      return inspectRowPatch(reader, target);
  }
}

/** Links go before the rows they connect; property restores before any delete. */
const APPLY_ORDER: Record<RevertTarget["kind"], number> = {
  relation: 0,
  link: 0,
  facet: 1,
  property: 2,
  entity_field: 2,
  row_patch: 2,
  entity_body: 3,
  entity: 4,
  rule: 5,
  automation: 6,
  skill: 7,
  playbook: 8,
  view: 8,
  // A binding is revoked before the cell it shows is retired.
  renderer_binding: 8,
  cell: 9,
  project: 9,
};

async function apply(
  tx: RevertTransaction,
  target: RevertTarget,
  ctx: InspectContext
): Promise<void> {
  const now = new Date();
  switch (target.kind) {
    case "relation":
      await tx.delete(relations).where(eq(relations.id, target.id));
      return;
    case "facet":
      await tx
        .update(entityFacets)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(eq(entityFacets.id, target.id), isNull(entityFacets.deletedAt))
        );
      return;
    case "property": {
      if (target.facetId) {
        // A role's status is moved through its own door and never recorded
        // here (`stampFacetUpdate`): its columns stay.
        const [role] = await tx
          .select({ properties: entityFacets.properties })
          .from(entityFacets)
          .where(eq(entityFacets.id, target.facetId))
          .limit(1);
        const fields = {
          ...((role?.properties ?? {}) as Record<string, unknown>),
        };
        if (target.absentBefore) delete fields[target.key];
        else fields[target.key] = target.before;
        await tx
          .update(entityFacets)
          .set({ properties: fields, updatedAt: now })
          .where(eq(entityFacets.id, target.facetId));
        return;
      }
      const [row] = await tx
        .select({
          properties: entities.properties,
          profileId: entities.profileId,
          workspaceId: entities.workspaceId,
        })
        .from(entities)
        .where(eq(entities.id, target.entityId))
        .limit(1);
      const next = { ...((row?.properties ?? {}) as Record<string, unknown>) };
      if (target.absentBefore) delete next[target.key];
      else next[target.key] = target.before;
      // Undoing a write to the LIFECYCLE key restores the columns too (they
      // are the truth; `properties[slug]` is only the read projection), in the
      // same statement, so the two can never disagree after a revert.
      const lifecycle = row?.profileId
        ? await new ProfileResolutionService(db).getEffectiveLifecycle(
            row.profileId,
            row.workspaceId
          )
        : null;
      const restoredColumns =
        lifecycle && lifecycle.propertySlug === target.key
          ? columnsForValue(
              lifecycle,
              target.absentBefore ? null : target.before
            )
          : null;
      await tx
        .update(entities)
        .set({
          properties: next,
          ...(restoredColumns && {
            status: restoredColumns.status,
            statusCategory: restoredColumns.statusCategory,
          }),
          updatedAt: now,
        })
        .where(eq(entities.id, target.entityId));
      return;
    }
    case "entity_field":
      await tx
        .update(entities)
        .set({ [target.field]: target.before, updatedAt: now })
        .where(eq(entities.id, target.entityId));
      return;
    case "entity_body":
      await tx
        .update(entities)
        .set({
          documentId: target.previousDocumentId ?? null,
          updatedAt: now,
        })
        .where(
          and(
            eq(entities.id, target.entityId),
            target.documentId
              ? eq(entities.documentId, target.documentId)
              : isNull(entities.documentId)
          )
        );
      return;
    case "entity":
      await tx
        .update(entities)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(entities.id, target.id), isNull(entities.deletedAt)));
      if (ctx.sessionId) {
        // The session did not produce it any more.
        ctx.linkWrites.push(
          await deleteLinks(
            tx,
            {
              edge: {
                fromType: "session",
                fromId: ctx.sessionId,
                toType: "entity",
                toId: target.id,
                linkType: "produced",
              },
            },
            { actor: ctx.actor, reason: "undo" }
          )
        );
      }
      return;
    case "automation":
      await setAutomationStatus(tx, {
        id: target.id,
        from: AUTOMATION_STATUSES,
        to: "archived",
        set: { updatedAt: now },
      });
      return;
    case "skill":
    case "rule":
      await tx
        .update(skills)
        .set({ status: "inactive", updatedAt: now })
        .where(eq(skills.id, target.id));
      return;
    case "playbook": {
      const [before] = await tx
        .select({
          status: playbooks.status,
          workspaceId: playbooks.workspaceId,
          createdBy: playbooks.createdBy,
        })
        .from(playbooks)
        .where(eq(playbooks.id, target.id))
        .limit(1);
      await tx
        .update(playbooks)
        .set({ status: "archived", updatedAt: now })
        .where(eq(playbooks.id, target.id));
      // The status moved: its fact is owed in this same transaction (the
      // sweeper delivers it). Its start rules are retired by it, as the owner.
      if (before)
        await owePlaybookStatusChanges(tx, {
          changes: [
            { playbookId: target.id, from: before.status, to: "archived" },
          ],
          userId: before.createdBy,
          workspaceId: before.workspaceId,
        });
      return;
    }
    case "view":
      await tx.delete(views).where(eq(views.id, target.id));
      return;
    case "renderer_binding":
      // A tombstone, like every unbind (`revokeRendererBinding`): the page
      // falls back to its next rung, the row stays as history.
      await tx
        .update(rendererBindings)
        .set({ revokedAt: now })
        .where(
          and(
            eq(rendererBindings.id, target.id),
            isNull(rendererBindings.revokedAt)
          )
        );
      return;
    case "cell":
      // The work CREATED this row and nothing shows it (inspected above):
      // retired whole, so the same proposal can be made again.
      await tx
        .delete(widgetDefinitions)
        .where(eq(widgetDefinitions.id, target.id));
      return;
    case "project":
      await tx
        .update(projects)
        .set({ status: "archived", updatedAt: now })
        .where(eq(projects.id, target.id));
      return;
    case "link": {
      // An index edge something else needs since is kept: the rest of the undo
      // stands on its own.
      if (await usesEdgeStillNeeded(tx, target.id, ctx)) return;
      const write = await deleteLinks(
        tx,
        { ids: [target.id] },
        { actor: ctx.actor, reason: "undo" }
      );
      ctx.linkWrites.push(write);
      const removed = write.rows[0];
      // A reverted `project --uses--> workspace` edge takes the project's
      // goals' pillar edges to that space with it, as the unlink door does.
      if (
        removed?.linkType === "uses" &&
        removed.fromType === "project" &&
        removed.toType === "workspace"
      ) {
        ctx.linkWrites.push(
          await removeProjectPillarEdges(
            tx,
            { projectId: removed.fromId, workspaceId: removed.toId },
            { actor: ctx.actor, reason: "undo" }
          )
        );
      }
      return;
    }
    case "row_patch": {
      // `inspectRowPatch` already refused a record naming a column outside
      // the allowlist, so every key written here is one an update writes.
      const columns = rowPatchColumns(target) ?? [];
      const { table } = ROW_PATCH_COLUMNS[target.table];
      await tx
        .update(table)
        .set({
          ...Object.fromEntries(columns.map((c) => [c, target.before[c]])),
          updatedAt: now,
        } as never)
        .where(eq((table as typeof skills).id, target.id));
      return;
    }
  }
}

export async function safeRevert(
  opts: SafeRevertOptions
): Promise<SafeRevertResult> {
  const database = opts.database ?? db;
  const ctx: InspectContext = {
    since: opts.touchedSince ?? null,
    sourceProposalId: opts.sourceProposalId ?? null,
    relationIds: opts.targets.flatMap((t) =>
      t.kind === "relation" ? [t.id] : []
    ),
    facetIds: opts.targets.flatMap((t) => (t.kind === "facet" ? [t.id] : [])),
    sessionIds: opts.ownSessionIds ?? [],
    patchedSessionIds: opts.targets.flatMap((t) =>
      t.kind === "row_patch" && t.table === "focus_session" ? [t.id] : []
    ),
    linkIds: opts.targets.flatMap((t) => (t.kind === "link" ? [t.id] : [])),
    rendererBindingIds: opts.targets.flatMap((t) =>
      t.kind === "renderer_binding" ? [t.id] : []
    ),
    sessionId: opts.sessionId ?? null,
    subjectEntityId: opts.subjectEntityId ?? null,
    pass: opts.touchedByPass ?? null,
    actor: opts.actor,
    linkWrites: [],
  };

  // Asked of each thing's own row, before the transaction (the rights are read
  // on the pod's own connection): the record names it, it does not grant it.
  const notTheirs = opts.madeByThisRun
    ? new Set<RevertTarget>()
    : await notTheirsToUndo(database, opts.targets, {
        userId: opts.actor.userId,
        sourceProposalId: ctx.sourceProposalId,
      });

  const result = await database.transaction(async (tx) => {
    // Checked on the transaction, rows locked: nothing can change a target
    // between the verdict and the write.
    const untouched: RevertTarget[] = [];
    const skipped: RevertSkip[] = [];
    for (const target of opts.targets) {
      // A body that is gone, or another record's since, says that first.
      const refusal =
        notTheirs.has(target) && target.kind !== "entity_body"
          ? skip(target, "not_owned", "it is not yours to change")
          : ((await inspect(tx, target, ctx)) ??
            (notTheirs.has(target)
              ? skip(
                  target,
                  "not_owned",
                  "a body is put back by somebody who may attach it"
                )
              : null));
      if (refusal) skipped.push(refusal);
      else untouched.push(target);
    }

    if (opts.mode === "all_or_nothing" && skipped.length > 0) {
      return { reverted: [], skipped };
    }

    const ordered = [...untouched].sort(
      (a, b) => APPLY_ORDER[a.kind] - APPLY_ORDER[b.kind]
    );
    for (const target of ordered) {
      await apply(tx, target, ctx);
    }
    const result: SafeRevertResult = { reverted: ordered, skipped };
    await opts.alsoInTransaction?.(tx, result);
    return result;
  });
  // The links it removed: their events, now the undo has committed (a
  // rolled-back undo leaves no write here: `linkWrites` is only read after).
  await mergeLinkWrites(...ctx.linkWrites).afterCommit();
  await tearDownArchivedPlaybooks(database, result.reverted);
  return result;
}

/**
 * An archived playbook is not live, so neither is what fires it: the SAME
 * pass the archive doors run (`playbooksRouter.archive`) retires its
 * activator rules, its schedule among them. After the commit, because it
 * reads the playbook's committed status. Without it, an undo archived the
 * playbook and its schedule kept firing.
 */
async function tearDownArchivedPlaybooks(
  database: Database,
  reverted: RevertTarget[]
): Promise<void> {
  const ids = reverted.flatMap((t) => (t.kind === "playbook" ? [t.id] : []));
  if (ids.length === 0) return;
  const { convergePlaybookActivatorsSafely } =
    await import("../playbooks/playbook-activators.js");
  const rows = await database
    .select({ id: playbooks.id, createdBy: playbooks.createdBy })
    .from(playbooks)
    .where(inArray(playbooks.id, ids));
  for (const row of rows) {
    await convergePlaybookActivatorsSafely({
      playbookId: row.id,
      userId: row.createdBy,
    });
  }
}
