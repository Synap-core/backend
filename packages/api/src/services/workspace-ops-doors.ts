/**
 * Workspace operation DOORS (R8a) — the ONE place the Hub REST routes and the
 * MCP tools reach the governed workspace operations:
 *
 *   archive / restore  → `workspacesRouter.archive`        (DESTRUCTIVE / ADMIN floor)
 *   rename             → `workspacesRouter.update`         (ADMIN floor)
 *   start page         → `workspacesRouter.setPrimarySurface` (ADMIN floor)
 *   health ignore      → `workspacesRouter.setHealthIgnore` (ADMIN floor)
 *   move entities      → `entitiesRouter.moveToWorkspace`  (per-entity gate)
 *   move playbooks     → `moveToSpace`                     (ADMIN floor, destination)
 *   grant kind access  → `profilesRouter.grantAccess`      (ADMIN floor)
 *   share playbook/skill → `shareWithSpace`                (ADMIN floor, destination)
 *   file into project  → `projectsRouter.fileEntities`     (ACCESS: agent proposes;
 *                         un-file = link/delete, DESTRUCTIVE floor)
 *
 * NOTHING is re-implemented here: every guard, gate, audit row and side effect
 * lives in the router procedure, and each door only builds the caller context
 * (the SAME `createHubProtocolCallerContext` every Hub door uses — it carries
 * the acting agent, so an agent key proposes) and forwards. The precedent is
 * `createProjectGoverned`: two doors, one governed path.
 *
 * A `{ status: "proposed" }` result is returned VERBATIM — `proposed` is the
 * success an agent gets.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  playbooks,
  profiles,
} from "@synap/database";
import type { WorkspaceStartPage } from "@synap-core/types/workspaces";
import { entities } from "@synap/database/schema";
import { createHubProtocolCallerContext } from "../routers/hub-protocol/utils.js";
import { resolveConfinedWorkspace } from "../routers/hub-protocol/confine-workspace.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { entitiesRouter } from "../routers/entities.js";
import { entityWriteVisibleWhere } from "../routers/entities/helpers.js";
import { profilesRouter } from "../routers/profiles.js";
import { projectsRouter } from "../routers/projects.js";
import {
  loadPlacedObject,
  moveToSpace,
  shareWithSpace,
} from "./move-to-space.js";

/** Who is acting — the fields every Hub / MCP door already has in hand. */
export interface WorkspaceOpsActor {
  userId: string;
  scopes: string[];
  agentUserId?: string | null;
  sessionId?: string | null;
  keyType?: string | null;
  keyWorkspaceId?: string | null;
}

async function callerCtx(actor: WorkspaceOpsActor, workspaceId: string | null) {
  return createHubProtocolCallerContext(
    actor.userId,
    actor.scopes,
    workspaceId,
    undefined,
    actor.sessionId ?? null,
    actor.agentUserId ?? null,
    actor.keyType ?? null,
    actor.keyWorkspaceId ?? null
  );
}

/** Archive (or, with `restore`, un-archive) a workspace. */
export async function archiveWorkspaceDoor(
  actor: WorkspaceOpsActor,
  input: { workspaceId: string; restore?: boolean; reasoning?: string }
) {
  const ctx = await callerCtx(actor, input.workspaceId);
  return workspacesRouter.createCaller(ctx).archive({
    workspaceId: input.workspaceId,
    restore: input.restore === true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}

/** Rename / re-describe a workspace. Settings are deliberately NOT exposed. */
export async function renameWorkspaceDoor(
  actor: WorkspaceOpsActor,
  input: { workspaceId: string; name?: string; description?: string }
) {
  if (input.name === undefined && input.description === undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Provide name and/or description",
    });
  }
  const ctx = await callerCtx(actor, input.workspaceId);
  return workspacesRouter.createCaller(ctx).update({
    id: input.workspaceId,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
  });
}

/**
 * Set what a space opens on (its start page), or `null` for the space's own
 * home → `workspacesRouter.setPrimarySurface` (checks the surface opens in the
 * space, then the ADMIN-floored `workspace/update` gate: an agent proposes).
 */
export async function setStartPageDoor(
  actor: WorkspaceOpsActor,
  input: {
    workspaceId: string;
    primarySurface: WorkspaceStartPage | null;
    reasoning?: string;
  }
) {
  const ctx = await callerCtx(actor, input.workspaceId);
  return workspacesRouter.createCaller(ctx).setPrimarySurface({
    workspaceId: input.workspaceId,
    primarySurface: input.primarySurface,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}

/**
 * Record (or `clear`) a space health ignore → `workspacesRouter.setHealthIgnore`
 * (the same visibility and grant answer as an absent id, then the ADMIN-floored
 * `workspace/update` gate: an agent proposes).
 */
export async function setHealthIgnoreDoor(
  actor: WorkspaceOpsActor,
  input: {
    workspaceId: string;
    key: string;
    reason?: string;
    clear?: boolean;
    reasoning?: string;
  }
) {
  const ctx = await callerCtx(actor, input.workspaceId);
  return workspacesRouter.createCaller(ctx).setHealthIgnore({
    workspaceId: input.workspaceId,
    key: input.key,
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(input.clear ? { clear: true } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}

/**
 * Move entities into a workspace (best-effort per entity). A key bound to a
 * workspace moves records only into it and only out of it (403 otherwise,
 * nothing written; TF-1, the binding check #1138 gives the orchestrator):
 * the procedure takes both spaces from the records and its input, and the
 * binding confines only the caller context's workspace. So a bound key moves
 * nothing between spaces. A record its person cannot write is left to the
 * procedure, which reports it not found (no existence oracle).
 */
export async function moveEntitiesDoor(
  actor: WorkspaceOpsActor,
  input: { entityIds: string[]; workspaceId: string; reason?: string }
) {
  resolveConfinedWorkspace(
    actor.keyType,
    actor.keyWorkspaceId,
    input.workspaceId
  );
  if (actor.keyWorkspaceId) {
    const sources = await db
      .select({ workspaceId: entities.workspaceId })
      .from(entities)
      .where(
        and(
          inArray(entities.id, input.entityIds),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(actor.userId)
        )
      );
    if (sources.some((r) => r.workspaceId !== actor.keyWorkspaceId)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This key is confined to workspace ${actor.keyWorkspaceId}: every record it moves must be in it.`,
      });
    }
  }
  const ctx = await callerCtx(actor, null);
  return entitiesRouter.createCaller(ctx).moveToWorkspace({
    entityIds: input.entityIds,
    workspaceId: input.workspaceId,
    ...(input.reason ? { reason: input.reason } : {}),
  });
}

/**
 * Move playbooks into a space, each with the automations that run it, through
 * the one move door (`moveToSpace`), best-effort per playbook like
 * {@link moveEntitiesDoor}. A key bound to a space moves only its own
 * playbooks, and only into it.
 */
export async function movePlaybooksDoor(
  actor: WorkspaceOpsActor,
  input: { playbookIds: string[]; workspaceId: string; reasoning?: string }
) {
  resolveConfinedWorkspace(
    actor.keyType,
    actor.keyWorkspaceId,
    input.workspaceId
  );
  if (actor.keyWorkspaceId) {
    const homes = await db
      .select({ workspaceId: playbooks.workspaceId })
      .from(playbooks)
      .where(inArray(playbooks.id, input.playbookIds));
    if (homes.some((r) => r.workspaceId !== actor.keyWorkspaceId)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This key is confined to workspace ${actor.keyWorkspaceId}: every playbook it moves must be in it.`,
      });
    }
  }
  const moved: string[] = [];
  const proposed: Array<{ playbookId: string; proposalId: string }> = [];
  const errors: Array<{ playbookId: string; error: string }> = [];
  for (const playbookId of input.playbookIds) {
    try {
      const r = await moveToSpace({
        userId: actor.userId,
        agentUserId: actor.agentUserId ?? null,
        objectType: "playbook",
        objectId: playbookId,
        workspaceId: input.workspaceId,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      });
      if (r.status === "proposed")
        proposed.push({ playbookId, proposalId: r.proposalId });
      else moved.push(playbookId);
    } catch (err) {
      errors.push({
        playbookId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { moved, proposed, errors };
}

/**
 * Share a playbook or a skill with a space (or, with `revoke`, stop): its
 * members can then read and run it, and it keeps its home (`shareWithSpace`).
 * Kinds share through {@link grantProfileAccessDoor}. A key bound to a space
 * shares only what lives in it, and only into it (so it shares nothing).
 */
export async function shareWithSpaceDoor(
  actor: WorkspaceOpsActor,
  input: {
    objectType: "playbook" | "skill";
    objectId: string;
    targetWorkspaceId: string;
    revoke?: boolean;
    reasoning?: string;
  }
) {
  resolveConfinedWorkspace(
    actor.keyType,
    actor.keyWorkspaceId,
    input.targetWorkspaceId
  );
  if (actor.keyWorkspaceId) {
    const object = await loadPlacedObject(input.objectType, input.objectId);
    if (object.workspaceId !== actor.keyWorkspaceId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This key is confined to workspace ${actor.keyWorkspaceId}: it shares only what lives there.`,
      });
    }
  }
  return shareWithSpace({
    userId: actor.userId,
    agentUserId: actor.agentUserId ?? null,
    objectType: input.objectType,
    objectId: input.objectId,
    workspaceId: input.targetWorkspaceId,
    revoke: input.revoke === true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}

/**
 * Grant a workspace access to a SHARED kind. `workspaceId` is the acting lens
 * the procedure resolves the profile in; omitted, it is the profile's HOME
 * workspace — the one whose editors may grant (`assertProfileSchemaWrite`).
 */
export async function grantProfileAccessDoor(
  actor: WorkspaceOpsActor,
  input: {
    profileId: string;
    targetWorkspaceId: string;
    workspaceId?: string;
    reasoning?: string;
  }
) {
  let actingWorkspaceId = input.workspaceId ?? null;
  if (!actingWorkspaceId) {
    const [row] = await db
      .select({ workspaceId: profiles.workspaceId })
      .from(profiles)
      .where(eq(profiles.id, input.profileId))
      .limit(1);
    actingWorkspaceId = row?.workspaceId ?? null;
  }
  if (!actingWorkspaceId) {
    // No home workspace ⇒ not a shared, workspace-owned kind. Same answer the
    // procedure gives for a profile it cannot resolve.
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Profile not found: ${input.profileId}`,
    });
  }
  const ctx = await callerCtx(actor, actingWorkspaceId);
  return profilesRouter.createCaller(ctx).grantAccess({
    profileId: input.profileId,
    targetWorkspaceId: input.targetWorkspaceId,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}

/**
 * File existing records into a project (or, with `remove`, un-file them). One
 * proposal for the whole batch when an agent acts.
 */
export async function fileIntoProjectDoor(
  actor: WorkspaceOpsActor,
  input: {
    projectId: string;
    entityIds: string[];
    remove?: boolean;
    reasoning?: string;
  }
) {
  const ctx = await callerCtx(actor, null);
  return projectsRouter.createCaller(ctx).fileEntities({
    projectId: input.projectId,
    entityIds: input.entityIds,
    ...(input.remove === true ? { remove: true } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
}
