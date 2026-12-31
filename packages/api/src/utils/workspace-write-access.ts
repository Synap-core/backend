/**
 * assertWorkspaceWrite — the canonical gate for a mutation on a workspace-scoped
 * row.
 *
 * THE RULE: always gate against the ROW's `workspaceId` (loaded from the DB),
 * NEVER a request-supplied `input.workspaceId` / `ctx.workspaceId`. Gating on a
 * caller-supplied workspace is the cross-workspace WRITE-leak class — the check
 * passes for a workspace the attacker belongs to while the write lands on a
 * different workspace's row (matched by id).
 *
 *   - workspace row  → caller must be an editor+ member of THAT workspace.
 *     With NO member row at all, its owner (`ownsSpace`) writes: a
 *     missing member row is a data repair, not a permission (founder Q-A1,
 *     2026-10-26). A member row is the authority when there is one: an owner
 *     demoted to viewer does not write.
 *   - pod-wide row (workspaceId === null) with a known owner → caller must be
 *     the owner (pass `ownerId`), or, when the owner is an agent user, the
 *     person that agent works for (`users.createdByUserId`): an agent's work
 *     belongs to its person (finding 50fd3e65). Not the other way round: an
 *     agent never writes its person's row through this rung, and one agent
 *     never writes another agent's row.
 *   - pod-wide row with no owner → system-managed; denied here (use an
 *     admin-scoped path).
 *
 * This is the write-side companion to `userVisibleWhere` / the access layer's
 * read scoping. It is a *floor* (editor+ membership); routes that need finer
 * granularity (e.g. admin-only delete) keep their own `verifyPermission` /
 * `checkPermissionOrPropose` call — but that call must also key off the loaded
 * row's workspaceId, not the request's.
 */

import { TRPCError } from "@trpc/server";
// The rule itself lives in @synap/database (`rowWriteRefusal`), shared with
// the identity match's verdicts: one rule, never a mirror.
import { rowWriteRefusal } from "@synap/database";

const REFUSAL_MESSAGE = {
  not_space_writer: "You are not a member of this resource's workspace.",
  not_owner: "Only the owner can modify this pod-wide resource.",
  system: "This resource is system-managed and not editable here.",
} as const;

export async function assertWorkspaceWrite(
  db: unknown,
  userId: string | null | undefined,
  row: { workspaceId: string | null | undefined; ownerId?: string | null }
): Promise<void> {
  if (!userId) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });
  }
  const refusal = await rowWriteRefusal(db, userId, row);
  if (refusal) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: REFUSAL_MESSAGE[refusal],
    });
  }
}
