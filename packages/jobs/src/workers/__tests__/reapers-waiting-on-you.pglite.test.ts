/**
 * W2 calm — the reapers never close or stale a session that still owes the
 * person something; its run is marked `waiting_on_you`, never failed.
 *
 * On PGlite, through the REAL handlers and their REAL WHERE clauses — the
 * defect was entirely in SQL selection (census §3d: no reaper checked owed
 * slots). Every case pairs an owing session with an otherwise-identical
 * non-owing one, so a guard that skipped EVERYTHING would fail the other half.
 * The close itself is the IoC slot (`completeFocusSession` in api), stubbed to
 * record ids; run narration is stubbed (it reads tables this harness omits).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  channels,
  focusSessions,
  proposals,
  automationRuns,
  automationStepRuns,
  playbookRuns,
  messages,
  chatTurns,
  events,
  eventOutbox,
  lifecycleTransitionOutbox,
  sessionStageRuns,
  sessionRunners,
  links,
  tools,
  waits,
  users,
  workspaces,
  workspaceMembers,
  podMembers,
} from "@synap/database/schema";
import { db, setSessionStatus } from "@synap/database";
import {
  handleFocusSessionReaper,
  focusSessionHoldWaitsWhere,
} from "../focus-session-reaper.js";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql } from "drizzle-orm";
import { handleAutomationRunReaper } from "../automation-run-reaper.js";
import { handlePlaybookRunReaper } from "../playbook-run-reaper.js";
import {
  registerSessionCloser,
  registerStoppedSessionStaler,
  closeSessionViaDoor,
} from "../../utils/session-close.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const closed: string[] = [];
/** Sessions handed to the stopped-session door (decision E1). */
const staled: string[] = [];

/** A slot the agent handed to the person and nobody has closed. */
const OWED = [
  {
    label: "Stripe key",
    kind: "credential",
    owner: "human",
    owedSince: "2026-09-01T00:00:00.000Z",
  },
];
/** The same slot, done — the discriminating twin. */
const DONE = [{ ...OWED[0], status: "done" }];

async function session(opts: {
  idleHours: number;
  outputs?: unknown[];
  metadata?: Record<string, unknown>;
  status?: string;
  /** When it started (days ago) — the agent-evidence floor. Default: now. */
  startedDaysAgo?: number;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata, expected_outputs, started_at, updated_at, channel_id)
     values ($1, 'u1', 'g', $2, $3::jsonb, $4::jsonb, now() - ($7::int * interval '1 day'), now() - ($5::int * interval '1 hour'), $6)`,
    [
      id,
      opts.status ?? "active",
      JSON.stringify(opts.metadata ?? {}),
      JSON.stringify(opts.outputs ?? []),
      opts.idleHours,
      roomOf(id),
      opts.startedDaysAgo ?? 0,
    ]
  );
  return id;
}

/** Each session's room id, derived so a question can be posted into it. */
const rooms = new Map<string, string>();
function roomOf(sessionId: string): string {
  if (!rooms.has(sessionId)) rooms.set(sessionId, randomUUID());
  return rooms.get(sessionId)!;
}

/** An agent's question in the session's room (`answered` = the answer door stamped it). */
async function askInRoom(sessionId: string, answered = false) {
  await q(
    `insert into messages (id, channel_id, author_type, metadata) values ($1, $2, 'ai_agent', $3::jsonb)`,
    [
      randomUUID(),
      roomOf(sessionId),
      JSON.stringify({
        roomPost: { kind: "question", ...(answered ? { answer: {} } : {}) },
      }),
    ]
  );
}

const statusOf = async (table: string, id: string) =>
  (
    await q<{ status: string }>(`select status from ${table} where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

beforeAll(async () => {
  for (const t of [
    // The run reaper reads the session's room (a post is activity).
    channels,
    focusSessions,
    proposals,
    automationRuns,
    automationStepRuns,
    playbookRuns,
    messages,
    chatTurns,
    events,
    // Each stale stamp owes the session's transition (status-flow W2).
    lifecycleTransitionOutbox,
    // The outbox a Wait change owes its fact into (`WAIT_FACT_DOOR`).
    eventOutbox,
    // A pause's `until` is its Wait (Waits plan W2), bound by the pause door.
    waits,
    // A step that waits keeps its run and session (0422): both reapers read it.
    sessionStageRuns,
    sessionRunners,
    links,
    tools,
    // The personal rule reads who people are and who is a pod admin.
    users,
    workspaces,
    workspaceMembers,
    podMembers,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  registerStoppedSessionStaler(async ({ sessionId }) => {
    staled.push(sessionId);
    return { sessionId, retiredSlots: 1, closedQuestions: 0 };
  });
  registerSessionCloser(async ({ sessionId }) => {
    closed.push(sessionId);
    return {
      session: { id: sessionId, status: "closed" },
      counts: { pending: 0, unfinishedOutputs: 0, expiredEphemerals: 0 },
      warnings: [],
    };
  });
}, 120_000);

beforeEach(async () => {
  closed.length = 0;
  staled.length = 0;
  await h.client!.exec(
    "delete from focus_sessions; delete from proposals; delete from automation_runs; delete from automation_step_runs; delete from playbook_runs; delete from messages; delete from chat_turns; delete from events; delete from lifecycle_transition_outbox;"
  );
});

describe("focus-session reaper", () => {
  it("never stales a quiet session that owes the person; stales its non-owing twin", async () => {
    const owing = await session({ idleHours: 30, outputs: OWED });
    const quiet = await session({ idleHours: 30, outputs: DONE });
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", owing)).toBe("active");
    expect(await statusOf("focus_sessions", quiet)).toBe("stale");
  });

  it("stamps stale through the one status write: updated_at untouched, one transition owed", async () => {
    const quiet = await session({ idleHours: 30, outputs: DONE });
    const touched = async () =>
      (
        await q<{ at: string }>(
          `select updated_at::text as at from focus_sessions where id = $1`,
          [quiet]
        )
      ).rows[0]!.at;
    const before = await touched();
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", quiet)).toBe("stale");
    // The last-real-activity signal the predicate keys off is left alone.
    expect(await touched()).toBe(before);
    const owed = (
      await q<{ transition: Record<string, unknown> }>(
        `select transition from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
        [quiet]
      )
    ).rows;
    expect(owed).toHaveLength(1);
    expect(owed[0]!.transition).toMatchObject({
      subjectType: "focus_session",
      from: "active",
      to: "stale",
      category: "paused",
      actorKind: "system",
      userId: "u1",
    });
    // A second tick finds nothing to move and owes nothing more.
    await handleFocusSessionReaper();
    const again = await q(
      `select 1 from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
      [quiet]
    );
    expect(again.rows).toHaveLength(1);
  });

  it("never closes an idle receipt that owes the person", async () => {
    const receipt = { kind: "agent-proposal-package", autoOpened: true };
    const owing = await session({
      idleHours: 3,
      outputs: OWED,
      metadata: receipt,
    });
    const done = await session({
      idleHours: 3,
      outputs: DONE,
      metadata: receipt,
    });
    await handleFocusSessionReaper();
    expect(closed).toEqual([done]);
    expect(closed).not.toContain(owing);
  });
});

describe("focus-session reaper: a session that STOPPED on its own asks (decision E1)", () => {
  /** The agent's own question: a confirm it posed to go on. */
  const ASKED = [{ ...OWED[0], kind: "decision", ask: { mode: "confirm" } }];

  it("hands a session no agent moved for 7 days, owing only its agent's asks, to the stale door", async () => {
    const stopped = await session({
      idleHours: 1,
      outputs: ASKED,
      startedDaysAgo: 20,
    });
    await handleFocusSessionReaper();
    expect(staled).toEqual([stopped]);
  });

  it("never when the person still has to DO something (an act, or plain owed work)", async () => {
    await session({
      idleHours: 1,
      outputs: [...ASKED, { ...OWED[0], label: "Mint", ask: { mode: "act" } }],
      startedDaysAgo: 20,
    });
    await session({ idleHours: 1, outputs: OWED, startedDaysAgo: 20 });
    await handleFocusSessionReaper();
    expect(staled).toEqual([]);
  });

  it("never when an agent moved it in the last 7 days (a post), whatever updated_at says", async () => {
    const moved = await session({
      idleHours: 300,
      outputs: ASKED,
      startedDaysAgo: 20,
    });
    await q(
      `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, 'ai_agent', now() - interval '2 days', '{}'::jsonb)`,
      [randomUUID(), roomOf(moved)]
    );
    await handleFocusSessionReaper();
    expect(staled).toEqual([]);
  });
});

describe("focus-session reaper: imports and Library runs", () => {
  it("spares an open curate import; reaps a Library run whose day has passed; spares today's", async () => {
    const curating = {
      importCuration: { version: 1, phase: "curating", groups: [] },
    };
    const today = new Date().toISOString().slice(0, 10);
    const run = (day: string) => ({
      importCuration: { version: 1, phase: "collecting", groups: [] },
      libraryRun: { device: "relay", day, workspaceId: null, projectId: null },
    });
    const importing = await session({
      idleHours: 30,
      outputs: DONE,
      metadata: curating,
    });
    const yesterday = await session({
      idleHours: 30,
      outputs: DONE,
      metadata: run("2026-10-12"),
    });
    const current = await session({
      idleHours: 30,
      outputs: DONE,
      metadata: run(today),
    });
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", importing)).toBe("active");
    expect(await statusOf("focus_sessions", yesterday)).toBe("stale");
    expect(await statusOf("focus_sessions", current)).toBe("active");
  });
});

describe("an OPEN agent question waits on the person (external agents ask and stop)", () => {
  it("focus-session reaper: never stales a quiet session with an open question; the answered twin stales", async () => {
    const asking = await session({ idleHours: 30 });
    await askInRoom(asking);
    const answered = await session({ idleHours: 30 });
    await askInRoom(answered, true);
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", asking)).toBe("active");
    expect(await statusOf("focus_sessions", answered)).toBe("stale");
  });

  it("playbook-run reaper: parks the run WAITING and leaves its session open; the answered twin fails", async () => {
    const make = async (answered: boolean) => {
      const sess = await session({ idleHours: 30, status: "stale" });
      await askInRoom(sess, answered);
      const run = randomUUID();
      // IS-held, so the answered twin keeps the FAIL verdict (an external
      // agent's quiet run goes `stale` instead — D6, covered below).
      await q(
        `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
         values ($1, $2, $3, 'is-agent', 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
        [run, randomUUID(), sess]
      );
      return { run, sess };
    };
    const asking = await make(false);
    const answered = await make(true);
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", asking.run)).toBe("waiting_on_you");
    expect(closed).not.toContain(asking.sess);
    expect(await statusOf("playbook_runs", answered.run)).toBe("failed");
  });
});

// Operations r1: the sessions an orchestrator holds sit paused on
// `answer:<orchestrator>/plan-approval` until the person answers. Quiet by
// design, so the stale flip must leave them (and any session asleep on its own
// ask, `answer:` or `proposal:`) alone while the wait is open — and only then.
describe("a session paused on a wait hold (answer: / proposal:) waits, it is not idle", () => {
  const APPROVAL = {
    key: "plan-approval",
    label: "Plan approval",
    kind: "decision",
    owner: "human",
  };
  /** A child held through the one session status write, then left quiet. */
  async function heldOn(moves: string | null): Promise<string> {
    const id = await session({ idleHours: 0 });
    await setSessionStatus(db as never, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: { kind: "system" },
      hold: moves
        ? { on: "decision", until: { moves } }
        : { on: "nobody", reason: "parked" },
    });
    await q(
      `update focus_sessions set updated_at = now() - interval '30 hours' where id = $1`,
      [id]
    );
    return id;
  }
  async function proposalUnder(sessionId: string, status: string) {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, session_id, created_at, updated_at)
       values ($1, 'entity', 'create', '{"actsWithAccountOf":null}'::jsonb, $2, $3, now(), now())`,
      [id, status, sessionId]
    );
    return id;
  }

  it("never stales a child held on an orchestrator's unanswered plan-approval; the same pause with no wait stales", async () => {
    const orch = await session({ idleHours: 0, outputs: [APPROVAL] });
    const held = await heldOn(`answer:${orch}/plan-approval`);
    // By label too, any case (`holdWaitSlotMatches`).
    const byLabel = await heldOn(`answer:${orch}/plan approval`);
    const parked = await heldOn(null);
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", held)).toBe("paused");
    expect(await statusOf("focus_sessions", byLabel)).toBe("paused");
    expect(await statusOf("focus_sessions", parked)).toBe("stale");
  });

  it("the exemption ends with the wait: an answered slot, or an orchestrator that ended, no longer keeps it", async () => {
    const answeredOrch = await session({
      idleHours: 0,
      outputs: [
        {
          ...APPROVAL,
          answer: { answeredBy: "u1", answeredAt: new Date().toISOString() },
        },
      ],
    });
    const endedOrch = await session({
      idleHours: 0,
      outputs: [APPROVAL],
    });
    const onAnswered = await heldOn(`answer:${answeredOrch}/plan-approval`);
    const onEnded = await heldOn(`answer:${endedOrch}/plan-approval`);
    await q(`update focus_sessions set status = 'cancelled' where id = $1`, [
      endedOrch,
    ]);
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", onAnswered)).toBe("stale");
    expect(await statusOf("focus_sessions", onEnded)).toBe("stale");
  });

  it("a proposal wait keeps the session while the proposal is pending; the decided twin stales", async () => {
    const owner = await session({ idleHours: 0 });
    const pending = await heldOn(
      `proposal:${await proposalUnder(owner, "pending")}`
    );
    const decided = await heldOn(
      `proposal:${await proposalUnder(owner, "rejected")}`
    );
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", pending)).toBe("paused");
    expect(await statusOf("focus_sessions", decided)).toBe("stale");
  });

  // rules/read-performance: the session or proposal a wait names is probed on
  // its key. `'answer:' || lower(asker.id::text)` cast every row's key, a
  // sequential scan of focus_sessions per hold (founder's pod, 13 Dec 2026:
  // 12 ms a probe, ~1 s of each hourly sweep). Negative control: the cast
  // form back keeps the cases above green and this one red.
  it("reads the session or proposal a wait names by its key, never a scan that casts every key", async () => {
    const { sql, params } = new PgDialect().sqlToQuery(
      drizzleSql`select ${focusSessions.id} from ${focusSessions} where ${focusSessionHoldWaitsWhere()}`
    );
    await h.client!.exec(`set enable_seqscan = off;`);
    try {
      const res = await q<Record<string, unknown>>(
        `EXPLAIN (FORMAT JSON) ${sql}`,
        params as unknown[]
      );
      const raw = Object.values(res.rows[0]!)[0];
      type Node = { "Node Type": string; Alias?: string; Plans?: Node[] };
      const root = (
        (typeof raw === "string" ? JSON.parse(raw) : raw) as Array<{
          Plan: Node;
        }>
      )[0]!.Plan;
      const all = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(all)];
      const probes = all(root).filter(
        (n) => n.Alias === "asker" || n.Alias === "wp"
      );
      expect(probes.map((n) => n.Alias).sort()).toEqual(["asker", "wp"]);
      for (const n of probes) {
        expect(n["Node Type"], JSON.stringify(n)).toMatch(
          /^Index (Only )?Scan$/
        );
      }
    } finally {
      await h.client!.exec(`reset enable_seqscan;`);
    }
  });

  it("only the CURRENT hold counts: a session resumed since its wait pause is reaped as usual", async () => {
    const orch = await session({ idleHours: 0, outputs: [APPROVAL] });
    const resumed = await heldOn(`answer:${orch}/plan-approval`);
    await setSessionStatus(db as never, {
      sessionId: resumed,
      from: "paused",
      to: "active",
      actor: { kind: "system" },
    });
    await q(
      `update focus_sessions set updated_at = now() - interval '30 hours' where id = $1`,
      [resumed]
    );
    await handleFocusSessionReaper();
    expect(await statusOf("focus_sessions", resumed)).toBe("stale");
  });
});

describe("automation-run reaper", () => {
  async function staleRun(
    outputs: unknown[]
  ): Promise<{ run: string; sess: string }> {
    const run = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, status, started_at) values ($1, $2, 'running', now() - interval '2 hours')`,
      [run, randomUUID()]
    );
    const sess = await session({
      idleHours: 1,
      outputs,
      metadata: { automationRunId: run },
    });
    return { run, sess };
  }

  it("marks a stale run whose session owes the person WAITING, and leaves the session open", async () => {
    const owing = await staleRun(OWED);
    const orphan = await staleRun(DONE);
    await handleAutomationRunReaper();
    expect(await statusOf("automation_runs", owing.run)).toBe("waiting_on_you");
    expect(closed).not.toContain(owing.sess);
    // The twin is still an orphan: failed and closed, as before.
    expect(await statusOf("automation_runs", orphan.run)).toBe("failed");
    expect(closed).toContain(orphan.sess);
  });
  it("UNPARK: once the session no longer owes the person, the parked run leaves waiting (swept as usual)", async () => {
    const parked = await staleRun(OWED);
    await handleAutomationRunReaper();
    expect(await statusOf("automation_runs", parked.run)).toBe(
      "waiting_on_you"
    );
    // The person answers.
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [parked.sess, JSON.stringify(DONE)]
    );
    await handleAutomationRunReaper();
    expect(await statusOf("automation_runs", parked.run)).toBe("failed");
  });

  it("a CLOSED session with a leftover owed slot never parks its run", async () => {
    const run = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, status, started_at) values ($1, $2, 'running', now() - interval '2 hours')`,
      [run, randomUUID()]
    );
    await session({
      idleHours: 1,
      outputs: OWED,
      status: "closed",
      metadata: { automationRunId: run },
    });
    await handleAutomationRunReaper();
    expect(await statusOf("automation_runs", run)).toBe("failed");
  });
});

describe("playbook-run reaper", () => {
  async function staleRun(
    outputs: unknown[]
  ): Promise<{ run: string; sess: string }> {
    const sess = await session({ idleHours: 30, outputs, status: "stale" });
    const run = randomUUID();
    // IS-held: the non-owing twin must keep the FAIL verdict (D6 stales an
    // external agent's quiet run instead — covered in its own block below).
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
       values ($1, $2, $3, 'is-agent', 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
      [run, randomUUID(), sess]
    );
    return { run, sess };
  }

  it("marks a quiet run whose session owes the person WAITING, never failed; the twin fails", async () => {
    const owing = await staleRun(OWED);
    const orphan = await staleRun(DONE);
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", owing.run)).toBe("waiting_on_you");
    expect(closed).not.toContain(owing.sess);
    expect(await statusOf("playbook_runs", orphan.run)).toBe("failed");
    expect(closed).toContain(orphan.sess);
  });
  it("UNPARK: an answered session releases its parked run back to the sweeps", async () => {
    const parked = await staleRun(OWED);
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", parked.run)).toBe("waiting_on_you");
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [parked.sess, JSON.stringify(DONE)]
    );
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", parked.run)).toBe("failed");
  });

  it("a CLOSED session with a leftover owed slot never parks its run", async () => {
    const sess = await session({
      idleHours: 30,
      outputs: OWED,
      status: "closed",
    });
    const run = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
       values ($1, $2, $3, 'external-agent', 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
      [run, randomUUID(), sess]
    );
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", run)).toBe("failed");
  });
});

describe("D6 — a quiet run an EXTERNAL agent holds goes stale, never failed", () => {
  async function quietRun(opts: {
    executor: "is-agent" | "external-agent";
    sessionStatus?: string;
    clientKey?: string;
  }): Promise<{ run: string; sess: string }> {
    const sess = await session({
      idleHours: 30,
      status: opts.sessionStatus ?? "active",
      metadata: opts.clientKey ? { clientKey: opts.clientKey } : {},
    });
    const run = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
       values ($1, $2, $3, $4, 'running', now() - interval '30 hours', 'u1', '{}'::jsonb)`,
      [run, randomUUID(), sess, opts.executor]
    );
    return { run, sess };
  }
  const completedAtOf = async (id: string) =>
    (
      await q<{ completed_at: unknown }>(
        `select completed_at from playbook_runs where id = $1`,
        [id]
      )
    ).rows[0]!.completed_at;

  it("an external-agent run is marked stale with its session (open, no completedAt, never closed); the IS twin fails", async () => {
    const ext = await quietRun({ executor: "external-agent" });
    const is = await quietRun({ executor: "is-agent" });
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", ext.run)).toBe("stale");
    expect(await completedAtOf(ext.run)).toBeNull();
    expect(await statusOf("focus_sessions", ext.sess)).toBe("stale");
    // Its session's stale stamp owes the session's transition, the system's.
    const owed = (
      await q<{ transition: Record<string, unknown> }>(
        `select transition from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
        [ext.sess]
      )
    ).rows;
    expect(owed).toHaveLength(1);
    expect(owed[0]!.transition).toMatchObject({
      subjectType: "focus_session",
      to: "stale",
      category: "paused",
      actorKind: "system",
    });
    expect(closed).not.toContain(ext.sess);
    expect(await statusOf("playbook_runs", is.run)).toBe("failed");
    expect(closed).toContain(is.sess);
  });

  it("a session an external KEY opened (start_session + templateId) holds its run, even with executor is-agent; an IS session does not", async () => {
    const keyed = await quietRun({ executor: "is-agent", clientKey: "key:k1" });
    const isOwned = await quietRun({
      executor: "is-agent",
      clientKey: "agent:a1",
    });
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", keyed.run)).toBe("stale");
    expect(await statusOf("playbook_runs", isOwned.run)).toBe("failed");
  });

  it("a stale run is left alone by later sweeps (not terminal, nothing to re-fail)", async () => {
    const ext = await quietRun({ executor: "external-agent" });
    await handlePlaybookRunReaper();
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", ext.run)).toBe("stale");
    expect(closed).not.toContain(ext.sess);
  });

  it("an external-agent run under a CLOSED session has nothing to come back to — it fails", async () => {
    const gone = await quietRun({
      executor: "external-agent",
      sessionStatus: "closed",
    });
    await handlePlaybookRunReaper();
    expect(await statusOf("playbook_runs", gone.run)).toBe("failed");
  });
});

describe("closeSessionViaDoor — the executor's end-of-run close", () => {
  it("returns null and never reaches the close door for a session that owes the person", async () => {
    const owing = await session({ idleHours: 0, outputs: OWED });
    const clear = await session({ idleHours: 0, outputs: DONE });
    expect(
      await closeSessionViaDoor({ sessionId: owing, userId: "u1" })
    ).toBeNull();
    expect(
      await closeSessionViaDoor({ sessionId: clear, userId: "u1" })
    ).not.toBeNull();
    expect(closed).toEqual([clear]);
  });

  it("a retired slot no longer holds the session open (the predicate is THE owed one)", async () => {
    const retired = await session({
      idleHours: 0,
      outputs: [{ ...OWED[0], retiredAt: "2026-09-02T00:00:00.000Z" }],
    });
    expect(
      await closeSessionViaDoor({ sessionId: retired, userId: "u1" })
    ).not.toBeNull();
  });
});
