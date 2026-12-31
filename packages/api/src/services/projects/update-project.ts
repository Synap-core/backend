/**
 * `updateProjectGoverned` — the ONE governed path a project is updated through.
 *
 * The sibling of `createProjectGoverned`. The tRPC `projects.update` (browser,
 * relay, MCP `synap_update_project`) and the Hub REST `PATCH /projects/:id`
 * (CLI, Raycast) each hand-built the gate payload and the write, and drifted
 * (RV1 S5): the REST gate omitted `colorSlot` / `subjectEntityId`, the REST
 * write fired no audit row and no `project.update` side effects, and its catch
 * answered 404 for ANY error — a 500 read as "not found". Both doors now call
 * this; each only maps the outcome onto its own wire.
 *
 * Order (load-bearing):
 *   1. load on the visibility floor — an invisible project is NOT_FOUND BEFORE
 *      governance, so an agent cannot file a proposal against a foreign id;
 *   2. D6 home change resolved (target must be live + writable) — before the
 *      gate, so no proposal is filed into a workspace the user cannot write;
 *   3. governance with the WHOLE patch (the `project/update` executor replays
 *      it; a gate carrying only `{ id }` made an approved update a no-op);
 *   4. subject visibility — before any write, so a failing subject writes
 *      nothing;
 *   5. patch → home `uses` stamp → subject (re)bind → audit → side effects.
 *
 * Throws `TRPCError` (NOT_FOUND / FORBIDDEN / BAD_REQUEST …); the REST door maps
 * it with `httpStatusForTrpcError`, never a blanket status.
 */

import { TRPCError } from "@trpc/server";
import { decodeHtmlEntities } from "@synap-core/types/text";
import { isProjectIcon } from "@synap-core/types/projects";
import { isTrackClosed } from "@synap-core/types/units";
import {
  getDb,
  eq,
  EventRepository,
  sql,
  ProjectRepository,
  projects,
  projectTracks,
  holdEchoes,
} from "@synap/database";
import type { ProjectTrack } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { randomUUID } from "node:crypto";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { auditLog } from "../../utils/audit-log.js";
import {
  isSubjectEntityVisible,
  setProjectSubject,
} from "../../utils/project-subject.js";
import { loadVisibleProject } from "./load-visible-project.js";
import type { LinkWrite } from "../links/links-service.js";
import {
  resolveProjectHomeChange,
  stampProjectHomeUse,
} from "./project-home.js";
import {
  checkProjectParent,
  editableParentOf,
  lockProjectTree,
  setProjectParentIn,
} from "./project-parent.js";
import { hostedOnSchema, mergeHostedOn, type HostedOn } from "./hosted-on.js";

type ProjectStatus = "active" | "archived" | "completed";
type UpdatedRow = Awaited<ReturnType<ProjectRepository["update"]>>;

/** The patchable fields — identical for every door. */
export interface ProjectPatch {
  name?: string;
  description?: string;
  status?: ProjectStatus;
  /** `null` clears it; omitted = untouched. */
  phase?: string | null;
  /** `null` clears it; omitted = untouched. */
  targetDate?: Date | null;
  /** Identity-palette slot (1–12). `null` clears it. */
  colorSlot?: number | null;
  /** One emoji or `glyph:<lucide-name>` (0328). `null` clears it. */
  icon?: string | null;
  /**
   * Mark the project as SAMPLE (demo) data (0347): its records leave every
   * listing (`listableEntityWhere`) and fire only automations scoped to it.
   */
  sample?: boolean;
  /** `null` unbinds the subject; omitted = untouched. */
  subjectEntityId?: string | null;
  /** D6: move the project's HOME workspace. */
  homeWorkspaceId?: string;
  /**
   * The project's MAIN GOAL (0423): one of its own live goals. `null` clears
   * it; omitted = untouched. Checked before the gate ({@link assertMainGoal}).
   */
  mainGoalId?: string | null;
  /**
   * The project this one sits inside (`project-parent.ts`). `null` clears it;
   * omitted = untouched. Checked before the gate and again on the replay.
   */
  parentProjectId?: string | null;
  settings?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  /**
   * The link to the project that lives in another pod (`metadata.hostedOn`).
   * `null` removes it; omitted = untouched. Merged into `metadata` at write
   * time, so it never erases another key (see `hosted-on.ts`).
   */
  hostedOn?: HostedOn | null;
}

export interface UpdateProjectGovernedInput extends ProjectPatch {
  id: string;
  userId: string;
  /** Present ⇒ an AGENT authored this: the gate attributes and may propose. */
  agentUserId?: string | null;
  /** Why — shown to the reviewer; never stored, never replayed. */
  reasoning?: string;
  /**
   * The session the caller works in (MCP: the one it named, or the one its
   * door derived). Without it the gate files the write under the client's
   * receipt — a teammate's session when agents share one conversation.
   */
  sessionId?: string | null;
}

export type UpdateProjectGovernedOutcome =
  | {
      status: "proposed";
      proposalId: string;
      reviewPath?: string;
      reviewUrl?: string;
    }
  | { status: "updated"; row: UpdatedRow };

export async function updateProjectGoverned(
  input: UpdateProjectGovernedInput
): Promise<UpdateProjectGovernedOutcome> {
  const db = await getDb();
  const { id, userId, reasoning } = input;
  const agentUserId = input.agentUserId ?? undefined;
  const name =
    input.name !== undefined ? decodeHtmlEntities(input.name) : undefined;

  // The doors' schemas check the icon too; this holds it for every caller
  // (the `project/update` replay included).
  if (input.icon != null && !isProjectIcon(input.icon)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "icon must be one emoji or glyph:<lucide-name>",
    });
  }

  // A link is held to its shape for every caller (the replay included).
  if (input.hostedOn) hostedOnSchema.parse(input.hostedOn);

  // 1. Load first: the project's OWN workspace is the gate's subject.
  const target = await loadVisibleProject(db, id, userId);
  if (!target) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  }

  // Whoever edits the PARENT may take this project out of it, and only that.
  if (target.userId !== userId && takesOutOfParentOnly(input)) {
    const detached = await detachAsParentEditor(input);
    if (detached) return detached;
  }

  // 2. D6 — the TARGET home must be live and writable by the caller; a
  // same-home "move" is dropped (no-op, never a proposal of nothing).
  const homeWorkspaceId = await resolveProjectHomeChange(
    db,
    userId,
    target.workspaceId,
    input.homeWorkspaceId
  );

  // The main goal is refused to its author BEFORE governance: a goal of
  // another project, a closed one or an invisible one is never filed.
  if (input.mainGoalId) {
    await assertMainGoal(id, input.mainGoalId, userId);
  }
  if (input.parentProjectId) {
    await checkProjectParent({
      parentProjectId: input.parentProjectId,
      projectId: id,
      userId,
    });
  }

  const patch = {
    ...(name !== undefined ? { name } : {}),
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.phase !== undefined ? { phase: input.phase } : {}),
    ...(input.targetDate !== undefined ? { targetDate: input.targetDate } : {}),
    ...(input.colorSlot !== undefined ? { colorSlot: input.colorSlot } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.sample !== undefined ? { sample: input.sample } : {}),
    ...(input.subjectEntityId !== undefined
      ? { subjectEntityId: input.subjectEntityId }
      : {}),
    ...(input.mainGoalId !== undefined ? { mainGoalId: input.mainGoalId } : {}),
    ...(input.settings !== undefined ? { settings: input.settings } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };

  // 3. Governance with the WHOLE patch. A home MOVE is gated on the space it
  // lands in, not the one it leaves: the move is a write INTO the destination,
  // and a project leaving an archived space could otherwise never move,
  // because the gate filed a join to the archived source (ticket 86b6faae).
  const perm = await checkPermissionOrPropose({
    userId,
    agentUserId,
    workspaceId: homeWorkspaceId ?? target.workspaceId ?? undefined,
    subjectType: "project",
    action: "update",
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(reasoning ? { reasoning } : {}),
    data: {
      id,
      ...patch,
      ...(homeWorkspaceId !== undefined ? { homeWorkspaceId } : {}),
      // Kept as its own key (not merged into `metadata`): the replay merges it
      // against the project's metadata AT APPROVAL, not at proposal time.
      ...(input.hostedOn !== undefined ? { hostedOn: input.hostedOn } : {}),
      // A link, not a column: written with the row, in one transaction.
      ...(input.parentProjectId !== undefined
        ? { parentProjectId: input.parentProjectId }
        : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(perm.reviewPath ? { reviewPath: perm.reviewPath } : {}),
      ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
    };
  }

  // 4. Subject visibility BEFORE writing anything (two statements, not one
  // transaction — a subject failing after the patch landed would report
  // failure on a change that partly applied).
  if (input.subjectEntityId) {
    const visible = await isSubjectEntityVisible(
      db,
      input.subjectEntityId,
      userId
    );
    if (!visible) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Subject entity not found",
      });
    }
  }

  // 5. Write: the patch and its fact commit together (durable events W-d2).
  // The fact's id and time are shared by the repository's echo and the owed
  // fact: the delivery adopts the echo as the ONE events row of that type.
  // The repo's write is owner-floored (`projects.user_id = userId`); zero rows
  // there is a project this caller can SEE but not write — a refusal, not a
  // server fault. Typed so both doors map it (was a bare Error ⇒ 500 on tRPC).
  const fact = { id: randomUUID(), at: new Date() };
  let row: UpdatedRow;
  let owed: Awaited<ReturnType<typeof oweEvent>>;
  // The parent moves in the same transaction: both apply or neither.
  let parentMove: LinkWrite | undefined;
  try {
    const echoes = holdEchoes(new EventRepository(sql));
    ({ row, owed, parentMove } = await db.transaction(async (tx) => {
      // The tree before the row, as every door that may move a project; a
      // plain update never waits for it.
      if (input.parentProjectId !== undefined) await lockProjectTree(tx);
      const updated = await new ProjectRepository(tx, echoes.repo).update(
        id,
        {
          ...patch,
          ...(input.hostedOn !== undefined
            ? {
                metadata: mergeHostedOn(
                  target.metadata,
                  input.hostedOn,
                  input.metadata
                ),
              }
            : {}),
          workspaceId: homeWorkspaceId,
        },
        userId,
        fact
      );
      const owedFact = await oweEvent(tx, {
        id: fact.id,
        at: fact.at,
        subjectType: "project",
        action: "update",
        subjectId: id,
        userId,
        workspaceId: target.workspaceId ?? null,
        data: {},
        delivery: "full",
      });
      const move =
        input.parentProjectId !== undefined
          ? await setProjectParentIn(tx, {
              projectId: id,
              parentProjectId: input.parentProjectId,
              userId,
              attribution: { agentUserId, sessionId: input.sessionId },
            })
          : undefined;
      return { row: updated, owed: owedFact, parentMove: move };
    }));
    await echoes.flush();
    await parentMove?.afterCommit();
  } catch (err) {
    if (err instanceof Error && err.message === "Project not found") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Project not found",
        cause: err,
      });
    }
    throw err;
  }
  if (homeWorkspaceId) {
    await stampProjectHomeUse(db, { projectId: id, homeWorkspaceId, userId });
  }

  // `undefined` = untouched; `null` = unbind.
  if (input.subjectEntityId !== undefined) {
    const bound = await setProjectSubject({
      db,
      projectId: id,
      workspaceId: target.workspaceId,
      entityId: input.subjectEntityId,
      userId,
    });
    if (!bound.ok) {
      throw new TRPCError({ code: "NOT_FOUND", message: bound.reason });
    }
  }

  auditLog({
    subjectType: "project",
    action: "update",
    phase: "completed",
    subjectId: id,
    userId,
    workspaceId: target.workspaceId ?? undefined,
  });

  await dispatchOwed(owed);

  return { status: "updated", row };
}

/** Does this update clear the parent and change nothing else? */
function takesOutOfParentOnly(input: UpdateProjectGovernedInput): boolean {
  const {
    id: _id,
    userId: _userId,
    agentUserId: _agent,
    reasoning: _reasoning,
    sessionId: _session,
    parentProjectId,
    ...rest
  } = input;
  return (
    parentProjectId === null &&
    Object.values(rest).every((v) => v === undefined)
  );
}

/**
 * Take a project out of its parent, as someone who edits the PARENT and does
 * not own the project. Only that link goes; the project is not written.
 * `null` = they do not edit its parent, so the usual rules answer. A person
 * only: an agent's request would wait for an approval that replays as the
 * project's owner, whose say this is not.
 */
async function detachAsParentEditor(
  input: UpdateProjectGovernedInput
): Promise<UpdateProjectGovernedOutcome | null> {
  const { id, userId } = input;
  const parent = await editableParentOf(id, userId);
  if (!parent) return null;
  if (input.agentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Your person edits the parent but does not own this project. They take it out of the parent themselves.",
    });
  }
  // The usual gate (the key's grant, the role), judged where they edit.
  const perm = await checkPermissionOrPropose({
    userId,
    workspaceId: parent.workspaceId ?? undefined,
    grantTakesOutOfParent: parent.id,
    subjectType: "project",
    action: "update",
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    data: { id, parentProjectId: null },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }
  const db = await getDb();
  const { row, move } = await db.transaction(async (tx) => {
    const move = await setProjectParentIn(tx, {
      projectId: id,
      parentProjectId: null,
      userId,
      attribution: { sessionId: input.sessionId },
    });
    const [row] = await tx.select().from(projects).where(eq(projects.id, id));
    return { row, move };
  });
  await move.afterCommit();
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  }
  auditLog({
    subjectType: "project",
    action: "update",
    phase: "completed",
    subjectId: id,
    userId,
    workspaceId: row.workspaceId ?? undefined,
  });
  return { status: "updated", row };
}

/**
 * A project's main goal must be ONE OF ITS OWN goals, visible to the writer
 * (the goal read rule — visible iff its project is) and LIVE (open, active or
 * paused): a closed or dropped goal is history, not what the project is for.
 * Re-checked on the `project/update` replay, which re-enters this door.
 */
export async function assertMainGoal(
  projectId: string,
  goalId: string,
  userId: string
): Promise<ProjectTrack> {
  const goal = await scopedDb(
    AccessContext.from({ userId })
  ).findFirst<ProjectTrack>(projectTracks, {
    where: eq(projectTracks.id, goalId),
  });
  if (!goal || goal.projectId !== projectId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The main goal must be one of this project's own goals (synap_list_tracks with this projectId lists them).",
    });
  }
  if (isTrackClosed(goal)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Goal "${goal.name}" is closed or dropped; a project's main goal is a live one. Reopen it, or name another goal.`,
    });
  }
  return goal;
}
