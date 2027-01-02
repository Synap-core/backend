/**
 * MAKE A PAGE FROM A DOCUMENT, through its REAL door
 * (`documents.makePage`, `documents.pageSource`) on PGlite with every
 * @synap/database table and the real event outbox:
 *   - a person's call writes an html page through the ONE page door
 *     (`type: html`, `text/html`, `metadata.reads: []`) that remembers its
 *     source in `metadata.madeFrom = {documentId, revision, recipe}`;
 *   - the same document, type and template again, whatever the settings, is
 *     a NEW VERSION of THAT page (one made before recipes included): same
 *     id, no second page, the revision moved, `madeFrom.revision` updated, the
 *     declared reads kept, the earlier body still in the version history;
 *   - another type or template is another page;
 *   - a recipe the shared list does not hold is refused, nothing written;
 *   - `pageSource` says the source changed only once its revision moved past
 *     the stamp, and says no source for a page not made from a document;
 *   - an agent caller is refused and nothing is written (the person's door;
 *     an agent's page goes through `create_document`, where it is a proposal);
 *   - a document that is not text is refused.
 *
 * NEGATIVE CONTROLS: write the regenerate as a second page (drop the lookup)
 * and the "same page" case goes red; drop `madeFrom` from the metadata merge
 * and the revision case goes red; drop the `isAgentCaller` refusal and the
 * agent case goes red (a page is written).
 *
 * Stubbed: storage (in-memory blobs), the audit log, the read-only guard, the
 * delivery after commit (the fact stays owed).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
  /** Somebody saves while a text is read: once. */
  onRead: null as null | (() => Promise<void>),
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
      const read = Buffer.from(h.blobs.get(key) ?? "", "utf-8");
      const then = h.onRead;
      h.onRead = null;
      await then?.();
      return read;
    },
    delete: async (key: string) => {
      h.blobs.delete(key);
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, { failType: () => null }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { claimDocumentRevision, db } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { loadReadableDocument } from "../utils/document-edit-access.js";
import { documentsRouter } from "./documents.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = randomUUID();
const WS = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = (extra: Record<string, unknown> = {}) =>
  documentsRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: WS,
    ...extra,
  } as never);

async function seedDocument(opts: {
  title: string;
  body: string;
  type?: string;
}): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  const key = `${USER}/document/${id}.md`;
  h.blobs.set(key, opts.body);
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,$2,$3,'text/markdown',$4,$5,$6,1,1,0,'{}'::jsonb,now(),now())`,
    [id, opts.title, opts.type ?? "markdown", WS, USER, key]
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

type PageRow = {
  id: string;
  type: string;
  mime_type: string;
  content_revision: number;
  current_version: number;
  storage_key: string;
  metadata: Record<string, unknown>;
};
const pageRow = async (id: string) =>
  (
    await q<PageRow>(
      `select id, type, mime_type, content_revision, current_version, storage_key, metadata from documents where id = $1`,
      [id]
    )
  )[0]!;
const BLANK = { type: "page", template: "blank" } as const;
const REPORT = { type: "page", template: "report" } as const;
const DECK = { type: "slides", template: "pitch" } as const;

const htmlCount = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from documents where type = 'html'`
    )
  )[0]!.n;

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
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, USER]
  );
}, 120_000);

async function otherUser(): Promise<string> {
  const id = randomUUID();
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    id,
    `${id}@x.test`,
  ]);
  return id;
}

describe("documents.makePage", () => {
  it("a person's call writes an html page that remembers its source", async () => {
    const src = await seedDocument({
      title: "Launch plan",
      body: "# Launch plan\n\n## Goals\n\nShip it.\n",
    });
    const made = await caller().makePage({ documentId: src.id, ...BLANK });
    expect(made.outcome).toBe("created");
    const page = await pageRow(made.pageId);
    expect(page.type).toBe("html");
    expect(page.mime_type).toBe("text/html");
    expect(page.metadata.reads).toEqual([]);
    expect(page.metadata.madeFrom).toEqual({
      documentId: src.id,
      revision: 1,
      bases: [
        {
          page: 1,
          document: expect.any(String),
          recipe: expect.objectContaining(BLANK),
        },
      ],
      recipe: {
        type: "page",
        template: "blank",
        settings: {
          theme: "paper",
          width: "narrow",
          cover: "title",
          contents: false,
        },
      },
      lang: "en",
      pageRevision: 1,
    });
    const body = h.blobs.get(page.storage_key)!;
    expect(body).toContain("<h1>Launch plan</h1>");
    expect(body).toContain("Ship it.");
    expect(body).not.toMatch(/<script/i);
  });

  it("again for the same document, type and template is a NEW VERSION of the same page, the old body kept", async () => {
    const src = await seedDocument({
      title: "Brief",
      body: "# Brief\n\nFirst words.\n",
    });
    const first = await caller().makePage({
      documentId: src.id,
      ...REPORT,
    });
    const before = await pageRow(first.pageId);
    const oldBody = h.blobs.get(before.storage_key)!;
    expect(oldBody).toContain("First words.");
    const htmlBefore = await htmlCount();

    await editSource(src, "# Brief\n\nSecond words.\n");
    const second = await caller().makePage({
      documentId: src.id,
      ...REPORT,
      settings: { width: "wide" },
    });

    expect(second.outcome).toBe("regenerated");
    expect(second.pageId).toBe(first.pageId);
    expect(await htmlCount()).toBe(htmlBefore);
    const after = await pageRow(first.pageId);
    expect(after.content_revision).toBe(before.content_revision + 1);
    expect(after.metadata.madeFrom).toMatchObject({
      documentId: src.id,
      revision: 2,
      recipe: { ...REPORT, settings: { width: "wide" } },
    });
    // The declared reads ride through the metadata merge.
    expect(after.metadata.reads).toEqual([]);
    const newBody = h.blobs.get(after.storage_key)!;
    expect(newBody).toContain("Second words.");
    expect(newBody).not.toContain("First words.");
    // The page as it stood is still in its history.
    const versions = await q<{ storage_key: string | null }>(
      `select storage_key from document_versions where document_id = $1 order by version`,
      [first.pageId]
    );
    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect(
      versions.some(
        (v) =>
          v.storage_key && h.blobs.get(v.storage_key)?.includes("First words.")
      )
    ).toBe(true);
  });

  const versionsOf = (id: string) =>
    q<{ id: string; storage_key: string | null; message: string | null }>(
      `select id, storage_key, message from document_versions where document_id = $1 order by version`,
      [id]
    );
  const basesOf = async (pageId: string) =>
    (
      (await pageRow(pageId)).metadata.madeFrom as {
        bases: { page: number; document: string | null }[];
      }
    ).bases;
  /** The document's text a page was last drawn from. */
  const baseText = async (srcId: string, pageId: string) => {
    const last = (await basesOf(pageId)).at(-1)!;
    const kept = (await versionsOf(srcId)).find((v) => v.id === last.document)!;
    return h.blobs.get(kept.storage_key!);
  };

  it.each([
    [BLANK, "en", "Before a page was made"],
    [BLANK, "fr", "Avant la création d’une page"],
    [{ type: "slides", template: "blank" }, "en", "Before slides were made"],
  ] as const)(
    "keeps the text it was made from, whatever is saved after (%j, %s)",
    async (recipe, lang, said) => {
      const src = await seedDocument({ title: "Plan", body: "seed" });
      const make = () =>
        caller().makePage({ documentId: src.id, ...recipe, lang });
      // A person's own save keeps no version of what it replaces.
      await editSource(src, "# Plan\n\nv2\n");
      const { pageId } = await make();
      expect((await versionsOf(src.id)).at(-1)!.message).toBe(said);
      const { length } = await versionsOf(src.id);
      // Made again from the same text: nothing more in its history.
      await make();
      await make();
      expect(await versionsOf(src.id)).toHaveLength(length);
      expect(await basesOf(pageId)).toHaveLength(1);

      await editSource(src, "# Plan\n\nv3\n");
      expect(await baseText(src.id, pageId)).toBe("# Plan\n\nv2\n");
      await make();
      expect(await baseText(src.id, pageId)).toBe("# Plan\n\nv3\n");
      // The text before is still named, and the document itself never moved.
      expect(await basesOf(pageId)).toHaveLength(2);
      expect((await pageRow(src.id)).content_revision).toBe(3);
    }
  );

  it("a document saved while it is read is read again: the page and its base say the same", async () => {
    const src = await seedDocument({ title: "Plan", body: "# Plan\n\nold\n" });
    h.onRead = () => editSource(src, "# Plan\n\nnewer\n");
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...BLANK,
    });
    expect(await baseText(src.id, pageId)).toBe("# Plan\n\nnewer\n");
    const page = await pageRow(pageId);
    expect(h.blobs.get(page.storage_key)).toContain("newer");
    expect(page.metadata.madeFrom).toMatchObject({ revision: 2 });
  });

  it("another type or template is another page", async () => {
    const src = await seedDocument({
      title: "Deck",
      body: "# Deck\n\n## One\n\nA\n",
    });
    const a = await caller().makePage({ documentId: src.id, ...BLANK });
    const b = await caller().makePage({
      documentId: src.id,
      type: "slides",
      template: "blank",
    });
    const c = await caller().makePage({ documentId: src.id, ...REPORT });
    expect(new Set([a.pageId, b.pageId, c.pageId]).size).toBe(3);
    expect(b.outcome).toBe("created");
    expect(b.pageId).not.toBe(a.pageId);
    expect(h.blobs.get((await pageRow(b.pageId)).storage_key)).toContain(
      "data-slide"
    );
  });

  it("a page made before recipes is found by its look, and made again", async () => {
    const src = await seedDocument({ title: "Old", body: "# Old\n\nx\n" });
    const made = await caller().makePage({ documentId: src.id, ...REPORT });
    await q(
      `update documents set metadata = jsonb_set(metadata, '{madeFrom}', $2::jsonb) where id = $1`,
      [
        made.pageId,
        JSON.stringify({ documentId: src.id, revision: 1, look: "report" }),
      ]
    );
    const again = await caller().makePage({ documentId: src.id, ...REPORT });
    expect(again).toEqual({ pageId: made.pageId, outcome: "regenerated" });
    expect((await pageRow(made.pageId)).metadata.madeFrom).toMatchObject({
      recipe: REPORT,
    });
  });

  it("a PDF of before is renewed as a page when it is the one named, its paper kept", async () => {
    const src = await seedDocument({ title: "Pdf", body: "# Pdf\n\nx\n" });
    const old = await caller().makePage({ documentId: src.id, ...REPORT });
    await q(
      `update documents set metadata = jsonb_set(metadata, '{madeFrom,recipe}', $2::jsonb) where id = $1`,
      [
        old.pageId,
        JSON.stringify({
          type: "pdf",
          template: "report",
          settings: { paper: "letter", margins: "wide" },
        }),
      ]
    );
    const onPaper = { paper: "letter", margins: "wide", header: "both" };
    expect(await caller().pageSource({ documentId: old.pageId })).toMatchObject(
      { madeFrom: { recipe: REPORT, paper: onPaper }, mine: true }
    );
    expect(await caller().madePages({ documentId: src.id })).toMatchObject({
      pages: [{ pageId: old.pageId, recipe: REPORT, pdf: true }],
    });
    // Not named: another page, never this one overwritten unsaid.
    const page = await caller().makePage({ documentId: src.id, ...REPORT });
    expect(page.pageId).not.toBe(old.pageId);
    // A tab of before that still says PDF renews neither.
    const was = [await pageRow(old.pageId), await pageRow(page.pageId)];
    await expect(
      caller().makePage({
        documentId: src.id,
        type: "pdf",
        template: "report",
        replaceEdits: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect([await pageRow(old.pageId), await pageRow(page.pageId)]).toEqual(
      was
    );
    const again = await caller().makePage({
      documentId: src.id,
      ...REPORT,
      pageId: old.pageId,
    });
    expect(again).toEqual({ pageId: old.pageId, outcome: "regenerated" });
    const stored = (await pageRow(old.pageId)).metadata.madeFrom;
    expect(stored).toMatchObject({ recipe: REPORT, paper: onPaper });
    // And once more: the paper is still offered first.
    await caller().makePage({
      documentId: src.id,
      ...REPORT,
      pageId: old.pageId,
    });
    expect((await pageRow(old.pageId)).metadata.madeFrom).toMatchObject({
      paper: onPaper,
    });
  });

  it("a page named that is not the caller's own of this document is refused, nothing written", async () => {
    const src = await seedDocument({ title: "One", body: "# One\n\nx\n" });
    const other = await seedDocument({ title: "Two", body: "# Two\n\nx\n" });
    const elsewhere = await caller().makePage({
      documentId: other.id,
      ...REPORT,
    });
    const theirs = await caller().makePage({ documentId: src.id, ...REPORT });
    await q(`update documents set user_id = $2 where id = $1`, [
      theirs.pageId,
      await otherUser(),
    ]);
    const before = await htmlCount();
    for (const pageId of [
      elsewhere.pageId,
      theirs.pageId,
      src.id,
      randomUUID(),
    ]) {
      const was = await q(
        `select content_revision, metadata from documents where id = $1`,
        [pageId]
      );
      await expect(
        caller().makePage({
          documentId: src.id,
          ...REPORT,
          pageId,
          replaceEdits: true,
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await q(
          `select content_revision, metadata from documents where id = $1`,
          [pageId]
        )
      ).toEqual(was);
    }
    expect(await htmlCount()).toBe(before);
  });

  it("a page changed by hand is not replaced until the caller says so", async () => {
    const src = await seedDocument({ title: "Hand", body: "# Hand\n\nx\n" });
    const again = (extra: Record<string, unknown> = {}) =>
      caller().makePage({ documentId: src.id, ...REPORT, ...extra });
    const { pageId } = await again();
    // Made again untouched: no question, twice (the stamp moves with it).
    expect((await again()).outcome).toBe("regenerated");
    expect((await again()).outcome).toBe("regenerated");
    const made = await pageRow(pageId);
    const key = made.storage_key;
    h.blobs.set(key, "<!doctype html><p>my words</p>");
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [pageId]
    );
    await expect(again()).rejects.toMatchObject({ code: "CONFLICT" });
    const kept = await pageRow(pageId);
    expect(h.blobs.get(kept.storage_key)).toContain("my words");
    expect(kept.metadata).toEqual(made.metadata);
    expect((await again({ replaceEdits: true })).outcome).toBe("regenerated");
    expect((await again()).outcome).toBe("regenerated");
  });

  it("draws the template's words in the language asked, and makes it again in it", async () => {
    const src = await seedDocument({ title: "Fr", body: "# Fr\n\nx\n" });
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...REPORT,
      lang: "fr",
    });
    const page = await pageRow(pageId);
    expect(h.blobs.get(page.storage_key)).toContain(">Rapport<");
    expect(await caller().pageSource({ documentId: pageId })).toMatchObject({
      madeFrom: { lang: "fr" },
    });
  });

  it("names who wrote the document and when, as the panel's preview does", async () => {
    const src = await seedDocument({ title: "By", body: "By {{owner}}\n" });
    // No name set: nobody is named, never a stand-in or an address.
    await q(`update users set name = null where id = $1`, [USER]);
    expect(
      (await caller().pageVariables({ documentId: src.id })).owner
    ).toBeNull();
    await q(`update users set name = 'Camille Roy' where id = $1`, [USER]);
    const variables = await caller().pageVariables({ documentId: src.id });
    expect(variables.owner).toBe("Camille Roy");
    expect(Number.isNaN(Date.parse(variables.date!))).toBe(false);
    const made = await caller().makePage({
      documentId: src.id,
      ...REPORT,
      settings: { cover: "byline" },
    });
    const body = h.blobs.get((await pageRow(made.pageId)).storage_key)!;
    expect(body).toContain("By Camille Roy");
    expect(body).toContain('class="byline">Camille Roy · ');
  });

  it("a recipe the shared list does not hold is refused, nothing written", async () => {
    const src = await seedDocument({ title: "Bad", body: "# Bad\n\nx\n" });
    const before = await htmlCount();
    for (const bad of [
      { type: "poster", template: "blank" },
      { type: "page", template: "pitch" },
      { ...REPORT, settings: { width: "huge" } },
    ]) {
      await expect(
        caller().makePage({ documentId: src.id, ...bad })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await htmlCount()).toBe(before);
  });

  describe("by somebody who may only read the document", () => {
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
      return {
        id: reader!,
        call: caller({ userId: reader, workspaceId: null }),
      };
    }
    /** A document in no space, and its release when `released` is given. */
    async function podWide(body: string, released?: string) {
      const src = await seedDocument({ title: "Plan", body });
      await q(`update documents set workspace_id = null where id = $1`, [
        src.id,
      ]);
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
      return src;
    }
    const bodyOf = async (pageId: string) =>
      h.blobs.get((await pageRow(pageId)).storage_key)!;

    it("draws from the release for who reads releases only, made again too", async () => {
      const src = await podWide(
        "# Plan\n\nWorking words.\n",
        "# Plan\n\nReleased words.\n"
      );
      const guest = await readerOf(src.id, "guest");
      const make = () => guest.call.makePage({ documentId: src.id, ...BLANK });
      const made = await make();
      expect(await bodyOf(made.pageId)).toContain("Released words.");
      expect(await bodyOf(made.pageId)).not.toContain("Working words.");
      await editSource(src, "# Plan\n\nLater words.\n");
      expect(await make()).toEqual({
        pageId: made.pageId,
        outcome: "regenerated",
      });
      expect(await bodyOf(made.pageId)).toContain("Released words.");
      expect(await bodyOf(made.pageId)).not.toContain("Later words.");
      // Its owner's page is drawn from the text as it is.
      const own = await caller().makePage({ documentId: src.id, ...BLANK });
      expect(await bodyOf(own.pageId)).toContain("Later words.");
    });

    describe("a page that follows its document, read by somebody who may not read its newest words", () => {
      const WORKING =
        "# Plan\n\n## Why now\n\nThe working words of this plan are long enough to keep a name.\n";
      const RELEASED =
        "# Plan\n\n## Why now\n\nThe released words of this plan are long enough to keep a name.\n";
      const REWORDED = WORKING.replace("keep a name", "keep a lasting name");
      /** A person saves the document: its words, its revision and its names. */
      const saveWords = (docId: string, content: string) =>
        db.transaction((tx) =>
          claimDocumentRevision(
            tx,
            docId,
            undefined,
            { authorKind: "user", authorId: USER },
            { content, checkpoint: { message: "edit" } }
          )
        );
      /** The owner's page of the document, in the owner's space. */
      const pageOf = async (src: { id: string }) => {
        const { pageId } = await caller().makePage({
          documentId: src.id,
          ...DECK,
        });
        await q(`update documents set workspace_id = $2 where id = $1`, [
          pageId,
          WS,
        ]);
        return pageId;
      };
      /**
       * Somebody who edits the owner's page (an editor of its space) and reads
       * the document through a guest share: releases only.
       */
      async function editorWhoReadsReleases(docId: string) {
        const [who, project, entity] = [1, 2, 3].map(() => randomUUID());
        await q(
          `insert into users (id, email, user_type) values ($1,$2,'human')`,
          [who, `${who}@x.test`]
        );
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
          [randomUUID(), WS, who]
        );
        await q(
          `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
          [randomUUID(), project, who]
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
        return { id: who!, call: caller({ userId: who, workspaceId: WS }) };
      }

      it("who reads releases only is told nothing of the working text: no count, no text, no press", async () => {
        const src = await podWide(WORKING, RELEASED);
        const pageId = await pageOf(src);
        await saveWords(src.id, REWORDED);
        // The owner of the page is told how many texts changed: so the rest
        // of this test is about the other reader, not about an empty answer.
        const owner = await caller().pageSource({ documentId: pageId });
        expect(owner.newest).toMatchObject({ state: "ready" });
        if (owner.newest?.state !== "ready") throw new Error();
        expect(owner.newest.texts).toBeGreaterThan(0);
        const guest = await editorWhoReadsReleases(src.id);
        const before = await guest.call.pageSource({ documentId: pageId });
        expect(before.newest).toBeNull();
        await saveWords(
          src.id,
          WORKING.replace("keep a name", "keep a name for good")
        );
        const after = await guest.call.pageSource({ documentId: pageId });
        // Nothing they are told moves when the working text moves.
        expect(after).toEqual(before);
        expect(JSON.stringify(after)).not.toMatch(/lasting|for good/);
        const page = await pageRow(pageId);
        await expect(
          guest.call.useNewestWords({
            documentId: pageId,
            baseRevision: page.content_revision,
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await pageRow(pageId)).toEqual(page);
        expect(await bodyOf(pageId)).not.toMatch(/lasting|for good/);
      });

      it("they are told of a newer release, and of nothing else", async () => {
        const src = await podWide(WORKING, RELEASED);
        const pageId = await pageOf(src);
        const guest = await editorWhoReadsReleases(src.id);
        const first = await guest.call.pageSource({ documentId: pageId });
        expect(first).toMatchObject({ changed: false });
        // The working text moving is not a release.
        await saveWords(src.id, REWORDED);
        expect(await guest.call.pageSource({ documentId: pageId })).toEqual(
          first
        );
        // A newer release is.
        const release = randomUUID();
        h.blobs.set(`versions/${release}`, "# Plan\n\nReleased again.\n");
        await q(
          `insert into document_versions (id, document_id, version, content, storage_key, mime_type, size, author, author_id, kind, release_number, released_by, released_at, created_at)
           values ($1,$2,50,'x',$3,'text/markdown',0,'user',$4,'release',2,$4,now(),now())`,
          [release, src.id, `versions/${release}`, USER]
        );
        await q(`update documents set released_version_id = $2 where id = $1`, [
          src.id,
          release,
        ]);
        expect(
          await guest.call.pageSource({ documentId: pageId })
        ).toMatchObject({ changed: true, source: { revision: 50 } });
      });

      it("who edits the page but cannot read the document is told nothing of it, and cannot press", async () => {
        const src = await podWide(WORKING);
        const reader = await readerOf(src.id, "viewer");
        const { pageId } = await reader.call.makePage({
          documentId: src.id,
          ...DECK,
        });
        await saveWords(src.id, REWORDED);
        // While they can read the document, they are told.
        const reading = await reader.call.pageSource({ documentId: pageId });
        expect(reading.newest).toMatchObject({ state: "ready" });
        await q(`delete from project_members where user_id = $1`, [reader.id]);
        const before = await reader.call.pageSource({ documentId: pageId });
        await saveWords(
          src.id,
          WORKING.replace("keep a name", "keep a name for good")
        );
        const after = await reader.call.pageSource({ documentId: pageId });
        expect(after).toEqual(before);
        expect(after).toMatchObject({
          source: null,
          changed: false,
          newest: null,
        });
        const page = await pageRow(pageId);
        await expect(
          reader.call.useNewestWords({
            documentId: pageId,
            baseRevision: page.content_revision,
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await pageRow(pageId)).toEqual(page);
      });
    });

    it("makes nothing for them of a document with no release", async () => {
      const src = await podWide("# Plan\n\nWorking words.\n");
      const guest = await readerOf(src.id, "guest");
      const before = await htmlCount();
      await expect(
        guest.call.makePage({ documentId: src.id, ...BLANK })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await htmlCount()).toBe(before);
    });

    it("the page is theirs, and the document is not written to", async () => {
      const src = await podWide("# Plan\n\nWords.\n");
      const reader = await readerOf(src.id, "viewer");
      const documentNow = () =>
        q(
          `select d.*, (select count(*)::int from document_versions v where v.document_id = d.id) as versions from documents d where id = $1`,
          [src.id]
        );
      const before = await documentNow();
      const { pageId } = await reader.call.makePage({
        documentId: src.id,
        ...BLANK,
      });
      expect(
        await q(`select user_id, workspace_id from documents where id = $1`, [
          pageId,
        ])
      ).toEqual([{ user_id: reader.id, workspace_id: null }]);
      expect(await documentNow()).toEqual(before);
      expect(h.blobs.get(src.key)).toBe("# Plan\n\nWords.\n");
    });

    it("their page names no text of a document they may not edit, and keeps none", async () => {
      const src = await podWide("# Plan\n\nWords.\n");
      const reader = await readerOf(src.id, "viewer");
      const make = () => reader.call.makePage({ documentId: src.id, ...BLANK });
      const before = await versionsOf(src.id);
      const { pageId } = await make();
      await make();
      expect(await versionsOf(src.id)).toEqual(before);
      expect(await basesOf(pageId)).toMatchObject([{ document: null }]);
      // Its owner's page keeps the text, and names it.
      const own = await caller().makePage({ documentId: src.id, ...BLANK });
      expect(await versionsOf(src.id)).toHaveLength(before.length + 1);
      expect(await baseText(src.id, own.pageId)).toBe("# Plan\n\nWords.\n");
    });

    it("a page drawn from a release names that release, and writes nothing", async () => {
      const src = await podWide(
        "# Plan\n\nWorking words.\n",
        "# Plan\n\nReleased words.\n"
      );
      const guest = await readerOf(src.id, "guest");
      const before = await versionsOf(src.id);
      const { pageId } = await guest.call.makePage({
        documentId: src.id,
        ...BLANK,
      });
      expect(await versionsOf(src.id)).toEqual(before);
      expect(await basesOf(pageId)).toMatchObject([
        { document: before.at(-1)!.id },
      ]);
      expect(await baseText(src.id, pageId)).toContain("Released words.");
    });

    it("no page lands in a space they may not write in", async () => {
      const src = await seedDocument({ title: "Plan", body: "# Plan\n\nx\n" });
      const reader = await readerOf(src.id, "viewer");
      const before = await htmlCount();
      await expect(
        reader.call.makePage({ documentId: src.id, ...BLANK })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await htmlCount()).toBe(before);
    });
  });

  describe("from a session's document", () => {
    const SEATED = randomUUID();
    const OTHER = randomUUID();

    beforeAll(async () => {
      for (const id of [SEATED, OTHER]) {
        await q(
          `insert into users (id, email, user_type) values ($1,$2,'human')`,
          [id, `${id}@x.test`]
        );
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
          [randomUUID(), WS, id]
        );
      }
    });

    /** USER's session in WS, its room seating SEATED, and its document. */
    const sessionDocument = async () => {
      const src = await seedDocument({ title: "Talk", body: "# Talk\n\nx\n" });
      const [session, room] = [randomUUID(), randomUUID()];
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
         values ($1,$2,$3,'g','active','{}'::jsonb,'[]'::jsonb,$4,now(),now(),now())`,
        [session, USER, WS, room]
      );
      await q(
        `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
         values ($1,$2,$3,'group','focus_session',$4,now(),now())`,
        [room, USER, WS, session]
      );
      await q(
        `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
        [randomUUID(), room, SEATED]
      );
      await q(
        `insert into artifacts (id, session_id, workspace_id, user_id, kind, title, ref_id, props, created_at, updated_at)
         values ($1,$2,$3,$4,'document','Talk',$5,'{"expectedLabel":"session-document"}'::jsonb,now(),now())`,
        [randomUUID(), session, WS, USER, src.id]
      );
      return src;
    };
    const opens = (who: string, id: string) =>
      loadReadableDocument(who, id).then(
        () => true,
        () => false
      );

    it("the page is its maker's own: the rest of the space opens neither", async () => {
      const src = await sessionDocument();
      expect(await opens(SEATED, src.id)).toBe(true);
      expect(await opens(OTHER, src.id)).toBe(false);
      const { pageId } = await caller({ userId: SEATED }).makePage({
        documentId: src.id,
        ...BLANK,
      });
      expect(await opens(SEATED, pageId)).toBe(true);
      expect(await opens(OTHER, pageId)).toBe(false);
      // A page of an ordinary document opens for the space, as the document.
      const plain = await seedDocument({ title: "Plan", body: "# Plan\n" });
      const open = await caller({ userId: SEATED }).makePage({
        documentId: plain.id,
        ...BLANK,
      });
      expect(await opens(OTHER, open.pageId)).toBe(true);
    });

    it("made again, a page kept in the space becomes its maker's own", async () => {
      const src = await sessionDocument();
      const first = await caller().makePage({ documentId: src.id, ...BLANK });
      await q(`update documents set workspace_id = $2 where id = $1`, [
        first.pageId,
        WS,
      ]);
      expect(await opens(OTHER, first.pageId)).toBe(true);
      const again = await caller().makePage({ documentId: src.id, ...BLANK });
      expect(again).toEqual({ pageId: first.pageId, outcome: "regenerated" });
      expect(await opens(USER, first.pageId)).toBe(true);
      expect(await opens(OTHER, first.pageId)).toBe(false);
    });
  });

  it("an agent caller is refused and nothing is written", async () => {
    const src = await seedDocument({ title: "Agent", body: "# Agent\n\nx\n" });
    const before = await htmlCount();
    await expect(
      caller({ agentUserId: randomUUID() }).makePage({
        documentId: src.id,
        ...BLANK,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller({ keyType: "is_internal" }).makePage({
        documentId: src.id,
        ...BLANK,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await htmlCount()).toBe(before);
  });

  it("a document that is not text is refused, nothing written", async () => {
    const src = await seedDocument({
      title: "Code",
      body: "const x = 1;",
      type: "code",
    });
    const before = await htmlCount();
    await expect(
      caller().makePage({ documentId: src.id, ...BLANK })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await htmlCount()).toBe(before);
  });
});

describe("documents.madePages", () => {
  const publish = (pageId: string, over: { state?: string } = {}) =>
    q(
      `insert into resource_shares (id, resource_type, resource_id, audience, state, published_at, token_hash, visibility, created_by, created_at, updated_at)
       values ($1,'document',$2,'public',$3,now(),$4,'public',$5,now(),now())`,
      [randomUUID(), pageId, over.state ?? "published", `h-${pageId}`, USER]
    );

  it("says which pages exist and which anyone can open, whoever asks later", async () => {
    const src = await seedDocument({ title: "Pub", body: "# Pub\n\nx\n" });
    const other = await seedDocument({ title: "Else", body: "# E\n\nx\n" });
    await caller().makePage({ documentId: other.id, ...REPORT });
    const live = await caller().makePage({ documentId: src.id, ...REPORT });
    const off = await caller().makePage({ documentId: src.id, ...BLANK });
    await publish(live.pageId);
    await publish(off.pageId, { state: "draft" });
    const { pages, truncated } = await caller().madePages({
      documentId: src.id,
    });
    expect(truncated).toBe(false);
    expect(
      Object.fromEntries(pages.map((p) => [p.pageId, [p.public, p.mine]]))
    ).toEqual({ [live.pageId]: ["live", true], [off.pageId]: ["off", true] });
    expect(pages.find((p) => p.pageId === live.pageId)!.recipe).toMatchObject(
      REPORT
    );
  });

  it("a member who may only read is told nothing about a colleague's page, never that it is not public", async () => {
    const src = await seedDocument({ title: "Ro", body: "# Ro\n\nx\n" });
    const { pageId } = await caller().makePage({
      documentId: src.id,
      ...REPORT,
    });
    await publish(pageId);
    const viewer = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      viewer,
      `${viewer}@x.test`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
      [randomUUID(), WS, viewer]
    );
    const { pages } = await caller({ userId: viewer }).madePages({
      documentId: src.id,
    });
    expect(pages).toMatchObject([{ pageId, mine: false, public: "unknown" }]);
  });

  it("by name only: the same pages, and nothing asked of who can open them", async () => {
    const src = await seedDocument({ title: "Nm", body: "# Nm\n\nx\n" });
    const live = await caller().makePage({ documentId: src.id, ...REPORT });
    await publish(live.pageId);
    const { pages } = await caller().madePages({
      documentId: src.id,
      names: true,
    });
    expect(pages).toMatchObject([
      { pageId: live.pageId, recipe: REPORT, mine: true, public: "unknown" },
    ]);
    await expect(
      caller({ userId: randomUUID() }).madePages({
        documentId: src.id,
        names: true,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a document the caller cannot read answers nothing", async () => {
    const src = await seedDocument({ title: "No", body: "x" });
    await expect(
      caller({ userId: randomUUID() }).madePages({ documentId: src.id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("documents.pageSource", () => {
  it("says the source changed only once its revision moved past the stamp", async () => {
    const src = await seedDocument({ title: "Src", body: "# Src\n\nv1\n" });
    const made = await caller().makePage({ documentId: src.id, ...BLANK });
    const fresh = await caller().pageSource({ documentId: made.pageId });
    expect(fresh).toMatchObject({
      madeFrom: { documentId: src.id, revision: 1, recipe: BLANK, lang: "en" },
      source: { id: src.id, title: "Src", revision: 1 },
      changed: false,
    });
    await editSource(src, "# Src\n\nv2\n");
    const moved = await caller().pageSource({ documentId: made.pageId });
    expect(moved).toMatchObject({ changed: true, source: { revision: 2 } });
    await caller().makePage({ documentId: src.id, ...BLANK });
    const again = await caller().pageSource({ documentId: made.pageId });
    expect(again).toMatchObject({ changed: false, madeFrom: { revision: 2 } });
  });

  it("says no source for a page that was not made from a document", async () => {
    const out = await caller().create({
      title: "Hand page",
      content: "<!doctype html><p>x</p>",
      type: "html",
      workspaceId: WS,
    });
    expect(await caller().pageSource({ documentId: out.document.id })).toEqual({
      madeFrom: null,
    });
  });
});
