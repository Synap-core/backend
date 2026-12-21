/**
 * The picture a needs-you row leads with (plan 25a50ba4 L2, decision
 * 79eb0b7b D1): an ask's hand-back `show[0]`, with the preview's two facts
 * read ONCE for the page (`readHeroMedia`, two `IN (...)` reads on PGlite).
 *
 * Negative control: `stampHeroes` returning the rows unchanged, or
 * `heroRefOf` without its kind check (a view's ref becomes a picture), turns
 * these red.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { heroRefOf, readHeroMedia, stampHeroes } from "../signal-heroes.js";
import type { Signal } from "../needs-you-union.js";

let client: PGlite;
let database: ReturnType<typeof drizzle<typeof schema>>;

const FILE = randomUUID();
const FILE_DOC = randomUUID();
const PAGE = randomUUID();
const NOTE = randomUUID();

const row = (show: unknown[] | undefined): Signal =>
  ({
    id: `slot:s1:${Math.random()}`,
    kind: "owed-slot",
    title: "États lisibles à 34 px ?",
    count: 1,
    occurredAt: new Date("2026-12-18T09:00:00.000Z"),
    target: { kind: "session", id: "s1" },
    category: "ai",
    groupKey: "session:s1",
    ageBucket: "recent",
    repeatCount: 1,
    ask: { mode: "confirm", ...(show ? { show } : {}) },
  }) as unknown as Signal;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteTableDdl(schema.entities));
  await client.exec(pgliteTableDdl(schema.documents));
  database = drizzle(client, { schema });
  // A file entity holding a PNG (its bytes in FILE_DOC), an HTML page, and
  // an entity with nothing to preview.
  await client.query(
    `insert into entities (id, title, document_id, properties) values ($1, 'planche-34px.png', $2, '{"mimeType":"image/png"}'::jsonb)`,
    [FILE, FILE_DOC]
  );
  await client.query(
    `insert into documents (id, title, type, mime_type) values ($1, 'Page d''essai', 'html', 'text/html')`,
    [PAGE]
  );
  await client.query(
    `insert into entities (id, title, properties) values ($1, 'Note', '{}'::jsonb)`,
    [NOTE]
  );
});

describe("the row's picture: the ask's show[0], read once per page", () => {
  it("heroRefOf: the first show ref, when it is an entity or a document", () => {
    expect(
      heroRefOf(row([{ kind: "entity", id: FILE, title: "planche-34px.png" }]))
    ).toEqual({ kind: "entity", id: FILE, title: "planche-34px.png" });
    // Only the FIRST ref is the picture; a view is never one.
    expect(heroRefOf(row([{ kind: "view", id: FILE }]))).toBeNull();
    expect(heroRefOf(row(undefined))).toBeNull();
    expect(heroRefOf(row([{ kind: "entity", id: "not-a-uuid" }]))).toBeNull();
  });

  it("readHeroMedia + stampHeroes: the preview facts of each row's picture, in one read per kind", async () => {
    const rows = [
      row([{ kind: "entity", id: FILE, title: "planche-34px.png" }]),
      row([{ kind: "document", id: PAGE }]),
      row([{ kind: "entity", id: NOTE }]),
      row(undefined),
    ];
    const refs = rows.flatMap((r) => {
      const ref = heroRefOf(r);
      return ref ? [ref] : [];
    });
    const media = await readHeroMedia(refs, database as never);
    const stamped = stampHeroes(rows, media);
    expect(stamped.map((s) => s.hero ?? null)).toEqual([
      {
        kind: "entity",
        id: FILE,
        title: "planche-34px.png",
        media: { mimeType: "image/png", documentId: FILE_DOC },
      },
      {
        kind: "document",
        id: PAGE,
        media: {
          mimeType: "text/html",
          documentId: PAGE,
          documentType: "html",
        },
      },
      // Nothing to preview, and no show: no picture.
      null,
      null,
    ]);
  });
});
