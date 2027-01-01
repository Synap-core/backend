/**
 * REAL-POSTGRES (PGlite) test: what a made page remembers it shows
 * (`documents.follows`, 0618) is written only by `claimDocumentRevision`.
 *
 * Pinned: the door stamps the record with the revision the write makes; a
 * content write that names no record clears it (a body written another way
 * never carries one that no longer describes it); a checkpoint alone keeps it;
 * a version row keeps the record only while it was true of the body the row
 * holds, so a restore can trust it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";

const blobs = vi.hoisted(() => new Map<string, Buffer>());

vi.mock("@synap/storage", () => ({
  storage: {
    upload: async (key: string, content: string | Buffer) => {
      blobs.set(key, Buffer.from(content));
      return { path: key, url: key, size: 0, checksum: "" };
    },
    downloadBuffer: async (key: string) => {
      const blob = blobs.get(key);
      if (!blob) throw new Error("no blob");
      return blob;
    },
    buildPath: (...parts: string[]) => parts.join("/"),
  },
}));

import { fileChecksum } from "@synap/storage/checksum";
import { documents, documentVersions } from "../schema/documents.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import {
  claimDocumentRevision,
  type ClaimDocumentRevisionOptions,
} from "./claim-document-revision.js";

const MIGRATION = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/0617_document_block_names.sql"
  ),
  "utf8"
);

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

async function seed(content: string) {
  const id = randomUUID();
  const key = `u/${id}`;
  blobs.set(key, Buffer.from(content));
  await db.insert(documents).values({
    id,
    userId: "user-1",
    title: "t",
    type: "markdown",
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

const docFollows = async (id: string) =>
  (
    await pg.query<{ follows: unknown }>(
      `select follows from documents where id = $1`,
      [id]
    )
  ).rows[0]!.follows;
const versionFollows = async (id: string) =>
  (
    await pg.query<{ follows: unknown }>(
      `select follows from document_versions where document_id = $1 order by version`,
      [id]
    )
  ).rows.map((r) => r.follows);

const RECORD = { v: 1, source: "doc", places: {} };

describe("documents.follows is written by the claim alone", () => {
  it("stamps the record with the revision the write makes", async () => {
    const id = await seed("one");
    await claim(id, 1, {
      content: "two",
      follows: RECORD,
      checkpoint: { message: "Saved" },
    });
    const stamped = { ...RECORD, page: 2 };
    expect(await docFollows(id)).toEqual(stamped);
    // The row cut for the new body carries it; the first version, none.
    expect(await versionFollows(id)).toEqual([null, stamped]);
  });

  it("a content write that names none clears it", async () => {
    const id = await seed("one");
    await claim(id, 1, { content: "two", follows: RECORD });
    await claim(id, 2, { content: "three" });
    expect(await docFollows(id)).toBeNull();
    await claim(id, 3, { content: "four", follows: null });
    expect(await docFollows(id)).toBeNull();
  });

  it("a checkpoint alone keeps it, and its row carries it", async () => {
    const id = await seed("one");
    await claim(id, 1, { content: "two", follows: RECORD });
    await claim(id, undefined, { checkpoint: { message: "Saved" } });
    const stamped = { ...RECORD, page: 2 };
    expect(await docFollows(id)).toEqual(stamped);
    expect(await versionFollows(id)).toEqual([null, stamped]);
  });

  it("a row keeps the record only while it was true of its body", async () => {
    const id = await seed("one");
    await claim(id, 1, { content: "two", follows: RECORD });
    // The next write cuts a row for "two" as it stood: its record is true of it.
    await claim(id, 2, { content: "three", checkpoint: { message: "Saved" } });
    expect(await versionFollows(id)).toEqual([
      null,
      { ...RECORD, page: 2 },
      null,
    ]);
    // A record that does not describe the revision it sits on is not copied.
    await pg.query(
      `update documents set follows = '{"v":1,"page":1}'::jsonb where id = $1`,
      [id]
    );
    await claim(id, 3, { content: "four", checkpoint: { message: "Saved" } });
    expect((await versionFollows(id)).slice(-2)).toEqual([null, null]);
  });
});
