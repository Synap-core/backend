/**
 * THE BASE TEXT OF OLDER PAGES, recorded once (`base-text-backfill.ts`), on
 * PGlite with every @synap/database table. Pages are made through the REAL
 * door (`documents.makePage`), then aged: their `madeFrom.bases` is taken
 * off, and the rows their make cut in the document's history are deleted when
 * the case is a document whose text was never kept.
 *
 *   - a document still at the page's revision: its text is kept (one new row
 *     in its history) and named; the page itself is not touched;
 *   - a document that moved on, a version of which is the text: that version
 *     is named, for a page made once, made again (its latest make), and
 *     changed by hand since (the page as it was made is read from its history);
 *   - a page that shows its writer and a date, made on another day than the
 *     versions: the same words match;
 *   - no version matches, or two different texts draw the same page: nothing
 *     is recorded;
 *   - a maker who may not edit the document: no row is added to its history,
 *     and a version already there may still be named;
 *   - a second run changes nothing; a page that failed is retried.
 *
 * NEGATIVE CONTROLS (each goes red on its own):
 *   - drop the `canEditDocument` check: the reader case adds a row;
 *   - take the first match instead of requiring one: the two-texts case records;
 *   - drop the words comparison: the writer-and-date case records nothing;
 *   - drop the completed marker's early return: the second run scans again;
 *   - take the writer's name out of the words everywhere, not only in the
 *     byline: the "name in the text" case finds two matches and records nothing;
 *   - drop the lease: the "another instance holds it" case works the pages;
 *   - accept a words match under the cap: the capped case records a base;
 *   - go back to taking dates and the name out of the words everywhere: the
 *     date and name cases record the wrong version.
 *
 * Stubbed: storage (in-memory blobs), the audit log, the read-only guard, the
 * delivery after commit (the fact stays owed).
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
  blobs: new Map<string, string>(),
  /** Blobs that cannot be read (storage down). */
  unreadable: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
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
    downloadBuffer: async (key: string) => {
      if (h.unreadable.has(key)) throw new Error("storage unavailable");
      return Buffer.from(h.blobs.get(key) ?? "", "utf-8");
    },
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
    ...captureOwedFacts(actual, () => undefined, { failType: () => null }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { documentsRouter } from "../../routers/documents.js";
import {
  OLDER_PAGES_BASE_TEXT_MAX_ATTEMPTS,
  OLDER_PAGES_BASE_TEXT_SETTINGS_KEY,
  recordOlderPagesBaseText,
} from "./base-text-backfill.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = randomUUID();
const WS = randomUUID();
const OWNER_NAME = "Ada Lovelace";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = (extra: Record<string, unknown> = {}) =>
  documentsRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: WS,
    ...extra,
  } as never);

const BLANK = { type: "page", template: "blank" } as const;
const SLIDES = { type: "slides", template: "blank" } as const;
const run = () => recordOlderPagesBaseText({ pauseMs: 0 });

async function seedDocument(opts: {
  body: string;
  inSpace?: boolean;
}): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  const key = `${USER}/document/${id}.md`;
  h.blobs.set(key, opts.body);
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,'Plan','markdown','text/markdown',$2,$3,$4,1,1,0,'{}'::jsonb,now(),now())`,
    [id, opts.inSpace === false ? null : WS, USER, key]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,1,'seed',0,'user',$3,now())`,
    [randomUUID(), id, USER]
  );
  return { id, key };
}

/** The source moves on: its body and revision, as a person's edit would. */
async function editSource(doc: { id: string; key: string }, body: string) {
  h.blobs.set(doc.key, body);
  await q(
    `update documents set content_revision = content_revision + 1 where id = $1`,
    [doc.id]
  );
}

type Version = {
  id: string;
  version: number;
  storage_key: string | null;
  message: string | null;
};
const versionsOf = (id: string) =>
  q<Version>(
    `select id, version, storage_key, message from document_versions where document_id = $1 order by version`,
    [id]
  );
const textOf = async (docId: string, versionId: string) =>
  h.blobs.get(
    (await versionsOf(docId)).find((v) => v.id === versionId)!.storage_key!
  );

type PageRow = {
  id: string;
  content_revision: number;
  current_version: number;
  updated_at: Date;
  storage_key: string;
  metadata: { madeFrom: { bases?: Base[] } };
};
type Base = { page: number; document: string | null };
const pageRow = async (id: string) =>
  (
    await q<PageRow>(
      `select id, content_revision, current_version, updated_at, storage_key, metadata from documents where id = $1`,
      [id]
    )
  )[0]!;
const basesOf = async (pageId: string) =>
  (await pageRow(pageId)).metadata.madeFrom.bases ?? [];
/** Everything about a page the pass must leave alone. */
const pageAsItStands = async (pageId: string) => {
  const p = await pageRow(pageId);
  return {
    revision: p.content_revision,
    version: p.current_version,
    updatedAt: p.updated_at,
    body: h.blobs.get(p.storage_key),
    versions: await versionsOf(pageId),
  };
};

/** A page made before `bases` existed. */
async function older(pageId: string) {
  await q(
    `update documents set metadata = metadata #- '{madeFrom,bases}' where id = $1`,
    [pageId]
  );
}
/** ...whose document's text was not kept either. */
const unkept = (docId: string) =>
  q(
    `delete from document_versions where document_id = $1 and message like 'Before %'`,
    [docId]
  );

const markerOf = async () =>
  (
    await q<{ m: Record<string, unknown> | null }>(
      `select settings->'${OLDER_PAGES_BASE_TEXT_SETTINGS_KEY}' as m from pod_settings limit 1`
    )
  )[0]?.m ?? null;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(
    `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
    [USER, "owner@x.test", OWNER_NAME]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, USER]
  );
}, 120_000);

beforeEach(async () => {
  h.unreadable.clear();
  await q(`delete from documents where type = 'html'`);
  await q(`delete from pod_settings`);
});

describe("recordOlderPagesBaseText", () => {
  it.each([
    [BLANK, "Before a page was made"],
    [SLIDES, "Before slides were made"],
  ] as const)(
    "a document still at the page's revision: its text is kept and named, the page is not touched (%j)",
    async (recipe, said) => {
      const src = await seedDocument({ body: "seed" });
      await editSource(src, "# Plan\n\nv2\n");
      const { pageId } = await caller().makePage({
        documentId: src.id,
        ...recipe,
      });
      await older(pageId);
      await unkept(src.id);
      const before = await versionsOf(src.id);
      const page = await pageAsItStands(pageId);

      const r = await run();

      expect(r).toMatchObject({
        status: "completed",
        matched: 1,
        unmatched: 0,
        skipped: 0,
        failed: 0,
      });
      const after = await versionsOf(src.id);
      expect(after).toHaveLength(before.length + 1);
      expect(after.at(-1)!.message).toBe(said);
      expect(await basesOf(pageId)).toEqual([
        {
          page: 1,
          document: after.at(-1)!.id,
          recipe: expect.objectContaining(recipe),
        },
      ]);
      expect(await textOf(src.id, after.at(-1)!.id)).toBe("# Plan\n\nv2\n");
      expect(await pageAsItStands(pageId)).toEqual(page);
    }
  );

  it("a second run changes nothing, and a finished pod is not read again", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await unkept(src.id);
    expect(await run()).toMatchObject({ status: "completed", matched: 1 });
    const versions = await versionsOf(src.id);
    const bases = await basesOf(pageId);
    expect(await markerOf()).toMatchObject({ completedAt: expect.any(String) });

    // Another old page: the completed marker ends the pass, it is not read.
    const other = await caller().makePage({ documentId: src.id, ...SLIDES });
    await older(other.pageId);
    expect(await run()).toMatchObject({ status: "already-complete" });
    expect(await basesOf(other.pageId)).toEqual([]);

    // Marker gone: the page that has its base is not selected again, and the
    // text already kept is named by the other, not kept a second time.
    await q(`delete from pod_settings`);
    expect(await run()).toMatchObject({ status: "completed", matched: 1 });
    expect(await versionsOf(src.id)).toEqual(versions);
    expect(await basesOf(pageId)).toEqual(bases);
    expect(await basesOf(other.pageId)).toMatchObject([
      { document: bases[0]!.document },
    ]);
  });

  it("a document that moved on: the version that is its text is named, and none is added", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    const [kept] = await basesOf(pageId);
    await older(pageId);
    await editSource(src, "# Plan\n\nv3\n");
    const before = await versionsOf(src.id);
    const page = await pageAsItStands(pageId);

    expect(await run()).toMatchObject({ matched: 1, unmatched: 0 });

    expect(await basesOf(pageId)).toMatchObject([
      { page: 1, document: kept!.document },
    ]);
    expect(await textOf(src.id, kept!.document!)).toBe("# Plan\n\nv2\n");
    expect(await versionsOf(src.id)).toEqual(before);
    expect(await pageAsItStands(pageId)).toEqual(page);
  });

  it("a page made again: only its latest make is tried", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await editSource(src, "# Plan\n\nv3\n");
    await caller().makePage({ documentId: src.id, ...BLANK });
    const latest = (await basesOf(pageId)).at(-1)!;
    const page = await pageRow(pageId);
    await older(pageId);
    await editSource(src, "# Plan\n\nv4\n");

    expect(await run()).toMatchObject({ matched: 1 });

    expect(await basesOf(pageId)).toMatchObject([
      { page: page.current_version, document: latest.document },
    ]);
    expect(await textOf(src.id, latest.document!)).toBe("# Plan\n\nv3\n");
  });

  it("a page changed by hand since: the page as it was made is read from its history", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    const [kept] = await basesOf(pageId);
    await older(pageId);
    // A hand edit: the body is another and the revision moved.
    const page = await pageRow(pageId);
    h.blobs.set(page.storage_key, "<!doctype html><p>by hand</p>");
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [pageId]
    );
    await editSource(src, "# Plan\n\nv3\n");

    expect(await run()).toMatchObject({ matched: 1 });

    expect(await basesOf(pageId)).toMatchObject([
      { page: 1, document: kept!.document },
    ]);
  });

  it("a page that shows its writer and a date, made on another day: the same words match", async () => {
    const src = await seedDocument({ body: "seed" });
    await q(
      `update documents set updated_at = '2020-01-05T10:00:00Z' where id = $1`,
      [src.id]
    );
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
      settings: { cover: "byline" },
    });
    const body = h.blobs.get((await pageRow(pageId)).storage_key)!;
    expect(body).toContain(OWNER_NAME);
    expect(body).toContain("Jan 2020");
    const [kept] = await basesOf(pageId);
    await older(pageId);
    await editSource(src, "# Plan\n\nv3\n");

    expect(await run()).toMatchObject({ matched: 1, unmatched: 0 });

    expect(await basesOf(pageId)).toMatchObject([{ document: kept!.document }]);
  });

  it("no version is the text: nothing is recorded", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await unkept(src.id);
    await editSource(src, "# Plan\n\nv3\n");
    const before = await versionsOf(src.id);
    const page = await pageAsItStands(pageId);

    expect(await run()).toMatchObject({
      status: "completed",
      matched: 0,
      unmatched: 1,
    });

    expect(await basesOf(pageId)).toEqual([]);
    expect(await versionsOf(src.id)).toEqual(before);
    expect(await pageAsItStands(pageId)).toEqual(page);
  });

  it("two different texts that draw the same page: nothing is recorded, never a guess", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    // Another version that reads the same once drawn (a blank line more).
    const twin = randomUUID();
    h.blobs.set(`versions/${twin}`, "# Plan\n\nv2\n\n");
    await q(
      `insert into document_versions (id, document_id, version, content, storage_key, mime_type, size, checksum, author, author_id, created_at)
       values ($1,$2,9,'x',$3,'text/markdown',0,'sha256:twin','user',$4,now())`,
      [twin, src.id, `versions/${twin}`, USER]
    );
    await editSource(src, "# Plan\n\nv3\n");

    expect(await run()).toMatchObject({ matched: 0, unmatched: 1 });
    expect(await basesOf(pageId)).toEqual([]);
  });

  it("the writer's name in the text is a difference, not a byline: a version without it is not the page", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, `# Plan\n\n${OWNER_NAME} signs.\n`);
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    const [kept] = await basesOf(pageId);
    await older(pageId);
    // Another text that differs from the page's only by the name.
    const other = randomUUID();
    h.blobs.set(`versions/${other}`, "# Plan\n\nsigns.\n");
    await q(
      `insert into document_versions (id, document_id, version, content, storage_key, mime_type, size, checksum, author, author_id, created_at)
       values ($1,$2,9,'x',$3,'text/markdown',0,'sha256:other','user',$4,now())`,
      [other, src.id, `versions/${other}`, USER]
    );
    await editSource(src, "# Plan\n\nv3\n");

    expect(await run()).toMatchObject({ matched: 1, unmatched: 0 });
    expect(await basesOf(pageId)).toMatchObject([{ document: kept!.document }]);
  });

  /** Versions of the document far from the make in time. */
  const fillers = async (docId: string, n: number) => {
    for (let i = 0; i < n; i += 1)
      await q(
        `insert into document_versions (id, document_id, version, content, size, checksum, author, author_id, created_at)
         values ($1,$2,$3,'x',0,$4,'user',$5,'2010-01-01T00:00:00Z')`,
        [randomUUID(), docId, 100 + i, `sha256:far${i}`, USER]
      );
  };
  const CAP = { pauseMs: 0, maxCandidates: 2 };

  it("more texts than are drawn: an identical drawing among the nearest is still named", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    const [kept] = await basesOf(pageId);
    await older(pageId);
    await fillers(src.id, 3);
    await editSource(src, "# Plan\n\nv3\n");

    expect(await recordOlderPagesBaseText(CAP)).toMatchObject({ matched: 1 });
    expect(await basesOf(pageId)).toMatchObject([{ document: kept!.document }]);
  });

  it("more texts than are drawn: a match by its words alone is not accepted, and it is skipped and said so", async () => {
    const src = await seedDocument({ body: "seed" });
    await q(
      `update documents set updated_at = '2020-01-05T10:00:00Z' where id = $1`,
      [src.id]
    );
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
      settings: { cover: "byline" },
    });
    await older(pageId);
    await fillers(src.id, 3);
    await editSource(src, "# Plan\n\nv3\n");

    expect(await recordOlderPagesBaseText(CAP)).toMatchObject({
      status: "completed",
      matched: 0,
      unmatched: 0,
      skipped: 1,
    });
    expect(await markerOf()).toMatchObject({ skipped: { manyVersions: 1 } });
    expect(await basesOf(pageId)).toEqual([]);
  });

  it.each([
    ["a date in a paragraph", "due 3 January 2027", "due 4 January 2027"],
    ["the writer's name in a paragraph", `${OWNER_NAME} signs`, "Grace signs"],
  ])(
    "the true version gone, another differing only by %s: nothing is recorded",
    async (_what, made, other) => {
      const src = await seedDocument({ body: "seed" });
      await editSource(src, `# Plan\n\n${made}.\n`);
      const { pageId } = await caller().makePage({
        documentId: src.id,
        ...BLANK,
      });
      await older(pageId);
      await unkept(src.id);
      const twin = randomUUID();
      h.blobs.set(`versions/${twin}`, `# Plan\n\n${other}.\n`);
      await q(
        `insert into document_versions (id, document_id, version, content, storage_key, mime_type, size, checksum, author, author_id, created_at)
         values ($1,$2,9,'x',$3,'text/markdown',0,'sha256:wrong','user',$4,now())`,
        [twin, src.id, `versions/${twin}`, USER]
      );
      await editSource(src, "# Plan\n\nv3\n");

      expect(await run()).toMatchObject({ matched: 0, unmatched: 1 });
      expect(await basesOf(pageId)).toEqual([]);
    }
  );

  it("another instance holding the lease: nothing is worked, its lease is left; a lapsed one is taken", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await unkept(src.id);
    const lease = (at: string) =>
      q(`delete from pod_settings`).then(() =>
        q(`insert into pod_settings (settings) values ($1::jsonb)`, [
          JSON.stringify({ olderPagesBaseTextLease: at }),
        ])
      );
    const held = new Date(Date.now() + 60_000).toISOString();
    await lease(held);

    expect(await run()).toMatchObject({ status: "held", scanned: 0 });
    expect(await basesOf(pageId)).toEqual([]);
    expect(
      (
        await q<{ l: string }>(
          `select settings->>'olderPagesBaseTextLease' as l from pod_settings`
        )
      )[0]!.l
    ).toBe(held);

    await lease(new Date(Date.now() - 60_000).toISOString());
    expect(await run()).toMatchObject({ status: "completed", matched: 1 });
    // Released at the end.
    expect(
      (
        await q<{ l: string | null }>(
          `select settings->>'olderPagesBaseTextLease' as l from pod_settings`
        )
      )[0]!.l
    ).toBeNull();
  });

  it("a page whose document is gone is skipped", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await q(`update documents set deleted_at = now() where id = $1`, [src.id]);

    expect(await run()).toMatchObject({
      status: "completed",
      matched: 0,
      skipped: 1,
    });
    expect(await basesOf(pageId)).toEqual([]);
  });

  it("a page that already has its base is never read", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    const bases = await basesOf(pageId);
    expect(bases).toHaveLength(1);

    expect(await run()).toMatchObject({ scanned: 0, matched: 0 });
    expect(await basesOf(pageId)).toEqual(bases);
  });

  describe("a maker who may not edit the document", () => {
    /** A reader through a project the document is shown in, in the role given. */
    async function readerOf(docId: string, role: "guest" | "viewer") {
      const [reader, project, entity] = [1, 2, 3].map(() => randomUUID());
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [reader, `${reader}@x.test`]
      );
      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), project, reader, role]
      );
      await q(
        `insert into entities (id, user_id, workspace_id, title, document_id)
         select $1, user_id, workspace_id, 'Plan', id from documents where id = $2`,
        [entity, docId]
      );
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
         values ($1,$2,null,$3,$4,'visible_to')`,
        [randomUUID(), USER, entity, project]
      );
      return caller({ userId: reader, workspaceId: null });
    }
    /** A document in no space, and its release when `released` is given. */
    async function podWide(body: string, released?: string) {
      const src = await seedDocument({ body, inSpace: false });
      if (released !== undefined) {
        const version = randomUUID();
        h.blobs.set(`versions/${version}`, released);
        await q(
          `insert into document_versions (id, document_id, version, content, storage_key, mime_type, size, author, author_id, kind, release_number, released_by, released_at, created_at)
           values ($1,$2,2,'x',$3,'text/markdown',0,'user',$4,'release',1,$4,now(),now())`,
          [version, src.id, `versions/${version}`, USER]
        );
        await q(`update documents set released_version_id = $2 where id = $1`, [
          src.id,
          version,
        ]);
      }
      return { ...src, release: released === undefined ? null : released };
    }

    it("no row is added to the document's history", async () => {
      const src = await podWide("# Plan\n\nWords.\n");
      const reader = await readerOf(src.id, "viewer");
      const { pageId } = await reader.makePage({
        documentId: src.id,
        ...BLANK,
      });
      await older(pageId);
      const before = await versionsOf(src.id);

      expect(await run()).toMatchObject({
        status: "completed",
        matched: 0,
        unmatched: 1,
      });

      expect(await versionsOf(src.id)).toEqual(before);
      expect(await basesOf(pageId)).toEqual([]);
    });

    it("a version that is already there is named, and still none is added", async () => {
      const src = await podWide(
        "# Plan\n\nWorking.\n",
        "# Plan\n\nReleased.\n"
      );
      const guest = await readerOf(src.id, "guest");
      const { pageId } = await guest.makePage({
        documentId: src.id,
        ...BLANK,
      });
      const [kept] = await basesOf(pageId);
      await older(pageId);
      const before = await versionsOf(src.id);

      expect(await run()).toMatchObject({ matched: 1 });

      expect(await basesOf(pageId)).toMatchObject([
        { document: kept!.document },
      ]);
      expect(await textOf(src.id, kept!.document!)).toContain("Released.");
      expect(await versionsOf(src.id)).toEqual(before);
    });
  });

  it("a page that failed is retried by the next run, then recorded", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await unkept(src.id);
    h.unreadable.add(src.key);

    const first = await run();
    expect(first).toMatchObject({
      status: "pending-retries",
      matched: 0,
      failed: 1,
    });
    expect(await markerOf()).toMatchObject({
      failed: { [pageId]: { attempts: 1, error: "Error" } },
    });
    expect(await markerOf()).not.toHaveProperty("completedAt");

    h.unreadable.clear();
    expect(await run()).toMatchObject({
      status: "completed",
      matched: 1,
      failed: 0,
    });
    expect(await basesOf(pageId)).toHaveLength(1);
  });

  it("a page that keeps failing is given up on, and the pass ends", async () => {
    const src = await seedDocument({ body: "seed" });
    await editSource(src, "# Plan\n\nv2\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    await older(pageId);
    await unkept(src.id);
    h.unreadable.add(src.key);

    let last = await run();
    for (let i = 1; i < OLDER_PAGES_BASE_TEXT_MAX_ATTEMPTS; i += 1)
      last = await run();

    expect(last).toMatchObject({
      status: "completed",
      failed: 0,
      abandoned: 1,
    });
    expect(await basesOf(pageId)).toEqual([]);
  });
});
