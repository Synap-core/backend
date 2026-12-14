/**
 * Renderer PACKS on one pod (decision d69849d3, plan a12d63d3 §5): the
 * installed packs, the pod's choices of which pack draws what
 * (`renderer_pack_choices`, `*` = the default pack), and the removal of a
 * pack. The ONE writer of `renderer_pack_choices`.
 *
 *   readRendererPacks         every installed pack (oldest install first)
 *   readRendererPackChoices   the pod's choices (`RendererPackChoices`)
 *   effectiveDefaultPack      the pack the legacy single-pack fields describe
 *   setRendererPackChoices    replace the pod's choices, each checked against
 *                             the installed packs (`rendererPackChoiceProblems`)
 *   updateRendererPackChoices apply a change (a patch) to the current choices:
 *                             the `renderers.setChoices` door
 *
 * A PERSON's act (decision of 9 Dec 2026, option B of the packs lane): the
 * door refuses an agent (NEEDS_PERSON), as removing a pack or pausing its
 * updates does; there is no governed proposal for a pack choice yet.
 *   keepDefaultPackAfterInstall / removeRendererPack keep ONE invariant:
 *                             with two packs or more the pod always has a
 *                             default-pack row, so installing a second pack
 *                             never blanks what the first one drew, and
 *                             removing the default hands it on.
 *
 * Who draws an object is answered by `resolvePackFallback`
 * (`@synap-core/types/renderer-resolution`) from what `renderers.status`
 * returns; nothing here decides it. Never `renderer_bindings` rows: a binding
 * would beat the desktop's own adapters.
 */

import { TRPCError } from "@trpc/server";
import { getDb, and, asc, eq, isNull, like, drizzleSql } from "@synap/database";
import {
  rendererBundles,
  rendererBundleUpdates,
  rendererBundleVersions,
  rendererPackChoices,
  widgetDefinitions,
  type RendererBundleDefaultsRow,
} from "@synap/database/schema";
import {
  RENDERER_DEFAULT_PACK_CHOICE,
  isRendererContentType,
  rendererPackChoiceProblems,
  type RendererContentType,
  type RendererPackChoiceProblem,
  type RendererPackChoices,
} from "@synap-core/types/renderables";

/** Machine reasons on the refusals below (`error.data.reasonCode`). */
export const RENDERER_PACK_CHOICES_INVALID =
  "RENDERER_PACK_CHOICES_INVALID" as const;
export const RENDERER_PACK_NOT_INSTALLED =
  "RENDERER_PACK_NOT_INSTALLED" as const;

/**
 * The advisory lock every install and removal of a pack holds
 * (`pg_advisory_xact_lock(hashtext(...))`): one change of the pod's packs at
 * a time.
 */
export const RENDERER_PACKS_LOCK_KEY = "renderer-bundles:install";

/** The pod scope of a choice row (`user` is reserved for P5). */
const POD_SCOPE = "pod";

type Db = Awaited<ReturnType<typeof getDb>>;
/** A database handle or a transaction: both read and write the same way. */
type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** One installed pack, as the status door and the walk read it. */
export interface RendererPackRow {
  slug: string;
  version: string;
  setSha256: string;
  reactVersion: string;
  source: string;
  defaults: RendererBundleDefaultsRow;
  installedAt: Date;
  /** When its CURRENT version was installed (an update moves it). */
  versionInstalledAt: Date;
}

/** Every installed pack, oldest install first (then by slug: a stable order). */
export async function readRendererPacks(tx?: Tx): Promise<RendererPackRow[]> {
  const db = tx ?? (await getDb());
  return db
    .select({
      slug: rendererBundles.slug,
      version: rendererBundles.version,
      setSha256: rendererBundles.setSha256,
      reactVersion: rendererBundles.reactVersion,
      source: rendererBundles.source,
      defaults: rendererBundles.defaults,
      installedAt: rendererBundles.installedAt,
      versionInstalledAt: rendererBundles.updatedAt,
    })
    .from(rendererBundles)
    .orderBy(asc(rendererBundles.installedAt), asc(rendererBundles.slug));
}

/** The pod's choices. A stored type this pod does not know is left out. */
export async function readRendererPackChoices(
  tx?: Tx
): Promise<RendererPackChoices> {
  const db = tx ?? (await getDb());
  const rows = await db
    .select({
      contentType: rendererPackChoices.contentType,
      bundleSlug: rendererPackChoices.bundleSlug,
    })
    .from(rendererPackChoices)
    .where(
      and(
        eq(rendererPackChoices.scope, POD_SCOPE),
        isNull(rendererPackChoices.userId)
      )
    )
    .orderBy(asc(rendererPackChoices.contentType));
  if (rows.length === 0) {
    return { default: null, types: {} };
  }
  const types: Partial<Record<RendererContentType, string>> = {};
  let def: string | null = null;
  for (const row of rows) {
    if (row.contentType === RENDERER_DEFAULT_PACK_CHOICE) def = row.bundleSlug;
    else if (isRendererContentType(row.contentType))
      types[row.contentType] = row.bundleSlug;
  }
  return { default: def, types };
}

/**
 * The pack the legacy single-pack fields of `renderers.status` describe
 * (`bundle`, `defaults`) and the host modules answer when no pack is named:
 * the default pack; else the only pack; else (two packs or more with no
 * default row, which the invariant above prevents) the oldest install.
 */
export function effectiveDefaultPack<P extends { slug: string }>(
  packs: readonly P[],
  choices: RendererPackChoices
): P | null {
  return (
    (choices.default
      ? packs.find((p) => p.slug === choices.default)
      : undefined) ??
    packs[0] ??
    null
  );
}

/** Normalise a request: drop empty entries; a `null` type choice is "none". */
export function normaliseRendererPackChoices(input: {
  default?: string | null;
  types?: Record<string, string | null | undefined>;
}): RendererPackChoices {
  const types: Record<string, string> = {};
  for (const [type, slug] of Object.entries(input.types ?? {})) {
    if (typeof slug === "string" && slug.length > 0) types[type] = slug;
  }
  return {
    default:
      typeof input.default === "string" && input.default.length > 0
        ? input.default
        : null,
    types: types as RendererPackChoices["types"],
  };
}

export function choicesRefusal(
  problems: RendererPackChoiceProblem[]
): TRPCError {
  return new TRPCError({
    code: "BAD_REQUEST",
    message: `These renderer pack choices cannot be saved: ${problems
      .slice(0, 5)
      .map((p) => `${p.path}: ${p.message}`)
      .join(" ")} Nothing was changed.`,
    cause: { reasonCode: RENDERER_PACK_CHOICES_INVALID, problems },
  });
}

/**
 * Every problem with `choices` on this pod: the pure check
 * (`rendererPackChoiceProblems`), and the invariant that a pod with several
 * packs has a default pack.
 */
export function choiceProblemsOnPod(
  choices: RendererPackChoices,
  packs: readonly RendererPackRow[]
): RendererPackChoiceProblem[] {
  const problems = rendererPackChoiceProblems(choices, packs);
  if (choices.default === null && packs.length > 1) {
    problems.push({
      path: "default",
      message:
        "A pod with several renderer packs needs a default pack: it draws every content type no other pack is chosen for.",
    });
  }
  return problems;
}

/**
 * Replace the pod's choices with `choices`, as ONE act: checked against the
 * installed packs inside the same transaction (under the packs lock, so a
 * pack removed meanwhile is seen), then every pod row replaced. Refused
 * BAD_REQUEST `RENDERER_PACK_CHOICES_INVALID` with each problem, nothing
 * written. With two packs or more a default is required, so the walk always
 * has somewhere to go (the invariant above).
 */
export async function setRendererPackChoices(
  choices: RendererPackChoices
): Promise<RendererPackChoices> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${RENDERER_PACKS_LOCK_KEY}))`
    );
    const packs = await readRendererPacks(tx);
    const problems = choiceProblemsOnPod(choices, packs);
    if (problems.length > 0) throw choicesRefusal(problems);
    await writeChoices(tx, choices);
    return readRendererPackChoices(tx);
  });
}

async function writeChoices(tx: Tx, choices: RendererPackChoices) {
  await tx
    .delete(rendererPackChoices)
    .where(
      and(
        eq(rendererPackChoices.scope, POD_SCOPE),
        isNull(rendererPackChoices.userId)
      )
    );
  const rows = [
    ...(choices.default
      ? [
          {
            contentType: RENDERER_DEFAULT_PACK_CHOICE,
            bundleSlug: choices.default,
          },
        ]
      : []),
    ...Object.entries(choices.types).map(([contentType, bundleSlug]) => ({
      contentType,
      bundleSlug: bundleSlug as string,
    })),
  ];
  if (rows.length === 0) return;
  await tx
    .insert(rendererPackChoices)
    .values(rows.map((r) => ({ ...r, scope: POD_SCOPE, userId: null })));
}

/** Set (or replace) only the default-pack row. */
async function writeDefaultPack(tx: Tx, slug: string) {
  await tx
    .delete(rendererPackChoices)
    .where(
      and(
        eq(rendererPackChoices.scope, POD_SCOPE),
        isNull(rendererPackChoices.userId),
        eq(rendererPackChoices.contentType, RENDERER_DEFAULT_PACK_CHOICE)
      )
    );
  await tx.insert(rendererPackChoices).values({
    scope: POD_SCOPE,
    userId: null,
    contentType: RENDERER_DEFAULT_PACK_CHOICE,
    bundleSlug: slug,
  });
}

/**
 * Inside an install's transaction, once its bundle row is written: when the
 * pod now holds two packs or more and no default is chosen, the pack that
 * drew everything until now (the oldest OTHER install) becomes the default,
 * so the new pack draws only what someone chooses it for. Returns the
 * default it recorded, or null when it changed nothing.
 */
export async function keepDefaultPackAfterInstall(
  tx: Tx,
  installedSlug: string
): Promise<string | null> {
  const packs = await readRendererPacks(tx);
  if (packs.length < 2) return null;
  const choices = await readRendererPackChoices(tx);
  if (choices.default && packs.some((p) => p.slug === choices.default))
    return null;
  const previous = packs.find((p) => p.slug !== installedSlug);
  if (!previous) return null;
  await writeDefaultPack(tx, previous.slug);
  return previous.slug;
}

export interface RemovedRendererPack {
  slug: string;
  version: string;
  /** The pack's cells retired (`cell:<slug>:*`, pod-wide). */
  retiredCells: number;
  /** The default pack after the removal; null with no pack or one left. */
  defaultPack: string | null;
}

/**
 * Remove an installed pack, as ONE act under the packs lock: its pod-wide
 * cells (`cell:<slug>:*`) are retired (soft, as every cell retire is: a
 * reinstall brings them back), its bundle row goes and takes with it its
 * host modules and its choices (ON DELETE CASCADE: what it drew falls back),
 * its kept versions and its update state go too. When it was the default
 * and two packs or more remain, the oldest remaining install becomes the
 * default. NOT_FOUND `RENDERER_PACK_NOT_INSTALLED` when it is not installed.
 *
 * A pod left with no pack gets Synap's again from the next update pass, as
 * a pod that never had one (presence, `syncRendererBundleUpdates`). The
 * caller decides who may call it (a person, pod admin).
 */
export async function removeRendererPack(
  slug: string
): Promise<RemovedRendererPack> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${RENDERER_PACKS_LOCK_KEY}))`
    );
    const [row] = await tx
      .select({ version: rendererBundles.version })
      .from(rendererBundles)
      .where(eq(rendererBundles.slug, slug))
      .limit(1);
    if (!row) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `No renderer pack "${slug}" is installed on this pod. Nothing was removed.`,
        cause: { reasonCode: RENDERER_PACK_NOT_INSTALLED },
      });
    }
    const before = await readRendererPackChoices(tx);
    const retired = await tx
      .update(widgetDefinitions)
      .set({ isActive: false, status: "retired", updatedAt: new Date() })
      .where(
        and(
          like(widgetDefinitions.typeKey, `cell:${slug}:%`),
          isNull(widgetDefinitions.workspaceId),
          eq(widgetDefinitions.isActive, true)
        )
      )
      .returning({ id: widgetDefinitions.id });
    await tx.delete(rendererBundles).where(eq(rendererBundles.slug, slug));
    await tx
      .delete(rendererBundleVersions)
      .where(eq(rendererBundleVersions.slug, slug));
    await tx
      .delete(rendererBundleUpdates)
      .where(eq(rendererBundleUpdates.slug, slug));

    const remaining = await readRendererPacks(tx);
    let defaultPack: string | null = null;
    if (remaining.length > 1) {
      if (before.default && before.default !== slug) {
        defaultPack = before.default;
      } else {
        defaultPack = remaining[0]!.slug;
        await writeDefaultPack(tx, defaultPack);
      }
    }
    return {
      slug,
      version: row.version,
      retiredCells: retired.length,
      defaultPack,
    };
  });
}

/** A change to the pod's choices: absent keys keep their value, `null` clears. */
export interface RendererPackChoicesPatch {
  default?: string | null;
  types?: Record<string, string | null>;
}

/** The current choices with `patch` applied. */
export function applyRendererPackChoicesPatch(
  current: RendererPackChoices,
  patch: RendererPackChoicesPatch
): RendererPackChoices {
  const types: Record<string, string | null | undefined> = {
    ...current.types,
  };
  for (const [type, slug] of Object.entries(patch.types ?? {})) {
    types[type] = slug;
  }
  return normaliseRendererPackChoices({
    default: patch.default === undefined ? current.default : patch.default,
    types,
  });
}

/**
 * Apply a change to the pod's choices, as ONE act: read under the packs lock,
 * the patch applied, the result checked and written by the same transaction
 * (`setRendererPackChoices`'s rules). Refused BAD_REQUEST
 * `RENDERER_PACK_CHOICES_INVALID` with each problem, nothing written. The
 * caller decides who may call it (a person, pod admin).
 */
export async function updateRendererPackChoices(
  patch: RendererPackChoicesPatch
): Promise<RendererPackChoices> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${RENDERER_PACKS_LOCK_KEY}))`
    );
    const next = applyRendererPackChoicesPatch(
      await readRendererPackChoices(tx),
      patch
    );
    const problems = choiceProblemsOnPod(next, await readRendererPacks(tx));
    if (problems.length > 0) throw choicesRefusal(problems);
    await writeChoices(tx, next);
    return readRendererPackChoices(tx);
  });
}
