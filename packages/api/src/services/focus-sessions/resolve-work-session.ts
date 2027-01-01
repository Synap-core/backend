/**
 * resolveWorkSession — the ONE answer to "which session does this AI call
 * belong to", for every door that has no session named in hand.
 *
 * Precedence:
 *   1. EXPLICIT — the caller named a session (MCP `sessionId` arg, Hub
 *      `X-Session-Id`). Ownership-checked; a handle that is not the caller's is
 *      DROPPED and reported, never promoted and never an error.
 *   1b. RUN — the call comes from a run a worker launched (decision D4
 *      a64f5801, finding 5913b741): the session that run works. Its MCP config
 *      names it (`X-Synap-Session`, a Claude run), else, for a client that names
 *      no conversation (a program engine such as Hermes reaches the pod through
 *      its own MCP setup, with only its key), the ONE session a worker-claimed
 *      run of the calling agent is live on (`session_runners`: claimed, live,
 *      not ended). Several such runs at once ⇒ no guess, the rungs below
 *      answer. Ownership-checked like rung 1. Before this rung, a run's writes
 *      that named no `sessionId` were grouped in a session auto-opened for its
 *      key, and the handed session's page never showed what it made.
 *   2. CLIENT — the session bound to THIS client (`findClientSession`, keyed on
 *      the request's client key = the CONVERSATION, `clientKeyForApiKey`): one
 *      it started itself, else the one the governance gate auto-opened for it
 *      while that is still in its window. A KEY-scoped client (option A: the
 *      door knows no conversation) only ever gets the key's auto-opened one.
 *      SEVERAL started and open ⇒ NO guess (plan a640c5bb): `none`, with them listed in
 *      `clientSessions`, and the gate files into the client's receipt.
 *   3. UNCLAIMED — exactly ONE open WORK session that no client has claimed (a
 *      session the person opened) and that was TOUCHED in the last
 *      {@link UNCLAIMED_TOUCHED_WITHIN_HOURS} hours. More than one ⇒ NO guess,
 *      and the caller is told the exact number. SKIPPED for a
 *      key-scoped client: with no conversation to tell callers apart, every
 *      conversation on the key would land in it (option A = named or own
 *      auto-opened only). SKIPPED too for a per-call run (`…|call:`, D1): a
 *      run that named nothing is its own, never attached to the person's.
 *   4. none. The write path then auto-opens at the governance gate
 *      (`resolveOrCreateAgentProposalSession` via `checkPermissionOrPropose`,
 *      grouped by the same client key), so a tool call that ends up writing
 *      nothing never leaves an empty session behind, and there is one mint
 *      point, not one per door.
 *
 * What this replaced: MCP attributed to "the newest open work session
 * pod-wide", so two agents working in parallel filed each other's writes, and
 * an agent's write landed in whatever the person had last opened in the
 * browser. A client never inherits another client's session now.
 *
 * DEFAULT, never enforcement: nothing here refuses a write.
 */
import {
  db,
  focusSessions,
  and,
  eq,
  inArray,
  desc,
  drizzleSql,
  findClientSession,
  getRequestClientKey,
  getRequestRunReport,
  runEndedSql,
  runnerLiveSql,
  sessionRunners,
  isNotNull,
  clientKeyScope,
  isPerCallClientKey,
  sessionLastActivitySql,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { workClockIn } from "@synap-core/types/work-clock";
import { IN_FLIGHT_SESSION_STATUSES } from "./session-statuses.js";
import { ambientWorkWhere } from "./session-kind.js";
import { parseRunnerClientKey } from "./session-runners.js";
import { readSessionAccess } from "../../utils/session-governance.js";

const logger = createLogger({ module: "focus-sessions/resolve-work-session" });

export type WorkSessionSource =
  "explicit" | "run" | "client" | "unclaimed" | "none";

export interface WorkSessionResolution {
  sessionId?: string;
  source: WorkSessionSource;
  /** `client` only: the gate auto-opened it (not started by the client). */
  autoOpened?: boolean;
  /**
   * `client` + auto-opened only: the receipt's project (its key half, B4). The
   * gate files a write of ANOTHER project under that project's receipt.
   */
  receiptProjectId?: string | null;
  /**
   * Open UNCLAIMED work sessions counted on rung 3. `null` = not counted (an
   * earlier rung answered, or the read failed — a failed read is not zero).
   */
  unclaimedOpenCount: number | null;
  /** The explicit handle the resolver DROPPED (rung 1 miss). */
  ignoredSession?: {
    sessionId: string;
    reason: "not-owned" | "ownership-check-failed";
  };
  /**
   * Rung 2 found SEVERAL open sessions this client started: none is
   * guessed, and these are the ones the caller may name (`sessionId`).
   */
  clientSessions?: {
    count: number;
    sessions: Array<{ id: string; title: string; startedAt: string | null }>;
  };
}

export interface ResolveWorkSessionInput {
  userId: string;
  explicitSessionId?: string | null;
  /** Absent ⇒ the request's key-auth client (`getRequestClientKey`). */
  clientKey?: string | null;
  /** The calling agent (null: a person), for rung 1b's live-run read. */
  agentUserId?: string | null;
}

/**
 * The client key this request groups under, or undefined when the door knows
 * no client (a human session, stdio MCP). Mirrors the packager's fallback so
 * the lookup here and the auto-open at the gate key the same client.
 */
export function requestClientKey(
  agentUserId: string | undefined
): string | undefined {
  return (
    getRequestClientKey() ?? (agentUserId ? `agent:${agentUserId}` : undefined)
  );
}

async function checkOwnership(
  userId: string,
  sessionId: string
): Promise<"owned" | "not-owned" | "ownership-check-failed"> {
  try {
    // The caller's own session, or one whose ROOM they take part in (a shared
    // room's member names its session; its rule then holds their writes):
    // the ONE access read the Hub door uses too (`readSessionAccess`).
    return (await readSessionAccess(userId, sessionId)) === "none"
      ? "not-owned"
      : "owned";
  } catch (err) {
    // "Could not check" is its own outcome, never widened into "owned".
    logger.warn({ err, sessionId }, "session ownership check failed");
    return "ownership-check-failed";
  }
}

/**
 * How recently a session must have been touched to count as one the person is
 * working in (B4 2026-10-21). The pile of open sessions nobody closed (93 on
 * the founder's pod, 30 untouched for days) made every write say "several
 * sessions are open" — a number that meant nothing. "Touched" is the receipt
 * window's own definition (`sessionLastActivitySql`). The work clock's `stale`
 * rung: untouched longer, a session is presumed abandoned.
 */
export const UNCLAIMED_TOUCHED_WITHIN_HOURS = workClockIn("stale", "hours");

/** The rung-3 population: open, unclaimed WORK sessions touched recently. */
function unclaimedOpenWorkWhere(userId: string) {
  return and(
    eq(focusSessions.userId, userId),
    // `scheduled` is a future appointment, never where a present write goes.
    inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
    // A session the PERSON is in — `work`, plus a work session they
    // later attached to a playbook (which reads `run` by design).
    ambientWorkWhere(),
    drizzleSql`${focusSessions.metadata} ->> 'clientKey' IS NULL`,
    drizzleSql`${sessionLastActivitySql()} > now() - (${UNCLAIMED_TOUCHED_WITHIN_HOURS}::int * interval '1 hour')`
  );
}

/** Open sessions the person is in, unclaimed (newest first, at most `limit`). */
export async function listUnclaimedOpenWorkSessions(
  userId: string,
  limit = 2
): Promise<Array<{ id: string }>> {
  return (
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(unclaimedOpenWorkWhere(userId))
      // SESSION-KIND-LENS-EXEMPT: an attribution resolver, not a list door — it
      // NARROWS via `ambientWorkWhere` above and returns ids only.
      .orderBy(desc(focusSessions.startedAt))
      .limit(limit)
  );
}

/** How many of them there are — exact, never capped (ui-composition §11). */
export async function countUnclaimedOpenWorkSessions(
  userId: string
): Promise<number> {
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(focusSessions)
    // SESSION-KIND-LENS-EXEMPT: a count for the attribution note, same rung-3
    // population as the list above.
    .where(unclaimedOpenWorkWhere(userId));
  return Number(row?.n);
}

/**
 * Rung 1b: the session of the worker-launched run this call comes from, or
 * undefined when none answers (no run, several, one not the caller's).
 * THROWS on a failed read: the caller then guesses nothing.
 */
async function runSession(
  input: ResolveWorkSessionInput,
  clientKey: string | null | undefined
): Promise<string | undefined> {
  // A run whose MCP config names its session (`X-Synap-Session`).
  const named = getRequestRunReport()?.sessionId;
  if (named && (await checkOwnership(input.userId, named)) === "owned") {
    return named;
  }
  // A client that names no conversation of its own (`parseRunnerClientKey`:
  // a key or agent scope, a per-call run, the MCP session id the pod minted):
  // its agent's ONE live worker run. A conversation the client named
  // (interactive Claude Code, a bridge: `<harness>:<id>`) is its own unit of
  // work and is never filed in a run it did not start.
  const agentUserId = input.agentUserId;
  if (!agentUserId || parseRunnerClientKey(clientKey)) return undefined;
  const rows = await db
    .selectDistinct({ sessionId: sessionRunners.sessionId })
    .from(sessionRunners)
    .innerJoin(focusSessions, eq(focusSessions.id, sessionRunners.sessionId))
    .where(
      and(
        eq(sessionRunners.agentUserId, agentUserId),
        eq(sessionRunners.userId, input.userId),
        eq(focusSessions.userId, input.userId),
        inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
        // Claimed by a worker (its run fence epoch), live, and not ended.
        isNotNull(sessionRunners.runEpoch),
        runnerLiveSql(),
        drizzleSql`NOT ${runEndedSql()}`
      )
    )
    // Two ids tell one from several.
    .limit(2);
  return rows.length === 1 ? rows[0]!.sessionId : undefined;
}

export async function resolveWorkSession(
  input: ResolveWorkSessionInput
): Promise<WorkSessionResolution> {
  const explicit = input.explicitSessionId?.trim();
  if (explicit) {
    const ownership = await checkOwnership(input.userId, explicit);
    if (ownership === "owned") {
      return {
        sessionId: explicit,
        source: "explicit",
        unclaimedOpenCount: null,
      };
    }
    logger.warn(
      { userId: input.userId, sessionId: explicit, ownership },
      "session handle does not belong to the caller — ignoring"
    );
    // A dropped explicit handle does NOT fall through to a guess: the caller
    // named a session, and filing into a different one would be worse than none.
    return {
      source: "none",
      unclaimedOpenCount: null,
      ignoredSession: { sessionId: explicit, reason: ownership },
    };
  }

  const clientKey = input.clientKey ?? getRequestClientKey();
  try {
    const run = await runSession(input, clientKey);
    if (run) return { sessionId: run, source: "run", unclaimedOpenCount: null };
  } catch (err) {
    // A failed read is not "no run": guessing a session below could file a
    // run's writes in another one. Same policy as the client lookup.
    logger.warn({ err, userId: input.userId }, "run session lookup failed");
    return { source: "none", unclaimedOpenCount: null };
  }
  if (clientKey) {
    try {
      const bound = await findClientSession(input.userId, clientKey);
      // A STARTED session answers only when it is the only one open; the
      // newest of several is never guessed (one conversation's sub-agents
      // share this key). The gate then files into the client's receipt.
      if (bound && !bound.autoOpened) {
        const started = await resolveClientOpenSession({
          userId: input.userId,
          clientKey,
        });
        if (started.status === "several") {
          return {
            source: "none",
            unclaimedOpenCount: null,
            clientSessions: {
              count: started.count,
              sessions: started.sessions,
            },
          };
        }
        if (started.status === "unavailable") {
          return { source: "none", unclaimedOpenCount: null };
        }
      }
      if (bound) {
        return {
          sessionId: bound.id,
          source: "client",
          autoOpened: bound.autoOpened,
          ...(bound.autoOpened ? { receiptProjectId: bound.projectId } : {}),
          unclaimedOpenCount: null,
        };
      }
    } catch (err) {
      // A FAILED lookup is not "this client has no session". Falling through
      // would hand the caller the one unclaimed session on the pod — the
      // cross-client mis-attribution this door exists to end. Same policy as
      // the dropped explicit handle above and the unclaimed read below.
      logger.warn({ err, clientKey }, "client session lookup failed");
      return { source: "none", unclaimedOpenCount: null };
    }
  }

  // Option A: a key shared by several conversations never guesses rung 3;
  // nor does a per-call run, which named no conversation at all (D1).
  if (
    clientKey &&
    (clientKeyScope(clientKey) === "key" || isPerCallClientKey(clientKey))
  ) {
    return { source: "none", unclaimedOpenCount: null };
  }

  let unclaimed: Array<{ id: string }>;
  let unclaimedCount: number;
  try {
    // Two are enough to tell "exactly one" from "several"; the count of
    // several is read exactly, never stopped at a page size (it used to print
    // "10 of your sessions" for 27).
    unclaimed = await listUnclaimedOpenWorkSessions(input.userId, 2);
    unclaimedCount =
      unclaimed.length > 1
        ? await countUnclaimedOpenWorkSessions(input.userId)
        : unclaimed.length;
  } catch (err) {
    logger.warn({ err, userId: input.userId }, "open session read failed");
    return { source: "none", unclaimedOpenCount: null };
  }
  if (unclaimed.length === 1) {
    return {
      sessionId: unclaimed[0].id,
      source: "unclaimed",
      unclaimedOpenCount: 1,
    };
  }
  if (unclaimed.length > 1) {
    logger.info(
      { userId: input.userId, openCount: unclaimedCount },
      "several open work sessions and none bound to this client — not guessing"
    );
  }
  return { source: "none", unclaimedOpenCount: unclaimedCount };
}

/** Sessions listed when a client holds several (the refusal names them). */
export const CLIENT_OPEN_SESSIONS_LISTED = 5;

/**
 * F2 (plan v5) — "which session is THIS conversation working in", asked by a
 * write that must land on exactly one (an outcome write with no `sessionId`):
 * the open sessions THIS client STARTED (`metadata.clientKey`, never an
 * auto-opened receipt — a PR is not recorded on a receipt).
 *
 * Unlike `resolveWorkSession` (a DEFAULT for attribution, newest wins), this
 * never picks among several: `several` lists them and the caller refuses. A
 * key shared by several conversations (`key` scope) or a per-call run cannot
 * tell conversations apart, so it answers `no_client` — the same Option A
 * policy as rung 3 above. A failed read is `unavailable`, never `none`.
 * No open one but a STALE one this client started (the reaper's "quiet", never
 * an end): `stale` names it — it exists, so "no session" would be wrong words.
 * It is not chosen: the caller passes its id (a write brings it back).
 */
export type ClientOpenSession =
  | { status: "one"; sessionId: string; title: string }
  | { status: "none" }
  | {
      status: "stale";
      sessions: Array<{ id: string; title: string; startedAt: string | null }>;
    }
  | {
      status: "several";
      count: number;
      sessions: Array<{ id: string; title: string; startedAt: string | null }>;
    }
  | { status: "no_client" }
  | { status: "unavailable" };

/** Open (or, asked, stale) sessions this client STARTED (never its receipt). */
function startedByClientWhere(
  userId: string,
  clientKey: string,
  statuses: ReadonlyArray<
    (typeof focusSessions.$inferSelect)["status"]
  > = IN_FLIGHT_SESSION_STATUSES
) {
  return and(
    eq(focusSessions.userId, userId),
    inArray(focusSessions.status, [...statuses]),
    drizzleSql`${focusSessions.metadata} ->> 'clientKey' = ${clientKey}`,
    drizzleSql`coalesce((${focusSessions.metadata} ->> 'autoOpened')::boolean, false) = false`
  );
}

export async function resolveClientOpenSession(input: {
  userId: string;
  clientKey: string | null | undefined;
}): Promise<ClientOpenSession> {
  const clientKey = input.clientKey;
  if (
    !clientKey ||
    clientKeyScope(clientKey) === "key" ||
    isPerCallClientKey(clientKey)
  ) {
    return { status: "no_client" };
  }
  try {
    const rows = await db
      .select({
        id: focusSessions.id,
        title: focusSessions.title,
        goal: focusSessions.goal,
        startedAt: focusSessions.startedAt,
      })
      .from(focusSessions)
      .where(startedByClientWhere(input.userId, clientKey))
      // SESSION-KIND-LENS-EXEMPT: an attribution resolver over one client's own started sessions; returns ids + titles for a refusal, never a page.
      .orderBy(desc(focusSessions.startedAt))
      .limit(CLIENT_OPEN_SESSIONS_LISTED + 1);
    const listed = (r: (typeof rows)[number]) => ({
      id: r.id,
      title: resolveSessionTitle(r),
      startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
    });
    if (rows.length === 1) {
      return {
        status: "one",
        sessionId: rows[0]!.id,
        title: resolveSessionTitle(rows[0]!),
      };
    }
    if (rows.length === 0) {
      const stale = await db
        .select({
          id: focusSessions.id,
          title: focusSessions.title,
          goal: focusSessions.goal,
          startedAt: focusSessions.startedAt,
        })
        .from(focusSessions)
        .where(startedByClientWhere(input.userId, clientKey, ["stale"]))
        // SESSION-KIND-LENS-EXEMPT: the same resolver's stale twin; ids + titles for a refusal, never a page.
        .orderBy(desc(focusSessions.startedAt))
        .limit(CLIENT_OPEN_SESSIONS_LISTED);
      return stale.length > 0
        ? { status: "stale", sessions: stale.map(listed) }
        : { status: "none" };
    }
    const [countRow] = await db
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(focusSessions)
      .where(startedByClientWhere(input.userId, clientKey));
    return {
      status: "several",
      count: Number(countRow?.n),
      sessions: rows.slice(0, CLIENT_OPEN_SESSIONS_LISTED).map(listed),
    };
  } catch (err) {
    logger.warn({ err, clientKey }, "client open-session read failed");
    return { status: "unavailable" };
  }
}
