/**
 * SESSION LIVENESS — the two facts "is an agent working on this right now?"
 * reads (founder decision D1, 2026-10-04: an IS turn in flight OR any session
 * activity in the last `SESSION_WORKING_WINDOW_MS`), for MANY sessions in one
 * batched read.
 *
 * ONE function, two doors, so they cannot disagree:
 *   - `focusSessions.activity` / `runs.get` → `live` on the activity wire
 *     (the session page's header mark + Now line);
 *   - `focusSessions.list` rows (under `nextMove: true`) → `live` on each row
 *     (the session list marks, browser and relay).
 * The RULE over these facts is `isSessionWorkingNow`
 * (`@synap-core/types/run-activity`); this file only measures.
 *
 * ── Sources (the activity read's own sources, at row grain) ────────────────
 *   turns     — `chat_turns` in the session's room: any `running` turn is the
 *               in-flight fact; `updated_at` moves on every frame a turn
 *               appends and on its finish.
 *   events    — `events.session_id` `.completed` writes through
 *               `eventVisibleWhere`, excluding session-row bookkeeping that is
 *               not a lifecycle bookend (a reaper stamping `stale` is not an
 *               agent working — same exclusion the activity read makes).
 *   proposals — filed or decided under the session, through the shared floor.
 *   asks      — owed slots handed back (`owedSince`), off the row itself.
 *   notes     — agent messages posted in the room.
 *
 * ── The runners (`runner`, finding 6a5973e9) ───────────────────────────────
 * Not activity: what the session's `session_runners` rows say. `live` = one
 * is live now (`runnerLiveSql`, the one rule); `ended` = the NEWEST run (by
 * its last word: seen, state change or replacement) said `ended` or was
 * replaced (the run fence), with its verdict, exit code and the session's
 * declared deliverables at read time. Two rows with the same last word: the
 * one still holding the session (not fenced, not ended) first, then the
 * newer run (`run_epoch`). A run that only went quiet is not an end. A
 * subagent's rows (`*-subagent`) run inside their lead's process and are
 * never read. An agent's WORK event on the session newer than the end (a
 * write through another door: the agent is back at it) undoes the end; it is
 * read bounded, from the earliest end of the page. The working rule reads
 * it: a run that ended wins over the activity window (`sessionRunEnded`,
 * `@synap-core/types/run-activity`).
 *
 * ── The agent's own clock (`lastAgentWorkAt`) ──────────────────────────────
 * `lastAt` is ANY activity: a person approving a proposal, or the agent's own
 * question, moves it. The card's "an agent is at work" must be the needs-you
 * rule's Working clock instead (`sessionLastAgentWorkSql`, the SQL twin's own
 * measure: agent evidence of work, never the asking, never a human act), so
 * the card and the rule's Working fold can never disagree (rv-be-needs M6).
 * It is measured over the session's whole history: `since` does not bound it.
 *
 * ── EMPTY vs FAILED ────────────────────────────────────────────────────────
 * A session with no activity reads `{ turnInFlight: false, lastAt: null }`. A
 * read that THROWS reads `null` for every session it covered — never a quiet
 * session — and the state mark then says "not measured".
 */

import {
  db,
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  min,
  notInArray,
  or,
  drizzleSql as sql,
  chatTurns,
  focusSessions,
  messages,
  MessageAuthorType,
  proposals,
  runnerLiveSql,
  sessionActivity,
  sessionRunners,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { createLogger } from "@synap-core/core";
import type {
  RunEndLabelKey,
  SessionActivityLive,
  SessionLiveEnd,
  SessionRunEnd,
  SessionRunnerFacts,
} from "@synap-core/types/run-activity";
import { NEEDS_YOU_ASKING_EVENT_TYPES } from "@synap-core/types/needs-you/rule";
import { isDeliverableDelivered } from "@synap-core/types/units";
import type { ExpectedOutput } from "@synap/playbooks";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import { proposalUserFloor } from "../../routers/proposals/scope-conditions.js";
import { isOwedSlot } from "../focus-sessions/owed-outputs.js";
import { readSessionAgentWorkAt } from "./session-work-clock.js";

const logger = createLogger({ module: "session-liveness" });

/** The session-row fields the read needs — every list row and the activity read carry them. */
export interface LivenessSession {
  id: string;
  channelId: string | null;
  /**
   * The row's `expected_outputs`: the asks source, and how an ended run left
   * the declared deliverables (`declaredOutputsState`). Required, so no door
   * forgets it and reads an ended run's deliverables as unread.
   */
  expectedOutputs: unknown;
  startedAt?: Date | string | null;
  /** When the row was created; read from the table when a caller omits it. */
  createdAt?: Date | string | null;
}

export interface LivenessReader {
  userId: string;
  roster: boolean;
}

/**
 * THE session activity rule, one copy (finding fb460e5e). Among the
 * `.completed` events recorded in a session, an event about the session row
 * itself (a `sessionSubjects` subject) is activity only for a
 * `lifecycleActions` verb; its other events (progress stamps, status
 * bookkeeping) are not.
 *
 * Two readers apply it, each with its own subject test, left as they were:
 *   - the liveness read, through the `session_activity` projection: SQL
 *     cannot import it, so the migration's triggers and backfill copy it
 *     (`subject_type IN (…)`, `split_part(type, '.', 2) NOT IN (…)`), held
 *     equal by the tripwire `event-projections-parity`;
 *   - the activity feed (`./session-activity.ts`): a session subject by its
 *     `subject_type` OR its event type's prefix, the action being the type's
 *     next-to-last segment.
 * The two tests differ for an event whose type prefix and `subject_type`
 * disagree, or whose type has a dotted subject; they share the lists, not
 * the test, until one is shown to be the other.
 */
export const SESSION_ACTIVITY_RULE = {
  lifecycleActions: [
    "create",
    "start",
    "close",
    "complete",
    "cancel",
    "revert",
  ],
  sessionSubjects: ["focus_session", "session"],
} as const;

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * How far an event recorded under a session may predate the session's
 * `created_at`: the event that triggered a playbook run is stamped with the
 * run's session after the session exists (`backStampEventSession`), so it is
 * as old as the queue's delay (team pod, 30 Nov 2026: 5 of 33,580 session
 * events before `created_at`, at most 14 s). `started_at` is no floor: a
 * planned session's first move resets it (41 events predated it).
 */
export const SESSION_ACTIVITY_LEAD_MS = 24 * 60 * 60 * 1000;

/**
 * How long after its end a run's OWN agent's writes are still its closing
 * writes, not a return. A runner's `ended` is dated when its request STARTED
 * (`runWithClientKey` stamps `reportedAt` on entry), so the writes of the
 * request that says `ended` (a last update_session, post, complete) are
 * recorded after that end. Events carry no request id (`correlation_id` is
 * per domain action), so the only fact that tells them apart from a return is
 * who wrote them and when: the ending run's agent within this grace is its
 * closing; another agent at any time, or the same agent after it, is back at
 * the work. Two minutes outlasts any one tool call; a same-agent return
 * inside it that reports its state moves the runner row itself.
 */
export const RUN_END_OWN_WRITES_GRACE_MS = 2 * 60 * 1000;

/**
 * The time floor of the events read when the caller gives no `since`: the
 * earliest `created_at` of the sessions, less {@link SESSION_ACTIVITY_LEAD_MS}.
 * A constant, so the planner excludes the `events` chunks before it instead of
 * planning every one. Read from the table only when a row does not carry it.
 * No creation time known (no row, or none dated) cuts nothing: the epoch.
 */
async function eventsFloor(
  sessions: readonly LivenessSession[],
  ids: readonly string[]
): Promise<Date> {
  const carried = sessions.map((s) => toTime(s.createdAt));
  let earliest: number | null;
  if (carried.every((t): t is number => t !== null)) {
    earliest = Math.min(...carried);
  } else {
    const [row] = await db
      .select({ at: min(focusSessions.createdAt) })
      .from(focusSessions)
      .where(inArray(focusSessions.id, [...ids]));
    earliest = toTime(row?.at ?? null);
  }
  return new Date(earliest === null ? 0 : earliest - SESSION_ACTIVITY_LEAD_MS);
}

/** The newest owed-slot hand-back on the row — the `asks` source. */
function newestAsk(session: LivenessSession): number | null {
  const slots = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  let newest: number | null = null;
  for (const slot of slots) {
    if (!slot || typeof slot !== "object" || !isOwedSlot(slot, slots)) {
      continue;
    }
    if (typeof slot.label !== "string" || !slot.label.trim()) continue;
    const since = (slot as { owedSince?: unknown }).owedSince;
    const t =
      typeof since === "string" && since.trim()
        ? toTime(since)
        : toTime(session.startedAt ?? null);
    if (t !== null && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/**
 * The session's declared deliverables, as an ended run left them: `met` when
 * every required one (the agent's: not the person's own, not withdrawn, not
 * optional) is delivered (`isDeliverableDelivered`, the packet's own rule:
 * done, or decided by the person's answer); `none` when none is declared;
 * null when the caller's row did not carry them.
 */
export function declaredOutputsState(
  expectedOutputs: unknown
): SessionRunEnd["outputs"] {
  if (expectedOutputs === undefined) return null;
  const slots = Array.isArray(expectedOutputs)
    ? (expectedOutputs as ExpectedOutput[])
    : [];
  const required = slots.filter(
    (o) =>
      !!o &&
      typeof o === "object" &&
      o.owner !== "human" &&
      o.retiredAt == null &&
      o.optional !== true
  );
  if (required.length === 0) return "none";
  return required.every((o) => isDeliverableDelivered(o)) ? "met" : "unmet";
}

/**
 * An ended run as a door prints it, with the KEY of its words (status
 * `run_<result>`) and the run's own `reason`: the reader resolves them in its
 * own language (`resolveRunEndLabel`, en and fr: "Ended: blocked (<reason>)",
 * or `resolveStatusLabel(labelKey)` without one), so no door hands English
 * text and no reader re-derives the words. null stays null.
 */
export function endedWithLabelKey(
  end: SessionLiveEnd | null
): (SessionLiveEnd & { labelKey: RunEndLabelKey }) | null {
  return end ? { ...end, labelKey: `run_${end.result}` } : null;
}

/** A runners read row: the session's newest run, and whether any runner is live. */
interface RunnerRow {
  sessionId: string;
  state: string | null;
  verdict: string | null;
  /** Why, with the verdict (0537). */
  verdictReason: string | null;
  exitCode: string | null;
  stateSince: Date | string | null;
  fencedAt: Date | string | null;
  anyLive: boolean | null;
  /** The newest run's agent: its writes just after the end are its closing. */
  agentUserId: string | null;
}

/** The session's runner facts from its one row (none = no runner ever). */
function runnerFactsOf(
  row: RunnerRow | undefined,
  session: LivenessSession
): SessionRunnerFacts {
  if (!row) return { live: false, ended: null };
  const live = row.anyLive === true;
  const replaced = row.fencedAt != null;
  if (live || (row.state !== "ended" && !replaced)) {
    return { live, ended: null };
  }
  const at = toTime(replaced ? row.fencedAt : row.stateSince);
  return {
    live,
    ended: {
      at: at === null ? null : new Date(at),
      verdict: row.verdict ?? null,
      reason: row.verdictReason ?? null,
      exitCode: row.exitCode ?? null,
      outputs: declaredOutputsState(session.expectedOutputs),
    },
  };
}

/** A session whose newest run ended: when, and which agent ran it. */
interface RunEnd {
  at: number;
  agentUserId: string | null;
}

/**
 * The sessions whose end an agent's WORK undid: an event on THAT session
 * (never another's), by an agent, that is not the asking itself (the work
 * clock's own events term, `sessionLastAgentWorkSql`), newer than the end,
 * and not the ending run's own closing writes (its agent within
 * {@link RUN_END_OWN_WRITES_GRACE_MS} of the end). Read from the earliest end
 * of the page: a constant lower bound, so the `events` hypertable plans only
 * the chunks since then. THROWS on a failed read: the caller says what it
 * means.
 */
async function readWorkAfterEnd(
  ended: ReadonlyMap<string, RunEnd>
): Promise<Set<string>> {
  const floor = Math.min(...[...ended.values()].map((e) => e.at));
  const rows = await readEvents({ since: new Date(floor) }, (ev) =>
    db
      .select({
        sessionId: ev.c.sessionId,
        agentUserId: ev.c.agentUserId,
        at: max(ev.c.timestamp),
      })
      .from(ev.from)
      .where(
        and(
          ev.where,
          inArray(ev.c.sessionId, [...ended.keys()]),
          isNotNull(ev.c.agentUserId),
          notInArray(ev.c.type, [...NEEDS_YOU_ASKING_EVENT_TYPES])
        )
      )
      .groupBy(ev.c.sessionId, ev.c.agentUserId)
  );
  const back = new Set<string>();
  for (const r of rows) {
    const end = r.sessionId ? ended.get(r.sessionId) : undefined;
    const at = toTime(r.at);
    if (!end || at === null || at <= end.at) continue;
    const own = end.agentUserId !== null && r.agentUserId === end.agentUserId;
    if (!own || at > end.at + RUN_END_OWN_WRITES_GRACE_MS) {
      back.add(r.sessionId!);
    }
  }
  return back;
}

/**
 * The newest visible activity of each session, off `session_activity`
 * (0548: the newest activity per session, writer, space and focus-session
 * subject, the columns the floor reads; its trigger applies the activity
 * rule, SESSION_ACTIVITY_RULE). Every event of a key is visible or none
 * is, so the max over the visible keys is the max over the visible events.
 *
 * KEY LOOKUPS, never a join: the projection's pointers are read first, then
 * their events by `id IN` and `timestamp IN` inside the window and the
 * floor. A join from the projection to `events` on (id, timestamp) is
 * planned as a hash join over every event of the window (304 ms for ONE
 * session on the founder's pod, 460 ms mean live; finding 3a0635ad); the
 * value lists let TimescaleDB exclude chunks and use the timestamp index and
 * the id bloom (9 ms for 40 events under a generic plan). `event_at` is read
 * as text: `events.timestamp` keeps microseconds, a Date only milliseconds.
 */
async function readActivityAt(
  reader: LivenessReader,
  ids: readonly string[],
  eventFloor: Date
): Promise<Array<{ sessionId: string | null; at: Date | string | null }>> {
  const pointers = await db
    .select({
      eventId: sessionActivity.eventId,
      eventAt: sql<string>`${sessionActivity.eventAt}::text`,
    })
    .from(sessionActivity)
    .where(
      and(
        inArray(sessionActivity.sessionId, [...ids]),
        gte(sessionActivity.eventAt, eventFloor)
      )
    );
  if (pointers.length === 0) return [];
  return readEvents({ since: eventFloor }, (ev) =>
    db
      .select({ sessionId: ev.c.sessionId, at: max(ev.c.timestamp) })
      .from(ev.from)
      .where(
        and(
          ev.where,
          inArray(
            ev.c.id,
            pointers.map((p) => p.eventId)
          ),
          // Raw parameters, not inArray: the column's encoder would turn a
          // value into an ISO string at millisecond precision.
          sql`${ev.c.timestamp} IN (${sql.join(
            [...new Set(pointers.map((p) => p.eventAt))].map(
              (at) => sql`${at}::timestamptz`
            ),
            sql`, `
          )})`,
          eventVisibleWhere({ userId: reader.userId, roster: reader.roster })
        )
      )
      .groupBy(ev.c.sessionId)
  );
}

/**
 * Liveness for each session, keyed by id. Every id in `sessions` is present:
 * the facts, or `null` when the read failed.
 *
 * `since` BOUNDS the activity sources to `>= since` (index-backed range scans
 * instead of each session's whole history) — for a caller that only asks
 * "working now" (`signals` Happening, with `since = now − window`). The
 * `isSessionWorkingNow` answer is unchanged by it; `lastAt` is then null for
 * a session with no activity since then (an owed slot's hand-back, read off
 * the row, still counts). The running-turn fact is never bounded.
 *
 * With no `since`, the events read (a hypertable: unbounded, it plans every
 * chunk) still takes a constant floor, the earliest session's creation less
 * {@link SESSION_ACTIVITY_LEAD_MS} ({@link eventsFloor}). `lastAt` is
 * unchanged by it as long as no event is recorded under a session more than
 * that long before the session was created (an import that backdates events
 * into an existing session would be cut). The other sources take no floor: a
 * session can borrow an existing room (`channelId` on start), whose agent
 * messages are its notes however old, as the activity read counts them.
 */
export async function loadSessionLiveness(
  reader: LivenessReader,
  sessions: readonly LivenessSession[],
  opts: { since?: Date } = {}
): Promise<Map<string, SessionActivityLive | null>> {
  const since = opts.since;
  const out = new Map<string, SessionActivityLive | null>();
  if (sessions.length === 0) return out;

  const ids = sessions.map((s) => s.id);
  const channelIds = [
    ...new Set(
      sessions.map((s) => s.channelId).filter((c): c is string => !!c)
    ),
  ];

  try {
    const eventFloor = since ?? (await eventsFloor(sessions, ids));
    const [
      turnRows,
      runningRows,
      eventRows,
      proposalRows,
      noteRows,
      workRows,
      runnerRows,
    ] = await Promise.all([
      channelIds.length
        ? db
            .select({
              channelId: chatTurns.channelId,
              at: max(chatTurns.updatedAt),
            })
            .from(chatTurns)
            .where(
              and(
                inArray(chatTurns.channelId, channelIds),
                since ? gte(chatTurns.updatedAt, since) : undefined
              )
            )
            .groupBy(chatTurns.channelId)
        : Promise.resolve([]),
      channelIds.length
        ? db
            .select({
              channelId: chatTurns.channelId,
              id: chatTurns.id,
              startedAt: chatTurns.startedAt,
            })
            .from(chatTurns)
            .where(
              and(
                inArray(chatTurns.channelId, channelIds),
                eq(chatTurns.status, "running")
              )
            )
        : Promise.resolve([]),
      readActivityAt(reader, ids, eventFloor),
      db
        .select({
          sessionId: proposals.sessionId,
          at: sql<
            Date | string | null
          >`max(greatest(${proposals.createdAt}, coalesce(${proposals.reviewedAt}, ${proposals.createdAt})))`,
        })
        .from(proposals)
        .where(
          and(
            inArray(proposals.sessionId, ids),
            since
              ? or(
                  gte(proposals.createdAt, since),
                  gte(proposals.reviewedAt, since)
                )
              : undefined,
            proposalUserFloor(reader.userId)
          )
        )
        .groupBy(proposals.sessionId),
      channelIds.length
        ? db
            .select({
              channelId: messages.channelId,
              at: max(messages.timestamp),
            })
            .from(messages)
            .where(
              and(
                inArray(messages.channelId, channelIds),
                since ? gte(messages.timestamp, since) : undefined,
                eq(messages.authorType, MessageAuthorType.AI_AGENT),
                isNull(messages.deletedAt)
              )
            )
            .groupBy(messages.channelId)
        : Promise.resolve([]),
      readSessionAgentWorkAt(ids),
      // Each session's NEWEST run (its last word: seen, a state change, a
      // replacement) and whether any of its runners is live: one row per
      // session. A failed read is `runner: null` on every session (nothing
      // claimed from it, the activity facts stand), never "no runner".
      db
        .selectDistinctOn([sessionRunners.sessionId], {
          sessionId: sessionRunners.sessionId,
          state: sessionRunners.state,
          verdict: sessionRunners.verdict,
          verdictReason: sessionRunners.verdictReason,
          exitCode: sessionRunners.exitCode,
          stateSince: sessionRunners.stateSince,
          fencedAt: sessionRunners.fencedAt,
          agentUserId: sessionRunners.agentUserId,
          anyLive: sql<boolean>`bool_or(${runnerLiveSql()}) OVER (PARTITION BY ${sessionRunners.sessionId})`,
        })
        .from(sessionRunners)
        .where(
          and(
            inArray(sessionRunners.sessionId, ids),
            sql`${sessionRunners.harness} NOT LIKE '%-subagent'`
          )
        )
        .orderBy(
          sessionRunners.sessionId,
          sql`greatest(${sessionRunners.lastSeenAt}, coalesce(${sessionRunners.stateSince}, ${sessionRunners.lastSeenAt}), coalesce(${sessionRunners.fencedAt}, ${sessionRunners.lastSeenAt})) DESC`,
          // The same last word (a fence stamped at the instant the new run
          // claims): the run still holding the session, then the newer run.
          sql`(${sessionRunners.fencedAt} IS NULL AND ${sessionRunners.state} IS DISTINCT FROM 'ended') DESC`,
          sql`${sessionRunners.runEpoch} DESC NULLS LAST`
        )
        .then((rows): RunnerRow[] | null => rows as RunnerRow[])
        .catch((err: unknown): null => {
          logger.warn(
            { err, sessions: ids.length },
            "session liveness: runners read failed"
          );
          return null;
        }),
    ]);

    const byChannel = (rows: Array<{ channelId: string; at: unknown }>) =>
      new Map(
        rows.map((r) => [r.channelId, toTime(r.at as Date | string | null)])
      );
    const bySession = (
      rows: Array<{ sessionId: string | null; at: unknown }>
    ) =>
      new Map(
        rows
          .filter((r): r is { sessionId: string; at: unknown } => !!r.sessionId)
          .map((r) => [r.sessionId, toTime(r.at as Date | string | null)])
      );
    const turnAt = byChannel(turnRows);
    const noteAt = byChannel(noteRows);
    const eventAt = bySession(eventRows);
    const proposalAt = bySession(proposalRows);
    const runnerOf = runnerRows
      ? new Map(runnerRows.map((r) => [r.sessionId, r]))
      : null;
    const runnerFacts = new Map<string, SessionRunnerFacts | null>();
    for (const s of sessions) {
      runnerFacts.set(
        s.id,
        runnerOf ? runnerFactsOf(runnerOf.get(s.id), s) : null
      );
    }
    // An agent's work event newer than the end undoes it (the agent is back
    // at it through another door), except the ending run's own closing writes
    // (`readWorkAfterEnd`). Read only for the sessions that ended, from the
    // earliest end. A failed read claims no end: `runner: null` on those
    // sessions, the activity facts stand.
    const endedAt = new Map<string, RunEnd>();
    for (const [id, f] of runnerFacts) {
      const at = f?.ended ? toTime(f.ended.at) : null;
      if (at !== null) {
        endedAt.set(id, {
          at,
          agentUserId: runnerOf?.get(id)?.agentUserId ?? null,
        });
      }
    }
    if (endedAt.size > 0) {
      const back = await readWorkAfterEnd(endedAt).catch(
        (err: unknown): null => {
          logger.warn(
            { err, sessions: endedAt.size },
            "session liveness: work-after-end read failed"
          );
          return null;
        }
      );
      for (const id of endedAt.keys()) {
        const f = runnerFacts.get(id)!;
        if (back === null) runnerFacts.set(id, null);
        else if (back.has(id)) {
          runnerFacts.set(id, { live: f.live, ended: null });
        }
      }
    }

    for (const s of sessions) {
      const running = s.channelId
        ? runningRows
            .filter((r) => r.channelId === s.channelId)
            .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]
        : undefined;
      const candidates = [
        s.channelId ? turnAt.get(s.channelId) : null,
        s.channelId ? noteAt.get(s.channelId) : null,
        eventAt.get(s.id),
        proposalAt.get(s.id),
        newestAsk(s),
      ].filter((t): t is number => typeof t === "number");
      const last = candidates.length ? Math.max(...candidates) : null;
      out.set(s.id, {
        turnInFlight: !!running,
        turnId: running?.id ?? null,
        since: running?.startedAt ?? null,
        lastAt: last === null ? null : new Date(last),
        lastAgentWorkAt: workRows.get(s.id) ?? null,
        runner: runnerFacts.get(s.id) ?? null,
      });
    }
  } catch (err) {
    logger.warn({ err, sessions: ids.length }, "session liveness read failed");
    for (const id of ids) out.set(id, null);
  }
  return out;
}
