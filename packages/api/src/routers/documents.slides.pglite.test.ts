/**
 * SLIDES EDITED BY HAND, through their REAL doors (`documents.slides`,
 * `documents.saveSlides`, the restore job) on PGlite with every
 * @synap/database table and the real event outbox:
 *   - a page made as slides reads as a deck, and reading writes nothing;
 *   - a save writes the page's HTML and the deck in ONE step; read again it is
 *     the same deck; a script in a text comes out as words;
 *   - a save over slides changed since is refused, nothing written;
 *   - restoring a version brings back the page AND the deck that drew it;
 *   - the page cannot be changed on its own once it has a deck (the deck would
 *     bring the old page back at the next save);
 *   - an agent, and a person who may only read, are refused both doors;
 *   - no document read answers the deck (it holds the notes);
 *   - a page holding more than a deck can says so and is never opened, and a
 *     page made to be slow to read is not;
 *   - an edit of the page's words is refused before anybody is asked to
 *     approve it.
 * And A PAGE edited by hand (`documents.pageLayout`, `savePageLayout`) through
 * the same save: read, written, refused and restored by the same rules.
 *
 * Stubbed as in `documents.make-page.pglite.test.ts`, and the realtime notice
 * of the restore job.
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
  /** Make working out what a page remembers fail, to see the save go on. */
  failNames: false,
  failFollowsRead: false,
  /** Every event appended, to read what the page's create carried. */
  appended: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const real = drizzle(client, { schema });
  // `select` of the page's record fails on demand; everything else is real.
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "select")
        return (fields?: Record<string, unknown>) => {
          if (h.failFollowsRead && fields && "follows" in fields)
            throw new Error("the record could not be read");
          return (target.select as (f?: unknown) => unknown).call(
            target,
            fields
          );
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    nameTextAsItStands: (...args: unknown[]) => {
      if (h.failNames) throw new Error("the names could not be read");
      return (actual.nameTextAsItStands as (...a: unknown[]) => unknown)(
        ...args
      );
    },
    eventRepository: {
      append: async (event: Record<string, unknown>) => {
        h.appended.push(event);
        return { id: randomUUID() };
      },
      emitCompleted: async () => undefined,
    },
    emitDocumentContentReplaced: async () => ({ ok: true }),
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
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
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
vi.mock("@synap/jobs/utils/realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastSuccess: vi.fn(async () => ({ success: true })),
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import {
  deckFromMade,
  moveObjects,
  moveSlide,
  setLines,
  type Deck,
} from "@synap-core/markdown-core/slides";
import {
  addBlock,
  blocksOf,
  moveBlock,
  pageFromMade,
  setWords,
  updateBlocks,
  type PageLayout,
} from "@synap-core/markdown-core/page-layout";
import {
  defaultRecipe,
  type PageRecipe,
} from "@synap-core/markdown-core/made-page";
import { handleDocumentRestore } from "@synap/jobs/workers/snapshot-worker.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  claimDocumentRevision,
  db,
  STRUCTURE_WRITES_BODY,
} from "@synap/database";
import {
  applyDocumentPatch,
  suggestDocumentPatch,
} from "../services/document-patch/apply-document-patch.js";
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

const SLIDES = { type: "slides", template: "pitch" } as const;
const PLAN =
  "# Plan\n\nOpening.\n\n## Why now\n\nThe terrace is ready.\n\n## Next\n\nHire two.\n";

type Row = {
  content_revision: number;
  storage_key: string;
  structure: Record<string, unknown> | null;
};
const row = async (id: string) =>
  (
    await q<Row>(
      `select content_revision, storage_key, structure from documents where id = $1`,
      [id]
    )
  )[0]!;
const html = async (id: string) => h.blobs.get((await row(id)).storage_key)!;

const makeSlides = async () => {
  const { sourceId, pageId } = await makeFrom(SLIDES);
  const read = await caller().slides({ documentId: pageId });
  if (read.state !== "ready") throw new Error(read.state);
  return {
    sourceId,
    pageId,
    deck: read.deck as Deck,
    revision: read.revision,
  };
};

/** A document, and what is made from it. */
async function makeFrom(what: Record<string, unknown>, text = PLAN) {
  const id = randomUUID();
  const key = `${USER}/document/${id}.md`;
  h.blobs.set(key, text);
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,'Plan','markdown','text/markdown',$2,$3,$4,1,1,0,'{}'::jsonb,now(),now())`,
    [id, WS, USER, key]
  );
  const { pageId } = await caller().makePage({
    documentId: id,
    ...what,
  } as never);
  return { sourceId: id, pageId };
}

async function member(role: string) {
  const id = randomUUID();
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    id,
    `${id}@x.test`,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), WS, id, role]
  );
  return id;
}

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

describe("documents.slides and documents.saveSlides", () => {
  it("reads a made page as a deck and writes nothing", async () => {
    const { pageId, deck, revision } = await makeSlides();
    expect(deck.slides).toHaveLength(3);
    expect(revision).toBe(1);
    expect(await row(pageId)).toMatchObject({
      content_revision: 1,
      structure: null,
    });
  });

  it("saves the page and the deck together, and gives the same deck back", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const slide = deck.slides[1]!;
    const object = slide.objects[0]!;
    const next = moveSlide(
      moveObjects(deck, slide.id, [object.id], 33, 12),
      1,
      2
    );
    const saved = await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: next,
    });
    expect(saved.revision).toBe(2);
    const after = await row(pageId);
    expect(after.content_revision).toBe(2);
    expect(after.structure).toEqual(next);
    const page = await html(pageId);
    // The page is the deck's: its order and its places.
    expect(page.indexOf("Hire two")).toBeGreaterThan(-1);
    expect(page.indexOf("Hire two")).toBeLessThan(page.indexOf("The terrace"));
    expect(page).toContain(`left:${object.x + 33}px`);
    expect(await caller().slides({ documentId: pageId })).toEqual({
      state: "ready",
      deck: next,
      revision: 2,
    });
  });

  it("a script in a text is words on the page, and what is no deck is refused", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const bad = structuredClone(deck);
    const o = bad.slides[0]!.objects.find((x) => x.kind === "text")!;
    if (o.kind === "text")
      o.lines = [
        {
          kind: "p",
          runs: [{ text: "<script>x</script>", href: "javascript:alert(1)" }],
        },
      ];
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: bad,
    });
    const page = await html(pageId);
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toMatch(/<script|javascript:/);
    await expect(
      caller().saveSlides({
        documentId: pageId,
        baseRevision: revision + 1,
        deck: { ...deck, html: page },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await html(pageId)).toBe(page);
  });

  it("refuses a save over slides changed since, and writes nothing", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const save = (d: Deck) =>
      caller().saveSlides({
        documentId: pageId,
        baseRevision: revision,
        deck: d,
      });
    const mine = moveSlide(deck, 0, 1);
    await save(mine);
    const page = await html(pageId);
    await expect(save(moveSlide(deck, 0, 2))).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await row(pageId)).structure).toEqual(mine);
    expect(await html(pageId)).toBe(page);
  });

  it("restoring a version brings back the page and the deck that drew it", async () => {
    const { pageId, deck, revision } = await makeSlides();
    // Its first version is old enough to be a step to go back to.
    await q(
      `update document_versions set created_at = now() - interval '1 day' where document_id = $1`,
      [pageId]
    );
    const mine = moveSlide(deck, 0, 1);
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: mine,
    });
    const minePage = await html(pageId);
    const versions = await q<{ id: string; structure: unknown }>(
      `select id, structure from document_versions where document_id = $1 order by version`,
      [pageId]
    );
    expect(versions.map((v) => v.structure)).toEqual([null, mine]);

    const restore = (versionId: string) =>
      handleDocumentRestore({
        id: randomUUID(),
        name: "document-restore",
        data: { documentId: pageId, versionId, userId: USER },
      } as never);
    await restore(versions[0]!.id);
    expect((await row(pageId)).structure).toBeNull();
    // As it was made, it is a deck again.
    expect(await caller().slides({ documentId: pageId })).toMatchObject({
      state: "ready",
      deck,
    });
    await restore(versions[1]!.id);
    expect((await row(pageId)).structure).toEqual(mine);
    expect(await html(pageId)).toBe(minePage);
  });

  it("the page of a deck cannot be written on its own; making it again can, when asked", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moveSlide(deck, 0, 1),
    });
    const page = await html(pageId);
    await expect(
      caller().update({
        documentId: pageId,
        delta: [{ content: "<!doctype html><p>x</p>" }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await html(pageId)).toBe(page);
    await expect(
      caller().makePage({ documentId: sourceId, ...SLIDES })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await caller().makePage({
      documentId: sourceId,
      ...SLIDES,
      replaceEdits: true,
    });
    expect((await row(pageId)).structure).toBeNull();
  });

  it("a page changed into what no template draws only reads as a page", async () => {
    const { pageId, deck } = await makeSlides();
    const { storage_key } = await row(pageId);
    h.blobs.set(
      storage_key,
      h.blobs.get(storage_key)!.replace("</style>", "h2{color:red}</style>")
    );
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [pageId]
    );
    expect(await caller().slides({ documentId: pageId })).toEqual({
      state: "page_changed",
      revision: 2,
    });
    await expect(
      caller().saveSlides({ documentId: pageId, baseRevision: 2, deck })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an agent and who may only read, at both doors", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const viewer = await member("viewer");
    for (const extra of [
      { userId: viewer },
      { agentUserId: randomUUID() },
      { keyType: "is_internal" },
    ]) {
      const as = caller(extra);
      await expect(as.slides({ documentId: pageId })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        as.saveSlides({
          documentId: pageId,
          baseRevision: revision,
          deck: moveSlide(deck, 0, 1),
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await row(pageId)).structure).toBeNull();
  });

  it("no document read answers the deck or its notes", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const noted = structuredClone(deck);
    noted.slides[0]!.notes = "Mention the lease";
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: noted,
    });
    const viewer = caller({ userId: await member("viewer") });
    const [version] = await q<{ id: string }>(
      `select id from document_versions where document_id = $1 limit 1`,
      [pageId]
    );
    const answers = [
      await viewer.get({ documentId: pageId }),
      await viewer.getAt({ documentId: pageId }),
      await viewer.list({ workspaceId: WS }),
      await viewer.listVersions({ documentId: pageId }),
      await viewer.getVersionPreview({ versionId: version!.id }),
    ];
    for (const answer of answers) {
      const said = JSON.stringify(answer);
      expect(said).not.toContain("Mention the lease");
      expect(said).not.toContain('"structure"');
      expect(said).not.toContain('"follows"');
    }
    // Nor the deck's own door, nor the page's.
    expect(
      JSON.stringify(await caller().slides({ documentId: pageId }))
    ).not.toContain('"follows"');
    expect(
      JSON.stringify(await caller().pageLayout({ documentId: pageId }))
    ).not.toContain('"follows"');
    // It is there: the deck's own door answers it.
    expect(
      JSON.stringify(await caller().slides({ documentId: pageId }))
    ).toContain("Mention the lease");
  });
});

describe("slides made before their settings were kept", () => {
  it("are read with every setting, and still open as a deck", async () => {
    const { pageId } = await makeSlides();
    await q(
      `update documents set metadata = metadata #- '{madeFrom,recipe,settings}' where id = $1`,
      [pageId]
    );
    const { madeFrom } = await caller().pageSource({ documentId: pageId });
    expect(madeFrom!.recipe).toEqual({
      ...SLIDES,
      settings: defaultRecipe("slides").settings,
    });
    expect(await caller().slides({ documentId: pageId })).toMatchObject({
      state: "ready",
    });
  });
});

describe("a page no deck can be read from", () => {
  /** The page as if somebody had written `page` into it. */
  async function written(page: string) {
    const { pageId } = await makeSlides();
    h.blobs.set((await row(pageId)).storage_key, page);
    await q(`update documents set content_revision = 5 where id = $1`, [
      pageId,
    ]);
    return caller().slides({ documentId: pageId });
  }
  const own = async () => html((await makeSlides()).pageId);

  it("more than a deck can hold is said, not opened", async () => {
    const page = (await own()).replace(
      "</div></section>",
      `${"<p>a</p>".repeat(501)}</div></section>`
    );
    expect(page).toContain("<p>a</p>");
    expect(await written(page)).toMatchObject({ state: "too_large" });
  });

  it("a page of nothing but styles takes no time", async () => {
    const started = performance.now();
    expect(await written("<style>".repeat(270_000))).toMatchObject({
      state: "page_changed",
    });
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("an edit of the words of slides edited by hand", () => {
  it("is refused before it is filed, for an agent and for a person", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const edit = {
      userId: USER,
      documentId: pageId,
      ops: [{ op: "replace_text" as const, old: "Hire two", new: "Hire six" }],
    };
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moveSlide(deck, 0, 1),
    });
    const page = await html(pageId);
    const refused = { code: "BAD_REQUEST", message: STRUCTURE_WRITES_BODY };
    await expect(
      applyDocumentPatch({ ...edit, agentUserId: randomUUID() })
    ).rejects.toMatchObject(refused);
    await expect(suggestDocumentPatch(edit)).rejects.toMatchObject(refused);
    expect(
      await q(`select id from proposals where target_id = $1`, [pageId])
    ).toEqual([]);
    expect(await html(pageId)).toBe(page);
  });
});

describe("documents.pageLayout and documents.savePageLayout", () => {
  const PAGE = { type: "page", template: "report" } as const;
  async function makePage() {
    const { sourceId, pageId } = await makeFrom(PAGE);
    const read = await caller().pageLayout({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    return {
      sourceId,
      pageId,
      page: read.page as PageLayout,
      revision: read.revision,
    };
  }
  /** The block whose words hold these. */
  const saying = (page: PageLayout, words: string) =>
    blocksOf(page).find((b) => JSON.stringify(b).includes(words))!.id;
  /** "Hire two" beside "The terrace is ready". */
  const twoColumns = (page: PageLayout) =>
    moveBlock(page, saying(page, "Hire two"), {
      at: "block",
      id: saying(page, "The terrace"),
      side: "right",
    });

  it("reads a made page as sections, and writes nothing", async () => {
    const { pageId, page } = await makePage();
    expect(page.sections).toHaveLength(4);
    expect(await row(pageId)).toMatchObject({
      content_revision: 1,
      structure: null,
    });
  });

  it("saves the page and its structure together, and gives the same page back", async () => {
    const { pageId, page, revision } = await makePage();
    const next = twoColumns(page);
    expect(next).not.toBe(page);
    const save = (what: PageLayout) =>
      caller().savePageLayout({
        documentId: pageId,
        baseRevision: revision,
        page: what,
      });
    expect(await save(next)).toEqual({ revision: 2 });
    const after = await row(pageId);
    expect(after).toMatchObject({ content_revision: 2, structure: next });
    const body = await html(pageId);
    expect(body).toMatch(/class="row at-top many"/);
    expect(body.indexOf("Hire two")).toBeLessThan(body.indexOf(">Next<"));
    expect(await caller().pageLayout({ documentId: pageId })).toEqual({
      state: "ready",
      page: next,
      revision: 2,
    });
    // Another window still at the first revision writes nothing.
    await expect(save(page)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await html(pageId)).toBe(body);
  });

  it("HTML is words, and what is no page is refused", async () => {
    const { pageId, page, revision } = await makePage();
    const id = saying(page, "Hire two");
    const save = (what: unknown, baseRevision = revision) =>
      caller().savePageLayout({ documentId: pageId, baseRevision, page: what });
    await save(
      setWords(page, id, {
        field: "lines",
        lines: [
          {
            kind: "p",
            runs: [{ text: "<script>x</script>", href: "javascript:alert(1)" }],
          },
        ],
      })
    );
    const body = await html(pageId);
    expect(body).toContain("&lt;script&gt;");
    expect(body).not.toMatch(/<script|javascript:/);
    for (const bad of [
      { ...page, html: body },
      { kind: "slides" },
      "<p>",
      null,
    ])
      await expect(save(bad, revision + 1)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(await html(pageId)).toBe(body);
  });

  it("restoring a version brings back the page and what was placed on it", async () => {
    const { pageId, page, revision } = await makePage();
    await q(
      `update document_versions set created_at = now() - interval '1 day' where document_id = $1`,
      [pageId]
    );
    const mine = twoColumns(page);
    await caller().savePageLayout({
      documentId: pageId,
      baseRevision: revision,
      page: mine,
    });
    const versions = await q<{ id: string; structure: unknown }>(
      `select id, structure from document_versions where document_id = $1 order by version`,
      [pageId]
    );
    expect(versions.map((v) => v.structure)).toEqual([null, mine]);
    const restore = (versionId: string) =>
      handleDocumentRestore({
        id: randomUUID(),
        name: "document-restore",
        data: { documentId: pageId, versionId, userId: USER },
      } as never);
    await restore(versions[0]!.id);
    expect(await caller().pageLayout({ documentId: pageId })).toMatchObject({
      state: "ready",
      page,
    });
    await restore(versions[1]!.id);
    expect((await row(pageId)).structure).toEqual(mine);

    // A version whose structure is another kind's: the page is back to read,
    // the editor says so, and nothing is written over it.
    const wrong = { ...mine, kind: "slides" };
    await q(
      `update document_versions set structure = $2::jsonb where id = $1`,
      [versions[1]!.id, JSON.stringify(wrong)]
    );
    await restore(versions[0]!.id);
    await restore(versions[1]!.id);
    const now = await caller().pageLayout({ documentId: pageId });
    expect(now).toMatchObject({ state: "page_changed" });
    await expect(
      caller().savePageLayout({
        documentId: pageId,
        baseRevision: (now as { revision: number }).revision,
        page: mine,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row(pageId)).structure).toEqual(wrong);
  });

  it("neither editor opens, nor writes over, what the other one made", async () => {
    const made = await makePage();
    const slides = await makeSlides();
    expect(await caller().slides({ documentId: made.pageId })).toEqual({
      state: "not_slides",
    });
    expect(await caller().pageLayout({ documentId: slides.pageId })).toEqual({
      state: "not_a_page",
    });
    expect(await caller().pageLayout({ documentId: made.sourceId })).toEqual({
      state: "not_a_page",
    });
    await expect(
      caller().savePageLayout({
        documentId: slides.pageId,
        baseRevision: slides.revision,
        page: made.page,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await row(slides.pageId)).structure).toBeNull();
  });

  it("a page changed another way only reads, and is not written over", async () => {
    const { pageId, page } = await makePage();
    const { storage_key } = await row(pageId);
    h.blobs.set(
      storage_key,
      h.blobs.get(storage_key)!.replace("</main>", "<img src=x></main>")
    );
    await q(`update documents set content_revision = 2 where id = $1`, [
      pageId,
    ]);
    expect(await caller().pageLayout({ documentId: pageId })).toEqual({
      state: "page_changed",
      revision: 2,
    });
    await expect(
      caller().savePageLayout({ documentId: pageId, baseRevision: 2, page })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("what another kind of editor left there opens as a page, never a failure asked again and again", async () => {
    const made = await makePage();
    const slides = await makeSlides();
    const put = (id: string, structure: unknown) =>
      q(`update documents set structure = $2::jsonb where id = $1`, [
        id,
        JSON.stringify(structure),
      ]);
    for (const wrong of [
      slides.deck,
      // Only its kind tells: everything else is this very page.
      { ...made.page, kind: "slides" },
      { kind: "page", version: 9 },
      {},
    ]) {
      await put(made.pageId, wrong);
      expect(await caller().pageLayout({ documentId: made.pageId })).toEqual({
        state: "page_changed",
        revision: 1,
      });
      await expect(
        caller().savePageLayout({
          documentId: made.pageId,
          baseRevision: 1,
          page: made.page,
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect((await row(made.pageId)).structure).toEqual(wrong);
    }
    await put(slides.pageId, made.page);
    expect(await caller().slides({ documentId: slides.pageId })).toEqual({
      state: "page_changed",
      revision: 1,
    });
  });

  it("keeps a picture without where it was taken, and refuses what is no picture", async () => {
    const { pageId, page, revision } = await makePage();
    const chunk = (name: string, body: string) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length);
      return Buffer.concat([size, Buffer.from(name + body), Buffer.alloc(4)]);
    };
    const png = (...chunks: Buffer[]) =>
      `data:image/png;base64,${Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        ...chunks,
      ]).toString("base64")}`;
    const drawn = [chunk("IDAT", "drawn"), chunk("IEND", "")];
    const save = (src: string, baseRevision: number) => {
      const added = addBlock(
        page,
        { kind: "picture" },
        { at: "section", id: page.sections[0]!.id, end: "end" }
      )!;
      return caller().savePageLayout({
        documentId: pageId,
        baseRevision,
        page: updateBlocks(added.page, [added.id], (b) =>
          b.kind === "picture" ? { ...b, src } : b
        ),
      });
    };
    await save(
      png(chunk("IHDR", "size"), chunk("eXIf", "GPS 48.8 2.2"), ...drawn),
      revision
    );
    const clean = png(chunk("IHDR", "size"), ...drawn);
    expect(JSON.stringify((await row(pageId)).structure)).toContain(clean);
    const body = await html(pageId);
    expect(body).toContain(clean);
    const fake = `data:image/png;base64,${Buffer.from("<svg onload=x>").toString("base64")}`;
    await expect(save(fake, revision + 1)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await html(pageId)).toBe(body);
  });

  it("refuses an agent and who may only read, at both doors", async () => {
    const { pageId, page, revision } = await makePage();
    const viewer = await member("viewer");
    for (const extra of [
      { userId: viewer },
      { agentUserId: randomUUID() },
      { keyType: "is_internal" },
    ]) {
      const as = caller(extra);
      await expect(as.pageLayout({ documentId: pageId })).rejects.toMatchObject(
        { code: "FORBIDDEN" }
      );
      await expect(
        as.savePageLayout({
          documentId: pageId,
          baseRevision: revision,
          page: twoColumns(page),
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await row(pageId)).structure).toBeNull();
  });
});

describe("what a page was made from", () => {
  type Said = {
    id: string;
    source?: unknown;
    lines?: { runs: { text: string }[] }[];
  };
  const wordsOf = (b: Said) =>
    b.lines!.flatMap((l) => l.runs.map((r) => r.text));
  const typed = (id: string) => [
    { kind: "p" as const, runs: [{ text: `Mine, ${id}` }] },
  ];
  type PageVersion = {
    id: string;
    version: number;
    storage_key: string;
    checksum: string;
  };
  const versionsOf = (id: string) =>
    q<PageVersion>(
      `select id, version, storage_key, checksum from document_versions where document_id = $1 order by version`,
      [id]
    );
  const madeFromOf = async (pageId: string) =>
    (
      await q<{
        made: {
          recipe: PageRecipe;
          bases: { page: number; document: string; recipe: PageRecipe }[];
        };
      }>(`select metadata->'madeFrom' as made from documents where id = $1`, [
        pageId,
      ])
    )[0]!.made;
  /**
   * How the page as it stands was made: the document's text, and the recipe. A restored page is an
   * older version again, so the first version with this very body says when it
   * was made.
   */
  const baseOf = async (sourceId: string, pageId: string) => {
    const pages = await versionsOf(pageId);
    const now = pages.at(-1)!;
    const first = pages.find((v) => v.checksum === now.checksum)!;
    const { bases } = await madeFromOf(pageId);
    const base = bases.filter((b) => b.page <= first.version).at(-1)!;
    const kept = (await versionsOf(sourceId)).find(
      (v) => v.id === base.document
    )!;
    return { text: h.blobs.get(kept.storage_key)!, recipe: base.recipe };
  };
  const moveOn = async (sourceId: string, body: string) => {
    h.blobs.set(`${USER}/document/${sourceId}.md`, body);
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [sourceId]
    );
  };
  /** Every text typed in, by its id, against the page as it was made. */
  const traces = async (
    sourceId: string,
    pageId: string,
    now: Said[],
    made: Said[]
  ) => {
    const { text: base } = await baseOf(sourceId, pageId);
    expect(base).toBe(PLAN);
    expect(now.length).toBeGreaterThan(3);
    for (const text of now) {
      expect(wordsOf(text)).toEqual([`Mine, ${text.id}`]);
      const first = made.find((b) => b.id === text.id)!;
      expect(first.source).toBeDefined();
      for (const words of wordsOf(first)) expect(base).toContain(words);
    }
  };
  const input = async (pageId: string) => ({
    html: h.blobs.get((await versionsOf(pageId))[0]!.storage_key)!,
    recipe: (await madeFromOf(pageId)).recipe,
    title: "Plan",
    lang: "en" as const,
  });

  it("every text of a page typed in, the document rewritten: each still finds its words", async () => {
    const { sourceId, pageId } = await makeFrom({
      type: "page",
      template: "report",
    });
    const read = await caller().pageLayout({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    const texts = blocksOf(read.page as PageLayout).filter(
      (b) => "source" in b && b.source && "lines" in b
    );
    const page = texts.reduce(
      (p, b) => setWords(p, b.id, { field: "lines", lines: typed(b.id) }),
      read.page as PageLayout
    );
    await caller().savePageLayout({
      documentId: pageId,
      baseRevision: read.revision,
      page,
    });
    await moveOn(sourceId, "# Plan\n\nAnother text.\n");
    const saved = await caller().pageLayout({ documentId: pageId });
    if (saved.state !== "ready") throw new Error(saved.state);
    const ids = new Set(texts.map((b) => b.id));
    await traces(
      sourceId,
      pageId,
      blocksOf(saved.page as PageLayout).filter((b) => ids.has(b.id)) as Said[],
      blocksOf(pageFromMade(await input(pageId))!) as Said[]
    );
  });

  it("and of slides", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    // An object's id is its slide's own: the two together name it.
    const objects = (d: Deck) =>
      d.slides.flatMap((s) =>
        s.objects.map((o) => ({ ...o, id: `${s.id} ${o.id}` }))
      );
    let next = deck;
    for (const s of deck.slides)
      for (const o of s.objects)
        if (o.kind === "text" && o.source)
          next = setLines(next, s.id, o.id, typed(`${s.id} ${o.id}`));
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: next,
    });
    await moveOn(sourceId, "# Plan\n\nAnother text.\n");
    const saved = await caller().slides({ documentId: pageId });
    if (saved.state !== "ready") throw new Error(saved.state);
    const made = objects(deckFromMade(await input(pageId))!) as Said[];
    const ids = new Set(made.filter((o) => o.source).map((o) => o.id));
    await traces(
      sourceId,
      pageId,
      objects(saved.deck as Deck).filter(
        (o) => ids.has(o.id) && o.kind === "text"
      ) as Said[],
      made
    );
  });

  const ONE = { type: "page", template: "report" } as const;
  /** The page as it was first made, back again as its newest version. */
  const restoreFirst = async (pageId: string) =>
    handleDocumentRestore({
      id: randomUUID(),
      name: "document-restore",
      data: {
        documentId: pageId,
        versionId: (await versionsOf(pageId))[0]!.id,
        userId: USER,
      },
    } as never);
  it("made again, then the older one restored: it finds its own text and look", async () => {
    const { sourceId, pageId } = await makeFrom(ONE);
    const newer = "# Plan\n\n## Later\n\nAnother text.\n";
    await moveOn(sourceId, newer);
    // Another look, too: the older page can only be read back with its own.
    await caller().makePage({
      documentId: sourceId,
      ...ONE,
      settings: { theme: "ink" },
    });
    expect(await baseOf(sourceId, pageId)).toMatchObject({
      text: newer,
      recipe: { settings: { theme: "ink" } },
    });
    await restoreFirst(pageId);
    expect(await html(pageId)).toContain("The terrace is ready.");
    const base = await baseOf(sourceId, pageId);
    expect(base).toMatchObject({
      text: PLAN,
      recipe: { settings: { theme: "paper" } },
    });
    const made = {
      html: await html(pageId),
      title: "Plan",
      lang: "en" as const,
    };
    expect(pageFromMade({ ...made, recipe: base.recipe })).not.toBeNull();
    const latest = (await madeFromOf(pageId)).recipe;
    expect(pageFromMade({ ...made, recipe: latest })).toBeNull();
  });

  it("restored after another look, a page opens in the editor with its own", async () => {
    const { sourceId, pageId } = await makeFrom(ONE);
    const again = (settings: Record<string, string>) =>
      caller().makePage({ documentId: sourceId, ...ONE, settings });
    await again({ theme: "ink" });
    await again({ theme: "ink", width: "wide" });
    await restoreFirst(pageId);
    const read = await caller().pageLayout({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    expect((read.page as PageLayout).theme).toBe("paper");
    expect(JSON.stringify(read.page)).toContain("The terrace is ready.");
    // Saved, it stays in that look.
    await caller().savePageLayout({
      documentId: pageId,
      baseRevision: read.revision,
      page: read.page,
    });
    const saved = await caller().pageLayout({ documentId: pageId });
    expect(saved).toMatchObject({ state: "ready", page: { theme: "paper" } });
  });

  it("and slides", async () => {
    const { sourceId, pageId, deck } = await makeSlides();
    const { recipe } = await madeFromOf(pageId);
    await caller().makePage({
      documentId: sourceId,
      type: "slides",
      template: recipe.template,
      settings: { theme: "ink" },
    });
    const dark = await caller().slides({ documentId: pageId });
    expect(dark).toMatchObject({ state: "ready", deck: { theme: "ink" } });
    await restoreFirst(pageId);
    const read = await caller().slides({ documentId: pageId });
    expect(read).toMatchObject({
      state: "ready",
      deck: { theme: deck.theme },
    });
    expect(deck.theme).toBe("paper");
  });

  describe("an earlier version restored keeps what its style does not say", () => {
    const NOTED = `${PLAN}\nNotes: Mention the lease.\n`;
    const LEASE = "Mention the lease.";
    const FR = { type: "slides", template: "pitch", lang: "fr" } as const;

    it("slides made with notes, made again without, then the first restored: the notes are still printed", async () => {
      const { sourceId, pageId } = await makeFrom(
        { ...SLIDES, settings: { notes: true } },
        NOTED
      );
      expect(await html(pageId)).toContain(LEASE);
      await caller().makePage({
        documentId: sourceId,
        ...SLIDES,
        settings: { notes: false },
      });
      expect(await html(pageId)).not.toContain(LEASE);
      await restoreFirst(pageId);
      expect(await html(pageId)).toContain(LEASE);

      const read = await caller().slides({ documentId: pageId });
      if (read.state !== "ready") throw new Error(read.state);
      expect((read.deck as Deck).showNotes).toBe(true);
      await caller().saveSlides({
        documentId: pageId,
        baseRevision: read.revision,
        deck: read.deck,
      });
      expect(await html(pageId)).toContain(LEASE);
      expect(await html(pageId)).toContain("<aside");
      expect(await caller().slides({ documentId: pageId })).toMatchObject({
        state: "ready",
        deck: { showNotes: true },
      });
    });

    it("slides made in French, made again in English, then the first restored: still French", async () => {
      const { sourceId, pageId } = await makeFrom(FR);
      expect(await html(pageId)).toContain('<html lang="fr">');
      await caller().makePage({
        documentId: sourceId,
        ...SLIDES,
        lang: "en",
      });
      expect(await html(pageId)).toContain('<html lang="en">');
      await restoreFirst(pageId);

      const read = await caller().slides({ documentId: pageId });
      if (read.state !== "ready") throw new Error(read.state);
      expect((read.deck as Deck).lang).toBe("fr");
      await caller().saveSlides({
        documentId: pageId,
        baseRevision: read.revision,
        deck: read.deck,
      });
      expect(await html(pageId)).toContain('<html lang="fr">');
    });

    it("a page made in French, made again in English, then the first restored: still French", async () => {
      const { sourceId, pageId } = await makeFrom({ ...ONE, lang: "fr" });
      await caller().makePage({ documentId: sourceId, ...ONE, lang: "en" });
      await restoreFirst(pageId);

      const read = await caller().pageLayout({ documentId: pageId });
      if (read.state !== "ready") throw new Error(read.state);
      expect((read.page as PageLayout).lang).toBe("fr");
      await caller().savePageLayout({
        documentId: pageId,
        baseRevision: read.revision,
        page: read.page,
      });
      expect(await html(pageId)).toContain('<html lang="fr">');
    });
  });

  it("a style no recipe of the page gives is still left alone", async () => {
    const { sourceId, pageId } = await makeFrom(ONE);
    await caller().makePage({
      documentId: sourceId,
      ...ONE,
      settings: { theme: "ink" },
    });
    const { storage_key } = (await versionsOf(pageId))[0]!;
    h.blobs.set(
      storage_key,
      h.blobs.get(storage_key)!.replace("<style>", "<style>p{color:red}")
    );
    await restoreFirst(pageId);
    expect(await caller().pageLayout({ documentId: pageId })).toMatchObject({
      state: "page_changed",
    });
  });
});

describe("what a made page remembers it shows (documents.follows)", () => {
  type Record_ = {
    v: number;
    source: string;
    page: number;
    seen: { revision: number; version: string | null };
    from: Array<{ revision: number; version: string | null }>;
    known: string[];
    places: Record<
      string,
      Array<{ n: string; h: string; l: number; s: string; g?: true }>
    >;
  };
  const follows = async (id: string) =>
    (
      await q<{ follows: Record_ | null }>(
        `select follows from documents where id = $1`,
        [id]
      )
    )[0]!.follows;
  const versionFollows = async (id: string) =>
    (
      await q<{ version: number; follows: Record_ | null }>(
        `select version, follows from document_versions where document_id = $1 order by version`,
        [id]
      )
    ).map((v) => v.follows);
  /** The texts of a deck that show the document's words. */
  const sourced = (deck: Deck) =>
    deck.slides
      .flatMap((s) =>
        s.objects.flatMap((o) =>
          (o.kind === "text" || o.kind === "table") && o.source
            ? [`${s.id}/${o.id}`]
            : []
        )
      )
      .sort();
  const aged = (id: string) =>
    q(
      `update document_versions set created_at = now() - interval '1 day' where document_id = $1`,
      [id]
    );
  const typedOver = (deck: Deck, at: string) => {
    const [slide, object] = at.split("/") as [string, string];
    return setLines(deck, slide, object, [
      { kind: "p", runs: [{ text: "Typed instead." }] },
    ]);
  };

  it("is written when a page is made, holds no words, and names the document", async () => {
    const { sourceId, pageId, deck } = await makeSlides();
    const record = (await follows(pageId))!;
    expect(record).toMatchObject({
      v: 1,
      source: sourceId,
      page: 1,
      seen: { revision: 1 },
    });
    expect(record.seen.version).toEqual(expect.any(String));
    // Six paragraphs in the document, six texts of the deck that show them.
    expect(record.known).toHaveLength(6);
    expect(Object.keys(record.places).sort()).toEqual(sourced(deck));
    for (const paras of Object.values(record.places))
      expect(paras.every((p) => p.s === "f" && p.l >= 1)).toBe(true);
    expect(JSON.stringify(record)).not.toMatch(/terrace|Hire two|Opening/);
    // The document had no names: making the page named it.
    expect(
      (
        await q<{ n: string }>(
          `select count(*)::text as n from document_block_names where document_id = $1`,
          [sourceId]
        )
      )[0]!.n
    ).toBe("1");
    expect(await versionFollows(pageId)).toEqual([record]);
  });

  it("is kept true by a save, and each version keeps its own", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const made = (await follows(pageId))!;
    await aged(pageId);
    // Only its places change: every paragraph still follows.
    const moved = moveSlide(deck, 0, 1);
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moved,
    });
    const saved = (await follows(pageId))!;
    expect(saved).toMatchObject({
      page: 2,
      seen: { revision: 1, version: made.seen.version },
    });
    expect(saved.places).toEqual(made.places);
    expect(await versionFollows(pageId)).toEqual([made, saved]);

    // A text typed over is only here; its paragraph keeps its name.
    const [titleAt, bodyAt] = Object.keys(saved.places).filter((k) =>
      k.startsWith(`${deck.slides[1]!.id}/`)
    ) as [string, string];
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: 2,
      deck: typedOver(moved, bodyAt),
    });
    const typed = (await follows(pageId))!;
    expect(typed.page).toBe(3);
    expect(typed.places[bodyAt]!.map((p) => [p.n, p.s])).toEqual(
      made.places[bodyAt]!.map((p) => [p.n, "o"])
    );
    expect(typed.places[titleAt]).toEqual(saved.places[titleAt]);
    expect(
      Object.entries(typed.places)
        .filter(([k]) => k !== bodyAt)
        .every(([, paras]) => paras.every((p) => p.s === "f"))
    ).toBe(true);
  });

  it("a version restored brings its record back, for the revision it makes", async () => {
    const { pageId, deck, revision } = await makeSlides();
    const made = (await follows(pageId))!;
    await aged(pageId);
    const mine = typedOver(moveSlide(deck, 0, 1), Object.keys(made.places)[2]!);
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: mine,
    });
    const mineRecord = (await follows(pageId))!;
    const versions = await q<{ id: string }>(
      `select id from document_versions where document_id = $1 order by version`,
      [pageId]
    );
    const restore = (versionId: string) =>
      handleDocumentRestore({
        id: randomUUID(),
        name: "document-restore",
        data: { documentId: pageId, versionId, userId: USER },
      } as never);
    await restore(versions[0]!.id);
    expect(await follows(pageId)).toEqual({ ...made, page: 3 });
    await restore(versions[1]!.id);
    expect(await follows(pageId)).toEqual({ ...mineRecord, page: 4 });
  });

  it("is not trusted once it does not describe the page, and is then left out", async () => {
    const { pageId, deck, revision } = await makeSlides();
    // Somebody moved the page on without the record.
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [pageId]
    );
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision + 1,
      deck: moveSlide(deck, 0, 1),
    });
    expect(await follows(pageId)).toBeNull();
  });

  it("a page made again from its document has the record of the new page", async () => {
    const { sourceId, pageId } = await makeSlides();
    expect(await follows(pageId)).not.toBeNull();
    await caller().makePage({ documentId: sourceId, ...SLIDES });
    expect(await follows(pageId)).toMatchObject({ page: 2 });
  });

  it("never fails a make, nor a save", async () => {
    h.failNames = true;
    let made: Awaited<ReturnType<typeof makeSlides>>;
    try {
      made = await makeSlides();
    } finally {
      h.failNames = false;
    }
    expect(await follows(made.pageId)).toBeNull();
    const ok = await makeSlides();
    expect(await follows(ok.pageId)).not.toBeNull();
    h.failFollowsRead = true;
    try {
      const saved = await caller().saveSlides({
        documentId: ok.pageId,
        baseRevision: ok.revision,
        deck: moveSlide(ok.deck, 0, 1),
      });
      expect(saved.revision).toBe(2);
    } finally {
      h.failFollowsRead = false;
    }
    expect(await follows(ok.pageId)).toBeNull();
    expect((await row(ok.pageId)).structure).toEqual(moveSlide(ok.deck, 0, 1));
  });

  it("a page (not slides) remembers its blocks, and a save keeps the record", async () => {
    const { sourceId, pageId } = await makeFrom({
      type: "page",
      template: "report",
    });
    const read = await caller().pageLayout({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    const layout = read.page as PageLayout;
    const made = (await follows(pageId))!;
    expect(made).toMatchObject({ source: sourceId, page: 1 });
    expect(Object.keys(made.places).sort()).toEqual(
      blocksOf(layout)
        .flatMap((b) =>
          (b.kind === "text" || b.kind === "quote" || b.kind === "table") &&
          b.source
            ? [b.id]
            : []
        )
        .sort()
    );
    await caller().savePageLayout({
      documentId: pageId,
      baseRevision: read.revision,
      page: layout,
    });
    expect(await follows(pageId)).toEqual({ ...made, page: 2 });
  });

  it("names that are behind the document keep the old seen, and the save goes on", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    const made = (await follows(pageId))!;
    // The document moved without its names (a copy replaced the text).
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [sourceId]
    );
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moveSlide(deck, 0, 1),
    });
    const saved = (await follows(pageId))!;
    expect(saved.page).toBe(2);
    expect(saved.seen).toEqual(made.seen);
  });

  it("is in no event the page's create owes", async () => {
    const { pageId } = await makeSlides();
    const created = h.appended.filter(
      (e) => e.subjectId === pageId && e.type === "document.create.completed"
    );
    expect(created.length).toBeGreaterThan(0);
    expect(JSON.stringify(created)).not.toContain("follows");
  });
  it("the document moves while the page is open: the save says what the saver had, and the change stays newer", async () => {
    // Paragraphs of six words or more keep their name when they are reworded.
    const before =
      "# Plan\n\nWe open the new venue on the harbour this summer.\n\n## Why now\n\nThe terrace is ready and the kitchen passes its inspection on Monday.\n\n## Next\n\nWe hire two cooks and one manager before the doors open.\n";
    const { sourceId, pageId } = await makeFrom(SLIDES, before);
    const read = await caller().slides({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    const { deck, revision } = read as { deck: Deck; revision: number };
    const made = (await follows(pageId))!;
    // A person saves the document while the page is open.
    await db.transaction((tx) =>
      claimDocumentRevision(
        tx,
        sourceId,
        undefined,
        { authorKind: "user", authorId: USER },
        { content: before.replace("on Monday.", "on Friday evening.") }
      )
    );
    expect(
      (
        await q<{ content_revision: number }>(
          `select content_revision from documents where id = $1`,
          [sourceId]
        )
      )[0]!.content_revision
    ).toBe(2);
    // The page, which still shows the words it had, is saved.
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moveSlide(deck, 0, 1),
    });
    const saved = (await follows(pageId))!;
    expect(saved.page).toBe(2);
    // Its words are still the first revision's, and it says so.
    expect(saved.from).toEqual(made.from);
    expect(saved.seen).toEqual(made.seen);
    // Nothing of it is taken as handled: the same names, the same fingerprints.
    expect(saved.known).toEqual(made.known);
    expect(saved.places).toEqual(made.places);
    // So the changed paragraph is still newer than the page: the fingerprint
    // the document holds for its name is not the one the page remembers.
    const [names] = await q<{ blocks: Array<{ n: string; h: string }> }>(
      `select blocks from document_block_names where document_id = $1`,
      [sourceId]
    );
    const current = new Map(names!.blocks.map((b) => [b.n, b.h]));
    const newer = Object.values(saved.places)
      .flat()
      .filter(
        (p) => p.s === "f" && current.has(p.n) && current.get(p.n) !== p.h
      );
    expect(newer).toHaveLength(1);
  });
});
