/**
 * REMOVE MANY RECORDS WITH ONE APPROVAL (`entity/delete_pack`).
 *
 * An agent could only propose deletions one by one, so what a large import
 * brought in (thousands of records) could not be taken out: the pending cap is
 * 10 requests, and nobody approves 6,400. This is the delete door's twin of
 * `updateEntities`: the same item pack, the same review, one act.
 *
 *   FILE (`proposeEntityDeletions`): every record is checked (live, in the
 *     person's write floor, theirs to remove, inside the calling key's grant);
 *     what fails is left out with a count. The rest is ONE pending request,
 *     always: nothing is removed here, whoever calls.
 *   APPROVE (`applyDeletePack`, the `entity/delete_pack` executor): chunk by
 *     chunk, each chunk ONE transaction holding its rows: checked again, then
 *     soft-deleted together with their outcomes on the request. So a chunk is
 *     wholly done or not at all, a second run skips what is done, and undo
 *     knows exactly what this act removed. Each chunk also holds the request:
 *     one rejected or withdrawn meanwhile stops there, and says how far it got.
 *     A large pack goes through the
 *     approval worker (`approval-runs.ts`), which reports its progress.
 *   UNDO (`restoreDeletePack`): the records this act removed come back
 *     together, only where they are still as it left them.
 *
 * ONE ACT, ONE LINE: no fact is owed per record, so no automation, webhook,
 * notification or history line fires per record. The request (filed, approved,
 * undone) is the line. The search index follows by its own per-record job.
 *
 * STATED LIMITS: a peer device that mirrors this pod hears of a removal by the
 * per-record fact, so it keeps these records until it reads them again; and a
 * rule on "a record was deleted" does not run for them.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  DELETE_PACK_MAX_ITEMS,
  DELETE_PACK_NAME_MAX,
  DELETE_PACK_SCHEMA,
  countDeletePackKinds,
  isItemRejected,
  readDeletePack,
  readItemOutcomes,
  type DeletePackData,
  type DeletePackItem,
  type DeletePackKeptReason,
  type DeletePackKindCount,
  type DeletePackSynced,
  outcomesAfterRestore,
  removedByDeletePack,
  type RemovedRecord,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import {
  FAILURE_HANDLING_KEY,
  failureHandlingStamp,
  readFailureHandling,
} from "@synap-core/types/proposals/failure-handling";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import {
  db,
  and,
  drizzleSql,
  entities,
  entityExternalLinks,
  eq,
  getRequestGrant,
  inArray,
  isFullAccessGrant,
  isNotNull,
  isNull,
  ne,
  personChangedRecordsSince,
  profiles,
  proposals,
  ProposalStatus,
  teamRoleAllows,
} from "@synap/database";
import { liveRelationWhere, relations } from "@synap/database/schema";
import { enqueueSearchIndex, getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import type { Context } from "../../context.js";
import type { MaterializeProgress } from "../../utils/materialize-composite.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
} from "../../utils/permission-check.js";
import { mayDecideOnRecord } from "../../utils/record-write-rule.js";
import { auditLog } from "../../utils/audit-log.js";
import { keepRowAsRecorded } from "../../routers/proposals/failure-classification.js";
import { AUTO_APPLY_KEY } from "../proposals/auto-apply-failed.js";
import { readLatestApprovalRun } from "../proposals/approval-runs.js";
import {
  recordItemOutcomes,
  withProposalApplyLock,
} from "../proposals/item-pack.js";
import { readableLinks } from "../places/own-links.js";
import { DIRECT_IMPORT_CONNECTION_ID } from "../../utils/entity-link-idempotency.js";
import type { UpdateEntitiesSource } from "./update-entities.js";

const logger = createLogger({ module: "delete-pack" });

/** Records one transaction removes, or puts back. */
export const DELETE_PACK_CHUNK = 200;
/** Search jobs, or grant reads, in flight at once: well under the pool. */
const AT_ONCE = 10;
/** Ids named per reason in an answer; the count says the rest. */
const IDS_SHOWN = 20;

/**
 * Each record's live projects (`belongs_to_project`, the rule
 * `projectIdsOfRecord` uses), sorted, in one read per chunk. A record in none
 * is absent from the map.
 */
async function liveProjectsOf(
  ids: readonly string[]
): Promise<Map<string, string[]>> {
  const projects = new Map<string, Set<string>>();
  for (const chunk of chunksOf(ids, 1_000)) {
    const edges = await db
      .select({
        entityId: relations.sourceEntityId,
        projectId: relations.targetEntityId,
      })
      .from(relations)
      .where(
        and(
          eq(relations.type, "belongs_to_project"),
          inArray(relations.sourceEntityId, chunk),
          liveRelationWhere()
        )
      );
    for (const { entityId, projectId } of edges) {
      if (!entityId || !projectId) continue;
      const set = projects.get(entityId) ?? new Set<string>();
      set.add(projectId);
      projects.set(entityId, set);
    }
  }
  return new Map([...projects].map(([id, set]) => [id, [...set].sort()]));
}

function chunksOf<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

interface RecordRow {
  id: string;
  type: string | null;
  userId: string;
  workspaceId: string | null;
}

/**
 * May `userId` remove this record? The rule of the single delete, asked once
 * per place: in its space, what their team role answers for deleting a record
 * (`teamRoleAllows`); in no space, its owner or a pod admin. `decidedIn`: the
 * space whose own approval ladder already let this person decide the request,
 * as for a single deletion.
 *
 * `filing`: the request is being filed, and filing is asking. So a role that
 * ASKS FIRST may put the record in the request (an owner or a role told to go
 * ahead decides it), as it may ask for a single deletion. An AI's request
 * stays at going ahead: an agent never exceeds its person's no-ask answers. A
 * role on Viewer never deletes (`VIEWER_NEVER_ACTS`), so it never asks to.
 */
function removalRule(
  userId: string,
  opts: { decidedIn?: string | null; filing?: { byAgent: boolean } } = {}
) {
  const { decidedIn, filing } = opts;
  const asked = new Map<string, Promise<boolean>>();
  const ask = async (row: RecordRow): Promise<boolean> => {
    if (row.workspaceId) {
      if (row.workspaceId === decidedIn) return true;
      const held = await teamRoleAllows({
        db,
        userId,
        workspaceId: row.workspaceId,
        act: "record.delete",
      });
      if (held.allowed) return true;
      return !!filing && !filing.byAgent && held.answer === "asks_first";
    }
    try {
      await mayDecideOnRecord(row, userId, "record.delete");
      return true;
    } catch (err) {
      if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
      throw err;
    }
  };
  return (row: RecordRow): Promise<boolean> => {
    const place = row.workspaceId ?? `owner:${row.userId}`;
    let answer = asked.get(place);
    if (!answer) asked.set(place, (answer = ask(row)));
    return answer;
  };
}

// ── File ─────────────────────────────────────────────────────────────────────

export interface ProposeEntityDeletionsParams {
  ctx: Context;
  ids: readonly string[];
  agentUserId?: string | null;
  source?: UpdateEntitiesSource;
  reasoning?: string;
}

export interface ProposeEntityDeletionsResult {
  status: "proposed" | "nothing_to_remove";
  /** The ONE request, absent when no record could be asked for. */
  proposalId?: string;
  reviewUrl?: string;
  /** Records the request holds, and by kind. */
  count: number;
  kinds: DeletePackKindCount[];
  /** Records left out, by reason; `ids` names the first few. */
  leftOut: Array<{ reason: string; count: number; ids: string[] }>;
}

const NOT_FOUND =
  "Not found: already removed, or not visible to the person you act for";
const NOT_THEIRS = "Not theirs to remove: their role there does not allow it";
const OUTSIDE_KEY = "Outside what this key may delete";

/** File ONE request to remove these records (see file header). */
export async function proposeEntityDeletions(
  params: ProposeEntityDeletionsParams
): Promise<ProposeEntityDeletionsResult> {
  const { ctx } = params;
  const userId = ctx.userId;
  if (!userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "No user" });
  }
  const ids = [...new Set(params.ids)];
  if (ids.length === 0 || ids.length > DELETE_PACK_MAX_ITEMS) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Send between 1 and ${DELETE_PACK_MAX_ITEMS} records per request`,
    });
  }
  const agentUserId = params.agentUserId ?? ctx.agentUserId ?? undefined;
  // Before the first read: a change made while this runs counts as "since".
  const filedAt = new Date().toISOString();

  const rows = new Map<
    string,
    RecordRow & { title: string | null; preview: string | null }
  >();
  for (const chunk of chunksOf(ids, 1_000)) {
    const found = await db
      .select({
        id: entities.id,
        type: entities.type,
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        title: entities.title,
        preview: entities.preview,
        slug: profiles.slug,
      })
      .from(entities)
      .leftJoin(profiles, eq(entities.profileId, profiles.id))
      .where(
        and(
          inArray(entities.id, chunk),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(userId)
        )
      );
    // The kind as every limit reads it: the profile's slug, else the type.
    for (const { slug, ...row } of found)
      rows.set(row.id, { ...row, type: slug ?? row.type });
  }

  const outside = await outsideTheGrant([...rows.values()]);
  const mayRemove = removalRule(userId, {
    filing: { byAgent: !!agentUserId },
  });
  // A team role answers for a delete at the record's NEAREST place: a seat on
  // one of its projects, else its space. So the answer is shared only by
  // records of one space, one kind AND the same live projects.
  const projectsOf = await liveProjectsOf([...rows.keys()]);
  // The gate's own word on a single delete, once per space, kind and projects.
  const refusals = new Map<string, Promise<string | null>>();
  const refusedByGate = (row: RecordRow): Promise<string | null> => {
    const key = `${row.workspaceId ?? ""}|${row.type ?? ""}|${(projectsOf.get(row.id) ?? []).join(",")}`;
    let answer = refusals.get(key);
    if (!answer) {
      answer = previewPermissionDecision({
        userId,
        agentUserId,
        workspaceId: row.workspaceId,
        grantWorkspaceId: row.workspaceId,
        subjectType: "entity",
        action: "delete",
        source: params.source,
        sessionId: ctx.sessionId ?? undefined,
        data: { id: row.id },
      }).then((verdict) =>
        verdict.decision === "deny"
          ? (verdict.reason ?? "Refused by a rule")
          : null
      );
      refusals.set(key, answer);
    }
    return answer;
  };

  const items: DeletePackItem[] = [];
  const homes = new Map<string | null, number>();
  const left = new Map<string, string[]>();
  const leave = (reason: string, id: string) => {
    const list = left.get(reason);
    if (list) list.push(id);
    else left.set(reason, [id]);
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) {
      leave(NOT_FOUND, id);
      continue;
    }
    if (outside.has(id)) {
      leave(OUTSIDE_KEY, id);
      continue;
    }
    if (!(await mayRemove(row))) {
      leave(NOT_THEIRS, id);
      continue;
    }
    const refused = await refusedByGate(row);
    if (refused) {
      leave(refused, id);
      continue;
    }
    const name = (row.title ?? row.preview)?.trim();
    items.push({
      ref: id,
      name: name ? name.slice(0, DELETE_PACK_NAME_MAX) : null,
      kind: row.type,
    });
    homes.set(row.workspaceId, (homes.get(row.workspaceId) ?? 0) + 1);
  }

  const kinds = countDeletePackKinds(items);
  const answer = {
    count: items.length,
    kinds,
    leftOut: [...left].map(([reason, list]) => ({
      reason,
      count: list.length,
      ids: list.slice(0, IDS_SHOWN),
    })),
  };
  if (items.length === 0) return { status: "nothing_to_remove", ...answer };

  const batchId = randomUUID();
  const names = await kindNames(items);
  const synced = await syncedOf(
    items.map((item) => item.ref),
    userId
  );
  const onlyKind = kinds.length === 1 ? kinds[0]!.kind : null;
  const data: DeletePackData & { id: string; type?: string } = {
    id: batchId,
    // One kind names the pack.
    ...(onlyKind ? { type: onlyKind } : {}),
    schema: DELETE_PACK_SCHEMA,
    batchId,
    filedAt,
    total: items.length,
    kinds: kinds.map((k) => {
      const name = k.kind ? names.get(k.kind) : undefined;
      return name ? { ...k, name } : k;
    }),
    ...(homes.size > 1
      ? {
          spaces: [...homes]
            .map(([id, count]) => ({ id, count }))
            .sort((a, b) => b.count - a.count),
        }
      : {}),
    ...(synced ? { synced } : {}),
    items,
  };
  const perm = await checkPermissionOrPropose({
    userId,
    agentUserId,
    // One home when every record shares one, else pod scope (the approver's
    // own rights then decide per record).
    workspaceId: homes.size === 1 ? [...homes.keys()][0]! : null,
    subjectType: "entity",
    action: "delete_pack",
    source: params.source,
    // One review over many records: never applied by a rule.
    forcePropose: true,
    reasoning: params.reasoning,
    sessionId: ctx.sessionId ?? undefined,
    data: data as unknown as Record<string, unknown>,
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if (!("proposalId" in perm)) {
    // The gate granted it outright. Nothing is ever removed without a review.
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This request could not be filed for review, so nothing was removed.",
    });
  }
  return {
    status: "proposed",
    proposalId: perm.proposalId,
    ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
    ...answer,
  };
}

/**
 * Each kind's own display name, read off one of its records: what the review
 * calls them. A kind may share its slug with one of the pod's own objects
 * (`track` is also a goal's token), so the slug alone does not say.
 */
async function kindNames(
  items: readonly DeletePackItem[]
): Promise<ReadonlyMap<string, string>> {
  const sample = new Map<string, string>();
  for (const { kind, ref } of items)
    if (kind && !sample.has(kind)) sample.set(kind, ref);
  const rows = await db
    .select({ id: entities.id, name: profiles.displayName })
    .from(entities)
    .innerJoin(profiles, eq(entities.profileId, profiles.id))
    .where(inArray(entities.id, [...sample.values()]));
  const nameOf = new Map(rows.map((row) => [row.id, row.name]));
  return new Map(
    [...sample].flatMap(([kind, ref]) => {
      const name = nameOf.get(ref)?.trim();
      return name ? [[kind, name] as const] : [];
    })
  );
}

/**
 * The records a connected source brought and still syncs. The review says what
 * its next sync does with them: nothing, a removed record is not brought back
 * (`removedExternalIds`). A file import is no such source: it has no next sync.
 * Providers are named only for connections that are not personal: a record
 * whose only link is a personal connection still counts, with no name.
 */
async function syncedOf(
  ids: readonly string[],
  reader: string
): Promise<DeletePackSynced | null> {
  const records = new Set<string>();
  const providers = new Set<string>();
  for (const chunk of chunksOf(ids, 1_000)) {
    const rows = await db
      .selectDistinct({
        entityId: entityExternalLinks.entityId,
        provider: entityExternalLinks.provider,
        nangoConnectionId: entityExternalLinks.nangoConnectionId,
        userId: entities.userId,
        workspaceId: entities.workspaceId,
      })
      .from(entityExternalLinks)
      .innerJoin(entities, eq(entities.id, entityExternalLinks.entityId))
      .where(
        and(
          inArray(entityExternalLinks.entityId, chunk),
          eq(entityExternalLinks.status, "active"),
          ne(entityExternalLinks.nangoConnectionId, DIRECT_IMPORT_CONNECTION_ID)
        )
      );
    for (const row of rows) records.add(row.entityId);
    // Every record still warns; a provider is named only for a connection that
    // is not personal (a personal one is "a connection", whoever files).
    const shown = await readableLinks(
      rows.map((row) => ({
        link: row,
        record: {
          id: row.entityId,
          userId: row.userId,
          workspaceId: row.workspaceId,
        },
      })),
      reader,
      // The request is stored and read by whoever decides it: it names only
      // the sources that are not personal.
      { sharedOnly: true }
    );
    for (const row of shown) providers.add(row.provider);
  }
  return records.size > 0
    ? { count: records.size, providers: [...providers].sort() }
    : null;
}

/**
 * The records a LIMITED key may not delete. Its grant can be pinned to a
 * project or a kind, so it is asked per record; any other key is not asked.
 */
async function outsideTheGrant(
  rows: readonly RecordRow[]
): Promise<ReadonlySet<string>> {
  const grant = getRequestGrant();
  const outside = new Set<string>();
  if (!grant || isFullAccessGrant(grant)) return outside;
  for (const chunk of chunksOf(rows, AT_ONCE)) {
    await Promise.all(
      chunk.map(async ({ id, workspaceId }) => {
        const denied = await grantDeniedKey(
          {
            subjectType: "entity",
            action: "delete",
            workspaceId,
            data: { id },
          },
          grant
        );
        if (denied) outside.add(id);
      })
    );
  }
  return outside;
}

// ── Approve ──────────────────────────────────────────────────────────────────

export interface AppliedDeletePack {
  removed: number;
  /** Records kept, by why. */
  kept: Record<DeletePackKeptReason, number>;
  leftOutByReviewer: number;
}

/**
 * Remove the pack's records, chunk by chunk (see file header). Runs under the
 * request's apply lock (`holdsItemDecisions`), so no two approvals overlap.
 */
export async function applyDeletePack(args: {
  proposalId: string;
  /** `proposals.data`, its dispositions current. */
  data: unknown;
  /** The request's space: its approval ladder let `userId` decide there. */
  workspaceId: string | null;
  /** The approver. */
  userId: string;
  onProgress?: (p: MaterializeProgress) => Promise<void> | void;
}): Promise<AppliedDeletePack> {
  const pack = readDeletePack(args.data);
  if (!pack || pack.items.length === 0 || !pack.filedAt) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This request names no record to remove.",
    });
  }
  const filedAt = new Date(pack.filedAt);
  // As the row holds them NOW: an approval that stopped midway wrote some
  // after this one's caller read the request.
  const [row] = await db
    .select({ outcomes: drizzleSql<unknown>`${proposals.data}->'outcomes'` })
    .from(proposals)
    .where(eq(proposals.id, args.proposalId));
  const prior = readItemOutcomes({ outcomes: row?.outcomes });

  const result: AppliedDeletePack = {
    removed: 0,
    kept: { gone: 0, changed: 0, not_allowed: 0 },
    leftOutByReviewer: 0,
  };
  const mayRemove = removalRule(args.userId, { decidedIn: args.workspaceId });
  let done = 0;
  for (const chunk of chunksOf(pack.items, DELETE_PACK_CHUNK)) {
    const removedBefore = chunk
      .map((item) => item.ref)
      .filter((ref) => prior[ref]?.outcome === "applied" && !prior[ref].lost);
    const rejected = chunk
      .map((item) => item.ref)
      .filter((ref) => isItemRejected(args.data, ref));
    const settled = new Set([...removedBefore, ...rejected]);
    const step = await removeChunk({
      proposalId: args.proposalId,
      refs: chunk.map((item) => item.ref).filter((ref) => !settled.has(ref)),
      rejected: rejected.filter((ref) => !removedBefore.includes(ref)),
      userId: args.userId,
      filedAt,
      mayRemove,
    });
    if (step === "stopped") {
      // The request is as its decision left it: nothing is written over it.
      throw keepRowAsRecorded(
        new TRPCError({
          code: "CONFLICT",
          message: `Stopped: this request was closed while it ran. ${result.removed} of ${pack.items.length} records were deleted, and Undo puts them back.`,
        })
      );
    }
    const { removed, kept } = step;
    // What an interrupted run removed may not have reached the index.
    await indexRecords([...removedBefore, ...removed], "delete");
    result.removed += removedBefore.length + removed.length;
    result.leftOutByReviewer += rejected.length;
    for (const reason of kept.values()) result.kept[reason]++;
    done += chunk.length;
    await args.onProgress?.({
      phase: "entities",
      total: pack.items.length,
      done,
      // A removal creates and links nothing; `failed` = the records kept.
      created: 0,
      linked: 0,
      failed: done - result.removed,
    });
  }
  return result;
}

/** One chunk, one transaction: its records and their outcomes land together. */
async function removeChunk(args: {
  proposalId: string;
  refs: string[];
  rejected: string[];
  userId: string;
  filedAt: Date;
  mayRemove: (row: RecordRow) => Promise<boolean>;
}): Promise<
  "stopped" | { removed: string[]; kept: Map<string, DeletePackKeptReason> }
> {
  const { refs, userId } = args;
  const kept = new Map<string, DeletePackKeptReason>();
  const columns = {
    id: entities.id,
    type: entities.type,
    userId: entities.userId,
    workspaceId: entities.workspaceId,
  };
  // Read outside the transaction: the rule reads seats through the pool.
  // The live ones first, whoever may see them: a record out of the approver's
  // reach is theirs to be told about as refused, never as already gone.
  const [live, rows] =
    refs.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .select({ id: entities.id })
            .from(entities)
            .where(and(inArray(entities.id, refs), isNull(entities.deletedAt))),
          db
            .select(columns)
            .from(entities)
            .where(
              and(
                inArray(entities.id, refs),
                isNull(entities.deletedAt),
                entityWriteVisibleWhere(userId)
              )
            ),
        ]);
  const stillThere = new Set(live.map((r) => r.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const allowed: RecordRow[] = [];
  for (const ref of refs) {
    const row = byId.get(ref);
    if (!stillThere.has(ref)) kept.set(ref, "gone");
    else if (row && (await args.mayRemove(row))) allowed.push(row);
    else kept.set(ref, "not_allowed");
  }

  const at = new Date();
  const removed = await db.transaction(async (tx) => {
    // The request first, held to the commit: a no said now waits for this
    // chunk, and one said before it is read here.
    const [request] = await tx
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, args.proposalId))
      .for("update");
    if (!request || !isProposalUndecided(request.status)) return null;
    // Held to the commit: nobody edits a record between its check and its end.
    const held =
      allowed.length === 0
        ? []
        : await tx
            .select(columns)
            .from(entities)
            .where(
              and(
                inArray(
                  entities.id,
                  allowed.map((r) => r.id)
                ),
                isNull(entities.deletedAt)
              )
            )
            .for("update");
    const live = new Map(held.map((r) => [r.id, r]));
    const changed = await personChangedRecordsSince(
      tx,
      [...live.keys()],
      args.filedAt
    );
    const going: string[] = [];
    for (const row of allowed) {
      const now = live.get(row.id);
      if (!now) kept.set(row.id, "gone");
      else if (
        changed.has(row.id) ||
        // It moved between the two reads: the rule was asked about elsewhere.
        now.workspaceId !== row.workspaceId ||
        now.userId !== row.userId
      )
        kept.set(row.id, "changed");
      else going.push(row.id);
    }
    if (going.length > 0) {
      await tx
        .update(entities)
        .set({ deletedAt: at, updatedAt: at })
        .where(inArray(entities.id, going));
    }
    const stamp = at.toISOString();
    const outcomes: Record<string, StoredItemOutcome> = {};
    for (const ref of going) outcomes[ref] = { outcome: "applied", at: stamp };
    for (const [ref, reason] of kept)
      outcomes[ref] = { outcome: "refused", reason, at: stamp };
    for (const ref of args.rejected)
      outcomes[ref] = { outcome: "skipped_by_reviewer", at: stamp };
    await recordItemOutcomes(
      args.proposalId,
      outcomes,
      tx as unknown as Pick<typeof db, "update">
    );
    return going;
  });
  return removed ? { removed, kept } : "stopped";
}

// ── Undo ─────────────────────────────────────────────────────────────────────

/**
 * Put back what the act removed, in ONE transaction. Only a record still
 * exactly as the act left it (its own removal instant): one removed again
 * since, by somebody else, stays removed, and one purged is gone.
 */
export async function restoreDeletePack(
  records: readonly RemovedRecord[]
): Promise<{ restored: string[]; notRestored: string[] }> {
  const byInstant = new Map<string, string[]>();
  for (const { id, at } of records) {
    byInstant.set(at, [...(byInstant.get(at) ?? []), id]);
  }
  const live = await db.transaction(async (tx) => {
    const back: string[] = [];
    for (const [at, ids] of byInstant) {
      await tx
        .update(entities)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(
          and(
            inArray(entities.id, ids),
            isNotNull(entities.deletedAt),
            eq(entities.deletedAt, new Date(at))
          )
        );
      // Read back, not `returning`: one already restored is back too, so an
      // undo that stopped before its last write can be run again.
      const rows = await tx
        .select({ id: entities.id })
        .from(entities)
        .where(and(inArray(entities.id, ids), isNull(entities.deletedAt)));
      back.push(...rows.map((r) => r.id));
    }
    return new Set(back);
  });
  await indexRecords([...live], "restore");
  return {
    restored: [...live],
    notRestored: records.map((r) => r.id).filter((id) => !live.has(id)),
  };
}

/**
 * Undo a removal that never finished: put back what it removed and leave the
 * request where it stands (failed, rejected, withdrawn, expired), since that
 * was decided apart. Under the request's apply lock, on what it holds then.
 * It ENDS the pod's own retries: the approval they replay is dropped and the
 * failure is the person's, whose new approval may still remove them again.
 */
export async function undoUnfinishedRemoval(args: {
  proposalId: string;
  workspaceId: string | null;
  userId: string;
  reason?: string;
}) {
  const { proposalId, userId } = args;
  const run = await readLatestApprovalRun(proposalId);
  if (run && (run.state === "queued" || run.state === "running")) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `This request is being applied right now (${run.done} of ${run.total}). Wait for it to stop, then undo.`,
    });
  }
  return withProposalApplyLock(proposalId, async () => {
    const [row] = await db
      .select({
        status: proposals.status,
        outcomes: drizzleSql<unknown>`${proposals.data}->'outcomes'`,
        failure: drizzleSql<unknown>`${proposals.data}->'failure'`,
      })
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    if (row?.status === ProposalStatus.APPROVED) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "This request finished while you were undoing it, so nothing was put back. Undo it now.",
      });
    }
    const current = { outcomes: row?.outcomes };
    const records = removedByDeletePack(current);
    const { restored, notRestored } = await restoreDeletePack(records);
    const after = outcomesAfterRestore(current, {
      restored,
      lost: notRestored,
      userId,
      reopen: false,
    });
    const failure = personHoldsFailure(row?.failure);
    await db
      .update(proposals)
      .set({
        data: drizzleSql`(COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify({ outcomes: after, ...(failure ? { failure } : {}) })}::jsonb) - ${AUTO_APPLY_KEY}::text`,
        updatedAt: new Date(),
      })
      .where(eq(proposals.id, proposalId));
    await auditLog({
      subjectType: "proposal",
      action: "restore",
      phase: "completed",
      subjectId: proposalId,
      userId,
      workspaceId: args.workspaceId ?? undefined,
      data: {
        reverted: true,
        sourceProposalId: proposalId,
        revertReason: args.reason,
        restoredCount: restored.length,
      },
      source: "api",
    });
    return {
      success: true,
      reverted: { entityIds: [], relationIds: [], documentIds: [] },
      restoredCount: restored.length,
      ...(notRestored.length > 0
        ? {
            partialFailures: [
              notRestoredSentence(notRestored.length, records.length),
            ],
          }
        : {}),
    };
  });
}

/** The recorded failure, handed to the person: no retry answers it any more. */
function personHoldsFailure(failure: unknown): Record<string, unknown> | null {
  if (!failure || typeof failure !== "object") return null;
  const was = failure as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    ...was,
    [FAILURE_HANDLING_KEY]: failureHandlingStamp({
      owner: "person",
      why: "not_fixable",
      at: new Date(),
      errorId: text(was.errorId),
      errorClass: text(was.errorClass),
      priorReturns: readFailureHandling({ failure })?.returns ?? {},
    }),
  };
}

export const notRestoredSentence = (lost: number, of: number): string =>
  `${lost} of ${of} records could not be put back: they were removed again or deleted for good since`;

// ── Search ───────────────────────────────────────────────────────────────────

/**
 * The search index follows, record by record, through the one index job. A
 * queue that is down never fails the act: the miss is recorded, and the
 * catch-up reindexes the collection.
 */
async function indexRecords(
  ids: readonly string[],
  action: "delete" | "restore"
): Promise<void> {
  try {
    const boss = getBoss();
    for (const chunk of chunksOf(ids, AT_ONCE)) {
      await Promise.all(
        chunk.map((subjectId) =>
          enqueueSearchIndex(boss, { subjectType: "entity", action, subjectId })
        )
      );
    }
  } catch (err) {
    logger.warn(
      { err, count: ids.length, action },
      "search jobs not queued; the catch-up reindexes the records"
    );
    try {
      const { markSearchIndexMissed } = await import("@synap/search");
      await markSearchIndexMissed("entities");
    } catch (markErr) {
      logger.warn({ err: markErr }, "could not record the search miss");
    }
  }
}
