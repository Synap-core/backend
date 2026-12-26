/**
 * A project GUEST (share-by-email: `project_members.role = 'guest'` + a
 * `visible_to` edge) reads RELEASED versions only, through the real read floor
 * (`loadReadableDocument` → `scopedDb`), the real `readDocumentAt` and the real
 * `listDocumentVersions`, on PGlite. Only the blob store is in memory.
 *
 * Principals: OWNER (workspace owner), GUEST (guest seat on P only), VIEWER
 * (non-guest project role on P: keeps today's full read), GUESTMEMBER (guest on
 * P AND a workspace member: another way in, full read).
 * Documents: DOC (draft v1, release 1, release 2 = pointer, a LATER draft and an
 * UNPOINTED release 3), BARE (exposed, never released).
 *
 * Negative control (NEG_REF): make `isReleasedOnlyReader` return false always;
 * every "guest" case below goes red.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  blobs: new Map<string, string>(),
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
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    downloadBuffer: async (key: string) => {
      const text = h.blobs.get(key);
      if (text === undefined) throw new Error(`no blob ${key}`);
      return Buffer.from(text, "utf-8");
    },
  },
}));

vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../middleware/api-key-auth.js")>();
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { readDocumentAt } from "../document-patch/read-document-at.js";
import { listDocumentVersions } from "./list-versions.js";
import { documentsRouter } from "../../routers/documents.js";
import { resolveDocumentRoomAccess } from "../../utils/document-edit-access.js";

const as = (userId: string) =>
  documentsRouter.createCaller({
    userId,
    authenticated: true,
    workspaceId: null,
  } as never);

const OWNER = randomUUID();
const GUEST = randomUUID();
const VIEWER = randomUUID();
const GUESTMEMBER = randomUUID();
const W = randomUUID();
const P = randomUUID();

const DOC = randomUUID();
const BARE = randomUUID();
const E_DOC = randomUUID();
const E_BARE = randomUUID();

const V_DRAFT1 = randomUUID();
const V_R1 = randomUUID();
const V_R2 = randomUUID();
const V_DRAFT2 = randomUUID(); // after the pointer
const V_R3 = randomUUID(); // a release the pointer does not (yet) name
const V_BARE_DRAFT = randomUUID();

const LATEST = "# Plan\n\nWORKING DRAFT, not released.\n";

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
    return `"${c.name}" ${type}${pk}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function version(
  id: string,
  documentId: string,
  v: number,
  text: string,
  release?: number
) {
  h.blobs.set(`versions/${id}`, text);
  await q(
    `insert into document_versions (id, document_id, version, content, storage_key, mime_type,
       size, author, author_id, kind, release_number, released_by, released_at, created_at)
     values ($1,$2,$3,'x',$4,'text/markdown',0,'user',$5,$6,$7,$8,$9,now() + $3::int * interval '1 second')`,
    [
      id,
      documentId,
      v,
      `versions/${id}`,
      OWNER,
      release ? "release" : "draft",
      release ?? null,
      release ? OWNER : null,
      release ? new Date("2026-12-01T00:00:00Z") : null,
    ]
  );
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (
      (err as { cause?: { reasonCode?: string } }).cause?.reasonCode ??
      (err as { code?: string }).code ??
      String(err)
    );
  }
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One table per name: a table can be exported under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  for (const u of [OWNER, GUEST, VIEWER, GUESTMEMBER]) {
    await q(`insert into users (id, email) values ($1,$2)`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'viewer')`,
    [randomUUID(), W, OWNER, randomUUID(), GUESTMEMBER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values
       ($1,$2,$3,'guest'),($4,$2,$5,'viewer'),($6,$2,$7,'guest')`,
    [randomUUID(), P, GUEST, randomUUID(), VIEWER, randomUUID(), GUESTMEMBER]
  );

  h.blobs.set(`docs/${DOC}`, LATEST);
  h.blobs.set(`docs/${BARE}`, LATEST);
  for (const [id, pointer] of [
    [DOC, V_R2],
    [BARE, null],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type,
         current_version, last_saved_version, content_revision, metadata, released_version_id,
         size, created_at, updated_at)
       values ($1,$2,$3,'Doc','markdown',$4,'text/markdown',9,9,9,'{}'::jsonb,$5,0,now(),now())`,
      [id, OWNER, W, `docs/${id}`, pointer]
    );
  }
  for (const [e, d] of [
    [E_DOC, DOC],
    [E_BARE, BARE],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,$3,'e',$4)`,
      [e, OWNER, W, d]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,$4,$5,'visible_to')`,
      [randomUUID(), OWNER, W, e, P]
    );
  }
  await version(V_DRAFT1, DOC, 1, "draft one");
  await version(V_R1, DOC, 3, "release one", 1);
  await version(V_R2, DOC, 5, "release two", 2);
  await version(V_DRAFT2, DOC, 6, "draft after release two");
  await version(V_R3, DOC, 7, "release three, unpointed", 3);
  await version(V_BARE_DRAFT, BARE, 1, "bare draft");
}, 120_000);

const ids = async (userId: string, documentId = DOC) =>
  (await listDocumentVersions({ userId, documentId })).versions.map(
    (v) => v.id
  );

describe("a guest reads RELEASED versions only", () => {
  it("non-vacuity: the guest really reaches DOC (a release reads)", async () => {
    const r = await readDocumentAt(GUEST, DOC, V_R1);
    expect(r.content).toBe("release one");
  });

  it("`latest` and `released` both read the CURRENT RELEASE, never the draft body", async () => {
    for (const at of [undefined, "latest", "released"]) {
      const r = await readDocumentAt(GUEST, DOC, at);
      expect(r.content).toBe("release two");
      expect(r.content).not.toContain("WORKING DRAFT");
    }
  });

  it("a draft version id, a later draft and an unpointed release answer as a missing version", async () => {
    for (const v of [V_DRAFT1, V_DRAFT2, V_R3]) {
      expect(await code(readDocumentAt(GUEST, DOC, v))).toBe(
        "VERSION_NOT_FOUND"
      );
    }
    expect(await code(readDocumentAt(GUEST, DOC, "3"))).toBe(
      "VERSION_NOT_FOUND"
    );
  });

  it("the current and earlier releases read", async () => {
    expect((await readDocumentAt(GUEST, DOC, V_R2)).content).toBe(
      "release two"
    );
    expect((await readDocumentAt(GUEST, DOC, "1")).content).toBe("release one");
  });

  it("the list holds the releases at or before the current one, no draft", async () => {
    expect(new Set(await ids(GUEST))).toEqual(new Set([V_R1, V_R2]));
    expect(
      new Set(
        (
          await listDocumentVersions({
            userId: GUEST,
            documentId: DOC,
            kind: "all",
          })
        ).versions.map((v) => v.id)
      )
    ).toEqual(new Set([V_R1, V_R2]));
  });

  it("a shared document with no release reads as NO_RELEASE and lists nothing", async () => {
    expect(await code(readDocumentAt(GUEST, BARE, "latest"))).toBe(
      "NO_RELEASE"
    );
    expect(await code(readDocumentAt(GUEST, BARE, V_BARE_DRAFT))).toBe(
      "VERSION_NOT_FOUND"
    );
    expect(await ids(GUEST, BARE)).toEqual([]);
  });
});

describe("everyone else keeps today's read", () => {
  it("the owner reads the working body, a draft, and the whole list", async () => {
    expect((await readDocumentAt(OWNER, DOC, "latest")).content).toBe(LATEST);
    expect((await readDocumentAt(OWNER, DOC, V_DRAFT1)).content).toBe(
      "draft one"
    );
    expect(new Set(await ids(OWNER))).toEqual(
      new Set([V_DRAFT1, V_R1, V_R2, V_DRAFT2, V_R3])
    );
  });

  it("a non-guest project role reads the working body and every version", async () => {
    expect((await readDocumentAt(VIEWER, DOC, "latest")).content).toBe(LATEST);
    expect((await readDocumentAt(VIEWER, DOC, V_DRAFT2)).content).toBe(
      "draft after release two"
    );
    expect((await ids(VIEWER)).length).toBe(5);
  });

  it("a guest who is ALSO a workspace member keeps the full read", async () => {
    expect((await readDocumentAt(GUESTMEMBER, DOC, "latest")).content).toBe(
      LATEST
    );
    expect((await ids(GUESTMEMBER)).length).toBe(5);
  });
});

describe("the sibling doors close the same hole", () => {
  it("documents.get serves a guest the RELEASED body, never the working draft", async () => {
    const g = await as(GUEST).get({ documentId: DOC });
    expect(g.content).toBe("release two");
    expect(g.content).not.toContain("WORKING DRAFT");
    expect((await as(OWNER).get({ documentId: DOC })).content).toBe(LATEST);
    expect((await as(VIEWER).get({ documentId: DOC })).content).toBe(LATEST);
  });

  it("documents.get on a never-released document is NO_RELEASE for a guest", async () => {
    expect(await code(as(GUEST).get({ documentId: BARE }))).toBe("NO_RELEASE");
    expect((await as(OWNER).get({ documentId: BARE })).content).toBe(LATEST);
  });

  it("documents.listVersions lists a guest the releases up to the current one only", async () => {
    const ofGuest = await as(GUEST).listVersions({ documentId: DOC });
    expect(new Set(ofGuest.versions.map((v) => v.id))).toEqual(
      new Set([V_R1, V_R2])
    );
    expect(
      (await as(GUEST).listVersions({ documentId: BARE })).versions
    ).toEqual([]);
    expect(
      (await as(OWNER).listVersions({ documentId: DOC })).versions.length
    ).toBe(5);
  });

  it("documents.getVersionPreview serves a guest a release, and a draft or later release as missing", async () => {
    expect(
      (await as(GUEST).getVersionPreview({ versionId: V_R1 })).content
    ).toBe("release one");
    for (const v of [V_DRAFT1, V_DRAFT2, V_R3]) {
      expect(await code(as(GUEST).getVersionPreview({ versionId: v }))).toBe(
        "VERSION_NOT_FOUND"
      );
    }
    expect(
      (await as(OWNER).getVersionPreview({ versionId: V_DRAFT1 })).content
    ).toBe("draft one");
  });

  it("the live room admits a guest to nothing, and everyone else as before", async () => {
    expect(await resolveDocumentRoomAccess(GUEST, DOC)).toBe("none");
    expect(await resolveDocumentRoomAccess(OWNER, DOC)).toBe("edit");
    expect(await resolveDocumentRoomAccess(VIEWER, DOC)).toBe("read");
    expect(await resolveDocumentRoomAccess(GUESTMEMBER, DOC)).toBe("read");
  });
});
