/**
 * One rule both ways (founder, 9 Dec 2026, follow-up of backend#1740): what a
 * space-limited sync peer may NOT write here, this pod does not SEND it
 * either. Before: `/pull` and the realtime push shipped every event that
 * claimed one of the peer's spaces OR none, so a peer granted space A got
 * pod-wide and personal rows (a profile, a personal note) and, through a
 * relation in A, the id of B's entity.
 *
 * Drives the REAL Hono app (`GET /pull`, real peer auth with a field-encrypted
 * token) and the REAL realtime hook (`syncRealtimeHook`, fetch captured), both
 * through the REAL screen (`screenSyncEventsForPeer`), on PGlite.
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
vi.mock("../utils/split-brain-service.js", () => ({
  recordPeerGeneration: vi.fn(async () => ({ splitBrain: false })),
  getSyncGenerationState: vi.fn(async () => ({
    generation: 1,
    role: "primary",
    splitBrainDetected: false,
  })),
  getSyncGenerationRow: vi.fn(),
  promoteToPrimary: vi.fn(),
  incrementGeneration: vi.fn(async () => undefined),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sealSyncPeerToken } from "@synap/database";
import { syncReceiveApp } from "./sync.js";
import {
  invalidateSyncPeerCache,
  syncRealtimeHook,
} from "../utils/sync-realtime-hook.js";

const savedKeys = process.env.SYNAP_FIELD_KEYS;
process.env.SYNAP_FIELD_KEYS = `t1:${randomBytes(32).toString("base64")}`;
afterAll(() => {
  if (savedKeys === undefined) delete process.env.SYNAP_FIELD_KEYS;
  else process.env.SYNAP_FIELD_KEYS = savedKeys;
  vi.unstubAllGlobals();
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
const A = randomUUID(); // granted to the scoped peer
const B = randomUUID(); // never granted
const SCOPED = randomUUID();
const WHOLE = randomUUID();
const SCOPED_TOKEN = `test-scoped-${randomUUID()}`;
const WHOLE_TOKEN = `test-whole-${randomUUID()}`;
const ENT_A = randomUUID();
const ENT_B = randomUUID();

/** The events this pod holds, one per case the rule must decide. */
const EV = {
  inA: randomUUID(), // entity in A                → scoped: yes
  inB: randomUUID(), // entity in B                → scoped: no
  podWide: randomUUID(), // profile, no space      → scoped: no
  personal: randomUUID(), // note, workspaceId null → scoped: no
  deleteA: randomUUID(), // delete of A's entity, no claim → scoped: yes
  relAtoB: randomUUID(), // relation in A onto B's entity  → scoped: no
};
const ALL = Object.values(EV);

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled, workspace_ids, auth_token) values ($1,'https://scoped.example.test','bidirectional',true,$2,$3), ($4,'https://whole.example.test','bidirectional',true,null,$5)`,
    [
      SCOPED,
      [A],
      sealSyncPeerToken(SCOPED_TOKEN, SCOPED),
      WHOLE,
      sealSyncPeerToken(WHOLE_TOKEN, WHOLE),
    ]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, version) values ($1,$3,$4,'note','in A','{}',1), ($2,$3,$5,'note','in B','{}',1)`,
    [ENT_A, ENT_B, OWNER, A, B]
  );
  const ev = (
    id: string,
    type: string,
    subjectId: string,
    data: Record<string, unknown>,
    minute: number
  ) =>
    q(
      `insert into events (id, type, subject_type, subject_id, data, source, user_id, timestamp) values ($1,$2,$3,$4,$5,'api',$6,$7)`,
      [
        id,
        type,
        type.split(".")[0],
        subjectId,
        JSON.stringify(data),
        OWNER,
        new Date(Date.UTC(2026, 11, 1, 10, minute)),
      ]
    );
  await ev(EV.inA, "entity.create.completed", ENT_A, { workspaceId: A }, 1);
  await ev(EV.inB, "entity.create.completed", ENT_B, { workspaceId: B }, 2);
  await ev(
    EV.podWide,
    "profile.create.completed",
    randomUUID(),
    { slug: "x" },
    3
  );
  await ev(
    EV.personal,
    "entity.create.completed",
    randomUUID(),
    { workspaceId: null, title: "personal" },
    4
  );
  await ev(EV.deleteA, "entity.delete.completed", ENT_A, {}, 5);
  await ev(
    EV.relAtoB,
    "relation.create.completed",
    randomUUID(),
    { workspaceId: A, sourceEntityId: ENT_A, targetEntityId: ENT_B },
    6
  );
}, 120_000);

async function pull(token: string): Promise<string[]> {
  const res = await syncReceiveApp.request(
    "/pull?since=2026-01-01T00:00:00.000Z",
    { headers: { authorization: `Bearer ${token}` } }
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    events: Array<{ id: string }>;
    cursor: string | null;
  };
  return body.events.map((e) => e.id);
}

describe("GET /pull — a scoped peer gets only rows of its granted spaces", () => {
  it("scoped: A's row and the delete of A's row; never B, pod-wide, personal, or a relation onto B", async () => {
    expect((await pull(SCOPED_TOKEN)).sort()).toEqual(
      [EV.inA, EV.deleteA].sort()
    );
  });

  it("whole-pod peer: everything, unchanged", async () => {
    expect((await pull(WHOLE_TOKEN)).sort()).toEqual([...ALL].sort());
  });
});

describe("realtime push — the same rule", () => {
  const sent = new Map<string, string[]>();
  beforeEach(() => {
    sent.clear();
    invalidateSyncPeerCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const host = new URL(url).host;
        const body = JSON.parse(init.body) as { events: Array<{ id: string }> };
        sent.set(host, [
          ...(sent.get(host) ?? []),
          ...body.events.map((e) => e.id),
        ]);
        return new Response(JSON.stringify({ received: true }), {
          status: 200,
        });
      })
    );
  });

  it("the scoped peer is sent A's row only; the whole-pod peer every row", async () => {
    const rows = (
      await q<{
        id: string;
        type: string;
        subject_type: string;
        subject_id: string;
        data: unknown;
      }>(`select id, type, subject_type, subject_id, data from events`)
    ).rows;
    for (const r of rows) {
      syncRealtimeHook({
        id: r.id,
        eventType: r.type,
        subjectType: r.subject_type,
        subjectId: r.subject_id,
        data: typeof r.data === "string" ? JSON.parse(r.data) : r.data,
        userId: OWNER,
        source: "api",
        timestamp: new Date(),
      } as never);
    }
    await vi.waitFor(
      () => {
        expect(sent.get("whole.example.test")?.length).toBe(ALL.length);
      },
      { timeout: 5000, interval: 100 }
    );
    expect((sent.get("scoped.example.test") ?? []).sort()).toEqual(
      [EV.inA, EV.deleteA].sort()
    );
  });
});
