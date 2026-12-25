/**
 * Capability-template client — POD-LOCAL CACHE first, Control-Plane fallback.
 *
 * The Control Plane is the SINGLE source of truth for the capability-template
 * catalog (the same place workspace packages live). But the CP must be a CACHED
 * fallback, NOT a live request-path dependency: a blocking CP fetch on the catalog
 * request path hangs ~8s (or returns empty) whenever the CP is slow or down.
 *
 * So the pod keeps a persisted CACHE (`cp_catalog_cache`, kind="capability"),
 * refreshed in the background by packages/jobs `cp-catalog-sync` (every 10 min +
 * on startup). Reads here serve from that cache (fast DB read, no network —
 * STALE-WHILE-REVALIDATE) via the shared `queryCatalogCache` helper. Only on a
 * COLD first boot (cache empty before the sync job has run) do we do ONE inline CP
 * fetch, keeping the 8s timeout and never throwing. This restores pod sovereignty:
 * a slow/down CP degrades the catalog to "what we last knew", never an 8s hang.
 *
 * (Historical: this cache used to be the pod-local `capability_template_cache`
 * filled by `capability-template-sync`; that duplicate was retired in favor of the
 * source-dimensioned `cp_catalog_cache` — P2.4-B cutover.)
 *
 * Source: GET {CP}/api/marketplace/capabilities → { capabilities: [...] }
 * (public read; see synap-control-plane-api/src/routes/marketplace-apps.ts).
 */

import { podCpAuthHeaders, readControlPlaneLink } from "@synap/database";
import type { CapabilityDefinition } from "@synap/playbooks";
import { queryCatalogCache } from "./catalog-cache-query.js";
import {
  admitPrivateCapability,
  assertOfficialDefinition,
} from "./official-catalog-trust.js";
import { createLogger } from "@synap-core/core";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { TEMPLATE_LEVEL_HEADERS } from "@synap-core/core/template-level";
import { officialCatalogToAsk } from "@synap/jobs/workers/cp-catalog-sync.js";

const logger = createLogger({ module: "cp-template-client" });

export interface CPCapabilityTemplate {
  key: string;
  name: string;
  description?: string | null;
  connectionHint?: {
    required: boolean;
    type: "nango" | "vault" | "external" | "none";
    provider?: string;
  };
  definition: CapabilityDefinition;
}

/** What the owner door answers: the template, and whether it is public. */
interface OwnedCapabilityTemplate extends CPCapabilityTemplate {
  /** False only for a PRIVATE capability; absent from an older CP. */
  isPublic?: boolean;
}

/** Settings that cannot be read ask nobody: an admin may have switched it off. */
const catalogToAsk = (): Promise<string | null> =>
  officialCatalogToAsk().catch((err: unknown) => {
    logger.warn({ err }, "catalog source not read: the catalog is not asked");
    return null;
  });

/**
 * Raw catalog fetch — the network call. Resilient: returns `null` on ANY
 * failure (catalog off, non-2xx, timeout, parse error) so the caller decides
 * how to degrade. Keeps the 8s timeout. Never throws.
 */
export async function fetchCPCapabilityTemplatesFromCP(): Promise<
  CPCapabilityTemplate[] | null
> {
  const base = await catalogToAsk();
  if (!base) return null;

  try {
    const res = await fetch(`${base}/api/marketplace/capabilities`, {
      headers: TEMPLATE_LEVEL_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      capabilities?: CPCapabilityTemplate[];
    };
    return Array.isArray(data.capabilities) ? data.capabilities : [];
  } catch {
    return null;
  }
}

/** This pod's CP identity (its Control Plane link, `readControlPlaneLink`).
 *  Null when the pod has no CP link (self-hosted) or the link cannot be read —
 *  the owner door is then skipped and the public door answers. Never throws. */
async function resolveCpPodId(): Promise<string | null> {
  try {
    return (await readControlPlaneLink())?.podId ?? null;
  } catch {
    return null;
  }
}

/**
 * OWNER-SCOPED by-key fetch — the private-capability door. Calls the CP internal
 * endpoint (GET /internal/capabilities/:key) authenticated by the pod's one
 * pod→CP credential door (`podCpAuthHeaders`): a pod-signed JWT once the pod is
 * enrolled (the CP then knows the pod from its key), else the legacy shared
 * secret plus `?podId=`, the same trust `cp-project-sync` uses. The CP resolves
 * this pod's OWNER and applies the author hatch (isPublic OR authorId=owner), so
 * a PRIVATE capability owned by the pod's owner resolves here where the
 * anonymous public door 404s. Returns null (→ caller falls back to the public
 * door) whenever the pod isn't CP-connected (no CONTROL_PLANE_URL / no
 * credential / no podId for the legacy secret) or on any failure. Never throws.
 */
async function fetchCPCapabilityTemplateByKeyAsOwner(
  key: string
): Promise<OwnedCapabilityTemplate | null> {
  const base = controlPlaneBaseUrl();
  if (!base) return null;

  try {
    const auth = await podCpAuthHeaders({
      purpose: "capabilities",
      legacy: "internal-key",
      controlPlaneUrl: base,
    });
    if (!auth) return null;
    // A pod-signed caller IS its pod; only the legacy secret names it.
    let query = "";
    if (auth.via !== "pod-jwt") {
      const podId = await resolveCpPodId();
      if (!podId) return null;
      query = `?podId=${encodeURIComponent(podId)}`;
    }
    const res = await fetch(
      `${base}/internal/capabilities/${encodeURIComponent(key)}${query}`,
      {
        headers: auth.headers,
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as
      OwnedCapabilityTemplate | { error: string };
    if ("error" in data) return null;
    return data;
  } catch {
    return null;
  }
}

/** One template by key, and which door answered it. */
async function resolveCPCapabilityTemplateByKey(
  key: string
): Promise<
  | { door: "owner"; template: OwnedCapabilityTemplate }
  | { door: "public"; template: CPCapabilityTemplate }
  | null
> {
  // Owner-scoped first: the only door that can see a private (isPublic:false)
  // capability. On a self-hosted / non-CP pod this no-ops and we fall through.
  const owned = await fetchCPCapabilityTemplateByKeyAsOwner(key);
  if (owned) return { door: "owner", template: owned };

  const base = await catalogToAsk();
  if (!base) return null;

  try {
    const res = await fetch(
      `${base}/api/marketplace/capabilities/${encodeURIComponent(key)}`,
      {
        headers: TEMPLATE_LEVEL_HEADERS,
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as CPCapabilityTemplate | { error: string };
    if ("error" in data) return null;
    return { door: "public", template: data };
  } catch {
    return null;
  }
}

/**
 * Direct CP fetch of ONE template by key or display name — the "still
 * installable if you know it" door for a capability excluded from the default
 * every-pod sync (syncByDefault=false, e.g. a paid third-party connector like
 * Unipile). Tries the OWNER-scoped internal door FIRST (resolves PRIVATE caps
 * owned by this pod's owner — isPublic=false, e.g. arch-backend), then falls
 * back to the anonymous public door (isPublic=true only). Deliberately NOT written
 * into the catalog cache by the caller — that cache (cp_catalog_cache, owned by
 * cp-catalog-sync) mirrors the syncByDefault=true public list; writing a non-default
 * item into it would leak it back into every pod's default catalog browse, the exact
 * thing syncByDefault exists to prevent. Resilient: returns `null` on ANY failure
 * (404, catalog off, timeout), never throws.
 */
export async function fetchCPCapabilityTemplateByKey(
  key: string
): Promise<CPCapabilityTemplate | null> {
  return (await resolveCPCapabilityTemplateByKey(key))?.template ?? null;
}

/**
 * Map a cp_catalog_cache capability entry → the CP template shape the catalog
 * consumes. Capability rows carry the full `definition` inline (cp-catalog-sync
 * `fetchCapabilities`, from the same `/api/marketplace/capabilities` endpoint), so
 * a row missing a definition is treated as a cache MISS (returns null) rather than
 * mapped to an empty def — the caller then falls through to the CP fetch.
 */
function entryToTemplate(entry: {
  slug: string;
  name: string;
  description: string | null;
  definition: Record<string, unknown> | null;
}): CPCapabilityTemplate | null {
  if (!entry.definition) return null;
  return {
    key: entry.slug,
    name: entry.name,
    description: entry.description,
    definition: entry.definition as unknown as CapabilityDefinition,
  };
}

/**
 * Resolve the capability-template catalog — POD-LOCAL CACHE first (fast DB read,
 * no network) from `cp_catalog_cache` (kind="capability"), owned/refreshed by
 * @synap/jobs `cp-catalog-sync`. STALE-WHILE-REVALIDATE: whatever is cached is
 * served immediately. Only if the cache is EMPTY (cold first boot before the sync
 * ran) do we do ONE inline CP fetch. The cache itself is populated by
 * cp-catalog-sync (its own startup run), never written from this read path. Never
 * throws — returns [] if even the cold-boot fetch fails. Never blocks on the CP
 * when the cache has data.
 */
export async function fetchCPCapabilityTemplates(): Promise<
  CPCapabilityTemplate[]
> {
  // 1. Serve from the pod-local cache (fast, no network).
  try {
    const entries = await queryCatalogCache({ kind: "capability" });
    const mapped = entries
      .map(entryToTemplate)
      .filter((t): t is CPCapabilityTemplate => t !== null);
    if (mapped.length > 0) return mapped;
  } catch {
    // Fall through to the cold-boot CP fetch.
  }

  // 2. Cold boot: cache empty → ONE inline CP fetch, return.
  const items = await fetchCPCapabilityTemplatesFromCP();
  return items && items.length > 0 ? items : [];
}

/**
 * Resolve ONE capability definition by key — cache first, CP fallback on
 * miss. Every definition it returns has passed Synap's catalog signature
 * rule (`assertOfficialDefinition`): this is the door installs, the capability
 * reconcile and connector materialization read templates through, so an
 * unverified template is refused HERE once enforcement is on (a throw naming
 * why — never a silent "not found").
 */
export async function fetchCPCapabilityTemplate(
  key: string
): Promise<CapabilityDefinition | null> {
  const admitted = async (
    definition: CapabilityDefinition,
    version: string | null
  ): Promise<CapabilityDefinition> => {
    await assertOfficialDefinition({
      kind: "capability",
      slug: key,
      version,
      definition: definition as unknown as Record<string, unknown>,
    });
    return definition;
  };

  // 1. Cache hit (fast) — a cp_catalog_cache capability row whose slug IS the key.
  let cached: {
    definition: Record<string, unknown>;
    version: string | null;
  } | null = null;
  try {
    const entries = await queryCatalogCache({ kind: "capability" });
    const entry = entries.find((e) => e.slug === key);
    if (entry?.definition) {
      cached = { definition: entry.definition, version: entry.version };
    }
  } catch {
    // Fall through to the CP fallback.
  }
  if (cached) {
    return admitted(
      cached.definition as unknown as CapabilityDefinition,
      cached.version
    );
  }

  // 2. Cache miss → try the default-sync list first (covers the common case).
  const items = await fetchCPCapabilityTemplatesFromCP();
  const fromList = items?.find((c) => c.key === key);
  if (fromList) return admitted(fromList.definition, null);

  // 3. Not in the default-sync list → it may still be a real, installable
  //    template excluded from default sync (syncByDefault=false), or a PRIVATE
  //    (isPublic=false) capability owned by this pod's owner. Direct by-key lookup.
  const byKey = await resolveCPCapabilityTemplateByKey(key);
  if (!byKey) return null;
  // A private capability is not in Synap's public signed index; the
  // authenticated owner door it came through is its trust. Only the owner
  // door's explicit `isPublic: false` says so — anything else is checked.
  if (byKey.door === "owner" && byKey.template.isPublic === false) {
    await admitPrivateCapability({
      key,
      definition: byKey.template.definition,
    });
    return byKey.template.definition;
  }
  return admitted(byKey.template.definition, null);
}
