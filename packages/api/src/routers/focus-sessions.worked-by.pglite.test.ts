/**
 * `focusSessions.list` / `browse` — who worked a session, on which computer,
 * in which repository (`session-worked-by.ts`), on PGlite through the REAL
 * router: the filters are SQL in `sessionListConditions`, the fields are the
 * batched projection, and the two must agree on every value.
 *
 * Fixture (all USER's sessions, workspace W1; W2 is a space USER is not in):
 *   computers  M_DEV "devbox" (its name) · M_MAC "MacBook" (its hostname only)
 *   agents     CC_DEV claude-code on devbox · CC_LOOSE claude-code, no computer
 *              HERMES hermes on MacBook
 *   keys       KEY_MAC, USER's, labelled "\tMacBook " (untrimmed: a tab and a space)
 *              KEY_OTHER, another person's, labelled "Laptop-of-other"
 *   S_DEV      agent CC_DEV; a PR in Synap-core/backend          → host devbox
 *   S_KEY      agent CC_LOOSE, started with KEY_MAC; a branch in
 *              Synap-core/app-bases                              → key MacBook
 *   S_RUNNER   agent CC_LOOSE; a runner on host "devbox"         → runner devbox
 *   S_PROP     no declared agent; HERMES filed a proposal in W1; a PR
 *              spelled synap-core/BACKEND                         → host MacBook
 *   S_HIDDEN   HERMES filed a proposal in W2 only (USER cannot see it)
 *   S_NONE     nothing                                           → all unknown
 *   S_FORGED   its metadata.clientKey names KEY_OTHER (metadata is a
 *              client-writable bag): another person's key names nothing
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
  queries: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  // Count every statement the router sends (drizzle's pglite session calls
  // `client.query`), so the page's cost can be asserted.
  const query = client.query.bind(client);
  (client as unknown as { query: typeof query }).query = ((
    ...args: Parameters<typeof query>
  ) => {
    h.queries += 1;
    return query(...args);
  }) as typeof query;
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    getParentSessionIds: async () => new Map<string, string>(),
    getParentSessionId: async () => null,
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { runWithGrant } from "@synap/database";
import { focusSessionsRouter } from "./focus-sessions.js";
import { trpcProcedureAllowed } from "../access/grant-door-fence.js";
import {
  attachSessionWorkedBy,
  resolveSessionWorkedByFilter,
} from "../services/focus-sessions/session-worked-by.js";

const USER = "user-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ago = (mins: number) =>
  new Date(Date.now() - mins * 60_000).toISOString();

const W1 = randomUUID();
const W2 = randomUUID();
const M_DEV = "machine-devbox";
const M_MAC = "machine-mac";
const CC_DEV = "agent-cc-devbox";
const CC_LOOSE = "agent-cc-loose";
const HERMES = "agent-hermes";
const KEY_MAC = randomUUID();
const KEY_OTHER = randomUUID();
const OTHER = "user-2";
const S_DEV = randomUUID();
const S_KEY = randomUUID();
const S_RUNNER = randomUUID();
const S_PROP = randomUUID();
const S_HIDDEN = randomUUID();
const S_NONE = randomUUID();
const S_FORGED = randomUUID();
const ALL = [S_DEV, S_KEY, S_RUNNER, S_PROP, S_HIDDEN, S_NONE, S_FORGED];

async function session(
  id: string,
  o: {
    mins: number;
    agentIds?: string[];
    urls?: string[];
    clientKey?: string;
  }
) {
  const outputs = (o.urls ?? []).map((url, i) => ({
    key: `pr-${i}`,
    label: `PR ${i}`,
    kind: "pull_request",
    ref: { url },
  }));
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, agent_ids, expected_outputs, metadata, origin, created_at, started_at, updated_at)
     values ($1,$2,$3,$4,'active',$5::text[],$6::jsonb,$7::jsonb,'human',$8,$8,$8)`,
    [
      id,
      USER,
      W1,
      `Session ${id.slice(0, 4)}`,
      `{${(o.agentIds ?? []).join(",")}}`,
      JSON.stringify(outputs),
      JSON.stringify(o.clientKey ? { clientKey: o.clientKey } : {}),
      ago(o.mins),
    ]
  );
}

const caller = () =>
  focusSessionsRouter.createCaller({
    db: null,
    authenticated: true,
    userId: USER,
  } as never);
const setOf = (rows: Array<{ id: string }>) => new Set(rows.map((r) => r.id));
const fenced = (...permissions: string[]) =>
  ({
    scopes: [{ permissions, workspaceIds: [W1] }],
    clientId: null,
  }) as never;

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  await q(
    `insert into workspaces (id, name) values ($1,'Builder'),($2,'Other')`,
    [W1, W2]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id) values ($1,$2,$3)`,
    [randomUUID(), W1, USER]
  );
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Antoine','a@x.io','human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, user_type, agent_type, agent_metadata) values
       ($1,'devbox','agent','machine','{}'::jsonb),
       ($2,null,'agent','machine','{"hostname":"MacBook"}'::jsonb)`,
    [M_DEV, M_MAC]
  );
  await q(
    `insert into users (id, name, user_type, agent_type, host_user_id) values
       ($1,'Claude Code','agent','claude-code',$4),
       ($2,'Claude Code','agent','claude-code',null),
       ($3,'Hermes','agent','hermes',$5)`,
    [CC_DEV, CC_LOOSE, HERMES, M_DEV, M_MAC]
  );
  await q(
    `insert into api_keys (id, user_id, instance_label) values ($1,$2,E'\tMacBook '),($3,$4,'Laptop-of-other')`,
    [KEY_MAC, USER, KEY_OTHER, OTHER]
  );

  await session(S_DEV, {
    mins: 10,
    agentIds: [CC_DEV],
    urls: ["https://github.com/Synap-core/backend/pull/12"],
  });
  await session(S_KEY, {
    mins: 9,
    agentIds: [CC_LOOSE],
    clientKey: `key:${KEY_MAC}|conv:claude-code:abc`,
    urls: ["https://github.com/Synap-core/app-bases/tree/feat/x"],
  });
  await session(S_RUNNER, { mins: 8, agentIds: [CC_LOOSE] });
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, process_host)
     values ($1,'key:x|conv:claude-code:r',$2,$3,'claude-code','r','devbox:1:1',' devbox ')`,
    [S_RUNNER, USER, CC_LOOSE]
  );
  await session(S_PROP, {
    mins: 7,
    urls: ["https://github.com/synap-core/BACKEND/pull/3"],
  });
  await q(
    `insert into proposals (id, workspace_id, session_id, agent_user_id, status) values ($1,$2,$3,$4,'pending')`,
    [randomUUID(), W1, S_PROP, HERMES]
  );
  await session(S_HIDDEN, { mins: 6 });
  await q(
    `insert into proposals (id, workspace_id, session_id, agent_user_id, status) values ($1,$2,$3,$4,'pending')`,
    [randomUUID(), W2, S_HIDDEN, HERMES]
  );
  await session(S_NONE, { mins: 5 });
  await session(S_FORGED, {
    mins: 4,
    clientKey: `key:${KEY_OTHER}|conv:claude-code:forged`,
  });
});

type Row = {
  id: string;
  agentTypes?: string[];
  machines?: Array<{
    name: string;
    source: string;
    machineUserId: string | null;
  }>;
  repos?: string[];
};

async function fields(): Promise<Map<string, Row>> {
  const rows = (await caller().list({
    limit: 50,
    workedBy: true,
  })) as unknown as Row[];
  return new Map(rows.map((r) => [r.id, r]));
}

describe("focusSessions.list — workedBy fields", () => {
  it("each row carries its agent types, computers (with where each was read) and repos", async () => {
    const byId = await fields();
    expect(setOf([...byId.values()])).toEqual(new Set(ALL));
    expect(byId.get(S_DEV)).toMatchObject({
      agentTypes: ["claude-code"],
      machines: [{ name: "devbox", source: "host", machineUserId: M_DEV }],
      repos: ["Synap-core/backend"],
    });
    expect(byId.get(S_KEY)).toMatchObject({
      agentTypes: ["claude-code"],
      machines: [{ name: "MacBook", source: "key", machineUserId: null }],
      repos: ["Synap-core/app-bases"],
    });
    expect(byId.get(S_RUNNER)).toMatchObject({
      agentTypes: ["claude-code"],
      machines: [{ name: "devbox", source: "runner", machineUserId: null }],
      repos: [],
    });
    // The agent is read off the proposal it filed; its computer by hostname.
    expect(byId.get(S_PROP)).toMatchObject({
      agentTypes: ["hermes"],
      machines: [{ name: "MacBook", source: "host", machineUserId: M_MAC }],
      repos: ["synap-core/BACKEND"],
    });
  });

  it("no evidence reads as empty (unknown), never a guess; a proposal the caller cannot see names no agent", async () => {
    const byId = await fields();
    for (const id of [S_NONE, S_HIDDEN, S_FORGED]) {
      expect(byId.get(id)).toMatchObject({
        agentTypes: [],
        machines: [],
        repos: [],
      });
    }
  });

  it("is absent unless asked for", async () => {
    const rows = (await caller().list({ limit: 50 })) as unknown as Row[];
    expect(rows.length).toBe(ALL.length);
    for (const r of rows) {
      expect("agentTypes" in r || "machines" in r || "repos" in r).toBe(false);
    }
  });
});

describe("focusSessions.list — workedBy filters", () => {
  const list = async (f: Record<string, string>) =>
    setOf(await caller().list({ limit: 50, ...f }));

  it("each filter narrows in SQL to exactly what its field says", async () => {
    expect(await list({ agentType: "claude-code" })).toEqual(
      new Set([S_DEV, S_KEY, S_RUNNER])
    );
    expect(await list({ agentType: "hermes" })).toEqual(new Set([S_PROP]));
    expect(await list({ agentId: CC_DEV })).toEqual(new Set([S_DEV]));
    expect(await list({ agentId: HERMES })).toEqual(new Set([S_PROP]));
    expect(await list({ machine: "devbox" })).toEqual(
      new Set([S_DEV, S_RUNNER])
    );
    expect(await list({ machine: "MacBook" })).toEqual(
      new Set([S_KEY, S_PROP])
    );
    expect(await list({ repo: "Synap-core/backend" })).toEqual(
      new Set([S_DEV, S_PROP])
    );
    expect(await list({ repo: "synap-core/app-bases" })).toEqual(
      new Set([S_KEY])
    );
    // A computer principal is not an agent type.
    expect(await list({ agentType: "machine" })).toEqual(new Set());
    expect(await list({ machine: "nowhere" })).toEqual(new Set());
    // Another person's key, named in a forged clientKey, matches nothing.
    expect(await list({ machine: "Laptop-of-other" })).toEqual(new Set());
  });

  it("filters combine (AND)", async () => {
    expect(await list({ agentType: "claude-code", machine: "devbox" })).toEqual(
      new Set([S_DEV, S_RUNNER])
    );
    expect(
      await list({
        agentType: "claude-code",
        machine: "devbox",
        repo: "Synap-core/backend",
      })
    ).toEqual(new Set([S_DEV]));
    expect(
      await list({ agentType: "hermes", repo: "Synap-core/app-bases" })
    ).toEqual(new Set());
  });

  it("for every value a row shows, the filter returns exactly the rows that show it", async () => {
    const rows = [...(await fields()).values()];
    const types = new Set(rows.flatMap((r) => r.agentTypes ?? []));
    const machines = new Set(
      rows.flatMap((r) => (r.machines ?? []).map((m) => m.name))
    );
    const repos = new Set(rows.flatMap((r) => r.repos ?? []));
    // Non-vacuity: the fixture exercises every source.
    expect(types.size).toBe(2);
    expect(machines.size).toBe(2);
    expect(repos.size).toBeGreaterThanOrEqual(2);
    for (const t of types) {
      expect(await list({ agentType: t }), t).toEqual(
        setOf(rows.filter((r) => r.agentTypes?.includes(t)))
      );
    }
    for (const m of machines) {
      expect(await list({ machine: m }), m).toEqual(
        setOf(rows.filter((r) => r.machines?.some((x) => x.name === m)))
      );
    }
    for (const repo of repos) {
      const lower = repo.toLowerCase();
      expect(await list({ repo }), repo).toEqual(
        setOf(
          rows.filter((r) => r.repos?.some((x) => x.toLowerCase() === lower))
        )
      );
    }
  });

  it("browse takes the same filters and fields", async () => {
    const page = await caller().browse({
      limit: 50,
      machine: "MacBook",
      workedBy: true,
    });
    expect(setOf(page.items)).toEqual(new Set([S_KEY, S_PROP]));
    const prop = page.items.find((r) => r.id === S_PROP) as unknown as Row;
    expect(prop.agentTypes).toEqual(["hermes"]);
  });

  it("refuses a repo that is not owner/name", async () => {
    await expect(
      caller().list({ limit: 5, repo: "backend" })
    ).rejects.toThrow();
  });
});

describe("workedBy — cost", () => {
  it("adds at most four statements to a page, whatever its size (no query per row)", async () => {
    h.queries = 0;
    const plain = await caller().list({ limit: 50 });
    const base = h.queries;
    h.queries = 0;
    const withFields = await caller().list({ limit: 50, workedBy: true });
    const added = h.queries - base;
    // The page holds every fixture session (7 rows, every source present), so
    // one read per row would add at least 7.
    expect(plain.length).toBe(ALL.length);
    expect(withFields.length).toBe(ALL.length);
    expect(added).toBeGreaterThanOrEqual(3);
    expect(added).toBeLessThanOrEqual(4);
  });
});

describe("workedBy — the fence (a scoped key)", () => {
  it("the doors carrying it refuse a fenced key", () => {
    for (const path of ["focusSessions.list", "focusSessions.browse"]) {
      expect(trpcProcedureAllowed("query", path, fenced("session.read"))).toBe(
        false
      );
    }
  });

  it("a key that does not read agents gets no field and cannot filter by agent or computer", async () => {
    const rows = [
      {
        id: S_DEV,
        userId: USER,
        expectedOutputs: [],
        metadata: {},
        participants: [{ id: CC_DEV }],
      },
    ];
    const out = await runWithGrant(fenced("session.read"), () =>
      attachSessionWorkedBy(rows)
    );
    expect("agentTypes" in out[0]! || "machines" in out[0]!).toBe(false);
    for (const f of [
      { agentId: CC_DEV },
      { agentType: "claude-code" },
      { machine: "devbox" },
    ]) {
      await expect(
        runWithGrant(fenced("session.read"), () =>
          resolveSessionWorkedByFilter(f)
        )
      ).rejects.toThrow(/does not read the person's agents/);
    }
    // A repo is the row's own outcome: no agent read needed.
    await expect(
      runWithGrant(fenced("session.read"), () =>
        resolveSessionWorkedByFilter({ repo: "Synap-core/backend" })
      )
    ).resolves.toEqual({ repo: "Synap-core/backend" });
  });

  it("a key that reads agents gets them (the rule the session holder follows)", async () => {
    const out = await runWithGrant(fenced("session.read", "agent.read"), () =>
      attachSessionWorkedBy([
        {
          id: S_DEV,
          userId: USER,
          expectedOutputs: [],
          metadata: {},
          participants: [{ id: CC_DEV }],
        },
      ])
    );
    expect(out[0]).toMatchObject({
      agentTypes: ["claude-code"],
      machines: [{ name: "devbox", source: "host" }],
    });
  });
});
