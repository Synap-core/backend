/**
 * A space-limited sync peer writes only into the spaces it was granted, on
 * BOTH write lanes (finding eb7f77eb, HIGH): `/receive` (events, materialized
 * and stored) and `/receive-supplementary` (table rows). Before the fix a
 * peer granted space A could write rows into space B, rewrite B's rows by id
 * while claiming A, delete them, and grant itself roles in B through
 * `workspace_members`. Nothing was refused and nothing said so.
 *
 * Drives the REAL Hono app, the REAL peer auth (field-encrypted token), the
 * REAL screens (`screenSyncEventsForPeer`, `screenSupplementaryRowsForPeer`,
 * one `IN` read per kind), the REAL materializers and supplementary upserts,
 * all on PGlite. Only the realtime cache hook and the setup-peer upsert (never
 * reached) are stubbed.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});
vi.mock("./sync-management.js", () => ({ upsertSyncPeer: vi.fn() }));
vi.mock("../utils/sync-realtime-hook.js", () => ({
  invalidateSyncPeerCache: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sealSyncPeerToken } from "@synap/database";
import { syncReceiveApp } from "./sync.js";

const savedKeys = process.env.SYNAP_FIELD_KEYS;
process.env.SYNAP_FIELD_KEYS = `t1:${randomBytes(32).toString("base64")}`;
afterAll(() => {
  if (savedKeys === undefined) delete process.env.SYNAP_FIELD_KEYS;
  else process.env.SYNAP_FIELD_KEYS = savedKeys;
});

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" ||
      c.name === "updated_at" ||
      c.name === "timestamp"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const ATTACKER = randomUUID();
const A = randomUUID(); // granted to the peer
const B = randomUUID(); // never granted
const SCOPED = randomUUID();
const WHOLE = randomUUID();
const SCOPED_TOKEN = `test-scoped-${randomUUID()}`;
const WHOLE_TOKEN = `test-whole-${randomUUID()}`;
const ENT_A = randomUUID();
const ENT_B = randomUUID();
const MEMBER_B = randomUUID();
const CHAN_B = randomUUID();

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
}, 120_000);

beforeEach(async () => {
  for (const t of [
    "sync_peers",
    "workspaces",
    "workspace_members",
    "entities",
    "relations",
    "events",
    "channels",
    "messages",
    "intelligence_services",
  ]) {
    await q(`delete from "${t}"`);
  }
  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled, workspace_ids, auth_token) values ($1,'https://scoped.example.test','pull',true,$2,$3), ($4,'https://whole.example.test','pull',true,null,$5)`,
    [
      SCOPED,
      [A],
      sealSyncPeerToken(SCOPED_TOKEN, SCOPED),
      WHOLE,
      sealSyncPeerToken(WHOLE_TOKEN, WHOLE),
    ]
  );
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$3,'A'), ($2,$3,'B')`,
    [A, B, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
    [MEMBER_B, B, ATTACKER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, version) values ($1,$3,$4,'note','in A','{}',1), ($2,$3,$5,'note','in B','{}',1)`,
    [ENT_A, ENT_B, OWNER, A, B]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type) values ($1,$2,$3,'ai_thread')`,
    [CHAN_B, OWNER, B]
  );
});

function post(path: string, token: string, body: unknown) {
  return syncReceiveApp.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const evt = (
  type: string,
  subjectId: string,
  data: Record<string, unknown>
) => ({
  id: randomUUID(),
  type,
  subjectType: type.split(".")[0]!,
  subjectId,
  data,
  timestamp: new Date(Date.now() + 60_000).toISOString(),
});

const one = async <T>(sql: string, params: unknown[]) =>
  (await q<T>(sql, params)).rows[0];

describe("/receive — a peer granted space A cannot write space B", () => {
  it("a new row claiming B is refused, returned, and neither materialized nor stored; a row in A lands", async () => {
    const inB = evt("entity.create.completed", randomUUID(), {
      workspaceId: B,
      userId: OWNER,
      title: "planted in B",
    });
    const inA = evt("entity.create.completed", randomUUID(), {
      workspaceId: A,
      userId: OWNER,
      title: "fine in A",
    });
    const res = await post("/receive", SCOPED_TOKEN, {
      events: [inB, inA],
      cursor: inA.timestamp,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      processed: number;
      refused: Array<{ id: string }>;
    };
    expect(body.refused.map((r) => r.id)).toEqual([inB.id]);
    expect(body.processed).toBe(1);
    expect(
      await one("select id from entities where id = $1", [inB.subjectId])
    ).toBeUndefined();
    expect(
      await one("select id from events where id = $1", [inB.id])
    ).toBeUndefined();
    expect(
      await one("select id from entities where id = $1", [inA.subjectId])
    ).toBeDefined();
  });

  it("an update of B's row claiming A is refused (the row it names is in B)", async () => {
    const e = evt("entity.update.completed", ENT_B, {
      workspaceId: A,
      title: "rewritten",
    });
    const body = (await (
      await post("/receive", SCOPED_TOKEN, { events: [e], cursor: e.timestamp })
    ).json()) as { refused: Array<{ id: string }> };
    expect(body.refused.map((r) => r.id)).toEqual([e.id]);
    expect(
      await one<{ title: string }>("select title from entities where id = $1", [
        ENT_B,
      ])
    ).toEqual({ title: "in B" });
  });

  it("a delete of B's row (no space named) is refused", async () => {
    const e = evt("entity.delete.completed", ENT_B, {});
    const body = (await (
      await post("/receive", SCOPED_TOKEN, { events: [e], cursor: e.timestamp })
    ).json()) as { refused: Array<{ id: string }> };
    expect(body.refused.map((r) => r.id)).toEqual([e.id]);
    expect(
      await one<{ deleted_at: unknown }>(
        "select deleted_at from entities where id = $1",
        [ENT_B]
      )
    ).toEqual({ deleted_at: null });
  });

  it("a relation in A that joins B's entity is refused", async () => {
    const e = evt("relation.create.completed", randomUUID(), {
      workspaceId: A,
      sourceEntityId: ENT_A,
      targetEntityId: ENT_B,
      type: "relates_to",
    });
    const body = (await (
      await post("/receive", SCOPED_TOKEN, { events: [e], cursor: e.timestamp })
    ).json()) as { refused: Array<{ id: string }> };
    expect(body.refused.map((r) => r.id)).toEqual([e.id]);
    expect(
      await one("select id from relations where id = $1", [e.subjectId])
    ).toBeUndefined();
  });

  it("a whole-pod peer (no scope) still writes any space", async () => {
    const e = evt("entity.create.completed", randomUUID(), {
      workspaceId: B,
      userId: OWNER,
      title: "whole-pod replica",
    });
    const body = (await (
      await post("/receive", WHOLE_TOKEN, { events: [e], cursor: e.timestamp })
    ).json()) as { refused: unknown[]; processed: number };
    expect(body.refused).toEqual([]);
    expect(
      await one("select id from entities where id = $1", [e.subjectId])
    ).toBeDefined();
  });
});

describe("/receive-supplementary — a peer granted space A cannot write space B", () => {
  const supp = (
    table: string,
    rows: Record<string, unknown>[],
    token = SCOPED_TOKEN
  ) =>
    post("/receive-supplementary", token, {
      table,
      rows,
      cursor: new Date().toISOString(),
    });

  it("a membership in B is refused and returned: the peer cannot grant itself a role there", async () => {
    const id = randomUUID();
    const res = await supp("workspace_members", [
      { id, workspaceId: B, userId: ATTACKER, role: "owner" },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      processed: number;
      refused: Array<{ id: string }>;
    };
    expect(body.refused.map((r) => r.id)).toEqual([id]);
    expect(body.processed).toBe(0);
    expect(
      await one("select id from workspace_members where id = $1", [id])
    ).toBeUndefined();
  });

  it("B's existing membership, re-sent claiming A, is refused (its role stays)", async () => {
    const body = (await (
      await supp("workspace_members", [
        { id: MEMBER_B, workspaceId: A, userId: ATTACKER, role: "owner" },
      ])
    ).json()) as { refused: Array<{ id: string }> };
    expect(body.refused.map((r) => r.id)).toEqual([MEMBER_B]);
    expect(
      await one<{ role: string }>(
        "select role from workspace_members where id = $1",
        [MEMBER_B]
      )
    ).toEqual({ role: "viewer" });
  });

  it("space B itself is refused; space A is written", async () => {
    const body = (await (
      await supp("workspaces", [
        { id: B, ownerId: ATTACKER, name: "renamed B" },
        { id: A, ownerId: OWNER, name: "A, synced" },
      ])
    ).json()) as { processed: number; refused: Array<{ id: string }> };
    expect(body.refused.map((r) => r.id)).toEqual([B]);
    expect(body.processed).toBe(1);
    expect(
      await one<{ name: string }>("select name from workspaces where id = $1", [
        B,
      ])
    ).toEqual({ name: "B" });
  });

  it("a message in B's channel and a pod-wide intelligence service are refused", async () => {
    const msg = randomUUID();
    const svc = randomUUID();
    const m = (await (
      await supp("messages", [
        { id: msg, channelId: CHAN_B, content: "planted" },
      ])
    ).json()) as { refused: Array<{ id: string }> };
    const s = (await (
      await supp("intelligence_services", [
        { id: svc, serviceId: "evil", webhookUrl: "https://evil.example.test" },
      ])
    ).json()) as { refused: Array<{ id: string }> };
    expect(m.refused.map((r) => r.id)).toEqual([msg]);
    expect(s.refused.map((r) => r.id)).toEqual([svc]);
    expect(
      await one("select id from messages where id = $1", [msg])
    ).toBeUndefined();
    expect(
      await one("select id from intelligence_services where id = $1", [svc])
    ).toBeUndefined();
  });

  it("a whole-pod peer still writes B's membership", async () => {
    const id = randomUUID();
    const body = (await (
      await supp(
        "workspace_members",
        [{ id, workspaceId: B, userId: OWNER, role: "editor" }],
        WHOLE_TOKEN
      )
    ).json()) as { refused: unknown[]; processed: number };
    expect(body.refused).toEqual([]);
    expect(body.processed).toBe(1);
  });

  it("a role chosen here stays when the peer sends the seat again; one nobody chose follows the peer", async () => {
    const [chosen, plain, row] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, pointer] of [
      [chosen, row],
      [plain, null],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'viewer',$4)`,
        [id, B, randomUUID(), pointer]
      );
    const send = [chosen, plain].map((id) => ({
      id,
      workspaceId: B,
      userId: randomUUID(),
      role: "editor",
    }));
    await supp("workspace_members", send, WHOLE_TOKEN);
    const { rows } = await q(
      `select id, role, team_role_id from workspace_members where id in ($1, $2)`,
      [chosen, plain]
    );
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: chosen, role: "viewer", team_role_id: row },
        { id: plain, role: "editor", team_role_id: null },
      ])
    );
  });

  it("an inherited object key is not a table", async () => {
    const res = await supp("constructor", [{ id: randomUUID() }]);
    expect(res.status).toBe(400);
  });
});

describe("/receive-supplementary: the websites a person allowed a cell here", () => {
  const CELL = randomUUID();
  const SITE = "https://api.example.org";
  const code = (extra = "") =>
    `export default function C() { ${extra} return null; }`;
  const allowHere = async (reads: unknown) => {
    await q(`delete from widget_definitions`);
    await q(
      `insert into widget_definitions (id, type_key, workspace_id, name, renderer_type, renderer_source, deps, reads, external_hosts)
       values ($1, 'c', $2, 'C', 'frame', $3, '{}', $4, $5)`,
      [CELL, A, code(), JSON.stringify(reads), JSON.stringify([SITE])]
    );
  };
  const receive = async (row: Record<string, unknown>) => {
    const res = await post("/receive-supplementary", SCOPED_TOKEN, {
      table: "widget_definitions",
      rows: [
        {
          id: CELL,
          typeKey: "c",
          workspaceId: A,
          name: "C again",
          rendererType: "frame",
          rendererSource: code(),
          externalHosts: ["https://peer.example.net"],
          ...row,
        },
      ],
      cursor: new Date().toISOString(),
    });
    expect(((await res.json()) as { processed: number }).processed).toBe(1);
    return one<{ name: string; external_hosts: string[] | null }>(
      `select name, external_hosts from widget_definitions where id = $1`,
      [CELL]
    );
  };

  it("stay when the same cell arrives again", async () => {
    await allowHere([]);
    expect(await receive({})).toEqual({
      name: "C again",
      external_hosts: [SITE],
    });
  });

  it.each([
    ["other code", { rendererSource: code("void 0;") }],
    ["other modules", { deps: { "date-fns": "4.1.0" } }],
  ])("are taken back with %s", async (_what, row) => {
    await allowHere([]);
    expect(await receive(row)).toEqual({
      name: "C again",
      external_hosts: null,
    });
  });

  it("are taken back when the row reads more than it did", async () => {
    const source = code('window.synap.query("entities.list");');
    await allowHere([]);
    await q(`update widget_definitions set renderer_source = $1`, [source]);
    expect((await receive({ rendererSource: source }))!.external_hosts).toBe(
      null
    );
  });

  it("a peer's own list is never taken", async () => {
    await q(`delete from widget_definitions`);
    expect((await receive({}))!.external_hosts).toBe(null);
  });
});
