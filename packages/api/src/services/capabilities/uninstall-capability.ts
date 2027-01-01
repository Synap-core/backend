/**
 * Capability Uninstaller — tear down a capability container and its orphaned members.
 *
 * Deletion logic (links table is POLYMORPHIC — from_id/to_id are TEXT, no FK):
 *   1. Collect member ids: from_id of links where to_type='capability' AND to_id=containerId.
 *   2. Delete links where (to_type='capability' AND to_id=containerId)
 *      OR from_id IN members OR to_id IN members.
 *   3. Delete member skills/tools that are NOT linked to any OTHER capability
 *      container (orphans only — shared members are preserved).
 *   4. Delete the container row itself.
 *
 * All steps run inside a single transaction so a crash leaves the DB consistent.
 */

import { invalidateUrlReaderCache } from "./url-reader-cache.js";
import { db, eq, and, or, inArray } from "@synap/database";
import {
  capabilities as capabilitiesTable,
  tools as toolsTable,
  skills as skillsTable,
  links,
  secrets as secretsTable,
} from "@synap/database/schema";
import { isNull } from "@synap/database";
import type { Context } from "../../types/context.js";
import { requireUserId } from "../../utils/user-scoped.js";
import { lockTools } from "../tools/lock-tools.js";
import { assertNoAddOnsOf } from "./addon.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { TRPCError } from "@trpc/server";

/**
 * Uninstall a capability container by id.
 *
 * Does NOT accept a workspaceId from the caller — it is loaded from the
 * container row itself, so the caller cannot spoof scope.
 *
 * Auth (enforced by the caller / tRPC procedure):
 *   - container.workspaceId non-null → workspace owner
 *   - container.workspaceId null    → pod admin
 */
export async function uninstallCapability(
  containerId: string,
  ctx: Context
): Promise<{ success: true; deleted: { tools: number; skills: number } }> {
  // A base with add-ons installed stays: they run through its tool rows
  // (services/capabilities/addon.ts). Refused before anything is deleted.
  const [container] = await db
    .select({ id: capabilitiesTable.id, name: capabilitiesTable.name })
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.id, containerId))
    .limit(1);
  if (container)
    await assertNoAddOnsOf(db, requireUserId(ctx.userId), container);
  try {
    return await uninstallInTx(containerId);
  } finally {
    invalidateUrlReaderCache(); // its reader verbs are gone
  }
}

/**
 * An AI's uninstall is a request the person approves (`capability/delete`),
 * as `tools.delete` and `skills.delete` are. Called by both entrances AFTER
 * their owner / pod-admin floor, so nothing is filed for a caller who could
 * not do it. `null` means go on and uninstall (a person's own call);
 * otherwise the request that was filed. A base with add-ons installed is
 * refused here too, before anything is filed.
 */
export async function askBeforeUninstall(opts: {
  userId: string;
  container: { id: string; name: string; workspaceId: string | null };
}): Promise<{ status: "proposed"; proposalId: string } | null> {
  const { userId, container } = opts;
  await assertNoAddOnsOf(db, userId, container);
  const going = await membersGoingWith(db, container.id);
  const perm = await checkPermissionOrPropose({
    userId,
    workspaceId: container.workspaceId ?? undefined,
    subjectType: "capability",
    action: "delete",
    reasoning:
      "Uninstall this capability: the tools and skills that belong only to it are deleted with it.",
    data: {
      id: container.id,
      name: container.name,
      toolsRemoved: going.orphanToolIds.length,
      skillsRemoved: going.orphanSkillIds.length,
    },
  });
  if ("denied" in perm && perm.denied)
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  if ("proposalId" in perm)
    return { status: "proposed", proposalId: perm.proposalId };
  return null;
}

/**
 * The container's member tools and skills, and which of them go with it:
 * those linked to no OTHER capability. Read before any link is deleted (a
 * deleted link would make every shared member look like an orphan).
 */
async function membersGoingWith(
  q: Pick<typeof db, "select">,
  containerId: string
): Promise<{
  orphanToolIds: string[];
  orphanSkillIds: string[];
}> {
  // ── 1. Collect member ids ─────────────────────────────────────────────────
  const memberLinks = await q
    .select({ fromType: links.fromType, fromId: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.toType, "capability"),
        eq(links.toId, containerId),
        eq(links.linkType, "member_of")
      )
    );

  const memberToolIds = memberLinks
    .filter((l) => l.fromType === "tool")
    .map((l) => l.fromId);
  const memberSkillIds = memberLinks
    .filter((l) => l.fromType === "skill")
    .map((l) => l.fromId);
  const allMemberIds = memberLinks.map((l) => l.fromId);

  // ── 2. Classify orphan vs SHARED members — BEFORE any delete ──────────────
  // A member is SHARED when it is `member_of` another capability too; those
  // must survive (with their other links). We compute this from a snapshot
  // taken BEFORE deleting any links — deleting first would make the surviving
  // links invisible to a follow-up query (read-your-writes inside the txn),
  // which would misclassify every shared member as an orphan and delete it.
  const sharedToolIds = new Set<string>();
  const sharedSkillIds = new Set<string>();
  if (allMemberIds.length > 0) {
    const otherCapLinks = await q
      .select({
        fromType: links.fromType,
        fromId: links.fromId,
        toId: links.toId,
      })
      .from(links)
      .where(
        and(
          eq(links.toType, "capability"),
          eq(links.linkType, "member_of"),
          inArray(links.fromId, allMemberIds)
        )
      );
    for (const l of otherCapLinks) {
      if (l.toId === containerId) continue; // this container's own edge
      if (l.fromType === "tool") sharedToolIds.add(l.fromId);
      else if (l.fromType === "skill") sharedSkillIds.add(l.fromId);
    }
  }
  return {
    orphanToolIds: memberToolIds.filter((id) => !sharedToolIds.has(id)),
    orphanSkillIds: memberSkillIds.filter((id) => !sharedSkillIds.has(id)),
  };
}

function uninstallInTx(
  containerId: string
): Promise<{ success: true; deleted: { tools: number; skills: number } }> {
  return db.transaction(async (tx) => {
    // ── 1-2. Member ids, and which are orphans vs SHARED ──────────────────────
    const { orphanToolIds, orphanSkillIds } = await membersGoingWith(
      tx,
      containerId
    );
    const orphanIds = [...orphanToolIds, ...orphanSkillIds];

    // ── 3. Delete links: this container's member edges + the ORPHANS' links ───
    // Shared members KEEP their links to the other capabilities they belong to,
    // so we never touch a link unless it points at this container or at an orphan.
    const linkConditions = [
      and(eq(links.toType, "capability"), eq(links.toId, containerId)),
      // Its own outgoing edges too: an add-on's `extends` edge to its base
      // must not outlive it.
      and(eq(links.fromType, "capability"), eq(links.fromId, containerId)),
    ];
    if (orphanIds.length > 0) {
      linkConditions.push(inArray(links.fromId, orphanIds));
      linkConditions.push(inArray(links.toId, orphanIds));
    }
    await tx.delete(links).where(or(...linkConditions));

    // ── 4. Delete the orphaned members (shared members are preserved) ─────────
    let deletedTools = 0;
    let deletedSkills = 0;
    if (orphanToolIds.length > 0) {
      await lockTools(tx, orphanToolIds);
      await tx.delete(toolsTable).where(inArray(toolsTable.id, orphanToolIds));
      deletedTools = orphanToolIds.length;
    }
    if (orphanSkillIds.length > 0) {
      await tx
        .delete(skillsTable)
        .where(inArray(skillsTable.id, orphanSkillIds));
      deletedSkills = orphanSkillIds.length;
    }

    // ── 5. Delete the container row ───────────────────────────────────────────
    await tx
      .delete(capabilitiesTable)
      .where(eq(capabilitiesTable.id, containerId));

    // ── 6. Soft-delete this capability's connection rows ──────────────────────
    // The vault (`secrets`) IS the connection registry: rows with this
    // `capability_id` are the capability's stored connections. With the
    // capability gone they're meaningless, so soft-delete them (recoverable, and
    // it keeps the vault free of dangling connection rows). Plain personal-vault
    // entries (capability_id NULL) are never touched.
    await tx
      .update(secretsTable)
      .set({ deletedAt: new Date(), isDefault: false })
      .where(
        and(
          eq(secretsTable.capabilityId, containerId),
          isNull(secretsTable.deletedAt)
        )
      );

    return {
      success: true as const,
      deleted: { tools: deletedTools, skills: deletedSkills },
    };
  });
}
