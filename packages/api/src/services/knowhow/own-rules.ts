/**
 * WHICH STANDING RULES A PERSON WROTE, for a reader that takes only their own
 * (`synap_standing` with `author: "me"`): an agent acts on a rule as an order,
 * and an order somebody else wrote is not the person's.
 *
 * A rule is the person's own when its words, as they stand now, were written by
 * them or by an agent of theirs. Owning the row is not enough: whoever may
 * change a shared rule leaves it on the person's name. So the author is read
 * from the version that brought in the current words (`skill_versions`), not
 * from the last version: turning a rule off and on writes one too. A rule a
 * package brought is the package's words.
 *
 * Fails closed: no version, or an author nobody can place, is not theirs.
 */

import { alias } from "drizzle-orm/pg-core";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  isNull,
  skills,
  skillVersions,
  users,
} from "@synap/database";
import { isRuleSkill } from "@synap-core/types/skill-rule";
import { CAME_WITH_KEY } from "../capabilities/guides-left-off.js";
import { readRuleMetadata } from "../rules/index.js";

interface RuleRow {
  id: string;
  slug?: string | null;
  category?: string | null;
  userId?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** The rows of `rows` that are rules this person wrote, in the order given. */
export async function ownRulesOf<T extends RuleRow>(
  personUserId: string,
  rows: readonly T[]
): Promise<T[]> {
  const mine = rows.filter(
    (r) =>
      isRuleSkill(r) &&
      r.userId === personUserId &&
      !readRuleMetadata(r.metadata ?? null)?.seed &&
      !(r.metadata && CAME_WITH_KEY in r.metadata)
  );
  if (mine.length === 0) return [];

  const before = alias(skillVersions, "before");
  const sameWords = (v: typeof skillVersions | typeof before) =>
    drizzleSql`(${v.name}, ${v.description}, ${v.body}) is not distinct from (${skills.name}, ${skills.description}, ${skills.body})`;
  // Versions that carry today's words and follow one that did not: the newest
  // is where these words came in.
  const written = await db
    .select({
      skillId: skillVersions.skillId,
      authorId: skillVersions.authorId,
      authorsPersonId: users.createdByUserId,
    })
    .from(skillVersions)
    .innerJoin(skills, eq(skills.id, skillVersions.skillId))
    .leftJoin(
      before,
      and(
        eq(before.skillId, skillVersions.skillId),
        eq(before.revision, drizzleSql`${skillVersions.revision} - 1`),
        sameWords(before)
      )
    )
    .leftJoin(
      users,
      and(eq(users.id, skillVersions.authorId), eq(users.userType, "agent"))
    )
    .where(
      and(
        inArray(
          skillVersions.skillId,
          mine.map((r) => r.id)
        ),
        sameWords(skillVersions),
        isNull(before.id)
      )
    )
    .orderBy(desc(skillVersions.revision));

  const theirs = new Map<string, boolean>();
  for (const w of written) {
    if (theirs.has(w.skillId)) continue;
    theirs.set(
      w.skillId,
      w.authorId === personUserId || w.authorsPersonId === personUserId
    );
  }
  return mine.filter((r) => theirs.get(r.id) === true);
}
