/**
 * "USE THE NEWEST WORDS", through its REAL doors (`documents.pageSource`,
 * `documents.useNewestWords`) on PGlite with every @synap/database table:
 *   - a page that follows its document counts what changed in it, and one press
 *     brings the words in: an edited page swaps the paragraph's lines inside its
 *     text (place, size, colour and order stay), a never-edited page is drawn
 *     again and is the very page its template gives;
 *   - a text typed on the page never changes;
 *   - a record that does not describe the page, or names that do not describe
 *     the document, bring nothing;
 *   - a press over a page that moved, or whose document moved while it was
 *     worked out, is a conflict and writes nothing;
 *   - a second press, after a paragraph was removed, keeps the page's order.
 * The access rows (who reads releases only, who edits the page without reading
 * the document) are in `documents.make-page.pglite.test.ts`.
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
  /** Runs once, right after the press has read the document's names. */
  afterNames: null as null | (() => Promise<void>),
  /** Runs once, right before the Nth transaction opened after it is armed. */
  beforeTx: null as null | {
    nth: number;
    seen: number;
    run: () => Promise<void>;
  },
  /** The keys of every stored body read, in order. */
  downloaded: [] as string[],
  /** How many transactions had opened when `beforeTx` ran. */
  firedAt: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const real = drizzle(client, { schema });
  const db = new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop !== "transaction" || typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const armed = h.beforeTx;
        if (armed && ++armed.seen === armed.nth) {
          h.beforeTx = null;
          h.firedAt = armed.seen;
          await armed.run();
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    namesOfText: async (...args: unknown[]) => {
      const named = await (
        actual.namesOfText as (...a: unknown[]) => Promise<unknown>
      )(...args);
      const then = h.afterNames;
      h.afterNames = null;
      await then?.();
      return named;
    },
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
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
    downloadBuffer: async (key: string) => {
      h.downloaded.push(key);
      return Buffer.from(h.blobs.get(key) ?? "", "utf-8");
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
  duplicateSlide,
  moveObjects,
  moveSlide,
  setLines,
  type Deck,
} from "@synap-core/markdown-core/slides";
import { type PageRecipe } from "@synap-core/markdown-core/made-page";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { claimDocumentRevision, db } from "@synap/database";
import { renderPage } from "@synap-core/markdown-core/made-page";
import { renderDeck } from "@synap-core/markdown-core/slides";
import {
  bringWords,
  type CurrentParagraph,
} from "../services/make-page/compose-words.js";
import { textsOfDeck } from "../services/make-page/follows.js";
import { pageVariables } from "../services/make-page/make-page.js";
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
/** Paragraphs long enough to keep their names when reworded (six words or more). */
const OPEN =
  "We open the new venue on the harbour this summer with a small team.";
const TERRACE =
  "The terrace is ready and the kitchen passes its final inspection on Monday morning.";
const TERRACE_NOW =
  "The terrace is ready and the kitchen passes its final inspection on Friday evening.";
const TERRACE_LATER =
  "The terrace is ready and the kitchen passes its final inspection on Saturday evening at last.";
const HIRE =
  "We hire two cooks and one manager before the doors open to the public.";
const plan = (terrace: string, hire: string | null = HIRE) =>
  `# Plan\n\n${OPEN}\n\n## Why now\n\n${terrace}\n\n## Next\n${hire === null ? "" : `\n${hire}\n`}`;
const PLAN = plan(TERRACE);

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

type Follows = {
  page: number;
  seen: { revision: number; version: string | null };
  from: Array<{ revision: number; version: string | null }>;
  known: string[];
  places: Record<
    string,
    Array<{
      n: string;
      h: string;
      d: string;
      l: number;
      s: string;
      from: number;
    }>
  >;
};
const follows = async (id: string) =>
  (
    await q<{ follows: Follows | null }>(
      `select follows from documents where id = $1`,
      [id]
    )
  )[0]!.follows;

/** A person saves the document: its words, its revision and its names, as a save does. */
const editDocument = async (id: string, body: string) => {
  await db.transaction((tx) =>
    claimDocumentRevision(
      tx,
      id,
      undefined,
      { authorKind: "user", authorId: USER },
      // A checkpoint reads the text being replaced, so reworded paragraphs keep their names.
      { content: body, checkpoint: { message: "edit" } }
    )
  );
};
const docKey = (id: string) => `${USER}/document/${id}.md`;
const source = (pageId: string) => caller().pageSource({ documentId: pageId });
const press = (pageId: string, baseRevision: number) =>
  caller().useNewestWords({ documentId: pageId, baseRevision });
const revisionOf = async (id: string) => (await row(id)).content_revision;

const PLAN2 = plan(TERRACE_NOW);
/** The same document with the last paragraph gone and the terrace reworded again. */
const PLAN3 = plan(TERRACE_LATER, null);
const PLAN4 = plan(TERRACE_LATER);

/** Everything of a deck but the words of its texts. */
const bare = (deck: unknown) =>
  JSON.parse(
    JSON.stringify(deck, (key, value: unknown) =>
      key === "lines" ? "·" : value
    )
  ) as unknown;

describe("a page that follows its document: what changed, and the press", () => {
  it("an edited deck: the words go in inside their text, and nothing else moves", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    const slide = deck.slides[1]!;
    const mine = moveSlide(
      moveObjects(deck, slide.id, [slide.objects[0]!.id], 20, 10),
      0,
      1
    );
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: mine,
    });
    await editDocument(sourceId, PLAN2);
    expect((await source(pageId)).newest).toEqual({
      state: "ready",
      page: 2,
      texts: 1,
      left: 0,
      mayPress: true,
      added: 0,
      removed: 0,
    });
    const before = await caller().slides({ documentId: pageId });
    expect(await press(pageId, 2)).toEqual({ revision: 3, texts: 1, left: 0 });
    const after = await caller().slides({ documentId: pageId });
    if (before.state !== "ready" || after.state !== "ready") throw new Error();
    // Place, size, colour and order are as the person left them.
    expect(bare(after.deck)).toEqual(bare(before.deck));
    expect(JSON.stringify(after.deck)).toContain("Friday evening");
    expect(JSON.stringify(after.deck)).not.toContain("Monday morning");
    expect(await html(pageId)).toContain("Friday evening");
    // The record says which words these are, and nothing is left to bring.
    const record = (await follows(pageId))!;
    expect(record).toMatchObject({ page: 3, seen: { revision: 2 } });
    expect(record.from).toHaveLength(2);
    expect(
      Object.values(record.places)
        .flat()
        .filter((p) => p.from === 1)
    ).toHaveLength(1);
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      texts: 0,
    });
    // The page as it stood is in its history.
    const kept = await q<{ message: string | null }>(
      `select message from document_versions where document_id = $1`,
      [pageId]
    );
    expect(kept.some((v) => v.message?.includes("newest words"))).toBe(true);
  });

  it("a text typed on the page never changes, and is not counted", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    const made = (await follows(pageId))!;
    // Type over the text that shows the terrace.
    const terrace = deck.slides.flatMap((sl) =>
      sl.objects.flatMap((o) =>
        o.kind === "text" && JSON.stringify(o.lines).includes("The terrace")
          ? [`${sl.id}/${o.id}`]
          : []
      )
    )[0]!;
    expect(made.places[terrace]).toBeDefined();
    const [slideId, objectId] = terrace.split("/") as [string, string];
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: setLines(deck, slideId, objectId, [
        { kind: "p", runs: [{ text: "Typed instead." }] },
      ]),
    });
    // The document moves on that very paragraph, and on another.
    await editDocument(
      sourceId,
      PLAN2.replace("We hire two cooks", "We hire six cooks")
    );
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      texts: 1,
    });
    await press(pageId, 2);
    const page = await html(pageId);
    expect(page).toContain("Typed instead.");
    expect(page).toContain("We hire six cooks");
    expect(page).not.toContain("Friday evening");
    const record = (await follows(pageId))!;
    expect(record.places[terrace]!.every((p) => p.s === "o")).toBe(true);
  });

  it("a page never edited is drawn again: the very page its template gives", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      page: 1,
      texts: 1,
    });
    expect(await press(pageId, 1)).toEqual({ revision: 2, texts: 1, left: 0 });
    const [page] = await q<{
      metadata: {
        madeFrom: {
          recipe: PageRecipe;
          lang: "en" | "fr";
          pageRevision: number;
        };
      };
      updated_at: Date;
      structure: unknown;
    }>(
      `select metadata, structure, (select updated_at from documents where id = $2) as updated_at from documents where id = $1`,
      [pageId, sourceId]
    );
    const expected = renderPage({
      title: "Plan",
      markdown: PLAN2,
      recipe: page!.metadata.madeFrom.recipe,
      variables: await pageVariables({
        userId: USER,
        updatedAt: page!.updated_at,
      }),
      lang: page!.metadata.madeFrom.lang,
    });
    expect(await html(pageId)).toBe(expected);
    // Still the template's page, not one edited by hand.
    expect(page!.structure).toBeNull();
    expect(page!.metadata.madeFrom.pageRevision).toBe(2);
    expect(
      await caller().makePage({ documentId: sourceId, ...SLIDES })
    ).toMatchObject({ outcome: "regenerated" });
  });

  it("a second press, after a paragraph was removed, keeps the page's own order", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    await press(pageId, 1);
    await editDocument(sourceId, PLAN3);
    expect((await source(pageId)).newest).toEqual({
      state: "ready",
      page: 2,
      texts: 1,
      left: 0,
      mayPress: true,
      added: 0,
      removed: 1,
    });
    expect(await press(pageId, 2)).toEqual({ revision: 3, texts: 1, left: 0 });
    const [meta] = await q<{
      metadata: { madeFrom: { recipe: PageRecipe; lang: "en" | "fr" } };
      updated_at: Date;
    }>(
      `select metadata, (select updated_at from documents where id = $2) as updated_at from documents where id = $1`,
      [pageId, sourceId]
    );
    // The paragraph the document lost is still on the page, where it was.
    expect(await html(pageId)).toBe(
      renderPage({
        title: "Plan",
        markdown: PLAN4,
        recipe: meta!.metadata.madeFrom.recipe,
        variables: await pageVariables({
          userId: USER,
          updatedAt: meta!.updated_at,
        }),
        lang: meta!.metadata.madeFrom.lang,
      })
    );
    expect((await follows(pageId))!.from).toHaveLength(3);
  });

  it("a paragraph's words that cannot be read are never guessed", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    await press(pageId, 1);
    await editDocument(sourceId, PLAN3);
    // The version the lost paragraph's words come from is no longer kept.
    await q(
      `update documents set follows = jsonb_set(follows, '{from,0,version}', 'null') where id = $1`,
      [pageId]
    );
    const page = await html(pageId);
    expect((await source(pageId)).newest).toEqual({ state: "unavailable" });
    await expect(press(pageId, 2)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await html(pageId)).toBe(page);
    expect(await revisionOf(pageId)).toBe(2);
  });

  it("a record that does not describe the page is not trusted", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    // Somebody moved the page on without the record.
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [pageId]
    );
    const page = await html(pageId);
    expect((await source(pageId)).newest).toBeNull();
    await expect(press(pageId, 2)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await html(pageId)).toBe(page);
  });

  it("names that do not describe the document bring nothing, and write nothing", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    // A copy replaced the text without the names: its fingerprint is not theirs.
    h.blobs.set(docKey(sourceId), PLAN2);
    await q(
      `update documents set content_revision = content_revision + 1 where id = $1`,
      [sourceId]
    );
    const page = await html(pageId);
    expect((await source(pageId)).newest).toEqual({ state: "unavailable" });
    await expect(press(pageId, 1)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await html(pageId)).toBe(page);
    expect(await revisionOf(pageId)).toBe(1);
  });

  it("a press over a page saved meanwhile is a conflict, and writes nothing", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    await editDocument(sourceId, PLAN2);
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: moveSlide(deck, 0, 1),
    });
    const page = await html(pageId);
    await expect(press(pageId, revision)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await html(pageId)).toBe(page);
    expect(await revisionOf(pageId)).toBe(2);
  });

  it("a document that moves while the press is worked out: a conflict, nothing half written", async () => {
    for (const moved of ["revision", "words"] as const) {
      const { sourceId, pageId } = await makeFrom(SLIDES);
      await editDocument(sourceId, PLAN2);
      const page = await html(pageId);
      h.afterNames = async () => {
        if (moved === "revision") await editDocument(sourceId, PLAN3);
        // A copy replaces the words without a new revision.
        else h.blobs.set(docKey(sourceId), `${PLAN2}\nMore.\n`);
      };
      await expect(press(pageId, 1)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      h.afterNames = null;
      expect(await html(pageId)).toBe(page);
      expect(await revisionOf(pageId)).toBe(1);
      expect((await follows(pageId))!.from).toHaveLength(1);
    }
  });

  it("a copy that replaces the words without a new revision, after they were read: a conflict, nothing written", async () => {
    // What a linked pod's copy does: the body and the row's stamp move, the
    // revision does not. `same` leaves the bytes as they were, so only the
    // row tells (the fingerprint cannot); `other` brings different words.
    for (const landing of ["same", "other"] as const) {
      for (const page of ["unedited", "edited"] as const) {
        let sourceId: string;
        let pageId: string;
        let base = 1;
        if (page === "unedited") {
          ({ sourceId, pageId } = await makeFrom(SLIDES));
        } else {
          const made = await makeSlides();
          ({ sourceId, pageId } = made);
          await caller().saveSlides({
            documentId: pageId,
            baseRevision: made.revision,
            deck: moveSlide(made.deck, 0, 1),
          });
          base = made.revision + 1;
        }
        await editDocument(sourceId, PLAN2);
        const revisionBefore = await revisionOf(sourceId);
        const htmlBefore = await html(pageId);
        const recordBefore = await follows(pageId);
        h.firedAt = 0;
        // The press opens its transactions in this order: the version it keeps
        // of the document, then its own write. The copy lands between them.
        h.beforeTx = {
          nth: 2,
          seen: 0,
          run: async () => {
            if (landing === "other") h.blobs.set(docKey(sourceId), PLAN3);
            await q(
              `update documents set updated_at = updated_at + interval '1 second', size = size + 1 where id = $1`,
              [sourceId]
            );
          },
        };
        await expect(press(pageId, base)).rejects.toMatchObject({
          code: "CONFLICT",
        });
        h.beforeTx = null;
        expect(h.firedAt).toBe(2);
        expect(await revisionOf(sourceId)).toBe(revisionBefore);
        expect(await html(pageId)).toBe(htmlBefore);
        expect(await revisionOf(pageId)).toBe(base);
        expect(await follows(pageId)).toEqual(recordBefore);
      }
    }
  });

  it("a save that did not know the text it replaced: the reworded paragraph is removed and new, and nothing replaces it", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    // A first save by the same person makes them the author of the last
    // version, so the next one cuts no checkpoint and reads no pre-image.
    const CLOSING =
      "\nThe doors open to the public at the end of the summer season.\n";
    await editDocument(sourceId, PLAN + CLOSING);
    // No checkpoint and no text before: the save cannot say which paragraph
    // became which, so a reworded one keeps no name (an identical one does).
    await db.transaction((tx) =>
      claimDocumentRevision(
        tx,
        sourceId,
        undefined,
        { authorKind: "user", authorId: USER },
        { content: PLAN2 + CLOSING }
      )
    );
    const page = await html(pageId);
    // The closing paragraph is new; the reworded terrace is removed and new.
    expect((await source(pageId)).newest).toEqual({
      state: "ready",
      page: 1,
      texts: 0,
      left: 0,
      mayPress: true,
      added: 2,
      removed: 1,
    });
    // Nothing is counted as changed, so nothing is brought over the old words.
    expect(await press(pageId, 1)).toMatchObject({ texts: 0 });
    expect(await html(pageId)).toBe(page);
    expect(await html(pageId)).not.toContain("Friday evening");
  });

  /** The slide showing the terrace, and its text object. */
  const terraceOf = (deck: Deck) => {
    const slide = deck.slides.find((sl) =>
      sl.objects.some(
        (o) =>
          o.kind === "text" && JSON.stringify(o.lines).includes("The terrace")
      )
    )!;
    const object = slide.objects.find(
      (o) =>
        o.kind === "text" && JSON.stringify(o.lines).includes("The terrace")
    )!;
    return { slide, object };
  };
  const said = (deck: unknown, words: string) =>
    (JSON.stringify(deck).match(new RegExp(words, "g")) ?? []).length;

  it("a duplicated slide follows too: the words come into both", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    const dup = duplicateSlide(deck, terraceOf(deck).slide.id)!;
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: dup.deck,
    });
    await editDocument(sourceId, PLAN2);
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      texts: 2,
      left: 0,
    });
    expect(await press(pageId, revision + 1)).toMatchObject({
      texts: 2,
      left: 0,
    });
    const after = await caller().slides({ documentId: pageId });
    if (after.state !== "ready") throw new Error(after.state);
    expect(said(after.deck, "Friday evening")).toBe(2);
    expect(said(after.deck, "Monday morning")).toBe(0);
  });

  it("a copy typed over never blocks the paragraph in the other slide", async () => {
    const { sourceId, pageId, deck, revision } = await makeSlides();
    const dup = duplicateSlide(deck, terraceOf(deck).slide.id)!;
    const copy = terraceOf({
      ...dup.deck,
      slides: dup.deck.slides.filter((sl) => sl.id === dup.id),
    });
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision,
      deck: dup.deck,
    });
    // Somebody types over the copy's text, and saves.
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: revision + 1,
      deck: setLines(dup.deck, copy.slide.id, copy.object.id, [
        { kind: "p", runs: [{ text: "Typed instead." }] },
      ]),
    });
    await editDocument(sourceId, PLAN2);
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      texts: 1,
      left: 0,
    });
    expect(await press(pageId, revision + 2)).toMatchObject({ texts: 1 });
    const after = await caller().slides({ documentId: pageId });
    if (after.state !== "ready") throw new Error(after.state);
    expect(said(after.deck, "Friday evening")).toBe(1);
    expect(said(after.deck, "Typed instead")).toBe(1);
  });

  it("nothing changed: the line is answered from the names, without reading the text", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    h.downloaded.length = 0;
    expect((await source(pageId)).newest).toMatchObject({
      state: "ready",
      texts: 0,
      left: 0,
      added: 0,
      removed: 0,
    });
    expect(h.downloaded).not.toContain(docKey(sourceId));
    // A paragraph added in the document is counted from the names too.
    await editDocument(
      sourceId,
      `${PLAN}\nA closing line long enough to keep a name.\n`
    );
    h.downloaded.length = 0;
    expect((await source(pageId)).newest).toMatchObject({
      texts: 0,
      added: 1,
    });
    expect(h.downloaded).not.toContain(docKey(sourceId));
    // A change of words is not "nothing changed": the text is read and drawn.
    await editDocument(sourceId, PLAN2);
    h.downloaded.length = 0;
    expect((await source(pageId)).newest).toMatchObject({ texts: 1 });
    expect(h.downloaded).toContain(docKey(sourceId));
  });

  it("a copy that moved the document's row without a revision is not taken for 'nothing changed'", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    // A linked pod's copy: other words, the same revision, the row moved.
    h.blobs.set(docKey(sourceId), PLAN2);
    await q(
      `update documents set updated_at = now() + interval '1 hour', size = size + 1 where id = $1`,
      [sourceId]
    );
    expect((await source(pageId)).newest).toEqual({ state: "unavailable" });
    // A rename moves the row too, and the words are the same: the text is read.
    const other = await makeFrom(SLIDES);
    await q(
      `update documents set updated_at = now() + interval '1 hour' where id = $1`,
      [other.sourceId]
    );
    h.downloaded.length = 0;
    expect((await source(other.pageId)).newest).toMatchObject({
      state: "ready",
      texts: 0,
    });
    expect(h.downloaded).toContain(docKey(other.sourceId));
  });

  it("the answer says who may press: anybody the press would accept, and nobody it would refuse", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    const member = async (role: "editor" | "viewer") => {
      const who = randomUUID();
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [who, `${who}@x.test`]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), WS, who, role]
      );
      return caller({ userId: who });
    };
    const mayPress = async (call: ReturnType<typeof caller>) =>
      (await call.pageSource({ documentId: pageId })).newest;
    expect(await mayPress(caller())).toMatchObject({ mayPress: true });
    // Not the page's owner, but an editor of its space: the press accepts them.
    const editor = await member("editor");
    expect(await mayPress(editor)).toMatchObject({ mayPress: true });
    await expect(
      editor.useNewestWords({ documentId: pageId, baseRevision: 1 })
    ).resolves.toMatchObject({ texts: 1 });
    // A viewer is told the count, and the press would refuse them.
    const { sourceId: s2, pageId: p2 } = await makeFrom(SLIDES);
    await editDocument(s2, PLAN2);
    const viewer = await member("viewer");
    expect((await viewer.pageSource({ documentId: p2 })).newest).toMatchObject({
      state: "ready",
      mayPress: false,
    });
    await expect(
      viewer.useNewestWords({ documentId: p2, baseRevision: 1 })
    ).rejects.toBeDefined();
    // An agent never presses.
    expect(
      (
        await caller({ agentUserId: randomUUID() }).pageSource({
          documentId: p2,
        })
      ).newest
    ).toMatchObject({ mayPress: false });
  });

  it("a page that follows nothing says nothing, and an agent may not press", async () => {
    const { sourceId, pageId } = await makeFrom(SLIDES);
    await editDocument(sourceId, PLAN2);
    await expect(
      caller({ agentUserId: randomUUID() }).useNewestWords({
        documentId: pageId,
        baseRevision: 1,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await q(`update documents set follows = null where id = $1`, [pageId]);
    expect((await source(pageId)).newest).toBeNull();
  });
});

describe("what it costs to bring words in", () => {
  it("drawing and printing, for 1 and for 50 changed paragraphs of a long document", async () => {
    const long =
      "# Plan\n\n" +
      Array.from(
        { length: 90 },
        (_, i) =>
          `## Part ${i}\n\nA paragraph of part ${i}, with some words in it.\n\nAnd a second one for part ${i}.\n\n`
      ).join("");
    const { sourceId, pageId } = await makeFrom(SLIDES, long);
    const record = (await follows(pageId))!;
    const read = await caller().slides({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    const [meta] = await q<{ metadata: { madeFrom: { recipe: PageRecipe } } }>(
      `select metadata from documents where id = $1`,
      [pageId]
    );
    const recipe = meta!.metadata.madeFrom.recipe;
    const texts = Object.entries(record.places).map(([at]) => at);
    const names = (count: number) =>
      texts
        .filter((_, i) => i % Math.floor(texts.length / count) === 0)
        .slice(0, count)
        .map((at) => record.places[at]!.find((p) => p.s === "f")!.n);
    const measured: Record<number, number> = {};
    for (const count of [1, 50]) {
      const changed = names(count);
      const current = new Map<string, CurrentParagraph>(
        [
          ...new Set(
            Object.values(record.places)
              .flat()
              .map((p) => p.n)
          ),
        ].map((n): [string, CurrentParagraph] => [
          n,
          {
            n,
            h: changed.includes(n) ? `new-${n}` : "same",
            markdown: changed.includes(n)
              ? `Words of ${n}, changed.`
              : "Unchanged.",
          },
        ])
      );
      // The paragraphs that did not change keep the fingerprint the page has.
      for (const p of Object.values(record.places).flat())
        if (!changed.includes(p.n)) current.get(p.n)!.h = p.h;
      const started = performance.now();
      const brought = bringWords({
        places: record.places as never,
        texts: textsOfDeck(read.deck as Deck),
        current,
        draw: {
          title: "Plan",
          recipe,
          variables: { owner: null, date: null },
          lang: "en",
        },
        fromIndex: 1,
      })!;
      const deck = structuredClone(read.deck as Deck);
      for (const [at, words] of brought.texts) {
        const [slideId, objectId] = at.split("/") as [string, string];
        const object = deck.slides
          .find((sl) => sl.id === slideId)!
          .objects.find((o) => o.id === objectId)!;
        if (object.kind === "text") object.lines = words.lines!;
      }
      renderDeck(deck);
      measured[count] = Math.round(performance.now() - started);
      expect(brought.texts.size).toBe(count);
    }
    // Numbers for the reader of the log; the bound only catches a blow-up.
    console.log(
      `newest words, ${texts.length} texts: 1 changed ${measured[1]} ms, 50 changed ${measured[50]} ms`
    );
    expect(measured[50]!).toBeLessThan(10_000);
    expect(sourceId).toBeTruthy();
  }, 120_000);
});

/** A word no other part uses: letters only, a different one for each `i` and `k`. */
const uniq = (i: number, k: number) =>
  i
    .toString(26)
    .replace(/\d/g, (d) => "qrstuvwxyz"[Number(d)]!)
    .padStart(3, "a") + "abcdefghij"[k];
/**
 * The first paragraph of part `i`: nine words of its own, so that no other
 * paragraph looks like it (two look-alikes cannot be told apart when one is
 * reworded, and the names then say removed and new, as they should).
 */
const lead = (i: number, word: string) =>
  `${Array.from({ length: 9 }, (_, k) => uniq(i, k)).join(" ")} with ${word} words in it.`;
/** A long document: `parts` headings, two paragraphs under each. */
const longDocument = (parts: number, word = "some") =>
  "# Plan\n\n" +
  Array.from(
    { length: parts },
    (_, i) =>
      `## Part ${i}\n\n${lead(i, word)}\n\n${Array.from({ length: 9 }, (_, k) => uniq(i, k + 1)).join(" ")} closes part ${i}.\n\n`
  ).join("");

describe("at the limit of what a deck holds", () => {
  // The slides editor reads a deck of at most 200 slides, 200 objects a slide
  // and 1,000,000 characters of JSON (`readDeck`); a page drawn past that is
  // opened as a page there ("too_large"), as before the newest words.
  const fits = async (parts: number) => {
    const { pageId } = await makeFrom(SLIDES, longDocument(parts));
    return (await caller().slides({ documentId: pageId })).state === "ready";
  };
  const largest = async () => {
    let [low, high] = [90, 400];
    expect(await fits(low)).toBe(true);
    expect(await fits(high)).toBe(false);
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (await fits(mid)) low = mid;
      else high = mid;
    }
    return low;
  };

  it("the largest deck a person can edit: the press brings every changed paragraph", async () => {
    const parts = await largest();
    console.log(`newest words: the largest deck holds ${parts} parts`);
    const text = longDocument(parts);
    const { sourceId, pageId } = await makeFrom(SLIDES, text);
    const read = await caller().slides({ documentId: pageId });
    if (read.state !== "ready") throw new Error(read.state);
    // The person moves a slide: the page is edited by hand.
    await caller().saveSlides({
      documentId: pageId,
      baseRevision: read.revision,
      deck: moveSlide(read.deck as Deck, 0, 1),
    });
    const base = read.revision + 1;
    // Fifty paragraphs are reworded, a little shorter, so the deck still fits.
    const changed = Array.from(
      { length: 50 },
      (_, i) => i * Math.floor(parts / 50)
    );
    let reworded = text;
    for (const i of changed)
      reworded = reworded.replace(lead(i, "some"), lead(i, "few"));
    await editDocument(sourceId, reworded);
    expect((await source(pageId)).newest).toEqual({
      state: "ready",
      page: base,
      texts: changed.length,
      left: 0,
      mayPress: true,
      added: 0,
      removed: 0,
    });
    expect(await press(pageId, base)).toEqual({
      revision: base + 1,
      texts: changed.length,
      left: 0,
    });
    const after = await caller().slides({ documentId: pageId });
    if (after.state !== "ready") throw new Error(after.state);
    expect(JSON.stringify(after.deck)).toContain(lead(0, "few"));
    expect(JSON.stringify(after.deck)).not.toContain(lead(0, "some"));
  }, 300_000);

  it("past it: the page opens as a page in the editor, and the line and the press still work", async () => {
    const parts = (await largest()) + 20;
    const text = longDocument(parts);
    const { sourceId, pageId } = await makeFrom(SLIDES, text);
    expect((await caller().slides({ documentId: pageId })).state).toBe(
      "too_large"
    );
    await editDocument(sourceId, text.replace(lead(3, "some"), lead(3, "few")));
    expect((await source(pageId)).newest).toEqual({
      state: "ready",
      page: 1,
      texts: 1,
      left: 0,
      mayPress: true,
      added: 0,
      removed: 0,
    });
    expect(await press(pageId, 1)).toEqual({ revision: 2, texts: 1, left: 0 });
    expect(await html(pageId)).toContain(lead(3, "few"));
  }, 300_000);
});
