/**
 * What a host reads to draw pod content through the installed renderer
 * bundle (spec c9b1e4d0 §3c): `renderers.status`, `renderers.hostModules`
 * and their Hub REST mirror `GET /api/hub/renderers/host-modules`,
 * `renderers.hostModuleManifest` and the sha-addressed module door
 * `GET /api/renderers/modules/:sha256` (decision a2e3315c: one immutable URL
 * per module, so a browser keeps each one across page loads).
 *
 * The ACTIVE bundle is the one that holds the pod's host-module set (its
 * `react` module; one set per pod, `renderer_host_modules_one_set`).
 *
 * `installed` lists the frame and iframe cells the caller may read, without
 * their source (a cell's source stays on `widgetDefinitions.get`), with the
 * same filter as `GET /api/hub/cells` (`rest/cells.ts`): active rows, the
 * calling key's `widget` grant clause, pod-wide cells plus those of the
 * caller's space when one is in the lens.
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
} from "@synap/database";
import {
  rendererBundles,
  rendererHostModules,
  widgetDefinitions,
  type RendererBundleDefaultsRow,
} from "@synap/database/schema";
import type { InstalledRenderer } from "@synap-core/types/renderer-resolution";
import { grantReadPredicate } from "../../access/grant-read.js";

/** Reason on the NOT_FOUND below (`error.data.reasonCode`). */
export const NO_RENDERER_BUNDLE = "NO_RENDERER_BUNDLE" as const;

export interface RendererStatus {
  bundle: {
    slug: string;
    version: string;
    setSha256: string;
    reactVersion: string;
  } | null;
  /** By the bundle's cell KEY; the cell is `cell:<bundle.slug>:<key>`. `{}` with no bundle. */
  defaults: RendererBundleDefaultsRow;
  installed: InstalledRenderer[];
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

async function activeBundle() {
  const db = await getDb();
  const [row] = await db
    .select({
      slug: rendererBundles.slug,
      version: rendererBundles.version,
      setSha256: rendererBundles.setSha256,
      reactVersion: rendererBundles.reactVersion,
      kitExports: rendererBundles.kitExports,
      defaults: rendererBundles.defaults,
    })
    .from(rendererBundles)
    .innerJoin(
      rendererHostModules,
      and(
        eq(rendererHostModules.bundleSlug, rendererBundles.slug),
        eq(rendererHostModules.module, "react")
      )
    )
    .limit(1);
  return row ?? null;
}

export async function readRendererStatus(input: {
  workspaceId: string | null;
}): Promise<RendererStatus> {
  const bundle = await activeBundle();
  const db = await getDb();
  const rows = await db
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
              eq(widgetDefinitions.workspaceId, input.workspaceId)
            )
          : isNull(widgetDefinitions.workspaceId)
      )
    )
    .orderBy(widgetDefinitions.typeKey);
  return {
    bundle: bundle
      ? {
          slug: bundle.slug,
          version: bundle.version,
          setSha256: bundle.setSha256,
          reactVersion: bundle.reactVersion,
        }
      : null,
    defaults: bundle?.defaults ?? {},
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

/** The active renderer bundle's slug, or null when none is installed. */
export async function readActiveRendererBundleSlug(): Promise<string | null> {
  return (await activeBundle())?.slug ?? null;
}

/** The active host-module set's sha256, or null when no bundle is installed. */
export async function readRendererSetSha256(): Promise<string | null> {
  return (await activeBundle())?.setSha256 ?? null;
}

/**
 * The host modules, on demand (frame contract v6):
 *   - without `modules`: the BASE set (React, its DOM, the JSX runtimes, the
 *     kit, the tokens), never a kit layer (`kit:<layer>`), so a page that
 *     draws no document never downloads the editor;
 *   - with `modules`: exactly those modules (a layer, `kit:editor`, or any
 *     base one); a name the set lacks is absent from the answer.
 * The answer always carries the set's `setSha256` (a host caches each module
 * under it) and `notModified` while the caller holds that set.
 */
export async function readRendererHostModules(input: {
  knownSetSha256?: string;
  modules?: readonly string[];
}): Promise<RendererHostModulesRead> {
  if (input.knownSetSha256) {
    const current = await readRendererSetSha256();
    if (current !== null && current === input.knownSetSha256) {
      return { notModified: true, setSha256: current };
    }
  }
  // ONE statement, so one snapshot: the set's sha256, its kit exports and its
  // modules always belong together, even while an install replaces the set.
  // One set per pod (`renderer_host_modules_one_set`): every row is the same
  // bundle's.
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
      input.modules
        ? // Always `react` too: it is how an installed set is told from none.
          inArray(rendererHostModules.module, [...input.modules, "react"])
        : not(like(rendererHostModules.module, "kit:%"))
    );
  const [first] = rows;
  if (!first) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No renderer bundle is installed on this pod.",
      cause: { reasonCode: NO_RENDERER_BUNDLE },
    });
  }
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
 * The active set's manifest (decision a2e3315c): every module, layers
 * included, with the sha256 install recorded (`renderer_host_modules.sha256`,
 * recomputed by the pod at install), never a source. ONE statement, so the
 * set's sha, its kit exports and its modules belong to one snapshot. NOT_FOUND
 * (`reasonCode: NO_RENDERER_BUNDLE`) when none is installed.
 */
export async function readRendererHostModuleManifest(): Promise<RendererHostModuleManifest> {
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
    .orderBy(rendererHostModules.module);
  const [first] = rows;
  if (!first || !rows.some((r) => r.module === "react")) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No renderer bundle is installed on this pod.",
      cause: { reasonCode: NO_RENDERER_BUNDLE },
    });
  }
  return {
    setSha256: first.setSha256,
    kitExports: first.kitExports,
    modules: rows.map((r) => ({ module: r.module, sha256: r.sha256 })),
  };
}

/**
 * One module of the ACTIVE set by the sha256 its install recorded, or null
 * when no module of that set has it (an unknown sha, or one of a set an
 * install has since replaced: a replaced set's rows are gone, the one-set
 * index admits one bundle's modules). A failed read throws: it is never null.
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
