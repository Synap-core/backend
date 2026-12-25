/**
 * One space has another version of a template than the catalog, and it may be
 * newer (`InstalledPackage.differsIn`): nothing that runs by itself changes
 * it, and it is in no list of updates. A person can still choose the catalog's
 * version for it, here, in a step of its own: they are told that the pod cannot
 * tell which is newer, they see what would change, and they say yes.
 */
import { TRPCError } from "@trpc/server";
import type {
  ApplySpacePackageUpdateInput,
  PackageUpdateApplyResult,
  PackageUpdatePlan,
} from "@synap-core/types/package-updates";

import type { Context } from "../../types/context.js";
import { applyCatalogChoice, assertUpdateStillWaits } from "./apply-whole.js";
import { readableBy, wholePackagePlan } from "./plan.js";
import { actingAgentOf } from "./refusals.js";
import { spacesWritableBy } from "./space-writers.js";
import { listSpacePackages, type InstalledPackage } from "./standing.js";

interface Asked {
  workspaceId: string;
  slug: string;
}

/** The package as an update of this space alone; refused unless it differs. */
async function asUpdate(
  userId: string,
  { workspaceId, slug }: Asked
): Promise<InstalledPackage> {
  const pkg = (await spacesWritableBy([userId], [workspaceId])).has(workspaceId)
    ? (await listSpacePackages()).find(
        (p) => p.slug === slug && p.differsIn?.includes(workspaceId)
      )
    : undefined;
  if (!pkg)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `There is no choice to make about "${slug}" on this space.`,
    });
  return { ...pkg, hasUpdate: true, workspaceIds: [workspaceId] };
}

/** What taking the catalog's version would change, and the sentence to read first. */
export async function getCatalogChoice(
  ctx: Context,
  asked: Asked
): Promise<PackageUpdatePlan & { differs: string }> {
  const userId = ctx.userId as string;
  const pkg = await asUpdate(userId, asked);
  return {
    ...(await wholePackagePlan(pkg, await readableBy({ userId }), userId)),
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
  const userId = ctx.userId as string;
  const pkg = await asUpdate(userId, input);
  assertUpdateStillWaits(pkg, input.expectedVersion);
  return applyCatalogChoice(userId, input.workspaceId, input.slug, input);
}
