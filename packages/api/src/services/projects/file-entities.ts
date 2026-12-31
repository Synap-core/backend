/**
 * FILE existing records into a project — and take them back out.
 *
 * Before this door, `belongs_to_project` could only be written at CREATE time
 * (materializer, capture, import, package apply). An EXISTING record had no way
 * in: `link_entities type=belongs_to_project` is refused as an exposure edge,
 * and the one path that did write it (a `projectId` property through
 * `syncPropertyToRelations`) was a guard gap, now closed.
 *
 * ONE governed path, shared by tRPC `projects.fileEntities`, Hub REST
 * `POST /projects/:projectId/file` and MCP `synap_file_into_project`:
 *
 *   1. FLOOR (before the gate, on the caller): the project must be visible
 *      (`loadVisibleProject`), and EVERY record must exist, be live and be
 *      WRITABLE by the caller (`assertWorkspaceWrite` on the loaded row — a
 *      member with a write role, or the owner of a pod-wide record). Filing
 *      exposes a record to every project member, so reading it is not enough.
 *      A record that fails reads "not found or not writable" — the refusal does
 *      not say which, so it is no existence oracle.
 *   1b. KEY (the filing rule, app-permission plan 8189ae7c W1): under a key's
 *      grant, EVERY record must also be one the grant may WRITE where it
 *      lives now (`entity.update` in its own space, with no project), so a
 *      key that holds a write in project P cannot pull into P a record it can
 *      only read, then write it through P. A project pin never covers the
 *      `belongs_to_project` edge itself (`grant-write-check.ts`).
 *   2. GATE: `checkPermissionOrPropose` —
 *        file   → `project/file_entities`, `forcePropose` (an ACCESS decision:
 *                 an agent proposes; rules cannot widen rung 2.1). The
 *                 engine files it under its own reason, `PROJECT_FILING`.
 *                 One exception (FB1020 B3): an agent filing its OWN FRESH
 *                 records into a project the person named reaches the pod's
 *                 own-organise class row instead (`own-organise.ts`);
 *        unfile → `link/delete` (DESTRUCTIVE floor: an agent always proposes).
 *      One proposal for the whole batch.
 *   3. APPLY (`applyProjectFiling`, also the approval half): re-floors on the
 *      OWNER now (a proposal can sit for days), then writes in ONE transaction
 *      through `linkEntityToProject` (keeps its existence + visibility check) /
 *      `unlinkEntitiesFromProject`. All-or-nothing: one record that no longer
 *      passes refuses the batch rather than filing a silent subset.
 *   4. UNDO: the edges a filing wrote are stamped on its proposal (approval) or
 *      receipt (auto-approved) as `materialized.relationIds`; revert deletes
 *      exactly those, never an edge that was already there.
 */

import { TRPCError } from "@trpc/server";
import {
  getDb,
  getRequestGrant,
  and,
  eq,
  inArray,
  isNull,
  entities,
  relations,
  linkEntityToProject,
  unlinkEntitiesFromProject,
  liveRelationWhere,
  hiddenFieldNames,
  hiddenFieldsAt,
  projectIdsOfRecord,
  roleAnswerOf,
  teamRoleWriteRefusal,
  viewerMaskOf,
} from "@synap/database";
import { answerWithin } from "@synap-core/types/grants";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { teamRoleWriteDenial } from "../../utils/team-role-write-check.js";
import {
  grantDeniedKey,
  grantWriteDenial,
} from "../../utils/grant-write-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { stampAutoApprovedCreate } from "../proposals/stamp-materialized.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
import { loadVisibleProject } from "./load-visible-project.js";
import { ownWorkOrganiseForFiling } from "../governance/own-organise.js";

/** Batch bound — same order as `entities.moveToWorkspace`. */
export const FILE_ENTITIES_MAX = 500;

export interface ProjectFilingPlan {
  project: { id: string; name: string; workspaceId: string | null };
  entities: Array<{
    id: string;
    title: string | null;
    type: string;
    workspaceId: string | null;
  }>;
}

type Database = Awaited<ReturnType<typeof getDb>>;

/**
 * The floor, on `userId`: visible project + every record live and writable.
 * Throws NOT_FOUND / BAD_REQUEST; never returns a partial plan.
 */
export async function loadProjectFilingPlan(
  database: Database,
  params: { userId: string; projectId: string; entityIds: readonly string[] }
): Promise<ProjectFilingPlan> {
  const ids = [...new Set(params.entityIds)];
  if (ids.length === 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "entityIds must name at least one record",
    });
  }
  if (ids.length > FILE_ENTITIES_MAX) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `At most ${FILE_ENTITIES_MAX} records per filing`,
    });
  }

  const project = await loadVisibleProject(
    database,
    params.projectId,
    params.userId
  );
  if (!project) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Project not found: ${params.projectId}`,
    });
  }

  const rows = await database
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      workspaceId: entities.workspaceId,
      userId: entities.userId,
    })
    .from(entities)
    .where(and(inArray(entities.id, ids), isNull(entities.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));

  const refused: string[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      refused.push(id);
      continue;
    }
    try {
      await assertWorkspaceWrite(database, params.userId, {
        workspaceId: row.workspaceId,
        ownerId: row.userId,
      });
    } catch {
      refused.push(id);
    }
  }
  if (refused.length > 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `${refused.length} record(s) not found or not writable by you — nothing was filed: ${refused.join(", ")}`,
    });
  }

  return {
    project: {
      id: project.id,
      name: project.name,
      workspaceId: project.workspaceId,
    },
    entities: ids.map((id) => {
      const r = byId.get(id)!;
      return {
        id: r.id,
        title: r.title,
        type: r.type,
        workspaceId: r.workspaceId,
      };
    }),
  };
}

/** The display fields a filing proposal carries (read by its title). */
function filingPayload(plan: ProjectFilingPlan): Record<string, unknown> {
  const kinds = new Set(plan.entities.map((e) => e.type));
  const only = plan.entities.length === 1 ? plan.entities[0] : undefined;
  return {
    id: plan.project.id,
    projectId: plan.project.id,
    projectName: plan.project.name,
    entityIds: plan.entities.map((e) => e.id),
    // One kind across the batch names it ("9 questions"); mixed reads "records".
    entityKind: kinds.size === 1 ? [...kinds][0] : null,
    ...(only?.title ? { entityName: only.title } : {}),
  };
}

export type ProjectFilingApplied =
  | {
      status: "filed";
      projectId: string;
      /** Edges THIS call wrote (insert RETURNING), and the ones already there. */
      filed: string[];
      alreadyFiled: string[];
      /** The relation rows behind `filed` — what an undo removes, and only those. */
      filedRelationIds: string[];
    }
  | {
      status: "unfiled";
      projectId: string;
      /** Relation rows the DELETE returned. `[]` = none were filed. */
      removedRelationIds: string[];
    };

/**
 * APPLY — the direct path AND the approval half. Re-floors on `ownerUserId`
 * (never the approver), then writes in one transaction.
 */
export async function applyProjectFiling(params: {
  ownerUserId: string;
  projectId: string;
  entityIds: readonly string[];
  remove: boolean;
  /**
   * WHO filed: the agent (and the proposal it went through) when an agent's
   * filing is applied — directly, or on a person's approval. Absent = the
   * owner filed it themselves. Recorded on each record's spine event.
   */
  actor?: { agentUserId?: string | null; proposalId?: string | null };
}): Promise<ProjectFilingApplied> {
  const database = await getDb();
  const plan = await loadProjectFilingPlan(database, {
    userId: params.ownerUserId,
    projectId: params.projectId,
    entityIds: params.entityIds,
  });
  const ids = plan.entities.map((e) => e.id);

  if (params.remove) {
    const { removedIds } = await unlinkEntitiesFromProject(database, {
      entityIds: ids,
      projectId: plan.project.id,
    });
    // Which records lost their edge is not returned; an un-file that removed
    // nothing changed nothing and records nothing.
    if (removedIds.length > 0) {
      await recordFilingOnRecords(params, plan, ids, "unfiled");
    }
    return {
      status: "unfiled",
      projectId: plan.project.id,
      removedRelationIds: removedIds,
    };
  }

  const applied = await database.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    // Already-filed records are skipped explicitly: the partial unique index
    // dedupes on a real pod, but the receipt must say "already there" rather
    // than count a no-op as a filing.
    const existing = await txDb
      .select({ id: relations.sourceEntityId })
      .from(relations)
      .where(
        and(
          eq(relations.type, BELONGS_TO_PROJECT),
          eq(relations.targetEntityId, plan.project.id),
          inArray(relations.sourceEntityId, ids),
          liveRelationWhere()
        )
      );
    const already = new Set(existing.map((r) => r.id));
    const filed: string[] = [];
    const filedRelationIds: string[] = [];
    for (const e of plan.entities) {
      if (already.has(e.id)) continue;
      const res = await linkEntityToProject(txDb, {
        entityId: e.id,
        projectId: plan.project.id,
        userId: params.ownerUserId,
        workspaceId: e.workspaceId,
      });
      if (!res.linked) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Project not found or not visible: ${plan.project.id} — nothing was filed`,
        });
      }
      if (res.created) {
        filed.push(e.id);
        if (res.relationId) filedRelationIds.push(res.relationId);
      } else already.add(e.id);
    }
    return {
      status: "filed" as const,
      projectId: plan.project.id,
      filed,
      alreadyFiled: ids.filter((id) => already.has(id)),
      filedRelationIds,
    };
  });
  if (applied.filed.length > 0) {
    await recordFilingOnRecords(params, plan, applied.filed, "filed");
  }
  return applied;
}

/**
 * The spine record of a filing, ON EACH RECORD it changed —
 * `entity.update.completed` with `projectFiling`. "Untouched by a person
 * since" (`isOwnFreshWork`, the FB1020 B3 proof) reads a record's
 * `entity.%.completed` events that carry no agent; a filing wrote only the
 * edge, so a person un-filing the agent's record was invisible and the agent
 * could file it straight back on its own (w2 review M8). Attributed to the
 * agent when it is the agent's filing (direct or approved), so it never reads
 * as a person's. Log only (no automation fan-out); best-effort like every
 * `auditLog` append. After the write, never inside its transaction.
 */
async function recordFilingOnRecords(
  params: {
    ownerUserId: string;
    actor?: { agentUserId?: string | null; proposalId?: string | null };
  },
  plan: ProjectFilingPlan,
  entityIds: readonly string[],
  change: "filed" | "unfiled"
): Promise<void> {
  const byId = new Map(plan.entities.map((e) => [e.id, e]));
  for (const id of entityIds) {
    await auditLog({
      subjectType: "entity",
      action: "update",
      phase: "completed",
      subjectId: id,
      userId: params.ownerUserId,
      agentUserId: params.actor?.agentUserId ?? null,
      proposalId: params.actor?.proposalId ?? null,
      workspaceId: byId.get(id)?.workspaceId ?? null,
      data: { projectFiling: { projectId: plan.project.id, change } },
    });
  }
}

export type FileEntitiesResult =
  | ProjectFilingApplied
  | { status: "proposed"; proposalId: string; reviewUrl?: string };

/** The 2.1 floor, or the B3 proof that lifts it to the class row. */
async function filingGovernance(
  params: { agentUserId?: string | null; sessionId?: string | null },
  plan: ProjectFilingPlan
): Promise<{ forcePropose: boolean; ownWorkOrganise?: true }> {
  const own = await ownWorkOrganiseForFiling({
    agentUserId: params.agentUserId,
    projectId: plan.project.id,
    entityIds: plan.entities.map((e) => e.id),
    sessionId: params.sessionId,
  });
  return own
    ? { forcePropose: false, ownWorkOrganise: true }
    : { forcePropose: true };
}

/**
 * The KEY half of the floor (step 1b): under a key's grant, each record must
 * be one the grant may write where it lives now, with no project. Refuses the
 * whole batch, naming the records, like the floor. No grant (a signed-in
 * person) checks nothing here.
 */
export async function assertGrantMayFile(
  plan: Pick<ProjectFilingPlan, "entities">,
  personId?: string
): Promise<void> {
  const grant = getRequestGrant();
  const refused: string[] = [];
  let reason: string | null = null;
  for (const e of plan.entities) {
    const write = {
      subjectType: "entity",
      action: "update",
      workspaceId: e.workspaceId,
      data: { id: e.id },
      filesIntoProject: true,
    } as const;
    // The person's team role, asked on each record where it lives now: filing
    // changes the record, so what the role does not let them change is not
    // theirs to file. Their key's grant (below) is asked besides.
    const denial =
      (personId ? await teamRoleWriteDenial(personId, write) : null) ??
      (grant ? await grantWriteDenial(write, grant) : null);
    if (denial) {
      refused.push(e.id);
      reason ??= denial;
    }
  }
  if (refused.length > 0) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `${reason} Filing a record into or out of a project needs a write on it where it is now, never a write in a project — nothing was filed: ${refused.join(", ")}`,
    });
  }
}

/**
 * Taking a record OUT of a project: the person's seat on it answers for the
 * record no more, and their role in the space does. Refused where that lets
 * them do or see more with it: a reading, a change or a deletion their project
 * role does not allow, or a field it hides. Somebody with no seat on the project, and an
 * owner, are asked nothing.
 */
export async function assertUnfilingGivesNoMore(
  plan: ProjectFilingPlan,
  personId: string
): Promise<void> {
  const projectId = plan.project.id;
  const db = await getDb();
  const mask = await viewerMaskOf(db, personId);
  const refused: string[] = [];
  for (const e of plan.entities) {
    const now = await projectIdsOfRecord(db, e.id);
    if (!now.includes(projectId)) continue;
    const after = now.filter((id) => id !== projectId);
    const place = (projectIds: string[]) => ({
      workspaceId: e.workspaceId,
      projectIds,
    });
    const may = async (action: string, projectIds: string[]) =>
      (await teamRoleWriteRefusal(db, {
        personId,
        requests: [
          {
            subject: "entity",
            qualifier: e.type,
            action,
            entityId: e.id,
            ...place(projectIds),
          },
        ],
      })) === null;
    const gains = async (action: string) =>
      !(await may(action, now)) && (await may(action, after));
    const [deletesNow, deletesAfter] = await Promise.all([
      roleAnswerOf(db, "record.delete", personId, place(now)),
      roleAnswerOf(db, "record.delete", personId, place(after)),
    ]);
    const shows =
      !!mask &&
      (() => {
        const then = hiddenFieldNames(
          hiddenFieldsAt(mask, place(after)),
          e.type
        );
        return [
          ...hiddenFieldNames(hiddenFieldsAt(mask, place(now)), e.type),
        ].some((f) => !then.has(f));
      })();
    if (
      shows ||
      (await gains("read")) ||
      (await gains("update")) ||
      (await gains("delete")) ||
      (deletesNow &&
        deletesAfter &&
        !answerWithin(deletesAfter.answer, deletesNow.answer))
    )
      refused.push(e.id);
  }
  if (refused.length > 0)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Your role on this project allows less with these records than your role in their space, so you cannot take them out of it. Ask an owner. Nothing was changed: ${refused.join(", ")}`,
    });
}

/**
 * Of these EXISTING records (a capture that linked or merged into them), the
 * ones the request's key may file into a project: those its grant may write
 * where they are now, with no project (step 1b's rule, without refusing).
 * No grant: all of them.
 */
export async function existingEntitiesGrantMayFile(
  entityIds: readonly string[]
): Promise<string[]> {
  const grant = getRequestGrant();
  if (!grant || entityIds.length === 0) return [...entityIds];
  const database = await getDb();
  const rows = await database
    .select({ id: entities.id, workspaceId: entities.workspaceId })
    .from(entities)
    .where(inArray(entities.id, [...new Set(entityIds)]));
  const out: string[] = [];
  for (const row of rows) {
    const denied = await grantDeniedKey(
      {
        subjectType: "entity",
        action: "update",
        workspaceId: row.workspaceId,
        data: { id: row.id },
        filesIntoProject: true,
      },
      grant
    );
    if (!denied) out.push(row.id);
  }
  return out;
}

/** The ONE governed door (see file header). */
export async function fileEntitiesGoverned(params: {
  userId: string;
  agentUserId?: string | null;
  projectId: string;
  entityIds: readonly string[];
  remove?: boolean;
  reasoning?: string;
  sessionId?: string | null;
}): Promise<FileEntitiesResult> {
  const remove = params.remove === true;
  const plan = await loadProjectFilingPlan(await getDb(), {
    userId: params.userId,
    projectId: params.projectId,
    entityIds: params.entityIds,
  });

  await assertGrantMayFile(plan, params.userId);
  if (remove) await assertUnfilingGivesNoMore(plan, params.userId);

  const payload = filingPayload(plan);
  const common = {
    userId: params.userId,
    ...(params.agentUserId ? { agentUserId: params.agentUserId } : {}),
    workspaceId: plan.project.workspaceId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.reasoning ? { reasoning: params.reasoning } : {}),
  };
  const perm = remove
    ? await checkPermissionOrPropose({
        ...common,
        subjectType: "link",
        action: "delete",
        data: {
          ...payload,
          linkType: BELONGS_TO_PROJECT,
          fromType: "entity",
          toType: "project",
          toId: plan.project.id,
        },
      })
    : await checkPermissionOrPropose({
        ...common,
        subjectType: "project",
        action: "file_entities",
        // An ACCESS decision (exposes each record to the project's members):
        // an agent proposes, whatever rule or ownership says (`PROJECT_FILING`)
        // — UNLESS it files its OWN FRESH records into a project the person
        // named (FB1020 B3, `own-organise.ts`). Then only the pod's
        // own-organise class row may apply it directly, with a receipt + Undo.
        ...(await filingGovernance(params, plan)),
        data: payload,
      });

  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
    };
  }

  const applied = await applyProjectFiling({
    ownerUserId: params.userId,
    projectId: plan.project.id,
    entityIds: plan.entities.map((e) => e.id),
    remove,
    actor: {
      agentUserId: params.agentUserId ?? null,
      proposalId:
        "granted" in perm ? (perm.autoApprovedProposalId ?? null) : null,
    },
  });
  // An auto-approved filing's receipt records the edges it wrote, so its Undo
  // removes exactly those (`planProposalRevert`). No receipt ⇒ nothing to stamp.
  if (applied.status === "filed" && "granted" in perm) {
    await stampAutoApprovedCreate({
      receiptId: perm.autoApprovedProposalId,
      record: { relationIds: applied.filedRelationIds },
      door: "projects.fileEntities",
    });
  }
  return applied;
}
