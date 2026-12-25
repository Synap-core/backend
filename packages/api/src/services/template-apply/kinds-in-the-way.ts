/**
 * What stands in the way of an install over a kind/role conflict, for the
 * person who reads the check before it: the sentence (`kindConflictSays`), how
 * many records the type holds, and what names it (automations, playbooks,
 * views). A record of a role is stored as the kind under it, so an automation
 * that waits for new records of the type would stop: the person sees that list
 * before anything can be changed. Read-only.
 *
 * Names only what the reader may see; the rest is a number. A key that may not
 * read the pod's part of a package preview gets the sentence alone.
 */
import {
  and,
  automations,
  db,
  drizzleSql,
  entities,
  eq,
  getRequestGrant,
  inArray,
  isNull,
  playbooks,
  profiles,
  views,
} from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { packagePreflightReadable } from "../../access/grant-door-fence.js";
import { kindConflictSays } from "./kind-conflict-says.js";

type KindConflict = Parameters<typeof kindConflictSays>[0];

/** Names listed per sort of thing; the rest is a number. */
const NAMED_MAX = 10;

// A function, not a constant: a test that mocks the database barrel reads it at
// import otherwise.
const listeners = () =>
  [
    { one: "automation", many: "automations", table: automations },
    { one: "playbook", many: "playbooks", table: playbooks },
    { one: "view", many: "views", table: views },
  ] as const;

/** One text per conflict, in the report's order. */
export async function kindsInTheWaySay(
  conflicts: readonly KindConflict[],
  userId: string
): Promise<string[]> {
  if (!packagePreflightReadable(getRequestGrant()))
    return conflicts.map((c) => kindConflictSays(c));
  return Promise.all(
    conflicts.map(async (conflict) => {
      const says = kindConflictSays(conflict);
      // Only a type that would become a role moves records and stops things.
      if (
        conflict.retired ||
        conflict.existingKind !== "kind" ||
        conflict.declaredKind !== "role"
      )
        return says;
      return `${says} ${await whatItHolds(conflict.slug, userId)}`;
    })
  );
}

async function whatItHolds(slug: string, userId: string): Promise<string> {
  const rows = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(
      and(
        eq(profiles.slug, slug),
        eq(profiles.profileKind, "kind"),
        eq(profiles.isActive, true)
      )
    );
  const ids = rows.map((r) => r.id);
  const [held] = ids.length
    ? await db
        .select({ n: drizzleSql<number>`count(*)::int` })
        .from(entities)
        .where(
          and(inArray(entities.profileId, ids), isNull(entities.deletedAt))
        )
    : [{ n: 0 }];
  const records = held?.n ?? 0;

  // The type's id anywhere in the row, or its slug as a quoted value (also
  // inside a text that holds JSON): prose that says the word does not count.
  const quoted = slug.replace(/[^\w-]/g, "\\$&");
  const pattern = [`["']${quoted}\\\\?["']`, ...ids].join("|");
  const reader = scopedDb(AccessContext.operator({ userId }));
  const parts: string[] = [];
  let unseen = 0;
  for (const { one, many, table } of listeners()) {
    const found = await db
      .select({ id: table.id })
      .from(table)
      .where(drizzleSql`to_jsonb(${table})::text ~ ${pattern}`);
    if (found.length === 0) continue;
    const seen = await reader.findMany<{ id: string; name: string }>(table, {
      where: inArray(
        table.id,
        found.map((f) => f.id)
      ),
      columns: { id: true, name: true },
    });
    unseen += found.length - seen.length;
    if (seen.length === 0) continue;
    const names = seen
      .map((s) => `"${s.name}"`)
      .sort()
      .slice(0, NAMED_MAX);
    const more = seen.length - names.length;
    parts.push(
      `${seen.length === 1 ? one : many} ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`
    );
  }
  if (unseen > 0) parts.push(`${unseen} more that you cannot see`);
  return (
    `The type holds ${records} ${records === 1 ? "record" : "records"}. ` +
    (parts.length > 0
      ? `These name it, and one that waits for new "${slug}" records would stop if it became a role: ${parts.join("; ")}.`
      : "No automation, playbook or view names it.")
  );
}
