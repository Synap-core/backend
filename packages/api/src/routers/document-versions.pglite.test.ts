/**
 * PROMOTE and LIST (versions plan b24e4f1a, Track 2 slice 3), and the release
 * guards on version deletes, through the REAL tRPC doors
 * (`documents.versions.promote` / `list`, `whiteboards.deleteVersion`), the
 * REAL core (`promoteDocumentVersion`), the REAL membership read, on PGlite
 * WITH migration 0533 applied (its CHECKs, the unique release-number index
 * and the trigger that freezes a release). Only the edit floor is a plain row
 * read (it has its own suites: documents.owner.pglite.test.ts), the event log
 * is captured and the blob store is a no-op.
 *
 * Rows rule out:
 *  - a promote that ADDS a row, or moves `current_version` /
 *    `content_revision` / `last_saved_version`, or changes the claim door's
 *    last row (ordered version desc, created_at desc), including when the
 *    promoted row is the last one;
 *  - two concurrent promotes getting the same number;
 *  - a second promote of a release renumbering it, re-emitting, or (with
 *    another label) renaming it; a rollback that does not move the pointer;
 *  - another document's version promoted; an agent, a space editor, or a
 *    stranger to a pod-wide document promoting; an inline `yjs:` row
 *    released;
 *  - a list that drops releases behind drafts, repeats or loses a row across
 *    pages, or mislabels the current release;
 *  - `whiteboards.deleteVersion` deleting a release or leaking the trigger's
 *    raw check_violation; a draft-only delete (`documentVersionIsDraft`)
 *    touching a release.
 *
 * Negative control (negctl branch): drop the release check AND the
 * `documentVersionIsDraft()` predicate in `whiteboards.deleteVersion`, and
 * the predicate in the draft-only delete: the guard cases go red (the trigger's
 * check_violation surfaces instead of BAD_REQUEST).
 *
 * Cannot see: real Postgres row locks (PGlite runs one connection, so the
 * concurrent promotes serialize there whatever the code does: the `FOR
 * UPDATE` on the document row is what serializes them on Postgres, and the
 * unique index is the backstop, pinned in migrations-0533.pglite.test.ts).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  events: [] as Array<Record<string, unknown>>,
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
  storage: { delete: async () => undefined },
}));
// A release OWES its fact in its transaction (durable events E-gamma): each
// owed fact is recorded here, nothing is written or delivered (the owe in
// the transaction and its rollback are `documents.doors-owe-facts`').
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { stubOwedFacts } = await import("../__tests__/owed-facts.js");
  const stub = stubOwedFacts();
  return {
    ...actual,
    ...stub,
    oweEvent: async (tx: unknown, fact: Record<string, unknown>) => {
      const owed = await stub.oweEvent(tx, fact);
      h.events.push(fact);
      return owed;
    },
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
// The edit floor has its own suites; here it is the row, or NOT_FOUND.
vi.mock("../utils/document-edit-access.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const loadRow = async (_userId: string, id: string) => {
    const { documents, documentReadColumns, eq } =
      await import("@synap/database");
    const { TRPCError } = await import("@trpc/server");
    const db = h.db as {
      select: (c: unknown) => {
        from: (t: unknown) => { where: (w: unknown) => Promise<unknown[]> };
      };
    };
    const [row] = await db
      .select(documentReadColumns)
      .from(documents)
      .where(eq(documents.id, id));
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    return row;
  };
  return {
    ...actual,
    loadReadableDocument: vi.fn(loadRow),
    loadEditableDocument: vi.fn(loadRow),
  };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  documentVersionIsDraft,
  documentVersions,
  and,
  eq,
} from "@synap/database";
import { documentsRouter } from "./documents.js";
import { whiteboardsRouter } from "./whiteboards.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0533 = readFileSync(
  resolve(HERE, "../../../database/migrations/0533_document_releases.sql"),
  "utf8"
);

const OWNER = randomUUID(); // owner of SPACE; owns POD_DOC
const EDITOR = randomUUID(); // editor of SPACE
const STRANGER = randomUUID(); // no role anywhere
const AGENT = randomUUID();
const SPACE = randomUUID();

const DOC = randomUUID(); // in SPACE: drafts V1..V3 (V3 the last), its versions
const OTHER = randomUUID(); // in SPACE: V_OTHER
const POD_DOC = randomUUID(); // pod-wide, owned by OWNER
const BOARD_DOC = randomUUID(); // a whiteboard's document
const BOARD_VIEW = randomUUID();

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

async function insertDoc(
  id: string,
  workspaceId: string | null,
  type = "markdown"
) {
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, current_version,
       last_saved_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,$2,$3,'Doc',$4,3,3,7,0,'{}'::jsonb,
             '2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`,
    [id, OWNER, workspaceId, type]
  );
}
async function insertVersion(
  id: string,
  documentId: string,
  version: number,
  minute: number,
  opts: { content?: string; author?: string } = {}
) {
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,$3,$4,0,$5,$6,$7)`,
    [
      id,
      documentId,
      version,
      opts.content ?? `v${version}`,
      opts.author ?? "user",
      opts.author === "ai" ? AGENT : OWNER,
      new Date(Date.UTC(2026, 11, 1, 10, minute)),
    ]
  );
}

const caller = (userId: string, extra: Record<string, unknown> = {}) =>
  documentsRouter.createCaller({
    userId,
    authenticated: true,
    workspaceId: null,
    ...extra,
  } as never);
const boards = (userId: string) =>
  whiteboardsRouter.createCaller({
    userId,
    authenticated: true,
    workspaceId: null,
  } as never);

async function docState(id: string) {
  const { rows } = await q<{
    current_version: number;
    last_saved_version: number;
    content_revision: number;
    released_version_id: string | null;
  }>(
    `select current_version, last_saved_version, content_revision, released_version_id
       from documents where id = $1`,
    [id]
  );
  return rows[0]!;
}
/** The claim door's last row (claim-document-revision.ts ordering). */
async function lastRow(id: string) {
  const { rows } = await q<{ id: string }>(
    `select id from document_versions where document_id = $1
      order by version desc, created_at desc limit 1`,
    [id]
  );
  return rows[0]!.id;
}
async function count(id: string) {
  const { rows } = await q<{ n: number }>(
    `select count(*)::int as n from document_versions where document_id = $1`,
    [id]
  );
  return rows[0]!.n;
}
async function sqlState(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.code ?? err.cause?.code ?? `no-code: ${String(e)}`;
  }
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One table per name: the schema exports some tables under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // The real constraints, index and triggers of 0533 (its columns already exist).
  await h.client!.exec(MIGRATION_0533);
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$2,'Space')`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, joined_at)
     values (gen_random_uuid(),$1,$2,'owner',now()), (gen_random_uuid(),$1,$3,'editor',now())`,
    [SPACE, OWNER, EDITOR]
  );
}, 120_000);

let V: Record<"v1" | "v2" | "v3" | "yjs" | "other" | "pod", string>;
beforeEach(async () => {
  h.events = [];
  // Every row is fresh per test; deleting the documents cascades nothing here
  // (no FK), so versions go first, which the trigger refuses for releases:
  // drop it for the reset, then put it back.
  await h.client!.exec(
    `drop trigger if exists "document_versions_release_is_permanent" on "document_versions";
     delete from document_versions; delete from documents; delete from views;`
  );
  await h.client!.exec(MIGRATION_0533);
  V = {
    v1: randomUUID(),
    v2: randomUUID(),
    v3: randomUUID(),
    yjs: randomUUID(),
    other: randomUUID(),
    pod: randomUUID(),
  };
  await insertDoc(DOC, SPACE);
  await insertVersion(V.v1, DOC, 1, 1);
  await insertVersion(V.v2, DOC, 2, 2, { author: "ai" });
  await insertVersion(V.v3, DOC, 3, 3);
  await insertVersion(V.yjs, DOC, 2, 4, { content: "yjs:AAECAw==" });
  await insertDoc(OTHER, SPACE);
  await insertVersion(V.other, OTHER, 1, 1);
  await insertDoc(POD_DOC, null);
  await insertVersion(V.pod, POD_DOC, 1, 1);
});

describe("documents.versions.promote — marks a row, adds none", () => {
  it("an old draft becomes release 1; no row, no content move, the claim door's last row unchanged", async () => {
    const before = await docState(DOC);
    const last = await lastRow(DOC);
    const n = await count(DOC);

    const out = await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
      label: "  approved  ",
    });

    expect(out).toMatchObject({
      versionId: V.v1,
      releaseNumber: 1,
      label: "approved",
      releasedBy: OWNER,
      releasedVersionId: V.v1,
      newRelease: true,
      pointerMoved: true,
    });
    expect(await count(DOC)).toBe(n);
    expect(await lastRow(DOC)).toBe(last);
    const after = await docState(DOC);
    expect(after).toEqual({ ...before, released_version_id: V.v1 });
    const { rows } = await q(
      `select kind, release_number, label, released_by from document_versions where id = $1`,
      [V.v1]
    );
    expect(rows[0]).toEqual({
      kind: "release",
      release_number: 1,
      label: "approved",
      released_by: OWNER,
    });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      subjectType: "document",
      action: "release",
      subjectId: DOC,
      userId: OWNER,
      workspaceId: SPACE,
      data: { versionId: V.v1, releaseNumber: 1, newRelease: true },
    });
  });

  it("releasing the LAST row keeps it the last row and moves no counter", async () => {
    const before = await docState(DOC);
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v3 });
    expect(await lastRow(DOC)).toBe(V.v3);
    expect(await count(DOC)).toBe(4);
    expect(await docState(DOC)).toEqual({
      ...before,
      released_version_id: V.v3,
    });
  });

  it("two concurrent promotes get distinct numbers (1 and 2)", async () => {
    const [a, b] = await Promise.all([
      caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v1 }),
      caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v2 }),
    ]);
    expect([a.releaseNumber, b.releaseNumber].sort()).toEqual([1, 2]);
  });

  it("is idempotent: the same release again changes nothing and emits nothing", async () => {
    const first = await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
      label: "approved",
    });
    h.events = [];
    const again = await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
      label: "approved",
    });
    expect(again).toMatchObject({
      releaseNumber: first.releaseNumber,
      newRelease: false,
      pointerMoved: false,
    });
    expect(again.releasedAt).toEqual(first.releasedAt);
    expect(h.events).toHaveLength(0);
  });

  it("an older release promoted again is a rollback: the pointer moves back, nothing is renumbered", async () => {
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v1 });
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v2 });
    h.events = [];
    const back = await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
    });
    expect(back).toMatchObject({
      releaseNumber: 1,
      newRelease: false,
      pointerMoved: true,
    });
    expect((await docState(DOC)).released_version_id).toBe(V.v1);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({ data: { newRelease: false } });
  });

  it("a release cannot be renamed by promoting it with another label", async () => {
    await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
      label: "approved",
    });
    await expect(
      caller(OWNER).versions.promote({
        documentId: DOC,
        versionId: V.v1,
        label: "final",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("another document's version is not found, and nothing moves", async () => {
    await expect(
      caller(OWNER).versions.promote({ documentId: DOC, versionId: V.other })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await docState(DOC)).released_version_id).toBeNull();
    const { rows } = await q(
      `select kind from document_versions where id = $1`,
      [V.other]
    );
    expect(rows[0]).toEqual({ kind: null });
  });

  it("an agent is refused at the door", async () => {
    await expect(
      caller(OWNER, { agentUserId: AGENT }).versions.promote({
        documentId: DOC,
        versionId: V.v1,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await docState(DOC)).released_version_id).toBeNull();
    expect(h.events).toHaveLength(0);
  });

  it("a space editor is refused: only an owner or admin of the space releases", async () => {
    await expect(
      caller(EDITOR).versions.promote({ documentId: DOC, versionId: V.v1 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await docState(DOC)).released_version_id).toBeNull();
  });

  it("a pod-wide document: its owner releases, a stranger is refused", async () => {
    await expect(
      caller(STRANGER).versions.promote({
        documentId: POD_DOC,
        versionId: V.pod,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const out = await caller(OWNER).versions.promote({
      documentId: POD_DOC,
      versionId: V.pod,
    });
    expect(out.releaseNumber).toBe(1);
  });

  it("an inline realtime (yjs:) row cannot be released", async () => {
    await expect(
      caller(OWNER).versions.promote({ documentId: DOC, versionId: V.yjs })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("documents.versions.list — every row, releases never dropped", () => {
  it("lists newest first with kind, release fields, author kind; pages by cursor with no gap or repeat", async () => {
    await caller(OWNER).versions.promote({
      documentId: DOC,
      versionId: V.v1,
      label: "approved",
    });
    const p1 = await caller(OWNER).versions.list({ documentId: DOC, limit: 2 });
    expect(p1.versions.map((v) => v.id)).toEqual([V.yjs, V.v3]);
    expect(p1.nextCursor).toBe(V.v3);
    const p2 = await caller(OWNER).versions.list({
      documentId: DOC,
      limit: 2,
      cursor: p1.nextCursor,
    });
    expect(p2.versions.map((v) => v.id)).toEqual([V.v2, V.v1]);
    expect(p2.nextCursor).toBeNull();
    expect(p2.versions[0]).toMatchObject({
      kind: "draft",
      releaseNumber: null,
      authorKind: "ai",
      authorId: AGENT,
      isCurrentRelease: false,
    });
    expect(p2.versions[1]).toMatchObject({
      kind: "release",
      releaseNumber: 1,
      label: "approved",
      releasedBy: OWNER,
      isCurrentRelease: true,
      authorKind: "user",
    });
    expect(p1.currentReleaseId).toBe(V.v1);
    expect(p1.versions[0]).not.toHaveProperty("content");
    expect(p1).not.toHaveProperty("revision");
  });

  it("kind 'release' returns the releases even behind more drafts than the limit", async () => {
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v1 });
    const out = await caller(OWNER).versions.list({
      documentId: DOC,
      kind: "release",
      limit: 1,
    });
    expect(out.versions.map((v) => v.id)).toEqual([V.v1]);
    expect(out.nextCursor).toBeNull();
  });

  it("an author who set no name reads Member to another reader, never their address", async () => {
    await h.client!.query(`delete from users where id = $1`, [OWNER]);
    await h.client!.query(
      `insert into users (id, email, user_type) values ($1, 'owner@example.test', 'human')`,
      [OWNER]
    );
    const page = await caller(EDITOR).versions.list({ documentId: DOC });
    expect(page.versions.find((v) => v.authorId === OWNER)?.authorName).toBe(
      "Member"
    );
    await h.client!.query(`delete from users where id = $1`, [OWNER]);
    expect(JSON.stringify(page)).not.toContain("@example.test");
  });

  it("canRelease follows the promote door's own rule: an owner yes, an editor no", async () => {
    const owner = await caller(OWNER).versions.list({ documentId: DOC });
    const editor = await caller(EDITOR).versions.list({ documentId: DOC });
    expect(owner.canRelease).toBe(true);
    expect(editor.canRelease).toBe(false);
  });

  it("a cursor of another document matches nothing", async () => {
    const out = await caller(OWNER).versions.list({
      documentId: DOC,
      cursor: V.other,
    });
    expect(out.versions).toEqual([]);
  });
});

describe("release guards on version deletes", () => {
  beforeEach(async () => {
    await insertDoc(BOARD_DOC, null, "whiteboard");
    await q(
      `insert into views (id, type, name, user_id, document_id, config, metadata)
       values ($1,'whiteboard','Board',$2,$3,'{}'::jsonb,'{}'::jsonb)`,
      [BOARD_VIEW, OWNER, BOARD_DOC]
    );
  });

  it("whiteboards.deleteVersion refuses a release with BAD_REQUEST and keeps it", async () => {
    const r = randomUUID();
    await insertVersion(r, BOARD_DOC, 1, 1);
    await insertVersion(randomUUID(), BOARD_DOC, 2, 2);
    await caller(OWNER).versions.promote({
      documentId: BOARD_DOC,
      versionId: r,
    });
    await expect(
      boards(OWNER).deleteVersion({ viewId: BOARD_VIEW, versionId: r })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await count(BOARD_DOC)).toBe(2);
  });

  it("whiteboards.deleteVersion still deletes a draft", async () => {
    const d = randomUUID();
    await insertVersion(randomUUID(), BOARD_DOC, 1, 1);
    await insertVersion(d, BOARD_DOC, 2, 2);
    await expect(
      boards(OWNER).deleteVersion({ viewId: BOARD_VIEW, versionId: d })
    ).resolves.toEqual({ success: true });
    expect(await count(BOARD_DOC)).toBe(1);
  });

  it("a draft-only delete of a document's versions skips its release without an error", async () => {
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v1 });
    const db = h.db as {
      delete: (t: unknown) => { where: (w: unknown) => Promise<unknown> };
    };
    expect(
      await sqlState(
        db
          .delete(documentVersions)
          .where(
            and(eq(documentVersions.documentId, DOC), documentVersionIsDraft())
          )
      )
    ).toBeNull();
    const { rows } = await q(
      `select id from document_versions where document_id = $1`,
      [DOC]
    );
    expect(rows).toEqual([{ id: V.v1 }]);
  });

  it("(control) the trigger is live here: an unfiltered delete of a release raises check_violation", async () => {
    await caller(OWNER).versions.promote({ documentId: DOC, versionId: V.v1 });
    expect(
      await sqlState(q(`delete from document_versions where id = $1`, [V.v1]))
    ).toBe("23514");
  });
});
