/**
 * Cache-first workspace-TEMPLATE resolution.
 *
 * `package-dependency-resolver.ts` used to read `@synap-core/workspace-templates`
 * directly (`getWorkspaceTemplate`/`toWorkspaceDefinition`/`toPackageDefinition`)
 * — a build-time-FROZEN bundle. A template edited on the Control Plane never
 * reached a running pod without a full Docker redeploy, while capability
 * templates already self-update at runtime via `cp-template-client.ts`'s
 * pod-local cache. This module closes that gap for WORKSPACE templates by
 * mirroring the same cache-first-then-source contract:
 *
 *   1. `cp_catalog_cache` (kind='template', slug) — synced every 10 min by
 *      `packages/jobs` `cp-catalog-sync` from `GET {CP}/api/packages?category=workspace`.
 *      That LIST route never carries `definition` inline (CP list routes omit
 *      it — "can be large"), so a cache HIT means "this slug is live on the
 *      CP" and its full body is fetched with ONE per-slug
 *      `GET {source}/api/packages/:slug[/:version]` (8s timeout) — same
 *      contract `marketplace-install.ts`'s `resolveDefinition` uses for
 *      capability/template installs, reused in spirit (not import — that
 *      helper THROWS on failure for an install caller that wants a hard stop;
 *      this resolver wants silent, resilient bundle fallback instead). A body
 *      fetched and admitted once is kept in this process (`admittedBodies`).
 *   2. On ANY miss/failure (cache row absent, CP unreachable, malformed body)
 *      — fall back to the frozen `@synap-core/workspace-templates` bundle.
 *      Never throws. Cache-miss behavior is BYTE-IDENTICAL to before this
 *      module existed. The bundle is an offline/first-boot FALLBACK only —
 *      the CP catalog (kept current via `synap market publish --official` →
 *      `POST {CP}/api/packages`, no npm publish involved) is the live source
 *      of truth; a pod never needs the npm package rebuilt to see a template
 *      update.
 *
 * SHAPE COMPATIBILITY: the CP derives its `/api/packages/:slug` template rows
 * from `toPackageDefinition()` VERBATIM, plus registry-only mirror fields the
 * pod ignores (see synap-control-plane-api's
 * `seeds/flagship-to-package-definition.ts`). So a cache-hit body is
 * structurally the SAME `PackageDefinitionOutput` the bundle's
 * `toPackageDefinition(slug)` returns — a strict superset of what
 * `toWorkspaceDefinition(slug)` returns (workspace-shape fields only, no
 * `capabilities`/`playbooks`). One resolved body serves BOTH the
 * workspace-materialization call site and the post-workspace capability/
 * playbook seeding call site; `toWorkspaceDefinitionInput` below performs the
 * SAME field mapping `toWorkspaceDefinition` does, just reading from the
 * package-shaped body (note one real naming divergence: the package shape
 * calls the field `suggestedEntities`, the workspace shape calls it
 * `seedEntities` — mapped explicitly here, not cast).
 */

import { db, and, eq } from "@synap/database";
import { TEMPLATE_LEVEL_HEADERS } from "@synap-core/core/template-level";
import { cpCatalogCache } from "@synap/database/schema";
import {
  officialCatalogAtAnyAddress,
  officialCatalogCondition,
} from "./catalog-cache-query.js";
import { admitOfficialDefinition } from "./official-catalog-trust.js";
import {
  getWorkspaceTemplate,
  toWorkspaceDefinition,
  toPackageDefinition,
  type PackageDefinitionOutput,
  type WorkspaceDefinitionInput as TemplateWorkspaceDefinitionInput,
} from "@synap-core/workspace-templates";

const FETCH_TIMEOUT_MS = 8000;

export interface ResolvedWorkspaceTemplate {
  /** Whether the resolution came from the pod-local CP cache or the frozen bundle. */
  source: "cache" | "bundle" | "source";
  /** CP content-hash / version stamp for this template, when known (cache only). */
  version?: string;
  /**
   * Bundle, read with `atStart`, only: has the official catalog ever served
   * this pod a template? Unless it is known that it never did, the bundle may
   * be older than what a space has (`leaveAsIsAtStart`).
   */
  catalogReached?: boolean;
  dependencies: NonNullable<PackageDefinitionOutput["dependencies"]>;
  /**
   * Ready for `applyLayerOne` /
   * `reconcileWorkspaceFromDefinition` — typed as the TEMPLATES package's own
   * `WorkspaceDefinitionInput` (structurally the create/reconcile input, cast
   * across the two package boundaries at the call site, same as the boot
   * reconcile hook and the pre-existing `toWorkspaceDefinition` call sites did).
   */
  workspaceDefinition: TemplateWorkspaceDefinitionInput;
  /** Ready for `applyPackagePostWorkspace` (capabilities/playbooks layers). */
  packageDefinition: PackageDefinitionOutput;
}

/**
 * Same field mapping `toWorkspaceDefinition` performs, sourced from a
 * PackageDefinitionOutput-shaped body instead of the raw YAML template. Note
 * one real naming divergence between the two converters' installed shapes:
 * the package shape calls the field `suggestedEntities`, the workspace shape
 * calls it `seedEntities` — mapped explicitly, not cast. The bento union is
 * SPLIT across two wire fields — widgets on `bentoLayout`, views on
 * `bentoViewBlocks` — and BOTH are carried verbatim, exactly what a direct
 * `toWorkspaceDefinition(slug)` call produces. (Funnelling `bentoLayout` into
 * `bentoViewBlocks`, as this did before the split, silently dropped every
 * widget.)
 */
export function toWorkspaceDefinitionInput(
  pkg: PackageDefinitionOutput
): TemplateWorkspaceDefinitionInput {
  return {
    workspaceName: pkg.workspaceName,
    description: pkg.description,
    proposalId: pkg._meta?.slug,
    profiles: pkg.profiles,
    views: pkg.views ?? [],
    entityLinks: pkg.entityLinks ?? [],
    seedEntities: pkg.suggestedEntities ?? [],
    suggestedRelations: pkg.suggestedRelations,
    displayTemplates: pkg.displayTemplates,
    layoutConfig: pkg.layoutConfig,
    bentoViewName: pkg.bentoViewName,
    // The authored bento union is SPLIT across two wire fields and BOTH must be
    // carried: widgets live on `bentoLayout`, views on `bentoViewBlocks`. This
    // previously funnelled `bentoLayout` into `bentoViewBlocks`, which silently
    // dropped every widget (the exact data loss the upstream split exists to
    // prevent — see the field docs in @synap-core/workspace-templates).
    bentoLayout: pkg.bentoLayout,
    bentoViewBlocks: pkg.bentoViewBlocks,
    profileEntityBentoTemplates: pkg.profileEntityBentoTemplates,
    workspaceSubtype: pkg.workspaceSubtype,
    workspaceType: pkg.workspaceType,
    workspaceVisibility: pkg.workspaceVisibility,
    workspaceCapabilities: pkg.workspaceCapabilities,
    // What the space produces (object-first homes) — the CP-cache path maps it
    // off the package body like every other field; dropped here, a catalog
    // install would carry it on the bundle path only. Read untyped until the
    // installed templates package declares it.
    ...({
      intent: (pkg as { intent?: unknown }).intent,
    } as Record<string, unknown>),
    // Names the template gave its space before (a rename): same reason.
    ...({
      formerWorkspaceNames: (pkg as { formerWorkspaceNames?: unknown })
        .formerWorkspaceNames,
    } as Record<string, unknown>),
    // Names the template gave its Home bento before: same reason.
    ...({
      formerBentoNames: (pkg as { formerBentoNames?: unknown })
        .formerBentoNames,
    } as Record<string, unknown>),
    // What an overlay overrides on its base (`template-overrides.ts`): same reason.
    ...({
      overrides: (pkg as { overrides?: unknown }).overrides,
    } as Record<string, unknown>),
    // Its items in other languages (`template-labels.ts`): same reason.
    ...({
      labels: (pkg as { labels?: unknown }).labels,
    } as Record<string, unknown>),
    // The template's documents (`utils/template-documents.ts`): same reason,
    // read untyped until the installed templates package declares them.
    ...({
      documents: (pkg as { documents?: unknown }).documents,
    } as Record<string, unknown>),
    sourceRoles: pkg.sourceRoles,
    defaultSources: pkg.defaultSources,
    onboarding: pkg.onboarding,
    dependencies: pkg.dependencies,
    // Universal operational defaults (report automation / commands / relation
    // defs). The BUNDLE path (`fromBundle` → `toWorkspaceDefinition`) already
    // carries these; this CP-CACHE path maps them off the package body too, so a
    // `base` template served from `cp_catalog_cache` doesn't silently drop them.
    // `pkg.automations` is the wire shape the reconcile door reads as
    // `flowAutomations` (version-aware); `commands`/`relationDefs` are seeded
    // create-if-missing.
    flowAutomations: pkg.automations ?? [],
    commands: pkg.commands ?? [],
    relationDefs: pkg.relationDefs ?? [],
  };
}

/** Per-slug per-source per-kind full-body fetch. Resilient — returns `null` on ANY failure, never throws. */
async function fetchFullDefinitionResilient(
  source: string,
  slug: string,
  version?: string | null
): Promise<PackageDefinitionOutput | null> {
  const url = version
    ? `${source}/api/packages/${encodeURIComponent(slug)}/${encodeURIComponent(version)}`
    : `${source}/api/packages/${encodeURIComponent(slug)}`;
  try {
    const res = await fetch(url, {
      headers: TEMPLATE_LEVEL_HEADERS,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      package?: { definition?: PackageDefinitionOutput };
    } | null;
    return body?.package?.definition ?? null;
  } catch {
    return null;
  }
}

/**
 * Bodies already fetched from the official catalog AND admitted by the
 * signature rule, as JSON text (each reader parses its own copy, so none can
 * change another's). The catalog sync stores rows without their body, so
 * without this every read of a template is one more request.
 *
 * Only what the fetch would return again is kept: the key holds the row's
 * source and version, and a version is used only when it is a content hash
 * (`h-…`). Being here is not being admitted: the caller asks the signature
 * rule again on EVERY read, against the policy and the signed index of that
 * moment, and drops a body it refuses. A failed fetch is never kept.
 */
const admittedBodies = new Map<string, string>();
const MAX_BODIES = 64;
/** Characters, over all bodies: a template is far below a megabyte. */
const MAX_BODIES_SIZE = 16_000_000;
/** One request for callers that ask for the same body at the same time. */
const fetching = new Map<string, Promise<PackageDefinitionOutput | null>>();

const bodyKey = (
  row: { source: string; version: string | null },
  slug: string
) =>
  row.version?.startsWith("h-")
    ? JSON.stringify([row.source, slug, row.version])
    : null;

function keepBody(key: string, body: PackageDefinitionOutput): void {
  // Set again = most recently used; the oldest leave first.
  const text = admittedBodies.get(key) ?? JSON.stringify(body);
  admittedBodies.delete(key);
  admittedBodies.set(key, text);
  let size = 0;
  for (const kept of admittedBodies.values()) size += kept.length;
  for (const [oldest, kept] of admittedBodies) {
    if (admittedBodies.size <= MAX_BODIES && size <= MAX_BODIES_SIZE) break;
    admittedBodies.delete(oldest);
    size -= kept.length;
  }
}

/** Test-only: a fixture serves other contents under one version. */
export function __forgetTemplateBodiesForTest(): void {
  admittedBodies.clear();
}

/** The row's body, kept or fetched. The caller has it admitted before use. */
async function officialBody(
  row: { source: string; version: string | null },
  slug: string
): Promise<PackageDefinitionOutput | null> {
  const key = bodyKey(row, slug);
  if (!key) return fetchFullDefinitionResilient(row.source, slug, row.version);
  const kept = admittedBodies.get(key);
  if (kept) return JSON.parse(kept) as PackageDefinitionOutput;
  let request = fetching.get(key);
  if (!request) {
    request = fetchFullDefinitionResilient(
      row.source,
      slug,
      row.version
    ).finally(() => fetching.delete(key));
    fetching.set(key, request);
  }
  const body = await request;
  return body && structuredClone(body);
}

/**
 * The Control Plane serves `_meta: {slug}`: a template's name and tags are only
 * on its catalog row. Put them back on the definition: the pack rule
 * (`isPackDefinition`, D8) reads the tags, and an extension is called by its
 * own name (its `workspaceName` is its base space's). `_meta` is never part of
 * a content hash, and the version is the row's own.
 */
function withCatalogRow(
  definition: PackageDefinitionOutput,
  row: { name: string; tags: string[] | null }
): PackageDefinitionOutput {
  const tags = [
    ...new Set([...(definition._meta?.tags ?? []), ...(row.tags ?? [])]),
  ];
  const _meta = {
    ...definition._meta,
    ...(row.name ? { name: row.name } : {}),
    ...(tags.length ? { tags } : {}),
  };
  return { ...definition, _meta };
}

function fromBundle(slug: string): ResolvedWorkspaceTemplate | null {
  const tpl = getWorkspaceTemplate(slug);
  if (!tpl) return null;
  let packageDefinition: PackageDefinitionOutput;
  let workspaceDefinition: TemplateWorkspaceDefinitionInput;
  try {
    packageDefinition = toPackageDefinition(slug);
    workspaceDefinition = toWorkspaceDefinition(slug).definition;
  } catch {
    return null;
  }
  return {
    source: "bundle",
    dependencies: tpl.dependencies ?? [],
    workspaceDefinition,
    packageDefinition,
  };
}

/**
 * Has the official catalog ever served this pod a template? The sync never
 * empties the cache (a failed or empty answer keeps its rows), so one row,
 * retired or not, from this address or a former one, is proof. A failed read answers yes: "could not read" is
 * never "never reached".
 */
async function hasReachedCatalog(): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: cpCatalogCache.id })
      .from(cpCatalogCache)
      .where(
        and(officialCatalogAtAnyAddress(), eq(cpCatalogCache.kind, "template"))
      )
      .limit(1);
    return rows.length > 0;
  } catch {
    return true;
  }
}

/**
 * Resolve ONE workspace template — `cp_catalog_cache`-first (the FRESHEST
 * template a synced pod knows about), frozen-bundle fallback on any cache
 * miss or CP failure. Never throws.
 *
 * `fetchBody: false` (a READ such as template health, which must never wait
 * on the Control Plane): a cache row without its body falls back to the
 * bundle instead of fetching it.
 *
 * `atStart: true` (the pod start's own pass): a bundle answer also says
 * whether the catalog ever served this pod (`catalogReached`).
 */
export async function resolveWorkspaceTemplate(
  slug: string,
  opts: {
    fetchBody?: boolean;
    source?: string | null;
    atStart?: boolean;
  } = {}
): Promise<ResolvedWorkspaceTemplate | null> {
  const official = await resolveOfficialTemplate(slug, opts);
  if (official || !opts.source) return official;
  return resolveSourceTemplate(slug, opts.source);
}

/**
 * A template from the catalog source a PACKAGE was installed from (the
 * `source` option of `resolveWorkspaceTemplate`). Reached only after the
 * official catalog (and the bundle) found nothing: a source never shadows an
 * official slug, and an official slug that is RETIRED is still official, so it
 * does not fall through to a source either. The body is the signed listing's,
 * fetched and digest-verified (`resolveListedDefinition`), and a source that
 * is blocked or show-only serves nothing. Never throws.
 */
async function resolveSourceTemplate(
  slug: string,
  sourceId: string
): Promise<ResolvedWorkspaceTemplate | null> {
  try {
    const [official] = await db
      .select({ id: cpCatalogCache.id })
      .from(cpCatalogCache)
      .where(
        and(
          officialCatalogCondition(),
          eq(cpCatalogCache.kind, "template"),
          eq(cpCatalogCache.slug, slug)
        )
      )
      .limit(1);
    if (official) return null;

    const { resolveMarketSource, marketSourceGate, resolveListedDefinition } =
      await import("./market-sources.js");
    const source = await resolveMarketSource(sourceId);
    if (source.official) return null;
    const gate = await marketSourceGate(source);
    if (gate.blocked || source.trust === "showcase") return null;

    const [row] = await db
      .select({
        version: cpCatalogCache.version,
        listing: cpCatalogCache.listing,
        retiredAt: cpCatalogCache.retiredAt,
      })
      .from(cpCatalogCache)
      .where(
        and(
          eq(cpCatalogCache.source, source.cacheKey),
          eq(cpCatalogCache.kind, "template"),
          eq(cpCatalogCache.slug, slug)
        )
      )
      .limit(1);
    if (!row || row.retiredAt) return null;
    const packageDefinition = (await resolveListedDefinition({
      slug,
      version: row.version,
      listing: row.listing ?? null,
    })) as unknown as PackageDefinitionOutput;
    return {
      source: "source",
      version: row.version ?? undefined,
      dependencies: packageDefinition.dependencies ?? [],
      workspaceDefinition: toWorkspaceDefinitionInput(packageDefinition),
      packageDefinition,
    };
  } catch {
    return null;
  }
}

async function resolveOfficialTemplate(
  slug: string,
  opts: { fetchBody?: boolean; atStart?: boolean }
): Promise<ResolvedWorkspaceTemplate | null> {
  try {
    const [row] = await db
      .select({
        source: cpCatalogCache.source,
        version: cpCatalogCache.version,
        definition: cpCatalogCache.definition,
        name: cpCatalogCache.name,
        tags: cpCatalogCache.tags,
        retiredAt: cpCatalogCache.retiredAt,
      })
      .from(cpCatalogCache)
      .where(
        and(
          // The official catalog only: a template from a source a person
          // added is installed as `<source>/<slug>` and never resolves here.
          officialCatalogCondition(),
          eq(cpCatalogCache.kind, "template"),
          eq(cpCatalogCache.slug, slug)
        )
      )
      .limit(1);

    // A RETIRED template is a known fact, not a miss: resolve nothing (never
    // the tombstone's empty body, never a stale bundle copy). Install refuses,
    // and the boot reconcile leaves the workspace as it is — the move to the
    // replacement is the person's call (retire-into).
    if (row?.retiredAt) return null;
    if (row) {
      const stored =
        row.definition as unknown as PackageDefinitionOutput | null;
      const fetched =
        stored ??
        (opts.fetchBody === false ? null : await officialBody(row, slug));
      // Synap's signature rule: a template its signed index does not vouch
      // for is not used (enforced), so the bundle answers instead.
      const admitted =
        fetched &&
        (
          await admitOfficialDefinition({
            kind: "template",
            slug,
            version: row.version,
            definition: fetched as unknown as Record<string, unknown>,
          })
        ).admitted
          ? fetched
          : null;
      const key = stored || !fetched ? null : bodyKey(row, slug);
      if (key && admitted) keepBody(key, admitted);
      else if (key) admittedBodies.delete(key);
      if (admitted) {
        const packageDefinition = withCatalogRow(admitted, row);
        return {
          source: "cache",
          version: row.version ?? undefined,
          dependencies: packageDefinition.dependencies ?? [],
          workspaceDefinition: toWorkspaceDefinitionInput(packageDefinition),
          packageDefinition,
        };
      }
      // Row exists but the full body could not be fetched (CP down) or was
      // refused by the signature rule — fall through to the bundle rather
      // than surfacing "template not found".
    }
  } catch {
    // Cache read failed — fall through to the bundle.
  }

  const bundled = fromBundle(slug);
  return bundled && opts.atStart
    ? { ...bundled, catalogReached: await hasReachedCatalog() }
    : bundled;
}
