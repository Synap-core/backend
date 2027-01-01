/**
 * listConversationChanges — the session change feed for a whole agent
 * CONVERSATION: every event `listSessionChanges` reports, on every session
 * that conversation opened, in one page.
 *
 * Why: one Claude Code conversation works several pod sessions (it starts a
 * session per unit of work, its writes open receipts, its teammates share its
 * conversation id). A watcher that long-polls ONE session (synap-bridge's
 * binding) never hears about an approval, a merged PR or a message on the
 * others. Measured 2026-10-28: 41 of the newest 50 sessions were opened by 11
 * conversations, one of them holding 16 open sessions while its bridge watched
 * one; approvals on the 15 others woke nobody. The POD knows which sessions a
 * conversation opened (`metadata.clientKey`, stamped at create), so the pod
 * derives the set — no client keeps a list that could drift.
 *
 * THE SET (one definition, {@link conversationSessionsWhere}): the caller's
 * own sessions (owner floor) that this conversation STARTED — whose client key
 * names it (`…|conv:<harness>:<id>`, any key: the bridge and the agent may
 * hold different keys of one person), receipts included — UNION the sessions
 * it WORKS NOW: those it holds a LIVE runner row on (`session_runners`, any
 * key and process; live = THE runner rule, `runnerLiveSql`). A teammate
 * lane's session is started under its lead's conversation key or none, so
 * without the second half a person's room post to that lane reached no
 * conversation (sessions cockpit C3, M5). Open, or
 * closed in the last {@link CONVERSATION_CLOSED_GRACE_HOURS} h (a proposal is
 * often decided after its session closed). Newest first, at most
 * {@link CONVERSATION_SESSIONS_MAX}.
 *
 * Only a conversation the client NAMED counts (`X-Synap-Conversation`,
 * `parseRunnerClientKey`): a pod-minted MCP session id or a key-scoped client
 * has no conversation a person could reopen, so it gets `null` (the door says
 * so) — never an empty page.
 *
 * Kinds: every kind but `stage_moved`, which is per-session state (a
 * `knownStage` per session); asked for, it is listed in `notCovered`.
 * Each event carries `session` ({id, title}) — which piece of work it is about.
 * Same exclusive `since` cursor and same floor semantics as one session.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  focusSessions,
  sessionRunners,
  and,
  desc,
  eq,
  gt,
  inArray,
  or,
  drizzleSql,
  clientKeyConversationSql,
  runnerLiveSql,
} from "@synap/database";
import {
  isWakeWorthy,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  OUTCOME_FACT_KINDS,
  listSessionChanges,
  readSessionOutcomeFacts,
  type SessionChangeEvent,
  type SessionChangeKind,
} from "./session-changes.js";
import { parseRunnerClientKey } from "./session-runners.js";
import { OPEN_SESSION_STATUSES } from "./session-statuses.js";
import {
  SESSION_ANSWERS_DEFAULT_LIMIT,
  SESSION_ANSWERS_MAX_LIMIT,
} from "./list-session-answers.js";

const logger = createLogger({ module: "conversation-changes" });

/** Sessions of one conversation read per page (newest first). */
export const CONVERSATION_SESSIONS_MAX = 25;
/** A session closed this recently is still watched (late decisions). */
export const CONVERSATION_CLOSED_GRACE_HOURS = 24;

export type ConversationChangeEvent = SessionChangeEvent & {
  session: { id: string; title: string };
};

export interface ConversationChangesPage {
  scope: "conversation";
  /** `<harness>:<id>` — the conversation the request named. */
  conversation: string;
  /** The sessions read, newest first. */
  sessions: Array<{ id: string; title: string; status: string }>;
  since: string | null;
  events: ConversationChangeEvent[];
  nextSince: string | null;
  hasMore: boolean;
  /** Kinds asked for that this scope does not report (`stage_moved`). */
  notCovered: SessionChangeKind[];
}

/** `<harness>:<id>` of a client key, or null when it names no conversation. */
export function namedConversationOf(
  clientKey: string | null | undefined
): string | null {
  const parsed = parseRunnerClientKey(clientKey);
  return parsed ? `${parsed.harness}:${parsed.conversationId}` : null;
}

/**
 * THE set of sessions a conversation belongs to, as one WHERE on
 * `focus_sessions`: those it STARTED (`metadata.clientKey` names it) ∪ those
 * it holds a LIVE runner on. `conversation` is `<harness>:<id>`. The owner
 * floor is the caller's; this adds no floor of its own.
 *
 * Both arms are index probes, so Postgres ORs two bitmaps instead of walking
 * every session of the person (54k on the founder's pod: 80 ms a read, the
 * feed's 10.6% of database time before 0504):
 *   - started: the key's conversation, `clientKeyConversationSql` (the
 *     expression index 0504 holds; everything after the FIRST `|conv:`, the
 *     split `parseRunnerClientKey` makes);
 *   - works now: `id = ANY(ARRAY(<live runner session ids>))`, computed once
 *     per query (an InitPlan) and probed on the primary key. Not `EXISTS` or
 *     `IN (subquery)`: under an OR both stay a per-row filter, which is what
 *     forced the walk.
 */
export function conversationSessionsWhere(conversation: string, now?: Date) {
  const colon = conversation.indexOf(":");
  const harness = conversation.slice(0, colon);
  const conversationId = conversation.slice(colon + 1);
  return or(
    drizzleSql`${clientKeyConversationSql(focusSessions.metadata)} = ${conversation}`,
    colon > 0
      ? drizzleSql`${focusSessions.id} = ANY(ARRAY(SELECT ${sessionRunners.sessionId} FROM ${sessionRunners} WHERE ${sessionRunners.harness} = ${harness} AND ${sessionRunners.conversationId} = ${conversationId} AND ${runnerLiveSql("session_runners", { now: now ?? new Date() })}))`
      : drizzleSql`false`
  );
}

/** The sessions a conversation started or works now that are worth watching. */
export async function listConversationSessions(p: {
  userId: string;
  conversation: string;
  now?: Date;
}): Promise<Array<{ id: string; title: string; status: string }>> {
  return (await readConversationSessions(p)).map(({ id, title, status }) => ({
    id,
    title,
    status,
  }));
}

/** {@link listConversationSessions} plus the outputs (their declared PRs). */
async function readConversationSessions(p: {
  userId: string;
  conversation: string;
  now?: Date;
}): Promise<
  Array<{
    id: string;
    title: string;
    status: string;
    expectedOutputs: unknown;
    createdAt: Date;
  }>
> {
  const graceStart = new Date(
    (p.now ?? new Date()).getTime() -
      CONVERSATION_CLOSED_GRACE_HOURS * 3_600_000
  );
  const rows = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      status: focusSessions.status,
      expectedOutputs: focusSessions.expectedOutputs,
      createdAt: focusSessions.createdAt,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, p.userId),
        conversationSessionsWhere(p.conversation, p.now),
        or(
          inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
          gt(focusSessions.updatedAt, graceStart)
        )
      )
    )
    // SESSION-KIND-LENS-EXEMPT: one conversation's own sessions, every kind (its receipts carry its proposals); ids + titles for a watcher, never a page.
    .orderBy(desc(focusSessions.updatedAt))
    .limit(CONVERSATION_SESSIONS_MAX);
  return rows.map((r) => ({
    id: r.id,
    title: resolveSessionTitle(r),
    status: r.status,
    expectedOutputs: r.expectedOutputs,
    createdAt: r.createdAt,
  }));
}

/**
 * The rows {@link listSessionSetChanges} reads for a set of session ids the
 * caller already holds (a computer's offered sessions), owner-floored: an id
 * that is not the person's own session is dropped, never read.
 */
export async function readSessionSetRows(p: {
  userId: string;
  ids: readonly string[];
}): Promise<SetSession[]> {
  if (p.ids.length === 0) return [];
  const rows = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      expectedOutputs: focusSessions.expectedOutputs,
      createdAt: focusSessions.createdAt,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, p.userId),
        inArray(focusSessions.id, [...p.ids])
      )
    );
  return rows.map((r) => ({
    id: r.id,
    title: resolveSessionTitle(r),
    expectedOutputs: r.expectedOutputs,
    createdAt: r.createdAt,
  }));
}

export async function listConversationChanges(p: {
  userId: string;
  /** `<harness>:<id>` (see {@link namedConversationOf}). */
  conversation: string;
  kinds: ReadonlySet<SessionChangeKind>;
  since?: Date | null;
  floor?: Date | null;
  skipPickedUp?: boolean;
  roomSince?: Date | null;
  limit?: number;
  /** The reading key's agent user (null: a person): the `wake` verdict's viewer. */
  viewerAgentUserId?: string | null;
  /** Called with the set once it is known, before its changes are read. */
  onSessions?: (ids: readonly string[]) => void;
}): Promise<ConversationChangesPage> {
  const notCovered: SessionChangeKind[] = p.kinds.has("stage_moved")
    ? ["stage_moved"]
    : [];
  const kinds = new Set([...p.kinds].filter((k) => k !== "stage_moved"));
  const set = await readConversationSessions({
    userId: p.userId,
    conversation: p.conversation,
  });
  const sessions = set.map(({ id, title, status }) => ({ id, title, status }));
  p.onSessions?.(sessions.map((s) => s.id));
  const viewer = p.viewerAgentUserId ?? null;
  const page = await listSessionSetChanges({
    sessions: set,
    userId: p.userId,
    kinds,
    since: p.since ?? null,
    floor: p.floor ?? null,
    ...(p.skipPickedUp !== undefined ? { skipPickedUp: p.skipPickedUp } : {}),
    ...(p.roomSince !== undefined ? { roomSince: p.roomSince } : {}),
    limit: p.limit,
    viewerOf: () => viewer,
  });
  return {
    scope: "conversation",
    conversation: p.conversation,
    sessions,
    since: p.since ? p.since.toISOString() : null,
    ...page,
    notCovered,
  };
}

/** A session of a watched set, as {@link listSessionSetChanges} reads it. */
export interface SetSession {
  id: string;
  title: string;
  expectedOutputs: unknown;
  createdAt: Date;
}

/**
 * The change feed over a SET of sessions, merged into one page: what the
 * conversation scope reads for the sessions a conversation opened, and the
 * computer scope (`waitForComputerWakes`) for the sessions a computer's
 * waker is offered. Same exclusive cursor and floor semantics as one
 * session. `viewerOf` names, per session, the agent whose `wake` verdict an
 * event carries (null: a person).
 */
export async function listSessionSetChanges(p: {
  sessions: readonly SetSession[];
  userId: string;
  /** Per-session state kinds (`stage_moved`) are the caller's to leave out. */
  kinds: ReadonlySet<SessionChangeKind>;
  since?: Date | null;
  floor?: Date | null;
  skipPickedUp?: boolean;
  roomSince?: Date | null;
  limit?: number;
  viewerOf: (sessionId: string) => string | null;
}): Promise<{
  events: ConversationChangeEvent[];
  nextSince: string | null;
  hasMore: boolean;
}> {
  const set = p.sessions;
  const kinds = p.kinds;
  const since = p.since ? p.since.toISOString() : null;
  const floor = since ?? (p.floor ? p.floor.toISOString() : null);
  if (set.length === 0 || kinds.size === 0) {
    return { events: [], nextSince: floor, hasMore: false };
  }

  // One read per session, each cursored on the same `since`: `at` is one axis
  // (millisecond ISO) for every session, so the merged page keeps the same
  // exclusive-cursor contract — every unreturned event is newer than the
  // merged page's last `at`, because each session's page is its oldest. The
  // facts about declared outcomes are the exception: ONE read for the whole
  // set (`readSessionOutcomeFacts`; per session it was the feed's costliest
  // read, the same day of facts walked once per session).
  const limit = Math.max(
    1,
    Math.min(
      p.limit ?? SESSION_ANSWERS_DEFAULT_LIMIT,
      SESSION_ANSWERS_MAX_LIMIT
    )
  );
  const perSession = new Set(
    [...kinds].filter(
      (k) => !(OUTCOME_FACT_KINDS as readonly string[]).includes(k)
    )
  );
  const [pages, outcomeFacts] = await Promise.all([
    perSession.size === 0
      ? []
      : Promise.all(
          set.map((s) =>
            listSessionChanges({
              sessionId: s.id,
              userId: p.userId,
              kinds: perSession,
              since: p.since ?? null,
              floor: p.floor ?? null,
              ...(p.skipPickedUp !== undefined
                ? { skipPickedUp: p.skipPickedUp }
                : {}),
              ...(p.roomSince !== undefined ? { roomSince: p.roomSince } : {}),
              limit: p.limit,
              viewerAgentUserId: p.viewerOf(s.id),
            }).then((page) => ({ s, page }))
          )
        ),
    readSessionOutcomeFacts({
      sessions: set,
      userId: p.userId,
      kinds,
      floor,
      limit,
    }),
  ]);
  let sourceHasMore = false;
  const merged: ConversationChangeEvent[] = [];
  for (const { s, page } of pages) {
    // Listed a moment ago and owner-floored: a null here is a session that
    // went away between the two reads, not a failure.
    if (!page) {
      logger.debug({ sessionId: s.id }, "watched session vanished");
      continue;
    }
    sourceHasMore ||= page.hasMore;
    for (const e of page.events) {
      merged.push({ ...e, session: { id: s.id, title: s.title } });
    }
  }
  const titleOf = new Map(set.map((s) => [s.id, s.title]));
  sourceHasMore ||= outcomeFacts.hasMore;
  for (const f of outcomeFacts.events) {
    merged.push({
      ...f.event,
      // THE wake rule, as `listSessionChanges` stamps it on its own events.
      wake: isWakeWorthy(f.event, { agentUserId: p.viewerOf(f.sessionId) }),
      session: { id: f.sessionId, title: titleOf.get(f.sessionId) ?? "" },
    });
  }
  merged.sort((x, y) =>
    x.at < y.at ? -1 : x.at > y.at ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0
  );
  const events = merged.slice(0, limit);
  const hasMore = sourceHasMore || merged.length > limit;
  const lastAt = events.length ? events[events.length - 1]!.at : null;
  // An empty page with nothing behind it moves past the facts it read.
  const nextSince =
    lastAt === null
      ? (!hasMore && outcomeFacts.readThrough) || floor
      : !since && floor && !hasMore && floor > lastAt
        ? floor
        : lastAt;
  return { events, nextSince, hasMore };
}
