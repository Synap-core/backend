/**
 * The OWNER of a space reads and accepts the update of its template, without
 * being a pod admin (a private space has none who could). The same plan and
 * the same apply as a pod admin's, narrowed to this one space:
 *
 *   - only what this space alone reads is written (`withinSpace`): its fields,
 *     views, automations, playbooks, names;
 *   - what every space reads waits for a pod admin and is listed
 *     (`forAdmin`): a shared kind, a change to existing records, a capability,
 *     another package it needs. They answer for it on their own
 *     (`admin-part.ts`), before or after the owner; the version is recorded
 *     once both have answered.
 *
 * The person's own act: an agent, an editor and another space's owner are
 * refused, in one sentence that says nothing about the space.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  isNull,
  readTemplateState,
  withAdvisoryLock,
  workspaces,
} from "@synap/database";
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
  itemChoices,
  ownItems,
  readSpaceTemplateItems,
  templateLayersFor,
} from "../template-apply/template-items.js";
import { assertUpdateStillWaits, runAgreedDataChanges } from "./apply-whole.js";
import {
  ALREADY_ACCEPTED,
  HALF_ACCEPTED,
  answerFor,
  readHalves,
  recordHalf,
  UPDATE_LOCK,
} from "./update-halves.js";
import {
  pendingSpaceDataChanges,
  spaceDataChanges,
  wholePackagePlan,
} from "./plan.js";
import { actingAgentOf, refuseAgentCaller } from "./refusals.js";
import { assertPodAdmin } from "../../trpc.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { recordRefusedVersion } from "../template-apply-finisher.js";
import { templateApplyWarningFor } from "../template-health.js";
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

/** The update as this space's owner reads it, whoever asks for it. */
export async function ownerPlan(
  ownerId: string,
  pkg: InstalledPackage,
  workspaceId: string
): Promise<PackageUpdatePlan> {
  const { items } = await readSpaceTemplateItems(
    pkg.slug,
    workspaceId,
    ownerId
  );
  return wholePackagePlan(pkg, () => true, ownerId, {
    forAdmin: [
      ...(await waitsForAdmin(ownerId, pkg, workspaceId)),
      ...(await ownItems(items, workspaceId)).forAdmin,
    ],
  });
}

/** The pod's sentence for the last apply, with the cause it recorded. */
async function whyUnfinished(workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const cause = readTemplateState(row?.settings)?.error;
  return (
    [await templateApplyWarningFor(workspaceId), cause]
      .filter(Boolean)
      .join(" ") || null
  );
}

export async function getOwnSpaceUpdatePlan(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: OwnerCall
): Promise<PackageUpdatePlan> {
  const { userId, pkg } = await ownedUpdate(ctx, input);
  const plan = await ownerPlan(userId, pkg, input.workspaceId);
  const said = await readHalves(
    input.workspaceId,
    pkg.slug,
    pkg.latestVersion ?? ""
  );
  const admin = said.admin && answerFor(said.admin, plan.forAdmin ?? []);
  // Both answered and still here: why, for the one whose space it is.
  const unfinished =
    admin && !said.owner ? await whyUnfinished(input.workspaceId) : null;
  return {
    ...plan,
    ...(unfinished ? { unfinished } : {}),
    answered: {
      ...(said.owner ? { owner: "yes" as const } : {}),
      ...(admin ? { admin } : {}),
    },
  };
}

const withWarning = (lines: readonly string[]): { warning?: string } =>
  lines.length > 0 ? { warning: lines.join(" ") } : {};

/** Is the space at this version now? Read from the one standing. */
const landedOn = async (slug: string, workspaceId: string): Promise<boolean> =>
  (await listSpacePackages()).every(
    (p) =>
      p.slug !== slug ||
      !p.workspaceIds.includes(workspaceId) ||
      p.hasUpdate !== true
  );

/**
 * Write the space's update as its owner, who holds the right to write in it.
 * `admin`: what a pod admin said of the part every space reads. Their "yes"
 * writes that part too, and only the `lines` they were shown.
 */
async function writeAsOwner(input: {
  ownerId: string;
  pkg: InstalledPackage;
  workspaceId: string;
  held: readonly string[];
  admin?: "yes" | "no";
  itemChoicesMade: boolean;
}) {
  const { ownerId, pkg, workspaceId, held, admin } = input;
  const notes: string[] = [];
  if (admin === "yes") {
    await runAgreedDataChanges(
      pkg.slug,
      (await pendingSpaceDataChanges(pkg.slug))
        .filter((c) => !c.destructive && held.includes(c.description))
        .map((c) => c.opKey)
    );
    const { items } = await readSpaceTemplateItems(
      pkg.slug,
      workspaceId,
      ownerId
    );
    const { shared } = await ownItems(items, workspaceId);
    // Theirs alone: the owner's own lines are not answered by this yes.
    const ids = itemChoices(shared).map((c) => c.id);
    if (ids.length > 0)
      notes.push(
        ...(await applyItemChoices({
          userId: ownerId,
          packageSlug: pkg.slug,
          ids,
          spaces: [{ workspaceId, items: shared }],
        }))
      );
  }
  // Dynamic import: the workspaces router pulls a large graph.
  const { installTemplateFromCatalog } =
    await import("../../routers/workspaces.js");
  const reply = await installTemplateFromCatalog(
    { userId: ownerId, agentUserId: null },
    {
      slug: pkg.slug,
      workspaceId,
      itemChoicesMade: input.itemChoicesMade,
      withinSpace: { workspaceId, held, ...(admin ? { admin } : {}) },
    }
  );
  return { reply, notes };
}

/** Both halves are answered: write what is left, as the owner. Did it land? */
export async function finishBothHalves(input: {
  ownerId: string;
  pkg: InstalledPackage;
  workspaceId: string;
  admin: "yes" | "no";
  lines: readonly string[];
}): Promise<boolean> {
  await writeAsOwner({
    ...input,
    held: input.lines,
    // The owner ticked theirs when they accepted.
    itemChoicesMade: true,
  });
  return landedOn(input.pkg.slug, input.workspaceId);
}

const DONE = {
  status: "applied",
  receipt: null,
  warning: ALREADY_ACCEPTED,
} satisfies PackageUpdateApplyResult;

export async function applyOwnSpaceUpdate(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: ApplySpacePackageUpdateInput
): Promise<PackageUpdateApplyResult> {
  await ownedUpdate(ctx, input);
  const result = await withAdvisoryLock(UPDATE_LOCK, input.slug, () =>
    applyOwnUnderLock(ctx, input)
  );
  const { syncSpaceUpdateNotices } = await import("./space-update-notices.js");
  await syncSpaceUpdateNotices();
  return result;
}

async function applyOwnUnderLock(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: ApplySpacePackageUpdateInput
): Promise<PackageUpdateApplyResult> {
  const { workspaceId, expectedVersion } = input;
  const { userId, pkg } = await ownedUpdate(ctx, input);
  if (pkg.hasUpdate === false && pkg.latestVersion === expectedVersion)
    return DONE;
  assertUpdateStillWaits(pkg, expectedVersion);
  const at = { workspaceId, slug: pkg.slug, version: expectedVersion };
  const said = await readHalves(workspaceId, pkg.slug, expectedVersion);
  if (said.owner) return { ...DONE, warning: HALF_ACCEPTED };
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
  // An admin who answered first was shown every line: nothing else is theirs.
  const admin = said.admin
    ? answerFor(
        said.admin,
        (await ownerPlan(userId, pkg, workspaceId)).forAdmin ?? []
      )
    : undefined;
  const held = admin
    ? said.admin!.lines
    : [...(await waitsForAdmin(userId, pkg, workspaceId)), ...own.forAdmin];
  const ticked = input.acceptItems
    ? await applyItemChoices({
        userId,
        packageSlug: pkg.slug,
        ids,
        spaces: [space],
      })
    : [];
  const { reply, notes } = await writeAsOwner({
    ownerId: userId,
    pkg,
    workspaceId,
    held,
    admin,
    itemChoicesMade: input.acceptItems !== undefined,
  });
  if (ids.length > 0)
    await archiveItemChoices({
      userId,
      ids,
      spaces: [(await read()).space],
    });
  const waits =
    !admin && (held.length > 0 || !!reply.reconciled?.heldForAdmin?.length);
  const ownPartFailed =
    !!reply.layers || !!reply.reconciled?.properties.lifecycles?.refused.length;
  // Their half is done: landed, or only an admin's answer is missing. Else it
  // stays theirs, to finish.
  if ((waits && !ownPartFailed) || (await landedOn(pkg.slug, workspaceId)))
    await recordHalf(at, {
      owner: { said: "yes", by: userId, at: new Date().toISOString() },
    });
  return {
    status: "applied",
    receipt: null,
    // What waits for a pod admin was on the page they accepted (`forAdmin`):
    // a warning says only what of their own part did not land.
    ...withWarning([
      ...ticked,
      ...notes,
      ...(reply.warning && (!waits || ownPartFailed) ? [reply.warning] : []),
    ]),
  };
}

/**
 * The owner refuses this version: it is recorded with nothing of it applied,
 * and a newer one is offered. What it brought for every space goes with it.
 */
export async function skipOwnSpaceUpdate(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: ApplySpacePackageUpdateInput
): Promise<{ ok: true }> {
  await ownedUpdate(ctx, input);
  await withAdvisoryLock(UPDATE_LOCK, input.slug, async () => {
    const { userId, pkg } = await ownedUpdate(ctx, input);
    assertUpdateStillWaits(pkg, input.expectedVersion);
    await recordRefusedVersion(
      {
        workspaceId: input.workspaceId,
        slug: pkg.slug,
        version: input.expectedVersion,
      },
      userId
    );
  });
  const { syncSpaceUpdateNotices } = await import("./space-update-notices.js");
  await syncSpaceUpdateNotices();
  return { ok: true };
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
