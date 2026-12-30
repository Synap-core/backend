/**
 * WHO HAS IT — `readSessionHolder` and the packet's `holder` section, read
 * back out of PGlite with every @synap/database table.
 *
 * Pinned (the five cases B8 builds its screens on):
 *   - a session held by a running worker: its live runner says `busy` → the
 *     agent at work, named "<agent> on <computer>", served (nobodyRuns false);
 *   - held, but nothing runs the agent (its computer's runner stamp is older
 *     than the live window): the agent, stopped, `nobodyRuns: true`;
 *   - handed back to the person: the agent is not at work and the person owes
 *     a slot → the person, with the slot's wait kind, the agent still named;
 *   - unassigned: no agent anywhere → nobody (`no_agent`);
 *   - a failed read is `unavailable`, never "nobody";
 * and the packet's section is the same answer as the standalone read (one
 * derivation, two doors). Sessions cockpit C4/C5 add:
 *   - a live runner saying `needs_answer` → the person, wait kind `answer`;
 *   - an ENDED runner with a roster → the agent, stopped (never "nobody");
 *   - THE CONVERGENCE GUARD: the rows' holder (`attachSessionHolder` over
 *     `attachSessionLiveness`, the list and graph doors' composition, every
 *     row in ONE batch) equals `readSessionHolder` row by row. Same code path,
 *     so it proves sameness only: a batch loader that mis-keys one session's
 *     facts onto another fails it, which one-row reads never could;
 *   - the bound: ~500 rows cost the same number of queries as 5.
 * Nobody running it (0497) adds: a claim hides it unless the runner ledger
 * says its run died (bug 0b982dee), the header names the agent the Inbox
 * names when the session reads agent_not_running, and the rule reads the
 * wake of the handed agents only, never the person's whole roster.
 *
 * Only `getEffectiveLifecycle` is stubbed (no lifecycle is under test).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    getDb: async () => holder.db,
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle() {
        return null;
      }
    },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import {
  runWithCallingKey,
  runWithClientKey,
  sessionHandedAgentsSql,
} from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { PULL_LIVE_WINDOW_MS } from "../../agent-presence.js";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import {
  attachSessionHolder,
  deriveSessionHolder,
  readSessionHolder,
} from "../session-holder.js";
import {
  loadSessionRunners,
  resetRunnerReportDebounce,
  stampWritingRunner,
} from "../session-runners.js";
import { attachSessionLiveness } from "../session-list-rows.js";
import { attachNextMove } from "../session-path-sections.js";
import { readAgentsForHandoff } from "../../agent-dispatch/agents-for-handoff.js";
import { needsYouItems, needsYouReason } from "@synap-core/types/units";
import { resolveCannotRunLine } from "@synap-core/types/vocabulary";
import { projectContinuationPacket } from "../continuation-packet.js";
import {
  NOBODY_RUNNING_AFTER_MS,
  agentsWithLiveRun,
  listSessionsNobodyRuns,
  nobodyRunningSince,
} from "../../agent-dispatch/nobody-running.js";
import { listSessionsWaitingOnYouToRun } from "../../signals/permission-sessions.js";
import {
  countNeedsYou,
  signalFromPermissionSession,
} from "../../signals/needs-you-union.js";

const OWNER = randomUUID();
const W = randomUUID();
/** The owner's computer, named "devbox". */
const DEVBOX = randomUUID();
/** On DEVBOX; its worker served it 30 s ago. */
const WORKER = randomUUID();
/** On DEVBOX; its worker last served it two hours ago. */
const STALE = randomUUID();
/** On DEVBOX too, as stale: a second agent the person could be waiting on. */
const STALE_2 = randomUUID();

const S_RUNNING = randomUUID();
const S_NOBODY_RUNS = randomUUID();
const S_HANDED_BACK = randomUUID();
const S_UNASSIGNED = randomUUID();
const S_CLOSED = randomUUID();
const S_ANSWER = randomUUID();
const S_RUNNER_ENDED = randomUUID();
/** Handed to STALE_2, nobody runs it. */
const S_NOBODY_RUNS_2 = randomUUID();
/** STALE started it itself: its conversation's, never handed work. */
const S_SELF_STARTED = randomUUID();
/** The bound test's sessions: plain, unassigned. */
const BULK = Array.from({ length: 500 }, () => randomUUID());

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** When the agent handed the credential back. */
const OWED_SINCE = ago(120_000);

async function session(
  id: string,
  o: { status?: string; agentIds?: string[]; outputs?: unknown[] } = {}
) {
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, agent_ids, expected_outputs, metadata, started_at, created_at, updated_at)
     values ($1, $2, $3, 'Make a video', 'Do it', $4, 'user', $5::text[], $6::jsonb, '{}'::jsonb, now(), now(), now())`,
    [
      id,
      OWNER,
      W,
      o.status ?? "active",
      o.agentIds ?? [],
      JSON.stringify(o.outputs ?? []),
    ]
  );
}

const row = async (id: string) => {
  const db = holder.db as ReturnType<typeof drizzle<typeof schema>>;
  const [r] = await db
    .select()
    .from(schema.focusSessions)
    .where(eq(schema.focusSessions.id, id));
  if (!r) throw new Error(`no session ${id}`);
  return r;
};

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  holder.db = drizzle(client, { schema });

  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, owner_id, name, workspace_type) values ($1, $2, 'Content OS', 'personal')`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), W, OWNER]
  );
  const agent = (
    id: string,
    name: string,
    agentType: string,
    host: string | null
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id) values ($1, $2, $3, 'agent', $4, $5, $6)`,
      [id, `${id}@x.test`, name, agentType, OWNER, host]
    );
  await agent(DEVBOX, "devbox", "machine", null);
  await agent(WORKER, "Claude Code", "claude-code", DEVBOX);
  await agent(STALE, "Codex", "codex", DEVBOX);
  const key = (agentId: string, servedAt: string) =>
    q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, worker_served_at, created_at)
       values ($1, $2, 'hub_inbound', $3, true, $4, 'devbox', $4, now())`,
      [randomUUID(), agentId, OWNER, servedAt]
    );
  await key(WORKER, ago(30_000));
  await key(STALE, ago(PULL_LIVE_WINDOW_MS + 3_600_000));
  await agent(STALE_2, "Gemini", "gemini", DEVBOX);
  await key(STALE_2, ago(PULL_LIVE_WINDOW_MS + 3_600_000));

  // 1. Held by a running worker: its runner is live and says busy.
  await session(S_RUNNING, { agentIds: [WORKER] });
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, 'claude-code', 'conv-1', '', 'busy', now() - interval '20 seconds', now() - interval '20 seconds', now() - interval '5 minutes', now() - interval '10 seconds')`,
    [
      S_RUNNING,
      `key:${randomUUID()}|conv:claude-code:conv-1`,
      OWNER,
      WORKER,
      randomUUID(),
    ]
  );
  // 2. Held, but nothing runs the agent now.
  await session(S_NOBODY_RUNS, { agentIds: [STALE] });
  await session(S_NOBODY_RUNS_2, { agentIds: [STALE_2] });
  await session(S_SELF_STARTED, { agentIds: [STALE] });
  await q(
    `update focus_sessions set metadata = jsonb_build_object('startedByAgentId', $2::text) where id = $1`,
    [S_SELF_STARTED, STALE]
  );
  // 3. Handed back: the agent asked for a credential and stopped.
  await session(S_HANDED_BACK, {
    agentIds: [WORKER],
    outputs: [
      {
        key: "stripe-key",
        label: "Stripe key",
        kind: "secret",
        owner: "human",
        status: "pending",
        blockedReason: "credential",
        owedSince: OWED_SINCE,
      },
    ],
  });
  // 4. Unassigned: no agent on it.
  await session(S_UNASSIGNED);
  // 5. Ended.
  await session(S_CLOSED, { status: "closed", agentIds: [WORKER] });
  // 6. A question waits at the terminal: its runner says needs_answer.
  // 7. Its runner said `ended`: not live, the roster's live rule decides.
  const runnerRow = (sessionId: string, conv: string, state: string) =>
    q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'claude-code', $6, 'mac-a:4242:1761600000000', $7, now() - interval '40 seconds', now() - interval '40 seconds', now() - interval '5 minutes', now() - interval '10 seconds')`,
      [
        sessionId,
        `key:${randomUUID()}|conv:claude-code:${conv}`,
        OWNER,
        WORKER,
        randomUUID(),
        conv,
        state,
      ]
    );
  await session(S_ANSWER, { agentIds: [WORKER] });
  await runnerRow(S_ANSWER, "conv-2", "needs_answer");
  await session(S_RUNNER_ENDED, { agentIds: [WORKER] });
  await runnerRow(S_RUNNER_ENDED, "conv-3", "ended");
  // The bound's sessions, in one statement (a hook has seconds, not minutes).
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, agent_ids, expected_outputs, metadata, started_at, created_at, updated_at)
     select id, $2, $3, 'Make a video', 'Do it', 'active', 'user', '{}'::text[], '[]'::jsonb, '{}'::jsonb, now(), now(), now()
     from unnest($1::uuid[]) as id`,
    [BULK, OWNER, W]
  );
});

const read = async (id: string) =>
  readSessionHolder(await row(id), { userId: OWNER });

describe("readSessionHolder", () => {
  it("a session held by a running worker: the agent at work, on its computer, served", async () => {
    const section = await read(S_RUNNING);
    expect(section.status).toBe("ok");
    if (section.status !== "ok") return;
    expect(section.holder).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      source: { from: "runner", state: "busy" },
      agent: {
        agentUserId: WORKER,
        displayName: "Claude Code on devbox",
        computer: { agentUserId: DEVBOX, name: "devbox", source: "host" },
        reach: "pull",
        nobodyRuns: false,
      },
    });
    expect(section.holder.since).not.toBeNull();
  });

  it("handed but nothing runs the agent, and nothing can wake it: the person's, at once (0497)", async () => {
    // STALE's computer has no waker: `cant_wake` (no_waker), so the session
    // handed to it waits on the person from the moment it was handed.
    const section = await read(S_NOBODY_RUNS);
    expect(section).toMatchObject({
      status: "ok",
      holder: {
        kind: "person",
        waitKind: "agent_not_running",
        source: { from: "nobody_running" },
        agent: {
          agentUserId: STALE,
          displayName: "Codex on devbox",
          nobodyRuns: true,
        },
      },
    });
    if (section.status === "ok") expect(section.holder.since).not.toBeNull();
  });

  it("handed back to the person: the person's wait kind, the agent still named", async () => {
    const section = await read(S_HANDED_BACK);
    expect(section).toMatchObject({
      status: "ok",
      holder: {
        kind: "person",
        waitKind: "access",
        since: OWED_SINCE,
        source: { from: "waiting_on" },
        agent: { agentUserId: WORKER },
      },
    });
  });

  it("unassigned: nobody, because no agent is on it", async () => {
    expect(await read(S_UNASSIGNED)).toEqual({
      status: "ok",
      holder: {
        kind: "nobody",
        waitKind: null,
        since: null,
        agent: null,
        runner: null,
        source: { from: "roster" },
        reason: "no_agent",
      },
    });
  });

  it("an ended session: nobody, because it ended", async () => {
    expect(await read(S_CLOSED)).toMatchObject({
      status: "ok",
      holder: { kind: "nobody", reason: "ended", agent: null },
    });
  });

  it("a failed read is unavailable, never nobody", async () => {
    const broken = {
      select: () => {
        throw new Error("connection reset");
      },
    } as never;
    for (const id of [S_RUNNING, S_UNASSIGNED]) {
      const section = await readSessionHolder(await row(id), {
        userId: OWNER,
        database: broken,
      });
      expect(section).toEqual({
        status: "unavailable",
        reason: "Who has this session could not be read.",
      });
    }
  });
});

describe("readSessionHolder — the runner words (cockpit C4)", () => {
  it("needs_answer: the person, wait kind answer, the agent named", async () => {
    expect(await read(S_ANSWER)).toMatchObject({
      status: "ok",
      holder: {
        kind: "person",
        waitKind: "answer",
        source: { from: "runner", state: "needs_answer" },
        agent: { agentUserId: WORKER },
      },
    });
  });

  it("an ended runner with a roster: the agent, stopped — never nobody", async () => {
    expect(await read(S_RUNNER_ENDED)).toMatchObject({
      status: "ok",
      holder: {
        kind: "agent",
        waitKind: "agent_stopped",
        agent: { agentUserId: WORKER },
      },
    });
  });
});

const CASES = [
  S_RUNNING,
  S_NOBODY_RUNS,
  S_HANDED_BACK,
  S_UNASSIGNED,
  S_CLOSED,
  S_ANSWER,
  S_RUNNER_ENDED,
];

/** The list and graph doors' composition: liveness attached, then the holder. */
const attachRows = async (ids: readonly string[]) =>
  attachSessionHolder(
    await attachSessionLiveness(await Promise.all(ids.map(row)), {
      userId: OWNER,
      roster: false,
    }),
    { userId: OWNER, roster: false }
  );

describe("the rows' holder (attachSessionHolder, cockpit C5)", () => {
  it("CONVERGENCE: every row's holder, read in one batch, is the session read's own answer", async () => {
    const rows = await attachRows(CASES);
    for (const r of rows) {
      expect({ id: r.id, holder: r.holder }).toEqual({
        id: r.id,
        holder: await readSessionHolder(await row(r.id), { userId: OWNER }),
      });
    }
    // Non-vacuity: the batch held every word the guard is about.
    const words = rows.map((r) =>
      r.holder.status === "ok" ? r.holder.holder.waitKind : "unavailable"
    );
    expect(words).toEqual(
      expect.arrayContaining([
        "agent_work",
        "answer",
        "agent_stopped",
        "agent_not_running",
        null,
      ])
    );
    expect(words).not.toContain("unavailable");
  });

  it("a failed fact makes THAT row unavailable, never nobody; the others still read", async () => {
    const rows = await Promise.all([S_RUNNING, S_UNASSIGNED].map(row));
    const [running, unassigned] = await attachSessionHolder(
      [
        { ...rows[0]!, live: null },
        { ...rows[1]!, live: undefined },
      ],
      { userId: OWNER }
    );
    expect(running!.holder).toEqual({
      status: "unavailable",
      reason: "Who has this session could not be read.",
    });
    expect(unassigned!.holder).toMatchObject({
      status: "ok",
      holder: { kind: "nobody", reason: "no_agent" },
    });
  });

  it("BOUND: ~500 rows cost the same number of queries as 5", async () => {
    const counted = async (ids: readonly string[]) => {
      const live = await attachSessionLiveness(
        await Promise.all(ids.map(row)),
        { userId: OWNER, roster: false }
      );
      const original = client.query.bind(client);
      let n = 0;
      client.query = ((...args: Parameters<typeof original>) => {
        n++;
        return original(...args);
      }) as typeof client.query;
      const started = performance.now();
      try {
        const out = await attachSessionHolder(live, { userId: OWNER });
        expect(out.every((r) => r.holder.status === "ok")).toBe(true);
      } finally {
        client.query = original;
      }
      return { n, ms: performance.now() - started };
    };
    const few = await counted([...BULK.slice(0, 4), S_RUNNING]);
    const many = await counted([...BULK, S_RUNNING]);
    expect(many.n).toBe(few.n);
    expect(many.n).toBeLessThanOrEqual(20);
    // The cost the PR reports (PGlite, one process): queries and time.
    console.info(
      `[holder bound] 5 rows: ${few.n} queries ${few.ms.toFixed(0)} ms; ${BULK.length + 1} rows: ${many.n} queries ${many.ms.toFixed(0)} ms`
    );
  });
});

describe("the packet's holder", () => {
  it("is the same answer as the standalone read", async () => {
    for (const id of [
      S_RUNNING,
      S_NOBODY_RUNS,
      S_HANDED_BACK,
      S_UNASSIGNED,
      S_ANSWER,
      S_RUNNER_ENDED,
    ]) {
      const r = await row(id);
      const packet = await projectContinuationPacket(r, { userId: OWNER });
      const alone = await readSessionHolder(r, { userId: OWNER });
      expect(packet.holder).toEqual(alone);
    }
  });
});

describe("nobody is running it (0497)", () => {
  it("the rule: at once when it cannot be woken; after the lease and the claim window when it can, or a runner stamped it awake", () => {
    const handedAt = new Date("2026-12-09T10:00:00Z");
    const at = (ms: number) => new Date(handedAt.getTime() + ms);
    expect(
      nobodyRunningSince({ wake: "cant_wake", handedAt, now: at(1_000) })
    ).toEqual(handedAt);
    expect(
      nobodyRunningSince({
        wake: "can_wake",
        handedAt,
        now: at(NOBODY_RUNNING_AFTER_MS - 1),
      })
    ).toBeNull();
    expect(
      nobodyRunningSince({
        wake: "can_wake",
        handedAt,
        now: at(NOBODY_RUNNING_AFTER_MS),
      })
    ).toEqual(at(NOBODY_RUNNING_AFTER_MS));
    // A runner's stamp says when a process running the agent last called,
    // never that a run works THIS session (be72c0ea): as due as can_wake.
    expect(
      nobodyRunningSince({
        wake: "awake",
        handedAt,
        now: at(NOBODY_RUNNING_AFTER_MS - 1),
      })
    ).toBeNull();
    expect(
      nobodyRunningSince({
        wake: "awake",
        handedAt,
        now: at(NOBODY_RUNNING_AFTER_MS),
      })
    ).toEqual(at(NOBODY_RUNNING_AFTER_MS));
  });

  it("surfaces in needs-you: one session-permission row, wait kind agent_not_running, counted", async () => {
    const { sessions } = await listSessionsWaitingOnYouToRun({
      userId: OWNER,
    });
    const mine = sessions.filter((r) => r.id === S_NOBODY_RUNS);
    expect(mine).toHaveLength(1);
    // S_RUNNER_ENDED was handed just now to an agent a runner serves: not
    // due yet, no row.
    expect(sessions.map((r) => r.id)).not.toContain(S_RUNNER_ENDED);
    // A session with a live run of its agent never waits on the person.
    expect(sessions.map((r) => r.id)).not.toContain(S_RUNNING);
    const signal = signalFromPermissionSession(mine[0]!);
    expect(signal).toMatchObject({
      kind: "session-permission",
      waitKind: "agent_not_running",
      why: "Agent not running",
      needsYouClass: "needs_you",
      target: { kind: "session", id: S_NOBODY_RUNS },
    });
    expect(
      countNeedsYou({
        distinctClusters: 0,
        clustersTruncated: false,
        notifications: [],
        clusters: [],
        notificationsTruncated: false,
        owedSlots: [],
        owedTruncated: false,
        permissionSessions: mine,
      }).needsYou
    ).toBe(1);
  });

  it("a wakeable agent: the person is told only once the lease and the claim window passed", async () => {
    // A waker holds DEVBOX's lease with "Wakes agents" on: STALE can_wake.
    const wakerKey = randomUUID();
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, worker_served_at, worker_served_version, created_at)
       values ($1, $2, 'user_pat', $3, true, now(), $4, now())`,
      [wakerKey, DEVBOX, OWNER, CLI_MIN_VERSION]
    );
    await q(
      `update users set agent_metadata = '{"wakesAgents": true}'::jsonb where id = $1`,
      [DEVBOX]
    );
    try {
      // Handed just now: not yet.
      expect(await read(S_NOBODY_RUNS)).toMatchObject({
        status: "ok",
        holder: { kind: "agent", waitKind: "agent_stopped" },
      });
      // Handed past the lease and the claim window: the person's.
      await q(
        `update focus_sessions set started_at = now() - make_interval(secs => $2) where id = $1`,
        [S_NOBODY_RUNS, NOBODY_RUNNING_AFTER_MS / 1000 + 60]
      );
      expect(await read(S_NOBODY_RUNS)).toMatchObject({
        status: "ok",
        holder: { kind: "person", waitKind: "agent_not_running" },
      });
    } finally {
      await q(`delete from api_keys where id = $1`, [wakerKey]);
      await q(`update users set agent_metadata = null where id = $1`, [DEVBOX]);
      await q(`update focus_sessions set started_at = now() where id = $1`, [
        S_NOBODY_RUNS,
      ]);
    }
  });
});

describe("nobody is running it: the SESSION decides, never the agent's served stamp (be72c0ea)", () => {
  /** An agent on DEVBOX whose runner stamped it 30 s ago: the roster reads it awake. */
  const stampedAgent = async (name: string) => {
    const id = randomUUID();
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id) values ($1, $2, $3, 'agent', 'claude-code', $4, $5)`,
      [id, `${id}@x.test`, name, OWNER, DEVBOX]
    );
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, worker_served_at, created_at)
       values ($1, $2, 'hub_inbound', $3, true, $4, 'devbox', $4, now())`,
      [randomUUID(), id, OWNER, ago(30_000)]
    );
    return id;
  };
  /** A run of `agent` on `sessionId`, seen just now, in `state`. */
  const runOf = (sessionId: string, agent: string, state: string) => {
    const conv = randomUUID();
    return q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'claude-code', $6, '', $7, now(), now(), now(), now())`,
      [
        sessionId,
        `key:${randomUUID()}|conv:claude-code:${conv}`,
        OWNER,
        agent,
        randomUUID(),
        conv,
        state,
      ]
    );
  };
  /** A session handed to `agent` longer ago than the window. */
  const handedPastWindow = async (agent: string) => {
    const id = randomUUID();
    await session(id, { agentIds: [agent] });
    await q(
      `update focus_sessions set started_at = now() - make_interval(secs => $2) where id = $1`,
      [id, NOBODY_RUNNING_AFTER_MS / 1000 + 60]
    );
    return id;
  };
  const cleanUp = async (ids: string[]) => {
    for (const id of ids) {
      await q(`delete from session_runners where session_id = $1`, [id]);
      await q(`update focus_sessions set status = 'closed' where id = $1`, [
        id,
      ]);
    }
  };
  const nobodyRuns = async (id: string) => {
    const { sessions } = await listSessionsNobodyRuns({
      userId: OWNER,
      sessionIds: [id],
    });
    return sessions.map((r) => [r.id, r.agentUserId]);
  };

  it("a run that finished stays finished when its agent writes again without one", async () => {
    const HERMES = await stampedAgent("Hermes");
    const S = await handedPastWindow(HERMES);
    await runOf(S, HERMES, "ended");
    await q(
      `update session_runners set verdict = 'done', last_seen_at = now() - interval '1 minute', state_reported_at = now() - interval '1 minute' where session_id = $1`,
      [S]
    );
    const key = randomUUID();
    resetRunnerReportDebounce();
    await runWithCallingKey(key, () =>
      runWithClientKey(`key:${key}|conv:${randomUUID()}`, () =>
        stampWritingRunner({
          sessionId: S,
          ownerId: OWNER,
          agentUserId: HERMES,
        })
      )
    );
    const r = await listSessionsNobodyRuns({
      userId: OWNER,
      sessionIds: [S],
    });
    expect(r.finished.map((s) => [s.id, s.agentUserId])).toEqual([[S, HERMES]]);
  });

  it("an agent that only WROTE to it, with no run, still reads as not running", async () => {
    const HERMES = await stampedAgent("Hermes");
    const S = await handedPastWindow(HERMES);
    const key = randomUUID();
    resetRunnerReportDebounce();
    expect(
      await runWithCallingKey(key, () =>
        runWithClientKey(`key:${key}|conv:${randomUUID()}`, () =>
          stampWritingRunner({
            sessionId: S,
            ownerId: OWNER,
            agentUserId: HERMES,
          })
        )
      )
    ).toBe(true);
    // Seen on the session, and nobody is running it: both.
    expect(await loadSessionRunners(S)).toEqual([
      expect.objectContaining({ agentUserId: HERMES, live: true }),
    ]);
    expect(await nobodyRuns(S)).toEqual([[S, HERMES]]);
    expect(await agentsWithLiveRun([HERMES])).toEqual(new Set());
  });

  it("a session handed to an agent a runner stamped awake, no run of it live anywhere, past the window: the person is told", async () => {
    // Hermes, 16 Dec 2026: a one-shot run ended, its stamp stayed fresh
    // (`awake`, nobodyRuns false) while no process ran; the session handed to
    // it waited 13 minutes and the person saw nothing.
    const HERMES = await stampedAgent("Hermes");
    const DONE = randomUUID();
    await session(DONE, { status: "closed", agentIds: [HERMES] });
    await runOf(DONE, HERMES, "ended");
    const S = await handedPastWindow(HERMES);
    try {
      expect(await nobodyRuns(S)).toEqual([[S, HERMES]]);
      expect(await read(S)).toMatchObject({
        status: "ok",
        holder: { kind: "person", waitKind: "agent_not_running" },
      });
      // A live run of it on the session: somebody runs it, no row.
      await runOf(S, HERMES, "busy");
      expect(await nobodyRuns(S)).toEqual([]);
    } finally {
      await cleanUp([S, DONE]);
    }
  });

  it("its run on the session FINISHED since the hand (ended, verdict done): ready to review, never 'Agent not running' (plan 25a50ba4 L2, finding 78c71db2)", async () => {
    // Minerve v4, 16 Dec 2026: Hermes ended its run `done` and handed back in
    // the room; the session read "Agent not running".
    const HERMES = await stampedAgent("Hermes");
    const S = await handedPastWindow(HERMES);
    const finished = async () => {
      const r = await listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S],
      });
      return {
        sessions: r.sessions.map((s) => s.id),
        finished: r.finished.map((s) => [s.id, s.agentUserId]),
      };
    };
    try {
      await runOf(S, HERMES, "ended");
      await q(
        `update session_runners set verdict = 'done' where session_id = $1`,
        [S]
      );
      expect(await finished()).toEqual({
        sessions: [],
        finished: [[S, HERMES]],
      });
      expect(await read(S)).not.toMatchObject({
        holder: { waitKind: "agent_not_running" },
      });
      // Its needs-you row: ready to review, naming no agent to start.
      const { sessions: rows } = await listSessionsWaitingOnYouToRun({
        userId: OWNER,
        sessionId: S,
      });
      expect(
        rows.map((r) => {
          const s = signalFromPermissionSession(r);
          return [s.target?.id, s.waitKind, s.why, s.notRunningAgent ?? null];
        })
      ).toEqual([[S, "try_it", "Ready to review", null]]);
      // It stopped on something only a person can clear: not a finish.
      await q(
        `update session_runners set verdict = 'blocked', verdict_reason = 'a writable sandbox is needed' where session_id = $1`,
        [S]
      );
      expect(await finished()).toEqual({ sessions: [S], finished: [] });
      // Nobody runs it, and the holder still names the run that DID run and
      // how it ended, with its reason: the session page's "Who runs it" says
      // "Last run: blocked", never "Nothing has picked it up" (finding
      // 86dca58d).
      expect(await read(S)).toMatchObject({
        status: "ok",
        holder: {
          waitKind: "agent_not_running",
          agent: { agentUserId: HERMES },
          runner: {
            live: false,
            state: "ended",
            verdict: "blocked",
            verdictReason: "a writable sandbox is needed",
          },
        },
      });
      // Done, but replaced (fenced): not a finish either.
      await q(
        `update session_runners set verdict = 'done', fenced_at = now(), fenced_by = 'stop' where session_id = $1`,
        [S]
      );
      expect(await finished()).toEqual({ sessions: [S], finished: [] });
    } finally {
      await cleanUp([S]);
    }
  });

  it("its run cannot run for a HELD reason (0557): Needs-you says the vocabulary's line with its door, the holder's runner carries the code; a transient code reads 'Agent not running'", async () => {
    // The pod refused Codex its GitHub pass (GITHUB_PUSH_NOT_GRANTED, 20 Dec
    // 2026) and the person read only "Agent not running".
    const HERMES = await stampedAgent("Hermes");
    const S = await handedPastWindow(HERMES);
    const row = async () => {
      const { sessions: rows } = await listSessionsWaitingOnYouToRun({
        userId: OWNER,
        sessionId: S,
      });
      return rows.map((r) => {
        const s = signalFromPermissionSession(r);
        return [s.waitKind, s.why, s.notRunningAgent?.cannotRun ?? null];
      });
    };
    try {
      await runOf(S, HERMES, "ended");
      await q(
        `update session_runners set verdict = 'blocked', verdict_reason = 'GITHUB_PUSH_NOT_GRANTED: not allowed', reason_code = 'GITHUB_PUSH_NOT_GRANTED' where session_id = $1`,
        [S]
      );
      const [nobody] = (
        await listSessionsNobodyRuns({ userId: OWNER, sessionIds: [S] })
      ).sessions;
      expect(nobody?.cannotRun).toBe("GITHUB_PUSH_NOT_GRANTED");
      expect(await row()).toEqual([
        [
          "agent_not_running",
          resolveCannotRunLine({ code: "GITHUB_PUSH_NOT_GRANTED" }),
          {
            code: "GITHUB_PUSH_NOT_GRANTED",
            door: "pod-admin:settings/review#github-push",
          },
        ],
      ]);
      // "Who runs it" reads the same code off the holder's runner.
      expect(await read(S)).toMatchObject({
        status: "ok",
        holder: {
          waitKind: "agent_not_running",
          runner: { live: false, reasonCode: "GITHUB_PUSH_NOT_GRANTED" },
        },
      });
      // A transient code (never written by the pod, here by hand): nothing
      // held, the row reads "Agent not running" with no door.
      await q(
        `update session_runners set reason_code = 'GITHUB_MINT_FAILED' where session_id = $1`,
        [S]
      );
      expect(await row()).toEqual([
        ["agent_not_running", "Agent not running", null],
      ]);
      // Replaced (fenced): its held reason is that run's, not the session's.
      await q(
        `update session_runners set reason_code = 'GITHUB_PUSH_NOT_GRANTED', fenced_at = now(), fenced_by = 'stop' where session_id = $1`,
        [S]
      );
      expect(await row()).toEqual([
        ["agent_not_running", "Agent not running", null],
      ]);
    } finally {
      await cleanUp([S]);
    }
  });

  it("a run that said `done` AFTER its last call is dated by that end report: a hand made in between hides no finish (review of #2197)", async () => {
    // The end report stamps state_since / state_reported_at, never
    // last_seen_at (`reportRunnerState`): session 29995a71's done run was last
    // seen at 14:29:21 and said done at 14:29:53.
    const HERMES = await stampedAgent("Hermes");
    const S = await handedPastWindow(HERMES);
    const handedSecsAgo = NOBODY_RUNNING_AFTER_MS / 1000 + 60;
    const runEnding = (reportedSecsAgo: number) =>
      q(
        `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, verdict, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, 'claude-code', $6, '', 'ended', now() - make_interval(secs => $7), now() - make_interval(secs => $7), 'done', now() - make_interval(secs => $8), now() - make_interval(secs => $8))`,
        [
          S,
          `key:${randomUUID()}|conv:claude-code:${S}`,
          OWNER,
          HERMES,
          randomUUID(),
          S,
          reportedSecsAgo,
          // Last CALL a minute before the hand.
          handedSecsAgo + 60,
        ]
      );
    const read2 = async () => {
      const r = await listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S],
      });
      return {
        sessions: r.sessions.map((s) => s.id),
        finished: r.finished.map((s) => s.id),
      };
    };
    try {
      // Its end report came AFTER the hand: it finished the handed work.
      await runEnding(handedSecsAgo - 30);
      expect(await read2()).toEqual({ sessions: [], finished: [S] });
      // Both its last call and its end before the hand: a new run is owed.
      await q(`delete from session_runners where session_id = $1`, [S]);
      await runEnding(handedSecsAgo + 30);
      expect(await read2()).toEqual({ sessions: [S], finished: [] });
    } finally {
      await cleanUp([S]);
    }
  });

  it("an agent stamped awake that a run is on now, on ANOTHER session, is busy, not gone: no row until that run ends (review of #2033)", async () => {
    // A worker runs one session at a time (`--max-parallel 1`): busy on A, it
    // takes B after. B has no live run of its own, yet nothing waits on the
    // person.
    const SVC = await stampedAgent("Codex service");
    const A = randomUUID();
    await session(A, { agentIds: [SVC] });
    await runOf(A, SVC, "busy");
    const B = await handedPastWindow(SVC);
    try {
      expect(await nobodyRuns(B)).toEqual([]);
      expect(await read(B)).not.toMatchObject({
        holder: { waitKind: "agent_not_running" },
      });
      // Its run on A ends: only the stamp is left, and B waits on the person.
      await q(
        `update session_runners set state = 'ended' where session_id = $1`,
        [A]
      );
      expect(await nobodyRuns(B)).toEqual([[B, SVC]]);
    } finally {
      await cleanUp([A, B]);
    }
  });
});

/**
 * Run `fn`, counting the SQL statements it sends (and keeping their text and
 * their parameters, as JSON).
 */
async function counting<T>(
  fn: () => Promise<T>
): Promise<{ out: T; n: number; sqls: string[]; params: string[] }> {
  const original = client.query.bind(client);
  const sqls: string[] = [];
  const params: string[] = [];
  client.query = ((...args: Parameters<typeof original>) => {
    sqls.push(String(args[0]));
    params.push(JSON.stringify(args[1] ?? []));
    return original(...args);
  }) as typeof client.query;
  try {
    const out = await fn();
    return { out, n: sqls.length, sqls, params };
  } finally {
    client.query = original;
  }
}

/** A waker holds DEVBOX's lease with "Wakes agents" on: its agents can_wake. */
async function withWaker(fn: () => Promise<void>): Promise<void> {
  const wakerKey = randomUUID();
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, worker_served_at, worker_served_version, created_at)
     values ($1, $2, 'user_pat', $3, true, now(), $4, now())`,
    [wakerKey, DEVBOX, OWNER, CLI_MIN_VERSION]
  );
  await q(
    `update users set agent_metadata = '{"wakesAgents": true}'::jsonb where id = $1`,
    [DEVBOX]
  );
  try {
    await fn();
  } finally {
    await q(`delete from api_keys where id = $1`, [wakerKey]);
    await q(`update users set agent_metadata = null where id = $1`, [DEVBOX]);
  }
}

describe("nobody is running it: the review round of #1753", () => {
  it("SCAN: 201 idle sessions agents started themselves never hide a session really handed", async () => {
    const own: string[] = Array.from({ length: 201 }, () => randomUUID());
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, agent_ids, expected_outputs, metadata, started_at, created_at, updated_at)
       select id, $2, $3, 'Its own', 'Its own', 'active', 'agent', array[$4]::text[], '[]'::jsonb,
              jsonb_build_object('startedByAgentId', $4::text), now(), now(), now() + interval '1 hour'
       from unnest($1::uuid[]) as id`,
      [own, OWNER, W, STALE]
    );
    try {
      const { sessions, truncated } = await listSessionsNobodyRuns({
        userId: OWNER,
      });
      expect(sessions.map((s) => s.id)).toContain(S_NOBODY_RUNS);
      expect(sessions.map((s) => s.id)).not.toContain(S_SELF_STARTED);
      expect(sessions.some((s) => own.includes(s.id))).toBe(false);
      expect(truncated).toBe(false);
    } finally {
      await q(`delete from focus_sessions where id = any($1::uuid[])`, [own]);
    }
  });

  it("COST: a session its agent started costs one query, no roster; two waiting agents cost one facts read, not one each", async () => {
    // Measured first and printed, so the PR's before / after numbers come
    // from the same test on both trees (a red run still prints them).
    const self = await counting(() =>
      listSessionsNobodyRuns({ userId: OWNER, sessionIds: [S_SELF_STARTED] })
    );
    const two = await counting(() =>
      listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S_NOBODY_RUNS, S_NOBODY_RUNS_2],
      })
    );
    // The facts read is the one that selects the sessions' titles.
    const factsReads = two.sqls.filter(
      (x) => /from "focus_sessions"/.test(x) && /"title"/.test(x)
    );
    // What a get_session costs (the packet), for the PR's numbers.
    const roster = await counting(() => readAgentsForHandoff(OWNER));
    const packet = async (id: string) => {
      const r = await row(id);
      await projectContinuationPacket(r, { userId: OWNER });
      return (
        await counting(() => projectContinuationPacket(r, { userId: OWNER }))
      ).n;
    };
    console.info(
      `[nobody-running cost] roster ${roster.n} queries; self-started ${self.n}; two handed ${two.n} (facts reads ${factsReads.length}); get_session packet: handed ${await packet(S_NOBODY_RUNS)} queries, self-started ${await packet(S_SELF_STARTED)} queries`
    );

    expect(self.out.sessions).toEqual([]);
    expect(self.n).toBe(1);
    expect(two.out.sessions.map((s) => s.id).sort()).toEqual(
      [S_NOBODY_RUNS, S_NOBODY_RUNS_2].sort()
    );
    expect(factsReads).toHaveLength(1);
  });

  it("NARROW: it reads the wake of the candidates' handed agents only, never the person's whole roster", async () => {
    const roster = await counting(() => readAgentsForHandoff(OWNER));
    const two = await counting(() =>
      listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S_NOBODY_RUNS, S_NOBODY_RUNS_2],
      })
    );
    // The same answer: each session names the agent it was handed to.
    expect(
      Object.fromEntries(two.out.sessions.map((s) => [s.id, s.agentUserId]))
    ).toEqual({ [S_NOBODY_RUNS]: STALE, [S_NOBODY_RUNS_2]: STALE_2 });
    // WORKER is the owner's agent too, handed neither session. The scan can
    // see it (the whole roster names it); the narrow read never does.
    expect(roster.params.some((p) => p.includes(WORKER))).toBe(true);
    expect(two.params.filter((p) => p.includes(WORKER))).toEqual([]);
    // The candidates, the handed agents' rows and one facts read: cheaper
    // than the whole roster alone plus those two reads.
    expect(two.n).toBeLessThan(roster.n + 2);
    console.info(
      `[nobody-running narrow] roster ${roster.n} queries; two handed ${two.n} queries`
    );
  });

  it("GRACE: a late hand of an old session counts from the agent's entry in its room, not from the session's start", async () => {
    const S_LATE = randomUUID();
    const room = randomUUID();
    await session(S_LATE, { agentIds: [STALE] });
    await q(
      `update focus_sessions set channel_id = $2, started_at = now() - interval '2 hours', created_at = now() - interval '2 hours' where id = $1`,
      [S_LATE, room]
    );
    // `attachSessionAgent` enrols the agent in the room as it appends it.
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role, added_by, created_at)
       values ($1, $2, $3, 'ai_agent', 'member', $4, now())`,
      [randomUUID(), room, STALE, OWNER]
    );
    try {
      await withWaker(async () => {
        // Handed just now, to an agent that can be woken: not yet.
        expect(await read(S_LATE)).toMatchObject({
          status: "ok",
          holder: { kind: "agent", waitKind: "agent_stopped" },
        });
        // Handed past the lease and the claim window: the person's.
        await q(
          `update channel_members set created_at = now() - make_interval(secs => $2) where channel_id = $1`,
          [room, NOBODY_RUNNING_AFTER_MS / 1000 + 60]
        );
        expect(await read(S_LATE)).toMatchObject({
          status: "ok",
          holder: { kind: "person", waitKind: "agent_not_running" },
        });
      });
    } finally {
      await q(`delete from channel_members where channel_id = $1`, [room]);
      await q(`delete from focus_sessions where id = $1`, [S_LATE]);
    }
  });

  it("HEADER = INBOX: the row's own needs-you facts count a session nobody runs, as the Inbox does", async () => {
    const rows = await attachNextMove(
      await Promise.all([S_NOBODY_RUNS, S_RUNNING, S_SELF_STARTED].map(row)),
      { userId: OWNER }
    );
    const [handed, running, self] = rows;
    expect(handed!.unitFacts.notRunning).toBe(true);
    expect(needsYouReason(handed!.unitFacts)).toBe("permission");
    expect(needsYouItems(handed!.unitFacts)).toBe(1);
    expect(running!.unitFacts.notRunning).toBe(false);
    expect(self!.unitFacts.notRunning).toBe(false);
    // The same sessions the Inbox draws.
    const { sessions } = await listSessionsWaitingOnYouToRun({
      userId: OWNER,
    });
    const inbox = new Set(sessions.map((s) => s.id));
    for (const r of rows) {
      expect({ id: r.id, notRunning: r.unitFacts.notRunning }).toEqual({
        id: r.id,
        notRunning: inbox.has(r.id),
      });
    }
  });
});

describe("nobody is running it: ONE rule for 'handed to' (review of #1761)", () => {
  it("a live run of ANY handed agent is somebody running it, whatever its place on the roster", async () => {
    // WORKER (first on the roster) runs it now; STALE was handed it after.
    // The last-agent rule read "nobody runs it", named STALE, while WORKER's
    // worker was on it.
    const S_TWO = randomUUID();
    await session(S_TWO, { agentIds: [WORKER, STALE] });
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'claude-code', 'conv-two', '', 'busy', now(), now(), now(), now())`,
      [
        S_TWO,
        `key:${randomUUID()}|conv:claude-code:conv-two`,
        OWNER,
        WORKER,
        randomUUID(),
      ]
    );
    try {
      const { sessions } = await listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S_TWO],
      });
      expect(sessions).toEqual([]);
    } finally {
      await q(`delete from session_runners where session_id = $1`, [S_TWO]);
      await q(`delete from focus_sessions where id = $1`, [S_TWO]);
    }
  });

  it("a session handed to an agent that could wait is said even when the LAST on the roster is not one", async () => {
    // GONE is on the roster after STALE but is no agent of the person (a
    // removed one, a foreign id): the waker still starts STALE on it (orient's
    // handedToYou reads every roster agent), so the person hears STALE is not
    // running it, never silence.
    const S_GONE_LAST = randomUUID();
    const GONE = randomUUID();
    await session(S_GONE_LAST, { agentIds: [STALE, GONE] });
    try {
      const { sessions } = await listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S_GONE_LAST],
      });
      expect(sessions.map((s) => [s.id, s.agentUserId])).toEqual([
        [S_GONE_LAST, STALE],
      ]);
      // The same session, through the waker's own read, is handed to STALE.
      const { readHandedToYou } = await import("../../discover/start-here.js");
      const handed = await readHandedToYou(OWNER, STALE);
      expect("items" in handed && handed.items.map((i) => i.id)).toContain(
        S_GONE_LAST
      );
    } finally {
      await q(`delete from focus_sessions where id = $1`, [S_GONE_LAST]);
    }
  });
});

describe("nobody is running it: handed at is THE hand clock (sessionHandedAtSql)", () => {
  /** An instant `ms` ago, as Postgres stores it (whole milliseconds). */
  const at = (ms: number) => new Date(Date.now() - ms).toISOString();
  const H = 3_600_000;

  /**
   * A session handed to STALE, started 5 h ago, in its own room; plus the
   * two traces that are NOT its hand: STALE's entry in two OTHER rooms a
   * minute ago, and the session's run whose holder was named an hour ago.
   */
  async function handedSession() {
    const S = randomUUID();
    const room = randomUUID();
    const otherRooms = [randomUUID(), randomUUID()];
    const startedAt = at(5 * H);
    await session(S, { agentIds: [STALE] });
    await q(
      `update focus_sessions set channel_id = $2, started_at = $3, created_at = $3 where id = $1`,
      [S, room, startedAt]
    );
    for (const other of otherRooms) await member(other, at(60_000));
    const runId = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, holder, started_at)
       values ($1, $2, $3, 'external-agent', 'queued', '{}'::jsonb, $4, $5::jsonb, now() - interval '1 hour')`,
      [
        runId,
        randomUUID(),
        S,
        OWNER,
        JSON.stringify({
          kind: "agent",
          id: STALE,
          assignedAt: at(H),
          claimedAt: null,
        }),
      ]
    );
    const cleanup = async () => {
      await q(`delete from playbook_runs where id = $1`, [runId]);
      await q(
        `delete from channel_members where channel_id = any($1::uuid[])`,
        [[room, ...otherRooms]]
      );
      await q(`delete from focus_sessions where id = $1`, [S]);
    };
    return { S, room, startedAt, cleanup };
  }
  const member = (channelId: string, createdAt: string) =>
    q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role, added_by, created_at)
       values ($1, $2, $3, 'ai_agent', 'member', $4, $5)`,
      [randomUUID(), channelId, STALE, OWNER, createdAt]
    );
  /** STALE cannot be woken: nobody-running's `since` IS its handed at. */
  const nobodySince = async (S: string) =>
    (
      await listSessionsNobodyRuns({ userId: OWNER, sessionIds: [S] })
    ).sessions.map((s) => [s.id, s.agentUserId, s.since.toISOString()]);
  /** The worker's clock: orient's handedToYou item for STALE. */
  const workerHandedAt = async (S: string) => {
    const { readHandedToYou } = await import("../../discover/start-here.js");
    const handed = await readHandedToYou(OWNER, STALE);
    if (!("items" in handed)) throw new Error("handedToYou unavailable");
    return handed.items.find((i) => i.id === S)?.handedAt;
  };

  it("reads THIS session's room, never the agent's entry in another room, never the run's assignedAt; the read does not throw", async () => {
    // Before #1768 the subqueries printed the session's columns bare, so the
    // room read matched every room the agent sits in (1,377 rows on the live
    // pod, "more than one row returned by a subquery"). Before this lane the
    // run's `holder.assignedAt` counted too: that is when the RUN's holder
    // was named (its claim window), not when the agent was handed.
    const { S, room, cleanup } = await handedSession();
    const enrolled = at(4 * H);
    await member(room, enrolled);
    try {
      expect(await nobodySince(S)).toEqual([[S, STALE, enrolled]]);
    } finally {
      await cleanup();
    }
  });

  it("AGREE: nobody-running and orient's handedToYou give the same handed at, from start, room entry and mark alike", async () => {
    // One clock for the person (nobody-running) and the worker (handedToYou):
    // a twin derivation made the person hear "nobody runs it" on a clock the
    // worker never saw (it read the run's assignedAt, an hour ago here).
    const { S, room, startedAt, cleanup } = await handedSession();
    const agree = async (expected: string) => {
      const worker = await workerHandedAt(S);
      expect(worker).toBe(expected);
      expect(await nobodySince(S)).toEqual([[S, STALE, worker]]);
    };
    try {
      // Put on the roster when the session began: the session's start.
      await agree(startedAt);
      // Enrolled in its room later (a hand before the mark existed).
      const enrolled = at(4 * H);
      await member(room, enrolled);
      await agree(enrolled);
      // Marked handed later still (`attachSessionAgent`'s mark).
      const marked = at(2 * H);
      const mark = (value: string) =>
        q(
          `update focus_sessions set metadata = jsonb_build_object('handedAt', jsonb_build_object($2::text, $3::text)) where id = $1`,
          [S, STALE, value]
        );
      await mark(marked);
      await agree(marked);
      // A room entry written after the mark (a lazy room enrolling the
      // roster) never moves a hand that has its mark.
      const late = at(H / 2);
      await q(
        `update channel_members set created_at = $2 where channel_id = $1`,
        [room, late]
      );
      await agree(marked);
      // A mark that is not an instant counts as none, for both readers: the
      // room entry stands in, and neither read fails.
      await mark("2026-02-30T10:00:00.000Z");
      await agree(late);
    } finally {
      await cleanup();
    }
  });
});

describe("nobody is running it: a claim counts unless its run died (bug 0b982dee)", () => {
  /** A `running` playbook run on `sessionId`, held by `holder`. */
  const claim = (sessionId: string, holder: { kind: string; id: string }) =>
    q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, holder, started_at)
       values ($1, $2, $3, 'external-agent', 'running', '{}'::jsonb, $4, $5::jsonb, now() - interval '1 hour')`,
      [
        randomUUID(),
        randomUUID(),
        sessionId,
        OWNER,
        JSON.stringify({
          ...holder,
          assignedAt: ago(3_600_000),
          claimedAt: ago(3_500_000),
        }),
      ]
    );
  /** `agentId`'s runner row on `sessionId`, last seen `ageSecs` ago, in `state`. */
  const runnerOf = (
    sessionId: string,
    agentId: string,
    state: string,
    ageSecs: number
  ) =>
    q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, verdict, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'codex', $6, 'devbox:7:1', $7, $8, now() - interval '1 hour', now() - make_interval(secs => $9))`,
      [
        sessionId,
        `key:${randomUUID()}|conv:codex:${sessionId}`,
        OWNER,
        agentId,
        randomUUID(),
        sessionId,
        state,
        state === "ended" ? "failed" : null,
        ageSecs,
      ]
    );
  const nobody = async (id: string) =>
    (
      await listSessionsNobodyRuns({ userId: OWNER, sessionIds: [id] })
    ).sessions.map((s) => [s.id, s.agentUserId]);

  it("a claimed run whose agent's run ended failed no longer hides that nobody runs it", async () => {
    const S = randomUUID();
    await session(S, { agentIds: [STALE] });
    await claim(S, { kind: "agent", id: STALE });
    // Its run said `ended` (verdict failed) a minute ago: nothing works it.
    await runnerOf(S, STALE, "ended", 60);
    try {
      expect(await nobody(S)).toEqual([[S, STALE]]);
      expect(await read(S)).toMatchObject({
        status: "ok",
        holder: { kind: "person", waitKind: "agent_not_running" },
      });
    } finally {
      await q(`delete from playbook_runs where session_id = $1`, [S]);
      await q(`delete from session_runners where session_id = $1`, [S]);
      await q(`delete from focus_sessions where id = $1`, [S]);
    }
  });

  it("a claimed run whose agent went silent (killed, no end said) no longer hides it either", async () => {
    const S = randomUUID();
    await session(S, { agentIds: [STALE] });
    await claim(S, { kind: "agent", id: STALE });
    // Last heard of 45 minutes ago (past the quiet clock), never said it ended.
    await runnerOf(S, STALE, "busy", 45 * 60);
    try {
      expect(await nobody(S)).toEqual([[S, STALE]]);
    } finally {
      await q(`delete from playbook_runs where session_id = $1`, [S]);
      await q(`delete from session_runners where session_id = $1`, [S]);
      await q(`delete from focus_sessions where id = $1`, [S]);
    }
  });

  it("a claim with no evidence its run died still counts: claimed by a write (no runner row), or quiet inside the quiet clock", async () => {
    // An agent that writes to the session claims its run
    // (`reviveSessionForWrite`) without any runner header: Cursor,
    // claude.ai, an old CLI. No row is no evidence (review of #1805).
    const S_WRITE = randomUUID();
    await session(S_WRITE, { agentIds: [STALE] });
    await claim(S_WRITE, { kind: "agent", id: STALE });
    // Heard of 10 minutes ago, not ended: a long edit, not a death.
    const S_QUIET = randomUUID();
    await session(S_QUIET, { agentIds: [STALE] });
    await claim(S_QUIET, { kind: "agent", id: STALE });
    await runnerOf(S_QUIET, STALE, "busy", 600);
    try {
      expect(await nobody(S_WRITE)).toEqual([]);
      expect(await nobody(S_QUIET)).toEqual([]);
    } finally {
      await q(`delete from playbook_runs where session_id = any($1::uuid[])`, [
        [S_WRITE, S_QUIET],
      ]);
      await q(`delete from session_runners where session_id = $1`, [S_QUIET]);
      await q(`delete from focus_sessions where id = any($1::uuid[])`, [
        [S_WRITE, S_QUIET],
      ]);
    }
  });

  it("a claim its holder still works hides it: an agent with a live runner row, or a person's claim", async () => {
    // WORKER started it and claimed its run; STALE was handed it after.
    // WORKER's live run here is somebody running it, though WORKER is not a
    // handed agent (a rule that ignored agents' claims would say nobody).
    const S_AGENT = randomUUID();
    await session(S_AGENT, { agentIds: [WORKER, STALE] });
    await q(
      `update focus_sessions set metadata = jsonb_build_object('startedByAgentId', $2::text) where id = $1`,
      [S_AGENT, WORKER]
    );
    await claim(S_AGENT, { kind: "agent", id: WORKER });
    await runnerOf(S_AGENT, WORKER, "busy", 10);
    // A person works the run themselves: not the runner ledger's to judge.
    const S_PERSON = randomUUID();
    await session(S_PERSON, { agentIds: [STALE] });
    await claim(S_PERSON, { kind: "person", id: OWNER });
    try {
      expect(await nobody(S_AGENT)).toEqual([]);
      expect(await nobody(S_PERSON)).toEqual([]);
    } finally {
      await q(`delete from playbook_runs where session_id = any($1::uuid[])`, [
        [S_AGENT, S_PERSON],
      ]);
      await q(`delete from session_runners where session_id = $1`, [S_AGENT]);
      await q(`delete from focus_sessions where id = any($1::uuid[])`, [
        [S_AGENT, S_PERSON],
      ]);
    }
  });
});

describe("nobody is running it: the header names the agent the Inbox names", () => {
  it("the latest hand is paused: both name the earlier handed agent nobody runs, never the paused one 'stopped'", async () => {
    const PAUSED_A = randomUUID();
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_paused_at, agent_paused_by)
       values ($1, $2, 'Paused Claude', 'agent', 'claude-code', $3, $4, now(), $3)`,
      [PAUSED_A, `${PAUSED_A}@x.test`, OWNER, DEVBOX]
    );
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, created_at)
       values ($1, $2, 'hub_inbound', $3, true, now(), 'devbox', now())`,
      [randomUUID(), PAUSED_A, OWNER]
    );
    const S = randomUUID();
    // STALE was handed it, then PAUSED_A (last on the roster), now paused.
    await session(S, { agentIds: [STALE, PAUSED_A] });
    // PAUSED_A ran here once and went quiet: the derivation names it, with
    // that runner, before nobody-running names STALE.
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'claude-code', 'conv-paused', 'mac-a:1:1', 'idle', now() - interval '1 hour', now() - interval '10 minutes')`,
      [
        S,
        `key:${randomUUID()}|conv:claude-code:conv-paused`,
        OWNER,
        PAUSED_A,
        randomUUID(),
      ]
    );
    try {
      // Non-vacuity: before the overlay, the holder carries PAUSED_A's runner.
      const before = deriveSessionHolder({
        session: {
          status: "active",
          agentIds: [STALE, PAUSED_A],
          expectedOutputs: [],
        },
        externalAgent: null,
        runners: await loadSessionRunners(S),
        live: { turnInFlight: false, since: null, lastAt: null },
        waitingOn: [],
        now: Date.now(),
      });
      expect(before).toMatchObject({
        agentUserId: PAUSED_A,
        runner: { processHost: null, live: false },
      });
      const inbox = await listSessionsNobodyRuns({
        userId: OWNER,
        sessionIds: [S],
      });
      expect(inbox.sessions.map((s) => s.agentUserId)).toEqual([STALE]);
      const header = await read(S);
      expect(header).toMatchObject({
        status: "ok",
        holder: {
          kind: "person",
          waitKind: "agent_not_running",
          agent: { agentUserId: STALE },
          // PAUSED_A's runner is never shown as STALE's.
          runner: null,
        },
      });
      // STALE DID run here, and ended blocked: the header tells THAT run
      // (STALE's own newest runner), never "nothing picked it up" and never
      // PAUSED_A's run (finding 86dca58d, review of #2197).
      await q(
        `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, verdict, verdict_reason, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, 'codex', 'conv-stale', 'mac-s:2:2', 'ended', now() - interval '20 minutes', now() - interval '20 minutes', 'blocked', 'a writable sandbox is needed', now() - interval '30 minutes', now() - interval '21 minutes')`,
        [
          S,
          `key:${randomUUID()}|conv:codex:conv-stale`,
          OWNER,
          STALE,
          randomUUID(),
        ]
      );
      expect(
        (
          await listSessionsNobodyRuns({ userId: OWNER, sessionIds: [S] })
        ).sessions.map((s) => s.agentUserId)
      ).toEqual([STALE]);
      expect(await read(S)).toMatchObject({
        status: "ok",
        holder: {
          waitKind: "agent_not_running",
          agent: { agentUserId: STALE },
          runner: {
            harness: "codex",
            live: false,
            state: "ended",
            verdict: "blocked",
            verdictReason: "a writable sandbox is needed",
          },
        },
      });
    } finally {
      await q(`delete from session_runners where session_id = $1`, [S]);
      await q(`delete from focus_sessions where id = $1`, [S]);
      await q(`delete from api_keys where user_id = $1`, [PAUSED_A]);
      await q(`delete from users where id = $1`, [PAUSED_A]);
    }
  });
});

describe("the 'handed to' rule names the session's columns qualified", () => {
  it("as a single-table select's field, agent_ids and metadata are never printed bare", () => {
    const db = holder.db as ReturnType<typeof drizzle<typeof schema>>;
    const { sql } = db
      .select({ handedTo: sessionHandedAgentsSql() })
      .from(schema.focusSessions)
      .toSQL();
    // Non-vacuity: the rule reads both columns.
    expect(sql).toContain(`"focus_sessions"."agent_ids"`);
    expect(sql).toContain(`"focus_sessions"."metadata"`);
    // A bare name inside its subqueries resolves to the INNER table first.
    expect(sql).not.toMatch(/(?<!\.)"agent_ids"/);
    expect(sql).not.toMatch(/(?<!\.)"metadata"/);
  });
});
