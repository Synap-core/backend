/**
 * THE SPACE AN APPROVAL WRITES IN is the space it is judged in. Most executors
 * ask for the approver's seat where they write (`getWorkspaceMembership`, or
 * the door they replay). The ones below write the row themselves, so the one
 * approval door asks for them, before anything is applied, whichever way the
 * approval came: a person's click, a batch, an app, the background job, or a
 * retry of an approval already given. An executor that changes a thing already
 * there asks with the space it finds it in ({@link assertMayWriteInSpace}).
 * Every executor is one or the other, or says why it asks nobody: tripwire
 * `every-executor-asks-for-its-space`.
 */
import { TRPCError } from "@trpc/server";
import { approvedRequestOf } from "../../services/proposals/approved-request.js";
import { holdsSeatFor } from "../../services/proposals/space-seat.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { ownsSession } from "../../services/focus-sessions/may-write-in-session.js";
import { computeCanReviewApproval } from "./review-authority.js";

/**
 * Doors whose executor asks for no seat, by where the space it writes in is
 * named: on the row, or in the payload first (then on the row).
 */
export const SEAT_ASKED_HERE: Readonly<Record<string, "row" | "payload">> = {
  "document/create": "row",
  "automation/create": "row",
  "focus_session/create": "row",
  "profile/renderer.set": "row",
  "capability/renderer.set": "row",
  "workspace/bind_need": "row",
  "workspace/declare_source": "row",
  "workspace/configure_public_projection": "row",
  // Written by the worker, in the row's space whatever the payload names
  // (`handed-over.ts`).
  "cell/create": "row",
  "tool/create": "payload",
  "artifact/create": "payload",
  "cell/update": "payload",
  "capability/create": "payload",
  "knowledgeKey/create": "payload",
  "capability/run": "payload",
};

type ApprovedRequest = Parameters<
  typeof computeCanReviewApproval
>[0]["proposal"];

/** The space this approval writes in, for a door above; undefined for any other. */
export function writtenSpaceOf(
  proposal: Pick<
    ApprovedRequest,
    "workspaceId" | "targetType" | "proposalType" | "data"
  >
): string | null | undefined {
  const door = `${proposal.targetType}/${proposal.proposalType}`;
  if (!Object.hasOwn(SEAT_ASKED_HERE, door)) return undefined;
  if (SEAT_ASKED_HERE[door] === "payload") {
    // As the executors read it: the caller's fields, nested or flat.
    const raw = (proposal.data ?? {}) as Record<string, unknown>;
    const inner = (raw.data ?? raw) as Record<string, unknown>;
    if (typeof inner.workspaceId === "string") return inner.workspaceId;
  }
  return proposal.workspaceId;
}

/**
 * Refuse an approval by somebody with no seat in the space it writes in. A
 * space other than the request's own is judged by the whole review ladder, as
 * if the request were filed there; in its own, the ladder ran at the door, and
 * the seat is asked again for an approval that is applied later.
 */
export async function assertMayWriteInSpace(
  proposal: ApprovedRequest,
  userId: string,
  written: string | null | undefined
): Promise<void> {
  if (!written) return;
  const may =
    written === proposal.workspaceId
      ? (await holdsSeatFor(proposal, userId)) || (await isPodAdmin(userId))
      : (
          await computeCanReviewApproval({
            // Not its stored row: that one is filed elsewhere.
            proposal: { ...proposal, id: undefined, workspaceId: written },
            userId,
            roster: true,
            purpose: "approve",
          })
        ).allowed;
  if (may) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "A request is decided by people of its space, and you hold no seat in the space this one writes in. Nothing was changed.",
  });
}

/**
 * For an executor that asks the request's own PERSON for their right on the
 * thing: an approver who is somebody else decides where the thing is kept,
 * whatever space its request names; in no space, a pod admin.
 */
export async function assertDecidesWhereKept(
  proposal: ApprovedRequest,
  userId: string,
  kept: string | null
): Promise<void> {
  if (kept === proposal.workspaceId) return;
  if ((await approvedRequestOf(proposal, userId)).personId === userId) return;
  if (kept) return assertMayWriteInSpace(proposal, userId, kept);
  if (await isPodAdmin(userId)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "This is about something in no space, so only the person it was asked for, or a pod admin, can approve it. Nothing was changed.",
  });
}

/**
 * A change to a session is judged where the SESSION is kept, in its own space
 * and project, whatever the request names. Its person changes it (an agent's
 * session is its person's), as on the session's own doors; in a space, so do
 * the people who decide there. In no space, it is its person's alone.
 */
export async function assertMayChangeSession(
  proposal: ApprovedRequest,
  userId: string,
  session: {
    userId: string;
    workspaceId: string | null;
    projectId: string | null;
  }
): Promise<void> {
  if (await ownsSession(session, userId)) return;
  if (session.workspaceId) {
    return assertMayWriteInSpace(
      { ...proposal, projectId: session.projectId },
      userId,
      session.workspaceId
    );
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "This session is in no space, so only its own person can approve a change to it. Nothing was changed.",
  });
}
