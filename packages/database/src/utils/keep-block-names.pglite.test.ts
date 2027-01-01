/**
 * REAL-POSTGRES (PGlite) test: a save keeps the names of a document's
 * paragraphs (`claimDocumentRevision` → `keep-block-names.ts`).
 *
 * Pinned: the names and the text belong to one revision; a document already
 * here is named at its first change; a restore brings removed names back; a
 * save that read its text before another one won does not match against it; a
 * refused save leaves the names alone; a failure to keep them never fails the
 * save, and the next save does not trust the row left behind; only markdown
 * has names.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";

const blobs = vi.hoisted(() => new Map<string, Buffer>());
const reads = vi.hoisted(() => ({ fail: false }));

vi.mock("@synap/storage", () => ({
  storage: {
    upload: async (key: string, content: string | Buffer) => {
      blobs.set(key, Buffer.from(content));
      return { path: key, url: key, size: 0, checksum: "" };
    },
    downloadBuffer: async (key: string) => {
      const blob = blobs.get(key);
      if (!blob || reads.fail) throw new Error("no blob");
      return blob;
    },
    buildPath: (...parts: string[]) => parts.join("/"),
  },
}));

import { fileChecksum } from "@synap/storage/checksum";
import { documents, documentVersions } from "../schema/documents.js";
import type { StoredBlockName } from "../schema/document-block-names.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import {
  claimDocumentRevision,
  DocumentRevisionConflictError,
  readTextBeforeSave,
  type ClaimDocumentRevisionOptions,
} from "./claim-document-revision.js";

const MIGRATION = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/0617_document_block_names.sql"
  ),
  "utf8"
);

const ROAD =
  "The road to the harbour was closed all winter because the bridge needed new beams.";
const BAKER =
  "Every morning the baker opens at six and sells the first loaves to the night nurses.";
const TRAIN =
  "Nobody remembers who painted the station, yet each train driver slows down to look.";
const LATER = BAKER.replace("six", "seven");
const text = (...blocks: string[]) => blocks.join("\n\n");

let pg: PGlite;
let db: ReturnType<typeof drizzle>;
const PERSON = { authorKind: "user" as const, authorId: "user-1" };

beforeAll(async () => {
  pg = new PGlite();
  db = drizzle(pg);
  await pg.exec(pgliteTableDdl(documents));
  await pg.exec(pgliteTableDdl(documentVersions));
  await pg.exec(MIGRATION);
}, 120_000);

async function seed(content: string, type = "markdown") {
  const id = randomUUID();
  const key = `u/${id}`;
  blobs.set(key, Buffer.from(content));
  await db.insert(documents).values({
    id,
    userId: "user-1",
    title: "t",
    type,
    mimeType: "text/markdown",
    storageKey: key,
  });
  await db.insert(documentVersions).values({
    documentId: id,
    version: 1,
    content,
    checksum: fileChecksum(content),
    author: "user",
    authorId: "user-1",
  });
  return id;
}

const claim = (
  id: string,
  base: number | undefined,
  options: ClaimDocumentRevisionOptions
) =>
  db.transaction((tx) =>
    claimDocumentRevision(
      tx as unknown as Parameters<typeof claimDocumentRevision>[0],
      id,
      base,
      PERSON,
      options
    )
  );

async function readNow(id: string) {
  const { rows } = await pg.query<{
    type: string;
    storage_key: string;
    content_revision: number;
  }>(
    `select type, storage_key, content_revision from documents where id = $1`,
    [id]
  );
  const row = rows[0]!;
  return readTextBeforeSave({
    type: row.type,
    storageKey: row.storage_key,
    contentRevision: row.content_revision,
  });
}

/** A person's save, the way `documents.update` makes it. */
const save = async (id: string, content: string) =>
  claim(id, undefined, { content, textBefore: await readNow(id) });

async function row(id: string) {
  const { rows } = await pg.query<{
    content_revision: number;
    content_checksum: string;
    blocks: StoredBlockName[];
    retired: StoredBlockName[];
  }>(`select * from document_block_names where document_id = $1`, [id]);
  return rows[0];
}
const namesOf = async (id: string) =>
  ((await row(id))?.blocks ?? []).map((b) => b.n);

describe("a save keeps the names of a document's paragraphs", () => {
  it("names a document already here at its first change, then follows it", async () => {
    const id = await seed(text(ROAD, BAKER));
    expect(await row(id)).toBeUndefined();
    await save(id, text(TRAIN, ROAD, BAKER));
    const [train, road, baker] = await namesOf(id);
    await save(id, text(LATER, TRAIN, ROAD));
    expect(await namesOf(id)).toEqual([baker, train, road]);
    const stored = (await row(id))!;
    expect(stored.content_revision).toBe(3);
    expect(stored.content_checksum).toBe(
      fileChecksum(text(LATER, TRAIN, ROAD))
    );
    // No text in the row.
    expect(JSON.stringify(stored)).not.toMatch(/baker|station|harbour/i);
  });

  it("a restore brings a removed paragraph's name back", async () => {
    const id = await seed(text(ROAD, BAKER));
    await save(id, text(ROAD, BAKER, TRAIN));
    const before = await namesOf(id);
    await save(id, ROAD);
    expect((await row(id))!.retired.map((r) => r.n)).toEqual(before.slice(1));
    await claim(id, undefined, {
      content: text(ROAD, BAKER, TRAIN),
      checkpoint: { message: "Restored from version 1" },
    });
    expect(await namesOf(id)).toEqual(before);
    expect((await row(id))!.retired).toEqual([]);
  });

  it("a checkpointed write needs no text from its caller", async () => {
    const id = await seed(text(ROAD, BAKER));
    const edit = { checkpoint: { message: "AI edit accepted" } };
    await claim(id, 1, { ...edit, content: text(ROAD, BAKER, TRAIN) });
    const before = await namesOf(id);
    expect(before).toHaveLength(3);
    await claim(id, 2, { ...edit, content: text(ROAD, LATER, TRAIN) });
    expect(await namesOf(id)).toEqual(before);
  });

  it("two people at once: the names follow the text that won", async () => {
    const id = await seed(text(ROAD, BAKER));
    await save(id, text(ROAD, BAKER));
    const [road, baker] = await namesOf(id);
    // Both read revision 2. The first one wins and moves it on.
    const both = await readNow(id);
    await claim(id, 2, { content: text(ROAD, TRAIN), textBefore: both });
    const won = await row(id);
    const train = (await namesOf(id))[1]!;
    expect(train).not.toBe(baker);
    // The second, refused on its base: the names stay those of the winner.
    await expect(
      claim(id, 2, { content: text(ROAD, LATER), textBefore: both })
    ).rejects.toBeInstanceOf(DocumentRevisionConflictError);
    expect(await row(id)).toEqual(won);
    // The second, unchecked: its stale text is not matched against.
    await claim(id, undefined, {
      content: text(ROAD, LATER),
      textBefore: both,
    });
    const after = await namesOf(id);
    expect(after[0]).toBe(road);
    expect([baker, train]).not.toContain(after[1]);
    expect((await row(id))!.content_revision).toBe(4);
  });

  it("a failure never fails the save, and the row left behind is not trusted", async () => {
    const id = await seed(text(ROAD, BAKER));
    await save(id, text(ROAD, BAKER));
    const [road, baker] = await namesOf(id);
    await pg.exec(`alter table document_block_names add constraint broken
      check (content_revision < 3) not valid`);
    try {
      const saved = await save(id, text(ROAD, TRAIN));
      expect(saved.revision).toBe(3);
    } finally {
      await pg.exec(
        `alter table document_block_names drop constraint if exists broken`
      );
    }
    expect((await readNow(id))!).toEqual({
      revision: 3,
      content: text(ROAD, TRAIN),
    });
    expect((await row(id))!.content_revision).toBe(2);
    // BAKER was replaced meanwhile: a likeness to it gives nothing back.
    await save(id, text(ROAD, LATER));
    const after = await namesOf(id);
    expect(after[0]).toBe(road);
    expect(after[1]).not.toBe(baker);
    expect((await row(id))!.content_revision).toBe(4);
  });

  it("a text that cannot be read first does not stop the save", async () => {
    const id = await seed(text(ROAD, BAKER));
    await save(id, text(ROAD, BAKER));
    const [road, baker] = await namesOf(id);
    reads.fail = true;
    try {
      await save(id, text(BAKER, ROAD));
    } finally {
      reads.fail = false;
    }
    expect(await namesOf(id)).toEqual([baker, road]);
  });

  it("only markdown has names, and a removed document takes them with it", async () => {
    const page = await seed("<p>x</p>", "code");
    await save(page, "<p>y</p>");
    expect(await row(page)).toBeUndefined();
    const id = await seed(ROAD);
    await save(id, text(ROAD, BAKER));
    expect(await row(id)).toBeDefined();
    await pg.query(`delete from documents where id = $1`, [id]);
    expect(await row(id)).toBeUndefined();
  });
});
