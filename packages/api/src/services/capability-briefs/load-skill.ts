/**
 * loadSkill (AI Teaching Substrate Wave 2b) — the L2 tier behind the MCP
 * `synap_load_skill` tool. Composed briefs (`compose-capability-brief.ts`) are
 * the L1/proactive layer (summary + pointer); this is what the pointer
 * resolves to — the full seeded skill body, fetched on demand.
 *
 * `ref` accepts:
 *   - `"catalog"` — the L1 catalog: one `slug — description` line per system
 *     skill, grouped by `skillGroup`.
 *   - `"event-catalog"` (or `"event-catalog/<type prefix>"`) — the fact
 *     catalog, built from the code (`event-catalog-read.ts`), not a stored row.
 *   - a full `system/<package>/<stem>` slug, a bare stem (`document-embeds`),
 *     or any other instruction skill's own slug.
 *
 * VISIBILITY is the ONE skill predicate, `visibleSkillsWhere` — the same lens
 * as `GET /api/hub/agent-skills` and `skills.list`: pod skills, the caller's
 * own user skills, and the selected workspace's skills when the caller can see
 * that workspace. Rule expiry is ENFORCED (no `includeExpired`) — this door
 * feeds an agent's context.
 */

import { and, asc, eq, inArray, or } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { db, drizzleSql, skills, skillVersions } from "@synap/database";
import { escapeLike } from "../../utils/term-match.js";
import { openLink } from "../../utils/deep-links.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import {
  EVENT_CATALOG_REF,
  eventCatalogPrefix,
  renderEventCatalog,
} from "./event-catalog-read.js";

const logger = createLogger({ module: "capability-briefs/load-skill" });

export interface SkillLensOptions {
  /** Include this workspace's skills (membership is checked by the predicate). */
  workspaceId?: string;
}

/**
 * Every servable gate, in one place, so the catalog never advertises a skill
 * the resolver would then refuse to hand over. Exported for the know-how
 * reach read (`services/knowhow/agent-reach.ts`): what an agent that connects
 * from outside can load is THIS predicate, never a copy of it.
 */
export function servableSkillsWhere(
  userId: string,
  options?: SkillLensOptions
) {
  return and(
    visibleSkillsWhere(userId, options?.workspaceId),
    eq(skills.kind, "instruction"),
    eq(skills.status, "active"),
    eq(skills.approved, true)
  );
}

/**
 * @param userId Caller — the lens is theirs. A catalog that hides skills the
 *   caller may use makes them unfindable in practice: an agent that cannot see
 *   a skill never thinks to load it.
 */
export async function loadSkillCatalog(
  userId: string,
  options?: SkillLensOptions
): Promise<string> {
  const rows = await db
    .select({
      slug: skills.slug,
      description: skills.description,
      skillGroup: skills.skillGroup,
      userId: skills.userId,
      scope: skills.scope,
    })
    .from(skills)
    .where(servableSkillsWhere(userId, options));

  const byGroup = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.slug) continue; // unreachable by ref → never advertise it
    const isSystem = r.slug.startsWith("system/");
    const group = isSystem
      ? (r.skillGroup ?? "core")
      : r.scope === "workspace"
        ? "workspace"
        : r.userId === userId
          ? "yours"
          : "shared";
    const line = `${r.slug} — ${r.description ?? r.slug}`;
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group)!.push(line);
  }

  // Not a stored skill: the fact catalog, read from the code.
  if (!byGroup.has("events")) byGroup.set("events", []);
  byGroup
    .get("events")!
    .push(
      `${EVENT_CATALOG_REF} — every event type the pod emits or logs: subject, payload keys, filter keys, whether it fires reactions and whether a Wait may key on it (narrow with ${EVENT_CATALOG_REF}/<type prefix>)`
    );

  const groups = [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  return groups
    .map(([group, lines]) => `## ${group}\n${lines.sort().join("\n")}`)
    .join("\n\n");
}

/** The stored skill row a load served (C1): what a context receipt records. */
export type ServedSkillVersion = {
  skillId: string;
  versionId: string | null;
  revision: number;
};

export async function resolveSkillContent(
  ref: string,
  userId: string,
  options?: SkillLensOptions
): Promise<string> {
  // No version read: the text path (MCP `load_skill`) never needed it.
  return (await serveSkill(ref, userId, options, false)).content;
}

/**
 * `resolveSkillContent` plus the version of the row it served. `served` is null
 * when the text is not a stored skill's body (the catalog, the event catalog, a
 * miss). `versionId` is null if the version row is missing (a pod before 0554
 * ran) or could not be read, never a guess: that read never costs the body.
 */
export async function resolveSkillContentWithVersion(
  ref: string,
  userId: string,
  options?: SkillLensOptions
): Promise<{ content: string; served: ServedSkillVersion | null }> {
  return serveSkill(ref, userId, options, true);
}

async function serveSkill(
  ref: string,
  userId: string,
  options: SkillLensOptions | undefined,
  withVersion: boolean
): Promise<{ content: string; served: ServedSkillVersion | null }> {
  if (ref === "catalog") {
    return { content: await loadSkillCatalog(userId, options), served: null };
  }
  const eventPrefix = eventCatalogPrefix(ref);
  if (eventPrefix !== null) {
    return { content: renderEventCatalog(eventPrefix), served: null };
  }

  // Seeded slugs have no extension (`ensureSystemSkills` strips it), but the
  // always-on session instructions spliced from `skills/synap/reflexes.md` refer
  // to siblings BY FILENAME — "Full detail: `escalation-ladder.md`", "see
  // `writes.md`", "`inline-patterns.md`". Without this strip those pointers
  // resolve to nothing and the agent burns a turn on "No skill found matching…"
  // — a dangling pointer in ambient instructions is worse than no pointer.
  const stem = ref.replace(/\.md$/i, "");
  const candidates = stem.startsWith("system/")
    ? [stem]
    : [stem, `system/${stem}`];

  // `ref` is agent input: `%`/`_` are literal, so "%" cannot load an arbitrary
  // visible skill through the suffix match.
  const suffix = `%/${escapeLike(stem)}`;
  const [row] = await db
    .select({
      id: skills.id,
      revision: skills.revision,
      slug: skills.slug,
      body: skills.body,
      name: skills.name,
    })
    .from(skills)
    .where(
      and(
        servableSkillsWhere(userId, options),
        or(
          inArray(skills.slug, candidates),
          drizzleSql`${skills.slug} LIKE ${suffix} ESCAPE '\\'`
        )
      )
    )
    // Seeded text first: a `system/*` match outranks everything, so a pod skill
    // named after a system stem ("writes") can never shadow the pointers every
    // session's instructions carry. Then the exact slug, then other suffix
    // matches by slug, id.
    .orderBy(
      drizzleSql`CASE WHEN ${skills.slug} LIKE 'system/%' THEN 0 WHEN ${skills.slug} = ${stem} THEN 1 ELSE 2 END`,
      asc(skills.slug),
      asc(skills.id)
    )
    .limit(1);

  if (!row || !row.body) {
    // A skill the caller CAN see but nobody has approved yet is not "missing":
    // reading it as missing sent agents guessing ("private to its author").
    // Same lens (`visibleSkillsWhere`), so a skill the caller cannot see still
    // reads as not found — only the approval state of a visible one surfaces.
    const [pending] = await db
      .select({ id: skills.id, name: skills.name })
      .from(skills)
      .where(
        and(
          visibleSkillsWhere(userId, options?.workspaceId),
          eq(skills.kind, "instruction"),
          eq(skills.status, "active"),
          eq(skills.approved, false),
          or(
            inArray(skills.slug, candidates),
            drizzleSql`${skills.slug} LIKE ${suffix} ESCAPE '\\'`
          )
        )
      )
      .orderBy(asc(skills.slug), asc(skills.id))
      .limit(1);
    if (pending) {
      return {
        content: `Skill "${ref}" (${pending.name}) exists but awaits the owner's approval — it loads once they approve it: ${openLink(pending.id)}`,
        served: null,
      };
    }
    return {
      content: `No skill found matching "${ref}". Call synap_load_skill("catalog") to see what's available.`,
      served: null,
    };
  }
  if (!withVersion) {
    return {
      content: row.body,
      served: { skillId: row.id, versionId: null, revision: row.revision },
    };
  }
  const [version] = await db
    .select({ id: skillVersions.id })
    .from(skillVersions)
    .where(
      and(
        eq(skillVersions.skillId, row.id),
        eq(skillVersions.revision, row.revision)
      )
    )
    .limit(1)
    .catch((err: unknown) => {
      logger.warn({ err, skillId: row.id }, "skill version read failed");
      return [];
    });
  return {
    content: row.body,
    served: {
      skillId: row.id,
      versionId: version?.id ?? null,
      revision: row.revision,
    },
  };
}
