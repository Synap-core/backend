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
  workspaces,
} from "@synap/database";
import { canWrite, userPrincipal } from "../../access/door.js";
import { isPodReadableWorkspace } from "../../routers/workspaces/helpers.js";
import { grantDeniedKey } from "../../utils/grant-write-check.js";

export interface DocumentHome {
  workspaceId: string | null;
  /** The space came from the session, not from the caller. */
  fromSession: boolean;
  /** Where it is stored and who reads it, for the AI that wrote it. */
  said?: string;
}

interface Space {
  id: string;
  name: string;
  /** Everyone on the pod reads what is stored in it. */
  open: boolean;
}

async function spaceOf(id: string): Promise<Space | null> {
  const [row] = await db
    .select({ name: workspaces.name, settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, id))
    .limit(1);
  return row
    ? { id, name: row.name, open: isPodReadableWorkspace(row.settings) }
    : null;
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

/**
 * The session's subject, when fewer people read it than the open space the
 * session is in; null when it narrows nothing. `space`: its own, or null when
 * no space holds it.
 */
async function narrowerSubject(
  subjectEntityId: string | null,
  open: Space
): Promise<{ title: string; space: Space | null } | null> {
  if (!subjectEntityId) return null;
  const [subject] = await db
    .select({
      title: entities.title,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(and(eq(entities.id, subjectEntityId), isNull(entities.deletedAt)))
    .limit(1);
  if (!subject) return null;
  const title = subject.title?.trim() || "a record without a name";
  if (subject.workspaceId) {
    const own = await spaceOf(subject.workspaceId);
    return own?.open ? null : { title, space: own };
  }
  // A pod-wide record is read by its owner, or by the members of its home.
  const home = subject.homeWorkspaceId
    ? await spaceOf(subject.homeWorkspaceId)
    : null;
  return {
    title,
    space: home && home.id !== open.id && !home.open ? home : null,
  };
}

export async function documentHomeFor(args: {
  userId: string;
  /** The agent that writes it; absent = not an AI's write. */
  agentUserId: string | null | undefined;
  /** What the caller named: a space, null on purpose, undefined = nothing. */
  named: string | null | undefined;
  sessionId: string | null | undefined;
  /** The caller's focus or its connection's space. */
  focus: string | null | undefined;
}): Promise<DocumentHome> {
  const { userId, named, sessionId } = args;
  const focus = args.focus ?? null;
  if (!args.agentUserId)
    return { workspaceId: named ?? focus, fromSession: false };
  if (named === null) return { workspaceId: null, fromSession: false };
  const at = async (id: string | null): Promise<DocumentHome> => {
    const space = id ? await spaceOf(id) : null;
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
    (!isDerivedSession(sessionId, undefined) || isRunSession(sessionId))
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
  const work = session?.workspaceId ? await spaceOf(session.workspaceId) : null;
  if (!session || !work) return at(focus);

  let home: Space = work;
  let why = "";
  if (work.open) {
    const subject = await narrowerSubject(session.subjectEntityId, work);
    if (subject) {
      const reason = `it is about ${subject.title}, and everyone on this pod reads ${work.name}`;
      if (!subject.space) return alone(reason);
      why = ` Not in ${work.name}: ${reason}.`;
      home = subject.space;
    }
  }
  if (!(await mayWriteIn(userId, home.id))) {
    return alone(`you may not write in ${home.name}, where it would go`);
  }
  return {
    workspaceId: home.id,
    fromSession: true,
    said: `${readBy(home)}${why}`,
  };
}
