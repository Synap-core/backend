/**
 * `GET /computers/me/wakes` — a computer's waker (plan v2 slice 4).
 *
 * Pinned: only a computer's own key reads it; every read stamps that key as
 * the waker (the wake lease) BEFORE the roster is read; the "Wakes agents"
 * switch off answers an empty list that says so; on, the list is exactly the
 * agents on THIS computer that the waker can start (the roster reads them
 * `can_wake`, or `awake` through a runner whose template wakes) AND that have
 * work handed to them, and a handed read that failed is said, never dropped.
 * It decides by SESSION, never by the agent's served stamp (finding
 * be72c0ea): a session handed to an agent stamped awake, with no live run of
 * it anywhere, is offered at once; one a run works now says `running`. An
 * agent stamped awake that a run is on now, on ANY session, is busy, not
 * gone: left out (its worker takes the next session).
 *
 * It says what the computer takes and leaves out each session the agent may
 * not be handed there (decision a47cab7b).
 *
 * A waker below the minimum CLI is answered 426 `cli_outdated` after its
 * lease is stamped, with how its person set the computer (`computer`:
 * autoUpdate, trustedFolders), and the roster is not read (plan d8d386c6).
 *
 * The roster (with what each agent may be handed), the handed read and the
 * sessions' work protocols are their own doors (tested where they live; the fit in
 * `agent-hand-off.pglite.test.ts`, the poll's real cost in
 * `computer-wakes.cost.pglite.test.ts`): stubbed here, with what the route
 * passes them recorded.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  roster: { agents: [] as unknown[], computers: [] as unknown[] },
  rosterCalls: [] as Array<{ userId: string; stampedFirst: boolean }>,
  handed: new Map<string, unknown>(),
  /** Each session's work protocol (absent: no such row). */
  protocols: new Map<string, string>(),
  /** What the route asked the work fit for besides the sessions' protocols. */
  fitCalls: 0,
  /** What the route handed the roster besides the person. */
  rosterOpts: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../../../services/agent-dispatch/agents-for-handoff.js", () => ({
  readAgentsForHandoff: async (userId: string, opts: unknown) => {
    h.rosterOpts.push(opts);
    const r = await h.client!.query<{ n: number }>(
      `select count(*)::int as n from api_keys where user_id = 'machine-1' and worker_served_at is not null`
    );
    h.rosterCalls.push({ userId, stampedFirst: r.rows[0]!.n > 0 });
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
  readAllowedWork: async () => {
    h.fitCalls += 1;
    return new Map();
  },
  readSessionWorkProtocols: async (ids: string[]) =>
    new Map(
      ids.flatMap((id) =>
        h.protocols.has(id) ? [[id, h.protocols.get(id)!] as const] : []
      )
    ),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import { registerComputerWakesRoutes } from "./computer-wakes.js";
import type { HubHono, HubVariables } from "./_shared.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PERSON = "person-a";
const MACHINE = "machine-1";
const OTHER_MACHINE = "machine-2";
const KEY = "00000000-0000-4000-8000-000000000001";
// Session ids are uuids: the runners read (`session_runners.session_id`) is one.
const S1 = "00000000-0000-4000-8000-0000000000a1";
const S2 = "00000000-0000-4000-8000-0000000000a2";
const S3 = "00000000-0000-4000-8000-0000000000a3";
const S4 = "00000000-0000-4000-8000-0000000000a4";

function appAs(vars: {
  userId: string;
  agentUserId?: string;
  apiKeyId?: string;
  scopes?: string[];
}): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", vars.userId);
    if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
    c.set("apiKeyId", vars.apiKeyId ?? KEY);
    c.set("scopes", vars.scopes ?? ["hub-protocol.read"]);
    await next();
  });
  registerComputerWakesRoutes(app);
  return app;
}

const get = (app: HubHono, version: string = CLI_MIN_VERSION) =>
  app.request("/computers/me/wakes", {
    headers: { "x-synap-runner": `synap-waker/${version}` },
  });

const agentRow = (
  id: string,
  machine: string,
  state: string,
  allowedWork: string[] = ["code", "work-folder"],
  templateWake: unknown = null
) => ({
  agentUserId: id,
  allowedWork,
  name: id,
  agentType: "claude-code",
  computer: { agentUserId: machine, name: "devbox", belongsTo: "person" },
  template: {
    slug: "claude-code",
    label: "Claude Code",
    version: null,
    wake: templateWake,
  },
  wake: {
    state,
    how: "runner",
    why: state === "can_wake" || state === "awake" ? null : "no_waker",
  },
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
    -- The runners' reopen door reads the installed agent templates.
    CREATE TABLE agent_templates (slug text PRIMARY KEY, name text NOT NULL,
      harness text NOT NULL, aliases jsonb NOT NULL DEFAULT '[]', worker boolean,
      wake jsonb, run jsonb, accepts jsonb, launch jsonb, reopen jsonb, doors jsonb,
      official boolean, metadata jsonb NOT NULL DEFAULT '{}');
  `);
  await q(
    `INSERT INTO users VALUES ($1, 'person', NULL, NULL, NULL), ($2, 'devbox', 'machine', $1, '{"wakesAgents": true}'), ($3, 'laptop', 'machine', $1, NULL), ('agent-x', 'Claude', 'claude-code', $1, NULL)`,
    [PERSON, MACHINE, OTHER_MACHINE]
  );
  await q(`INSERT INTO api_keys (id, user_id) VALUES ($1, $2)`, [KEY, MACHINE]);
}, 60_000);

beforeEach(() => {
  h.rosterOpts = [];
  h.fitCalls = 0;
  h.rosterCalls = [];
  h.handed = new Map();
  h.protocols = new Map();
});

describe("GET /computers/me/wakes", () => {
  it("only a computer's own key reads it", async () => {
    expect((await get(appAs({ userId: PERSON }))).status).toBe(403);
    expect(
      (await get(appAs({ userId: PERSON, agentUserId: "agent-x" }))).status
    ).toBe(403);
    expect(
      (await get(appAs({ userId: "someone-else", agentUserId: MACHINE })))
        .status
    ).toBe(403);
    expect(h.rosterCalls).toHaveLength(0);
  });

  it("a key without hub-protocol.read is refused before it stamps a lease", async () => {
    const res = await get(
      appAs({ userId: PERSON, agentUserId: MACHINE, scopes: ["box.runner"] })
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      "SCOPE_REQUIRED"
    );
    const stamped = await q<{ n: number }>(
      `select count(*)::int as n from api_keys where id = $1 and worker_served_at is not null`,
      [KEY]
    );
    expect(stamped.rows[0]!.n).toBe(0);
    expect(h.rosterCalls).toHaveLength(0);
  });

  it("stamps the lease first, then answers the can_wake agents of THIS computer that have handed work", async () => {
    h.roster = {
      agents: [
        agentRow("cc-here", MACHINE, "can_wake"),
        agentRow("idle-here", MACHINE, "can_wake"),
        agentRow("awake-here", MACHINE, "awake"),
        agentRow("cc-elsewhere", OTHER_MACHINE, "can_wake"),
        agentRow("broken-read", MACHINE, "can_wake"),
      ],
      computers: [],
    };
    h.handed.set("cc-here", {
      count: 2,
      countIsLowerBound: false,
      items: [
        { id: S1, goal: "g", startedAt: null },
        {
          id: S2,
          goal: "g",
          startedAt: null,
          resume: true,
          quietSince: null,
        },
      ],
    });
    h.handed.set("awake-here", {
      count: 1,
      countIsLowerBound: false,
      items: [{ id: S3, goal: "g", startedAt: null }],
    });
    h.handed.set("cc-elsewhere", {
      count: 1,
      countIsLowerBound: false,
      items: [{ id: S4, goal: "g", startedAt: null }],
    });
    h.handed.set("broken-read", { status: "unavailable" });
    // A run of cc-here is on S2 now; S1 has only an ended run of cc-here and
    // another agent's live run: S1 is not being run by cc-here.
    const runner = (
      session: string,
      agent: string,
      proc: string,
      extra: string
    ) =>
      q(
        `INSERT INTO session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, state, last_seen_at)
         VALUES ($1, 'key:k|conv:claude-code:c', $2, $3, 'claude-code', 'c', $4, ${extra})`,
        [session, PERSON, agent, proc]
      );
    await runner(S2, "cc-here", "devbox:1:1761600000000", "'busy', now()");
    await runner(S1, "cc-here", "devbox:2:1761600000000", "'ended', now()");
    await runner(
      S1,
      "cc-here",
      "devbox:3:1761600000000",
      "'busy', now() - interval '10 minutes'"
    );
    await runner(S1, "idle-here", "devbox:4:1761600000000", "'busy', now()");

    const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      wakesAgents: boolean;
      leaseMs: number;
      agents: Array<{ agentUserId: string; sessions: unknown[] }>;
      unreadable: string[];
    };
    expect(body.wakesAgents).toBe(true);
    expect(body.leaseMs).toBe(120_000);
    expect(body.agents.map((a) => a.agentUserId)).toEqual(["cc-here"]);
    // `running`: a live run of THAT agent is on the session (0497): the
    // waker skips S2 and starts S1, per session, not per agent.
    expect(body.agents[0]!.sessions).toEqual([
      { id: S1, running: false },
      { id: S2, resume: true, running: true, quietSince: null },
    ]);
    expect(body.unreadable).toEqual(["broken-read"]);
    // The roster was read for the computer's person, AFTER this read renewed the lease.
    expect(h.rosterCalls).toEqual([{ userId: PERSON, stampedFirst: true }]);
    const stamp = await q<{ worker_served_version: string | null }>(
      `select worker_served_version from api_keys where id = $1`,
      [KEY]
    );
    expect(stamp.rows[0]!.worker_served_version).toBe(CLI_MIN_VERSION);
  });

  it("decides by session, not the served stamp: an agent a runner stamped awake, no run of it live, is offered what was handed to it (be72c0ea)", async () => {
    // Hermes, 16 Dec 2026: a one-shot run's stamp kept it `awake` for the
    // live window after the run ended; the session handed meanwhile waited
    // 13 minutes.
    const S8 = "00000000-0000-4000-8000-0000000000a8";
    const S9 = "00000000-0000-4000-8000-0000000000a9";
    const HANDED = "2026-12-16T11:09:51.930Z";
    const ANSWERED = "2026-12-16T11:30:00.000Z";
    const wake = { program: "synap", args: ["worker", "--once"] };
    h.roster = {
      agents: [agentRow("stamped", MACHINE, "awake", undefined, wake)],
      computers: [],
    };
    h.handed.set("stamped", {
      count: 2,
      countIsLowerBound: false,
      items: [
        {
          id: S8,
          goal: "g",
          startedAt: null,
          handedAt: HANDED,
          signalAt: ANSWERED,
        },
        {
          id: S9,
          goal: "g",
          startedAt: null,
          handedAt: HANDED,
          signalAt: null,
          resume: true,
          quietSince: "2026-12-16T10:00:00.000Z",
        },
      ],
    });
    // The one-shot run that stamped it worked S9 and ended: no run is live.
    await q(
      `INSERT INTO session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, state, last_seen_at)
       VALUES ($1, 'key:k|conv:claude-code:c9', $2, 'stamped', 'claude-code', 'c9', 'hermes:9:1761600000000', 'ended', now())`,
      [S9, PERSON]
    );
    const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agents: Array<{
        agentUserId: string;
        wake: { state: string };
        sessions: unknown[];
      }>;
    };
    expect(body.agents.map((a) => [a.agentUserId, a.wake.state])).toEqual([
      ["stamped", "awake"],
    ]);
    // Both are offered within this poll (an ended run is no run). Each says
    // when it was handed, S9 since when it is quiet (caf1e9cf), and each when
    // the newest input for the agent reached it, null for none (f426e7ef).
    expect(body.agents[0]!.sessions).toEqual([
      { id: S8, running: false, handedAt: HANDED, signalAt: ANSWERED },
      {
        id: S9,
        resume: true,
        running: false,
        handedAt: HANDED,
        quietSince: "2026-12-16T10:00:00.000Z",
        signalAt: null,
      },
    ]);
  });

  it("an agent stamped awake that a run is on now, anywhere, is busy: left out until that run ends (review of #2033)", async () => {
    // A service worker the waker did not start (`--max-parallel 1`) works
    // S10; S11 is handed meanwhile. Starting a `--once` worker for S11 would
    // only exit: the running worker takes S11 after S10.
    const S10 = "00000000-0000-4000-8000-0000000000b0";
    const S11 = "00000000-0000-4000-8000-0000000000b1";
    const wake = { program: "synap", args: ["worker", "--once"] };
    h.roster = {
      agents: [agentRow("busy-svc", MACHINE, "awake", undefined, wake)],
      computers: [],
    };
    h.handed.set("busy-svc", {
      count: 1,
      countIsLowerBound: false,
      items: [{ id: S11, goal: "g", startedAt: null }],
    });
    await q(
      `INSERT INTO session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, state, last_seen_at)
       VALUES ($1, 'key:k|conv:claude-code:c10', $2, 'busy-svc', 'claude-code', 'c10', 'svc:10:1761600000000', 'busy', now())`,
      [S10, PERSON]
    );
    const poll = async () => {
      const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        agents: Array<{ agentUserId: string; sessions: unknown[] }>;
      };
      return body.agents;
    };
    expect(await poll()).toEqual([]);
    // Its run on S10 ends: the stamp alone no longer hides S11.
    await q(
      `UPDATE session_runners SET state = 'ended' WHERE session_id = $1`,
      [S10]
    );
    const after = await poll();
    expect(after.map((a) => a.agentUserId)).toEqual(["busy-svc"]);
    expect(after[0]!.sessions).toEqual([{ id: S11, running: false }]);
  });

  it("with the switch off, an empty list that says so, and the roster is not read", async () => {
    await q(`UPDATE users SET agent_metadata = '{}' WHERE id = $1`, [MACHINE]);
    const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      // Nothing set: no auto update, no folder added to what it trusts.
      computer: {
        id: MACHINE,
        name: "devbox",
        autoUpdate: false,
        trustedFolders: [],
      },
      wakesAgents: false,
      // No takes set: every work protocol.
      takes: ["code", "work-folder"],
      agents: [],
      why: expect.stringContaining("Wakes agents"),
    });
    expect(h.rosterCalls).toHaveLength(0);
    await q(
      `UPDATE users SET agent_metadata = '{"wakesAgents": true}' WHERE id = $1`,
      [MACHINE]
    );
  });

  it("says what the computer takes and leaves out the sessions the agent may not be handed here", async () => {
    await q(
      `UPDATE users SET agent_metadata = '{"wakesAgents": true, "takes": ["work-folder"]}' WHERE id = $1`,
      [MACHINE]
    );
    const S5 = "00000000-0000-4000-8000-0000000000a5";
    const S6 = "00000000-0000-4000-8000-0000000000a6";
    const S7 = "00000000-0000-4000-8000-0000000000a7";
    h.roster = {
      agents: [
        // What each may be handed here: the roster's (`allowedWork`).
        agentRow("folder-agent", MACHINE, "can_wake", ["work-folder"]),
        agentRow("code-only-work", MACHINE, "can_wake", ["work-folder"]),
      ],
      computers: [],
    };
    h.handed.set("folder-agent", {
      count: 2,
      countIsLowerBound: false,
      items: [
        { id: S5, goal: "code", startedAt: null },
        { id: S6, goal: "playbook run", startedAt: null },
      ],
    });
    h.handed.set("code-only-work", {
      count: 1,
      countIsLowerBound: false,
      items: [{ id: S7, goal: "code", startedAt: null }],
    });
    h.protocols.set(S5, "code");
    h.protocols.set(S6, "work-folder");
    h.protocols.set(S7, "code");
    try {
      const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        takes: string[];
        agents: Array<{ agentUserId: string; sessions: Array<{ id: string }> }>;
      };
      expect(body.takes).toEqual(["work-folder"]);
      // S5 is code work: left out. The agent whose only session is code work
      // is not woken at all.
      expect(
        body.agents.map((a) => [a.agentUserId, a.sessions.map((x) => x.id)])
      ).toEqual([["folder-agent", [S6]]]);
      // What each may be handed is the roster's: never read a second time;
      // the templates the poll read once are handed to the roster.
      expect(h.fitCalls).toBe(0);
      expect(h.rosterOpts).toEqual([{ installedTemplates: expect.any(Array) }]);
    } finally {
      await q(
        `UPDATE users SET agent_metadata = '{"wakesAgents": true}' WHERE id = $1`,
        [MACHINE]
      );
    }
  });

  it("carries the computer's settings: Update automatically and its trusted folders", async () => {
    await q(
      `UPDATE users SET agent_metadata = '{"wakesAgents": true, "autoUpdate": true, "trustedFolders": ["~/code", "/srv/work"]}' WHERE id = $1`,
      [MACHINE]
    );
    h.roster = { agents: [], computers: [] };
    try {
      const res = await get(appAs({ userId: PERSON, agentUserId: MACHINE }));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { computer: unknown }).computer).toEqual({
        id: MACHINE,
        name: "devbox",
        autoUpdate: true,
        trustedFolders: ["~/code", "/srv/work"],
      });
    } finally {
      await q(
        `UPDATE users SET agent_metadata = '{"wakesAgents": true}' WHERE id = $1`,
        [MACHINE]
      );
    }
  });

  it("a waker below the minimum CLI: 426 cli_outdated after its lease is stamped, the roster unread", async () => {
    // Its own key: the per-key stamp throttle of the polls above is not in the way.
    const OLD_KEY = "00000000-0000-4000-8000-000000000002";
    await q(`INSERT INTO api_keys (id, user_id) VALUES ($1, $2)`, [
      OLD_KEY,
      MACHINE,
    ]);
    await q(
      `UPDATE users SET agent_metadata = '{"wakesAgents": true, "autoUpdate": true}' WHERE id = $1`,
      [MACHINE]
    );
    h.roster = {
      agents: [agentRow("cc-here", MACHINE, "can_wake")],
      computers: [],
    };
    try {
      const res = await get(
        appAs({ userId: PERSON, agentUserId: MACHINE, apiKeyId: OLD_KEY }),
        "1.12.0"
      );
      expect(res.status).toBe(426);
      expect(await res.json()).toMatchObject({
        code: "cli_outdated",
        minimum: CLI_MIN_VERSION,
        current: "1.12.0",
        computer: { id: MACHINE, autoUpdate: true, trustedFolders: [] },
      });
      // Online and out of date, never offline: the lease holds the old version.
      const stamp = await q<{
        worker_served_at: string | null;
        worker_served_version: string | null;
      }>(
        `select worker_served_at, worker_served_version from api_keys where id = $1`,
        [OLD_KEY]
      );
      expect(stamp.rows[0]!.worker_served_at).not.toBeNull();
      expect(stamp.rows[0]!.worker_served_version).toBe("1.12.0");
      expect(h.rosterCalls).toHaveLength(0);
    } finally {
      await q(
        `UPDATE users SET agent_metadata = '{"wakesAgents": true}' WHERE id = $1`,
        [MACHINE]
      );
    }
  });
});
