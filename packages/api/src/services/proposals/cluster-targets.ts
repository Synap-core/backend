/**
 * The target of each pending proposal, named and kinded for a cluster's title.
 *
 * An update, a scheduled playbook run or a skill edit stores NO name in its
 * payload (`{entityId, properties}`, `{playbookId, params}`), so the cluster
 * title read "Update", "Run Process", `Update Tool "github-ci"` for a rule. The
 * request's own page already resolves them (`proposals/display.ts`); this is
 * the cheap batch the cluster read needs: three reads for the whole page, each
 * floored by the viewer's read rule so a name the viewer cannot read is never
 * leaked into a title (the page is otherwise a name oracle).
 *
 * Names and kinds come from the ONE derivations the page uses: an entity's
 * title/preview and profile slug, a playbook's name, a skill through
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
  skills,
} from "@synap/database";
import { skillObjectKind, skillTitleName } from "@synap-core/types/skill-rule";
import { AccessContext, scopedDb } from "../../access/index.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { isLikelyUUID } from "@synap-core/types/proposals";

export interface ClusterTarget {
  name: string | null;
  kind: string | null;
}

interface TargetRow {
  id: string;
  proposalType: string;
  targetType: string;
  targetId: string;
  workspaceId?: string | null;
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
  const access = scopedDb(AccessContext.operator({ userId }));
  const workspaceIds = [
    ...new Set(rows.map((r) => r.workspaceId).filter(isLikelyUUID)),
  ];

  const [entityRows, playbookRows, skillRows] = await Promise.all([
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
            and(inArray(playbooks.id, playbookIds), access.predicate(playbooks))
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
                visibleSkillsWhere(userId, undefined, { includeExpired: true }),
                ...workspaceIds.map((ws) =>
                  visibleSkillsWhere(userId, ws, { includeExpired: true })
                )
              )
            )
          )
      : [],
  ]);

  const byTargetId = new Map<string, ClusterTarget>();
  for (const e of entityRows) {
    byTargetId.set(e.id, {
      name: e.title?.trim() || e.preview?.trim() || null,
      kind: e.type ?? null,
    });
  }
  for (const p of playbookRows) {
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
    if (found) byProposalId.set(r.id, found);
  }
  return byProposalId;
}
