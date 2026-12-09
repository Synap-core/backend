/**
 * WHO may bind a renderer — the authorization half of the `renderer_bindings`
 * write door.
 *
 * The write itself is `setRendererBinding` / `revokeRendererBinding` in
 * `@synap/database`, which is deliberately PURE: the database layer has no
 * access to `isPodAdmin` or workspace membership, and a copy of either there
 * would be a second, drifting floor. So the floor lives here, in the api layer,
 * and `setProfileRenderer` calls it before every write — one gate, one door.
 *
 * The floor is per SCOPE, because scope is exactly how far a binding reaches:
 *
 *   user      — MY choice, visible to nobody else. Only the acting user may
 *               write it. There is no "admin sets your personal override": a
 *               pod admin writing into another user's scope would be an
 *               invisible impersonation, and the resolver would report it as
 *               that user's own preference.
 *   workspace — the write floor on THAT workspace (the access door's
 *               `canWrite`: editor+, or its owner with no member row), or pod
 *               admin. Pod admin is NOT generosity: a pod admin administers
 *               every workspace, including ones they hold no member row on
 *               (the same gap that hid a pod owner's own vocabulary from
 *               `profiles.list`).
 *   project   — someone who may edit THAT project (0487): the project's write
 *               floor everywhere else (`assertProjectWrite` in the tracks
 *               service): editor+ on the project's workspace, or the owner of
 *               a pod-personal project; a pod admin on a workspace project as
 *               on the workspace scope. The project is loaded through its
 *               VisibilityRule first: one the caller cannot see is NOT_FOUND.
 *   pod       — pod admin only. A pod binding answers for EVERY workspace and
 *               every user, which is the same blast radius `requirePodAdmin`
 *               already guards for pod-wide capabilities.
 *
 * This is a TIGHTENING for `scope: 'pod'`, which previously had no
 * role floor of its own (it relied on `checkPermissionOrPropose` alone, which
 * gates agent-vs-operator, not pod-admin-ness). Stated explicitly rather than
 * slipped in: an operator who is not a pod admin can no longer set a
 * profile-wide system default. Approval of a pod-scoped proposal is unaffected
 * in practice — `assertCanRetargetProposalDestination` already requires
 * `isPodAdmin` for pod-wide proposals.
 */

import { TRPCError } from "@trpc/server";
import { eq, getDb, projects } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";

import { canWrite, userPrincipal } from "../../access/door.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import type { RendererScope } from "./set-profile-renderer.js";

interface ReadableProject {
  id: string;
  workspaceId: string | null;
  userId: string;
}

/**
 * The project as `access` sees it — through the `projects` VisibilityRule
 * (`projectVisibleWhere`, via `scopedDb`), never a hand-written predicate —
 * or null. A malformed id is no project anyone sees.
 */
async function loadReadableProject(
  access: AccessContext,
  projectId: string
): Promise<ReadableProject | null> {
  if (!isUuid(projectId)) return null;
  const row = await scopedDb(access).findFirst<ReadableProject>(projects, {
    where: eq(projects.id, projectId),
    columns: { id: true, workspaceId: true, userId: true },
  });
  return row ?? null;
}

/**
 * The project context a renderer READ may use: `projectId` when the caller can
 * read that project, else null — the two `project` rungs are then skipped and
 * resolution is what it is with no project context. Not an error: a project
 * the caller cannot see has no look they may read, exactly as a capability
 * they cannot see answers "nothing bound". A failed read throws.
 */
export async function readableBindingProject(
  access: AccessContext,
  projectId: string | null | undefined
): Promise<string | null> {
  if (!projectId) return null;
  return (await loadReadableProject(access, projectId))?.id ?? null;
}

/**
 * The BEFORE-THE-GATE check of a project-scoped binding: the project must be
 * one `userId` can see (NOT_FOUND otherwise), so no proposal is ever filed
 * against a foreign project. Returns its workspace, the grant subject a door
 * hands the gate. Who may EDIT it is asked at the write
 * (`assertMayBindRenderer`), exactly as for the workspace scope.
 */
export async function assertBindingProjectVisible(
  userId: string,
  projectId: string
): Promise<{ workspaceId: string | null }> {
  const project = await visibleProjectOrThrow(userId, projectId);
  return { workspaceId: project.workspaceId };
}

/** The project `userId` can see, or NOT_FOUND. */
async function visibleProjectOrThrow(
  userId: string,
  projectId: string
): Promise<ReadableProject> {
  const project = await loadReadableProject(
    AccessContext.operator({ userId }),
    projectId
  );
  if (!project) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No project '${projectId}' that you can see.`,
    });
  }
  return project;
}

/**
 * Throws unless `userId` may bind a renderer for project `projectId`: NOT_FOUND
 * when they cannot see it, FORBIDDEN when they see it but may not edit it.
 * Returns the project's workspace (the gate's grant subject).
 */
export async function assertMayBindProjectRenderer(
  userId: string,
  projectId: string | null | undefined
): Promise<{ workspaceId: string | null }> {
  if (!projectId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "projectId is required for a project-scoped renderer",
    });
  }
  const project = await visibleProjectOrThrow(userId, projectId);
  try {
    await assertWorkspaceWrite(await getDb(), userId, {
      workspaceId: project.workspaceId,
      ownerId: project.workspaceId ? undefined : project.userId,
    });
    return { workspaceId: project.workspaceId };
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN") throw err;
  }
  // As on the workspace scope: a pod admin administers every workspace. A
  // pod-personal project stays its owner's.
  if (project.workspaceId && (await isPodAdmin(userId))) {
    return { workspaceId: project.workspaceId };
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Only an editor of this project can bind its renderer.",
  });
}

export interface BindRendererAuthzInput {
  /** The acting identity — the one whose authority is being checked. */
  userId: string;
  scope: RendererScope;
  /** Required for `scope: 'workspace'`. */
  workspaceId: string | null;
  /** Required for `scope: 'project'`. */
  projectId?: string | null;
}

export async function assertMayBindRenderer(
  input: BindRendererAuthzInput
): Promise<void> {
  const { userId, scope, workspaceId } = input;

  if (scope === "project") {
    await assertMayBindProjectRenderer(userId, input.projectId);
    return;
  }

  if (scope === "user") {
    // Nothing to check: a user-scoped binding is actor-scoped BY CONSTRUCTION.
    // `setProfileRenderer` — the one write door — derives the binding row's
    // `userId` column from the acting identity (`scope === "user" ? userId :
    // null`) and takes no target-user input at all, so there is no way to name
    // someone else's personal scope.
    //
    // This used to carry a `targetUserId` mismatch check. It had ZERO
    // producers, which made it an unreachable branch that READ like a floor:
    // an authorization check nothing can trigger is a claim nobody verified.
    // The invariant is real, so it is enforced where it actually holds —
    // `renderer-binding-authz.test.ts` source-scans the call site to pin that
    // the binding's user column stays actor-derived. If a caller ever needs to
    // write another user's scope, the parameter comes back TOGETHER with its
    // producer, and this becomes a live check again.
    return;
  }

  if (scope === "pod") {
    if (!(await isPodAdmin(userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only pod administrators can bind a pod-wide renderer default.",
      });
    }
    return;
  }

  // scope === "workspace"
  if (!workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "workspaceId is required for a workspace-scoped renderer",
    });
  }
  if (await canWrite(userPrincipal(userId), { workspace: workspaceId })) return;
  // A pod admin administers every workspace, including ones they hold no
  // member row on. Checked only on the write floor's MISS so the common path
  // stays one query. A failed read throws from either: never "no".
  if (await isPodAdmin(userId)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Only an editor of this workspace can bind its renderer.",
  });
}
