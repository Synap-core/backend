/**
 * The OFFICIAL renderer bundle: fetched from the pod's Control Plane, then
 * installed (spec c9b1e4d0 §3d; founder, 20 Nov 2026: any pod covered by a
 * Synap plan, whatever its hosting, replacing managed-only of 19 Nov).
 *
 * A pod cannot tell whether a plan covers it, so the gate is the Control
 * Plane's: `GET {CP}/internal/renderer-bundles/:slug[/:version]` answers only
 * a pod-signed token (purpose `renderers`) of a live pod covered by a plan, or
 * a live lab (control-plane-api `routes/internal.ts`, `official-bundle-gate.ts`).
 * Every refusal is FORBIDDEN with a machine reason (`error.data.reasonCode`):
 *
 *   renderer_bundle_no_control_plane  no CONTROL_PLANE_URL (a pod no control plane knows)
 *   renderer_bundle_insecure_control_plane
 *                                     CONTROL_PLANE_URL is not https (only
 *                                     localhost / 127.0.0.1 may be http, in
 *                                     development): no token is sent
 *   renderer_bundle_pod_not_enrolled  no pod-signed credential (the route
 *                                     takes no legacy key)
 *   renderer_bundle_plan_required     the CP refused: no live plan covers the pod
 *   renderer_bundle_pod_not_live      the CP refused: it does not see the pod running
 *
 * AUTHENTICITY. The bundle's BYTES are withheld from Synap's public catalog,
 * but its DIGEST is signed: the signed index lists it under its top-level
 * `rendererBundles` (`{ kind: "renderer-bundle", slug, version, contentHash }`),
 * which the catalog sync stores in `official_catalog_digests` with the other
 * listings. What the CP serves is checked against it exactly as every other
 * official kind is (`assertOfficialDefinition`): `contentHash` is
 * `officialContentHash("renderer-bundle", definition)` (sha256 of the
 * canonical JSON without `_meta`, `contentHash`, `sourcePackage`) and the
 * listed version is the CP row's `package.version`. No trust anchor: admitted
 * as before; report mode: a mismatch is logged; enforce: an unlisted,
 * mismatching or frozen bundle is refused PRECONDITION_FAILED
 * (`MARKET_OFFICIAL_UNVERIFIED`). In every mode the definition must name the
 * slug asked (`_meta.slug`) and the row the version asked. Every source is
 * then re-hashed on install (`installRendererBundle`).
 *
 * VERSION. The CP row's `package.version` (always `h-` + the first 12 hex of
 * the digest) IS the bundle's version: what was asked, what the signed index
 * lists, what `renderer_bundles.version` stores. The body's `_meta.version`
 * is ignored, as the CP ignores it.
 *
 * The CP's honest limit holds here too: this gates DELIVERY, it is not a
 * protection of the code.
 *
 * THE PUBLIC PART (founder, 14 Dec 2026; design 543b45b7;
 * `renderer-bundle-part.ts`). A pack that has one (`synap-renderers`) is
 * read from its public part when `/internal` refuses for want of a plan or
 * of a control plane (`renderer_bundle_plan_required`,
 * `renderer_bundle_no_control_plane`, `renderer_bundle_pod_not_enrolled`):
 * Synap's catalog serves it to anyone (`GET {catalog}/api/packages/<public
 * slug>`, the source the catalog sync reads: `CONTROL_PLANE_URL`, else
 * https://api.synap.live), with no token. It is admitted against ITS OWN
 * signed row exactly as above, must name the pack (`part: "public"`,
 * `partOf`), and installs AS the pack. Never on a pod that runs the pack's
 * full bundle (its plan ended: it keeps what it has, as before), never with
 * `SYNAP_CATALOG_SOURCE=off`, never over plain http.
 */

import { TRPCError } from "@trpc/server";
import {
  podCpAuthHeaders,
  getDb,
  and,
  eq,
  like,
  notLike,
} from "@synap/database";
import { rendererBundles, widgetDefinitions } from "@synap/database/schema";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { TEMPLATE_LEVEL_HEADERS } from "@synap-core/core/template-level";
import {
  officialCatalogEnvOff,
  officialCatalogUrl,
} from "@synap/jobs/workers/cp-catalog-sync.js";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import {
  RENDERER_BUNDLE_KIND,
  readRendererBundleChanges,
  type RendererBundleChange,
} from "@synap-core/types/renderables";
import type { PackageUpdateReceipt } from "@synap-core/types/package-updates";
import { officialContentHash } from "@synap/jobs/workers/marketplace-source-verify.js";
import { assertOfficialDefinition } from "../capabilities/official-catalog-trust.js";
import { recordPackageUpdateReceipt } from "../package-updates/receipts.js";
import { clearAfterRendererBundleInstall } from "./renderer-bundle-update-state.js";
import {
  startRendererInstallTimer,
  type RendererInstallTimer,
} from "./install-timing.js";
import {
  installRendererBundle,
  installedRendererBundlePart,
  readInstalledRendererBundleVersion,
  type InstalledRendererBundle,
} from "./install-renderer-bundle.js";
import { isSecureControlPlane } from "./control-plane-transport.js";
import {
  RENDERER_BUNDLE_PUBLIC_PART,
  publicPartRefusal,
  publicPartSlugOf,
  rendererBundlePart,
} from "./renderer-bundle-part.js";
import {
  rendererBundleFailureMessage,
  rendererBundleReasonCode,
  reportRendererBundleOutcome,
} from "./renderer-bundle-outcome.js";

/** Synap's own renderer bundle (app-bases `renderer-bundles/synap-renderers.yaml`). */
export const SYNAP_RENDERERS_SLUG = "synap-renderers";

export const RENDERER_BUNDLE_NO_CONTROL_PLANE =
  "renderer_bundle_no_control_plane" as const;
export const RENDERER_BUNDLE_INSECURE_CONTROL_PLANE =
  "renderer_bundle_insecure_control_plane" as const;
export const RENDERER_BUNDLE_POD_NOT_ENROLLED =
  "renderer_bundle_pod_not_enrolled" as const;
export const RENDERER_BUNDLE_PLAN_REQUIRED =
  "renderer_bundle_plan_required" as const;
export const RENDERER_BUNDLE_POD_NOT_LIVE =
  "renderer_bundle_pod_not_live" as const;
/**
 * The control plane keeps the last 20 versions of a bundle (it kept ONE row,
 * updated in place, before control-plane-api feat/renderer-bundle-versions),
 * so an exact version it no longer holds was replaced by newer ones.
 */
export const RENDERER_BUNDLE_VERSION_GONE =
  "renderer_bundle_version_gone" as const;

/**
 * A public part was asked to install over the pack's full bundle (a pod
 * whose plan ended keeps its full bundle), or a public part was asked under
 * another slug than its pack's.
 */
export const RENDERER_BUNDLE_PUBLIC_PART_REFUSED =
  "renderer_bundle_public_part_refused" as const;

/** The refusals after which a pack with a public part reads that part. */
const PUBLIC_PART_AFTER: ReadonlySet<string> = new Set([
  RENDERER_BUNDLE_PLAN_REQUIRED,
  RENDERER_BUNDLE_NO_CONTROL_PLANE,
  RENDERER_BUNDLE_POD_NOT_ENROLLED,
]);

/** The CP's refusal code for a live pod no Synap plan covers. */
const CP_PLAN_REQUIRED = "OFFICIAL_BUNDLE_PLAN_REQUIRED";
/** The CP's refusal code for a pod it does not see running. */
const CP_POD_NOT_LIVE = "OFFICIAL_BUNDLE_POD_NOT_LIVE";
/** The CP's refusal code for a legacy (non pod-signed) caller. */
const CP_POD_JWT_REQUIRED = "POD_JWT_REQUIRED";

/** A ~5 MB definition: more than the 8 s the catalog reads take. */
const FETCH_TIMEOUT_MS = 30_000;

function refused(reasonCode: string, message: string): TRPCError {
  return new TRPCError({ code: "FORBIDDEN", message, cause: { reasonCode } });
}

function notEnrolled(): TRPCError {
  return refused(
    RENDERER_BUNDLE_POD_NOT_ENROLLED,
    "This pod has no pod-signed credential for its Control Plane, so it cannot fetch the official renderers. Enroll its key: `synap pod-key enroll`. Nothing was installed."
  );
}

function unverified(message: string): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message,
    cause: { code: "MARKET_OFFICIAL_UNVERIFIED" },
  });
}

/** What the CP served: its row's version and the definition. */
export interface FetchedRendererBundle {
  /** The CP row's `package.version`: the bundle's version. */
  version: string;
  definition: Record<string, unknown>;
  /**
   * Which part was served: `full` from `/internal`, `public` from the
   * catalog's public read. Absent = full (a caller that built one by hand).
   */
  part?: "full" | typeof RENDERER_BUNDLE_PUBLIC_PART;
  /** The catalog row's slug: the pack's, or its public part's. Absent = the pack's. */
  catalogSlug?: string;
}

/**
 * What the CP's metadata read answers (`?meta=1`, lane I1 contract): the row,
 * never its definition, and no delivery is recorded.
 */
export interface RendererBundleMeta {
  slug: string;
  /** The row's `package.version` (`h-` + 12 hex of `contentHash`). */
  version: string;
  /** `officialContentHash("renderer-bundle", definition)`. */
  contentHash: string;
  /** When the row was published (the soak counts from it). */
  publishedAt: Date;
  /** Synap retired this row: a pod holding it converges without waiting. */
  retired: boolean;
  /**
   * The row's release notes (its definition's `changes`), when the control
   * plane sends them; null when it sends none (an older control plane). Read
   * tolerantly (`readRendererBundleChanges`): a note never fails the read.
   */
  changes: RendererBundleChange[] | null;
}

/**
 * One authenticated GET of `/internal/renderer-bundles/:slug[/:version]`
 * (`?meta=1` for the metadata read), with every refusal mapped to the pod's
 * machine reason. Returns the parsed body of a 2xx.
 */
async function requestOfficialRendererBundle(input: {
  slug: string;
  version?: string | null;
  meta?: boolean;
  timer?: RendererInstallTimer;
}): Promise<Record<string, unknown> | null> {
  const base = controlPlaneBaseUrl();
  if (!base) {
    throw refused(
      RENDERER_BUNDLE_NO_CONTROL_PLANE,
      "The official renderers come from the Synap control plane, and this pod has none. Nothing was installed."
    );
  }
  // Before any credential is minted: a pod-signed token never travels over
  // plain http.
  if (!isSecureControlPlane(base)) {
    throw refused(
      RENDERER_BUNDLE_INSECURE_CONTROL_PLANE,
      "This pod reaches its control plane over plain http, so it does not fetch the official renderers from it. Set CONTROL_PLANE_URL to an https:// address. Nothing was installed."
    );
  }
  let auth: Awaited<ReturnType<typeof podCpAuthHeaders>>;
  try {
    auth = await podCpAuthHeaders({
      purpose: "renderers",
      legacy: "internal-key",
      controlPlaneUrl: base,
    });
  } catch (err) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `This pod's Control Plane credential cannot be used (${
        err instanceof Error ? err.message : String(err)
      }). Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_POD_NOT_ENROLLED },
    });
  }
  // The CP serves the bundle to a pod-signed token only.
  if (!auth || auth.via !== "pod-jwt") throw notEnrolled();

  const path = input.version
    ? `${encodeURIComponent(input.slug)}/${encodeURIComponent(input.version)}`
    : encodeURIComponent(input.slug);
  let res: Response;
  try {
    const doFetch = () =>
      fetch(
        `${base.replace(/\/$/, "")}/internal/renderer-bundles/${path}${
          input.meta ? "?meta=1" : ""
        }`,
        {
          headers: auth.headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }
      );
    res = await (input.timer ? input.timer.time("fetch", doFetch) : doFetch());
  } catch (err) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `The control plane did not answer (${
        err instanceof Error ? err.message : String(err)
      }). Retry the install later; nothing was installed.`,
    });
  }
  const parseBody = () => res.json().catch(() => null);
  const body = (await (input.timer
    ? input.timer.time("parse", parseBody)
    : parseBody())) as Record<string, unknown> | null;
  if (res.status === 403 && body?.code === CP_PLAN_REQUIRED) {
    throw refused(
      RENDERER_BUNDLE_PLAN_REQUIRED,
      "The official renderers come with a Synap plan, and no live plan covers this pod. Nothing was installed."
    );
  }
  if (res.status === 403 && body?.code === CP_POD_NOT_LIVE) {
    throw refused(
      RENDERER_BUNDLE_POD_NOT_LIVE,
      "The control plane does not see this pod as running (it is suspended or still being set up), so it sent no renderers. Nothing was installed."
    );
  }
  if (res.status === 403 && body?.code === CP_POD_JWT_REQUIRED) {
    throw notEnrolled();
  }
  if (res.status === 404 && input.version) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Version ${input.version} of the renderer bundle "${input.slug}" is no longer at the control plane: a newer version replaced it. Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_VERSION_GONE },
    });
  }
  if (res.status === 404) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `The control plane has no renderer bundle "${input.slug}".`,
    });
  }
  if (!res.ok) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `The control plane answered ${res.status} for the renderer bundle "${input.slug}". Retry the install later; nothing was installed.`,
    });
  }
  return body;
}

/** Fetch the official bundle's row from this pod's Control Plane. */
export async function fetchOfficialRendererBundle(input: {
  slug: string;
  version?: string | null;
  timer?: RendererInstallTimer;
}): Promise<FetchedRendererBundle> {
  let body: Record<string, unknown> | null;
  try {
    body = await requestOfficialRendererBundle(input);
  } catch (err) {
    const { publicSlug, row } = await publicPartInstead(input, err);
    return {
      version: row.version,
      definition: row.definition,
      part: RENDERER_BUNDLE_PUBLIC_PART,
      catalogSlug: publicSlug,
    };
  }
  const pkg = body?.package as
    { version?: unknown; definition?: unknown } | undefined;
  const version = pkg?.version;
  const definition = pkg?.definition;
  if (
    typeof version !== "string" ||
    version.length === 0 ||
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition)
  ) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `The control plane returned no version or no definition for "${input.slug}". Nothing was installed.`,
    });
  }
  return {
    version,
    definition: definition as Record<string, unknown>,
    part: "full",
    catalogSlug: input.slug,
  };
}

/**
 * After `/internal` refused `err`: the catalog slug of `slug`'s public part
 * when this pod may read it instead, else `err` is thrown again. Only for a
 * want of plan or of control plane, a pack that has a public part, a pod
 * whose catalog is on, and a pod that does not run the pack's full bundle.
 */
async function publicPartAfter(slug: string, err: unknown): Promise<string> {
  const publicSlug = publicPartSlugOf(slug);
  if (
    publicSlug === null ||
    !PUBLIC_PART_AFTER.has(rendererBundleReasonCode(err) ?? "") ||
    officialCatalogEnvOff() ||
    (await installedRendererBundlePart(slug)) === "full"
  ) {
    throw err;
  }
  return publicSlug;
}

/** The catalog has no public part to read (its newest read answered 404). */
const NO_PUBLIC_PART = "renderer_bundle_no_public_part";

/**
 * Read `slug`'s public part after `/internal` refused `err`. When the catalog
 * has none yet, `err` stands: the pod's honest reason is still the plan (or
 * the control plane) it lacks, never "the catalog has no such bundle".
 */
async function publicPartInstead(
  input: {
    slug: string;
    version?: string | null;
    timer?: RendererInstallTimer;
  },
  err: unknown
): Promise<{ publicSlug: string; row: PublicPartRow }> {
  const publicSlug = await publicPartAfter(input.slug, err);
  try {
    return {
      publicSlug,
      row: await requestPublicPart({ ...input, publicSlug }),
    };
  } catch (publicErr) {
    if (rendererBundleReasonCode(publicErr) === NO_PUBLIC_PART) throw err;
    throw publicErr;
  }
}

/** What the catalog's public read answered for a public part. */
interface PublicPartRow {
  version: string;
  definition: Record<string, unknown>;
  publishedAt: Date;
  retired: boolean;
}

/**
 * One anonymous GET of a public part from Synap's catalog (the source the
 * catalog sync reads): `/api/packages/<publicSlug>?category=renderer-bundle`
 * for the newest, `/api/packages/<publicSlug>/<version>` for one version.
 * No token travels; the definition is admitted against the signed index.
 */
async function requestPublicPart(input: {
  slug: string;
  publicSlug: string;
  version?: string | null;
  timer?: RendererInstallTimer;
}): Promise<PublicPartRow> {
  const base = officialCatalogUrl().replace(/(?<!\/)\/+$/, "");
  if (!isSecureControlPlane(base)) {
    throw refused(
      RENDERER_BUNDLE_INSECURE_CONTROL_PLANE,
      "This pod reads Synap's catalog over plain http, so it does not fetch the public renderers from it. Set CONTROL_PLANE_URL to an https:// address. Nothing was installed."
    );
  }
  const path = input.version
    ? `${encodeURIComponent(input.publicSlug)}/${encodeURIComponent(input.version)}`
    : `${encodeURIComponent(input.publicSlug)}?category=renderer-bundle`;
  let res: Response;
  try {
    const doFetch = () =>
      fetch(`${base}/api/packages/${path}`, {
        headers: TEMPLATE_LEVEL_HEADERS,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    res = await (input.timer ? input.timer.time("fetch", doFetch) : doFetch());
  } catch (err) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Synap's catalog did not answer (${
        err instanceof Error ? err.message : String(err)
      }). Retry later; nothing was installed.`,
    });
  }
  if (res.status === 404 && input.version) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Version ${input.version} of the public renderers "${input.publicSlug}" is no longer in Synap's catalog: a newer version replaced it. Nothing was installed.`,
      cause: { reasonCode: RENDERER_BUNDLE_VERSION_GONE },
    });
  }
  if (res.status === 404) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Synap's catalog has no public renderers "${input.publicSlug}" for "${input.slug}".`,
      cause: { reasonCode: NO_PUBLIC_PART },
    });
  }
  if (!res.ok) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Synap's catalog answered ${res.status} for the public renderers "${input.publicSlug}". Retry later; nothing was installed.`,
    });
  }
  const body = (await res.json().catch(() => null)) as {
    package?: Record<string, unknown>;
  } | null;
  const pkg = body?.package;
  const definition = pkg?.definition;
  const publishedAt =
    typeof pkg?.versionPublishedAt === "string"
      ? new Date(pkg.versionPublishedAt)
      : null;
  if (
    !pkg ||
    typeof pkg.version !== "string" ||
    pkg.version.length === 0 ||
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition) ||
    !publishedAt ||
    Number.isNaN(publishedAt.getTime())
  ) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Synap's catalog returned no version, no definition or no publish date for the public renderers "${input.publicSlug}". Nothing was installed.`,
    });
  }
  return {
    version: pkg.version,
    definition: definition as Record<string, unknown>,
    publishedAt,
    // The public read serves `retired` as null or `{ at, … }`.
    retired: pkg.retired !== null && pkg.retired !== undefined,
  };
}

/**
 * The CP's metadata read of the bundle: its newest live row, or the row of
 * `version` (retired included). Same gate and refusals as the fetch; the CP
 * sends no definition and records no delivery. A malformed answer throws: an
 * unread version is never a "no update".
 */
export async function fetchOfficialRendererBundleMeta(input: {
  slug: string;
  version?: string | null;
}): Promise<RendererBundleMeta> {
  let body: Record<string, unknown> | null;
  try {
    body = await requestOfficialRendererBundle({ ...input, meta: true });
  } catch (err) {
    // The public part has no metadata read of its own: its row is small,
    // and its digest is computed here from what was served.
    const { row } = await publicPartInstead(input, err);
    return {
      slug: input.slug,
      version: row.version,
      contentHash: officialContentHash(RENDERER_BUNDLE_KIND, row.definition),
      publishedAt: row.publishedAt,
      retired: row.retired,
      changes: Array.isArray(row.definition.changes)
        ? readRendererBundleChanges(row.definition.changes)
        : null,
    };
  }
  const pkg = (body?.package ?? null) as Record<string, unknown> | null;
  const publishedAt =
    typeof pkg?.publishedAt === "string" ? new Date(pkg.publishedAt) : null;
  if (
    !pkg ||
    pkg.slug !== input.slug ||
    typeof pkg.version !== "string" ||
    pkg.version.length === 0 ||
    typeof pkg.contentHash !== "string" ||
    pkg.contentHash.length === 0 ||
    !publishedAt ||
    Number.isNaN(publishedAt.getTime()) ||
    typeof pkg.retired !== "boolean"
  ) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `The control plane's answer about the renderer bundle "${input.slug}" is not one this pod reads (slug, version, contentHash, publishedAt, retired).`,
    });
  }
  return {
    slug: input.slug,
    version: pkg.version,
    contentHash: pkg.contentHash,
    publishedAt,
    retired: pkg.retired,
    changes: Array.isArray(pkg.changes)
      ? readRendererBundleChanges(pkg.changes)
      : null,
  };
}

/**
 * May this pod have the full bundle now? The Control Plane's answer (the
 * metadata read: nothing is delivered), asked each time, so a plan or a
 * licence bought a second ago counts. `covered` is null when it gave neither
 * a yes nor a no (no control plane, not enrolled, no answer), `reasonCode`
 * saying which: never read as "no plan".
 */
export async function officialRendererBundleCoverage(
  slug: string
): Promise<{ covered: boolean | null; reasonCode: string | null }> {
  try {
    await requestOfficialRendererBundle({ slug, meta: true });
    return { covered: true, reasonCode: null };
  } catch (err) {
    const reasonCode = rendererBundleReasonCode(err) ?? null;
    return {
      covered: reasonCode === RENDERER_BUNDLE_PLAN_REQUIRED ? false : null,
      reasonCode,
    };
  }
}

/**
 * Is this the bundle asked for, and does Synap's signed index vouch for it?
 * Throws PRECONDITION_FAILED (`MARKET_OFFICIAL_UNVERIFIED`) when not.
 * Returns the definition's content hash, computed once, for the install.
 */
export async function admitOfficialRendererBundle(input: {
  slug: string;
  /** The version asked, if any. */
  version?: string | null;
  fetched: FetchedRendererBundle;
}): Promise<string> {
  const { definition, version } = input.fetched;
  // The catalog row it came from: the pack's own, or its public part's.
  const catalogSlug = input.fetched.catalogSlug ?? input.slug;
  const meta = definition._meta as { slug?: unknown } | undefined;
  const namedSlug = meta && typeof meta === "object" ? meta.slug : undefined;
  if (namedSlug !== catalogSlug) {
    throw unverified(
      `The renderer bundle served for "${catalogSlug}" names itself "${String(namedSlug)}". Nothing was installed.`
    );
  }
  // A public part installs only AS its pack, read as that pack's public
  // part; it never installs under its own catalog slug (a second pack
  // beside the full bundle). Read from the signed body (`part`, `partOf`).
  const isPublicPart =
    rendererBundlePart(definition) === RENDERER_BUNDLE_PUBLIC_PART;
  const servedAsPublicPart = input.fetched.part === RENDERER_BUNDLE_PUBLIC_PART;
  if (isPublicPart || servedAsPublicPart) {
    const why = servedAsPublicPart
      ? publicPartRefusal(input.slug, definition)
      : `"${input.slug}" is the public part of "${String(definition.partOf)}": install "${String(definition.partOf)}" instead.`;
    if (why) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `${why} Nothing was installed.`,
        cause: { reasonCode: RENDERER_BUNDLE_PUBLIC_PART_REFUSED },
      });
    }
  }
  if (input.version && version !== input.version) {
    throw unverified(
      `The control plane served "${input.slug}" at "${version}", not "${input.version}". Nothing was installed.`
    );
  }
  // The ONE hash of the definition (106-182 ms on the 7.8 MB bundle): the
  // signed-index check reads it, and the install records it. Computed from
  // the definition here, never taken from the CP's say-so.
  const contentHash = officialContentHash(RENDERER_BUNDLE_KIND, definition);
  await assertOfficialDefinition({
    kind: RENDERER_BUNDLE_KIND,
    slug: catalogSlug,
    version,
    definition,
    contentHash,
  });
  return contentHash;
}

export const RENDERER_BUNDLE_KIT_REMOVED =
  "RENDERER_BUNDLE_KIT_REMOVED" as const;

/**
 * The kit exports `definition` drops that another frame cell on this pod may
 * still use. Installed cells do not record their kit imports, so a dropped
 * name counts as used when it appears in the source of any active frame cell
 * that is not a pack's own (`cell:<slug>:*` of this or any other installed
 * pack: each pack's cells run on their own pack's kit, decision d69849d3)
 * and imports `@synap/kit`: an over-count (a word in a comment) holds an
 * update, it never breaks a cell.
 */
export async function kitExportsStillUsed(
  slug: string,
  definition: Record<string, unknown>
): Promise<string[]> {
  const db = await getDb();
  const [row] = await db
    .select({ kitExports: rendererBundles.kitExports })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, slug))
    .limit(1);
  const next = new Set(
    Array.isArray(definition.kitExports)
      ? definition.kitExports.filter((n): n is string => typeof n === "string")
      : []
  );
  const dropped = (row?.kitExports ?? []).filter((n) => !next.has(n));
  if (dropped.length === 0) return [];
  const packSlugs = new Set([
    slug,
    ...(
      await db.select({ slug: rendererBundles.slug }).from(rendererBundles)
    ).map((r) => r.slug),
  ]);
  const others = await db
    .select({ source: widgetDefinitions.rendererSource })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.rendererType, "frame"),
        eq(widgetDefinitions.isActive, true),
        ...[...packSlugs].map((s) =>
          notLike(widgetDefinitions.typeKey, `cell:${s}:%`)
        ),
        like(widgetDefinitions.rendererSource, "%@synap/kit%")
      )
    );
  return dropped.filter((name) => {
    const word = new RegExp(
      `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`
    );
    return others.some((c) => word.test(c.source ?? ""));
  });
}

/**
 * Fetch, admit and install the official bundle: the `market.install` door and
 * the update doors (a person's apply, the after-sync pass). An install that
 * replaced another version is an UPDATE: it writes one receipt
 * (`package.updated`, its one change the bundle's `version`), which Undo takes
 * back within 30 days from the version kept on the pod. Any landed install
 * clears the bundle's hold, refusal and wait.
 *
 * `holdKitRemoval` (the pass, applying on its own): a version that drops kit
 * exports another frame cell may use is refused `RENDERER_BUNDLE_KIT_REMOVED`
 * before anything is written, so it waits for a person.
 */
export async function installOfficialRendererBundle(input: {
  slug: string;
  version?: string | null;
  userId: string;
  /** Who applied it, on the receipt: a person (default) or the after-sync pass. */
  appliedBy?: "person" | "automatic";
  holdKitRemoval?: boolean;
}): Promise<
  InstalledRendererBundle & { receipt: PackageUpdateReceipt | null }
> {
  const timer = startRendererInstallTimer(input.slug);
  const appliedBy = input.appliedBy ?? "person";
  // Set once the CP delivered a version: only then is the attempt reported
  // (a refused or failed fetch is already known to the CP).
  let received: string | null = null;
  let installed: InstalledRendererBundle;
  try {
    const fetched = await fetchOfficialRendererBundle({ ...input, timer });
    received = fetched.version;
    const contentHash = await timer.time("admit", () =>
      admitOfficialRendererBundle({ ...input, fetched })
    );
    if (input.holdKitRemoval) {
      const used = await timer.time("kitRemoval", () =>
        kitExportsStillUsed(input.slug, fetched.definition)
      );
      if (used.length > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `This version drops ${used.join(", ")} from the kit, which another cell on this pod may use. It waits for a person to apply it. Nothing was installed.`,
          cause: { reasonCode: RENDERER_BUNDLE_KIT_REMOVED, names: used },
        });
      }
    }
    let definition = fetched.definition;
    if (fetched.part === RENDERER_BUNDLE_PUBLIC_PART) {
      // Never over the pack's full bundle: the fetch reads the public part
      // only on a pod that does not run it, and this holds at install time
      // too (a person's apply of a version seen earlier).
      if ((await installedRendererBundlePart(input.slug)) === "full") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `This pod runs the full "${input.slug}" bundle, so its public part is not installed over it. Nothing was installed.`,
          cause: { reasonCode: RENDERER_BUNDLE_PUBLIC_PART_REFUSED },
        });
      }
      // Installed AS the pack: `_meta` is outside the digest, it is the
      // identity this pod stamps.
      const meta = (definition._meta ?? {}) as Record<string, unknown>;
      definition = { ...definition, _meta: { ...meta, slug: input.slug } };
    }
    installed = await installRendererBundle(definition, {
      userId: input.userId,
      source: OFFICIAL_SOURCE_ID,
      version: fetched.version,
      contentHash,
      timer,
    });
    // Never awaited, never throws: the report cannot fail or slow the install.
    void reportRendererBundleOutcome({
      slug: input.slug,
      version: installed.version,
      phase: "installed",
      appliedBy,
      fromVersion: installed.previousVersion,
      setSha256: installed.setSha256,
      summary: timer.finish("installed", { version: installed.version }),
    });
  } catch (err) {
    const summary = timer.finish("failed");
    if (received) {
      const version = received;
      // Never awaited, never throws: the installed version is read after
      // the install gave up (an unreadable one is left out of the report).
      void readInstalledRendererBundleVersion(input.slug)
        .catch(() => undefined)
        .then((fromVersion) =>
          reportRendererBundleOutcome({
            slug: input.slug,
            version,
            phase: "install_failed",
            reasonCode: rendererBundleReasonCode(err),
            message: rendererBundleFailureMessage(err),
            appliedBy,
            fromVersion,
            summary,
          })
        )
        .catch(() => undefined);
    }
    throw err;
  }
  await clearAfterRendererBundleInstall(installed.slug);
  const from = installed.previousVersion;
  const receipt =
    from && from !== installed.version
      ? await recordPackageUpdateReceipt({
          slug: installed.slug,
          kind: RENDERER_BUNDLE_KIND,
          name: rendererBundleName(installed.slug),
          fromVersion: from,
          toVersion: installed.version,
          userId: input.userId,
          source: appliedBy,
          changes: [
            {
              rowKind: RENDERER_BUNDLE_KIND,
              rowId: installed.slug,
              field: "version",
              before: from,
              after: installed.version,
            },
          ],
        })
      : null;
  return { ...installed, receipt };
}

/** The name a person reads for a bundle (the definition carries none). */
export function rendererBundleName(slug: string): string {
  return slug === SYNAP_RENDERERS_SLUG ? "Synap renderers" : slug;
}
