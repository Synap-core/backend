/**
 * What a host reads to draw pod content through the installed renderer
 * bundle (spec c9b1e4d0 §3c): `renderers.status`, `renderers.hostModules`
 * and their Hub REST mirror `GET /api/hub/renderers/host-modules`,
 * `renderers.hostModuleManifest` and the sha-addressed module door
 * `GET /api/renderers/modules/:sha256` (decision a2e3315c: one immutable URL
 * per module, so a browser keeps each one across page loads).
 *
 * SEVERAL PACKS per pod (decision d69849d3): each installed bundle keeps its
 * own host-module set. `status` lists every pack (`packs`) and the pod's
 * choices (`choices`), and KEEPS its single-pack fields (`bundle`,
 * `defaults`) for the DEFAULT pack (`effectiveDefaultPack`: the chosen
 * default, else the only pack), so a reader that predates packs keeps
 * working. The host-module reads take a pack (`bundleSlug`); none named =
 * the default pack, as before.
 *
 * `installed` lists the frame and iframe cells the caller may read, without
 * their source (a cell's source stays on `widgetDefinitions.get`), with the
 * same filter as `GET /api/hub/cells` (`rest/cells.ts`): active rows, the
 * calling key's `widget` grant clause, pod-wide cells plus those of ONE space
 * when the caller names one it may see (its lens, or the space of the object
 * being drawn: a template's own cell lives in its space).
 */

import { TRPCError } from "@trpc/server";
import {
  getDb,
  and,
  eq,
  inArray,
  isNull,
  not,
  or,
  like,
  userVisibleWhere,
} from "@synap/database";
import {
  rendererBundles,
  rendererHostModules,
  widgetDefinitions,
  type RendererBundleDefaultsRow,
} from "@synap/database/schema";
import type { InstalledRenderer } from "@synap-core/types/renderer-resolution";
import {
  effectiveDefaultPack,
  type RendererPackChoices,
} from "@synap-core/types/renderables";
import { grantReadPredicate } from "../../access/grant-read.js";
import { RENDERER_BUNDLE_PUBLIC_PART } from "./renderer-bundle-part.js";
import {
  readRendererPackChoices,
  readRendererPacks,
} from "./renderer-pack-choices.js";

/** Reason on the NOT_FOUND below (`error.data.reasonCode`). */
export const NO_RENDERER_BUNDLE = "NO_RENDERER_BUNDLE" as const;

/** One installed pack, as `renderers.status` lists it. */
export interface RendererPackStatus {
  slug: string;
  version: string;
  setSha256: string;
  reactVersion: string;
  /** The catalog source it came from (`synap`). */
  source: string;
  /** By the pack's cell KEY; the cell is `cell:<slug>:<key>`. */
  defaults: RendererBundleDefaultsRow;
  /** The type keys of its cells the caller may read (a subset of `installed`). */
  cells: string[];
  /**
   * When its current version was installed (ISO): what a person reads instead
   * of the version's hash ("Installed 11 Dec").
   */
  versionInstalledAt: string;
}

export interface RendererStatus {
  /** The DEFAULT pack (the chosen default, else the only pack); null with none. */
  bundle: {
    slug: string;
    version: string;
    setSha256: string;
    reactVersion: string;
    /**
     * `public`: the pod holds only the pack's public part (no Synap plan), so
     * a cell it lacks needs a plan, not an update. `full`: the whole bundle.
     */
    part: "full" | "public";
  } | null;
  /** The default pack's, by its cell KEY; the cell is `cell:<bundle.slug>:<key>`. `{}` with no pack. */
  defaults: RendererBundleDefaultsRow;
  /** Every frame and iframe cell the caller may read, of every pack and none. */
  installed: InstalledRenderer[];
  /** Every installed pack, oldest install first. */
  packs: RendererPackStatus[];
  /** Which pack draws what, pod-wide (`*` = `default`). */
  choices: RendererPackChoices;
}

export type RendererHostModulesRead =
  | { notModified: true; setSha256: string }
  | {
      notModified: false;
      setSha256: string;
      /** Module name (`react`, `reactDom`, …, `tokensCss`) → its source. */
      modules: Record<string, string>;
      kitExports: string[];
    };

/**
 * The pack a host-module read answers for: the one named, else the default
 * pack. Null when that pack is not installed (or none is).
 */
async function packSlugFor(bundleSlug?: string): Promise<string | null> {
  if (bundleSlug) return bundleSlug;
  const [packs, choices] = await Promise.all([
    readRendererPacks(),
    readRendererPackChoices(),
  ]);
  return effectiveDefaultPack(packs, choices)?.slug ?? null;
}

function noPack(bundleSlug?: string): TRPCError {
  return new TRPCError({
    code: "NOT_FOUND",
    message: bundleSlug
      ? `No renderer pack "${bundleSlug}" is installed on this pod.`
      : "No renderer bundle is installed on this pod.",
    cause: { reasonCode: NO_RENDERER_BUNDLE },
  });
}

export async function readRendererStatus(
  input: { workspaceId: null } | { workspaceId: string | null; userId: string }
): Promise<RendererStatus> {
  const db = await getDb();
  const cellsRead = db
    .select({
      typeKey: widgetDefinitions.typeKey,
      rendererType: widgetDefinitions.rendererType,
      contentKind: widgetDefinitions.contentKind,
      viewTypes: widgetDefinitions.viewRendererViewTypes,
    })
    .from(widgetDefinitions)
    .where(
      and(
        inArray(widgetDefinitions.rendererType, ["frame", "iframe"]),
        eq(widgetDefinitions.isActive, true),
        grantReadPredicate(widgetDefinitions),
        input.workspaceId
          ? or(
              isNull(widgetDefinitions.workspaceId),
              and(
                eq(widgetDefinitions.workspaceId, input.workspaceId),
                userVisibleWhere(widgetDefinitions.workspaceId, input.userId)
              )
            )
          : isNull(widgetDefinitions.workspaceId)
      )
    )
    .orderBy(widgetDefinitions.typeKey);
  // Independent reads, together; one failure fails the whole answer.
  const [rows, packs, choices] = await Promise.all([
    cellsRead,
    readRendererPacks(),
    readRendererPackChoices(),
  ]);
  const bundle = effectiveDefaultPack(packs, choices);
  return {
    bundle: bundle
      ? {
          slug: bundle.slug,
          version: bundle.version,
          setSha256: bundle.setSha256,
          reactVersion: bundle.reactVersion,
          part: bundle.part === RENDERER_BUNDLE_PUBLIC_PART ? "public" : "full",
        }
      : null,
    defaults: bundle?.defaults ?? {},
    packs: packs.map((p) => ({
      slug: p.slug,
      version: p.version,
      setSha256: p.setSha256,
      reactVersion: p.reactVersion,
      source: p.source,
      defaults: p.defaults,
      versionInstalledAt: p.versionInstalledAt.toISOString(),
      cells: rows
        .filter((r) => r.typeKey.startsWith(`cell:${p.slug}:`))
        .map((r) => r.typeKey),
    })),
    choices,
    installed: rows.map((r) => ({
      key: r.typeKey,
      // The one derivation (widget_definitions `viewRendererViewTypes` doc,
      // the browser's frame-cell registration): `frame` → frame, else direct.
      runtime:
        r.rendererType === "frame" ? ("frame" as const) : ("direct" as const),
      contentKind: r.contentKind ?? null,
      viewTypes: r.viewTypes ?? [],
    })),
  };
}

/**
 * The DEFAULT pack's slug (the chosen default, else the only pack), or null
 * when none is installed. With several packs, a whole-graph cell is the
 * default pack's (`frame-read.ts` `placedWholeGraph`).
 */
export async function readActiveRendererBundleSlug(): Promise<string | null> {
  return packSlugFor();
}

/**
 * The DEFAULT pack's command bar cell (`defaults["command-bar"]`, frame
 * contract 22) as a full type key (`cell:<slug>:<key>`), or null when no pack
 * is installed or it names none. The frame read door reads it to tell the
 * command bar slot's cell (frame contract 39, the pod-wide lens): a pod that
 * installed its bundle before `command-bar` was a content kind lists that
 * cell as a `widget`.
 */
export async function readDefaultCommandBarCellKey(): Promise<string | null> {
  const [packs, choices] = await Promise.all([
    readRendererPacks(),
    readRendererPackChoices(),
  ]);
  const pack = effectiveDefaultPack(packs, choices);
  const key = (pack?.defaults as Record<string, unknown> | undefined)?.[
    "command-bar"
  ];
  if (!pack || typeof key !== "string" || key.length === 0) return null;
  return key.startsWith("cell:") ? key : `cell:${pack.slug}:${key}`;
}

/**
 * A pack's host-module set sha256 (the default pack when none is named), or
 * null when that pack is not installed.
 */
export async function readRendererSetSha256(
  bundleSlug?: string
): Promise<string | null> {
  const slug = await packSlugFor(bundleSlug);
  if (!slug) return null;
  const db = await getDb();
  const [row] = await db
    .select({ setSha256: rendererBundles.setSha256 })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  return row?.setSha256 ?? null;
}

/**
 * The host modules, on demand (frame contract v6):
 *   - without `modules`: the BASE set (React, its DOM, the JSX runtimes, the
 *     kit, the tokens), never a kit layer (`kit:<layer>`), so a page that
 *     draws no document never downloads the editor;
 *   - with `modules`: exactly those modules (a layer, `kit:editor`, or any
 *     base one); a name the set lacks is absent from the answer.
 * The answer always carries the set's `setSha256` (a host caches each module
 * under it) and `notModified` while the caller holds that set. `bundleSlug`
 * names the pack; absent = the default pack.
 */
export async function readRendererHostModules(input: {
  knownSetSha256?: string;
  modules?: readonly string[];
  bundleSlug?: string;
}): Promise<RendererHostModulesRead> {
  const slug = await packSlugFor(input.bundleSlug);
  if (!slug) throw noPack(input.bundleSlug);
  if (input.knownSetSha256) {
    const current = await readRendererSetSha256(slug);
    if (current !== null && current === input.knownSetSha256) {
      return { notModified: true, setSha256: current };
    }
  }
  // ONE statement, so one snapshot: the set's sha256, its kit exports and its
  // modules always belong together, even while an install replaces the set.
  // Every row is this pack's (each pack keeps its own set).
  const db = await getDb();
  const rows = await db
    .select({
      setSha256: rendererBundles.setSha256,
      kitExports: rendererBundles.kitExports,
      module: rendererHostModules.module,
      source: rendererHostModules.source,
    })
    .from(rendererHostModules)
    .innerJoin(
      rendererBundles,
      eq(rendererBundles.slug, rendererHostModules.bundleSlug)
    )
    .where(
      and(
        eq(rendererHostModules.bundleSlug, slug),
        input.modules
          ? // Always `react` too: it is how an installed set is told from none.
            inArray(rendererHostModules.module, [...input.modules, "react"])
          : not(like(rendererHostModules.module, "kit:%"))
      )
    );
  const [first] = rows;
  if (!first) throw noPack(input.bundleSlug);
  const wanted = input.modules ? new Set(input.modules) : null;
  return {
    notModified: false,
    setSha256: first.setSha256,
    modules: Object.fromEntries(
      rows
        .filter((r) => !wanted || wanted.has(r.module))
        .map((r) => [r.module, r.source])
    ),
    kitExports: first.kitExports,
  };
}

/** One module of the set, by name and the sha256 its install recorded. */
export interface RendererHostModuleManifestEntry {
  module: string;
  sha256: string;
}

/** The active set without any source: what a host needs to ask for each module by its sha. */
export interface RendererHostModuleManifest {
  setSha256: string;
  kitExports: string[];
  /** EVERY module of the set, kit layers included, by module name. */
  modules: RendererHostModuleManifestEntry[];
}

/**
 * A pack's manifest (decision a2e3315c; the default pack when none is
 * named): every module, layers included, with the sha256 install recorded
 * (`renderer_host_modules.sha256`, recomputed by the pod at install), never a
 * source. ONE statement, so the set's sha, its kit exports and its modules
 * belong to one snapshot. NOT_FOUND (`reasonCode: NO_RENDERER_BUNDLE`) when
 * that pack (or any) is not installed.
 */
export async function readRendererHostModuleManifest(
  input: { bundleSlug?: string } = {}
): Promise<RendererHostModuleManifest> {
  const slug = await packSlugFor(input.bundleSlug);
  if (!slug) throw noPack(input.bundleSlug);
  const db = await getDb();
  const rows = await db
    .select({
      setSha256: rendererBundles.setSha256,
      kitExports: rendererBundles.kitExports,
      module: rendererHostModules.module,
      sha256: rendererHostModules.sha256,
    })
    .from(rendererHostModules)
    .innerJoin(
      rendererBundles,
      eq(rendererBundles.slug, rendererHostModules.bundleSlug)
    )
    .where(eq(rendererHostModules.bundleSlug, slug))
    .orderBy(rendererHostModules.module);
  const [first] = rows;
  if (!first || !rows.some((r) => r.module === "react")) {
    throw noPack(input.bundleSlug);
  }
  return {
    setSha256: first.setSha256,
    kitExports: first.kitExports,
    modules: rows.map((r) => ({ module: r.module, sha256: r.sha256 })),
  };
}

/**
 * One module of ANY installed pack's set by the sha256 its install recorded,
 * or null when no installed module has it (an unknown sha, or one of a set an
 * install has since replaced: a replaced set's rows are gone). A sha names
 * bytes, so which pack holds them does not matter. A failed read throws: it
 * is never null.
 * Two modules with the same bytes answer either name, ordered, so the answer
 * is stable.
 */
export async function readRendererHostModuleBySha256(
  sha256: string
): Promise<{ module: string; source: string } | null> {
  const db = await getDb();
  const [row] = await db
    .select({
      module: rendererHostModules.module,
      source: rendererHostModules.source,
    })
    .from(rendererHostModules)
    .innerJoin(
      rendererBundles,
      eq(rendererBundles.slug, rendererHostModules.bundleSlug)
    )
    .where(eq(rendererHostModules.sha256, sha256))
    .orderBy(rendererHostModules.module)
    .limit(1);
  return row ?? null;
}
