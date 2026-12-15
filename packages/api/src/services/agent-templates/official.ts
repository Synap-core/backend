/**
 * The catalog installs every OFFICIAL agent template on every pod (founder
 * decision D8, proposal 3649da4d). This is the one place that does it.
 *
 * WHY NOT A PROPOSAL. From the official source an agent's install otherwise
 * proposes and a person installs (`decideMarketInstall`). D8 decides the
 * other way for this one kind, so that every agent already on the pod can be
 * linked to its program at once (self-healing, D10). An agent template is a
 * description of a program, it grants nothing: what a computer may RUN from
 * it (its `wake`) only runs through a runner the person turned on, and an
 * update to it never auto-applies (a keep/drop diff).
 *
 * WHEN. After each official catalog sync (the jobs worker's IoC hook,
 * registered at boot) and once at boot. Idempotent: an installed slug is left
 * as it is; a retired one is never installed; one template's failure never
 * blocks another, and nothing here throws.
 *
 * ONLY THE OFFICIAL VENDOR'S. Anyone may publish an agent template, and an
 * unsigned official source admits every definition it lists, so the source is
 * not enough: a row whose vendor is not `OFFICIAL_VENDOR_SLUG` (or has none)
 * is skipped and reported, and a person installs it through the marketplace.
 *
 * Every definition passes the same signature rule every official install
 * passes (`resolveCatalogDefinition` → `assertOfficialDefinition`).
 *
 * WHICH ARE SYNAP'S OWN (0526). Every installed slug this source lists has
 * its `official` column stamped with {@link isOfficialAgentTemplate}'s answer
 * for its catalog row, so a row installed before 0526 (which reads false) is
 * corrected at the next boot or sync, and a vendor change follows the
 * catalog. Only the official source's rows are read: an added source's
 * installs carry a source-qualified slug and stay as installed (false).
 */

import { and, db, eq, inArray, isNull } from "@synap/database";
import { agentTemplates, cpCatalogCache } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { resolveCatalogDefinition } from "../capabilities/marketplace-install.js";
import { officialMarketSource } from "../capabilities/market-sources.js";
import { installAgentTemplate, isOfficialAgentTemplate } from "./install.js";

const logger = createLogger({ module: "official-agent-templates" });

export interface OfficialAgentTemplatesReport {
  installed: string[];
  /** Already on the pod: left as they are (updates are a keep/drop diff). */
  existing: string[];
  failed: Array<{ slug: string; reason: string }>;
  /**
   * Listed under the official source but not published by the official vendor
   * (anyone may publish an agent template): never installed here, a person
   * installs it through the marketplace.
   */
  skipped: Array<{ slug: string; reason: string }>;
  /**
   * Installed slugs whose `official` column was corrected to the catalog
   * row's answer (0526): a row installed before the column, or a vendor
   * change.
   */
  restamped: string[];
}

export async function installOfficialAgentTemplates(): Promise<OfficialAgentTemplatesReport> {
  const report: OfficialAgentTemplatesReport = {
    installed: [],
    existing: [],
    failed: [],
    skipped: [],
    restamped: [],
  };
  const source = officialMarketSource();
  let listed: Array<typeof cpCatalogCache.$inferSelect>;
  /** Installed slug → its `official` column. */
  let have: Map<string, boolean>;
  try {
    listed = await db
      .select()
      .from(cpCatalogCache)
      .where(
        and(
          eq(cpCatalogCache.source, source.cacheKey),
          eq(cpCatalogCache.kind, "agent"),
          isNull(cpCatalogCache.retiredAt)
        )
      );
    have = new Map(
      (
        await db
          .select({
            slug: agentTemplates.slug,
            official: agentTemplates.official,
          })
          .from(agentTemplates)
      ).map((r) => [r.slug, r.official])
    );
  } catch (err) {
    logger.warn(
      { err },
      "Could not read the official agent templates (non-fatal)"
    );
    report.failed.push({
      slug: "*",
      reason: err instanceof Error ? err.message : String(err),
    });
    return report;
  }

  // Stamp every installed slug this source lists with the ONE predicate's
  // answer (0526). One write per answer, only for rows that differ.
  for (const official of [true, false]) {
    const slugs = listed
      .filter(
        (e) =>
          have.has(e.slug) &&
          have.get(e.slug) !== official &&
          isOfficialAgentTemplate(e) === official
      )
      .map((e) => e.slug);
    if (slugs.length === 0) continue;
    try {
      await db
        .update(agentTemplates)
        .set({ official, updatedAt: new Date() })
        .where(inArray(agentTemplates.slug, slugs));
      report.restamped.push(...slugs);
    } catch (err) {
      for (const slug of slugs)
        report.failed.push({
          slug,
          reason: err instanceof Error ? err.message : String(err),
        });
    }
  }

  for (const entry of listed) {
    if (!isOfficialAgentTemplate(entry)) {
      report.skipped.push({
        slug: entry.slug,
        reason: entry.vendor
          ? `published by "${entry.vendor}", not the official vendor`
          : "no vendor recorded, not known to be the official vendor",
      });
      continue;
    }
    if (have.has(entry.slug)) {
      report.existing.push(entry.slug);
      continue;
    }
    try {
      const definition = await resolveCatalogDefinition(
        "agent",
        entry.slug,
        entry,
        entry.version
      );
      const res = await installAgentTemplate({
        slug: entry.slug,
        packageSlug: entry.slug,
        packageVersion: entry.version ?? null,
        name:
          (typeof definition?.name === "string" && definition.name) ||
          entry.name ||
          entry.slug,
        definition,
        // Listed by the official source and its vendor is checked above.
        official: true,
      });
      if (res.status === "installed") report.installed.push(entry.slug);
      else if (res.status === "exists") report.existing.push(entry.slug);
      else report.failed.push({ slug: entry.slug, reason: res.reason });
    } catch (err) {
      report.failed.push({
        slug: entry.slug,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (
    report.installed.length > 0 ||
    report.failed.length > 0 ||
    report.skipped.length > 0 ||
    report.restamped.length > 0
  ) {
    logger.info(report, "Official agent templates installed by the catalog");
  }
  return report;
}
