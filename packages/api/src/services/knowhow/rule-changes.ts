/**
 * WHEN A STANDING RULE LAST CHANGED, for the change feed's `rules_changed`
 * (K2 W5, design k2 §2 C "Freshness"): a connected agent that hears it reads
 * `synap_standing` again.
 *
 * Read from `skill_versions`, never emitted by a door: the database writes one
 * row per content change of a skill or rule (`skills_write_version`, 0554), so
 * no write path (rule door, governed edit, approval, revert, re-seed) can
 * forget it. A change counts when the rule is in force after it or was before
 * it (the turn's own read filter, {@link TURN_SKILLS_READ}): so creating,
 * approving, editing, archiving and demoting count, a draft's edits do not.
 *
 * Visibility is the person's own rules lens (`visibleSkillsWhere`): another
 * person's rule, or one of another space, is not news. The caller gets an id
 * and a time, never words.
 *
 * NOT seen: a hard delete (its versions go with the row).
 */

import { alias } from "drizzle-orm/pg-core";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  or,
  skills,
  skillVersions,
} from "@synap/database";
import { isRuleSkill } from "@synap-core/types/skill-rule";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { TURN_SKILLS_READ } from "./agent-reach.js";

/** Candidate versions looked at per read, newest first. */
const CANDIDATES = 50;

export async function readLatestRuleChange(input: {
  personUserId: string;
  /** The space the work is in; null: pod and personal rules only. */
  workspaceId: string | null;
  /** Exclusive millisecond ISO cursor. */
  after: string;
}): Promise<{ versionId: string; at: string } | null> {
  const before = alias(skillVersions, "before");
  // Millisecond ISO, truncated before the comparison: the feed's cursor axis.
  const at = drizzleSql<string>`to_char(date_trunc('milliseconds', ${skillVersions.createdAt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const rows = await db
    .select({
      versionId: skillVersions.id,
      at,
      slug: skills.slug,
      category: skillVersions.category,
      metadata: skillVersions.metadata,
      status: skillVersions.status,
      approved: skillVersions.approved,
      wasCategory: before.category,
      wasMetadata: before.metadata,
      wasStatus: before.status,
      wasApproved: before.approved,
    })
    .from(skillVersions)
    .innerJoin(skills, eq(skills.id, skillVersions.skillId))
    .leftJoin(
      before,
      and(
        eq(before.skillId, skillVersions.skillId),
        eq(before.revision, drizzleSql`${skillVersions.revision} - 1`)
      )
    )
    .where(
      and(
        drizzleSql`${at} > ${input.after}`,
        // A rule's marks, loosely: `isRuleSkill` below is the verdict.
        or(
          eq(skillVersions.category, "rule"),
          eq(before.category, "rule"),
          drizzleSql`${skillVersions.metadata} -> 'rule' is not null`,
          drizzleSql`${before.metadata} -> 'rule' is not null`,
          drizzleSql`${skills.slug} like 'rules/%'`
        ),
        // An expired rule that is edited is still news: it may be renewed.
        visibleSkillsWhere(input.personUserId, input.workspaceId ?? undefined, {
          includeExpired: true,
        })
      )
    )
    .orderBy(desc(skillVersions.createdAt), desc(skillVersions.id))
    .limit(CANDIDATES);

  const inForce = (v: {
    slug: string | null;
    category: string | null;
    metadata: Record<string, unknown> | null;
    status: string | null;
    approved: boolean | null;
  }) =>
    v.status === TURN_SKILLS_READ.status &&
    v.approved === TURN_SKILLS_READ.approved &&
    isRuleSkill(v);

  const change = rows.find(
    (r) =>
      inForce(r) ||
      inForce({
        slug: r.slug,
        category: r.wasCategory,
        metadata: r.wasMetadata,
        status: r.wasStatus,
        approved: r.wasApproved,
      })
  );
  return change ? { versionId: change.versionId, at: change.at } : null;
}
