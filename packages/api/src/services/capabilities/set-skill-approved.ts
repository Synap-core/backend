/**
 * ONE door for turning a capability verb (its backing skill) on or off.
 *
 * `skills.setApproved` and `capabilities.setToolEnabled` each carried their own
 * copy of the gate and the write, and had already drifted: only one wrote an
 * audit entry. Both now call this, and so does the `capability.enable` executor
 * (through `skills.setApproved`), so a verb enabled from ANY surface gets the
 * same gate, the same audit, and the same follow-up.
 *
 * Gate: the ONE skill authority rule (`holdsSkillAuthority`, read from the
 * skill's scope by `skillScopeReach`): a skill that stays in its space
 * (`workspace` or `user` scope, bound to a space) needs that space's OWNER;
 * a pod-scoped or unscoped skill needs a pod admin WHATEVER space its row
 * names, because every agent of the pod reads it (`visibleSkillsWhere`;
 * finding 1f9dedf5).
 *
 * Follow-up: turning a verb ON re-queues the connections of the pack it belongs
 * to, so a sync that failed for want of it runs again instead of showing a
 * stale "not turned on". Best-effort — the enable itself has already landed.
 */
import type { PresenceProof } from "@synap-core/types/presence";
import { assertPresenceForRequest } from "../presence/gate.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  skills,
  links,
  getActingAgentUserId,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { holdsSkillAuthority } from "../skills/skill-write-authority.js";
import { skillScopeReach } from "./install-scope.js";
import { auditLog } from "../../utils/audit-log.js";
import { enqueueSyncForCapability } from "./capability-nango-sync.js";
import { invalidateUrlReaderCache } from "./url-reader-cache.js";

const logger = createLogger({ module: "set-skill-approved" });

/**
 * Approval is the HUMAN step: turning a verb or a tool ON is the owner's OK
 * that an agent-authored skill may run or load. An agent key is remapped to
 * its human owner (`userId` = the human), so the owner-role check below reads
 * a human and passes — an agent could approve its OWN draft. Refuse any acting
 * agent: the server-side ALS every key door enters (`runWithActingAgent`, which
 * a caller cannot drop) or a caller-supplied one. Same rule as
 * `rejectAgentReviewer` on proposals (an agent may never approve).
 */
export function refuseAgentApprover(agentUserId?: string | null): void {
  if (agentUserId ?? getActingAgentUserId()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "An agent credential cannot approve — approval is the human step. Approve from a human session.",
    });
  }
}

export async function setSkillApproved(input: {
  userId: string;
  skillId: string;
  approved: boolean;
  /** The caller's acting agent when the door knows it (`ctx.agentUserId`). */
  agentUserId?: string | null;
  /**
   * Proof of presence (W3, founder 4 Nov: turning a skill ON is sensitive).
   * The `skill/*` executor passes `presenceChecked` instead: the approval that
   * runs it already checked the proof (`applyProposalApproval`); so does
   * `enableMany` (`capabilityBatch`): one proof named the whole set. A
   * marketplace install (`marketInstall`, `enable-on-install.ts`): the
   * person's Install click, or their approval of an agent's install, is the
   * presence (founder 13 Dec 2026, card tools-on-by-default on session
   * 97983dfa); that file decides which rows, and only it passes this.
   */
  presence?: PresenceProof | null;
  presenceChecked?:
    "applyProposalApproval" | "capabilityBatch" | "marketInstall";
  door?: string;
}) {
  refuseAgentApprover(input.agentUserId);
  // Turning OFF only takes power away; turning ON needs the person.
  if (input.approved && input.presenceChecked === undefined) {
    await assertPresenceForRequest({
      userId: input.userId,
      kind: "skill",
      id: input.skillId,
      proof: input.presence ?? null,
      door: input.door ?? "setSkillApproved",
    });
  }
  const existing = await db.query.skills.findFirst({
    where: eq(skills.id, input.skillId),
  });
  if (!existing) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
  }
  if (!(await holdsSkillAuthority(input.userId, existing))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        existing.workspaceId && skillScopeReach(existing.scope) === "space"
          ? "Only workspace owners can turn this verb on or off."
          : "Only a pod admin can turn this verb on or off: every agent of the pod reads it.",
    });
  }

  const [updated] = await db
    .update(skills)
    .set({
      approved: input.approved,
      updatedAt: new Date(),
      // A guide a person turned off is one they left off: it does not ask.
      ...(input.approved || existing.kind !== "instruction"
        ? {}
        : {
            metadata: (await import("./guides-left-off.js")).leftOffBy(
              input.userId
            ),
          }),
    })
    .where(eq(skills.id, input.skillId))
    .returning();
  invalidateUrlReaderCache(); // a reader verb may have turned on or off

  auditLog({
    subjectType: "skill",
    action: "update",
    phase: "completed",
    subjectId: input.skillId,
    userId: input.userId,
    workspaceId: existing.workspaceId || undefined,
    data: { approved: input.approved },
  });

  if (input.approved && existing.approved !== true) {
    await resyncPacksOf(input.skillId);
  }
  return updated!;
}

async function resyncPacksOf(skillId: string): Promise<void> {
  try {
    const packs = await db
      .select({ id: links.toId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "skill"),
          eq(links.fromId, skillId),
          eq(links.toType, "capability"),
          eq(links.linkType, "member_of")
        )
      );
    for (const pack of packs) {
      await enqueueSyncForCapability(String(pack.id));
    }
  } catch (err) {
    logger.warn(
      { err, skillId },
      "verb enabled, but re-queueing its pack's connection sync failed"
    );
  }
}
