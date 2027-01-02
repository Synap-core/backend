/**
 * Where a declared reaction's rule is kept, and whose it is. A reaction moves
 * records of one kind (its parent): a rule about a kind that belongs to a
 * space is that space's, and one about a person's own kind is that person's,
 * whatever space its relation is declared in. Only a kind of the whole pod
 * (whose reactions a pod admin declares) gives a rule for the whole pod.
 */
import { db, eq, profiles, workspaces } from "@synap/database";
import type { ReactionDeclaration } from "@synap/jobs/utils/reactions.js";
import type { RuleScope } from "../rules/index.js";

export async function ruleHomeOf(
  r: ReactionDeclaration,
  base: RuleScope
): Promise<{ scope: RuleScope; userId: string | null }> {
  const via = r.via as unknown as
    | {
        link?: string;
        parent?: string;
        sourceProfileId?: string;
        targetProfileId?: string;
      }
    | undefined;
  const kindId =
    via?.link === "relation"
      ? via.parent === "source"
        ? via.sourceProfileId
        : via.targetProfileId
      : undefined;
  if (base.kind !== "pod" || !kindId) return { scope: base, userId: null };
  const [kind] = await db
    .select({ workspaceId: profiles.workspaceId, userId: profiles.userId })
    .from(profiles)
    .where(eq(profiles.id, kindId))
    .limit(1);
  if (kind?.workspaceId) {
    const [space] = await db
      .select({ ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, kind.workspaceId))
      .limit(1);
    return {
      scope: { kind: "workspace", workspaceId: kind.workspaceId },
      userId: space?.ownerId ?? null,
    };
  }
  if (kind?.userId) return { scope: { kind: "user" }, userId: kind.userId };
  return { scope: base, userId: null };
}
