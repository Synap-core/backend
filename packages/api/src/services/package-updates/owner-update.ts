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
import { createLogger } from "@synap-core/core";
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
  PackageDataChange,
  PackageUpdateApplyResult,
  PackageUpdatePlan,
} from "@synap-core/types/package-updates";
import type { Context } from "../../types/context.js";
import {
  answeredItems,
  applyItemChoices,
  archiveItemChoices,
  assertItemChoices,
  assertMovable,
  assertShown,
  itemChoices,
  itemsWaiting,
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
  tellAnew,
  UPDATE_LOCK,
  type AdminAnswer,
  type AdminHalf,
} from "./update-halves.js";
import { takenByYes } from "./admin-asks.js";
import { assertWidenable } from "./skill-reach.js";
import {
  pendingSpaceDataChanges,
  spaceDataChanges,
  wholePackagePlan,
} from "./plan.js";
import {
  actingAgentOf,
  packageUpdateRefusal,
  refuseAgentCaller,
} from "./refusals.js";
import { assertPodAdmin } from "../../trpc.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { recordRefusedVersion } from "../template-apply-finisher.js";
import { templateApplyWarningFor } from "../template-health.js";
import { presentOwners } from "./space-writers.js";
import {
  asChoiceFor,
  isAcceptable,
  listSpacePackages,
  type InstalledPackage,
} from "./standing.js";

const logger = createLogger({ module: "owner-update" });

interface OwnerCall {
  workspaceId: string;
  slug: string;
}
/**
 * `true`: not an update that waits, but the catalog's version chosen over
 * another one the space has (`catalog-choice.ts`). The same owner, page and
 * writes; what differs is that nothing offered it.
 */
type Choice = boolean;

/** The caller, proven to be this space's owner, and the update they name. */
async function ownedUpdate(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  { workspaceId, slug }: OwnerCall,
  choice: Choice = false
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
  const pkg = (await listSpacePackages())
    // Synap's own defaults are the pod's, on every space.
    .filter((p) => p.slug !== BASE_DEFAULTS_SLUG && p.slug === slug)
    .flatMap((p) =>
      choice
        ? (asChoiceFor(p, workspaceId) ?? [])
        : p.workspaceIds.includes(workspaceId)
          ? [p]
          : []
    )[0];
  if (!pkg)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: choice
        ? `There is no choice to make about "${slug}" on this space.`
        : `No update waits for "${slug}" in this space.`,
    });
  return { userId, pkg };
}

const saidToOperator = new Set<string>();
/**
 * A change that also retires a type: no update runs it, an operator does. It
 * is on nobody's page and holds nothing; the log says it once.
 */
function operatorStep(slug: string, change: PackageDataChange): boolean {
  if (!change.destructive) return false;
  const key = `${slug}:${change.id}`;
  if (!saidToOperator.has(key)) {
    saidToOperator.add(key);
    logger.warn(
      { slug, change: change.id },
      "a template's record change retires a type: an operator runs it, no update does"
    );
  }
  return true;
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
    ...records.filter((c) => !operatorStep(pkg.slug, c)).map((c) => c.sentence),
    ...capabilities.map((c) => `Capability "${capabilityDisplayName(c)}"`),
    ...needs,
  ];
}

/** The update as this space's owner reads it, whoever asks for it. */
export async function ownerPlan(
  ownerId: string,
  pkg: InstalledPackage,
  workspaceId: string
): Promise<{ plan: PackageUpdatePlan; half: AdminHalf }> {
  const { items } = await readSpaceTemplateItems(
    pkg.slug,
    workspaceId,
    ownerId
  );
  const { forAdmin, asks } = await ownItems(items, workspaceId, ownerId);
  const plan = await wholePackagePlan(pkg, () => true, ownerId, {
    forAdmin: [
      ...(await waitsForAdmin(ownerId, pkg, workspaceId)),
      ...forAdmin,
    ],
  });
  const half = {
    lines: plan.forAdmin ?? [],
    asks: asks.filter((a) => !a.saidNo),
    folded: asks.filter((a) => a.saidNo),
  };
  return {
    plan: {
      ...plan,
      forAdmin: [...half.lines, ...half.asks.map((a) => a.label)],
    },
    half,
  };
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
  input: OwnerCall,
  choice: Choice = false
): Promise<PackageUpdatePlan> {
  const { userId, pkg } = await ownedUpdate(ctx, input, choice);
  const { plan, half } = await ownerPlan(userId, pkg, input.workspaceId);
  const said = await readHalves(
    input.workspaceId,
    pkg.slug,
    pkg.latestVersion ?? ""
  );
  const admin = said.admin && answerFor(said.admin, half);
  // Both answered and still here: why, for the one whose space it is. One that
  // only waits for their setup says that instead (`waitsForSetup`).
  const unfinished =
    admin && !said.owner && !plan.waitsForSetup
      ? await whyUnfinished(input.workspaceId)
      : null;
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
      (!p.differsIn?.includes(workspaceId) &&
        (!p.workspaceIds.includes(workspaceId) || !isAcceptable(p)))
  );

/**
 * Write the space's update as its owner, who holds the right to write in it.
 * `answer`: what a pod admin said of the part every space reads. Their "yes"
 * writes that part too: the `lines` they were shown, and the boxes they ticked.
 */
async function writeAsOwner(input: {
  ownerId: string;
  pkg: InstalledPackage;
  workspaceId: string;
  held: readonly string[];
  /** `said: "no"` with nothing shown: nothing was left for an admin. */
  answer?: Pick<AdminAnswer, "said" | "choices" | "ticked">;
  itemChoicesMade: boolean;
  /** The version the owner chose over the one the space has. */
  chosenVersion?: string;
}) {
  const { ownerId, pkg, workspaceId, held, answer } = input;
  const admin = answer?.said;
  const notes: string[] = [];
  if (admin === "yes")
    await runAgreedDataChanges(
      pkg.slug,
      (await pendingSpaceDataChanges(pkg.slug))
        .filter((c) => !c.destructive && held.includes(c.description))
        .map((c) => c.opKey)
    );
  if (answer) {
    const { items } = await readSpaceTemplateItems(
      pkg.slug,
      workspaceId,
      ownerId
    );
    // Theirs alone: the owner's own lines are not answered here.
    const { shared, asks } = await ownItems(items, workspaceId, ownerId);
    const shown = asks.filter((a) => answer.choices?.includes(a.id));
    const ticked = new Set(answer.ticked);
    // One that cannot be opened is named and left; the rest goes on.
    for (const r of shared.reach) {
      const box = shown.find((a) => a.itemId === r.id && ticked.has(a.id));
      if (!box) continue;
      try {
        await assertWidenable(ownerId, [r], new Set([r.id]));
      } catch (err) {
        if (!(err instanceof TRPCError)) throw err;
        ticked.delete(box.id);
        notes.push(err.message);
      }
    }
    const taken = admin === "yes" ? takenByYes(shared) : [];
    // Only what they were shown is answered; the rest stays a question.
    const answered = new Set([...taken, ...shown.map((a) => a.itemId)]);
    const of = <T extends { id: string }>(list: T[]) =>
      list.filter((item) => answered.has(item.id));
    if (answered.size > 0)
      notes.push(
        ...(
          await applyItemChoices({
            userId: ownerId,
            ids: [
              ...taken,
              ...shown.filter((a) => ticked.has(a.id)).map((a) => a.itemId),
            ],
            spaces: [
              {
                workspaceId,
                packageSlug: pkg.slug,
                items: {
                  ...shared,
                  names: of(shared.names),
                  left: of(shared.left),
                  reach: of(shared.reach),
                },
              },
            ],
          })
        ).warnings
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
      chosenVersion: input.chosenVersion,
    }
  );
  return { reply, notes };
}

/** Both halves are answered: write what is left, as the owner. Did it land? */
export async function finishBothHalves(input: {
  ownerId: string;
  pkg: InstalledPackage;
  workspaceId: string;
  /** None: nothing was left for an admin to answer. */
  answer: AdminAnswer | undefined;
}): Promise<boolean> {
  await writeAsOwner({
    ...input,
    answer: input.answer ?? { said: "no" },
    held: input.answer?.lines ?? [],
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
  input: ApplySpacePackageUpdateInput,
  choice: Choice = false
): Promise<PackageUpdateApplyResult> {
  await ownedUpdate(ctx, input, choice);
  const result = await withAdvisoryLock(UPDATE_LOCK, input.slug, () =>
    applyOwnUnderLock(ctx, input, choice)
  );
  const { syncSpaceUpdateNotices } = await import("./space-update-notices.js");
  await syncSpaceUpdateNotices();
  return result;
}

async function applyOwnUnderLock(
  ctx: Pick<Context, "userId"> & { agentUserId?: string | null },
  input: ApplySpacePackageUpdateInput,
  choice: Choice
): Promise<PackageUpdateApplyResult> {
  const { workspaceId, expectedVersion } = input;
  const { userId, pkg } = await ownedUpdate(ctx, input, choice);
  if (
    !isAcceptable(pkg) &&
    pkg.hasUpdate === false &&
    pkg.latestVersion === expectedVersion
  )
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
    const own = await ownItems(items, workspaceId, userId);
    return {
      own,
      space: { workspaceId, packageSlug: pkg.slug, items: own.items },
    };
  };
  const { own, space } = await read();
  // Their page could not read the boxes, or is an old one: such a yes would
  // land the version with their questions unanswered.
  if (!input.acceptItems && itemChoices(own.items).some((c) => !c.saidNo))
    throw packageUpdateRefusal(
      "PRECONDITION_FAILED",
      "PAGE_OUT_OF_DATE",
      "Reload the page: there are choices for you. Nothing was written."
    );
  const ids = input.acceptItems ?? [];
  assertShown(input);
  assertItemChoices(ids, [space]);
  const answered = answeredItems(own.items, input);
  const unseen = itemsWaiting(own.items, input);
  // It can refuse: before the first write.
  await assertWidenable(userId, own.items.reach, new Set(ids));
  await assertMovable(userId, [space], new Set(ids));
  // An admin who answered first was shown every line: nothing else is theirs.
  const admin = said.admin
    ? answerFor(said.admin, (await ownerPlan(userId, pkg, workspaceId)).half)
    : undefined;
  const held = admin
    ? said.admin!.lines
    : [
        ...(await waitsForAdmin(userId, pkg, workspaceId)),
        ...own.forAdmin,
        ...own.asks.filter((a) => !a.saidNo).map((a) => a.label),
      ];
  const { warnings: ticked, stayed } = input.acceptItems
    ? await applyItemChoices({
        userId,
        ids,
        spaces: [{ ...space, items: answered }],
      })
    : { warnings: [], stayed: new Set<string>() };
  // A move they ticked was refused as it was made: it stays their question.
  const answeredAll = unseen.length === 0 && stayed.size === 0;
  const { reply, notes } = await writeAsOwner({
    ownerId: userId,
    pkg,
    workspaceId,
    held,
    ...(admin ? { answer: said.admin } : {}),
    itemChoicesMade: answeredAll,
    ...(choice ? { chosenVersion: expectedVersion } : {}),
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
  if (
    answeredAll &&
    ((waits && !ownPartFailed) || (await landedOn(pkg.slug, workspaceId)))
  ) {
    await recordHalf(
      at,
      { owner: { said: "yes", by: userId, at: new Date().toISOString() } },
      // All of their part is written: what is left is an ordinary update,
      // which a pod admin is asked about.
      { settles: choice }
    );
    // It waited for their key, and was nobody else's. Now an admin's part of it
    // is asked, also of one who was told of this version before, or said
    // "Not now" to it: this part does wait for an answer.
    if (pkg.hasUpdate !== true) await tellAnew(at);
  }
  return {
    status: "applied",
    receipt: null,
    // What waits for a pod admin was on the page they accepted (`forAdmin`):
    // a warning says only what of their own part did not land.
    ...withWarning([
      ...ticked,
      ...notes,
      ...(unseen.length > 0
        ? ["Reload the page: there are new choices for you."]
        : []),
      ...(reply.warning && (!waits || ownPartFailed) ? [reply.warning] : []),
    ]),
    ...(reply.guidesOff ? { guidesOff: [reply.guidesOff] } : {}),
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
  const { answerBesideForNow, answerForNow } =
    await import("./space-update-notices.js");
  if (input.workspaceId) {
    const { userId, pkg } = await ownedUpdate(ctx, {
      slug: input.slug,
      workspaceId: input.workspaceId,
    });
    if (isAcceptable(pkg) && pkg.latestVersion)
      await answerForNow(
        userId,
        pkg.slug,
        [input.workspaceId],
        pkg.latestVersion
      );
    return { ok: true };
  }
  const userId = ctx.userId as string;
  refuseAgentCaller(ctx, 'Only a person says "Not now" to an update.');
  // An item of their own, when they are no pod admin.
  if (!(await isPodAdmin(userId))) {
    if (!(await answerBesideForNow(userId, input.slug)))
      await assertPodAdmin(userId);
    return { ok: true };
  }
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
  else await answerBesideForNow(userId, input.slug);
  return { ok: true };
}
