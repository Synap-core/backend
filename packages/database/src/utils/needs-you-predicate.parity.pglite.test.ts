/**
 * PARITY: the needs-you SQL (`needsYouSlotClassSql`, the reapers and counts)
 * answers exactly what THE rule answers — `classifyOwedAsk`
 * (`@synap-core/types/needs-you/rule`, decision E).
 *
 * BEHAVIOURAL, on PGlite: each fixture builds a real session with a real room,
 * turns, proposals and events, runs the rendered SQL against it, and runs the
 * rule over the facts the fixture declares. The fixtures are the inputs where
 * naive spellings DISAGREE — each names what it rules out:
 *   - agent evidence read from `updated_at`, or from a HUMAN post / proposal;
 *   - one evidence source dropped (post, turn, proposal, event);
 *   - the session start not counted (a fresh session read as stopped);
 *   - a closed / failed / cancelled session read as live, or a forming /
 *     scheduled one read as ended (the terminal set, not an open list);
 *   - a person deliverable on a stopped session read as Stopped (only the
 *     agent's own confirm / choose is; a kept-owed ask never is);
 *   - a cause read by truthiness (`askCause: {}`, an array, an empty asker);
 *   - `owedSince` aged off a non-canonical stamp (a SQL cast would THROW on
 *     `0000-00-00`; the rule keeps it);
 *   - a commitment aged into Review later (stakes, a secret, a gate, a relay);
 *   - a PLANNED step (forming, P2) read as owing: every class on it is NULL,
 *     before the machine and commitment arms (a gate, a decision ask no
 *     agent filed, a person deliverable, a stopped session);
 *   - the clocks' time bound (the Stopped cutoff: the page clocks' `since`,
 *     and the per-row reads' default) moving a class: an old clock beside a
 *     recent start must still read live, an old clock beside an old start
 *     stopped; every row runs bounded, per row and through the page clocks.
 *     `started_at` is NOT NULL, as in the schema (0114): a session with no
 *     start is the rule's case only (`rule.test.ts`), never a stored row;
 *   - an ask on ended work that blocks an open PR read as Review later
 *     (lead, 8 Dec 2026: an open PR is live work, it stays in the headline).
 *
 * TEST-ONLY relative import of the authored rule, the
 * `owed-slot-predicate.parity.pglite.test.ts` pattern.
 *
 * WHAT THIS PROVES: SAMENESS on these rows, never that the rule is right
 * (`rule.test.ts` pins the rule).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  needsYouSessionClassSql,
  needsYouSlotClassSql,
  openSessionStoppedSql,
  sessionAgentEventClocks,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
  sessionStoppedOnItsAsksWhere,
  SLOT_ENDS_WITH_SESSION_SQL,
  SLOT_HAS_ASK_SQL,
} from "./needs-you-predicate.js";
import { SESSION_AGENT_CLOCK_SQL } from "../testing/event-projections.js";
import {
  classifyOwedAsk,
  needsYouSessionClass,
  type NeedsYouSlotFacts,
} from "../../../types/src/needs-you/rule.js";
import {
  askEndsWithSession,
  effectiveSlotAsk,
} from "../../../types/src/ask/index.js";

const NOW = new Date("2026-10-27T12:00:00.000Z");
const DAY = 24 * 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
/** A per-row read from here reads every row: the exact clock. */
const EPOCH = new Date(0);

let client: PGlite;
const dialect = new PgDialect();

async function run(sql: SQL): Promise<Array<Record<string, unknown>>> {
  const q = dialect.sqlToQuery(sql);
  return (
    await client.query<Record<string, unknown>>(q.sql, q.params as unknown[])
  ).rows;
}

/** The session side of a fixture: what lives in the database around it. */
interface SessionFixture {
  status?: string;
  startedAt?: string | null;
  /** `updated_at` — must never count. */
  updatedAt?: string;
  agentPostAt?: string;
  humanPostAt?: string;
  turnAt?: string;
  turnRunning?: boolean;
  agentProposalAt?: string;
  humanProposalAt?: string;
  agentEventAt?: string;
  humanEventAt?: string;
  /** The ASKING itself: an agent question post / its `slot_asked` event. */
  agentQuestionAt?: string;
  agentAskEventAt?: string;
  /**
   * An agent post ANOTHER session sent into this room (`sessionPost` stamp, a
   * lead writing to a lane) — must never count as this session's agent.
   */
  coordinationPostAt?: string;
  /** The session holds an open PR outcome (`blocksOpenPr`, folded in TS). */
  blocksOpenPr?: boolean;
}

/** A turn row's `updated_at`: declared, else an old one for a bare running turn. */
function turnTime(s: SessionFixture): string | undefined {
  return s.turnAt ?? (s.turnRunning ? ago(30 * DAY) : undefined);
}

/** The facts the rule reads, as the fixture DECLARES them. */
function factsOf(s: SessionFixture) {
  const newest = (xs: Array<string | undefined>) =>
    xs
      .filter((v): v is string => !!v)
      .sort()
      .pop() ?? null;
  const work = [s.agentPostAt, turnTime(s), s.agentProposalAt, s.agentEventAt];
  return {
    status: s.status ?? "active",
    turnInFlight: !!s.turnRunning,
    lastAgentActivityAt: newest([
      ...work,
      s.agentQuestionAt,
      s.agentAskEventAt,
    ]),
    lastAgentWorkAt: newest(work),
    startedAt: s.startedAt === undefined ? ago(3 * DAY) : s.startedAt,
    blocksOpenPr: s.blocksOpenPr === true,
  };
}

async function insertSession(
  s: SessionFixture,
  slots: unknown[]
): Promise<string> {
  const id = randomUUID();
  const channel = randomUUID();
  const facts = factsOf(s);
  await client.query(
    `insert into focus_sessions (id, status, expected_outputs, channel_id, started_at, updated_at)
     values ($1, $2, $3::jsonb, $4, $5, $6)`,
    [
      id,
      facts.status,
      JSON.stringify(slots),
      channel,
      facts.startedAt,
      s.updatedAt ?? NOW.toISOString(),
    ]
  );
  const msg = (author: string, ts: string, kind = "update") =>
    client.query(
      `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, $3, $4, $5::jsonb)`,
      [
        randomUUID(),
        channel,
        author,
        ts,
        JSON.stringify({ roomPost: { kind } }),
      ]
    );
  if (s.agentPostAt) await msg("ai_agent", s.agentPostAt);
  if (s.humanPostAt) await msg("user", s.humanPostAt);
  if (s.agentQuestionAt) await msg("ai_agent", s.agentQuestionAt, "question");
  if (s.coordinationPostAt)
    await client.query(
      `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, 'ai_agent', $3, $4::jsonb)`,
      [
        randomUUID(),
        channel,
        s.coordinationPostAt,
        JSON.stringify({
          sessionPost: { intent: "fyi", from: { sessionId: randomUUID() } },
        }),
      ]
    );
  if (s.turnAt || s.turnRunning) {
    await client.query(
      `insert into chat_turns (id, channel_id, status, updated_at) values ($1, $2, $3, $4)`,
      [
        randomUUID(),
        channel,
        s.turnRunning ? "running" : "completed",
        turnTime(s),
      ]
    );
  }
  const proposal = (agent: string | null, ts: string) =>
    client.query(
      `insert into proposals (id, session_id, agent_user_id, created_at, status, proposal_type)
       values ($1, $2, $3, $4, 'approved', 'update')`,
      [randomUUID(), id, agent, ts]
    );
  if (s.agentProposalAt) await proposal("agent-1", s.agentProposalAt);
  if (s.humanProposalAt) await proposal(null, s.humanProposalAt);
  const event = (
    agent: string | null,
    ts: string,
    type = "entity.update.completed"
  ) =>
    client.query(
      `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, $3, $4, $5)`,
      [randomUUID(), id, agent, ts, type]
    );
  if (s.agentEventAt) await event("agent-1", s.agentEventAt);
  if (s.humanEventAt) await event(null, s.humanEventAt);
  if (s.agentAskEventAt)
    await event(
      "agent-1",
      s.agentAskEventAt,
      "focus_session.slot_asked.completed"
    );
  return id;
}

async function sqlClass(
  id: string,
  blocksOpenPr = false
): Promise<string | null> {
  const rows = await run(drizzleSql`
    select ${needsYouSlotClassSql("fs", NOW, drizzleSql`${blocksOpenPr}::boolean`)} as c
    from focus_sessions fs, jsonb_array_elements(fs.expected_outputs) as slot
    where fs.id = ${id}::uuid`);
  return (rows[0]?.c as string | null) ?? null;
}

/**
 * The class of every session of a PAGE in ONE query, its agent events read by
 * the joined clocks (`sessionAgentEventClocks`, the many-session readers'
 * form) instead of the per-session `events` reads. `ids` is the clocks'
 * session source as the readers pass it: a list, or a query.
 */
async function sqlClassesOnePage(
  page: ReadonlyArray<{ id: string; blocksOpenPr: boolean }>,
  source: "list" | "query" | "bounded"
): Promise<Map<string, string | null>> {
  const list = (ids: readonly string[]) =>
    drizzleSql.join(
      ids.map((id) => drizzleSql`${id}::uuid`),
      drizzleSql`, `
    );
  const ids = page.map((p) => p.id);
  const blocking = page.filter((p) => p.blocksOpenPr).map((p) => p.id);
  // `bounded` is the count's form: events and posts since the stopped clock.
  const clocks = sessionAgentEventClocks(
    "fs",
    source === "query" ? drizzleSql`SELECT id FROM focus_sessions` : ids,
    source === "bounded"
      ? { since: new Date(NOW.getTime() - 7 * DAY) }
      : undefined
  );
  const blocks =
    blocking.length > 0
      ? drizzleSql`fs.id IN (${list(blocking)})`
      : drizzleSql`false`;
  const rows = await run(drizzleSql`
    select fs.id::text as id,
           ${needsYouSlotClassSql("fs", NOW, blocks, clocks)} as c
    from focus_sessions fs
    left join ${clocks.table} on ${clocks.on},
    jsonb_array_elements(fs.expected_outputs) as slot
    where fs.id in (${list(ids)})`);
  return new Map(
    rows.map((r) => [r.id as string, (r.c as string | null) ?? null])
  );
}

const ASK: NeedsYouSlotFacts = {
  owner: "human",
  owedSince: ago(DAY),
  askedBy: "agent-1",
  ask: { mode: "confirm" },
};

/** Live by default: an agent post an hour ago. */
const LIVE: SessionFixture = { agentPostAt: ago(3_600_000) };

const WORKING_STATES: Array<[string, SessionFixture]> = [
  ["a turn in flight", { ...LIVE, turnRunning: true }],
  ["agent work 1 minute ago", { agentPostAt: ago(60_000) }],
];

const PERSON_DELIVERABLES: Array<[string, NeedsYouSlotFacts]> = [
  ["act", { ...ASK, ask: { mode: "act" } }],
  ["form", { ...ASK, ask: { mode: "form" } }],
  ["provide", { ...ASK, ask: { mode: "provide" } }],
  ["plain", { owner: "human", owedSince: ago(DAY) }],
  [
    "criterion grade",
    {
      owner: "human",
      kind: "criterion",
      criterionKey: "k",
      askedBy: "agent-1",
      ask: { mode: "choose", options: [] },
    },
  ],
  ["kept-owed confirm", { ...ASK, keptOwedAt: ago(DAY) }],
];

const ROWS: ReadonlyArray<{
  rulesOut: string;
  session: SessionFixture;
  slot: NeedsYouSlotFacts;
}> = [
  { rulesOut: "baseline needs you", session: LIVE, slot: ASK },
  // ── not owed ────────────────────────────────────────────────────────────
  {
    rulesOut: "done read as owed",
    session: LIVE,
    slot: { ...ASK, status: "done" },
  },
  {
    rulesOut: "agent slot read as owed",
    session: LIVE,
    slot: { ...ASK, owner: "agent" },
  },
  // An agent's own open deliverable has NO owner (unblocking deletes it, never
  // writes 'agent'): the predicate is NULL, and `NOT NULL` counted it.
  {
    rulesOut: "an open slot with no owner counted as owed (NOT NULL is NULL)",
    session: LIVE,
    slot: { label: "Landing copy", key: "landing-copy" } as NeedsYouSlotFacts,
  },
  {
    rulesOut: "an open slot with a null owner counted as owed",
    session: LIVE,
    slot: { ...ASK, owner: null },
  },
  {
    rulesOut: "retired read as owed",
    session: LIVE,
    slot: { ...ASK, retiredAt: ago(1) },
  },
  // ── the asker ───────────────────────────────────────────────────────────
  {
    rulesOut: "criterion read as asked",
    session: LIVE,
    slot: { owner: "human", criterionKey: "k" },
  },
  {
    rulesOut: "a failed check's old card still listed (decision 472bad3b)",
    session: LIVE,
    slot: {
      owner: "human",
      kind: "criterion",
      criterionKey: "k",
      blockedReason: "decision",
      owedSince: ago(DAY),
      ask: { mode: "choose", options: [] },
    },
  },
  {
    rulesOut: "empty criterion key read as a cause",
    session: LIVE,
    slot: { owner: "human", criterionKey: "" },
  },
  {
    rulesOut: "param read as asked",
    session: LIVE,
    slot: { owner: "human", paramName: "p" },
  },
  {
    rulesOut: "a run's keep-going read as the system's",
    session: LIVE,
    slot: { ...ASK, askCause: { kind: "run" } },
  },
  {
    rulesOut: "an unstamped run cause read as the system's",
    session: LIVE,
    slot: { owner: "human", askCause: { kind: "run" } },
  },
  {
    rulesOut: "system decision read as asked",
    session: LIVE,
    slot: { owner: "human", askCause: { kind: "decision" } },
  },
  {
    rulesOut: "empty asker read as an agent",
    session: LIVE,
    slot: { owner: "human", askCause: { kind: "decision" }, askedBy: "" },
  },
  {
    rulesOut: "agent decision read as system",
    session: LIVE,
    slot: { ...ASK, askCause: { kind: "decision" } },
  },
  {
    rulesOut: "gate read as system",
    session: LIVE,
    slot: { owner: "human", askCause: { kind: "gate" } },
  },
  {
    rulesOut: "external approval read as system",
    session: LIVE,
    slot: { owner: "human", askCause: { kind: "external_approval" } },
  },
  {
    rulesOut: "kindless cause read as a cause",
    session: LIVE,
    slot: { ...ASK, askCause: {} },
  },
  {
    rulesOut: "array cause read as a cause",
    session: LIVE,
    slot: { ...ASK, askCause: ["run"] },
  },
  {
    rulesOut: "numeric kind read as a cause",
    session: LIVE,
    slot: { ...ASK, askCause: { kind: 3 } },
  },
  {
    rulesOut: "unstamped legacy slot dropped",
    session: LIVE,
    slot: { owner: "human" },
  },
  // ── stopped ─────────────────────────────────────────────────────────────
  {
    rulesOut: "updated_at read as agent activity",
    session: { startedAt: ago(20 * DAY), updatedAt: NOW.toISOString() },
    slot: ASK,
  },
  {
    rulesOut: "human post read as agent activity",
    session: { startedAt: ago(20 * DAY), humanPostAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "human proposal read as agent activity",
    session: { startedAt: ago(20 * DAY), humanProposalAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "human event read as agent activity",
    session: { startedAt: ago(20 * DAY), humanEventAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "agent post dropped",
    session: { startedAt: ago(20 * DAY), agentPostAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "turn dropped",
    session: { startedAt: ago(20 * DAY), turnAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "agent proposal dropped",
    session: { startedAt: ago(20 * DAY), agentProposalAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "agent event dropped",
    session: { startedAt: ago(20 * DAY), agentEventAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "start not counted",
    session: { startedAt: ago(2 * DAY) },
    slot: ASK,
  },
  {
    rulesOut: "8-day-old evidence read as live",
    session: { startedAt: ago(20 * DAY), agentPostAt: ago(8 * DAY) },
    slot: ASK,
  },
  {
    rulesOut: "an 8-day-old agent event read as live",
    session: { startedAt: ago(20 * DAY), agentEventAt: ago(8 * DAY) },
    slot: ASK,
  },
  // ── an OLD clock: the time bound must not move the class ───────────────
  {
    rulesOut: "an 8-day-old agent event before a recent start read as stopped",
    session: { startedAt: ago(2 * DAY), agentEventAt: ago(8 * DAY) },
    slot: ASK,
  },
  {
    rulesOut: "an 8-day-old agent post before a recent start read as stopped",
    session: { startedAt: ago(2 * DAY), agentPostAt: ago(8 * DAY) },
    slot: ASK,
  },
  {
    rulesOut: "an old event and a fresh post read as stopped",
    session: {
      startedAt: ago(20 * DAY),
      agentEventAt: ago(9 * DAY),
      agentPostAt: ago(DAY),
    },
    slot: ASK,
  },
  ...[
    "closed",
    "failed",
    "cancelled",
    "active",
    "paused",
    "stale",
    "forming",
    "scheduled",
    "weird",
  ].map((status) => ({
    rulesOut: `status ${status}`,
    session: { ...LIVE, status },
    slot: ASK,
  })),
  ...(
    [
      [
        "a planned gate read as a commitment",
        { askCause: { kind: "gate" }, askedBy: undefined },
      ],
      [
        "a planned machine ask read as From the system",
        { askCause: { kind: "decision" }, askedBy: undefined },
      ],
      ["a planned person deliverable read as owed", { ask: { mode: "act" } }],
      ["a planned old ask read as Review later", { owedSince: ago(9 * DAY) }],
    ] as const
  ).map(([rulesOut, over]) => ({
    rulesOut,
    session: { ...LIVE, status: "forming" },
    slot: { ...ASK, ...over },
  })),
  {
    rulesOut: "a planned step on a quiet session read as Stopped",
    session: { startedAt: ago(20 * DAY), status: "forming" },
    slot: ASK,
  },
  {
    rulesOut: "machine beaten by stopped",
    session: { startedAt: ago(20 * DAY) },
    slot: { owner: "human", askCause: { kind: "decision" } },
  },
  {
    rulesOut: "a param on a stopped session read as Stopped",
    session: { startedAt: ago(20 * DAY) },
    slot: { owner: "human", paramName: "p" },
  },
  ...["act", "form", "provide"].map((mode) => ({
    rulesOut: `a ${mode} deliverable on a stopped session read as Stopped`,
    session: { startedAt: ago(20 * DAY) },
    slot: { ...ASK, ask: { mode } },
  })),
  {
    rulesOut: "a plain deliverable on a closed session read as Stopped",
    session: { ...LIVE, status: "closed" },
    slot: { owner: "human", owedSince: ago(DAY) },
  },
  {
    rulesOut: "an aged deliverable on a closed session kept in the headline",
    session: { ...LIVE, status: "closed" },
    slot: { ...ASK, owedSince: ago(9 * DAY), ask: { mode: "act" } },
  },
  {
    rulesOut: "a criterion grade on a closed session read as Stopped",
    session: { ...LIVE, status: "closed" },
    slot: {
      owner: "human",
      kind: "criterion",
      criterionKey: "k",
      askedBy: "agent-1",
      ask: { mode: "choose", options: [] },
    },
  },
  {
    rulesOut: "a kept-owed confirm on a closed session read as Stopped",
    session: { ...LIVE, status: "closed" },
    slot: { ...ASK, keptOwedAt: ago(DAY) },
  },
  // ── ended work is never the headline (decision a93a7086) ────────────────
  ...["closed", "failed", "cancelled"].map((status) => ({
    rulesOut: `a fresh secret provide (a commitment) on a ${status} session kept in the headline`,
    session: { ...LIVE, status },
    slot: {
      ...ASK,
      owedSince: ago(DAY),
      ask: { mode: "provide", provide: { kind: "secret" } },
    },
  })),
  {
    rulesOut:
      "an ask blocking an open PR on a closed session kept in the headline",
    session: { ...LIVE, status: "closed", blocksOpenPr: true },
    slot: ASK,
  },
  {
    rulesOut: "a stale session read as ended",
    session: { ...LIVE, status: "stale" },
    slot: { ...ASK, ask: { mode: "provide", provide: { kind: "secret" } } },
  },
  // ── working ─────────────────────────────────────────────────────────────
  {
    rulesOut: "running turn ignored",
    session: { ...LIVE, turnRunning: true },
    slot: ASK,
  },
  {
    rulesOut: "a fresh agent post ignored",
    session: { agentPostAt: ago(60_000) },
    slot: ASK,
  },
  {
    rulesOut: "window too wide",
    session: { agentPostAt: ago(6 * 60_000) },
    slot: ASK,
  },
  {
    rulesOut: "an agent's own question read as it working",
    session: { agentPostAt: ago(2 * DAY), agentQuestionAt: ago(60_000) },
    slot: ASK,
  },
  {
    rulesOut: "an agent's slot_asked event read as it working",
    session: { agentPostAt: ago(2 * DAY), agentAskEventAt: ago(60_000) },
    slot: ASK,
  },
  {
    rulesOut: "an agent's question not counted as it moving the session",
    session: { startedAt: ago(20 * DAY), agentQuestionAt: ago(2 * DAY) },
    slot: ASK,
  },
  {
    rulesOut: "another session's coordination post read as this agent working",
    session: { agentPostAt: ago(2 * DAY), coordinationPostAt: ago(60_000) },
    slot: ASK,
  },
  {
    rulesOut:
      "another session's coordination post read as this agent moving the session",
    session: { startedAt: ago(20 * DAY), coordinationPostAt: ago(DAY) },
    slot: ASK,
  },
  {
    rulesOut: "start read as working",
    session: { startedAt: ago(60_000) },
    slot: ASK,
  },
  {
    rulesOut: "turn on a closed session read as working",
    session: { ...LIVE, status: "closed", turnRunning: true },
    slot: ASK,
  },
  ...WORKING_STATES.flatMap(([state, session]) =>
    PERSON_DELIVERABLES.map(([name, slot]) => ({
      rulesOut: `a ${name} deliverable with ${state} read as Working`,
      session,
      slot,
    }))
  ),
  // ── review later ────────────────────────────────────────────────────────
  {
    rulesOut: "old ask kept in the headline",
    session: LIVE,
    slot: { ...ASK, owedSince: ago(8 * DAY) },
  },
  {
    rulesOut: "6-day ask aged",
    session: LIVE,
    slot: { ...ASK, owedSince: ago(6 * DAY) },
  },
  {
    rulesOut: "stakes commitment aged",
    session: LIVE,
    slot: {
      ...ASK,
      owedSince: ago(30 * DAY),
      ask: { mode: "confirm", stakes: "commitment" },
    },
  },
  {
    rulesOut: "secret provide aged",
    session: LIVE,
    slot: {
      ...ASK,
      owedSince: ago(30 * DAY),
      ask: { mode: "provide", provide: { kind: "secret" } },
    },
  },
  {
    rulesOut: "malformed provide read as commitment",
    session: LIVE,
    slot: {
      ...ASK,
      owedSince: ago(30 * DAY),
      ask: { mode: "provide", provide: "secret" },
    },
  },
  {
    rulesOut: "connection provide read as commitment",
    session: LIVE,
    slot: {
      ...ASK,
      owedSince: ago(30 * DAY),
      ask: { mode: "provide", provide: { kind: "connection" } },
    },
  },
  {
    rulesOut: "gate aged",
    session: LIVE,
    slot: {
      owner: "human",
      owedSince: ago(30 * DAY),
      askCause: { kind: "gate" },
    },
  },
  {
    rulesOut: "relay awaiting the tap aged",
    session: LIVE,
    slot: { ...ASK, owedSince: ago(30 * DAY), pendingRelay: { text: "yes" } },
  },
  {
    rulesOut: "sentinel stamp cast (0000-00-00)",
    session: LIVE,
    slot: { ...ASK, owedSince: "0000-00-00" },
  },
  {
    rulesOut: "date-only stamp aged",
    session: LIVE,
    slot: { ...ASK, owedSince: "2026-01-01" },
  },
  {
    rulesOut: "seconds-only stamp aged",
    session: LIVE,
    slot: { ...ASK, owedSince: "2026-01-01T00:00:00Z" },
  },
  {
    rulesOut: "numeric stamp aged",
    session: LIVE,
    slot: { ...ASK, owedSince: 5 },
  },
  // ── Later (isSetAside): the person's own stamp wins until its time ──────
  {
    rulesOut: "a future Later ignored (the badge counted it)",
    session: LIVE,
    slot: { ...ASK, laterUntil: new Date(NOW.getTime() + DAY).toISOString() },
  },
  {
    rulesOut: "a future Later on a stopped session read as Stopped",
    session: { startedAt: ago(20 * DAY) },
    slot: { ...ASK, laterUntil: new Date(NOW.getTime() + DAY).toISOString() },
  },
  {
    rulesOut: "a future Later on a system ask taken from from_system",
    session: LIVE,
    slot: {
      owner: "human",
      askCause: { kind: "decision" },
      laterUntil: new Date(NOW.getTime() + DAY).toISOString(),
    },
  },
  {
    rulesOut: "a lapsed Later still set aside",
    session: LIVE,
    slot: { ...ASK, laterUntil: ago(DAY) },
  },
  {
    rulesOut: "a Later stamped exactly now still set aside",
    session: LIVE,
    slot: { ...ASK, laterUntil: NOW.toISOString() },
  },
  {
    rulesOut: "an unreadable Later stamp read as set aside",
    session: LIVE,
    slot: { ...ASK, laterUntil: "next week" },
  },
  {
    rulesOut: "a numeric Later stamp read as set aside",
    session: LIVE,
    slot: { ...ASK, laterUntil: NOW.getTime() + DAY },
  },
  // ── blocks an open PR: never aged, never Stopped (plan 2c8fca91 §4) ─────
  {
    rulesOut: "a 9-day ask blocking an open PR aged into Review later",
    session: { ...LIVE, blocksOpenPr: true },
    slot: { ...ASK, owedSince: ago(9 * DAY) },
  },
  {
    rulesOut: "an ask blocking an open PR stopped with its idle session",
    session: { startedAt: ago(20 * DAY), blocksOpenPr: true },
    slot: ASK,
  },
  {
    rulesOut: "an open PR hid an agent at work",
    session: { ...LIVE, turnRunning: true, blocksOpenPr: true },
    slot: ASK,
  },
  {
    rulesOut: "an open PR rescued a not-owed slot",
    session: { ...LIVE, blocksOpenPr: true },
    slot: { ...ASK, status: "done" },
  },
  {
    rulesOut:
      "a person's act on CLOSED work blocking an open PR left the headline",
    session: { ...LIVE, status: "closed", blocksOpenPr: true },
    slot: { ...ASK, ask: { mode: "act" } },
  },
  {
    rulesOut:
      "an agent's confirm on CLOSED work blocking an open PR read as Stopped",
    session: { ...LIVE, status: "closed", blocksOpenPr: true },
    slot: ASK,
  },
  {
    rulesOut: "an open PR rescued a system ask",
    session: { ...LIVE, blocksOpenPr: true },
    slot: { owner: "human", askCause: { kind: "decision" } },
  },
];

beforeAll(async () => {
  client = new PGlite();
  await client.exec(`
    create table focus_sessions (id uuid primary key, status text, expected_outputs jsonb, channel_id uuid, started_at timestamptz not null, updated_at timestamptz);
    create table messages (id uuid primary key, channel_id uuid, author_type text, timestamp timestamptz, metadata jsonb);
    create table chat_turns (id uuid primary key, channel_id uuid, status text, updated_at timestamptz);
    create table proposals (id uuid primary key, session_id uuid, agent_user_id text, created_at timestamptz, status text, proposal_type text, target_type text);
    create table events (id uuid primary key, session_id uuid, agent_user_id text, timestamp timestamptz, type text);
  `);
  // The unbounded page clocks read the agent clock's projection (0550): its
  // table and triggers from the migration, as on a pod.
  await client.exec(SESSION_AGENT_CLOCK_SQL);
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("needsYouSlotClassSql === classifyOwedAsk", () => {
  it("non-vacuity: the fixtures reach every class and the not-owed answer", () => {
    const seen = new Set(
      ROWS.map((r) => classifyOwedAsk(r.slot, factsOf(r.session), NOW))
    );
    expect([...seen].sort()).toEqual(
      [
        null,
        "from_system",
        "needs_you",
        "review_later",
        "stopped",
        "working",
      ].sort()
    );
  });

  it("agrees on every discriminating row", async () => {
    for (const { rulesOut, session, slot } of ROWS) {
      const id = await insertSession(session, [slot]);
      expect({
        rulesOut,
        cls: await sqlClass(id, session.blocksOpenPr === true),
      }).toEqual({
        rulesOut,
        cls: classifyOwedAsk(slot, factsOf(session), NOW),
      });
    }
  });

  it("a session with 1 ask and 4 ownerless open slots counts 1 and lists 1", async () => {
    // Live session a6bfde70: 5 counted, 1 listed. Every slot of the session is
    // classed (as \`countNeedsYouOwed\` does), the count is what the rule lists.
    const session = LIVE;
    const slots: Array<Record<string, unknown>> = [
      { ...ASK, label: "the ask" },
      { label: "doc a", key: "doc-a" },
      { label: "doc b", key: "doc-b" },
      { label: "branch", key: "branch" },
      { label: "pull request", key: "pr", owner: null },
    ];
    const id = await insertSession(session, slots);
    const rows = await run(drizzleSql`
      select ${needsYouSlotClassSql("fs", NOW)} as c
      from focus_sessions fs, jsonb_array_elements(fs.expected_outputs) as slot
      where fs.id = ${id}::uuid`);
    const counted = rows.filter((r) => r.c === "needs_you").length;
    const listed = slots.filter(
      (sl) =>
        classifyOwedAsk(sl as never, factsOf(session), NOW) === "needs_you"
    ).length;
    expect({ counted, listed }).toEqual({ counted: 1, listed: 1 });
    expect(rows.filter((r) => r.c !== null)).toHaveLength(1);
  });

  it("one page read (the joined event clocks) agrees on every row", async () => {
    const page: Array<{
      id: string;
      blocksOpenPr: boolean;
      rulesOut: string;
      want: string | null;
    }> = [];
    for (const { rulesOut, session, slot } of ROWS) {
      page.push({
        id: await insertSession(session, [slot]),
        blocksOpenPr: session.blocksOpenPr === true,
        rulesOut,
        want: classifyOwedAsk(slot, factsOf(session), NOW),
      });
    }
    for (const source of ["list", "query", "bounded"] as const) {
      const got = await sqlClassesOnePage(page, source);
      expect(
        page.map((p) => ({ source, rulesOut: p.rulesOut, cls: got.get(p.id) }))
      ).toEqual(
        page.map((p) => ({ source, rulesOut: p.rulesOut, cls: p.want }))
      );
    }
  });

  it("the joined clocks read a room many sessions share for each of them", async () => {
    // The GitHub dev-loop runs share ONE room: the room terms are grouped by
    // channel and must fan back out to every session of the page in it. Rules
    // out a room clock keyed by session (the second session reads NULL), a
    // question counted as work, and a session with no room reading another's.
    const room = randomUUID();
    const post = (author: string, ts: string, kind: string) =>
      client.query(
        `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, $3, $4, $5::jsonb)`,
        [randomUUID(), room, author, ts, JSON.stringify({ roomPost: { kind } })]
      );
    await post("ai_agent", ago(5 * DAY), "update");
    await post("ai_agent", ago(2 * DAY), "question");
    await post("bot", ago(DAY), "update");
    const ids: string[] = [];
    for (const channel of [room, room, null]) {
      const id = randomUUID();
      await client.query(
        `insert into focus_sessions (id, status, expected_outputs, channel_id, started_at, updated_at)
         values ($1, 'active', '[]'::jsonb, $2, $3, $4)`,
        [id, channel, ago(10 * DAY), NOW.toISOString()]
      );
      ids.push(id);
    }
    const list = drizzleSql.join(
      ids.map((id) => drizzleSql`${id}::uuid`),
      drizzleSql`, `
    );
    // Per row from the epoch: every row, the exact clock.
    const read = async (clocks?: ReturnType<typeof sessionAgentEventClocks>) =>
      run(drizzleSql`
        select fs.id::text as id,
               (${sessionLastAgentActivitySql("fs", clocks ?? { since: EPOCH })})::text as activity,
               (${sessionLastAgentWorkSql("fs", clocks ?? { since: EPOCH })})::text as work
        from focus_sessions fs
        ${clocks ? drizzleSql`left join ${clocks.table} on ${clocks.on}` : drizzleSql``}
        where fs.id in (${list})
        order by fs.id`);
    const perRow = await read();
    // Non-vacuity: both sessions in the room read its posts, and they differ.
    const inRoom = perRow.filter((r) => r.id !== ids[2]);
    expect(inRoom).toHaveLength(2);
    for (const r of inRoom) {
      expect(r.activity).not.toBeNull();
      expect(r.work).not.toBeNull();
      expect(r.activity).not.toBe(r.work);
    }
    expect(perRow.find((r) => r.id === ids[2])).toMatchObject({
      activity: null,
      work: null,
    });
    expect(await read(sessionAgentEventClocks("fs", ids))).toEqual(perRow);
  });

  it("a grade waiting on its output is in no list; delivered, it needs you (W5)", async () => {
    const grade = {
      kind: "criterion",
      label: "Check: the copy reads well",
      criterionKey: "copy-reads-well",
      owner: "human",
      owedSince: ago(DAY),
      outputKey: "landing-copy",
    };
    const copy = { key: "landing-copy", label: "Landing copy", owner: "agent" };
    for (const [slots, want] of [
      [[grade, copy], null],
      [[grade, { ...copy, status: "done" }], "needs_you"],
    ] as const) {
      const id = await insertSession(LIVE, [...slots]);
      const cls = classifyOwedAsk(
        grade,
        { ...factsOf(LIVE), expectedOutputs: slots },
        NOW
      );
      expect(cls).toBe(want);
      expect(await sqlClass(id)).toBe(cls);
    }
  });

  it("a folded question has no card while its head is asked; when the head closes the EARLIEST folded one becomes the head (A5)", async () => {
    const ask = { mode: "confirm" };
    const head = {
      key: "head",
      label: "Head?",
      owner: "human",
      owedSince: ago(DAY),
      askedBy: "agent-1",
      ask,
    };
    const fold = (key: string, since: string) => ({
      key,
      label: `${key}?`,
      owner: "human",
      owedSince: since,
      askedBy: "agent-1",
      ask,
      foldedInto: { key: "head", at: since },
    });
    const f1 = fold("first", ago(DAY / 2));
    const f2 = fold("second", ago(DAY / 4));
    const answered = {
      ...head,
      answer: {
        text: "Yes",
        messageId: null,
        answeredBy: "p",
        answeredAt: ago(DAY / 8),
      },
    };
    const slotClassSql = async (id: string, key: string) =>
      ((
        await run(drizzleSql`
          select ${needsYouSlotClassSql("fs", NOW)} as c
          from focus_sessions fs, jsonb_array_elements(fs.expected_outputs) as slot
          where fs.id = ${id}::uuid and slot->>'key' = ${key}`)
      )[0]?.c as string | null) ?? null;
    for (const [slots, hidden] of [
      [[head, f1, f2], { first: true, second: true }],
      // Promotion: the head answered, the earliest folded one is the head now.
      [[answered, f1, f2], { first: false, second: true }],
      // …and once it is answered too, the next one.
      [
        [
          answered,
          { ...f1, retiredAt: ago(DAY / 9), retiredReason: "lapsed" },
          f2,
        ],
        { first: null, second: false },
      ],
      // A failed check's old card folded there is nobody's question: it never
      // hides the next one (decision 472bad3b).
      [
        [answered, { ...f1, kind: "criterion", askedBy: undefined }, f2],
        { first: true, second: false },
      ],
    ] as const) {
      const id = await insertSession(LIVE, [...slots]);
      for (const slot of slots) {
        if (!("foldedInto" in slot)) continue;
        const cls = classifyOwedAsk(
          slot,
          { ...factsOf(LIVE), expectedOutputs: slots },
          NOW
        );
        const want = (hidden as Record<string, boolean | null>)[slot.key];
        if (want === true) expect(cls, slot.key).toBeNull();
        if (want === false) expect(cls, slot.key).not.toBeNull();
        expect(await slotClassSql(id, slot.key), slot.key).toBe(cls);
      }
    }
  });
});

// TRIPWIRE: `openSessionStoppedSql` is the bounded second spelling of "is
// this open session Stopped?" (the reaper's stopped-on-asks arm reads it).
// It must say exactly what the rule says (`needsYouSessionClass`) and what
// the one class derivation says (`needsYouSessionClassSql`) on every open
// fixture: a change to the Activity clock that misses
// `sessionAgentActedSinceSql` goes red here.
describe("openSessionStoppedSql === needsYouSessionClass 'stopped' (open sessions)", () => {
  const OPEN = ROWS.map((r) => r.session).filter(
    (s) => !["closed", "cancelled", "failed"].includes(s.status ?? "active")
  );
  // The edges of the bounded arm: the cutoff itself (`>=` against `<`), an
  // old clock beside a recent start, an old proposal (read whole).
  const EDGES: SessionFixture[] = [
    { startedAt: ago(30 * DAY), agentPostAt: ago(7 * DAY) },
    { startedAt: ago(30 * DAY), agentEventAt: ago(7 * DAY + 1) },
    { startedAt: ago(7 * DAY) },
    { startedAt: ago(DAY), agentEventAt: ago(10 * DAY) },
    { startedAt: ago(30 * DAY), agentProposalAt: ago(10 * DAY) },
    { startedAt: ago(30 * DAY) },
    { startedAt: ago(30 * DAY), agentQuestionAt: ago(DAY) },
    { startedAt: ago(30 * DAY), coordinationPostAt: ago(DAY) },
    { startedAt: ago(30 * DAY), humanPostAt: ago(DAY) },
  ];

  it("agrees with the rule and the class on every open fixture and edge", async () => {
    const seen = new Set<boolean>();
    for (const session of [...OPEN, ...EDGES]) {
      const id = await insertSession(session, []);
      const [row] = await run(drizzleSql`
        select ${openSessionStoppedSql("fs", NOW)} as bounded,
               (${needsYouSessionClassSql("fs", NOW)} = 'stopped') as class_stopped
          from focus_sessions fs where fs.id = ${id}::uuid`);
      const rule = needsYouSessionClass(factsOf(session), NOW) === "stopped";
      seen.add(rule);
      expect(
        { session, bounded: row!.bounded, cls: row!.class_stopped },
        JSON.stringify(session)
      ).toEqual({ session, bounded: rule, cls: rule });
    }
    expect([...seen].sort()).toEqual([false, true]);
  });
});

describe("SLOT_ENDS_WITH_SESSION_SQL === askEndsWithSession", () => {
  const SLOTS: Array<Record<string, unknown>> = [
    { label: "a", owner: "human", ask: { mode: "confirm" } },
    { label: "a", owner: "human", ask: { mode: "choose", options: [] } },
    { label: "a", owner: "human", ask: { mode: "act" } },
    { label: "a", owner: "human", ask: { mode: "form" } },
    { label: "a", owner: "human", ask: { mode: "provide" } },
    { label: "a", owner: "human", ask: "confirm" },
    { label: "a", owner: "human", ask: { mode: 1 } },
    { label: "a", owner: "human", ask: null, blockedReason: "decision" },
    { label: "a", owner: "human", blockedReason: "decision" },
    {
      label: "a",
      owner: "human",
      blockedReason: "decision",
      kind: "playbook_param",
    },
    { label: "a", owner: "human", blockedReason: "credential" },
    { label: "a", owner: "agent", blockedReason: "decision" },
    { label: "a", owner: "human" },
    // A criterion grade never ends with its session, though its ask chooses.
    {
      label: "a",
      owner: "human",
      kind: "criterion",
      ask: { mode: "choose", options: [] },
    },
    { label: "a", owner: "human", criterionKey: "k", ask: { mode: "confirm" } },
    // The closing agent kept it owed: it outlives the session.
    {
      label: "a",
      owner: "human",
      keptOwedAt: ago(DAY),
      ask: { mode: "confirm" },
    },
    { label: "a", owner: "human", keptOwedAt: "", ask: { mode: "confirm" } },
  ];

  it("agrees on every slot", async () => {
    for (const slot of SLOTS) {
      const rows = await run(drizzleSql`
        select ${SLOT_ENDS_WITH_SESSION_SQL} as e
        from (select ${JSON.stringify(slot)}::jsonb as slot) t`);
      expect({ slot, ends: rows[0]!.e }).toEqual({
        slot,
        ends: askEndsWithSession(slot as never),
      });
    }
    // Non-vacuity: both answers occur.
    const answers = SLOTS.map((s) => askEndsWithSession(s as never));
    expect(answers).toContain(true);
    expect(answers).toContain(false);
  });
});

// THE count (`countNeedsYouOwed`, decision a93a7086) keeps a draft's slot by
// this; the owed page keeps it by `effectiveSlotAsk` read truthy
// (`projectOwedSlots` stamps `ask` only when truthy, then `ask != null`).
// The rows are where a truthiness reading and a JSON-type reading disagree.
describe("SLOT_HAS_ASK_SQL === effectiveSlotAsk read truthy", () => {
  const SLOTS: Array<Record<string, unknown>> = [
    { label: "a", owner: "human", ask: { mode: "confirm" } },
    { label: "a", owner: "human", ask: {} },
    { label: "a", owner: "human", ask: [] },
    { label: "a", owner: "human", ask: "confirm" },
    { label: "a", owner: "human", ask: "" },
    { label: "a", owner: "human", ask: 1 },
    { label: "a", owner: "human", ask: 0 },
    { label: "a", owner: "human", ask: true },
    { label: "a", owner: "human", ask: false },
    // A stored falsy ask is not nullish: no decision confirm is derived.
    { label: "a", owner: "human", ask: false, blockedReason: "decision" },
    { label: "a", owner: "human", ask: null, blockedReason: "decision" },
    { label: "a", owner: "human", blockedReason: "decision" },
    {
      label: "a",
      owner: "human",
      blockedReason: "decision",
      kind: "playbook_param",
    },
    { label: "a", owner: "human", blockedReason: "credential" },
    { label: "a", owner: "agent", blockedReason: "decision" },
    { label: "a", owner: "human" },
  ];

  it("agrees on every slot", async () => {
    for (const slot of SLOTS) {
      const rows = await run(drizzleSql`
        select ${SLOT_HAS_ASK_SQL} as a
        from (select ${JSON.stringify(slot)}::jsonb as slot) t`);
      expect({ slot, asks: rows[0]!.a }).toEqual({
        slot,
        asks: !!effectiveSlotAsk(slot as never),
      });
    }
    // Non-vacuity: both answers occur.
    const answers = SLOTS.map((s) => !!effectiveSlotAsk(s as never));
    expect(answers).toContain(true);
    expect(answers).toContain(false);
  });
});

describe("sessionStoppedOnItsAsksWhere — the reaper's arm (decision E1)", () => {
  const quiet: SessionFixture = {
    startedAt: ago(20 * DAY),
    agentPostAt: ago(9 * DAY),
  };
  async function stopped(
    s: SessionFixture,
    slots: unknown[]
  ): Promise<boolean> {
    const id = await insertSession(s, slots);
    const rows = await run(drizzleSql`
      select id from focus_sessions where id = ${id}::uuid and ${sessionStoppedOnItsAsksWhere(NOW)}`);
    return rows.length === 1;
  }

  it("stops a quiet session that only owes its agent's confirm / choose asks", async () => {
    expect(
      await stopped(quiet, [ASK, { owner: "human", blockedReason: "decision" }])
    ).toBe(true);
  });

  it("never one an agent moved in 7 days, or one already reaped", async () => {
    expect(await stopped({ ...quiet, agentPostAt: ago(6 * DAY) }, [ASK])).toBe(
      false
    );
    expect(await stopped({ ...quiet, status: "stale" }, [ASK])).toBe(false);
    expect(await stopped({ ...quiet, status: "closed" }, [ASK])).toBe(false);
  });

  it("never one that owes the person an act, a form, a provide or plain work", async () => {
    for (const mode of ["act", "form", "provide"]) {
      expect(await stopped(quiet, [ASK, { ...ASK, ask: { mode } }])).toBe(
        false
      );
    }
    expect(await stopped(quiet, [ASK, { owner: "human" }])).toBe(false);
  });

  it("never one with an ask the person set aside (Later in the future); an expired, unreadable or absent Later is reaped as before", async () => {
    const future = new Date(NOW.getTime() + DAY).toISOString();
    // A future Later keeps the session, even beside a plain confirm.
    expect(await stopped(quiet, [{ ...ASK, laterUntil: future }])).toBe(false);
    expect(
      await stopped(quiet, [ASK, { ...ASK, label: "b", laterUntil: future }])
    ).toBe(false);
    // Past, exactly now, unreadable (not a toISOString stamp, as in the rule)
    // and absent: reaped. An unreadable stamp never protects an ask forever.
    expect(await stopped(quiet, [{ ...ASK, laterUntil: ago(DAY) }])).toBe(true);
    expect(
      await stopped(quiet, [{ ...ASK, laterUntil: NOW.toISOString() }])
    ).toBe(true);
    expect(await stopped(quiet, [{ ...ASK, laterUntil: "next week" }])).toBe(
      true
    );
    expect(await stopped(quiet, [{ ...ASK, laterUntil: "2099-01-01" }])).toBe(
      true
    );
    expect(await stopped(quiet, [ASK])).toBe(true);
  });

  it("never one whose confirm the closing agent kept owed past it", async () => {
    expect(await stopped(quiet, [{ ...ASK, keptOwedAt: ago(DAY) }])).toBe(
      false
    );
  });

  it("never one that owes nothing, or waits on a pending gate", async () => {
    expect(await stopped(quiet, [{ owner: "agent" }])).toBe(false);
    const id = await insertSession(quiet, [ASK]);
    await client.query(
      `insert into proposals (id, session_id, agent_user_id, created_at, status, proposal_type)
       values ($1, $2, null, $3, 'pending', 'dev.deploy_approval')`,
      [randomUUID(), id, ago(10 * DAY)]
    );
    const rows = await run(drizzleSql`
      select id from focus_sessions where id = ${id}::uuid and ${sessionStoppedOnItsAsksWhere(NOW)}`);
    expect(rows).toEqual([]);
  });
});
