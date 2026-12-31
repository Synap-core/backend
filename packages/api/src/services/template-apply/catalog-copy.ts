/**
 * What the pod knows about a template a request NAMES or CARRIES, beyond the
 * resolver's answer (`resolve-workspace-template.ts`, which never says why it
 * found nothing).
 */
import { and, db, eq, readTemplateState, workspaces } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { TEMPLATE_LEVEL_HEADERS } from "@synap-core/core/template-level";
import { cpCatalogCache } from "@synap/database/schema";
import {
  officialCatalogEnvOff,
  officialCatalogUrl,
} from "@synap/jobs/workers/cp-catalog-sync.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import { installedTemplateSpace } from "../installed-template-space.js";

const logger = createLogger({ module: "template-catalog-copy" });

/**
 * Does the official catalog give this pod this template? Asked when no body
 * was found: `listed` = it is there and could not be fetched, `unreadable` =
 * it could not be told, `absent` = it is not there for this pod. Only two
 * things say `absent`: the pod's copy holds a RETIRED row, or the catalog
 * itself answers 404 to a read by name at this pod's level. A copy with no
 * row proves nothing (a new pod before its first sync, a template published
 * since the last one): then the catalog is asked, and a catalog that does not
 * answer is `unreadable`, never "no such template". With the catalog turned
 * off there is nothing to read from: `absent`.
 */
export async function catalogListing(
  slug: string
): Promise<"listed" | "absent" | "unreadable"> {
  try {
    const [row] = await db
      .select({ retiredAt: cpCatalogCache.retiredAt })
      .from(cpCatalogCache)
      .where(
        and(
          eq(cpCatalogCache.source, officialCatalogUrl()),
          eq(cpCatalogCache.kind, "template"),
          eq(cpCatalogCache.slug, slug)
        )
      )
      .limit(1);
    if (row) return row.retiredAt ? "absent" : "listed";
  } catch {
    return "unreadable";
  }
  if (officialCatalogEnvOff()) return "absent";
  const base = officialCatalogUrl().replace(/(?<!\/)\/+$/, "");
  try {
    const res = await fetch(
      `${base}/api/packages/${encodeURIComponent(slug)}`,
      { headers: TEMPLATE_LEVEL_HEADERS, signal: AbortSignal.timeout(8000) }
    );
    if (res.status === 404) return "absent";
    return res.ok ? "listed" : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** The version the catalog gives THIS pod now, or null when it does not say. */
export async function currentVersion(slug: string): Promise<string | null> {
  if (officialCatalogEnvOff()) return null;
  const base = officialCatalogUrl().replace(/(?<!\/)\/+$/, "");
  try {
    const res = await fetch(
      `${base}/api/packages/${encodeURIComponent(slug)}`,
      { headers: TEMPLATE_LEVEL_HEADERS, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      package?: { version?: unknown };
    } | null;
    const version = body?.package?.version;
    return typeof version === "string" ? version : null;
    // empty-ok: a catalog that does not answer lets the install go on; null is "not known", never "outdated" (logged)
  } catch (err) {
    logger.warn(
      { err, slug },
      "Could not read the catalog's current version of a template"
    );
    return null;
  }
}

/**
 * Is this body an OLD catalog copy, about to replace what a space already has?
 * A marketplace page opened before a template's new version still sends the
 * former one. Catalog versions are hashes with no order, so "older" is read as:
 * an exact catalog copy (its content is the version it says), of a template a
 * space holds at another version, that is no longer what the catalog gives
 * this pod.
 *
 * Anything not known answers no, and the install goes on as before: an edited
 * template (its content is not the version it says), no recorded version, a
 * catalog that does not answer.
 */
export async function isOutdatedCatalogCopy(input: {
  userId: string;
  raw: Record<string, unknown>;
}): Promise<boolean> {
  const meta = input.raw._meta as
    { slug?: unknown; version?: unknown } | undefined;
  const slug = typeof meta?.slug === "string" ? meta.slug.trim() : "";
  if (!slug || input.raw.targetWorkspaceId !== undefined) return false;
  const sent = appliedPackageVersion(input.raw);
  if (meta?.version !== sent) return false;
  const space = await installedTemplateSpace(slug, input.userId);
  if (!space) return false;
  const [row] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, space.id))
    .limit(1);
  const installed = readTemplateState(row?.settings, {
    packageSlug: row?.packageSlug,
  })?.version;
  if (!installed || installed === sent) return false;
  const current = await currentVersion(slug);
  return current !== null && current !== sent;
}
