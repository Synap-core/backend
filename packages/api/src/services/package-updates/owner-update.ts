/**
 * The OWNER of a space reads and accepts the update of its template, without
 * being a pod admin (a private space has none who could). The same plan and
 * the same apply as a pod admin's, narrowed to this one space:
 *
 *   - only what this space alone reads is written (`withinSpace`): its fields,
 *     views, automations, playbooks, names;
 *   - what every space reads waits for a pod admin and is listed
 *     (`forAdmin`): a shared kind, a change to existing records, a capability,
 *     another package it needs. While any of it waits, the update stays
 *     offered: the version is not recorded.
 *
 * The person's own act: an agent, an editor and another space's owner are
 * refused, in one sentence that says nothing about the space.
 */
import { TRPCError } from "@trpc/server";
import { db, and, eq, isNull, workspaces } from "@synap/database";
import {
  capabilityDisplayName,
  dependencyLines,
  missingCapabilities,
} from "./owner-update-needs.js";
import type {
  ApplySpacePackageUpdateInput,
  PackageUpdateApplyResult,
  PackageUpdatePlan,
} from "@synap-core/types/package-updates";
import type { Context } from "../../types/context.js";
import {
  applyItemChoices,
  archiveItemChoices,
  assertItemChoices,
  ownItems,
  readSpaceTemplateItems,
  templateLayersFor,
} from "../template-apply/template-items.js";
import { assertUpdateStillWaits } from "./apply-whole.js";
import { spaceDataChanges, wholePackagePlan } from "./plan.js";
import { actingAgentOf, refuseAgentCaller } from "./refusals.js";
import { assertPodAdmin } from "../../trpc.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { presentOwners } from "./space-writers.js";
import { listSpacePackages, type InstalledPackage } from "./standing.js";

interface OwnerCall {
  workspaceId: string;
  slug: string;
}

/** The caller, proven to be this space's owner, and the update they name. */
async function ownedUpdate(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  { workspaceId, slug }: OwnerCall
): Promise<{ userId: string; pkg: InstalledPackage }> {
  const userId = ctx.userId as string;
  const [live] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.archivedAt)))
    .limit(1);
  const owners = (await presentOwners([workspaceId])).get(workspaceId) ?? [];
  if (actingAgentOf(ctx) || !live || !owners.includes(userId))
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the owner of this space can review and accept its updates here.",
    });
  const pkg = (await listSpacePackages()).find(
    // Synap's own defaults are the pod's, on every space.
    (p) =>
      p.slug !== BASE_DEFAULTS_SLUG &&
      p.slug === slug &&
      p.workspaceIds.includes(workspaceId)
  );
  if (!pkg)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No update waits for "${slug}" in this space.`,
    });
  return { userId, pkg };
}

/** What waits for a pod admin, but for the kinds (layer one says those). */
async function waitsForAdmin(
  userId: string,
  pkg: InstalledPackage,
  workspaceId: string
): Promise<string[]> {
  const { layerTwo } = await templateLayersFor({ slug: pkg.slug, workspaceId });
  const [records, capabilities, needs] = await Promise.all([
    spaceDataChanges(pkg.slug),
    missingCapabilities(layerTwo.capabilities, workspaceId),
    dependencyLines({
      dependencies: layerTwo.dependencies,
      userId,
      workspaceId,
      selfSlug: pkg.slug,
    }),
  ]);
  return [
    ...records.map((c) => c.sentence),
    ...capabilities.map((c) => `Capability "${capabilityDisplayName(c)}"`),
    ...needs,
  ];
}

export async function getOwnSpaceUpdatePlan(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: OwnerCall
): Promise<PackageUpdatePlan> {
  const { userId, pkg } = await ownedUpdate(ctx, input);
  const { items } = await readSpaceTemplateItems(
    pkg.slug,
    input.workspaceId,
    userId
  );
  return wholePackagePlan(pkg, () => true, userId, {
    forAdmin: [
      ...(await waitsForAdmin(userId, pkg, input.workspaceId)),
      ...(await ownItems(items, input.workspaceId)).forAdmin,
    ],
  });
}

const withWarning = (lines: readonly string[]): { warning?: string } =>
  lines.length > 0 ? { warning: lines.join(" ") } : {};

export async function applyOwnSpaceUpdate(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: ApplySpacePackageUpdateInput
): Promise<PackageUpdateApplyResult> {
  const { workspaceId } = input;
  const { userId, pkg } = await ownedUpdate(ctx, input);
  assertUpdateStillWaits(pkg, input.expectedVersion);
  // Read before the first write: what is ticked must still be offered.
  const read = async () => {
    const { items } = await readSpaceTemplateItems(
      pkg.slug,
      workspaceId,
      userId
    );
    const own = await ownItems(items, workspaceId);
    return { own, space: { workspaceId, items: own.items } };
  };
  const { own, space } = await read();
  const ids = input.acceptItems ?? [];
  assertItemChoices(ids, [space]);
  const held = [
    ...(await waitsForAdmin(userId, pkg, workspaceId)),
    ...own.forAdmin,
  ];
  const notes = input.acceptItems
    ? await applyItemChoices({
        userId,
        packageSlug: pkg.slug,
        ids,
        spaces: [space],
      })
    : [];
  // Dynamic import: the workspaces router pulls a large graph.
  const { installTemplateFromCatalog } =
    await import("../../routers/workspaces.js");
  const reply = await installTemplateFromCatalog(
    { userId, agentUserId: null },
    {
      slug: pkg.slug,
      workspaceId,
      itemChoicesMade: input.acceptItems !== undefined,
      withinSpace: { workspaceId, held },
    }
  );
  if (ids.length > 0)
    await archiveItemChoices({
      userId,
      ids,
      spaces: [(await read()).space],
    });
  const waits = held.length > 0 || !!reply.reconciled?.heldForAdmin?.length;
  const ownPartFailed =
    !!reply.layers || !!reply.reconciled?.properties.lifecycles?.refused.length;
  const { answerForNow } = await import("./space-update-notices.js");
  await answerForNow(userId, pkg.slug, [workspaceId], input.expectedVersion);
  return {
    status: "applied",
    receipt: null,
    // What waits for a pod admin was on the page they accepted (`forAdmin`):
    // a warning says only what of their own part did not land.
    ...withWarning([
      ...notes,
      ...(reply.warning && (!waits || ownPartFailed) ? [reply.warning] : []),
    ]),
  };
}

/**
 * "Not now": this person is told no more of this version. As the owner of
 * `workspaceId`, for that space; else as a pod admin, for every space that
 * waits for it. Changes nothing of the update: it stays offered.
 */
export async function sayNotNow(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: { slug: string; workspaceId?: string }
): Promise<{ ok: true }> {
  const { answerForNow } = await import("./space-update-notices.js");
  if (input.workspaceId) {
    const { userId, pkg } = await ownedUpdate(ctx, {
      slug: input.slug,
      workspaceId: input.workspaceId,
    });
    if (pkg.hasUpdate && pkg.latestVersion)
      await answerForNow(
        userId,
        pkg.slug,
        [input.workspaceId],
        pkg.latestVersion
      );
    return { ok: true };
  }
  const userId = ctx.userId as string;
  await assertPodAdmin(userId);
  refuseAgentCaller(ctx, 'Only a person says "Not now" to an update.');
  const waiting = (await listSpacePackages()).filter(
    (p) => p.slug === input.slug && p.hasUpdate && p.latestVersion
  );
  if (waiting[0])
    await answerForNow(
      userId,
      input.slug,
      waiting.flatMap((p) => p.workspaceIds),
      waiting[0].latestVersion!
    );
  return { ok: true };
}
