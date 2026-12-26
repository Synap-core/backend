/**
 * Apply a WHOLE-package update (`comparedBy: "package"`): a space's template
 * (its own, or an overlay pack composed onto it) or a capability. No field is
 * chosen here: each kind goes through the door that already applies it, which
 * adds what the new version brings and keeps the pod's edits. No second
 * engine.
 *
 *   workspace  — the changes to existing records the person agreed to, through
 *                the conversion engine (`runConsentedDataChanges`, the same
 *                consent rule as `POST /packages/apply`), then the ONE template
 *                apply through `installTemplateFromCatalog` (the person door:
 *                the catalog's own definition, layer 1 additive, playbooks and
 *                rules 3-way merged so an owner's edit is never overwritten,
 *                the version stamped only on convergence).
 *   capability — `reconcileCapabilitiesToTemplates` narrowed to the package's
 *                containers, with the person's consent to a `notify` policy:
 *                the engine of `capabilities.applyUpdates`.
 *   renderer-bundle — the official bundle at the catalog version the person
 *                saw, fetched, admitted and installed by its own door
 *                (`applyRendererBundleUpdate`); the version it replaces is
 *                kept on the pod, so this one HAS a receipt and an Undo.
 *
 * ONE rule for every caller (founder, 2026-11-02: "the CLI should be able to
 * do everything"): a person applies; an agent's apply is FILED for the
 * person's approval, and the approval runs the same apply as that person.
 *
 *   workspace  — `proposeTemplateApply` per space (the filing door of
 *                `POST /packages/apply`, backend#661), with the catalog body
 *                the server resolves itself; approved by `workspace/update`.
 *   capability — a `capability/capability.update` proposal; approved by its
 *                executor (`routers/proposals/executors/package-update.ts`), which
 *                runs `applyWholeUpdateAsPerson` as the approver.
 *   renderer-bundle — the `market.install` proposal of that version (the one
 *                door an agent's bundle install is filed through).
 *
 * An agent never agrees to changes to existing records (Contract C): a space
 * update that has some is a `NEEDS_PERSON` refusal naming the review page,
 * never a proposal that would apply the template and leave the data behind.
 */

import type { GuidesOff } from "@synap-core/types/package-updates";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  sql,
  dataChangeConsent,
  runConsentedDataChanges,
  getActingAgentUserId,
  withAdvisoryLock,
} from "@synap/database";
import {
  packageUpdateReviewPath,
  type ApplyPackageUpdateInput,
  type PackageUpdateApplyResult,
} from "@synap-core/types/package-updates";

import { RENDERER_BUNDLE_KIND } from "@synap-core/types/renderables";
import { reconcileCapabilitiesToTemplates } from "../capabilities/reconcile-capabilities-to-templates.js";
import { createPendingProposal } from "../../utils/permission-check.js";
import type { Context } from "../../types/context.js";
import {
  asChoiceFor,
  isAcceptable,
  listSpacePackages,
  type InstalledPackage,
} from "./standing.js";
import { spacesWritableBy } from "./space-writers.js";
import { ALREADY_ACCEPTED, UPDATE_LOCK } from "./update-halves.js";
import {
  acceptBaseDefaultsOn,
  BASE_DEFAULTS_NAME,
  BASE_DEFAULTS_SLUG,
} from "../template-apply/base-defaults.js";
import {
  applyItemChoices,
  archiveItemChoices,
  schedulesLeftOn,
  answeredItems,
  assertItemChoices,
  assertMovable,
  assertShown,
  itemsWaiting,
  choicesMoved,
  readSpaceTemplateItems,
} from "../template-apply/template-items.js";
import { pendingSpaceDataChanges, readableBy } from "./plan.js";
import { recordCapabilitiesApplied } from "./receipts.js";
import {
  answerMissingAutomations,
  askedOf,
  assertNothingMadeBeside,
  assertWidenable,
  readSkillReach,
  widenSkills,
} from "./skill-reach.js";
import { askThatClosesOnUpdate, packageUpdateRefusal } from "./refusals.js";
import { previewSpaceTemplateUpdate } from "./space-update-preview.js";

type WholeInput = Pick<
  ApplyPackageUpdateInput,
  "expectedVersion" | "acceptDataChanges" | "acceptItems" | "shownItems"
>;

/** The door name an agent's space update is filed under (`data.via`). */
export const PACKAGE_UPDATES_VIA = "package-updates.apply";

const logger = createLogger({ module: "package-updates-apply" });

/** The data changes a space update runs first, with the person's consent. */
export async function runAgreedDataChanges(
  slug: string,
  accept: string[] | undefined
): Promise<void> {
  const pending = await pendingSpaceDataChanges(slug);
  if (pending.length === 0) return;
  const consent = dataChangeConsent(pending, accept);
  if (!consent.ok) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `This update changes existing records. Agree to each change first (${consent.missing
        .map((c) => c.opKey)
        .join(", ")}). Nothing was written.`,
    });
  }
  if (consent.toRun.length === 0) return;
  const summary = await runConsentedDataChanges(
    sql,
    consent.toRun.map((c) => c.opKey)
  );
  if (summary.hadError) {
    const failed = summary.results.find((r) => r.status === "error");
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `A change to existing records failed (${failed?.opKey ?? "unknown"}: ${failed?.error ?? "no detail"}), so the template was not applied. The changes that ran are done and will not run again.`,
    });
  }
}

/** The update the caller saw still waits, at the version it saw. */
export function assertUpdateStillWaits(
  pkg: InstalledPackage,
  expectedVersion: string
): void {
  if (!isAcceptable(pkg)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No update waits for "${pkg.slug}".`,
    });
  }
  if (pkg.latestVersion !== expectedVersion) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `The catalog moved to ${pkg.latestVersion ?? "an unknown version"} since this update was shown (${expectedVersion}). Review it again.`,
    });
  }
}

/**
 * Approving a space update filed by an agent applies the version it was filed
 * for, or nothing: approval re-syncs from the catalog as it is THEN, so a
 * catalog that moved since filing would apply a version nobody reviewed.
 * Refused (PRECONDITION_FAILED, the proposal stays pending to reject) when
 * the catalog's version is not the one recorded on the card, or cannot be
 * read. A proposal filed before versions were recorded passes, as before.
 */
export async function assertFiledSpaceUpdateCurrent(filed: {
  slug: string;
  workspaceId: string;
  updatePreview: unknown;
}): Promise<void> {
  const target =
    filed.updatePreview && typeof filed.updatePreview === "object"
      ? (filed.updatePreview as { targetVersion?: unknown }).targetVersion
      : undefined;
  if (typeof target !== "string") return;
  const { listInstalledPackages } = await import("./standing.js");
  const now = (await listInstalledPackages()).find(
    (p) =>
      p.kind === "workspace" &&
      p.slug === filed.slug &&
      p.workspaceIds.includes(filed.workspaceId)
  );
  if (now && now.latestVersion === target) return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: now?.latestVersion
      ? `The catalog moved to ${now.latestVersion} since this update was filed for ${target}: approving now would apply a version nobody reviewed. Nothing was applied. Reject it; the update can be filed again at ${now.latestVersion}.`
      : `This update was filed for ${target}, and the catalog's current version of "${filed.slug}" for this space cannot be read now, so it cannot be checked. Nothing was applied. Try again later, or reject it.`,
  });
}

function refuseFieldKind(pkg: InstalledPackage): never {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `"${pkg.slug}" is a ${pkg.kind}: it is updated field by field.`,
  });
}

export async function applyWholePackageUpdate(
  ctx: Context,
  pkg: InstalledPackage,
  input: WholeInput
): Promise<PackageUpdateApplyResult> {
  const userId = ctx.userId as string;
  const agentUserId =
    getActingAgentUserId() ??
    ((ctx as { agentUserId?: string | null }).agentUserId || undefined);
  if (agentUserId) {
    assertUpdateStillWaits(pkg, input.expectedVersion);
    return fileWholePackageUpdate(userId, agentUserId, pkg, input);
  }
  return applyWholeUpdateAsPerson(userId, pkg, input);
}

/**
 * The person's apply: what a person does on pod admin, and what approving an
 * agent's capability update runs (as the approver). One at a time: the second
 * of two people who accept together reads what the first left, and is told it
 * is done.
 */
export async function applyWholeUpdateAsPerson(
  userId: string,
  pkg: InstalledPackage,
  input: WholeInput
): Promise<PackageUpdateApplyResult> {
  // Synap's defaults: accepting them twice changes nothing.
  if (pkg.slug === BASE_DEFAULTS_SLUG) {
    assertUpdateStillWaits(pkg, input.expectedVersion);
    return applyUnderLock(userId, pkg, input);
  }
  const result = await withAdvisoryLock(UPDATE_LOCK, pkg.slug, async () => {
    const { listInstalledPackages } = await import("./standing.js");
    const now =
      (await listInstalledPackages()).find(
        (p) => p.kind === pkg.kind && p.slug === pkg.slug
      ) ?? pkg;
    if (
      !isAcceptable(now) &&
      now.hasUpdate === false &&
      now.latestVersion === input.expectedVersion
    )
      return {
        status: "applied" as const,
        receipt: null,
        warning: ALREADY_ACCEPTED,
      };
    assertUpdateStillWaits(now, input.expectedVersion);
    return applyUnderLock(userId, now, input);
  });
  if (pkg.kind === "workspace") {
    // The pod's admins were told it waits: that is settled now. Outside the
    // lock: it may finish another space's update of this same template.
    const { syncSpaceUpdateNotices } =
      await import("./space-update-notices.js");
    await syncSpaceUpdateNotices();
  }
  return result;
}

/**
 * A person takes the catalog's version for ONE space that differs from it
 * (`catalog-choice.ts`): its ordinary update, with the same questions and the
 * same care for what they changed. The space follows the catalog again once
 * all of it is there (`givenWhole`), and not before.
 */
export async function applyCatalogChoice(
  userId: string,
  workspaceId: string,
  slug: string,
  input: WholeInput
): Promise<PackageUpdateApplyResult> {
  const result = await withAdvisoryLock(UPDATE_LOCK, slug, async () => {
    const chosen = (await listSpacePackages())
      .filter((p) => p.slug === slug)
      .flatMap((p) => asChoiceFor(p, workspaceId) ?? [])[0];
    if (!chosen)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `There is no choice to make about "${slug}" on this space any more.`,
      });
    assertUpdateStillWaits(chosen, input.expectedVersion);
    return applyUnderLock(userId, chosen, input, workspaceId);
  });
  const { syncSpaceUpdateNotices } = await import("./space-update-notices.js");
  await syncSpaceUpdateNotices();
  return result;
}

/** `chosen`: the one space a person takes the catalog's version for. */
async function applyUnderLock(
  userId: string,
  pkg: InstalledPackage,
  input: WholeInput,
  chosen?: string
): Promise<PackageUpdateApplyResult> {
  const warnings: string[] = [];
  const guidesOff: GuidesOff[] = [];

  if (pkg.kind === RENDERER_BUNDLE_KIND) {
    const { applyRendererBundleUpdate } =
      await import("../renderers/renderer-bundle-updates.js");
    const { receipt } = await applyRendererBundleUpdate({
      slug: pkg.slug,
      version: input.expectedVersion,
      userId,
      appliedBy: "person",
    });
    return { status: "applied", receipt };
  }

  if (pkg.slug === BASE_DEFAULTS_SLUG && pkg.kind === "workspace") {
    const { failed } = await acceptBaseDefaultsOn({
      workspaceIds: pkg.workspaceIds,
      version: input.expectedVersion,
    });
    const { syncSpaceUpdateNotices } =
      await import("./space-update-notices.js");
    await syncSpaceUpdateNotices();
    return {
      status: "applied",
      receipt: null,
      ...(failed > 0
        ? {
            warning: `${failed} of ${pkg.workspaceIds.length} spaces did not take the defaults. Nothing of theirs is lost: apply again to finish them.`,
          }
        : {}),
    };
  }

  if (pkg.kind === "workspace") {
    // Only where this person may write: a private space on the same template
    // keeps waiting for its owner.
    const waitingFor = async () =>
      new Set(
        (await listSpacePackages())
          .filter((p) => p.slug === pkg.slug && isAcceptable(p))
          .flatMap((p) => p.workspaceIds)
      );
    const writable = await spacesWritableBy(
      [userId],
      chosen ? [chosen] : [...(await waitingFor())]
    );
    if (writable.size === 0)
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only the owner of this private space can accept its update. Nothing was written.",
      });
    // Read before the first write: what the person ticked must still be
    // offered, or nothing runs.
    const ids = input.acceptItems ?? [];
    // Only the spaces this person was shown (`spaceChanges`): the others had
    // no box to tick, so nothing there is a no.
    const shown = await readableBy({ userId });
    const readItems = async () => {
      const read = [];
      for (const id of pkg.workspaceIds)
        if (shown(id))
          read.push(await readSpaceTemplateItems(pkg.slug, id, userId));
      return read;
    };
    const waiting = await readItems();
    assertShown(input);
    assertItemChoices(ids, waiting);
    // Every space's ticks together: two may ask for the same place.
    await assertWidenable(
      userId,
      waiting.flatMap(({ items }) => items.reach),
      new Set(ids)
    );
    await assertMovable(userId, waiting, new Set(ids));
    for (const unread of new Set(waiting.map((s) => s.items.unread)))
      if (unread)
        warnings.push(
          `Not renamed or moved: ${unread}. The template lists too many items, or former names that are too many or too long, so these changes were not read.`
        );
    for (const { items } of waiting)
      warnings.push(...schedulesLeftOn(items, new Set(ids)));
    await runAgreedDataChanges(pkg.slug, input.acceptDataChanges);
    // Before the template: its automations then find what they name.
    // A list, even an empty one, is the person's answer; no list is none.
    let stayed: ReadonlySet<string> = new Set();
    if (input.acceptItems) {
      const made = await applyItemChoices({
        userId,
        ids,
        // Only what was on their page is answered.
        spaces: (await readItems()).map((s) => ({
          ...s,
          items: answeredItems(s.items, input),
        })),
      });
      warnings.push(...made.warnings);
      stayed = made.stayed;
    }
    /**
     * Did their page show every question this space still has? A move that was
     * refused as it was made is one again.
     */
    const answersAll = (workspaceId: string) =>
      !stayed.has(workspaceId) &&
      waiting.every(
        (s) =>
          s.workspaceId !== workspaceId ||
          itemsWaiting(s.items, input).length === 0
      );
    // Dynamic import: the workspaces router pulls a large graph, and it
    // imports services that import this module's neighbours.
    const { installTemplateFromCatalog } =
      await import("../../routers/workspaces.js");
    const stopped: unknown[] = [];
    for (const workspaceId of writable) {
      try {
        const reply = await installTemplateFromCatalog(
          { userId, agentUserId: null },
          {
            slug: pkg.slug,
            workspaceId,
            itemChoicesMade:
              input.acceptItems !== undefined &&
              shown(workspaceId) &&
              answersAll(workspaceId),
            ...(chosen ? { chosenVersion: input.expectedVersion } : {}),
          }
        );
        if (reply.warning) warnings.push(reply.warning);
        if (reply.guidesOff) guidesOff.push(reply.guidesOff);
      } catch (err) {
        // The spaces after it still get theirs. It stays offered.
        stopped.push(err);
        logger.warn(
          { err, slug: pkg.slug, workspaceId },
          "package updates: the update of one space stopped"
        );
      }
    }
    if (stopped.length === writable.size && stopped.length > 0)
      throw stopped[0];
    if (stopped.length > 0)
      warnings.push(
        `The update stopped half way on ${stopped.length} of ${writable.size} spaces. Accept it again to finish them.`
      );
    if (ids.length > 0)
      await archiveItemChoices({ userId, ids, spaces: await readItems() });
    // A choice for one space says nothing of the others.
    const left = chosen
      ? 0
      : [...(await waitingFor())].filter((id) => !writable.has(id)).length;
    if (left > 0)
      warnings.push(
        left === 1
          ? "1 private space on this template keeps waiting for its owner."
          : `${left} private spaces on this template keep waiting for their owners.`
      );
  } else if (pkg.kind === "capability") {
    // Compared before the first write: a ticked line must still be offered.
    const ticked = new Set(input.acceptItems);
    // A list, even an empty one, is the person's answer; no list is none.
    const reach =
      input.acceptItems !== undefined
        ? await readSkillReach([
            { slug: pkg.slug, containerIds: pkg.containerIds },
          ])
        : [];
    assertShown(input);
    const gone = [...ticked].filter((id) => !reach.some((r) => r.id === id));
    if (gone.length > 0) throw choicesMoved(gone.length);
    await assertWidenable(userId, reach, ticked);
    await assertNothingMadeBeside(
      { slug: pkg.slug, containerIds: pkg.containerIds },
      reach,
      ticked
    );
    // Only what was on their page is answered; the rest stays a question.
    const seen = new Set([...(input.shownItems ?? []), ...ticked]);
    await answerMissingAutomations(
      reach.filter((r) => seen.has(r.id)),
      ticked
    );
    const report = await reconcileCapabilitiesToTemplates({
      dryRun: false,
      containerIds: pkg.containerIds,
      // The person applying IS the consent a `notify` policy waits for.
      applyNotifyPolicy: true,
    });
    await widenSkills(userId, reach, ticked);
    for (const c of [...report.conflicts, ...report.updatesAvailable]) {
      warnings.push(`${c.name}: ${c.reason}`);
    }
    await recordCapabilitiesApplied(userId, report.applied, {
      fromVersion: pkg.installedVersion,
      toVersion: pkg.latestVersion,
    });
  } else {
    refuseFieldKind(pkg);
  }

  // None to undo: a whole-package update names no field (additive, the pod's
  // edits kept). The space records its own apply (`settings.template`).
  return {
    status: "applied",
    receipt: null,
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    ...(guidesOff.length > 0 ? { guidesOff } : {}),
  };
}

/** An agent's whole-package update, filed for the person's approval. */
async function fileWholePackageUpdate(
  userId: string,
  agentUserId: string,
  pkg: InstalledPackage,
  input: WholeInput
): Promise<PackageUpdateApplyResult> {
  if (pkg.kind === "workspace") {
    // Its filing door installs a template: these are none.
    if (pkg.slug === BASE_DEFAULTS_SLUG)
      throw packageUpdateRefusal(
        "FORBIDDEN",
        "NEEDS_PERSON",
        `Only a person accepts ${BASE_DEFAULTS_NAME}, on pod admin: ${packageUpdateReviewPath(pkg.slug)}. Nothing was filed.`,
        { reviewUrl: packageUpdateReviewPath(pkg.slug) }
      );
    if (input.acceptItems?.length) {
      throw packageUpdateRefusal(
        "FORBIDDEN",
        "NEEDS_PERSON",
        `Only a person chooses what "${pkg.slug}" renames, moves or archives, on pod admin: ${packageUpdateReviewPath(pkg.slug)}. Nothing was filed.`,
        { reviewUrl: packageUpdateReviewPath(pkg.slug) }
      );
    }
    return fileSpaceUpdate(userId, agentUserId, pkg, input.expectedVersion);
  }
  if (pkg.kind === RENDERER_BUNDLE_KIND) {
    const { runMarketInstall } =
      await import("../capabilities/marketplace-install.js");
    const outcome = await runMarketInstall({
      slug: pkg.slug,
      kind: RENDERER_BUNDLE_KIND,
      version: input.expectedVersion,
      userId,
      workspaceId: null,
      agentUserId,
    });
    return outcome.status === "proposed"
      ? { status: "proposed", proposalIds: [outcome.proposalId] }
      : { status: "applied", receipt: null };
  }
  if (pkg.kind === "capability") {
    if (input.acceptItems?.length) {
      throw packageUpdateRefusal(
        "FORBIDDEN",
        "NEEDS_PERSON",
        `Only a person lets more people or agents use a skill of "${pkg.slug}", on pod admin: ${packageUpdateReviewPath(pkg.slug)}. Nothing was filed.`,
        { reviewUrl: packageUpdateReviewPath(pkg.slug) }
      );
    }
    // What their page shows them, and no more.
    const reach = await askedOf(
      await readSkillReach([
        { slug: pkg.slug, containerIds: pkg.containerIds },
      ]),
      userId
    );
    const from = pkg.installedVersion ?? "an unstamped version";
    const proposal = await createPendingProposal({
      userId,
      workspaceId: null,
      targetType: "capability",
      targetId: `update:${pkg.slug}`,
      proposalType: "capability.update",
      agentUserId,
      data: {
        slug: pkg.slug,
        kind: "capability",
        name: pkg.name,
        fromVersion: pkg.installedVersion,
        // The version the agent saw: approving applies THIS one, or is
        // refused when the catalog moved since (asked again).
        toVersion: input.expectedVersion,
        containerIds: pkg.containerIds,
        // Drawn on the card: approving leaves these as they are.
        ...(reach.length > 0
          ? { not_brought_by_this_update: reach.map((r) => r.label) }
          : {}),
      },
      notificationDescription: `Update the capability "${pkg.name}" from ${from} to ${input.expectedVersion}`,
    });
    return { status: "proposed", proposalIds: [proposal.id] };
  }
  return refuseFieldKind(pkg);
}

/**
 * A space update asked by an agent: each space's template apply filed through
 * the ONE filing door (`proposeTemplateApply`), after the same admission
 * `POST /packages/apply` runs, with the body the catalog holds (never one the
 * caller sent). A slug the space holds as its own template is a
 * `template_update` of it; an overlay pack is filed onto its base space.
 */
async function fileSpaceUpdate(
  userId: string,
  agentUserId: string,
  pkg: InstalledPackage,
  expectedVersion: string
): Promise<PackageUpdateApplyResult> {
  const pending = await pendingSpaceDataChanges(pkg.slug);
  if (pending.length > 0) {
    throw packageUpdateRefusal(
      "FORBIDDEN",
      "NEEDS_PERSON",
      `This update of "${pkg.slug}" changes existing records (${pending
        .map((c) => c.opKey)
        .join(
          ", "
        )}), which only a person agrees to. A person applies it on pod admin: ${packageUpdateReviewPath(pkg.slug)}. Nothing was filed. ${askThatClosesOnUpdate(pkg.workspaceIds)}`,
      { reviewUrl: packageUpdateReviewPath(pkg.slug) }
    );
  }
  const [{ resolveCatalogTemplateBody, installTemplateFromCatalog }, door] =
    await Promise.all([
      import("../../routers/workspaces.js"),
      import("../../routers/workspaces/template-door.js"),
    ]);
  const { admitTemplateApply, proposeTemplateApply } =
    await import("../template-apply/propose.js");
  const { body } = await resolveCatalogTemplateBody(userId, pkg.slug);
  // One update of a space waits on the person at a time: a second one would
  // ask them the same thing twice (`synap_template_health` `updateProposal`).
  const { updateProposalByWorkspace } = await import("../template-health.js");
  const waiting = await updateProposalByWorkspace(pkg.workspaceIds);

  const proposalIds: string[] = [];
  const warnings: string[] = [];
  const guidesOff: GuidesOff[] = [];
  for (const workspaceId of pkg.workspaceIds) {
    const targetWorkspaceId = await door.installTarget(workspaceId, pkg.slug);
    const already = targetWorkspaceId ? undefined : waiting.get(workspaceId);
    if (already) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `An update of "${pkg.slug}" already waits on the person's approval (proposal ${already.id}). Nothing was filed: point them to it.`,
      });
    }
    const spaceBody = {
      ...body,
      ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
    };
    const admission = await admitTemplateApply({ userId, body: spaceBody });
    if (!admission.ok) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          admission.refusal === "preflight"
            ? `The catalog's "${pkg.slug}" would not apply cleanly to this pod (${
                admission.preflight.validationErrors.join("; ") ||
                "a kind it declares conflicts with the pod's"
              }). Nothing was filed.`
            : admission.reply.guidance,
      });
    }
    // What approving changes on THIS space, for the card. An overlay pack
    // (filed onto its base space) is not previewed: it composes additively.
    const updatePreview = targetWorkspaceId
      ? undefined
      : await previewSpaceTemplateUpdate({
          userId,
          workspaceId,
          slug: pkg.slug,
          installedVersion: pkg.installedVersion,
          targetVersion: expectedVersion,
          body: body as unknown as Record<string, unknown>,
          anyReader: true,
        });
    const filed = await proposeTemplateApply({
      userId,
      agentUserId,
      body: spaceBody,
      via: PACKAGE_UPDATES_VIA,
      // The catalog's own definition of the update (`installTemplateFromCatalog`).
      catalogFixed: true,
      ...(updatePreview ? { updatePreview } : {}),
    });
    if (filed.kind === "denied") {
      throw new TRPCError({ code: "FORBIDDEN", message: filed.reason });
    }
    if (filed.kind === "proposed") {
      proposalIds.push(filed.proposalId);
      continue;
    }
    // The gate let this agent write directly: the same apply a person runs,
    // attributed to the agent.
    const reply = await installTemplateFromCatalog(
      { userId, agentUserId },
      { slug: pkg.slug, workspaceId }
    );
    if (reply.warning) warnings.push(reply.warning);
    if (reply.guidesOff) guidesOff.push(reply.guidesOff);
  }
  if (proposalIds.length > 0) return { status: "proposed", proposalIds };
  return {
    status: "applied",
    receipt: null,
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    ...(guidesOff.length > 0 ? { guidesOff } : {}),
  };
}
