/**
 * repair-member — the person presses the fix for ONE member of a capture that
 * could not be filed (`proposals.repair` `member`, founder 3 Dec 2026).
 *
 * The fix is offered by `member-fixes.ts` from the request's own record and
 * re-derived here from the row as it stands (a fix no longer offered is
 * refused). Each one is the person's own governed write, through the door
 * that owns it, never a bypass:
 *
 *   - `share_kind`: make the kind usable in the request's space. A kind that
 *     is already `shared` gets one more `space_access` grant
 *     (`grantProfileAccessDoor` → `profiles.grantAccess`); a kind pinned to
 *     its home becomes `shared` with that space granted (`changeKindScope` →
 *     `profiles.update`). Both are gated by `checkPermissionOrPropose` as the
 *     person: one who may not widen the kind files a request for it instead
 *     (`sent_for_approval`).
 *   - `file_elsewhere`: a revision of that one member's space
 *     (`targetWorkspaceId`), through the revise core (`mergeProposalRevision`:
 *     the reviewer ladder, the re-validation of the operations, the history).
 *   - `create_kind`: the kind, created in the request's space through
 *     `profiles.create`, as the person.
 *
 * Nothing is applied here. The card then approves the request again with the
 * revision this answers, so every approval gate runs; that approval files
 * what failed and what waited, and links what already landed
 * (`resumeStoppedOperations`).
 */

import { TRPCError } from "@trpc/server";
import { and, db, eq, profiles } from "@synap/database";
import { createHubProtocolCallerContext } from "../../routers/hub-protocol/utils.js";
import { profilesRouter } from "../../routers/profiles.js";
import { grantProfileAccessDoor } from "../workspace-ops-doors.js";
import { changeKindScope } from "../profiles/change-kind-scope.js";
import { mergeProposalRevision } from "./proposals-service.js";
import {
  memberRepairsOf,
  type MemberFix,
  type MemberFixKind,
} from "./member-fixes.js";

export interface RepairMemberInput {
  /** The member's key, as `repairOptions.members[].key` names it. */
  key: string;
  fix: Exclude<MemberFixKind, "connect">;
  /** The space the fix names (`file_elsewhere` offers one per space). */
  spaceId?: string;
}

export interface RepairMemberResult {
  /** The revision to approve: the one this fix made, or the one the reader saw. */
  revision: number;
  /**
   * `done`: the fix landed, approve now. `sent_for_approval`: the person may
   * not make it alone, so it was filed as a request of its own; this one
   * waits.
   */
  member: { key: string; fixed: "done" | "sent_for_approval" };
}

function pickFix(
  fixes: MemberFix[],
  input: RepairMemberInput
): MemberFix | undefined {
  return fixes.find(
    (f) =>
      f.kind === input.fix &&
      (input.spaceId === undefined || f.spaceId === input.spaceId)
  );
}

export async function repairProposalMember(args: {
  proposal: {
    id: string;
    data: unknown;
    revisionHistory?: unknown;
  };
  userId: string;
  input: RepairMemberInput;
  expectedRevision: number;
  roster: Parameters<typeof mergeProposalRevision>[0]["roster"];
}): Promise<RepairMemberResult> {
  const { proposal, userId, input, expectedRevision } = args;
  const member = memberRepairsOf(proposal.data).find(
    (m) => m.key === input.key
  );
  const fix = member ? pickFix(member.fixes, input) : undefined;
  if (!member || !fix) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This fix is no longer offered for that item: reload the request to see what it needs now.",
    });
  }
  const actor = { userId, scopes: [] as string[], agentUserId: null };
  const answer = (fixed: "done" | "sent_for_approval", revision: number) => ({
    revision,
    member: { key: member.key, fixed },
  });

  if (fix.kind === "share_kind") {
    if (!fix.spaceId || !fix.fromSpaceId || !fix.profileSlug) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This kind cannot be shared from here.",
      });
    }
    const [kind] = await db
      .select({ id: profiles.id, scope: profiles.scope })
      .from(profiles)
      .where(
        and(
          eq(profiles.slug, fix.profileSlug),
          eq(profiles.workspaceId, fix.fromSpaceId),
          eq(profiles.isActive, true)
        )
      )
      .limit(1);
    if (!kind) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `The kind "${fix.kindName ?? fix.profileSlug}" is no longer in ${fix.fromSpaceName ?? "that space"}.`,
      });
    }
    const reasoning = `So "${member.title ?? member.key}" can be filed in ${fix.spaceName ?? "this space"}.`;
    if (kind.scope === "shared") {
      const granted = await grantProfileAccessDoor(actor, {
        profileId: kind.id,
        targetWorkspaceId: fix.spaceId,
        workspaceId: fix.fromSpaceId,
        reasoning,
      });
      return answer(
        granted.status === "proposed" ? "sent_for_approval" : "done",
        expectedRevision
      );
    }
    const changed = await changeKindScope(actor, {
      profileId: kind.id,
      scope: "shared",
      allowedWorkspaceIds: [fix.spaceId],
      workspaceId: fix.fromSpaceId,
      reasoning,
    });
    return answer(
      changed.status === "proposed" ? "sent_for_approval" : "done",
      expectedRevision
    );
  }

  if (fix.kind === "create_kind") {
    if (!fix.spaceId || !fix.profileSlug) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This kind cannot be created here: the request has no space.",
      });
    }
    const ctx = await createHubProtocolCallerContext(userId, [], fix.spaceId);
    const created = (await profilesRouter.createCaller(ctx).create({
      slug: fix.profileSlug,
      displayName: fix.kindName ?? fix.profileSlug,
      reasoning: `So "${member.title ?? member.key}" can be filed.`,
    })) as { status?: string };
    return answer(
      created?.status === "proposed" ? "sent_for_approval" : "done",
      expectedRevision
    );
  }

  // file_elsewhere: that one member now names the space where its kind lives.
  if (!fix.spaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Name the space to file it in.",
    });
  }
  const data = (proposal.data ?? {}) as { operations?: unknown };
  const operations = Array.isArray(data.operations) ? data.operations : [];
  const target = operations[member.opIndex] as { op?: unknown } | undefined;
  if (!target || target.op !== "create_entity") {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This request changed since it was read: reload it to see what it needs now.",
    });
  }
  await mergeProposalRevision({
    proposalId: proposal.id,
    actorId: userId,
    patch: {
      kind: "inner",
      fields: {
        operations: operations.map((op, i) =>
          i === member.opIndex
            ? { ...(op as object), targetWorkspaceId: fix.spaceId }
            : op
        ),
      },
    },
    roster: args.roster,
    // Under the row lock: a revise between the card and the press wins.
    expectedRevision,
  });
  return answer("done", expectedRevision + 1);
}
