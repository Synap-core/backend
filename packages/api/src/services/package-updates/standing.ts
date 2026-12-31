/**
 * THE derivation of "this installed package has an update", for every kind
 * a package installs: a space's template and the overlay packs on it
 * (workspace), capability containers, and the source-linked views, skills
 * and automations. One verdict per package (slug + kind), decided by the one
 * rule `packageHasUpdate` (`@synap-core/types/package-updates`): the version
 * the pod last converged to against the catalog's, both the Control Plane's
 * content hash of the definition.
 *
 * Every reader reads it: pod admin's Updates (`packageUpdates.list`), the CLI's
 * `market update` (Hub `GET /package-updates`), the plan and the apply of a
 * whole-package update. None of them compares versions itself.
 *
 * Cheap: local reads only (the workspaces, the capability containers, the
 * source-linked rows, `cp_catalog_cache`, the renderer bundles and what the
 * after-sync pass last read from the control plane about them). The field-by-field comparison of a
 * view/skill/automation package (one definition fetch per package) is the
 * plan's (`plan.ts`), run only for the packages this says have an update.
 *
 * Cells are not here: a cell has no reconciler and no comparator, so nothing
 * could answer for it (`GET /installed` lists them with `drift: null`).
 */

import {
  db,
  eq,
  workspaces,
  capabilities,
  readTemplateState,
  type TemplateState,
} from "@synap/database";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import { rendererBundles } from "@synap/database/schema";
import {
  contentHashVersion,
  packageHasUpdate,
  type InstalledPackageKind,
  type PackageStanding,
} from "@synap-core/types/package-updates";

import { queryCatalogCache } from "../capabilities/catalog-cache-query.js";
import { lookupCatalogEntry } from "../capabilities/marketplace-install.js";
import {
  isSystemSkillSource,
  loadInstalledStandaloneRows,
  NOT_SHIPPED,
  type InstalledStandaloneRow,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import { readRendererBundleLatest } from "../renderers/renderer-bundle-updates.js";
import { rendererBundleName } from "../renderers/official-renderer-bundle.js";
import { templateGuessOf } from "../template-apply/template-guess.js";
import { waitsForSetup } from "../template-apply/waits-for-setup.js";
import {
  BASE_DEFAULTS_NAME,
  BASE_DEFAULTS_SLUG,
  isSuperseded,
  latestBaseDefaultsVersion,
  readBaseDefaults,
} from "../template-apply/base-defaults.js";
import {
  readOverlayLedger,
  resolveTemplateCatalog,
  templateHealthFor,
  templateSlugsOf,
  type TemplateLifecycle,
} from "../template-health.js";

/** A standing, with what an apply of it reaches (never on the wire). */
export interface InstalledPackage extends PackageStanding {
  /** workspace: every space holding it (its template, or an overlay on it). */
  workspaceIds: string[];
  /** capability: every container converged from it. */
  containerIds: string[];
  /** view/skill/automation: the installed rows (the plan compares them). */
  rows: InstalledStandaloneRow[];
  /** workspace: the space `name` is the name of, and the template's own name. */
  namedBy?: { workspaceId: string; otherwise: string };
  /**
   * workspace: the spaces whose version is not the catalog's and may be newer.
   * No update reaches them (they are not in `workspaceIds`): a person chooses
   * the catalog's version for one of them (`catalog-choice.ts`).
   */
  differsIn?: string[];
  /** workspace: each space that has it all but its person's setup. */
  setupIn?: Array<{
    workspaceId: string;
    name: string;
    needs: string[];
    /** The add-on each belongs to, by its catalog key. */
    accounts: Array<{ key: string; need: string }>;
  }>;
  /** workspace: the space's last template apply did not finish. */
  unfinished?: boolean;
}

/**
 * The package as an update of the one space a person chooses the catalog's
 * version for; undefined when there is no such choice there.
 */
export const asChoiceFor = (
  p: InstalledPackage,
  workspaceId: string
): InstalledPackage | undefined =>
  p.differsIn?.includes(workspaceId)
    ? { ...p, hasUpdate: true, workspaceIds: [workspaceId] }
    : undefined;

/** The reason a package is not compared, for a person. */
const NOT_STAMPED =
  "Installed without a version stamp, so it cannot be compared with the catalog.";
/** A space or an extension: its differences are read without a version. */
const SPACE_NOT_STAMPED =
  "Its version was never recorded. Review what the template would bring: accepting records it.";
const SEVERAL_TEMPLATES =
  "More than one template could have made this space, so the pod cannot tell which one updates it.";
const TEMPLATE_ELSEWHERE =
  "Another space uses this template or looks like it, so no update is offered here.";
const SWITCHED_OFF =
  "Switched off on its space, so no update is offered. Switch it on to update it.";
const NOT_IN_CATALOG = "This package is not in the pod's copy of the catalog.";
const UNFINISHED =
  "Its last update stopped half way. Accept it again to finish it.";

/** Another version than the catalog's, and not known to be behind it. */
const differs = (state: Differing, unfinished: boolean): string =>
  `${unfinished ? "Not finished. " : ""}${
    state?.newer
      ? "It is newer than the catalog"
      : "It differs from the catalog, and it may be newer"
  }, so no update is offered.${
    unfinished ? " Apply the same version again to finish it." : ""
  }`;
type Differing = NonNullable<TemplateState["given"]>[string] | undefined;

/** Its last update did not finish; the automations that are missing by name. */
function unfinishedReason(state: TemplateState | null | undefined): string {
  const missing = (state?.failures ?? []).flatMap(
    (line) => /^automations:(.+?): /.exec(line)?.[1] ?? []
  );
  if (missing.length === 0) return UNFINISHED;
  const more = missing.length - 3;
  const names = missing.slice(0, 3).join(", ");
  return `${missing.length === 1 ? "An automation is" : `${missing.length} automations are`} missing on this space: ${names}${more > 0 ? ` and ${more} more` : ""}. Accept the update again to add ${missing.length === 1 ? "it" : "them"}.`;
}

/**
 * A space that may still have to finish: three states, for its own template
 * and an extension alike. All there but its person's setup, at the catalog's
 * version: no update, it waits for them. The same, and the catalog has a newer
 * one: an ordinary update. A part failed, or the apply stopped: `unfinished`.
 * Null = none of these.
 */
function openVerdict(input: {
  space: { id: string; name: string };
  state: TemplateState | null;
  slug: string;
  latestVersion: string | null;
  unfinished: string | null;
}): (Partial<InstalledPackage> & Pick<InstalledPackage, "hasUpdate">) | null {
  const setup = waitsForSetup(input.state, input.slug);
  if (!setup || !input.latestVersion)
    return input.unfinished
      ? { hasUpdate: true, reason: input.unfinished, unfinished: true }
      : null;
  const installedVersion = setup.version;
  return packageHasUpdate(installedVersion, input.latestVersion)
    ? { hasUpdate: true, installedVersion }
    : {
        hasUpdate: false,
        installedVersion,
        reason: "All of it is here but what waits for your setup.",
        waitsForSetup: setup.lines,
        setupIn: [
          {
            workspaceId: input.space.id,
            name: input.space.name,
            needs: setup.needs,
            accounts: setup.accounts,
          },
        ],
      };
}

function lifecycleReason(
  lifecycle: TemplateLifecycle | null,
  replacedBy: string | null
): string {
  if (lifecycle === "retired") {
    return replacedBy
      ? `This template was retired and replaced by "${replacedBy}": its data moves there, it is not updated.`
      : "This template was retired: it is not updated any more.";
  }
  if (lifecycle === "unknown") {
    return "The pod's copy of the catalog is incomplete, so this template cannot be compared yet.";
  }
  return NOT_IN_CATALOG;
}

/** One verdict from two versions and why it could not be made. */
function verdict(
  installedVersion: string | null,
  latestVersion: string | null,
  whyNoLatest: string
): Pick<PackageStanding, "hasUpdate" | "reason"> {
  if (!latestVersion) return { hasUpdate: null, reason: whyNoLatest };
  if (!installedVersion) return { hasUpdate: null, reason: NOT_STAMPED };
  return { hasUpdate: packageHasUpdate(installedVersion, latestVersion) };
}

/** Fold one more installation of a package into its standing. */
function merge(into: InstalledPackage, next: InstalledPackage): void {
  // Switched off on one space says nothing about a space where it is on.
  if (next.off) return;
  if (into.off) {
    delete into.off;
    delete into.reason;
    Object.assign(into, next);
    return;
  }
  into.workspaceIds.push(...next.workspaceIds);
  into.containerIds.push(...next.containerIds);
  into.rows.push(...next.rows);
  if (next.waitsForSetup)
    into.waitsForSetup = [
      ...new Set([...(into.waitsForSetup ?? []), ...next.waitsForSetup]),
    ];
  if (next.setupIn) into.setupIn = [...(into.setupIn ?? []), ...next.setupIn];
  if (next.differsIn)
    into.differsIn = [...(into.differsIn ?? []), ...next.differsIn];
  // "It stopped" is said whatever another space of the package has to say.
  if (next.unfinished && !into.unfinished) {
    into.unfinished = true;
    into.hasUpdate = true;
    into.installedVersion = next.installedVersion;
    into.reason = next.reason;
  }
  // An update anywhere is an update of the package; one installation that
  // could not be compared does not hide another that could.
  if (next.hasUpdate === true && into.hasUpdate !== true) {
    into.hasUpdate = true;
    into.installedVersion = next.installedVersion;
    into.reason = next.reason;
  } else if (into.hasUpdate === null && next.hasUpdate === false) {
    into.hasUpdate = false;
    into.installedVersion = next.installedVersion;
    delete into.reason;
  }
}

function key(kind: InstalledPackageKind, slug: string): string {
  return `${kind}:${slug}`;
}

/**
 * Synap's defaults: every space has them, and accepts them as a template's
 * update. A space the start could not record is offered them too.
 */
function baseDefaultsPackages(
  active: Array<{ id: string; settings: unknown }>,
  latestVersion: string | null
): InstalledPackage[] {
  const older = isSuperseded(latestVersion, active);
  return active.map((w) => {
    const installedVersion = readBaseDefaults(w.settings)?.version ?? null;
    const behind =
      latestVersion !== null && !older && installedVersion !== latestVersion;
    return {
      slug: BASE_DEFAULTS_SLUG,
      kind: "workspace" as const,
      name: BASE_DEFAULTS_NAME,
      installedVersion,
      latestVersion,
      hasUpdate: latestVersion === null ? null : behind,
      ...(latestVersion === null
        ? { reason: "This pod's copy of Synap's defaults could not be read." }
        : {}),
      // An apply reaches the spaces that are behind, no other.
      workspaceIds: behind ? [w.id] : [],
      containerIds: [],
      rows: [],
    };
  });
}

/**
 * A space's verdict. With no recorded version nothing can be compared by
 * version, but the update's page reads the space itself: it is offered.
 */
function spaceVerdict(
  installedVersion: string | null,
  latestVersion: string | null,
  whyNoLatest: string
): Pick<PackageStanding, "hasUpdate" | "reason"> {
  return latestVersion && !installedVersion
    ? { hasUpdate: true, reason: SPACE_NOT_STAMPED }
    : verdict(installedVersion, latestVersion, whyNoLatest);
}

/**
 * Spaces: each one's template and the overlay packs composed onto it, one
 * entry PER SPACE (`listInstalledPackages` merges them by template).
 */
export async function listSpacePackages(): Promise<InstalledPackage[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
      provisioningProposalId: workspaces.provisioningProposalId,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces);
  // An archived space is frozen: no pass converges it, nothing updates it.
  const active = rows.filter((w) => w.archivedAt == null);
  const slugs = active.flatMap((w) =>
    templateSlugsOf(w.settings).concat(
      w.packageSlug ?? templateGuessOf(w)?.slug ?? []
    )
  );
  const defaults = baseDefaultsPackages(
    active,
    await latestBaseDefaultsVersion()
  );
  if (slugs.length === 0) return defaults;
  const catalog = await resolveTemplateCatalog(slugs);
  const names = new Map(
    (await queryCatalogCache({ kind: "workspace" })).map((e) => [
      e.slug,
      e.name,
    ])
  );

  const stateOf = (w: (typeof active)[number]) =>
    readTemplateState(w.settings, { packageSlug: w.packageSlug });
  // One template, one space: every space that has it or looks like it.
  const claims = active.map(
    (w) => stateOf(w)?.slug ?? templateGuessOf(w)?.slug
  );
  const out: InstalledPackage[] = [...defaults];
  for (const w of active) {
    const state = stateOf(w);
    const guess = templateGuessOf(w);
    const latestLegacy = guess && catalog.latestBySlug.get(guess.slug);
    if (guess && latestLegacy) {
      const legacy = guess.slug;
      const reason = guess.several
        ? SEVERAL_TEMPLATES
        : claims.filter((c) => c === legacy).length > 1
          ? TEMPLATE_ELSEWHERE
          : null;
      out.push({
        slug: legacy,
        kind: "workspace",
        name: w.name,
        namedBy: { workspaceId: w.id, otherwise: names.get(legacy) ?? legacy },
        installedVersion: null,
        latestVersion: latestLegacy,
        ...(reason
          ? { hasUpdate: null, reason }
          : spaceVerdict(null, latestLegacy, NOT_IN_CATALOG)),
        // An update must not reach a space nobody can name the template of.
        workspaceIds: reason ? [] : [w.id],
        containerIds: [],
        rows: [],
      });
    }
    const slug = guess ? null : (state?.slug ?? null);
    if (slug) {
      const health = templateHealthFor(
        slug,
        state?.version ?? null,
        catalog,
        w.settings
      );
      // `health.drifted` is the rule (`isTemplateDrifted` = `packageHasUpdate`)
      // OR a last apply that did not finish, which the same apply finishes. One
      // that stopped before its record was written says so at any version.
      const unfinished =
        health.drifted &&
        (state?.state === "layer-2-not-run" ||
          !packageHasUpdate(health.installedVersion, health.latestVersion));
      const ahead = health.newerThanCatalog;
      const v = ahead
        ? {
            hasUpdate: false,
            reason: differs(
              state?.given?.[slug],
              unfinished && !waitsForSetup(state, slug)
            ),
            differsIn: [w.id],
          }
        : (openVerdict({
            space: w,
            state,
            slug,
            latestVersion: health.latestVersion,
            unfinished: unfinished ? unfinishedReason(state) : null,
          }) ??
          spaceVerdict(
            health.installedVersion,
            health.latestVersion,
            lifecycleReason(health.lifecycle, health.replacedBy)
          ));
      out.push({
        slug,
        kind: "workspace",
        name: w.name,
        namedBy: { workspaceId: w.id, otherwise: names.get(slug) ?? slug },
        installedVersion: health.installedVersion,
        latestVersion: health.latestVersion,
        ...v,
        workspaceIds: ahead ? [] : [w.id],
        containerIds: [],
        rows: [],
      });
    }
    for (const overlay of readOverlayLedger(w.settings)) {
      if (overlay.off) {
        out.push({
          slug: overlay.slug,
          kind: "workspace",
          name: names.get(overlay.slug) ?? overlay.slug,
          installedVersion: overlay.version,
          latestVersion: catalog.latestBySlug.get(overlay.slug) ?? null,
          hasUpdate: false,
          off: true,
          reason: SWITCHED_OFF,
          workspaceIds: [], // an apply must not reach this space
          containerIds: [],
          rows: [],
        });
        continue;
      }
      const health = templateHealthFor(
        overlay.slug,
        overlay.version,
        catalog,
        null,
        state
      );
      out.push({
        slug: overlay.slug,
        kind: "workspace",
        name: names.get(overlay.slug) ?? overlay.slug,
        installedVersion: health.installedVersion,
        latestVersion: health.latestVersion,
        ...(health.newerThanCatalog
          ? {
              hasUpdate: false,
              reason: differs(
                state?.given?.[overlay.slug],
                !!overlay.started && !waitsForSetup(state, overlay.slug)
              ),
              differsIn: [w.id],
            }
          : (openVerdict({
              space: w,
              state,
              slug: overlay.slug,
              latestVersion: health.latestVersion,
              unfinished:
                overlay.started && health.latestVersion ? UNFINISHED : null,
            }) ??
            spaceVerdict(
              health.installedVersion,
              health.latestVersion,
              lifecycleReason(health.lifecycle, health.replacedBy)
            ))),
        workspaceIds: health.newerThanCatalog ? [] : [w.id],
        containerIds: [],
        rows: [],
      });
    }
  }
  return out;
}

/**
 * Capability containers converged from a catalog template: the container's
 * stamp (`metadata.contentHash`, the full hash) against the catalog's, both
 * in version form. The same comparison the after-sync reconcile makes
 * (`containersWithChangedTemplates`).
 */
async function capabilityPackages(): Promise<InstalledPackage[]> {
  const cache = new Map(
    (await queryCatalogCache({ kind: "capability" })).map((e) => [e.slug, e])
  );
  const rows = await db
    .select({
      id: capabilities.id,
      name: capabilities.name,
      templateKey: capabilities.templateKey,
      metadata: capabilities.metadata,
    })
    .from(capabilities);
  const out: InstalledPackage[] = [];
  for (const row of rows) {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const slug =
      row.templateKey ??
      (typeof meta.templateKey === "string" ? meta.templateKey : null);
    if (!slug) continue; // not converged from a template: not an install
    const entry = cache.get(slug);
    const installedVersion = contentHashVersion(
      typeof meta.contentHash === "string" ? meta.contentHash : null
    );
    const latestVersion =
      entry?.version ?? contentHashVersion(entry?.contentHash ?? null);
    out.push({
      slug,
      kind: "capability",
      name: entry?.name ?? row.name,
      installedVersion,
      latestVersion,
      ...verdict(installedVersion, latestVersion, NOT_IN_CATALOG),
      workspaceIds: [],
      containerIds: [row.id],
      rows: [],
    });
  }
  return out;
}

/** One of Synap's own skills a person edited: the software is its catalog. */
async function shippedEntry(slug: string) {
  const { shippedSystemSkill } =
    await import("../capabilities/shipped-system-skills.js");
  const shipped = shippedSystemSkill(slug);
  if (!shipped) throw new Error(NOT_SHIPPED);
  return shipped;
}

/** Views, skills and automations installed from a package (`marketSource`). */
async function standalonePackages(): Promise<InstalledPackage[]> {
  const out: InstalledPackage[] = [];
  const latestBySlug = new Map<
    string,
    { version: string | null; name: string | null } | { error: string }
  >();
  for (const row of await loadInstalledStandaloneRows()) {
    const slug = row.source.packageSlug;
    const kind = row.adapter.catalogKind as InstalledPackageKind;
    const k = key(kind, slug);
    if (!latestBySlug.has(k)) {
      try {
        const entry = isSystemSkillSource(row.source)
          ? await shippedEntry(slug)
          : await lookupCatalogEntry(row.adapter.catalogKind, slug);
        latestBySlug.set(k, {
          version: entry?.version ?? null,
          name: entry?.name ?? null,
        });
      } catch (err) {
        // A retired package (the lookup refuses a tombstone) or a failed read.
        latestBySlug.set(k, {
          error: err instanceof Error ? err.message : "unknown error",
        });
      }
    }
    const latest = latestBySlug.get(k)!;
    const installedVersion = row.source.packageVersion;
    const base = {
      slug,
      kind,
      installedVersion,
      workspaceIds: [],
      containerIds: [],
      rows: [row],
    };
    if ("error" in latest) {
      out.push({
        ...base,
        name: (row.row.name as string) ?? slug,
        latestVersion: null,
        hasUpdate: null,
        reason: latest.error,
      });
      continue;
    }
    out.push({
      ...base,
      name: latest.name ?? (row.row.name as string) ?? slug,
      latestVersion: latest.version,
      ...verdict(installedVersion, latest.version, NOT_IN_CATALOG),
    });
  }
  return out;
}

/** Never read from the control plane yet: the after-sync pass has not run. */
const RENDERERS_NOT_READ =
  "This pod has not read its control plane's renderers yet: it does every 10 minutes.";

/**
 * Every installed renderer pack from Synap's control plane (the after-sync
 * pass reads each one, decision d69849d3): the installed version against the
 * newest one the pass read. A pass that was refused leaves the last version
 * it read, else says why there is none.
 */
async function rendererBundlePackages(): Promise<InstalledPackage[]> {
  const rows = await db
    .select({ slug: rendererBundles.slug, version: rendererBundles.version })
    .from(rendererBundles)
    .where(eq(rendererBundles.source, OFFICIAL_SOURCE_ID))
    .orderBy(rendererBundles.slug);
  if (rows.length === 0) return [];
  const latest = await readRendererBundleLatest();
  return rows.map((row) => {
    const read = latest.get(row.slug);
    const latestVersion = read?.latestVersion ?? null;
    return {
      slug: row.slug,
      kind: "renderer-bundle" as const,
      name: rendererBundleName(row.slug),
      installedVersion: row.version,
      latestVersion,
      ...verdict(
        row.version,
        latestVersion,
        read?.reason ?? RENDERERS_NOT_READ
      ),
      workspaceIds: [],
      containerIds: [],
      rows: [],
    };
  });
}

/**
 * Every installed package with its verdict, one per slug + kind, sorted by
 * kind then slug. A failed read THROWS: a reader must never show "nothing
 * waiting" for a list it could not load.
 */
export async function listInstalledPackages(): Promise<InstalledPackage[]> {
  const all = [
    ...(await listSpacePackages()),
    ...(await capabilityPackages()),
    ...(await standalonePackages()),
    ...(await rendererBundlePackages()),
  ];
  const byKey = new Map<string, InstalledPackage>();
  for (const p of all) {
    const k = key(p.kind, p.slug);
    const seen = byKey.get(k);
    if (seen) merge(seen, p);
    else byKey.set(k, { ...p });
  }
  return [...byKey.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.slug.localeCompare(b.slug)
  );
}

/** The wire shape of a standing (what an apply reaches stays here). */
export function toStanding(p: InstalledPackage): PackageStanding {
  return {
    slug: p.slug,
    kind: p.kind,
    name: p.name,
    installedVersion: p.installedVersion,
    latestVersion: p.latestVersion,
    hasUpdate: p.hasUpdate,
    ...(p.off ? { off: true } : {}),
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.waitsForSetup ? { waitsForSetup: p.waitsForSetup } : {}),
  };
}

/** May a person accept it now: an update, or a space to finish once set up. */
export const isAcceptable = (
  p: Pick<InstalledPackage, "hasUpdate" | "waitsForSetup">
): boolean => p.hasUpdate === true || !!p.waitsForSetup;
