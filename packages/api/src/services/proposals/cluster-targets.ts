/**
 * The target of each pending proposal, named and kinded for a cluster's title.
 *
 * An update, a scheduled playbook run or a skill edit stores NO name in its
 * payload (`{entityId, properties}`, `{playbookId, params}`), so the cluster
 * title read "Update", "Run Process", `Update Tool "github-ci"` for a rule. The
 * request's own page already resolves them (`proposals/display.ts`); this is
 * the cheap batch the cluster read needs: one read per kind for the page, each
 * floored by the viewer's read rule so a name the viewer cannot read is never
 * leaked into a title (the page is otherwise a name oracle).
 *
 * Names and kinds come from the ONE derivations the page uses: an entity's
 * title/preview and profile slug, a playbook's or a space's name, a skill through
 * `skillTitleName` / `skillObjectKind` (a rule is called by its ref and is
 * a "rule", never "Tool").
 */
import {
  and,
  db,
  entities,
  inArray,
  or,
  playbooks,
  propertyDefs,
  resolvePropertyLabel,
  skills,
  userVisibleWhere,
  workspaces,
} from "@synap/database";
import { skillObjectKind, skillTitleName } from "@synap-core/types/skill-rule";
import { AccessContext, scopedDb } from "../../access/index.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { isLikelyUUID } from "@synap-core/types/proposals";

export interface ClusterTarget {
  name: string | null;
  kind: string | null;
  /**
   * The pod's own label per property key a property-only entity update sets
   * (`propertyDefs`), only for keys with ONE explicit label: the title names a
   * property by it, or not at all (never a humanized raw key, English-only).
   */
  propertyLabels?: Record<string, string>;
}

interface TargetRow {
  id: string;
  proposalType: string;
  targetType: string;
  targetId: string;
  workspaceId?: string | null;
  data?: unknown;
}

/** The property keys an entity update's payload sets (`{properties}`), or []. */
function updatedPropertyKeys(row: TargetRow): string[] {
  if (row.targetType !== "entity") return [];
  const last = row.proposalType.slice(row.proposalType.lastIndexOf(".") + 1);
  if (last !== "update") return [];
  const envelope = row.data as { data?: unknown } | null | undefined;
  const payload =
    envelope && typeof envelope === "object" && envelope.data
      ? envelope.data
      : envelope;
  const props = (payload as { properties?: unknown } | null | undefined)
    ?.properties;
  return props && typeof props === "object" && !Array.isArray(props)
    ? Object.keys(props)
    : [];
}

/** A create has no target yet (its id is a minted placeholder). */
function isCreate(proposalType: string): boolean {
  const last = proposalType.slice(proposalType.lastIndexOf(".") + 1);
  return last === "create";
}

export async function readClusterTargets(
  rows: readonly TargetRow[],
  userId: string
): Promise<Map<string, ClusterTarget>> {
  const idsOf = (type: string): string[] => [
    ...new Set(
      rows
        .filter((r) => r.targetType === type && !isCreate(r.proposalType))
        .map((r) => r.targetId)
        .filter(isLikelyUUID)
    ),
  ];
  const entityIds = idsOf("entity");
  const playbookIds = idsOf("playbook");
  const skillIds = idsOf("skill");
  const spaceIds = idsOf("workspace");
  const access = scopedDb(AccessContext.operator({ userId }));
  const workspaceIds = [
    ...new Set(
      rows
        .map((r) => r.workspaceId)
        .filter(
          (id): id is string => typeof id === "string" && isLikelyUUID(id)
        )
    ),
  ];

  const propertyKeys = [...new Set(rows.flatMap(updatedPropertyKeys))].slice(
    0,
    200
  );

  const [entityRows, playbookRows, skillRows, defRows, spaceRows] =
    await Promise.all([
      entityIds.length
        ? db
            .select({
              id: entities.id,
              title: entities.title,
              preview: entities.preview,
              type: entities.type,
            })
            .from(entities)
            .where(
              and(inArray(entities.id, entityIds), access.predicate(entities))
            )
        : [],
      playbookIds.length
        ? db
            .select({ id: playbooks.id, name: playbooks.name })
            .from(playbooks)
            .where(
              and(
                inArray(playbooks.id, playbookIds),
                access.predicate(playbooks)
              )
            )
        : [],
      skillIds.length
        ? db
            .select({
              id: skills.id,
              name: skills.name,
              slug: skills.slug,
              kind: skills.kind,
              category: skills.category,
              metadata: skills.metadata,
            })
            .from(skills)
            .where(
              and(
                inArray(skills.id, skillIds),
                or(
                  visibleSkillsWhere(userId, undefined, {
                    includeExpired: true,
                  }),
                  ...workspaceIds.map((ws) =>
                    visibleSkillsWhere(userId, ws, { includeExpired: true })
                  )
                )
              )
            )
        : [],
      propertyKeys.length
        ? db
            .select({ slug: propertyDefs.slug, uiHints: propertyDefs.uiHints })
            .from(propertyDefs)
            .where(inArray(propertyDefs.slug, propertyKeys))
        : [],
      spaceIds.length
        ? db
            .select({ id: workspaces.id, name: workspaces.name })
            .from(workspaces)
            .where(
              and(
                inArray(workspaces.id, spaceIds),
                userVisibleWhere(workspaces.id, userId)
              )
            )
        : [],
    ]);

  // One explicit label per slug; defs that disagree (or carry none) name nothing.
  const labelsBySlug = new Map<string, Set<string>>();
  for (const def of defRows) {
    const label = resolvePropertyLabel(def);
    const set = labelsBySlug.get(def.slug) ?? new Set<string>();
    set.add(label === def.slug ? "" : label);
    labelsBySlug.set(def.slug, set);
  }
  const propertyLabel = (slug: string): string | undefined => {
    const set = labelsBySlug.get(slug);
    const only = set && set.size === 1 ? [...set][0] : undefined;
    return only || undefined;
  };

  const byTargetId = new Map<string, ClusterTarget>();
  for (const e of entityRows) {
    byTargetId.set(e.id, {
      name: e.title?.trim() || e.preview?.trim() || null,
      kind: e.type ?? null,
    });
  }
  for (const p of [...playbookRows, ...spaceRows]) {
    byTargetId.set(p.id, { name: p.name?.trim() || null, kind: null });
  }
  for (const s of skillRows) {
    byTargetId.set(s.id, {
      name: skillTitleName(s) ?? null,
      kind: skillObjectKind(s),
    });
  }
  const byProposalId = new Map<string, ClusterTarget>();
  for (const r of rows) {
    const found = byTargetId.get(r.targetId);
    if (!found) continue;
    const labels: Record<string, string> = {};
    for (const key of updatedPropertyKeys(r)) {
      const label = propertyLabel(key);
      if (label) labels[key] = label;
    }
    byProposalId.set(
      r.id,
      Object.keys(labels).length ? { ...found, propertyLabels: labels } : found
    );
  }
  return byProposalId;
}
