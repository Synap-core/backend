/**
 * Renderer bundle UPDATES: the bundle is one more whole-package kind of the
 * pod's package updates (`services/package-updates/`). The standing reads
 * what this module records; the apply and Undo doors call it.
 *
 * THE PASS (`syncRendererBundleUpdates`) runs after each official catalog
 * sync (every 10 minutes, `registerOfficialCatalogSyncedHandler`, apps/api),
 * for Synap's bundle and then for EVERY other installed pack (several packs
 * per pod, decision d69849d3; each pack's state is its own row, and every
 * pack comes from the control plane, so each is plan-gated the same way).
 * For one bundle:
 *
 *   1. Synap's is not installed while another pack is → nothing to do for
 *      it (Synap's is installed on its own only on a pod with no pack);
 *   2. read the control plane's METADATA of the bundle (`?meta=1`: no
 *      definition, no delivery row). For a pack that has a PUBLIC PART
 *      (Synap's, design 543b45b7), no plan or no control plane reads that
 *      part instead, from Synap's catalog (`fetchOfficialRendererBundleMeta`),
 *      unless the pod runs the full bundle (its plan ended: it keeps it). A
 *      refusal (no plan on a full bundle, not live…) is recorded with the
 *      pod's machine reason, and the pass stops;
 *   3. no bundle installed → install it now (the full bundle when a plan
 *      covers the pod, else the public part): there is nothing on the pod to
 *      protect. A pod running the public part that gains a plan gets the
 *      full bundle as an ordinary update (a superset);
 *   4. the installed version is the newest → nothing waits;
 *   5. otherwise the update waits, and the row says why (`waitReason`): the
 *      owner paused it, a hold on this version, automatic updates off (the
 *      pod's ONE setting `pod_settings.settings.updates`) or unreadable,
 *      Synap's catalog frozen, the soak, no owner to apply it as. Else it
 *      applies on its own, as the owner.
 *
 * THE SOAK counts from the publish date of the OLDEST version newer than the
 * installed one that the pod has waited on (`waitingSince*` on the row), not
 * from the newest version's: Synap publishes a changed bundle more often than
 * every 24 h, so a soak restarted by each publish never ended on the stable
 * channel ("soak starvation", finding edeb8ba4, 6 Dec 2026). Once that
 * version has soaked, the pass applies the NEWEST version (the control plane
 * serves only a non-retired one as newest, so a retired version is never
 * applied). A held version does not start the soak: the version after it
 * waits its own. No soak when Synap retired the installed version.
 *
 * A failed apply on its own HOLDS that version (it is not fetched again until
 * a newer version, a person's apply, or a restart for `requires`/`failed`):
 * the definition is ~3 MB and every fetch is a delivery row on the control
 * plane.
 */

import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { getDb, and, eq, drizzleSql } from "@synap/database";
import {
  rendererBundles,
  rendererBundleUpdates,
  rendererBundleVersions,
  type RendererBundleUpdatesRow,
} from "@synap/database/schema";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import {
  RENDERER_BUNDLE_KIND,
  effectiveDefaultPack,
  readRendererBundleChanges,
  rendererBundleChangesSince,
  type RendererBundleChange,
} from "@synap-core/types/renderables";
import {
  PACKAGE_UPDATES_PAUSED_EVENT_TYPE,
  PACKAGE_UPDATES_RESUMED_EVENT_TYPE,
  RENDERER_BUNDLE_HOLD_REASONS,
  RENDERER_BUNDLE_SOAK_MS,
  RENDERER_BUNDLE_WAIT_REASONS,
  type PackageUpdateApplyResult,
  type PackageUpdateReceipt,
  type RendererBundleHoldReason,
  type RendererBundleUpdateState,
  type RendererBundleWaitReason,
} from "@synap-core/types/package-updates";

import type { Context } from "../../types/context.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { officialCatalogStandingNow } from "../capabilities/official-catalog-trust.js";
import { resolvePodOwnerUserId } from "../capabilities/pod-owner.js";
import { recordPackageUpdateUndone } from "../package-updates/receipts.js";
import { refuseAgentCaller } from "../package-updates/refusals.js";
import {
  installRendererBundle,
  rendererBundleContentHash,
  RENDERER_BUNDLE_REQUIRES_UNMET,
} from "./install-renderer-bundle.js";
import {
  fetchOfficialRendererBundleMeta,
  installOfficialRendererBundle,
  RENDERER_BUNDLE_KIT_REMOVED,
  RENDERER_BUNDLE_VERSION_GONE,
  SYNAP_RENDERERS_SLUG,
} from "./official-renderer-bundle.js";
import {
  readRendererPackChoices,
  readRendererPacks,
} from "./renderer-pack-choices.js";
import {
  NO_HOLD,
  NO_REFUSAL,
  NOTHING_WAITS,
  NOT_WAITING_SINCE,
  patchRendererBundleUpdateRow as patchState,
  readRendererBundleUpdateRow as readRow,
} from "./renderer-bundle-update-state.js";

const logger = createLogger({ module: "renderer-bundle-updates" });

/** The pod's update setting, as the after-sync handler resolved it. */
export interface RendererUpdateSettings {
  auto: boolean;
  channel: keyof typeof RENDERER_BUNDLE_SOAK_MS;
}

/** What one pass did for one bundle (logged; the tests read it). */
export type RendererBundleSyncOutcome =
  | { kind: "other-bundle"; holder: string }
  | { kind: "refused"; reasonCode: string }
  | { kind: "installed"; version: string }
  | { kind: "current"; version: string }
  | { kind: "updated"; from: string; to: string }
  | {
      kind: "waits";
      latest: string;
      reason: RendererBundleWaitReason;
      hold?: RendererBundleHoldReason;
      applyAfter?: Date;
    };

/**
 * When this process started. A pod update restarts it, so a version held for
 * `requires` or `failed` is tried again once by the new process: the pod's
 * contract may have caught up.
 */
const PROCESS_STARTED_AT = new Date();
const RETRIED_AFTER_RESTART: ReadonlySet<RendererBundleHoldReason> = new Set([
  "requires",
  "failed",
]);

/** The hold that keeps `latest` waiting, if any. */
function activeHold(
  state: RendererBundleUpdatesRow | null,
  latest: string
): RendererBundleHoldReason | null {
  const reason = RENDERER_BUNDLE_HOLD_REASONS.find(
    (r) => r === state?.holdReason
  );
  if (!reason || state?.holdVersion !== latest) return null;
  if (
    RETRIED_AFTER_RESTART.has(reason) &&
    state.heldAt &&
    state.heldAt.getTime() < PROCESS_STARTED_AT.getTime()
  ) {
    return null;
  }
  return reason;
}

/**
 * The version the soak counts from: the one recorded on the row while the
 * pod waited, or the newest when nothing was recorded or the newest is older
 * (the control plane fell back to an older version after a retirement).
 */
function waitingSince(
  state: RendererBundleUpdatesRow | null,
  latest: { version: string; publishedAt: Date }
): { version: string; publishedAt: Date } {
  const version = state?.waitingSinceVersion;
  const publishedAt = state?.waitingSincePublishedAt;
  if (
    version &&
    publishedAt &&
    publishedAt.getTime() <= latest.publishedAt.getTime()
  ) {
    return { version, publishedAt };
  }
  return { version: latest.version, publishedAt: latest.publishedAt };
}

/** The machine reason of a refusal, or `failed` for an untyped error. */
function reasonCodeOf(err: unknown): string {
  const cause = (err as { cause?: { reasonCode?: unknown } } | null)?.cause;
  return typeof cause?.reasonCode === "string" ? cause.reasonCode : "failed";
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Which hold a failed apply of one version becomes. */
function holdReasonOf(err: unknown): RendererBundleHoldReason {
  const code = reasonCodeOf(err);
  if (code === RENDERER_BUNDLE_REQUIRES_UNMET) return "requires";
  if (code === RENDERER_BUNDLE_KIT_REMOVED) return "kit";
  return "failed";
}

async function recordHold(
  slug: string,
  version: string,
  reason: RendererBundleHoldReason,
  detail: string
): Promise<void> {
  await patchState(slug, {
    holdVersion: version,
    holdReason: reason,
    holdDetail: detail,
    heldAt: new Date(),
    waitReason: "held",
    applyAfter: null,
    // The version after a held one waits its own soak.
    ...NOT_WAITING_SINCE,
  });
}

/** The pod's default pack (`effectiveDefaultPack`: the chosen one, else the oldest install), if any. */
async function defaultPackSlug(): Promise<string | null> {
  const [packs, choices] = await Promise.all([
    readRendererPacks(),
    readRendererPackChoices(),
  ]);
  return effectiveDefaultPack(packs, choices)?.slug ?? null;
}

async function installedVersionOf(slug: string): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ version: rendererBundles.version })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  return row?.version ?? null;
}

/**
 * Apply one version of the official bundle: a person's apply, and the pass's.
 * Fetch, admit, install, receipt (the install door clears the row). The pass
 * also holds a version that drops kit exports another cell may use; a failure
 * of the pass holds its version, and a version this pod cannot run waits for
 * the pod whoever asked.
 */
export async function applyRendererBundleUpdate(input: {
  slug: string;
  version: string;
  userId: string;
  appliedBy: "person" | "automatic";
}): Promise<{ receipt: PackageUpdateReceipt | null }> {
  // The control plane keeps a bounded number of versions (one, on an older
  // control plane): the version this caller saw may be gone since. Converge on the newest instead of failing
  // (an Undo never gets here: it restores the version kept on the pod).
  let target = input.version;
  const attempt = (version: string) =>
    installOfficialRendererBundle({
      ...input,
      version,
      holdKitRemoval: input.appliedBy === "automatic",
    });
  try {
    try {
      return { receipt: (await attempt(target)).receipt };
    } catch (err) {
      if (reasonCodeOf(err) !== RENDERER_BUNDLE_VERSION_GONE) throw err;
      const latest = await fetchOfficialRendererBundleMeta({
        slug: input.slug,
      });
      if (latest.version === target) throw err;
      target = latest.version;
      return { receipt: (await attempt(target)).receipt };
    }
  } catch (err) {
    const hold = holdReasonOf(err);
    if (input.appliedBy === "automatic" || hold === "requires") {
      await recordHold(input.slug, target, hold, messageOf(err));
    }
    throw err;
  }
}

/** What one pass did: Synap's bundle's outcome, and each other pack's. */
export type RendererPacksSyncOutcome = RendererBundleSyncOutcome & {
  /** Every other installed pack, in install order; absent when there is none. */
  others?: Array<{ slug: string; outcome: RendererBundleSyncOutcome }>;
};

/**
 * One pass: Synap's renderer bundle (installed on its own only on a pod with
 * no pack), then every other installed pack (updates only: a pack someone
 * removed is never installed again by the pass). Never throws for a refusal
 * or a failed apply: it records it per pack and says so; a database failure
 * throws.
 */
export async function syncRendererBundleUpdates(input: {
  /** null: the setting could not be read, so nothing updates on its own. */
  settings: RendererUpdateSettings | null;
  now?: Date;
}): Promise<RendererPacksSyncOutcome> {
  const packs = await readRendererPacks();
  const synapInstalled = packs.some((p) => p.slug === SYNAP_RENDERERS_SLUG);
  let synap: RendererBundleSyncOutcome;
  if (!synapInstalled && packs.length > 0) {
    // `packs` is not empty here, so the one rule names a pack.
    const holder = effectiveDefaultPack(
      packs,
      await readRendererPackChoices()
    )!.slug;
    synap = { kind: "other-bundle", holder };
  } else {
    synap = await syncOneRendererBundle(SYNAP_RENDERERS_SLUG, input);
  }
  const others: NonNullable<RendererPacksSyncOutcome["others"]> = [];
  for (const pack of packs) {
    if (pack.slug === SYNAP_RENDERERS_SLUG) continue;
    others.push({
      slug: pack.slug,
      outcome: await syncOneRendererBundle(pack.slug, input),
    });
  }
  return others.length > 0 ? { ...synap, others } : synap;
}

/**
 * One pass for one bundle (its own state row). A bundle not installed is
 * installed only when it is Synap's (the caller asks for it only then).
 */
async function syncOneRendererBundle(
  slug: string,
  input: { settings: RendererUpdateSettings | null; now?: Date }
): Promise<RendererBundleSyncOutcome> {
  const now = input.now ?? new Date();

  let meta: Awaited<ReturnType<typeof fetchOfficialRendererBundleMeta>>;
  try {
    meta = await fetchOfficialRendererBundleMeta({ slug });
  } catch (err) {
    const reasonCode = reasonCodeOf(err);
    await patchState(slug, {
      refusalCode: reasonCode,
      refusalMessage: messageOf(err),
      refusedAt: now,
      waitReason: "refused",
      applyAfter: null,
    });
    return { kind: "refused", reasonCode };
  }

  const state = await readRow(slug);
  await patchState(slug, {
    latestVersion: meta.version,
    latestPublishedAt: meta.publishedAt,
    // The newest version's notes, for "What's new" before it applies.
    latestChanges: meta.changes,
    checkedAt: now,
    ...NO_REFUSAL,
    // A newer version releases a hold on an older one.
    ...(state?.holdVersion && state.holdVersion !== meta.version
      ? NO_HOLD
      : {}),
  });
  const installed = await installedVersionOf(slug);
  if (installed === meta.version) {
    await patchState(slug, { installedRetired: false, ...NOTHING_WAITS });
    return { kind: "current", version: installed };
  }
  // A lab preview (`lab-preview-<hash12>`, the hub door's `labPreviewVersion`)
  // is no official version: the next sync replaces it with the official bundle
  // at once (no soak, whatever pause or auto-update say), and the control plane
  // is never asked about it. Only a lab ever holds one (the installer refuses
  // it elsewhere).
  const previewInstalled = !!installed?.startsWith("lab-preview-");

  const waits = async (
    reason: RendererBundleWaitReason,
    extra: { hold?: RendererBundleHoldReason; applyAfter?: Date } = {}
  ): Promise<RendererBundleSyncOutcome> => {
    await patchState(slug, {
      waitReason: reason,
      applyAfter: extra.applyAfter ?? null,
    });
    return { kind: "waits", latest: meta.version, reason, ...extra };
  };

  // Was the installed version retired? A failed read is "not known to be",
  // so the update keeps its soak (logged, never a skipped wait).
  let retired = false;
  if (installed && !previewInstalled) {
    try {
      retired = (
        await fetchOfficialRendererBundleMeta({ slug, version: installed })
      ).retired;
    } catch (err) {
      logger.warn(
        { err, slug, installed },
        "Could not read whether the installed renderer bundle was retired; its update keeps its soak"
      );
    }
    await patchState(slug, { installedRetired: retired });
  }

  const held = activeHold(state, meta.version);
  if (held) return waits("held", { hold: held });
  const since = waitingSince(state, meta);
  // Pause and the auto setting govern UPDATES; a first install is presence.
  if (installed && !previewInstalled) {
    // Recorded through every wait below: the pod waits on this version.
    await patchState(slug, {
      waitingSinceVersion: since.version,
      waitingSincePublishedAt: since.publishedAt,
    });
    if (state?.pausedAt) return waits("paused");
    if (!input.settings) return waits("setting_unreadable");
    if (!input.settings.auto) return waits("auto_off");
  }
  if ((await officialCatalogStandingNow(now)).blocked) return waits("frozen");
  if (installed && !previewInstalled && input.settings) {
    const applyAfter = retired
      ? now
      : new Date(
          since.publishedAt.getTime() +
            RENDERER_BUNDLE_SOAK_MS[input.settings.channel]
        );
    if (now.getTime() < applyAfter.getTime()) {
      return waits("soak", { applyAfter });
    }
  }
  const owner = await resolvePodOwnerUserId();
  if (!owner) return waits("no_owner");

  try {
    await applyRendererBundleUpdate({
      slug,
      version: meta.version,
      userId: owner,
      appliedBy: "automatic",
    });
  } catch (err) {
    logger.warn(
      { err, slug, version: meta.version },
      "Applying the renderer bundle on its own failed; that version waits for a person"
    );
    return {
      kind: "waits",
      latest: meta.version,
      reason: "held",
      hold: holdReasonOf(err),
    };
  }
  return installed
    ? { kind: "updated", from: installed, to: meta.version }
    : { kind: "installed", version: meta.version };
}

const iso = (d: Date | null | undefined): string | null =>
  d ? d.toISOString() : null;

/**
 * What pod admin's Renderers card reads (`renderers.updates`): the state of
 * the pack named, else of the default pack, else of Synap's own (so a
 * refusal shows on a pod with no bundle). null = never read.
 */
export async function readRendererBundleUpdateState(
  bundleSlug?: string
): Promise<RendererBundleUpdateState | null> {
  const slug = bundleSlug ?? (await defaultPackSlug()) ?? SYNAP_RENDERERS_SLUG;
  const [row, installedChanges] = await Promise.all([
    readRow(slug),
    readInstalledRendererBundleChanges(slug),
  ]);
  if (!row) return null;
  const holdReason = RENDERER_BUNDLE_HOLD_REASONS.find(
    (r) => r === row.holdReason
  );
  const waitReason =
    RENDERER_BUNDLE_WAIT_REASONS.find((r) => r === row.waitReason) ?? null;
  return {
    slug,
    latestVersion: row.latestVersion,
    latestPublishedAt: iso(row.latestPublishedAt),
    checkedAt: iso(row.checkedAt),
    installedRetired: row.installedRetired,
    refusal:
      row.refusalCode && row.refusedAt
        ? {
            reasonCode: row.refusalCode,
            message: row.refusalMessage ?? "",
            at: row.refusedAt.toISOString(),
          }
        : null,
    hold:
      row.holdVersion && holdReason && row.heldAt
        ? {
            version: row.holdVersion,
            reason: holdReason,
            detail: row.holdDetail ?? "",
            at: row.heldAt.toISOString(),
          }
        : null,
    pausedAt: iso(row.pausedAt),
    waitReason,
    applyAfter: iso(row.applyAfter),
    installedChanges,
    latestChanges:
      row.latestChanges === null || row.latestChanges === undefined
        ? null
        : readRendererBundleChanges(row.latestChanges),
  };
}

/**
 * What updating `slug` to its newest version brings, in the notes' words
 * (`notes` on its update plan): the newest version's notes the installed one
 * does not carry, newest first. `[]` when the control plane sent no notes.
 */
export async function readRendererBundleUpdateNotes(
  slug: string
): Promise<string[]> {
  const [row, installed] = await Promise.all([
    readRow(slug),
    readInstalledRendererBundleChanges(slug),
  ]);
  const latest = readRendererBundleChanges(row?.latestChanges);
  return rendererBundleChangesSince(latest, installed).map((c) => c.summary);
}

/**
 * The installed version's release notes: its definition's `changes`, from
 * the copy the install kept (`renderer_bundle_versions`), projected so the
 * multi-megabyte definition is never read whole. `[]` with no install or no
 * notes.
 */
export async function readInstalledRendererBundleChanges(
  slug: string
): Promise<RendererBundleChange[]> {
  const db = await getDb();
  const [row] = await db
    .select({
      changes: drizzleSql<unknown>`${rendererBundleVersions.definition} -> 'changes'`,
    })
    .from(rendererBundles)
    .innerJoin(
      rendererBundleVersions,
      and(
        eq(rendererBundleVersions.slug, rendererBundles.slug),
        eq(rendererBundleVersions.version, rendererBundles.version)
      )
    )
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  return readRendererBundleChanges(row?.changes);
}

/** The latest version the pass read for each bundle, with why when none. */
export async function readRendererBundleLatest(): Promise<
  Map<string, { latestVersion: string | null; reason: string | null }>
> {
  const db = await getDb();
  const rows = await db
    .select({
      slug: rendererBundleUpdates.slug,
      latestVersion: rendererBundleUpdates.latestVersion,
      refusalMessage: rendererBundleUpdates.refusalMessage,
    })
    .from(rendererBundleUpdates);
  return new Map(
    rows.map((r) => [
      r.slug,
      { latestVersion: r.latestVersion, reason: r.refusalMessage },
    ])
  );
}

/**
 * Pause one bundle's updates, or resume them: a person's act, owed to the
 * pod's log in the same transaction. Paused, a newer version is listed and applies only when a
 * person applies it.
 */
export async function setRendererBundleUpdatesPaused(
  ctx: Context,
  input: { slug: string; paused: boolean }
): Promise<RendererBundleUpdateState | null> {
  refuseAgentCaller(
    ctx as { agentUserId?: string | null },
    "An agent cannot pause or resume renderer updates: a person does it on pod admin (Pod updates › Renderers)."
  );
  const userId = ctx.userId as string;
  const state = await readRow(input.slug);
  const waiting = !!state?.waitReason && state.waitReason !== "refused";
  const db = await getDb();
  const owed = await db.transaction(async (tx) => {
    await patchState(
      input.slug,
      {
        pausedAt: input.paused ? new Date() : null,
        // What the card says until the next pass decides again.
        ...(waiting
          ? { waitReason: input.paused ? "paused" : null, applyAfter: null }
          : {}),
      },
      tx
    );
    return oweEvent(tx, {
      type: input.paused
        ? PACKAGE_UPDATES_PAUSED_EVENT_TYPE
        : PACKAGE_UPDATES_RESUMED_EVENT_TYPE,
      subjectType: "package",
      action: input.paused ? "updates_paused" : "updates_resumed",
      subjectId: input.slug,
      userId,
      data: { slug: input.slug, kind: RENDERER_BUNDLE_KIND },
      delivery: "log",
    });
  });
  await dispatchOwed(owed);
  return readRendererBundleUpdateState(input.slug);
}

/**
 * Undo a renderer bundle update: re-install the version it replaced from the
 * definition kept on the pod (never fetched again), re-admitted against the
 * digest recorded at its install. The caller checked the receipt (not
 * undone, inside the window). A person's act.
 */
export async function undoRendererBundleUpdate(
  ctx: Context,
  receipt: PackageUpdateReceipt
): Promise<PackageUpdateApplyResult> {
  refuseAgentCaller(
    ctx as { agentUserId?: string | null },
    "An agent cannot undo a renderer update: a person does it on pod admin (Pod updates › Renderers)."
  );
  const slug = receipt.slug;
  const from = receipt.fromVersion;
  const to = receipt.toVersion;
  if (!from || !to) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "This update has no version to go back to.",
    });
  }
  const installed = await installedVersionOf(slug);
  if (installed !== to) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Changed again since this update: the pod now runs ${installed ?? "no renderers"}, not ${to}. Nothing was undone.`,
    });
  }
  const db = await getDb();
  const [kept] = await db
    .select()
    .from(rendererBundleVersions)
    .where(
      and(
        eq(rendererBundleVersions.slug, slug),
        eq(rendererBundleVersions.version, from)
      )
    )
    .limit(1);
  if (!kept) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `The version before this update (${from}) is no longer kept on this pod. Nothing was undone.`,
    });
  }
  if (rendererBundleContentHash(kept.definition) !== kept.contentHash) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `The kept copy of ${from} no longer matches the digest recorded when it was installed, so it is not installed again. Nothing was undone.`,
      cause: { code: "MARKET_OFFICIAL_UNVERIFIED" },
    });
  }
  const userId = ctx.userId as string;
  await installRendererBundle(kept.definition, {
    userId,
    source: OFFICIAL_SOURCE_ID,
    version: from,
  });
  // The undone version does not come back by itself; a newer one does.
  await recordHold(
    slug,
    to,
    "undone",
    `You went back to ${from}: ${to} does not apply on its own again.`
  );
  await recordPackageUpdateUndone({
    receipt,
    userId,
    changes: [
      {
        rowKind: RENDERER_BUNDLE_KIND,
        rowId: slug,
        field: "version",
        before: to,
        after: from,
      },
    ],
  });
  return {
    status: "applied",
    receipt: { ...receipt, undoneAt: new Date().toISOString() },
  };
}
