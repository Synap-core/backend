/**
 * THE PEOPLE WHO JOINED BEFORE ROLES EXISTED, and the one answer that settles
 * each: take part (Member) or only read (Viewer). A viewer's seat in a space or
 * on a project, or an open invite for one, that nobody chose
 * (`isUnchosenViewer`, `@synap/database`).
 *
 * WHO ANSWERS: an owner, never an admin. The pod's owner for everybody; a
 * space's owner for their space (its projects with it). A person is ONE entry,
 * whatever they hold, and one answer covers all of it in the answerer's reach.
 *
 * THE ANSWER writes the role on the seat, through the one seat writer
 * (`GrantRoleRepository.assignToSeat`), and on the invite. From then on nothing
 * is special about them. A role somebody gives at that same moment stays.
 *
 * THE POD SEAT answers wherever a person has no nearer one, in a space open to
 * the pod too. "Only read" from the pod's owner is written there as well for
 * somebody who then only views everywhere they sit; a person who does more in
 * another place keeps it, and so does one a space's owner answered for (their
 * answer reaches their space).
 */
import {
  and,
  db,
  eq,
  gt,
  GrantRoleRepository,
  inArray,
  isNull,
  isUnchosenViewer,
  not,
  exists,
  isNotNull,
  ownsSpace,
  podAdmins,
  renewPersonGrants,
} from "@synap/database";
import {
  invites,
  podMembers,
  projectMembers,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { UNCHOSEN_VIEWERS } from "@synap-core/types/grants";
import { TRPCError } from "@trpc/server";
import { placesOpenTo } from "../../access/open-places.js";
import { auditLog } from "../../utils/audit-log.js";

/** The two answers, as the rows they give. */
export const ROLE_ANSWER_KEYS = ["member", "viewer"] as const;
export type RoleToGive = (typeof ROLE_ANSWER_KEYS)[number];

type Conn = Pick<typeof db, "select" | "query">;

/** One seat or invite, with whose it is and the space that answers for it. */
type Held = {
  /** The person: their account, or the address an invite was sent to. */
  person: string;
  name: string | null;
  email: string | null;
  /** Null: no space's owner answers, only the pod's. */
  spaceId: string | null;
  /** Where, in words: the space, the project; null for the whole pod. */
  place: string | null;
} & (
  | { kind: "space"; userId: string; workspaceId: string }
  | { kind: "project"; userId: string; projectId: string }
  | { kind: "invite"; inviteId: string }
);

/** Everything nobody chose, on the whole pod. */
async function readAll(conn: Conn): Promise<Held[]> {
  // Nobody is asked: the start gives them their role (`UNCHOSEN_VIEWERS`).
  if (UNCHOSEN_VIEWERS.until === "members") return [];
  // A person removed from the pod is not asked about; nor is a seat in the Pod
  // Admin space, which says who administers the pod.
  const isHere = not(
    exists(
      conn
        .select({ id: podMembers.userId })
        .from(podMembers)
        .where(
          and(eq(podMembers.userId, users.id), isNotNull(podMembers.removedAt))
        )
    )
  );
  const { spaceId: adminSpace } = await podAdmins(conn);
  const [spaces, onProjects, open] = await Promise.all([
    conn
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
        workspaceId: workspaceMembers.workspaceId,
        place: workspaces.name,
        name: users.name,
        email: users.email,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.role, "viewer"),
          isNull(workspaceMembers.teamRoleId),
          eq(users.userType, "human"),
          isHere,
          isNull(workspaces.archivedAt),
          adminSpace ? not(eq(workspaces.id, adminSpace)) : undefined
        )
      ),
    conn
      .select({
        userId: projectMembers.userId,
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
        projectId: projectMembers.projectId,
        spaceId: projects.workspaceId,
        place: projects.name,
        name: users.name,
        email: users.email,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          eq(projectMembers.role, "viewer"),
          isNull(projectMembers.teamRoleId),
          eq(users.userType, "human"),
          isHere
        )
      ),
    conn
      .select({
        inviteId: invites.id,
        role: invites.role,
        teamRoleId: invites.teamRoleId,
        email: invites.email,
        spaceId: invites.workspaceId,
        place: workspaces.name,
      })
      .from(invites)
      .leftJoin(workspaces, eq(workspaces.id, invites.workspaceId))
      .where(
        and(
          eq(invites.role, "viewer"),
          isNull(invites.teamRoleId),
          inArray(invites.type, ["workspace", "pod"]),
          gt(invites.expiresAt, new Date())
        )
      ),
  ]);
  return [
    ...spaces.filter(isUnchosenViewer).map((r) => ({
      kind: "space" as const,
      person: r.userId,
      userId: r.userId,
      workspaceId: r.workspaceId,
      spaceId: r.workspaceId,
      place: r.place,
      name: r.name,
      email: r.email,
    })),
    ...onProjects.filter(isUnchosenViewer).map((r) => ({
      kind: "project" as const,
      person: r.userId,
      userId: r.userId,
      projectId: r.projectId,
      spaceId: r.spaceId,
      place: r.place,
      name: r.name,
      email: r.email,
    })),
    ...open.filter(isUnchosenViewer).map((r) => ({
      kind: "invite" as const,
      person: `invite:${r.email.trim().toLowerCase()}`,
      inviteId: r.inviteId,
      spaceId: r.spaceId,
      place: r.place,
      name: null,
      email: r.email,
    })),
  ];
}

const podOwners = async (conn: Conn): Promise<string[]> =>
  (await podAdmins(conn)).admins
    .filter((a) => a.role === "owner")
    .map((a) => a.userId);

/** What this person answers for: everything, their spaces', or nothing. */
async function theirsToAnswer(conn: Conn, personId: string): Promise<Held[]> {
  const all = await readAll(conn);
  if (all.length === 0) return [];
  if ((await podOwners(conn)).includes(personId)) return all;
  const owned = new Set<string>();
  for (const id of spacesOf(all))
    if (await ownsSpace(conn, id, personId)) owned.add(id);
  return all.filter((h) => h.spaceId !== null && owned.has(h.spaceId));
}

const spacesOf = (held: readonly Held[]) =>
  new Set(held.flatMap((h) => (h.spaceId ? [h.spaceId] : [])));

/**
 * Does this person only view wherever they sit: every seat of theirs, in a
 * space or on a project, holds the Viewer row (`viewerId`), no space is theirs,
 * and their pod seat is a plain member's?
 */
async function viewsEverywhere(
  conn: Conn,
  userId: string,
  viewerId: string
): Promise<boolean> {
  const [pod] = await conn
    .select({ role: podMembers.podRole })
    .from(podMembers)
    .where(and(eq(podMembers.userId, userId), isNull(podMembers.removedAt)))
    .limit(1);
  if (pod?.role !== "member") return false;
  const [own] = await conn
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.ownerId, userId), isNull(workspaces.archivedAt)))
    .limit(1);
  if (own) return false;
  const inSpaces = await conn
    .select({ teamRoleId: workspaceMembers.teamRoleId })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(eq(workspaceMembers.userId, userId), isNull(workspaces.archivedAt))
    );
  const onProjects = await conn
    .select({ teamRoleId: projectMembers.teamRoleId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.userId, userId),
        not(eq(projectMembers.role, "guest"))
      )
    );
  return [...inSpaces, ...onProjects].every((s) => s.teamRoleId === viewerId);
}

/** Every owner with somebody to answer for, and how many people that is. */
export async function ownersToAsk(): Promise<Map<string, number>> {
  const all = await readAll(db);
  if (all.length === 0) return new Map();
  const owners = new Set(await podOwners(db));
  const spaces = [...spacesOf(all)];
  if (spaces.length > 0) {
    const seated = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          inArray(workspaceMembers.workspaceId, spaces),
          eq(workspaceMembers.role, "owner"),
          eq(users.userType, "human")
        )
      );
    const named = await db
      .select({ userId: users.id })
      .from(workspaces)
      .innerJoin(users, eq(users.id, workspaces.ownerId))
      .where(and(inArray(workspaces.id, spaces), eq(users.userType, "human")));
    for (const { userId } of [...seated, ...named]) owners.add(userId);
  }
  const out = new Map<string, number>();
  for (const owner of owners) {
    // The one rule of who answers for what, asked for each of them.
    const people = new Set(
      (await theirsToAnswer(db, owner)).map((h) => h.person)
    );
    if (people.size > 0) out.set(owner, people.size);
  }
  return out;
}

/**
 * A place somebody holds a role in. `name` is null when the owner who asks may
 * not open it: what is private stays private, and all such places of one sort
 * are one entry.
 */
export interface PlaceToAnswer {
  kind: "space" | "project";
  name: string | null;
}

/** One person to answer for, as an owner reads them. */
export interface PersonToAnswer {
  /** What the answer names them by. */
  key: string;
  name: string | null;
  email: string | null;
  /** Where they hold it; empty for an invite to the whole pod. */
  places: PlaceToAnswer[];
  /** They have not joined yet: an invite is all there is. */
  invited: boolean;
}

/** The people waiting for this owner's answer, by name. Empty for anybody else. */
export async function peopleToAnswer(
  personId: string
): Promise<PersonToAnswer[]> {
  const people = new Map<string, PersonToAnswer>();
  const held = await theirsToAnswer(db, personId);
  const open = await placesOpenTo(personId, {
    spaceIds: [...spacesOf(held)],
    projectIds: held.flatMap((h) =>
      h.kind === "project" ? [h.projectId] : []
    ),
  });
  for (const h of held) {
    const one = people.get(h.person) ?? {
      key: h.person,
      name: h.name,
      email: h.email,
      places: [],
      invited: h.kind === "invite",
    };
    const at = h.kind === "project" ? h.projectId : h.spaceId;
    if (at) {
      const kind = h.kind === "project" ? "project" : "space";
      const name = open.has(at) ? h.place : null;
      if (!one.places.some((p) => p.kind === kind && p.name === name))
        one.places.push({ kind, name });
    }
    people.set(h.person, one);
  }
  const words = (p: PersonToAnswer) => p.name ?? p.email ?? "";
  return [...people.values()].sort((a, b) => words(a).localeCompare(words(b)));
}

/**
 * Give the answer: `role` for these people (`keys`), or for everybody waiting
 * for this owner. Only what is still unanswered, and only what is theirs: a
 * name that is not is left alone. Returns how many people were answered for.
 */
export async function answerRoles(args: {
  personId: string;
  role: RoleToGive;
  keys?: readonly string[];
}): Promise<{ answered: number }> {
  const done = await db.transaction(async (tx) => {
    const roles = new GrantRoleRepository(tx);
    const row = await roles.lock({ systemKey: args.role }, "share");
    if (!row)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This pod has no roles for people yet. Update it first.",
      });
    const wanted = args.keys ? new Set(args.keys) : null;
    const held = (await theirsToAnswer(tx, args.personId)).filter(
      (h) => !wanted || wanted.has(h.person)
    );
    const answered: Held[] = [];
    for (const h of held) {
      const wrote =
        h.kind === "invite"
          ? (
              await tx
                .update(invites)
                .set({ teamRoleId: row.id })
                .where(
                  and(eq(invites.id, h.inviteId), isNull(invites.teamRoleId))
                )
                .returning({ id: invites.id })
            ).length > 0
          : await roles.assignToSeat(
              h.kind === "space"
                ? {
                    kind: "space",
                    workspaceId: h.workspaceId,
                    userId: h.userId,
                  }
                : { kind: "project", projectId: h.projectId, userId: h.userId },
              row,
              { ifUnchosen: true }
            );
      if (wrote) answered.push(h);
    }
    if (args.role === "viewer" && (await podOwners(tx)).includes(args.personId))
      for (const userId of new Set(
        answered.flatMap((h) => (h.kind === "invite" ? [] : [h.userId]))
      ))
        if (await viewsEverywhere(tx, userId, row.id))
          await roles.assignToSeat({ kind: "pod", userId }, row, {
            ifUnchosen: true,
          });
    return answered;
  });
  if (done.length === 0) return { answered: 0 };
  await renewPersonGrants(db);
  for (const h of done)
    if (h.kind !== "invite")
      auditLog({
        subjectType: h.kind === "space" ? "workspaceMembers" : "projectMembers",
        action: "updateRole",
        phase: "completed",
        subjectId: h.userId,
        userId: args.personId,
        workspaceId: h.spaceId ?? undefined,
        data: {
          targetUserId: h.userId,
          newRole: args.role,
          ...(h.kind === "space"
            ? { workspaceId: h.workspaceId }
            : { projectId: h.projectId }),
        },
      });
  return { answered: new Set(done.map((h) => h.person)).size };
}
