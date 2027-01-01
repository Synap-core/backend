/**
 * Releases ARRIVING over the file sync (versions plan b24e4f1a, Track 2
 * slice 3): `/receive-file` takes the document's release pointer,
 * `/receive-file-version` a row's release fields, `/receive-file-release` a
 * release marked on a row the peer sent earlier. The sending side is
 * jobs `sync-push-files.releases.pglite.test.ts`.
 *
 * Drives the REAL Hono app, the REAL peer auth (field-encrypted token), the
 * REAL scope rule and the REAL receive helpers (`sync-document-release.ts`) on
 * PGlite WITH migration 0533 (its CHECKs, unique release number and the
 * trigger that freezes a release). Storage is in memory.
 *
 * Rows rule out:
 *  - a pointer refused or dropped because its row is not here yet (no FK on
 *    purpose), or cleared by a sender that predates releases (field absent);
 *  - a pointer resolving to a release before the release row is here;
 *  - a row's release lost on its first send, or a release marked later never
 *    applied (the peer serving drafts for released versions);
 *  - a half release applied, a frozen release changed, a release number
 *    another row already holds here taken twice (it stays a draft);
 *  - a release written into a document out of the peer's scope, or onto
 *    another document's row.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: Buffer) => ({
      path: key,
      url: `mem://${key}`,
      size: body.length,
      checksum: "c",
    }),
  },
}));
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

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0533 = readFileSync(
  resolve(HERE, "../../../database/migrations/0533_document_releases.sql"),
  "utf8"
);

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
const one = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[]
) => (await q<T>(sql, params)).rows[0];

const OWNER = randomUUID();
const A = randomUUID(); // granted to the scoped peer
const B = randomUUID(); // never granted
const SCOPED = randomUUID();
const WHOLE = randomUUID();
const SCOPED_TOKEN = `test-scoped-${randomUUID()}`;
const WHOLE_TOKEN = `test-whole-${randomUUID()}`;
const RELEASED_AT = "2026-12-10T09:00:00.000Z";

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

const file = (documentId: string, over: Record<string, unknown> = {}) => ({
  documentId,
  storageKey: `users/${OWNER}/documents/${documentId}.md`,
  mimeType: "text/markdown",
  workspaceId: A,
  type: "markdown",
  title: "Doc",
  currentVersion: 3,
  contentBase64: Buffer.from("# Doc").toString("base64"),
  ...over,
});
const release = (n: number, over: Record<string, unknown> = {}) => ({
  kind: "release",
  releaseNumber: n,
  label: "approved",
  releasedBy: OWNER,
  releasedAt: RELEASED_AT,
  ...over,
});
const version = (
  documentId: string,
  versionId: string,
  over: Record<string, unknown> = {}
) => ({
  versionId,
  documentId,
  version: 1,
  content: "v",
  mimeType: "text/markdown",
  author: "user",
  authorId: OWNER,
  createdAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

/** The pointer as every read resolves it: (id, document_id, kind = 'release'). */
async function resolvedRelease(documentId: string): Promise<string | null> {
  const row = await one<{ id: string }>(
    `select v.id from documents d join document_versions v
        on v.id = d.released_version_id and v.document_id = d.id and v.kind = 'release'
      where d.id = $1`,
    [documentId]
  );
  return row?.id ?? null;
}
const versionRow = (id: string) =>
  one<{
    kind: string | null;
    release_number: number | null;
    label: string | null;
    released_by: string | null;
  }>(
    `select kind, release_number, label, released_by from document_versions where id = $1`,
    [id]
  );

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One table per name: the schema exports some tables under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await h.client!.exec(MIGRATION_0533);
  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled, workspace_ids, auth_token)
     values ($1,'https://scoped.example.test','pull',true,$2,$3), ($4,'https://whole.example.test','pull',true,null,$5)`,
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
}, 120_000);

let DOC: string;
beforeEach(() => {
  DOC = randomUUID();
});

describe("the pointer (/receive-file)", () => {
  it("lands before its row and resolves to nothing until the release row arrives", async () => {
    const R = randomUUID();
    const res = await post(
      "/receive-file",
      WHOLE_TOKEN,
      file(DOC, { releasedVersionId: R })
    );
    expect(res.status).toBe(200);
    expect(
      await one(`select released_version_id from documents where id = $1`, [
        DOC,
      ])
    ).toEqual({ released_version_id: R });
    expect(await resolvedRelease(DOC)).toBeNull();

    const v = await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(DOC, R, release(1))
    );
    expect(v.status).toBe(200);
    expect(await versionRow(R)).toEqual({
      kind: "release",
      release_number: 1,
      label: "approved",
      released_by: OWNER,
    });
    expect(await resolvedRelease(DOC)).toBe(R);
  });

  it("a sender that predates releases (no field) leaves the pointer as it is", async () => {
    const R = randomUUID();
    await post(
      "/receive-file",
      WHOLE_TOKEN,
      file(DOC, { releasedVersionId: R })
    );
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    expect(
      await one(`select released_version_id from documents where id = $1`, [
        DOC,
      ])
    ).toEqual({ released_version_id: R });
  });
});

describe("what a body was written from goes with it", () => {
  const deck = { kind: "slides", version: 1 };
  const structureOf = async (table: string, id: string) =>
    (await one<{ structure: unknown }>(
      `select structure from ${table} where id = $1`,
      [id]
    ))!.structure;

  it("arrives with the document, and never outlives the body it wrote", async () => {
    const id = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(id, { structure: deck }));
    expect(await structureOf("documents", id)).toEqual(deck);
    // A body sent alone (a sender from before structures) leaves none.
    const res = await post("/receive-file", WHOLE_TOKEN, file(id));
    expect(res.status).toBe(200);
    expect(await structureOf("documents", id)).toBeNull();
  });

  it("a peer's copy clears what a page remembers it shows", async () => {
    const id = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(id));
    await q(`update documents set follows = '{"v":1}'::jsonb where id = $1`, [
      id,
    ]);
    const res = await post("/receive-file", WHOLE_TOKEN, file(id));
    expect(res.status).toBe(200);
    expect(
      await one(`select follows from documents where id = $1`, [id])
    ).toEqual({ follows: null });
  });

  it("arrives with a version", async () => {
    const id = randomUUID();
    const v = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(id));
    await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(id, v, { structure: deck })
    );
    expect(await structureOf("document_versions", v)).toEqual(deck);
  });
});

describe("a release marked after its row was sent (/receive-file-release)", () => {
  it("marks the draft held here: the peer serves the release, not a draft", async () => {
    const R = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    await post("/receive-file-version", WHOLE_TOKEN, version(DOC, R));
    expect((await versionRow(R))!.kind).toBeNull();
    await post(
      "/receive-file",
      WHOLE_TOKEN,
      file(DOC, { releasedVersionId: R })
    );
    expect(await resolvedRelease(DOC)).toBeNull();

    const res = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: R,
      documentId: DOC,
      ...release(1),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "marked" });
    expect((await versionRow(R))!.kind).toBe("release");
    expect(await resolvedRelease(DOC)).toBe(R);
  });

  it("a release held here is frozen: sent again, nothing changes", async () => {
    const R = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(DOC, R, release(1))
    );
    const res = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: R,
      documentId: DOC,
      ...release(1, { label: "renamed" }),
    });
    expect(await res.json()).toMatchObject({ outcome: "already_release" });
    expect((await versionRow(R))!.label).toBe("approved");
  });

  it("a row not here yet is answered, not failed (it comes with its release later)", async () => {
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    const res = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: randomUUID(),
      documentId: DOC,
      ...release(1),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "version_not_here" });
  });

  it("a number another row holds here is not taken twice: the row stays a draft", async () => {
    const mine = randomUUID();
    const theirs = randomUUID();
    const sentReleased = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(DOC, mine, release(1))
    );
    await post("/receive-file-version", WHOLE_TOKEN, version(DOC, theirs));
    const res = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: theirs,
      documentId: DOC,
      ...release(1),
    });
    expect(await res.json()).toMatchObject({ outcome: "number_taken" });
    expect((await versionRow(theirs))!.kind).toBeNull();
    // On its first send too: the row lands, as a draft.
    const v = await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(DOC, sentReleased, release(1))
    );
    expect(v.status).toBe(200);
    expect((await versionRow(sentReleased))!.kind).toBeNull();
  });

  it("a half release is never applied", async () => {
    const R = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    const v = await post(
      "/receive-file-version",
      WHOLE_TOKEN,
      version(DOC, R, release(1, { releasedBy: null }))
    );
    expect(v.status).toBe(200);
    expect((await versionRow(R))!.kind).toBeNull();
    const res = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: R,
      documentId: DOC,
      ...release(1, { releasedAt: null }),
    });
    expect(res.status).toBe(400);
    expect((await versionRow(R))!.kind).toBeNull();
  });

  it("refuses a document out of the peer's scope, and another document's row", async () => {
    const inB = randomUUID();
    const rowB = randomUUID();
    await post("/receive-file", WHOLE_TOKEN, file(inB, { workspaceId: B }));
    await post("/receive-file-version", WHOLE_TOKEN, version(inB, rowB));
    const scoped = await post("/receive-file-release", SCOPED_TOKEN, {
      versionId: rowB,
      documentId: inB,
      ...release(1),
    });
    expect(scoped.status).toBe(403);

    await post("/receive-file", WHOLE_TOKEN, file(DOC));
    const foreign = await post("/receive-file-release", WHOLE_TOKEN, {
      versionId: rowB,
      documentId: DOC,
      ...release(1),
    });
    expect(foreign.status).toBe(403);
    expect((await versionRow(rowB))!.kind).toBeNull();
  });
});
