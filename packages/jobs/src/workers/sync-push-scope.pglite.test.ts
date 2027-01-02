/**
 * One rule both ways (founder, 9 Dec 2026, follow-up of backend#1740): the
 * push workers ship a space-limited peer only rows of its granted spaces, the
 * same screen `/receive*` applies (sync-replica-scope.ts / sync-row-spaces.ts).
 * Before: the event push shipped every event claiming the peer's spaces OR
 * none; the supplementary and file pushes had NO scope at all (every
 * membership, channel, intelligence service and document of the pod went to
 * every peer).
 *
 * Drives the REAL `handleSyncPush`, `handleSyncPushSupplementary` and
 * `handleSyncPushFiles` on PGlite with `fetch` captured (what each peer would
 * have received) and storage stubbed (a file's bytes).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async (key: string) =>
      Buffer.from(key === "k/board" ? BOARD_BODY : "bytes"),
  },
}));
/** An older board's file: its card holds a copy of its record's fields. */
const BOARD_BODY = JSON.stringify({
  store: {
    "shape:note": { type: "sticky", props: { content: "Call Ana" } },
    "shape:card": {
      type: "entityCard",
      props: { title: "Ana", properties: { note: "secret" } },
    },
  },
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sealSyncPeerToken } from "@synap/database";
import { handleSyncPush } from "./sync-push.js";
import { handleSyncPushSupplementary } from "./sync-push-supplementary.js";
import { handleSyncPushFiles } from "./sync-push-files.js";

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
const SCOPED_HOST = "scoped.example.test";
const WHOLE_HOST = "whole.example.test";
const ENT_A = randomUUID();
const ENT_B = randomUUID();

const EV = {
  inA: randomUUID(),
  inB: randomUUID(),
  podWide: randomUUID(), // a profile event, no space
  personal: randomUUID(), // workspaceId: null
  deleteA: randomUUID(), // delete of A's entity, no claim
  relAtoB: randomUUID(), // relation in A onto B's entity
};
const MEMBER = { a: randomUUID(), b: randomUUID() };
const CHANNEL = { a: randomUUID(), b: randomUUID(), personal: randomUUID() };
const SERVICE = randomUUID();
const DOC = { a: randomUUID(), b: randomUUID(), personal: randomUUID() };
const VER = { a: randomUUID(), b: randomUUID() };

/** host → endpoint → ids shipped */
const sent = new Map<string, Map<string, string[]>>();
function record(host: string, path: string, ids: string[]) {
  const byPath = sent.get(host) ?? new Map<string, string[]>();
  byPath.set(path, [...(byPath.get(path) ?? []), ...ids]);
  sent.set(host, byPath);
}
const got = (host: string, path: string) =>
  [...(sent.get(host)?.get(path) ?? [])].sort();

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  const scoped = randomUUID();
  const whole = randomUUID();
  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled, workspace_ids, auth_token) values ($1,$2,'push',true,$3,$4), ($5,$6,'push',true,null,$7)`,
    [
      scoped,
      `https://${SCOPED_HOST}`,
      [A],
      sealSyncPeerToken("test-scoped", scoped),
      whole,
      `https://${WHOLE_HOST}`,
      sealSyncPeerToken("test-whole", whole),
    ]
  );
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$3,'A'), ($2,$3,'B')`,
    [A, B, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values ($1,$3,$5,'editor',now()), ($2,$4,$5,'editor',now())`,
    [MEMBER.a, MEMBER.b, A, B, OWNER]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type) values ($1,$4,$5,'ai_thread'), ($2,$4,$6,'ai_thread'), ($3,$4,null,'ai_thread')`,
    [CHANNEL.a, CHANNEL.b, CHANNEL.personal, OWNER, A, B]
  );
  await q(
    `insert into intelligence_services (id, service_id, name, webhook_url) values ($1,'is-main','IS','https://is.example.test')`,
    [SERVICE]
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
    { workspaceId: null },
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
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, current_version) values ($1,$4,$5,'a','pdf','k/a',5,1), ($2,$4,$6,'b','pdf','k/b',5,1), ($3,$4,null,'p','pdf','k/p',5,1)`,
    [DOC.a, DOC.b, DOC.personal, OWNER, A, B]
  );
  await q(
    `insert into document_versions (id, document_id, version, content) values ($1,$3,2,'v'), ($2,$4,2,'v')`,
    [VER.a, VER.b, DOC.a, DOC.b]
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      const u = new URL(url);
      const body = JSON.parse(init.body) as {
        events?: Array<{ id: string }>;
        rows?: Array<{ id: string }>;
        table?: string;
        documentId?: string;
        versionId?: string;
      };
      if (body.events)
        record(
          u.host,
          u.pathname,
          body.events.map((e) => e.id)
        );
      else if (body.rows)
        record(
          u.host,
          `${u.pathname}:${body.table}`,
          body.rows.map((r) => r.id)
        );
      else if (body.versionId) record(u.host, u.pathname, [body.versionId]);
      else if (body.documentId) record(u.host, u.pathname, [body.documentId]);
      return new Response(
        JSON.stringify({ received: true, processed: 0, backpressure: false }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );

  await handleSyncPush();
  await handleSyncPushSupplementary();
  await handleSyncPushFiles();
}, 120_000);

describe("event push (handleSyncPush)", () => {
  it("the scoped peer gets A's row and the delete of A's row only", () => {
    expect(got(SCOPED_HOST, "/api/sync/receive")).toEqual(
      [EV.inA, EV.deleteA].sort()
    );
  });
  it("the whole-pod peer gets every event", () => {
    expect(got(WHOLE_HOST, "/api/sync/receive")).toEqual(
      Object.values(EV).sort()
    );
  });
});

describe("supplementary push (handleSyncPushSupplementary)", () => {
  const path = (t: string) => `/api/sync/receive-supplementary:${t}`;
  it("the scoped peer gets space A, A's membership and A's channel; never B, a personal channel or the intelligence service", () => {
    expect(got(SCOPED_HOST, path("workspaces"))).toEqual([A]);
    expect(got(SCOPED_HOST, path("workspace_members"))).toEqual([MEMBER.a]);
    expect(got(SCOPED_HOST, path("channels"))).toEqual([CHANNEL.a]);
    expect(got(SCOPED_HOST, path("intelligence_services"))).toEqual([]);
  });
  it("the whole-pod peer gets them all", () => {
    expect(got(WHOLE_HOST, path("workspaces"))).toEqual([A, B].sort());
    expect(got(WHOLE_HOST, path("workspace_members"))).toEqual(
      [MEMBER.a, MEMBER.b].sort()
    );
    expect(got(WHOLE_HOST, path("channels"))).toEqual(
      Object.values(CHANNEL).sort()
    );
    expect(got(WHOLE_HOST, path("intelligence_services"))).toEqual([SERVICE]);
  });
});

describe("file push (handleSyncPushFiles)", () => {
  it("the scoped peer gets A's document and its version only; never B's or a personal document", () => {
    expect(got(SCOPED_HOST, "/api/sync/receive-file")).toEqual([DOC.a]);
    expect(got(SCOPED_HOST, "/api/sync/receive-file-version")).toEqual([VER.a]);
  });
  it("the whole-pod peer gets every document and version", () => {
    expect(got(WHOLE_HOST, "/api/sync/receive-file")).toEqual(
      Object.values(DOC).sort()
    );
    expect(got(WHOLE_HOST, "/api/sync/receive-file-version")).toEqual(
      Object.values(VER).sort()
    );
  });

  // Reverting lines: `content = bytesForPeer(…)`, `versionBuffer = bytesForPeer(…)`.
  // Last: it pushes a second time.
  it("a board reaches a scoped peer without copies of records it may not hold; a whole-pod peer gets it as stored", async () => {
    const board = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, current_version) values ($1,$2,$3,'board','whiteboard','k/board',5,1)`,
      [board, OWNER, A]
    );
    await q(
      `insert into document_versions (id, document_id, version, content, checksum) values ($1,$2,2,$3,'sum')`,
      [randomUUID(), board, BOARD_BODY]
    );
    vi.mocked(fetch).mockClear();
    await handleSyncPushFiles();
    const bodies = (host: string) =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => new URL(String(url)).host === host)
        .map(([, init]) => JSON.parse(String(init?.body)))
        .filter((b) => b.documentId === board);
    const text = (b: { contentBase64: string; content?: string }) =>
      Buffer.from(b.contentBase64, "base64").toString("utf-8") +
      (b.content ?? "");
    expect(bodies(SCOPED_HOST)).toHaveLength(2); // the board and its version
    for (const b of bodies(SCOPED_HOST)) {
      expect(text(b)).toContain("Call Ana");
      expect(text(b)).not.toContain("secret");
    }
    expect(bodies(WHOLE_HOST).map(text)[0]).toBe(BOARD_BODY);
  });
});
