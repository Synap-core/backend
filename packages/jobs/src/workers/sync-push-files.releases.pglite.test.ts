/**
 * Releases LEAVING over the file sync (versions plan b24e4f1a, Track 2
 * slice 3). A release MARKS a row the peer usually holds already (sent by its
 * `created_at`), so before this the peer kept serving it as a draft forever,
 * and never got the document's release pointer at all. The receiving side is
 * api `sync.receive-release.pglite.test.ts`.
 *
 * Drives the REAL `handleSyncPushFiles` on PGlite, cycle after cycle, with
 * `fetch` captured (what each peer would have received) and storage stubbed.
 * A promote is written as `promoteDocumentVersion` writes it (the row's
 * release fields; the pointer and `updated_at` on the document).
 *
 * Rows rule out:
 *  - the pointer not sent (phase A), or not re-sent when it moves;
 *  - a row sent without its release (phase B);
 *  - a release marked on an already-sent row never sent (phase C), or sent
 *    again every cycle (its cursor not kept);
 *  - a release of a space the peer was not granted sent to it;
 *  - a peer that does not take releases yet (404) making the pusher skip a
 *    release for good.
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
  storage: { downloadBuffer: async () => Buffer.from("bytes") },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sealSyncPeerToken } from "@synap/database";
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
      c.name === "created_at" || c.name === "updated_at"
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
const DOC_A = randomUUID();
const DOC_B = randomUUID();
const OLD_A = randomUUID(); // sent as a draft in cycle 1, released after
const OLD_B = randomUUID();
const DECK = { kind: "slides", version: 1 };
const NEW_A = randomUUID(); // created already released, after cycle 1

type Sent = { host: string; path: string; body: Record<string, unknown> };
let sent: Sent[] = [];
/** Hosts that answer 404 on /receive-file-release (a peer before releases). */
const noReleaseDoor = new Set<string>();

const sentTo = (host: string, path: string) =>
  sent.filter((s) => s.host === host && s.path === path).map((s) => s.body);

/** What `promoteDocumentVersion` writes. */
async function promote(documentId: string, versionId: string, n: number) {
  await q(
    `update document_versions set kind = 'release', release_number = $2, label = 'approved',
        released_by = $3, released_at = now() where id = $1`,
    [versionId, n, OWNER]
  );
  await q(
    `update documents set released_version_id = $2, updated_at = now() where id = $1`,
    [documentId, versionId]
  );
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One table per name: the schema exports some tables under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  const scoped = randomUUID();
  const whole = randomUUID();
  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled, workspace_ids, auth_token)
     values ($1,$2,'push',true,$3,$4), ($5,$6,'push',true,null,$7)`,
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
    `insert into sync_state (id, sync_peer_id, error_count, status) values (gen_random_uuid(),$1,0,'idle'), (gen_random_uuid(),$2,0,'idle')`,
    [scoped, whole]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, current_version, updated_at)
     values ($1,$3,$4,'a','markdown','k/a',5,1,'2026-12-01T09:00:00Z'), ($2,$3,$5,'b','markdown','k/b',5,1,'2026-12-01T09:00:00Z')`,
    [DOC_A, DOC_B, OWNER, A, B]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$3,1,'v',1,'user',$5,'2026-12-01T10:00:00Z'), ($2,$4,1,'v',1,'user',$5,'2026-12-01T10:00:00Z')`,
    [OLD_A, OLD_B, DOC_A, DOC_B, OWNER]
  );

  // One body was written from a structure, and so was its version.
  for (const [table, id] of [
    ["documents", DOC_A],
    ["document_versions", OLD_A],
  ])
    await q(`update ${table} set structure = $2 where id = $1`, [
      id,
      JSON.stringify(DECK),
    ]);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      const u = new URL(url);
      const body = JSON.parse(init.body) as Record<string, unknown>;
      sent.push({ host: u.host, path: u.pathname, body });
      if (
        u.pathname === "/api/sync/receive-file-release" &&
        noReleaseDoor.has(u.host)
      ) {
        return new Response("not found", { status: 404 });
      }
      return new Response(
        JSON.stringify({ received: true, backpressure: false }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );
}, 120_000);

describe("file push carries releases", () => {
  it("cycle 1: the document goes with its (empty) pointer, the row as a draft", async () => {
    sent = [];
    await handleSyncPushFiles();
    const [doc] = sentTo(WHOLE_HOST, "/api/sync/receive-file").filter(
      (b) => b.documentId === DOC_A
    );
    expect(doc).toMatchObject({ releasedVersionId: null, structure: DECK });
    const [ver] = sentTo(WHOLE_HOST, "/api/sync/receive-file-version").filter(
      (b) => b.versionId === OLD_A
    );
    expect(ver).toMatchObject({ kind: "draft", structure: DECK });
    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file-release")).toEqual([]);
  });

  it("cycle 2: a release marked on the already-sent row travels, with the moved pointer", async () => {
    await promote(DOC_A, OLD_A, 1);
    await promote(DOC_B, OLD_B, 1);
    sent = [];
    await handleSyncPushFiles();

    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          documentId: DOC_A,
          releasedVersionId: OLD_A,
        }),
      ])
    );
    // The row itself is not re-uploaded (its created_at is behind the cursor).
    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file-version")).toEqual([]);
    const releases = sentTo(WHOLE_HOST, "/api/sync/receive-file-release");
    expect(releases.map((b) => b.versionId).sort()).toEqual(
      [OLD_A, OLD_B].sort()
    );
    expect(releases.find((b) => b.versionId === OLD_A)).toMatchObject({
      documentId: DOC_A,
      kind: "release",
      releaseNumber: 1,
      label: "approved",
      releasedBy: OWNER,
    });
    expect(releases[0]).not.toHaveProperty("contentBase64");
  });

  it("the scoped peer gets the release of its space only", () => {
    expect(
      sentTo(SCOPED_HOST, "/api/sync/receive-file-release").map(
        (b) => b.versionId
      )
    ).toEqual([OLD_A]);
  });

  it("cycle 3: nothing is sent again (both cursors kept)", async () => {
    sent = [];
    await handleSyncPushFiles();
    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file-release")).toEqual([]);
    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file-version")).toEqual([]);
  });

  it("a row created already released carries its release on its first send", async () => {
    await q(
      `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at,
          kind, release_number, label, released_by, released_at)
       values ($1,$2,2,'v',1,'user',$3,now(),'release',2,null,$3,now())`,
      [NEW_A, DOC_A, OWNER]
    );
    noReleaseDoor.add(WHOLE_HOST);
    sent = [];
    await handleSyncPushFiles();
    const [ver] = sentTo(WHOLE_HOST, "/api/sync/receive-file-version");
    expect(ver).toMatchObject({
      versionId: NEW_A,
      kind: "release",
      releaseNumber: 2,
      label: null,
      releasedBy: OWNER,
    });
  });

  it("a peer that does not take releases yet (404) keeps them owed: sent again next cycle", async () => {
    // Cycle above: the whole peer answered 404 to NEW_A's release.
    sent = [];
    await handleSyncPushFiles();
    expect(
      sentTo(WHOLE_HOST, "/api/sync/receive-file-release").map(
        (b) => b.versionId
      )
    ).toEqual([NEW_A]);
    noReleaseDoor.delete(WHOLE_HOST);
    sent = [];
    await handleSyncPushFiles();
    expect(
      sentTo(WHOLE_HOST, "/api/sync/receive-file-release").map(
        (b) => b.versionId
      )
    ).toEqual([NEW_A]);
    sent = [];
    await handleSyncPushFiles();
    expect(sentTo(WHOLE_HOST, "/api/sync/receive-file-release")).toEqual([]);
  });
});
