/**
 * ensureSystemSkills (W5) — seed the AI-teaching-substrate system skills as DB rows.
 *
 * Reads every skill package `skills/manifest.json` lists — `baseline` AND `workflow`
 * (e.g. `synap`, `synap-schema`, `synap-ui`, `synap-market`) — off disk via the SAME
 * loader `GET /skills/system` uses
 * (`loadSkillPackagesFromDisk`, see `hub-protocol/rest/skills.ts`) and upserts one
 * `kind='instruction'` row per topic `.md` file — pod-scoped, born `approved` (prompt-only,
 * no side effects), namespaced `system/<package>/<file-stem>` so user-authored skills can
 * never collide with it.
 *
 * Idempotent + non-fatal: a file the software ships anew re-projects its row, an unchanged
 * file is a no-op; a pre-bootstrap pod (no owner yet) is skipped and retried next boot.
 *
 * A ROW A PERSON EDITED IS THEIRS (founder, 24 Dec 2026): its words are never written over.
 * It gets a source link like a marketplace skill's (`market-source.ts`), so the new text waits
 * on Updates (`shippedSystemSkill` is its catalog). `contentHash` is of the text Synap last
 * wrote, so a row whose text does not hash to it was edited. What is no words of theirs (the
 * tools it teaches, its group, whether it is always on) still follows the software.
 *
 * WIRING: call once at pod startup, right after `ensureSynapCoreCapability()` — same
 * try/catch + log shape as its startup-hooks.ts neighbors.
 */

import crypto from "crypto";

import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  asc,
  drizzleSql,
  eq,
  isNull,
  skills,
  skillVersions,
} from "@synap/database";
import { like } from "drizzle-orm";

import {
  buildMarketSource,
  deepEqual,
  MARKET_SOURCE_KEY,
  readMarketSource,
  stampMarketSource,
} from "./market-source.js";
import { resolvePodOwnerUserId } from "./pod-owner.js";
import {
  provideShippedSystemSkills,
  type ShippedSystemSkill,
} from "./shipped-system-skills.js";
import {
  loadSkillPackagesFromDisk,
  type SkillPackage,
} from "../../routers/hub-protocol/rest/skills.js";
import {
  SYSTEM_SKILL_TEACHING,
  type SystemSkillTeaching,
} from "./system-skill-teaching.js";

const logger = createLogger({ module: "ensure-system-skills" });

/** namespaced slug for a package/file — the collision-proof system namespace. */
function systemSlug(pkg: string, fileStem: string): string {
  return `system/${pkg}/${fileStem.toLowerCase()}`;
}

function contentHash(body: string): string {
  return crypto.createHash("sha256").update(body).digest("hex");
}

/** The hash of everything a refresh writes: words and teaching fields. */
const rowHash = (row: {
  body: string;
  teachesTools: string[];
  skillGroup: string | null;
  alwaysOn: boolean;
  description: string;
}): string => {
  const { body, teachesTools, skillGroup, alwaysOn, description } = row;
  return contentHash(
    JSON.stringify({ body, teachesTools, skillGroup, alwaysOn, description })
  );
};

/** Extract the file's own title from its first `#`/`##` heading; falls back to the stem. */
function extractTitle(body: string, fallback: string): string {
  const match = body.match(/^#{1,2}\s+(.+)$/m);
  return match ? match[1].trim() : fallback;
}

interface SeedProjection {
  slug: string;
  name: string;
  description: string;
  body: string;
  teachesTools: string[];
  skillGroup: string | null;
  alwaysOn: boolean;
  metadata: {
    system: true;
    package: string;
    file: string;
    contentHash: string;
    seededBy: "ensureSystemSkills";
  };
}

function projectFile(
  pkg: SkillPackage,
  fileStem: string,
  content: string,
  filePath: string
): SeedProjection {
  const teaching: SystemSkillTeaching | undefined =
    SYSTEM_SKILL_TEACHING[`${pkg.slug}/${fileStem}`];
  const name = extractTitle(content, fileStem);
  // Hash EVERYTHING the heal-update writes (not just the body) — a
  // _teaching.json-only edit (teachesTools/group/alwaysOn/summary) must also
  // converge existing rows, or teaching metadata silently drifts from the SSOT.
  const hash = rowHash({
    body: content,
    teachesTools: teaching?.teachesTools ?? [],
    skillGroup: teaching?.skillGroup ?? null,
    alwaysOn: teaching?.alwaysOn ?? false,
    description: teaching?.summary ?? name,
  });
  return {
    slug: systemSlug(pkg.slug, fileStem),
    name,
    description: teaching?.summary ?? name,
    body: content,
    teachesTools: teaching?.teachesTools ?? [],
    skillGroup: teaching?.skillGroup ?? null,
    alwaysOn: teaching?.alwaysOn ?? false,
    metadata: {
      system: true,
      package: pkg.slug,
      file: filePath,
      contentHash: hash,
      seededBy: "ensureSystemSkills",
    },
  };
}

type SystemRow = Pick<
  typeof skills.$inferSelect,
  | "id"
  | "slug"
  | "name"
  | "description"
  | "body"
  | "teachesTools"
  | "skillGroup"
  | "alwaysOn"
  | "metadata"
>;

/** What a person can edit of it, and what an update of it asks about. */
const wordsOf = (row: Pick<SystemRow, "name" | "description" | "body">) => ({
  name: row.name,
  description: row.description,
  body: row.body,
});

/** A version a page can compare: the hash itself is long. */
const versionOf = (hash: unknown): string | null =>
  typeof hash === "string" ? `h-${hash.slice(0, 12)}` : null;

/** Did a person change its words since Synap wrote them? */
function editedByAPerson(row: SystemRow): boolean {
  const words = wordsOf(row);
  const source = readMarketSource(row.metadata);
  if (source) return !deepEqual(words, source.baseline);
  const stem = (row.slug ?? "").split("/").pop()!;
  return (
    rowHash({
      body: row.body ?? "",
      teachesTools: row.teachesTools ?? [],
      skillGroup: row.skillGroup,
      alwaysOn: row.alwaysOn,
      description: row.description ?? "",
    }) !== row.metadata?.contentHash ||
    row.name !== extractTitle(row.body ?? "", stem)
  );
}

/** The words Synap last wrote on it, when the pod still has them. */
async function wordsSynapWrote(
  row: SystemRow,
  shipped: SeedProjection
): Promise<Record<string, unknown>> {
  if (row.metadata?.contentHash === shipped.metadata.contentHash)
    return wordsOf(shipped);
  const kept = await db
    .select({
      name: skillVersions.name,
      description: skillVersions.description,
      body: skillVersions.body,
    })
    .from(skillVersions)
    .where(
      and(
        eq(skillVersions.skillId, row.id),
        drizzleSql`${skillVersions.metadata} ->> 'contentHash' = ${String(row.metadata?.contentHash)}`
      )
    )
    .orderBy(asc(skillVersions.revision));
  // An edit keeps the hash of the text it replaced, and the history may start
  // after one: only words that hash to it are Synap's, under the name their
  // own first heading gives (the hash leaves the name out). Else nobody knows them,
  // and the person's own are never taken for Synap's.
  const { teachesTools, skillGroup, alwaysOn } = row;
  const stem = (row.slug ?? "").split("/").pop()!;
  return (
    kept.find(
      (v) =>
        v.name === extractTitle(v.body ?? "", stem) &&
        rowHash({
          body: v.body ?? "",
          teachesTools: teachesTools ?? [],
          skillGroup,
          alwaysOn,
          description: v.description ?? "",
        }) === row.metadata?.contentHash
    ) ?? {}
  );
}

/** Leave their words, link it to what Synap ships, refresh the rest. */
async function keepEdited(
  row: SystemRow,
  shipped: SeedProjection
): Promise<void> {
  const { teachesTools, skillGroup, alwaysOn } = shipped;
  // `null`: they stopped its updates. It is not linked again.
  const linked = MARKET_SOURCE_KEY in (row.metadata ?? {});
  if (
    linked &&
    deepEqual(
      [teachesTools, skillGroup, alwaysOn],
      [row.teachesTools ?? [], row.skillGroup, row.alwaysOn]
    )
  )
    return;
  await db
    .update(skills)
    .set({
      teachesTools,
      skillGroup,
      alwaysOn,
      ...(linked
        ? {}
        : {
            metadata: stampMarketSource(
              row.metadata,
              buildMarketSource(await wordsSynapWrote(row, shipped), {
                packageSlug: shipped.slug,
                packageVersion: versionOf(row.metadata?.contentHash),
                installedAt: new Date().toISOString(),
              })
            ),
          }),
      updatedAt: new Date(),
    })
    .where(eq(skills.id, row.id));
}

/** What the software ships now for one of Synap's own skills: its "catalog". */
function readShipped(slug: string): ShippedSystemSkill | null {
  for (const pkg of loadSkillPackagesFromDisk() ?? [])
    for (const file of pkg.files) {
      const stem = file.path.replace(/\.md$/, "");
      if (systemSlug(pkg.slug, stem) !== slug) continue;
      const shipped = projectFile(pkg, stem, file.content, file.path);
      return {
        version: versionOf(shipped.metadata.contentHash)!,
        name: shipped.name,
        words: wordsOf(shipped),
      };
    }
  return null;
}

provideShippedSystemSkills(readShipped);

/**
 * Seed/heal the baseline instruction skills as pod-wide `skills` rows. Safe to call on
 * every boot. Non-fatal: any failure (or a pre-bootstrap pod, or no disk packages found —
 * e.g. running from a build output without the `skills/` tree) is logged and swallowed.
 */
export async function ensureSystemSkills(): Promise<void> {
  try {
    const packages = loadSkillPackagesFromDisk();
    if (!packages || packages.length === 0) {
      logger.debug(
        "No skill packages found on disk — skipping system-skill seed"
      );
      return;
    }

    const ownerUserId = await resolvePodOwnerUserId();
    if (!ownerUserId) {
      logger.info(
        "No pod owner yet (pre-bootstrap) — deferring system-skill seed to a later boot"
      );
      return;
    }

    // One batched read of every previously-seeded system row (namespace prefix), instead
    // of a query per file — mirrors the single convergence-guard read in ensure-synap-core.
    const existingRows = await db
      .select({
        id: skills.id,
        slug: skills.slug,
        name: skills.name,
        description: skills.description,
        body: skills.body,
        teachesTools: skills.teachesTools,
        skillGroup: skills.skillGroup,
        alwaysOn: skills.alwaysOn,
        metadata: skills.metadata,
      })
      .from(skills)
      .where(and(isNull(skills.workspaceId), like(skills.slug, "system/%")));
    const existingBySlug = new Map(
      existingRows.map((row) => [row.slug as string, row])
    );

    let seeded = 0;
    let healed = 0;
    let skipped = 0;

    let failed = 0;
    for (const pkg of packages) {
      for (const file of pkg.files) {
        try {
          const fileStem = file.path.replace(/\.md$/, "");
          const projection = projectFile(
            pkg,
            fileStem,
            file.content,
            file.path
          );
          const existing = existingBySlug.get(projection.slug);

          if (!existing) {
            await db.insert(skills).values({
              userId: ownerUserId,
              workspaceId: null,
              slug: projection.slug,
              kind: "instruction",
              scope: "pod",
              status: "active",
              approved: true,
              name: projection.name,
              description: projection.description,
              body: projection.body,
              teachesTools: projection.teachesTools,
              skillGroup: projection.skillGroup,
              alwaysOn: projection.alwaysOn,
              metadata: projection.metadata,
            });
            seeded++;
            continue;
          }

          const existingMeta = (existing.metadata ?? {}) as Record<
            string,
            unknown
          >;
          if (existingMeta.system !== true) {
            logger.warn(
              { slug: projection.slug },
              "Slug collision with a non-system skill — skipping (never overwriting user content)"
            );
            skipped++;
            continue;
          }
          if (editedByAPerson(existing)) {
            await keepEdited(existing, projection);
            continue;
          }
          if (
            existingMeta.contentHash === projection.metadata.contentHash &&
            !existingMeta[MARKET_SOURCE_KEY]
          ) {
            continue; // unchanged — no-op
          }

          await db
            .update(skills)
            .set({
              name: projection.name,
              description: projection.description,
              body: projection.body,
              teachesTools: projection.teachesTools,
              skillGroup: projection.skillGroup,
              alwaysOn: projection.alwaysOn,
              metadata: projection.metadata,
              updatedAt: new Date(),
            })
            .where(eq(skills.id, existing.id));
          healed++;
        } catch (err) {
          // One bad file (or a concurrent-boot unique-index race on insert)
          // must not abort the rest of the batch; the loser converges next boot.
          failed++;
          logger.warn(
            { pkg: pkg.slug, file: file.path, err },
            "System-skill seed failed for one file — continuing"
          );
        }
      }
    }

    if (seeded > 0 || healed > 0 || skipped > 0 || failed > 0) {
      logger.info(
        { seeded, healed, skipped, failed },
        "System skills seed converged"
      );
    } else {
      logger.debug("System skills already in sync — no-op");
    }
  } catch (err) {
    logger.warn({ err }, "Failed to seed system skills on startup (non-fatal)");
  }
}
