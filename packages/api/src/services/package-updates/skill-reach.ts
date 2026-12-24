/**
 * A skill the catalog's version lets more people or agents use. An update never
 * widens that by itself (`skillScopeAfterApply`, `skillAgentTypesToApply`): it
 * is said, one unticked line each, and only a person's own tick writes it.
 *
 *   readSkillReach   what the update of these capabilities leaves narrow. The
 *                    page's boxes, the approval card's lines and the write all
 *                    come from it.
 *   widenSkills      writes the ticked ones. "In every space" opens the skill
 *                    with what it needs to run (`openSkillEverywhere`).
 *   assertWidenable  the same, asked before an update writes anything.
 */
import {
  and,
  capabilities,
  db,
  eq,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  or,
  skills,
} from "@synap/database";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

import {
  assertSkillsCanOpen,
  openSkillEverywhere,
} from "../capabilities/open-skill-everywhere.js";
import {
  agentTypesWidened,
  skillScopeAfterApply,
  type DefinitionSkillRow,
} from "../capabilities/capability-drift.js";

type SkillScope = NonNullable<(typeof skills.$inferSelect)["scope"]>;

export interface SkillReach {
  /** Its tick box: the skill and what it would become. */
  id: string;
  skillId: string;
  label: string;
  set: { scope: SkillScope } | { agentTypes: string[] | null };
}

export const skillReachChoice = (r: SkillReach): PackageUpdateItemChoice => ({
  id: r.id,
  label: r.label,
  suggested: false,
  note: "Today fewer can use it: tick it only if you want this",
});

/** What one capability's definition would let more people or agents do. Pure. */
export function skillReachOf(
  live: ReadonlyArray<{
    id: string;
    name: string;
    scope: string | null;
    agentTypes: string[] | null;
  }>,
  declared: readonly DefinitionSkillRow[]
): SkillReach[] {
  return live.flatMap((skill) => {
    const def = declared.find((d) => d.name === skill.name);
    if (!def) return [];
    const out: SkillReach[] = [];
    if (def.scope && skillScopeAfterApply(def.scope, skill.scope) !== def.scope)
      out.push({
        id: `reach:${skill.id}:scope:${def.scope}`,
        skillId: skill.id,
        label:
          def.scope === "pod"
            ? `Skill "${skill.name}" can be used in every space, and its capability's tools with it`
            : `Skill "${skill.name}" can be used by everyone in its space`,
        set: { scope: def.scope as SkillScope },
      });
    if (agentTypesWidened(def.agentTypes, skill.agentTypes)) {
      const types = def.agentTypes ?? [];
      out.push({
        id: `reach:${skill.id}:agents:${[...types].sort().join(",")}`,
        skillId: skill.id,
        label: types.length
          ? `Skill "${skill.name}" can be used by more agents: ${types.join(", ")}`
          : `Skill "${skill.name}" can be used by every agent`,
        set: { agentTypes: types.length ? types : null },
      });
    }
    return out;
  });
}

interface CapabilityRef {
  slug: string;
  /** Its definition, when the caller holds it; else the catalog's is read. */
  definition?: Record<string, unknown>;
  containerIds: readonly string[];
}

async function catalogDefinition(slug: string) {
  // The install doors import the template apply, which imports this module.
  const { lookupCatalogEntry, resolveCatalogDefinition } =
    await import("../capabilities/marketplace-install.js");
  return resolveCatalogDefinition(
    "capability",
    slug,
    await lookupCatalogEntry("capability", slug)
  );
}

/** Throws when the catalog cannot be read: never "nothing" for a failed read. */
export async function readSkillReach(
  refs: readonly CapabilityRef[]
): Promise<SkillReach[]> {
  const out: SkillReach[] = [];
  for (const ref of refs) {
    if (ref.containerIds.length === 0) continue;
    // Two reads: a link keeps its ids as text, a skill's is a uuid.
    const edges = await db
      .select({ id: links.fromId })
      .from(links)
      .where(
        and(
          eq(links.fromType, "skill"),
          eq(links.toType, "capability"),
          eq(links.linkType, "member_of"),
          inArray(links.toId, [...ref.containerIds]),
          liveLinkWhere()
        )
      );
    if (edges.length === 0) continue;
    const members = await db
      .select({
        id: skills.id,
        name: skills.name,
        scope: skills.scope,
        agentTypes: skills.agentTypes,
      })
      .from(skills)
      .where(
        inArray(
          skills.id,
          edges.map((e) => e.id)
        )
      );
    // One everybody can use already has nothing to widen: no catalog read.
    const narrow = members.filter(
      (s) => (s.scope ?? "pod") !== "pod" || !!s.agentTypes?.length
    );
    if (narrow.length === 0) continue;
    const definition = ref.definition ?? (await catalogDefinition(ref.slug));
    if (!definition)
      throw new Error(`The catalog has no definition of "${ref.slug}" now`);
    const def = (definition.capability ?? definition) as {
      skills?: DefinitionSkillRow[];
    };
    out.push(...skillReachOf(narrow, def.skills ?? []));
  }
  return out;
}

/** The same, for the capabilities a space's template sets up. */
export async function readTemplateSkillReach(
  workspaceId: string,
  declared: readonly unknown[] | undefined
): Promise<SkillReach[]> {
  const items = (declared ?? []).flatMap((c) => {
    const cap = (c ?? {}) as {
      templateKey?: unknown;
      definition?: Record<string, unknown>;
    };
    const slug = cap.templateKey ?? cap.definition?.key;
    return typeof slug === "string" && slug
      ? [{ slug, definition: cap.definition }]
      : [];
  });
  if (items.length === 0) return [];
  const rows = await db
    .select({ id: capabilities.id, key: capabilities.templateKey })
    .from(capabilities)
    .where(
      and(
        inArray(
          capabilities.templateKey,
          items.map((i) => i.slug)
        ),
        or(
          isNull(capabilities.workspaceId),
          eq(capabilities.workspaceId, workspaceId)
        )
      )
    );
  return readSkillReach(
    items.map((i) => ({
      ...i,
      containerIds: rows.filter((r) => r.key === i.slug).map((r) => r.id),
    }))
  );
}

const opensEverywhere = (r: SkillReach) =>
  "scope" in r.set && r.set.scope === "pod";

/** Throws when the ticked lines could not all be written, naming why. */
export async function assertWidenable(
  userId: string,
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  await assertSkillsCanOpen({
    skillIds: reach
      .filter((r) => ticked.has(r.id) && opensEverywhere(r))
      .map((r) => r.skillId),
    userId,
  });
}

/** `userId`: the person who ticked them. */
export async function widenSkills(
  userId: string,
  reach: readonly SkillReach[],
  ticked: ReadonlySet<string>
): Promise<void> {
  for (const r of reach)
    if (!ticked.has(r.id)) continue;
    else if (opensEverywhere(r))
      await openSkillEverywhere({ skillId: r.skillId, userId });
    else
      await db
        .update(skills)
        .set({ ...r.set, updatedAt: new Date() })
        .where(eq(skills.id, r.skillId));
}
