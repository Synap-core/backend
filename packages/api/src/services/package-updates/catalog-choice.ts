/**
 * One space has another version of a template than the catalog, and it may be
 * newer (`InstalledPackage.differsIn`): nothing that runs by itself changes
 * it, and it is in no list of updates. A person can still choose the catalog's
 * version for it, here, in a step of its own: they are told that the pod cannot
 * tell which is newer, they see what would change, and they say yes.
 *
 * Who: whoever may accept this space's ordinary updates, by the same two
 * checks: a pod admin who may write in it, or its owner, whose yes leaves what
 * every space reads to a pod admin. Never an agent.
 *
 * No procedure serves it yet: both come with the page that shows the choice.
 */
import { TRPCError } from "@trpc/server";
import type {
  ApplySpacePackageUpdateInput,
  PackageUpdateApplyResult,
  PackageUpdatePlan,
} from "@synap-core/types/package-updates";

import type { Context } from "../../types/context.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { applyCatalogChoice } from "./apply-whole.js";
import { applyOwnSpaceUpdate, getOwnSpaceUpdatePlan } from "./owner-update.js";
import { readableBy, wholePackagePlan } from "./plan.js";
import { actingAgentOf } from "./refusals.js";
import { spacesWritableBy } from "./space-writers.js";
import { asChoiceFor, listSpacePackages } from "./standing.js";

interface Asked {
  workspaceId: string;
  slug: string;
}

/** Does this person accept its updates as a pod admin? Else, as its owner. */
async function asPodAdmin(ctx: Context, workspaceId: string) {
  const userId = ctx.userId as string;
  return (
    (await isPodAdmin(userId)) &&
    (await spacesWritableBy([userId], [workspaceId])).has(workspaceId)
  );
}

/** What taking the catalog's version would change, and the sentence to read first. */
export async function getCatalogChoice(
  ctx: Context,
  asked: Asked
): Promise<PackageUpdatePlan & { differs: string }> {
  const userId = ctx.userId as string;
  const own = !(await asPodAdmin(ctx, asked.workspaceId));
  // Refuses anybody but the owner before it says anything of the space.
  const plan = own ? await getOwnSpaceUpdatePlan(ctx, asked, true) : null;
  const pkg = (await listSpacePackages())
    .filter((p) => p.slug === asked.slug)
    .flatMap((p) => asChoiceFor(p, asked.workspaceId) ?? [])[0];
  if (!pkg)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `There is no choice to make about "${asked.slug}" on this space.`,
    });
  return {
    ...(plan ??
      (await wholePackagePlan(pkg, await readableBy({ userId }), userId))),
    differs: pkg.reason!,
  };
}

/** The person's yes. Never an agent's. */
export async function takeCatalogVersion(
  ctx: Context,
  input: ApplySpacePackageUpdateInput & { acceptDataChanges?: string[] }
): Promise<PackageUpdateApplyResult> {
  if (actingAgentOf(ctx as { agentUserId?: string | null }))
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person chooses the catalog's version for a space that may be newer.",
    });
  return (await asPodAdmin(ctx, input.workspaceId))
    ? applyCatalogChoice(
        ctx.userId as string,
        input.workspaceId,
        input.slug,
        input
      )
    : applyOwnSpaceUpdate(ctx, input, true);
}
