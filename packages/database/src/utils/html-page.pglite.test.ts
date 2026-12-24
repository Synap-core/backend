/**
 * The HTML page door (`createHtmlPage`), at the database layer, on a real
 * PGlite `documents` table: a page stored through it ALWAYS carries an
 * explicit `metadata.reads` (finding 24f75df1, founder, 8 Dec 2026).
 *
 * Why here: the API-level one-door test drives every entry point, but the
 * lane's negative control (backend#1709) showed no database test went red
 * when the door's old spread (`...(checked.reads ? { reads } : {})`) came
 * back. This file pins the door itself, read back from the stored row.
 *
 * Rows, each ruling out a wrong outcome:
 *  - no `reads`, and `reads: null`: stored `reads: []` (rules out "a page
 *    that declares nothing is stored undeclared", which the frame read door
 *    answers for every op as the viewer);
 *  - declared reads: stored as checked (rules out "always `[]`");
 *  - a `reads` key left in `metadata` with none declared: stored `[]`, the
 *    caller's other metadata kept (rules out "metadata smuggles a
 *    declaration past the check" and "the door drops the caller's metadata");
 *  - reads outside the frame-read ceiling: refused, no row written.
 *
 * Cannot see: which callers reach this door (the API one-door test and the
 * `html-page-one-door` tripwire), the frame read door's enforcement
 * (`frame-read.pglite.test.ts`).
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: Buffer.byteLength(body),
      checksum: "sha256:test",
    }),
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { documents, documentVersions } from "../schema/documents.js";
import type { EventRepository } from "../repositories/event-repository.js";
import { createHtmlPage, HtmlPageRefusal } from "./html-page.js";

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    const type = c.getSQLType();
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    const nn = c.notNull && !c.primary ? " not null" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${nn}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

let pg: PGlite;
let db: ReturnType<typeof drizzle>;
const OWNER = randomUUID();
const eventRepo = {
  append: async () => ({ id: randomUUID() }),
} as unknown as EventRepository;
const PAGE = "<!doctype html><html><body><h1>Pipeline</h1></body></html>";

beforeAll(async () => {
  pg = new PGlite();
  db = drizzle(pg);
  await pg.exec(ddlFor(documents));
  await pg.exec(ddlFor(documentVersions));
}, 120_000);

const make = (input: { reads?: unknown; metadata?: Record<string, unknown> }) =>
  createHtmlPage(db, eventRepo, {
    ownerUserId: OWNER,
    title: "Pipeline page",
    content: PAGE,
    provenance: { createdByKind: "human" },
    ...input,
  });

async function storedMetadata(id: string) {
  const { rows } = await pg.query<{
    type: string;
    metadata: Record<string, unknown> | null;
  }>(`select type, metadata from documents where id = $1`, [id]);
  expect(rows, `no document ${id}`).toHaveLength(1);
  expect(rows[0]!.type).toBe("html");
  return rows[0]!.metadata;
}

describe("createHtmlPage: a stored page always has metadata.reads", () => {
  it("no reads: stored reads: [], never undeclared", async () => {
    const meta = await storedMetadata((await make({})).id);
    expect(meta).toHaveProperty("reads");
    expect(meta?.reads).toEqual([]);
  });

  it("reads: null: stored reads: [] the same", async () => {
    const meta = await storedMetadata((await make({ reads: null })).id);
    expect(meta).toHaveProperty("reads");
    expect(meta?.reads).toEqual([]);
  });

  it("declared reads: stored as checked", async () => {
    const reads = [{ op: "entities.get" }];
    const meta = await storedMetadata((await make({ reads })).id);
    expect(meta?.reads).toEqual(reads);
  });

  it("a reads key left in metadata is not a declaration; the rest is kept", async () => {
    const meta = await storedMetadata(
      (
        await make({
          metadata: {
            reads: [{ op: "entities.list" }],
            duplicatedFrom: { documentId: "d", revision: 1 },
          },
        })
      ).id
    );
    expect(meta?.reads).toEqual([]);
    expect(meta?.duplicatedFrom).toEqual({ documentId: "d", revision: 1 });
  });

  it("reads outside the ceiling: refused, no row written", async () => {
    const before = (
      await pg.query<{ n: number }>(`select count(*)::int as n from documents`)
    ).rows[0]!.n;
    await expect(
      make({ reads: [{ op: "entities.delete" }] })
    ).rejects.toBeInstanceOf(HtmlPageRefusal);
    const after = (
      await pg.query<{ n: number }>(`select count(*)::int as n from documents`)
    ).rows[0]!.n;
    expect(after).toBe(before);
  });
});
