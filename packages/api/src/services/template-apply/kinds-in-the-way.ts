/**
 * What stands in the way of an install over a kind/role conflict, for the
 * person who reads the check before it: the sentence (`kindConflictSays`), how
 * many records the type holds, and what names it (automations, playbooks,
 * views). A record of a role is stored as the kind under it, so an automation
 * that waits for new records of the type would stop: the person sees that list
 * before anything can be changed. Read-only.
 *
 * It speaks of the ONE type in the way: a space or a person can hold another
 * type of the same slug, with its own records and automations.
 *
 * Names only what the reader may see; the rest is a number. A key that may not
 * read the pod's part of a package preview gets the sentence alone.
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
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
  ne,
  notInArray,
  or,
  playbooks,
  ProfileRepository,
  profiles,
  ProfileScope,
  resolveProfileForApply,
  views,
} from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { packagePreflightReadable } from "../../access/grant-door-fence.js";
import { kindConflictSays } from "./kind-conflict-says.js";

const logger = createLogger({ module: "kinds-in-the-way" });

type KindConflict = Parameters<typeof kindConflictSays>[0];

/** Names listed per sort of thing; the rest is a number. */
const NAMED_MAX = 10;

// A function, not a constant: a test that mocks the database barrel reads it at
// import otherwise. An archived automation or playbook is gone for good and
// never runs, so it is not one that would stop.
const listeners = () => [
  {
    one: "automation",
    many: "automations",
    table: automations,
    owner: automations.createdBy,
    live: ne(automations.status, "archived"),
  },
  {
    one: "playbook",
    many: "playbooks",
    table: playbooks,
    owner: playbooks.createdBy,
    live: ne(playbooks.status, "archived"),
  },
  {
    one: "view",
    many: "views",
    table: views,
    owner: views.userId,
    live: undefined,
  },
];

type Listener = ReturnType<typeof listeners>[number];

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
      try {
        return `${says} ${await whatItHolds(conflict.slug, userId)}`;
      } catch (err) {
        // The refusal stands without it, and never reads as "nothing".
        logger.warn({ err, slug: conflict.slug }, "Could not read the type");
        return `${says} What the type holds could not be read.`;
      }
    })
  );
}

/**
 * The type in the way: the row the preflight's own resolver stops at, asked the
 * same way (`preflightWorkspaceFromDefinition`: a space that does not exist yet).
 */
async function typeInTheWay(slug: string, userId: string) {
  const { conflictProfileId } = await resolveProfileForApply(
    new ProfileRepository(db),
    {
      slug,
      declaredScope: "workspace",
      declaredKind: "role",
      workspaceId: randomUUID(),
      actorUserId: userId,
      dryRun: true,
    }
  );
  const rows = await db.select().from(profiles).where(eq(profiles.slug, slug));
  const type = rows.find((r) => r.id === conflictProfileId);
  if (!type) throw new Error(`No type "${slug}" stands in the way any more`);
  return { type, others: rows.filter((r) => r !== type && r.isActive) };
}

async function whatItHolds(slug: string, userId: string): Promise<string> {
  const { type, others } = await typeInTheWay(slug, userId);
  const [held] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(entities)
    .where(and(eq(entities.profileId, type.id), isNull(entities.deletedAt)));
  const records = held?.n ?? 0;

  // Spaces where the slug means another type of their own.
  const ownElsewhere = others.flatMap((o) =>
    o.scope === ProfileScope.WORKSPACE && o.workspaceId ? [o.workspaceId] : []
  );
  /** Rows where the bare slug means the type in the way. */
  const meansIt = (table: Listener["table"], owner: Listener["owner"]) =>
    type.scope === ProfileScope.WORKSPACE
      ? drizzleSql`${table.workspaceId} = ${type.workspaceId}`
      : type.scope === ProfileScope.USER
        ? drizzleSql`${owner} = ${type.userId}`
        : ownElsewhere.length > 0
          ? or(
              isNull(table.workspaceId),
              notInArray(table.workspaceId, ownElsewhere)
            )
          : undefined;

  // The type's id anywhere in the row, or its slug as a quoted value (also
  // inside a text that holds JSON): prose that says the word does not count.
  const quoted = `["']${slug.replace(/[^\w-]/g, "\\$&")}\\\\?["']`;
  const reader = scopedDb(AccessContext.operator({ userId }));
  const parts: string[] = [];
  let unseen = 0;
  for (const { one, many, table, owner, live } of listeners()) {
    const row = drizzleSql`to_jsonb(${table})::text`;
    const found = await db
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          live,
          or(
            drizzleSql`strpos(${row}, ${type.id}) > 0`,
            and(drizzleSql`${row} ~ ${quoted}`, meansIt(table, owner))
          )
        )
      );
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
