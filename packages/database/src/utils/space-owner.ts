/**
 * WHO OWNS A SPACE. `workspaces.owner_id` names one person, and they own it
 * with no seat row of their own: on a pod of one, the row may be missing. The
 * name counts while no seat contradicts it: nobody holds an owner's seat there,
 * or the person named does. When it does not count, the people who hold an
 * owner's seat own the space.
 *
 * Every door that lets a space's owner in, to read or to write, asks here.
 *
 * The writer half (`handOverNamedSpaces`): whoever loses the owner's seat stops
 * being named. Called by the member repository (every removal and demotion)
 * and by `removeFromPod` for the spaces that name the person without seating
 * them.
 */
import {
  and,
  asc,
  eq,
  inArray,
  ne,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { workspaceMembers, workspaces } from "../schema/workspaces.js";
import { users } from "../schema/users.js";
import { membershipHolderIds, personOfOwner } from "./owner-person.js";
import { newSpaceSeat, seatRoleWrite } from "./seat-role-write.js";

/**
 * A predicate over `workspaces`: the person it names still owns it. An agent's
 * seat says nothing about who owns a space. Aliased plain names, as in
 * `membershipHolderIds`: a relational query re-aliases the columns of a raw
 * fragment to its own table.
 */
export function namedOwnerStandsWhere(): SQL {
  return sql`(NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = ${workspaces.id} AND os.role = 'owner' AND ou.user_type <> 'agent') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = ${workspaces.id} AND ns.role = 'owner' AND ns.user_id = ${workspaces.ownerId}))`;
}

/**
 * The spaces `userId` owns by name, as a predicate over `workspaces`: the part
 * of a rule that already lets in who holds a seat. `userId` may be an outer
 * query's column (an audience read).
 */
export function ownsSpaceWhere(userId: string | AnyColumn): SQL {
  return and(eq(workspaces.ownerId, userId), namedOwnerStandsWhere())!;
}

/** {@link ownsSpaceWhere}, an agent standing for the persons it acts for. */
export function personOwnsSpaceWhere(userId: string | AnyColumn): SQL {
  return and(
    inArray(workspaces.ownerId, membershipHolderIds(userId)),
    namedOwnerStandsWhere()
  )!;
}

/**
 * The people named as owner of these spaces, while the name counts (a human's
 * seat: an agent's says nothing about who owns a space).
 */
export async function namedOwnersOf(
  database: any,
  workspaceIds: readonly string[]
): Promise<string[]> {
  if (workspaceIds.length === 0) return [];
  const rows = (await database
    .select({ ownerId: workspaces.ownerId, kind: users.userType })
    .from(workspaces)
    .innerJoin(users, sql`${users.id} = ${workspaces.ownerId}`)
    .where(
      and(inArray(workspaces.id, [...workspaceIds]), namedOwnerStandsWhere())
    )) as Array<{ ownerId: string; kind: string }>;
  return rows.filter((r) => r.kind === "human").map((r) => r.ownerId);
}

/** The space's named owner, while the name counts; else null. */
async function standingNamedOwner(
  database: any,
  workspaceId: string
): Promise<string | null> {
  const space = (await database.query.workspaces.findFirst({
    where: and(eq(workspaces.id, workspaceId), namedOwnerStandsWhere()),
    columns: { ownerId: true },
  })) as { ownerId: string } | undefined;
  return space?.ownerId ?? null;
}

/**
 * Is `userId` the person this space is named after, and does the name count?
 * Narrower than {@link ownsSpace}: a second owner never is.
 */
export async function isNamedOwner(
  database: any,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  return (await standingNamedOwner(database, workspaceId)) === userId;
}

/**
 * Does `userId` own this space? The person named while the name counts, else
 * whoever holds an owner's seat (never an agent). A failed read throws.
 */
export async function ownsSpace(
  database: any,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const named = await standingNamedOwner(database, workspaceId);
  if (named) return named === userId;
  const seated = await database.query.workspaces.findFirst({
    where: and(
      eq(workspaces.id, workspaceId),
      sql`EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = ${workspaces.id} AND os.role = 'owner' AND os.user_id = ${userId} AND ou.user_type <> 'agent')`
    ),
    columns: { id: true },
  });
  return seated !== undefined;
}

/** {@link ownsSpace}, an agent standing for the person it works for. */
export async function personOwnsSpace(
  database: any,
  workspaceId: string,
  principalId: string
): Promise<boolean> {
  if (await ownsSpace(database, workspaceId, principalId)) return true;
  const person = await personOfOwner(database, principalId);
  return (
    !!person &&
    person !== principalId &&
    (await ownsSpace(database, workspaceId, person))
  );
}

/**
 * Give a space's named owner their own owner's seat, while the name counts.
 * For a door that seats somebody else as an owner with nobody handing the
 * space over (the pod's owner in a space open to the pod): their seat alone
 * would end the name. A lower seat of theirs is raised, since they own the
 * space already. Nothing to do for a space named after no person.
 */
export async function seatNamedOwner(
  database: any,
  workspaceId: string
): Promise<void> {
  const named = await standingNamedOwner(database, workspaceId);
  if (!named || (await personOfOwner(database, named)) !== named) return;
  await database
    .insert(workspaceMembers)
    .values({ workspaceId, userId: named, ...newSpaceSeat("owner") })
    .onConflictDoUpdate({
      target: [workspaceMembers.workspaceId, workspaceMembers.userId],
      // The one seat-role writer: a raised seat drops a team role that no
      // longer fits it (`seatRoleWrite`).
      set: seatRoleWrite(workspaceMembers, "owner"),
    });
}

/** Anything that can run the queries — call it inside a transaction. */
type Executor = any;

/**
 * Hand every space that names `userId` its owner (or only `workspaceId`),
 * archived ones included (a restore must not bring them back), to another
 * PERSON seated as owner there: the one who joined first. A person owns; an
 * agent's seat, an older one too, is never named. A space with no other
 * person seated as owner keeps the name. Returns the spaces handed over.
 */
export async function handOverNamedSpaces(
  tx: Executor,
  args: { userId: string; workspaceId?: string }
): Promise<string[]> {
  const named = (await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerId, args.userId),
        args.workspaceId ? eq(workspaces.id, args.workspaceId) : undefined
      )
    )
    .for("update")) as Array<{ id: string }>;
  const handed: string[] = [];
  for (const { id } of named) {
    const [next] = (await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, id),
          eq(workspaceMembers.role, "owner"),
          ne(workspaceMembers.userId, args.userId),
          ne(users.userType, "agent")
        )
      )
      .orderBy(asc(workspaceMembers.joinedAt), asc(workspaceMembers.userId))
      .limit(1)) as Array<{ userId: string }>;
    if (!next) continue;
    await tx
      .update(workspaces)
      .set({ ownerId: next.userId })
      .where(eq(workspaces.id, id));
    handed.push(id);
  }
  return handed;
}
