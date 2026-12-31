/**
 * THE statusOf READ FLOOR — who may read where a subject stands.
 *
 * `readStatusOf` (`status-read.ts`) reads its things, goals and sessions
 * through these, and the realtime status events (`status-realtime.ts`) reach
 * exactly the users they admit. One floor, two consumers: a status event
 * never reaches anyone `statusOf` would answer `unknown`. A pod-wide
 * entity's `entity:*` push (`domain-event-bridge.ts`) reaches the same
 * readers of the thing ({@link entityAudience}).
 *
 *   thing    the entity read floor (`entityReadVisibleWhere`), not deleted;
 *   role     a role's status is read only through the thing's roles
 *            (`readThingRoles`: THE facet visibility rule AND the entity
 *            floor), so a role's move reaches only who may see that role;
 *   goal     the access layer's rule for `project_tracks` (`scopedDb`);
 *   session  THE session read predicate (`sessionReadableWhere`), as the
 *            statusOf door asks it (no roster branch);
 *   run      its SESSION's floor when it drives one; a session-less run
 *            (`generate`) the access layer's rule for `playbook_runs`;
 *   proposal the access layer's rule for `proposals` (`scopedDb`);
 *   slot     its SESSION's floor: a slot (`<session id>/<slot key>`) is read
 *            only through the session that declares it.
 *
 * COST: the audience asks the accounts the realtime server says are listening
 * (`listeningUserIds`), people and agents alike: a push to a room with no
 * socket reaches nobody. The set is read again after the checks, and the
 * accounts that connected during them are asked too. When it cannot be read,
 * the audience asks every account of the pod. Runs and slots move often (the run reaper's bulk sweeps), so
 * each account's answer about a run or a slot is MEMOISED for a few seconds
 * ({@link AUDIENCE_TTL_MS}): a burst of moves of one subject asks the floor
 * once per account. The listening set itself is never memoised, so a reader
 * who connects is heard at the next move. Never longer: a reader who lost
 * access stops receiving within that window.
 */
import {
  and,
  db,
  entities,
  eq,
  focusSessions,
  isNull,
  playbookRuns,
  projectTracks,
  proposals,
  runOutsideRequestContext,
  users,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import type { StatusEventSubjectType } from "@synap-core/types/events";
import { bridgeRequestHeaders } from "../../utils/chat-realtime-broadcast.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { runForPerson } from "../../access/person-grant.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { readThingRoles } from "./status-roles.js";

/** A thing the reader may read: not deleted, under the entity read floor. */
export function thingStatusFloor(userId: string): SQL {
  return and(isNull(entities.deletedAt), entityReadVisibleWhere(userId))!;
}

/** A session the reader may read (owner floor, the calling key's grant). */
export function sessionStatusFloor(userId: string): SQL {
  return sessionReadableWhere({ userId });
}

/** The access layer as the reader: goals and runs read through its rules. */
export function statusAccess(userId: string) {
  return scopedDb(AccessContext.from({ userId }));
}

/** What a status event is about: a thing (or one of its roles), a goal, a session. */
export interface StatusSubjectRef {
  type: StatusEventSubjectType;
  id: string;
  /** A role's move or signal: the facet whose status it is. */
  facetId?: string | null;
}

/** May `userId` read this subject's status through `statusOf`? THROWS. */
export async function canReadStatus(
  userId: string,
  subject: StatusSubjectRef
): Promise<boolean> {
  switch (subject.type) {
    case "entity": {
      if (subject.facetId) {
        const roles = await readThingRoles(userId, [subject.id]);
        return (roles.get(subject.id) ?? []).some(
          (r) => r.facetId === subject.facetId
        );
      }
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, subject.id), thingStatusFloor(userId)))
        .limit(1);
      return rows.length > 0;
    }
    case "goal": {
      const rows = await statusAccess(userId).findMany(projectTracks, {
        where: eq(projectTracks.id, subject.id),
        columns: { id: true },
      });
      return rows.length > 0;
    }
    case "session":
      return canReadSession(userId, subject.id);
    case "slot": {
      // `<session id>/<slot key>`: the slot is read through its session.
      const slash = subject.id.indexOf("/");
      return slash > 0
        ? canReadSession(userId, subject.id.slice(0, slash))
        : false;
    }
    case "run": {
      // A run that drives a session is read through that session (its
      // owner's floor); a session-less run (`generate`) through the access
      // layer's rule for runs.
      const [run] = await db
        .select({ sessionId: playbookRuns.sessionId })
        .from(playbookRuns)
        .where(eq(playbookRuns.id, subject.id))
        .limit(1);
      if (!run) return false;
      if (run.sessionId) return canReadSession(userId, run.sessionId);
      const rows = await statusAccess(userId).findMany(playbookRuns, {
        where: eq(playbookRuns.id, subject.id),
        columns: { id: true },
      });
      return rows.length > 0;
    }
    case "proposal": {
      const rows = await statusAccess(userId).findMany(proposals, {
        where: eq(proposals.id, subject.id),
        columns: { id: true },
      });
      return rows.length > 0;
    }
  }
}

async function canReadSession(
  userId: string,
  sessionId: string
): Promise<boolean> {
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, sessionId), sessionStatusFloor(userId)))
    .limit(1);
  return rows.length > 0;
}

/** Readers checked at once (each check is one or two small reads). */
const AUDIENCE_CONCURRENCY = 8;

/**
 * The realtime AUDIENCE of a subject's moves and signals: every listening
 * account (`readersOf`) that may read its status, asked through
 * {@link canReadStatus}, so the set is the floor's by construction.
 *
 * Read OUTSIDE the request that made the move: the mover's key grant bounds
 * what the MOVER reads, never what another reader may read. THROWS: a failed
 * read is not "nobody", and never "everyone" — the caller sends nothing.
 *
 * `after`: what the caller waits for before it sends. The newcomers are read
 * once it has settled, so that wait does not widen the gap for a connect.
 */
export async function statusAudience(
  subject: StatusSubjectRef,
  after?: Promise<unknown>
): Promise<string[]> {
  // Their own team roles are part of the answer, so remembered with it.
  const mayRead = (userId: string) =>
    runForPerson(userId, null, () => canReadStatus(userId, subject));
  if (!MEMOISED.has(subject.type)) return readersOf(mayRead, after);
  const key = `${subject.type}:${subject.id}`;
  const now = Date.now();
  let hit = audienceMemo.get(key);
  if (!hit || hit.until <= now) {
    hit = { until: now + AUDIENCE_TTL_MS, verdicts: new Map() };
    audienceMemo.set(key, hit);
    if (audienceMemo.size > AUDIENCE_MEMO_MAX) {
      for (const [k, v] of audienceMemo)
        if (v.until <= now) audienceMemo.delete(k);
    }
  }
  const { verdicts } = hit;
  return readersOf((userId) => {
    let verdict = verdicts.get(userId);
    if (!verdict) {
      verdict = mayRead(userId);
      verdicts.set(userId, verdict);
      // A failed read is not remembered: the next move asks again.
      verdict.catch(() => verdicts.delete(userId));
    }
    return verdict;
  }, after);
}

/** How long a run's or a slot's answers are reused (see the header). */
export const AUDIENCE_TTL_MS = 5_000;
const AUDIENCE_MEMO_MAX = 500;
/** The subjects whose answers are memoised: the ones that move in bursts. */
const MEMOISED = new Set<StatusEventSubjectType>(["run", "slot"]);
const audienceMemo = new Map<
  string,
  { until: number; verdicts: Map<string, Promise<boolean>> }
>();

/** A slower answer than this is no answer: every account is asked. */
const LISTENERS_TIMEOUT_MS = 1_000;

/** The listeners request on the wire, and the one that will follow it. */
let inFlight: Promise<string[] | null> | null = null;
let following: Promise<string[] | null> | null = null;

/**
 * {@link readListeningUserIds}, one request at a time. A caller never gets the
 * answer of a request that started before it asked (it could miss an account
 * connected since): callers arriving while one is on the wire share the next.
 */
export function listeningUserIds(): Promise<string[] | null> {
  if (following) return following;
  if (inFlight) {
    following = inFlight.then(() => {
      following = null;
      return listeningUserIds();
    });
    return following;
  }
  inFlight = readListeningUserIds().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * The accounts a push to `user:<id>` can reach now (realtime
 * `GET /bridge/listeners`), or null when that cannot be read: realtime down,
 * older than the route, slow, or refusing. Null is "unknown", never "nobody".
 */
async function readListeningUserIds(): Promise<string[] | null> {
  try {
    const url = process.env.REALTIME_URL || "http://localhost:4001";
    const res = await fetch(`${url}/bridge/listeners`, {
      headers: bridgeRequestHeaders(),
      signal: AbortSignal.timeout(LISTENERS_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const { userIds } = (await res.json()) as { userIds?: unknown };
    return Array.isArray(userIds) &&
      userIds.every((id) => typeof id === "string")
      ? userIds
      : null;
    // empty-ok: null is "unknown", and every account is then asked
  } catch {
    return null;
  }
}

/**
 * Every listening account `mayRead` admits (every account of the pod when the
 * listening set cannot be read), asked OUTSIDE the request that made the
 * write (the writer's key grant never narrows another reader). `mayRead` asks
 * each under their OWN team roles: a push reaches them only if their read would.
 * THROWS: a failed read is not "nobody".
 */
function readersOf(
  mayRead: (userId: string) => Promise<boolean>,
  after?: Promise<unknown>
): Promise<string[]> {
  return runOutsideRequestContext(async () => {
    const everyone = async () =>
      (await db.select({ id: users.id }).from(users)).map((u) => u.id);
    const readers: string[] = [];
    const ask = async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += AUDIENCE_CONCURRENCY) {
        const part = ids.slice(i, i + AUDIENCE_CONCURRENCY);
        const ok = await Promise.all(part.map(mayRead));
        part.forEach((id, j) => {
          if (ok[j]) readers.push(id);
        });
      }
    };
    const listening = await listeningUserIds();
    await ask(listening ?? (await everyone()));
    if (listening) {
      // Again: an account that connected since the first read is owed the push.
      await after;
      const asked = new Set(listening);
      const now = (await listeningUserIds()) ?? (await everyone());
      await ask(now.filter((id) => !asked.has(id)));
    }
    return readers;
  });
}

/**
 * Every listening account that may read this ENTITY — the audience of a pod-wide entity's
 * `entity:*` push (`domain-event-bridge.ts`): the thing's status audience
 * (the entity read floor), so an entity's change and its status move reach
 * the same people. A DELETED entity is floored without its `deletedAt` guard
 * (a soft delete keeps the row and its roles); a row already gone (a hard
 * delete) has no readers left to compute and answers []. THROWS.
 */
export function entityAudience(
  entityId: string,
  opts: { deleted?: boolean } = {}
): Promise<string[]> {
  if (!opts.deleted) return statusAudience({ type: "entity", id: entityId });
  return readersOf((userId) =>
    runForPerson(userId, null, async () => {
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, entityId), entityReadVisibleWhere(userId)))
        .limit(1);
      return rows.length > 0;
    })
  );
}
