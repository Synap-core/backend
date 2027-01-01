/**
 * WHAT AN APPROVAL HANDS TO THE WORKER, and who may approve it. A request with
 * no executor of its own is written by the worker (`materializer.ts`), which
 * reads the payload. So the pairs it may be handed are listed here, each with
 * what is asked first, by the rule of the door that writes the same thing
 * directly, of the thing as it is kept now. A pair that is not listed is filed
 * by no door of the pod: nothing is handed over.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  personOfOwner,
  projects,
  resolveMaterializedRelationWorkspaceId,
  views,
} from "@synap/database";
import { inheritRelationWorkspaceId } from "../../lib/relation-workspace-inherit.js";
import { EXPOSURE_RELATION_TYPES } from "../../utils/project-scope.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";

export interface HandedOver {
  proposal: {
    /** What the worker writes (`saysAnotherAct`: the payload names no other). */
    targetId: string;
    workspaceId: string | null;
    subjectUserId?: string | null;
  };
  /** What the worker will read. */
  data: Record<string, unknown>;
  approverId: string;
}

const refused = (why: string) =>
  new TRPCError({
    code: "FORBIDDEN",
    message: `${why} Nothing was changed.`,
  });

/** Whoever writes in the space, or a pod admin. In no space, the ladder decided. */
async function assertDecidesIn(
  approverId: string,
  workspaceId: string | null
): Promise<void> {
  if (!workspaceId || (await isPodAdmin(approverId))) return;
  await assertWorkspaceWrite(db, approverId, { workspaceId });
}

/** A new thing of one space. */
async function assertMakesInItsSpace({ proposal, approverId }: HandedOver) {
  if (!proposal.workspaceId) throw refused("This request names no space.");
  await assertDecidesIn(approverId, proposal.workspaceId);
}

/**
 * Whose request it is: they see both ends of an edge, as when they make it
 * themselves. The approver, often somebody else, decides in the space.
 */
async function personOf({ proposal, approverId }: HandedOver): Promise<string> {
  const { subjectUserId } = proposal;
  if (!subjectUserId || subjectUserId === approverId) return approverId;
  return (await personOfOwner(db, subjectUserId)) ?? subjectUserId;
}

/** As the views door: one's own, or a view of a space one writes in. */
async function assertMayChangeView({ approverId, proposal }: HandedOver) {
  const view = await db.query.views.findFirst({
    where: eq(views.id, proposal.targetId),
    columns: { userId: true, workspaceId: true },
  });
  if (!view) throw refused("This view is no longer there.");
  if (view.workspaceId && (await isPodAdmin(approverId))) return;
  const { assertViewAccess } = await import("../../routers/views.js");
  await assertViewAccess(view, approverId, "write");
}

async function assertMayLink(request: HandedOver) {
  const { proposal, data, approverId } = request;
  const { readLinkOfThisDoor } =
    await import("../../routers/hub-protocol/rest/links.js");
  const edge = readLinkOfThisDoor(data);
  if (!edge) throw refused("A link like this one is not made by a request.");
  const { checkLinkEndpointsVisible } =
    await import("../../routers/hub-protocol/rest/link-endpoint-visibility.js");
  const unseen = await checkLinkEndpointsVisible(
    edge,
    await personOf(request),
    proposal.workspaceId
  );
  if (unseen) throw refused(`${unseen.error}.`);
  await assertDecidesIn(approverId, proposal.workspaceId);
}

async function assertMayRelate(request: HandedOver) {
  const { proposal, data, approverId } = request;
  const { sourceEntityId, targetEntityId, type } = data;
  if (
    typeof sourceEntityId !== "string" ||
    typeof targetEntityId !== "string" ||
    (EXPOSURE_RELATION_TYPES as readonly unknown[]).includes(type)
  )
    throw refused("A relation like this one is not made by a request.");
  const { resolveVisibleRelationEndpoints } =
    await import("../links/relation-writer.js");
  const ends = await resolveVisibleRelationEndpoints(
    db,
    await personOf(request),
    [sourceEntityId, targetEntityId]
  );
  // It is kept where its ends are, or in the request's own space.
  const kept = resolveMaterializedRelationWorkspaceId(
    { ...data, workspaceId: proposal.workspaceId },
    proposal.workspaceId
  );
  if (
    kept !== proposal.workspaceId &&
    kept !==
      inheritRelationWorkspaceId(
        ends.map((end) => end.workspaceId),
        proposal.workspaceId
      )
  )
    throw refused("This relation would be kept in another space.");
  await assertDecidesIn(approverId, proposal.workspaceId);
}

async function assertMayAddMember({ data, approverId }: HandedOver) {
  const project =
    typeof data.projectId === "string"
      ? await db.query.projects.findFirst({
          where: eq(projects.id, data.projectId),
          columns: { workspaceId: true, userId: true },
        })
      : undefined;
  if (!project) throw refused("This project is no longer there.");
  const { assertAnchorAdmin } = await import("../sharing/anchor-admin.js");
  await assertAnchorAdmin(db, approverId, project);
}

/** On the pod's own machine: a pod admin's, whatever space it names. */
async function assertMayRunCommand({ approverId }: HandedOver) {
  if (!(await isPodAdmin(approverId)))
    throw refused("A command on the pod is approved by a pod admin.");
}

/**
 * What the worker reads, with the words that say what is written where, by
 * whom and for which request taken from the row: whatever the payload says of
 * them is left out. The person a payload names is held to the row's
 * ({@link assertMayHandOver}), and a relation's space to its ends.
 */
export function handedOverData(
  proposal: {
    id: string;
    targetId: string;
    workspaceId: string | null;
    agentUserId?: string | null;
  },
  data: Record<string, unknown>
): Record<string, unknown> {
  const {
    id,
    agentUserId: _agent,
    workspaceId: _space,
    sourceProposalId: _request,
    ...words
  } = data;
  return {
    ...words,
    ...(id != null ? { id: proposal.targetId } : {}),
    ...(proposal.agentUserId ? { agentUserId: proposal.agentUserId } : {}),
    workspaceId: proposal.workspaceId,
    sourceProposalId: proposal.id,
  };
}

/** The pairs the worker may be handed, and what is asked first. */
export const HANDED_OVER: Readonly<
  Record<string, (request: HandedOver) => Promise<void>>
> = {
  "view/update": assertMayChangeView,
  "link/create": assertMayLink,
  "relation/create": assertMayRelate,
  "projectMember/create": assertMayAddMember,
  "relation_def/create": assertMakesInItsSpace,
  "cell/create": assertMakesInItsSpace,
  "command/execute": assertMayRunCommand,
};

/** What no door of the pod files, and what to do instead. */
export const NOT_HANDED_OVER: Readonly<Record<string, string>> = {
  "view/delete": "Delete the view from the view itself.",
  "profile/update": "Change the kind from its own page.",
  "profile/delete": "Retire the kind from its own page.",
  "entity_facet/attach": "Give the role from the record itself.",
  "entity_facet/update": "Change the role from the record itself.",
  "entity_facet/detach": "Take the role off from the record itself.",
  "relation/expose": "Share the record from the record itself.",
};

/** May this be handed over on this person's yes? Refused with a sentence. */
export async function assertMayHandOver(
  door: string,
  request: HandedOver
): Promise<void> {
  const ask = Object.hasOwn(HANDED_OVER, door) ? HANDED_OVER[door] : undefined;
  if (!ask)
    throw refused(
      `A request does not make this change. ${NOT_HANDED_OVER[door] ?? ""}`.trim()
    );
  const { data, proposal, approverId } = request;
  // A new member is somebody else by nature; what is made is its person's.
  if (
    door !== "projectMember/create" &&
    data.userId != null &&
    data.userId !== (proposal.subjectUserId ?? approverId)
  )
    throw refused("This request names another person than its own.");
  await ask(request);
}
