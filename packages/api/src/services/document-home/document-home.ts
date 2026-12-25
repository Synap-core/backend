/**
 * WHERE A DOCUMENT AN AI WRITES IS STORED (founder, 25 Dec 2026, decision
 * 05edbb30): in the space of the work it was written in, like the other records
 * that work makes, and read by that space's own rule.
 *
 * In this order: the space the caller named (or the key is bound to); the space
 * of the session; the caller's focus; none. `null` named on purpose keeps it
 * without a space: only the person reads it.
 *
 * Never from a session the pod GUESSED (`isDerivedSession`): a guess must not
 * share a document. A run's own session is not a guess.
 *
 * Not decided here: an entity's body (`bodyPlacementFor`), the session's own
 * report (`getOrCreateSessionDocument`), what a person writes.
 */
import {
  and,
  db,
  eq,
  inArray,
  entities,
  focusSessions,
  getRequestGrant,
  isDerivedSession,
  isRunSession,
  isNull,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { canWrite, userPrincipal } from "../../access/door.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { isPodReadableWorkspace } from "../../routers/workspaces/helpers.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import { userVisibleWhere } from "../../utils/user-visible-where.js";

export interface DocumentHome {
  workspaceId: string | null;
  /** The space came from the session, not from the caller. */
  fromSession: boolean;
  /** Where it is stored and who reads it, for the AI that wrote it. */
  said?: string;
  space?: { name: string; open: boolean };
}

/** The same sentence while the write waits for a yes. */
export const onceApproved = (said: string): string =>
  said.replace(/^(Stored|Kept)/, (w) => `Once approved, ${w.toLowerCase()}`);

interface Space {
  id: string;
  name: string;
  /** Everyone on the pod reads what is stored in it. */
  open: boolean;
}

/**
 * The space, as this caller may hear of it: its name only where the person and
 * the key may see it. The decision itself never depends on the name.
 */
async function spaceOf(id: string, userId: string): Promise<Space | null> {
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, id))
    .limit(1);
  if (!row) return null;
  const [seen] = spacesWithinRequestGrant([id]).length
    ? await db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(
          and(eq(workspaces.id, id), userVisibleWhere(workspaces.id, userId))
        )
        .limit(1)
    : [];
  return {
    id,
    name: seen?.name ?? "a space you cannot open",
    open: isPodReadableWorkspace(row.settings),
  };
}

/** The record's title, where the person and the key may read it. */
async function titleFor(entityId: string, userId: string): Promise<string> {
  const [row] = await db
    .select({ title: entities.title })
    .from(entities)
    .where(
      and(
        eq(entities.id, entityId),
        entityReadVisibleWhere(userId),
        grantReadPredicate(entities, userId)
      )
    )
    .limit(1);
  if (!row) return "a record you cannot open";
  return row.title?.trim() || "a record without a name";
}

const readBy = (space: Space): string =>
  space.open
    ? `Stored in ${space.name}: everyone on this pod can read it.`
    : `Stored in ${space.name}: everyone in that space can read it.`;

const ALONE =
  "Kept for you alone: this work is in no space. To share it, store it in a space (`workspaceId`).";

/** May this caller write a document there: the person, and the key's grant. */
async function mayWriteIn(userId: string, workspaceId: string) {
  if (!(await canWrite(userPrincipal(userId), { workspace: workspaceId })))
    return false;
  const grant = getRequestGrant();
  return (
    !grant ||
    !(await grantDeniedKey(
      { subjectType: "document", action: "create", workspaceId },
      grant
    ))
  );
}

/** Is there somebody who reads `work` and does not read `other`? */
async function readsFewer(other: Space, work: Space): Promise<boolean> {
  if (other.id === work.id || other.open) return false;
  if (work.open) return true;
  const peopleOf = async (id: string) => {
    const [members, [space]] = await Promise.all([
      db
        .select({ id: workspaceMembers.userId })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(
          and(eq(workspaceMembers.workspaceId, id), eq(users.userType, "human"))
        ),
      db
        .select({ id: workspaces.ownerId })
        .from(workspaces)
        .where(eq(workspaces.id, id))
        .limit(1),
    ]);
    return new Set([...members, ...(space ? [space] : [])].map((p) => p.id));
  };
  const [readers, others] = await Promise.all([
    peopleOf(work.id),
    peopleOf(other.id),
  ]);
  return [...readers].some((id) => !others.has(id));
}

/**
 * The session's subject, when it is read by fewer people than the space of the
 * work; null when it narrows nothing. `space`: the smaller space it is kept in,
 * or null when no space holds it.
 *
 * A record no space holds narrows an OPEN space only: in a members-only one the
 * document is for the people of the work.
 */
async function narrowerSubject(
  subjectEntityId: string | null,
  work: Space,
  userId: string
): Promise<{ title: string; space: Space | null } | null> {
  if (!subjectEntityId) return null;
  const [subject] = await db
    .select({
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(and(eq(entities.id, subjectEntityId), isNull(entities.deletedAt)))
    .limit(1);
  if (!subject) return null;
  const kept = subject.workspaceId ?? subject.homeWorkspaceId;
  const space = kept ? await spaceOf(kept, userId) : null;
  if (space && (await readsFewer(space, work)))
    return { title: await titleFor(subjectEntityId, userId), space };
  // A pod-wide record in an open space: its owner reads it, or its home's
  // members, never everybody.
  return work.open && (!subject.workspaceId || !space)
    ? { title: await titleFor(subjectEntityId, userId), space: null }
    : null;
}

export async function documentHomeFor(args: {
  userId: string;
  /** The agent that writes it; absent = not an AI's write. */
  agentUserId: string | null | undefined;
  /** What the caller named: a space, null on purpose, undefined = nothing. */
  named: string | null | undefined;
  sessionId: string | null | undefined;
  /** The caller wrote that session's id itself: not a guess, whatever the door found. */
  sessionNamed?: boolean;
  /** The caller's focus or its connection's space. */
  focus: string | null | undefined;
}): Promise<DocumentHome> {
  const { userId, named, sessionId } = args;
  const focus = args.focus ?? null;
  if (!args.agentUserId)
    return { workspaceId: named ?? focus, fromSession: false };
  if (named === null) return { workspaceId: null, fromSession: false };
  const at = async (id: string | null): Promise<DocumentHome> => {
    const space = id ? await spaceOf(id, userId) : null;
    const said = space ? readBy(space) : id ? undefined : ALONE;
    return { workspaceId: id, fromSession: false, ...(said ? { said } : {}) };
  };
  const alone = (why: string): DocumentHome => ({
    workspaceId: null,
    fromSession: false,
    said: `Kept for you alone: ${why}. To share it, store it in a space (\`workspaceId\`).`,
  });
  if (named) return at(named);

  const session =
    sessionId &&
    (args.sessionNamed ||
      !isDerivedSession(sessionId, undefined) ||
      isRunSession(sessionId))
      ? (
          await db
            .select({
              workspaceId: focusSessions.workspaceId,
              subjectEntityId: focusSessions.subjectEntityId,
            })
            .from(focusSessions)
            .where(
              and(
                eq(focusSessions.id, sessionId),
                inArray(focusSessions.userId, [userId, args.agentUserId])
              )
            )
            .limit(1)
        )[0]
      : undefined;
  const work = session?.workspaceId
    ? await spaceOf(session.workspaceId, userId)
    : null;
  if (!session || !work) return at(focus);

  let home: Space = work;
  let why = "";
  const subject = await narrowerSubject(session.subjectEntityId, work, userId);
  if (subject) {
    const reason = `it is about ${subject.title}, and ${
      work.open
        ? `everyone on this pod reads ${work.name}`
        : `not everyone in ${work.name} may read that`
    }`;
    if (!subject.space) return alone(reason);
    why = ` Not in ${work.name}: ${reason}.`;
    home = subject.space;
  }
  if (!(await mayWriteIn(userId, home.id))) {
    return alone(`you may not write in ${home.name}, where it would go`);
  }
  return {
    workspaceId: home.id,
    fromSession: true,
    space: { name: home.name, open: home.open },
    said: `${readBy(home)}${why}`,
  };
}
