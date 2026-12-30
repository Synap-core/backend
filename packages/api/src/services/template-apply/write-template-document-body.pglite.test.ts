/**
 * A template's new body over a template document nobody changed OWES its fact
 * in the write's own transaction (`write-template-document-body.ts`, the
 * writer the reconcile reaches through `registerTemplateBodyWriter`), on
 * PGlite with the REAL event outbox (0502) and the REAL content door:
 *   - one `event_outbox` row of `document.update.completed`, on the document's
 *     subject, naming its space;
 *   - the new body is stored and the page's declared reads are set;
 *   - an owe that fails rolls the write back: the body stays, the reads stay,
 *     and nothing is owed;
 *   - a person's save in between (a stale `baseRevision`) is a conflict: the
 *     write and its fact roll back together.
 *
 * NEGATIVE CONTROLS: owe after the transaction (outside it) and the rollback
 * cases go red; drop the `oweEvent` and the one-row case goes red.
 *
 * Stubbed: storage (an in-memory blob map) and the delivery after commit (the
 * row stays owed, so it can be read).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
  blobs: new Map<string, string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
    delete: async (key: string) => {
      h.blobs.delete(key);
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  db,
  DocumentRevisionConflictError,
  writeTemplateDocumentBody,
} from "@synap/database";
import "./write-template-document-body.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = randomUUID();
const WS = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const owedOf = (documentId: string) =>
  q<{ id: string; type: string; workspace_id: string | null }>(
    `select id, type, workspace_id from event_outbox where subject_key = $1 order by created_at`,
    [`document:${documentId}`]
  );

const OLD = "<!doctype html><html><body><h1>Old</h1></body></html>";
const NEW = "<!doctype html><html><body><h1>New</h1></body></html>";
const READS = [{ op: "entities.list", params: { profileSlug: "invoice" } }];

async function seedPage(): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  const key = `${USER}/document/${id}.html`;
  h.blobs.set(key, OLD);
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,'Money','html','text/html',$2,$3,$4,1,1,0,'{"reads":[]}'::jsonb,now(),now())`,
    [id, WS, USER, key]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,1,$3,0,'user',$4,now())`,
    [randomUUID(), id, OLD, USER]
  );
  return { id, key };
}

const write = (id: string, baseRevision: number) =>
  writeTemplateDocumentBody({
    dbConn: db,
    documentId: id,
    baseRevision,
    userId: USER,
    doc: {
      slug: "money-home",
      title: "Money",
      type: "html",
      content: NEW,
      reads: READS,
    } as never,
  });

const readsOf = async (id: string) =>
  (
    await q<{ metadata: { reads?: unknown } }>(
      `select metadata from documents where id = $1`,
      [id]
    )
  )[0]!.metadata.reads;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    USER,
    "owner@x.test",
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
});

describe("a template's new body owes its fact in the write's transaction", () => {
  it("one owed document.update.completed in the page's space; the body and the reads are the template's", async () => {
    const doc = await seedPage();
    await write(doc.id, 1);
    const owed = await owedOf(doc.id);
    expect(owed.map((o) => o.type)).toEqual(["document.update.completed"]);
    expect(owed[0]!.workspace_id).toBe(WS);
    expect(h.blobs.get(doc.key)).toBe(NEW);
    expect(await readsOf(doc.id)).toEqual(READS);
  });

  it("a failed owe rolls the write back: the old body and reads stay, nothing is owed", async () => {
    const doc = await seedPage();
    h.failOwe = "document.update.completed";
    await expect(write(doc.id, 1)).rejects.toThrow();
    expect(h.blobs.get(doc.key)).toBe(OLD);
    expect(await readsOf(doc.id)).toEqual([]);
    expect(await owedOf(doc.id)).toEqual([]);
  });

  it("a person's save in between is a conflict: the write and its fact roll back together", async () => {
    const doc = await seedPage();
    await expect(write(doc.id, 7)).rejects.toBeInstanceOf(
      DocumentRevisionConflictError
    );
    expect(h.blobs.get(doc.key)).toBe(OLD);
    expect(await readsOf(doc.id)).toEqual([]);
    expect(await owedOf(doc.id)).toEqual([]);
  });
});
