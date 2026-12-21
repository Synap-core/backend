/**
 * `GET /computers/me/wakes?waitSeconds=` — the waker's LONG-POLL, the change
 * feed's third scope `computer` (plan c9b5b7ac D2a, `waitForComputerWakes`).
 *
 * Pinned, through the real route and the real wait loop:
 *   - it returns early on a wake-worthy event for a session of the
 *     computer's list, and never on an event (or a NOTIFY) of a session
 *     outside it: the set feed is only ever asked for the list's sessions;
 *   - it returns on a `signalAt` move, during the wait or before it (after
 *     the caller's `since`);
 *   - nothing new: it times out at the asked wait with the cursor unchanged,
 *     the wait is capped at 90 s, and every read of the wait renews the
 *     lease;
 *   - the floor is the plain poll's: only a computer's own key of its own
 *     person may wait (an agent key, a person's key and another person's
 *     computer are refused before anything is read), and the set is read as
 *     the computer's person (another person's session is dropped).
 *
 * The roster, the handed read and the work fit are stubbed as in
 * `computer-wakes.pglite.test.ts`; the set feed (`listSessionSetChanges`) is
 * scripted (its reads are pinned in the conversation feed's own tests); the
 * session NOTIFY is a channel the test fires. The owner floor of the set's
 * rows (`readSessionSetRows`) is real.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

type FeedEvent = { sessionId: string; at: string; wake: boolean };

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  roster: { agents: [] as unknown[], computers: [] as unknown[] },
  rosterCalls: 0,
  handed: new Map<string, unknown>(),
  /** The events the scripted set feed holds, by session. */
  events: [] as FeedEvent[],
  /** The session ids each set-feed read was given. */
  feedCalls: [] as string[][],
  /** NOTIFY subscribers, by session id. */
  subs: new Map<string, Set<() => void>>(),
  stamps: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../services/agent-dispatch/agents-for-handoff.js", () => ({
  readAgentsForHandoff: async () => {
    h.rosterCalls += 1;
    return h.roster;
  },
}));
vi.mock("../../../services/discover/start-here.js", () => ({
  readHandedToYou: async (_userId: string, agentUserId: string) =>
    h.handed.get(agentUserId) ?? {
      count: 0,
      countIsLowerBound: false,
      items: [],
    },
}));
vi.mock("../../../services/agent-dispatch/work-fit.js", () => ({
  readAllowedWork: async () => new Map(),
  readSessionWorkProtocols: async () => new Map(),
}));
vi.mock("../../../utils/session-changed-listener.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  onSessionChanged: (id: string, wake: () => void) => {
    const set = h.subs.get(id) ?? new Set();
    set.add(wake);
    h.subs.set(id, set);
    return () => set.delete(wake);
  },
}));
vi.mock(
  "../../../services/focus-sessions/conversation-changes.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    listSessionSetChanges: async (p: {
      sessions: Array<{ id: string }>;
      since?: Date | null;
    }) => {
      const ids = p.sessions.map((s) => s.id);
      h.feedCalls.push(ids);
      const since = p.since?.toISOString() ?? "";
      const events = h.events
        .filter((e) => ids.includes(e.sessionId) && e.at > since)
        .map((e) => ({
          kind: "pr_merged",
          id: `event:${e.sessionId}:${e.at}`,
          at: e.at,
          wake: e.wake,
          session: { id: e.sessionId, title: "t" },
        }));
      return {
        events,
        nextSince: events.at(-1)?.at ?? since,
        hasMore: false,
      };
    },
  })
);
vi.mock("../../../services/worker-served.js", async (orig) => {
  const actual =
    await orig<typeof import("../../../services/worker-served.js")>();
  return {
    ...actual,
    recordWorkerServed: async (
      keyId: string | null | undefined,
      header: string | null | undefined
    ) => {
      if (keyId) h.stamps.push(keyId);
      return actual.recordWorkerServed(keyId, header);
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import { registerComputerWakesRoutes } from "./computer-wakes.js";
import type { HubHono, HubVariables } from "./_shared.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PERSON = "person-a";
const OTHER_PERSON = "person-b";
const MACHINE = "machine-1";
const AGENT = "cc-here";
const KEY = "00000000-0000-4000-8000-000000000001";
/** Handed to AGENT on this computer: the list's session. */
const S1 = "00000000-0000-4000-8000-0000000000a1";
/** The person's session, handed to nobody here: outside the list. */
const OUT = "00000000-0000-4000-8000-0000000000a2";
/** Another person's session. */
const FOREIGN = "00000000-0000-4000-8000-0000000000a3";

function appAs(vars: { userId: string; agentUserId?: string }): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", vars.userId);
    if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
    c.set("apiKeyId", KEY);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerComputerWakesRoutes(app);
  return app;
}
const computer = () => appAs({ userId: PERSON, agentUserId: MACHINE });

const headers = { "x-synap-runner": `synap-waker/${CLI_MIN_VERSION}` };
const wait = (app: HubHono, query: string, signal?: AbortSignal) =>
  app.request(`/computers/me/wakes/wait?${query}`, { headers, signal });
const poll = (app: HubHono) => app.request("/computers/me/wakes", { headers });

interface Body {
  wakesAgents: boolean;
  agents: Array<{
    agentUserId: string;
    sessions: Array<{ id: string; signalAt?: string | null }>;
  }>;
  wait?: { status: string; nextSince: string; waitedSeconds: number };
  code?: string;
}

const fire = (id: string) => [...(h.subs.get(id) ?? [])].forEach((f) => f());

const handS1 = (signalAt: string | null = null) =>
  h.handed.set(AGENT, {
    count: 1,
    countIsLowerBound: false,
    items: [{ id: S1, goal: "g", startedAt: null, signalAt }],
  });

beforeAll(async () => {
  await h.client!.exec(`
    CREATE TABLE users (id text PRIMARY KEY, name text, agent_type text,
      created_by_user_id text, agent_metadata jsonb);
    CREATE TABLE api_keys (id uuid PRIMARY KEY, user_id text NOT NULL,
      worker_served_at timestamptz, worker_served_version text);
    CREATE TABLE session_runners (session_id uuid NOT NULL, client_key text NOT NULL,
      user_id text NOT NULL, agent_user_id text, api_key_id uuid, harness text NOT NULL,
      conversation_id text NOT NULL, cwd text, machine_user_id text,
      process_key text NOT NULL DEFAULT '', process_host text, process_started_at timestamptz,
      state text, state_since timestamptz, state_reported_at timestamptz, model text,
      provider text, exit_code text, verdict text, verdict_reason text, reason_code text, launched_by text,
      run_epoch integer, fenced_at timestamptz, fenced_by text,
      fenced_by_user_id text, fenced_by_agent_id text,
      first_seen_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE agent_templates (slug text PRIMARY KEY, name text NOT NULL,
      harness text NOT NULL, aliases jsonb NOT NULL DEFAULT '[]', worker boolean,
      wake jsonb, run jsonb, accepts jsonb, launch jsonb, reopen jsonb, doors jsonb,
      official boolean, metadata jsonb NOT NULL DEFAULT '{}');
    CREATE TABLE focus_sessions (id uuid PRIMARY KEY, user_id text NOT NULL,
      title varchar(200), goal text NOT NULL, expected_outputs jsonb DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT now());
  `);
  await q(
    `INSERT INTO users VALUES ($1, 'person', NULL, NULL, NULL), ($2, 'devbox', 'machine', $1, '{"wakesAgents": true}'), ('agent-x', 'Claude', 'claude-code', $1, NULL)`,
    [PERSON, MACHINE]
  );
  await q(`INSERT INTO api_keys (id, user_id) VALUES ($1, $2)`, [KEY, MACHINE]);
  await q(
    `INSERT INTO focus_sessions (id, user_id, goal) VALUES ($1, $3, 'mine'), ($2, $3, 'not handed here'), ($4, $5, 'theirs')`,
    [S1, OUT, PERSON, FOREIGN, OTHER_PERSON]
  );
}, 60_000);

beforeEach(() => {
  h.roster = {
    agents: [
      {
        agentUserId: AGENT,
        allowedWork: ["code", "work-folder"],
        name: AGENT,
        agentType: "claude-code",
        computer: { agentUserId: MACHINE, name: "devbox", belongsTo: "person" },
        template: { slug: "claude-code", label: "Claude Code", wake: null },
        wake: { state: "can_wake", how: "runner", why: null },
      },
    ],
    computers: [],
  };
  h.rosterCalls = 0;
  h.handed = new Map();
  h.events = [];
  h.feedCalls = [];
  h.subs = new Map();
  h.stamps = [];
});
beforeEach(async () => {
  await q(
    `UPDATE users SET agent_metadata = '{"wakesAgents": true}' WHERE id = $1`,
    [MACHINE]
  );
});

describe("GET /computers/me/wakes/wait (the computer scope)", () => {
  it("returns early on a wake-worthy event of a session in its list", async () => {
    handS1();
    const t0 = Date.now();
    const pending = wait(computer(), "waitSeconds=30");
    await vi.waitFor(() => expect(h.feedCalls.length).toBe(1));
    // The wait sleeps on the list's session (the fallback poll is 30 s).
    expect(h.subs.get(S1)?.size).toBe(1);
    const at = new Date().toISOString();
    h.events.push({ sessionId: S1, at, wake: true });
    fire(S1);
    const res = await pending;
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect(body.wait).toMatchObject({ status: "changed", nextSince: at });
    expect(Date.now() - t0).toBeLessThan(10_000);
    // The NOTIFY re-read only the set's changes, never the roster.
    expect(h.feedCalls).toHaveLength(2);
    expect(h.rosterCalls).toBe(1);
    // The same list a plain poll answers.
    expect(body.agents).toMatchObject([
      { agentUserId: AGENT, sessions: [{ id: S1 }] },
    ]);
  });

  it("ignores an event (and a NOTIFY) of a session outside its list, and a quiet event of its own", async () => {
    handS1();
    h.events.push({ sessionId: OUT, at: new Date().toISOString(), wake: true });
    const pending = wait(computer(), "waitSeconds=1");
    await vi.waitFor(() => expect(h.feedCalls.length).toBeGreaterThan(0));
    expect(h.subs.has(OUT)).toBe(false);
    fire(OUT);
    h.events.push({ sessionId: S1, at: new Date().toISOString(), wake: false });
    fire(S1);
    const body = (await (await pending).json()) as Body;
    expect(body.wait?.status).toBe("timeout");
    // The set feed was only ever asked for the list's session.
    expect(new Set(h.feedCalls.flat())).toEqual(new Set([S1]));
  });

  it("returns on a signalAt move during the wait (its next list read), and on one after `since` at once", async () => {
    handS1("2020-01-01T00:00:00.000Z");
    // A 2 s wait: its second list read is at the deadline (the floor poll is
    // 30 s), and a move it sees there is news, not a timeout.
    const pending = wait(computer(), "waitSeconds=2");
    await vi.waitFor(() => expect(h.feedCalls.length).toBe(1));
    const moved = new Date().toISOString();
    handS1(moved);
    const body = (await (await pending).json()) as Body;
    expect(body.wait).toMatchObject({ status: "changed", nextSince: moved });
    expect(body.agents[0]!.sessions[0]!.signalAt).toBe(moved);

    // Between two calls: a mark newer than the caller's cursor answers at once.
    h.feedCalls = [];
    const since = new Date(Date.parse(moved) - 1_000).toISOString();
    const again = (await (
      await wait(computer(), `waitSeconds=30&since=${since}`)
    ).json()) as Body;
    expect(again.wait).toMatchObject({ status: "changed", nextSince: moved });
    expect(h.feedCalls).toHaveLength(1);
    // Passed back, the same cursor holds: nothing new.
    const quiet = (await (
      await wait(computer(), `waitSeconds=1&since=${moved}`)
    ).json()) as Body;
    expect(quiet.wait).toMatchObject({ status: "timeout", nextSince: moved });
  });

  it("times out at the asked wait with nothing new, capped at 90 s, renewing the lease on every read", async () => {
    handS1();
    const since = "2020-01-01T00:00:00.000Z";
    const t0 = Date.now();
    const res = await wait(computer(), `waitSeconds=1&since=${since}`);
    const body = (await res.json()) as Body;
    expect(body.wait).toMatchObject({
      status: "timeout",
      nextSince: since,
      waitedSeconds: 1,
    });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    // The route's stamp, then one per list read of the wait (one at the
    // start, one at the deadline).
    expect(h.rosterCalls).toBeGreaterThanOrEqual(2);
    expect(h.stamps).toEqual(Array(1 + h.rosterCalls).fill(KEY));
    const stamped = await q<{ n: number }>(
      `select count(*)::int as n from api_keys where id = $1 and worker_served_at is not null`,
      [KEY]
    );
    expect(stamped.rows[0]!.n).toBe(1);

    expect((await wait(computer(), "waitSeconds=91")).status).toBe(400);
    expect((await wait(computer(), "waitSeconds=5&since=nope")).status).toBe(
      400
    );
    // The plain poll: no wait, no set read.
    h.feedCalls = [];
    const plain = (await (await poll(computer())).json()) as Body;
    expect(plain.wait).toBeUndefined();
    expect(h.feedCalls).toHaveLength(0);
  });

  it('re-reads the computer\'s row: turning "Wakes agents" off during the wait is news', async () => {
    handS1();
    const pending = wait(computer(), "waitSeconds=2");
    await vi.waitFor(() => expect(h.feedCalls.length).toBe(1));
    await q(
      `UPDATE users SET agent_metadata = '{"wakesAgents": false}' WHERE id = $1`,
      [MACHINE]
    );
    const body = (await (await pending).json()) as Body;
    expect(body.wait?.status).toBe("changed");
    expect(body.wakesAgents).toBe(false);
    expect(body.agents).toEqual([]);
  });

  it("a caller that hung up is not read again, and its lease is not stamped again", async () => {
    handS1();
    const hangUp = new AbortController();
    const t0 = Date.now();
    const pending = wait(computer(), "waitSeconds=30", hangUp.signal);
    await vi.waitFor(() => expect(h.feedCalls.length).toBe(1));
    hangUp.abort();
    await pending;
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(h.rosterCalls).toBe(1);
    // The route's stamp and the first list read's: none after the hang-up.
    expect(h.stamps).toEqual([KEY, KEY]);
  });

  it("only a computer's own key of its own person may wait, and the set is read as that person", async () => {
    handS1();
    for (const app of [
      appAs({ userId: PERSON, agentUserId: "agent-x" }), // an agent key
      appAs({ userId: PERSON }), // the person's own key
      appAs({ userId: OTHER_PERSON, agentUserId: MACHINE }), // not its person
    ]) {
      const res = await wait(app, "waitSeconds=1");
      expect(res.status).toBe(403);
      expect(((await res.json()) as Body).code).toBe("NOT_A_COMPUTER");
    }
    expect(h.rosterCalls).toBe(0);
    expect(h.feedCalls).toHaveLength(0);
    expect(h.subs.size).toBe(0);

    // A handed read that named another person's session: the set's rows are
    // the computer's person's own, so it never reaches the feed.
    h.handed.set(AGENT, {
      count: 2,
      countIsLowerBound: false,
      items: [
        { id: S1, goal: "g", startedAt: null },
        { id: FOREIGN, goal: "g", startedAt: null },
      ],
    });
    const body = (await (
      await wait(computer(), "waitSeconds=1")
    ).json()) as Body;
    expect(body.wait?.status).toBe("timeout");
    expect(new Set(h.feedCalls.flat())).toEqual(new Set([S1]));
  });
});
