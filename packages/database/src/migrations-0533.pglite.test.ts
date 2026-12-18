/**
 * REAL-POSTGRES (PGlite) test for migration 0533 — document releases (versions
 * plan b24e4f1a, Track 2 slice 1: schema only).
 *
 * Pinned:
 *   - 0533 runs TWICE on a pre-0533 database; every column it adds exists and
 *     is NULLABLE; rows written before it read as drafts (kind, release
 *     number and the document's release pointer all NULL);
 *   - `documentReadColumns` (every document read) and the whole
 *     `document_versions` row (`getVersionPreview` spreads it) still read, and
 *     a release round-trips through the Drizzle tables;
 *   - one release number per document (23505), drafts repeat freely, the same
 *     number on another document is fine;
 *   - CHECKs refuse a half-release, an unknown kind, a label on a draft, a
 *     release number below 1;
 *   - A RELEASE IS PERMANENT: changing any column of a released row, or
 *     deleting it while its document exists, raises 23514 (trigger asserted
 *     BEFORE UPDATE and DELETE, per ROW); deleting the DOCUMENT still
 *     cascades to its released rows; a draft row stays editable/deletable;
 *   - the pointer names a ROW of the same document (23514 otherwise), and may
 *     name a row this pod does not hold yet (a peer receives the document
 *     before its versions: no FK, on purpose);
 *   - marking an OLD row as a release moves neither the claim door's last row
 *     (ordered by version desc, created_at desc) nor `current_version`.
 * Plus a DB-free parity check: every column 0533 adds is in the baseline, in
 * the Drizzle tables and in REQUIRED_COLUMNS (and nothing else is attributed
 * to 0533); the unique index Drizzle declares is the one 0533 creates.
 *
 * PRE-0533 SHAPE: `documents` / `document_versions` are their Drizzle DDL MINUS
 * the columns 0533 adds (derived, not hand-listed), plus the versions'
 * ON DELETE CASCADE foreign key.
 *
 * NOT covered: the whole migration chain (0000..0533) — PGlite lacks the
 * baseline's extensions; CI's `migrate` step runs it on real Postgres.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, desc, eq } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  documents,
  documentReadColumns,
  documentVersions,
} from "./schema/documents.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_FILE = "0533_document_releases.sql";
const MIGRATION = readFileSync(
  resolve(HERE, `../migrations/${MIGRATION_FILE}`),
  "utf8"
);
const BASELINE = readFileSync(
  resolve(HERE, "../migrations/0000_baseline_schema.sql"),
  "utf8"
);

/** `ALTER TABLE "t" ADD COLUMN IF NOT EXISTS "c"` pairs in a SQL text. */
function addedColumns(
  sqlText: string
): Array<{ table: string; column: string }> {
  const re = /ALTER TABLE "([a-z_]+)" ADD COLUMN IF NOT EXISTS "([a-z_]+)"/g;
  return Array.from(sqlText.matchAll(re), (m) => ({
    table: m[1]!,
    column: m[2]!,
  }));
}
const ADDED_BY_0533 = addedColumns(MIGRATION);
const key = (a: { table: string; column: string }) => `${a.table}.${a.column}`;

function ddlFor(table: PgTable, omit: ReadonlyArray<string> = []): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns
    .filter((c) => !omit.includes(c.name))
    .map((c) => {
      const type = c.getSQLType();
      let def = "";
      const d = c.default as unknown;
      if (d !== undefined && !(d instanceof SQL)) {
        if (typeof d === "string") def = ` default '${d}'`;
        else if (typeof d === "number" || typeof d === "boolean")
          def = ` default ${d}`;
        else def = ` default '${JSON.stringify(d)}'`;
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
const omitFor = (table: string) =>
  ADDED_BY_0533.filter((a) => a.table === table).map((a) => a.column);

async function preSchema(pg: PGlite): Promise<void> {
  await pg.exec(ddlFor(documents, omitFor("documents")));
  await pg.exec(ddlFor(documentVersions, omitFor("document_versions")));
  await pg.exec(
    `alter table "document_versions" add constraint "document_versions_document_id_fkey"
       foreign key ("document_id") references "documents"("id") on delete cascade;`
  );
}

async function sqlState(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    // Drizzle wraps the driver error ("Failed query: …") and keeps it as `cause`.
    const err = e as { code?: string; cause?: { code?: string } };
    return err.code ?? err.cause?.code ?? `no-code: ${String(e)}`;
  }
}

describe("0533 parity (DB-free)", () => {
  it("non-vacuity: the scan sees exactly the columns 0533 adds", () => {
    expect(ADDED_BY_0533.map(key).sort()).toEqual(
      [
        "documents.released_version_id",
        "document_versions.kind",
        "document_versions.label",
        "document_versions.release_number",
        "document_versions.released_at",
        "document_versions.released_by",
      ].sort()
    );
  });

  it("every column 0533 adds is also in the baseline (new column ⇒ baseline)", () => {
    const inBaseline = new Set(addedColumns(BASELINE).map(key));
    expect(ADDED_BY_0533.filter((a) => !inBaseline.has(key(a)))).toEqual([]);
  });

  it("every column 0533 adds is declared in the Drizzle schema", () => {
    const drizzleCols = new Set(
      [documents, documentVersions].flatMap((t) => {
        const cfg = getTableConfig(t);
        return cfg.columns.map((c) => `${cfg.name}.${c.name}`);
      })
    );
    expect(ADDED_BY_0533.filter((a) => !drizzleCols.has(key(a)))).toEqual([]);
  });

  it("REQUIRED_COLUMNS names every column 0533 adds, and nothing else for 0533", () => {
    const req = REQUIRED_COLUMNS.filter((r) => r.addedBy === MIGRATION_FILE)
      .map(key)
      .sort();
    expect(req).toEqual(ADDED_BY_0533.map(key).sort());
  });

  it("the release-number unique index Drizzle declares is the one 0533 creates", () => {
    const idx = getTableConfig(documentVersions).indexes.find(
      (i) => i.config.name === "document_versions_release_number_uidx"
    );
    expect(idx?.config.unique).toBe(true);
    expect(MIGRATION).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "document_versions_release_number_uidx"'
    );
  });
});

describe("migration 0533 on a pre-0533 database", () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle>;
  const docA = randomUUID();
  const docB = randomUUID();
  // Written before 0533: version numbers repeat (the claim door fills holes,
  // whiteboard snapshots, sync's `version ?? 1`).
  const legacy1 = randomUUID();
  const legacy1Twin = randomUUID();
  const legacy2 = randomUUID();
  const legacy3 = randomUUID();
  const bRow = randomUUID();

  const insertVersion = (
    id: string,
    documentId: string,
    version: number,
    createdAt: string
  ) =>
    pg.query(
      `insert into document_versions (id, document_id, version, content, author, author_id, created_at)
       values ($1, $2, $3, 'c', 'user', 'u1', $4)`,
      [id, documentId, version, createdAt]
    );
  const release = (id: string, n: number, label: string | null = null) =>
    pg.query(
      `update document_versions
          set kind = 'release', release_number = $2, label = $3,
              released_by = 'u1', released_at = now()
        where id = $1`,
      [id, n, label]
    );
  const exists = async (id: string) =>
    (await pg.query(`select 1 from document_versions where id = $1`, [id])).rows
      .length === 1;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg);
    await preSchema(pg);
    await pg.query(
      `insert into documents (id, user_id, workspace_id, title, type, current_version)
       values ($1, 'u1', null, 'A', 'markdown', 3), ($2, 'u1', null, 'B', 'markdown', 1)`,
      [docA, docB]
    );
    await insertVersion(legacy1, docA, 1, "2026-12-01T00:00:00Z");
    await insertVersion(legacy1Twin, docA, 1, "2026-12-01T00:00:01Z");
    await insertVersion(legacy2, docA, 2, "2026-12-02T00:00:00Z");
    await insertVersion(legacy3, docA, 3, "2026-12-03T00:00:00Z");
    await insertVersion(bRow, docB, 1, "2026-12-01T00:00:00Z");
    await pg.exec(MIGRATION);
  }, 120_000);

  afterAll(async () => {
    await pg?.close();
  });

  it("a second run succeeds", async () => {
    expect(await sqlState(pg.exec(MIGRATION))).toBeNull();
  });

  it("every column 0533 adds exists and is nullable", async () => {
    const { rows } = await pg.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
    }>(
      `select table_name, column_name, is_nullable from information_schema.columns
        where table_name in ('documents', 'document_versions')`
    );
    const nullable = new Map(
      rows.map((r) => [`${r.table_name}.${r.column_name}`, r.is_nullable])
    );
    for (const a of ADDED_BY_0533) {
      expect(`${key(a)}: ${nullable.get(key(a))}`).toBe(`${key(a)}: YES`);
    }
  });

  it("rows written before 0533 read as drafts, through Drizzle", async () => {
    const [doc] = await db
      .select(documentReadColumns)
      .from(documents)
      .where(eq(documents.id, docA));
    expect(doc).toMatchObject({ id: docA, releasedVersionId: null });
    const versions = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, docB));
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      id: bRow,
      kind: null,
      releaseNumber: null,
      label: null,
      releasedBy: null,
      releasedAt: null,
    });
  });

  it("CHECKs refuse a half-release, an unknown kind, a label on a draft, number < 1", async () => {
    const id = randomUUID();
    await insertVersion(id, docB, 2, "2026-12-04T00:00:00Z");
    const cases: Array<[string, string]> = [
      ["unknown kind", `kind = 'final'`],
      [
        "release, no number",
        `kind = 'release', released_by = 'u1', released_at = now()`,
      ],
      [
        "release, no person",
        `kind = 'release', release_number = 9, released_at = now()`,
      ],
      [
        "release, no time",
        `kind = 'release', release_number = 9, released_by = 'u1'`,
      ],
      ["draft with a label", `label = 'v1'`],
      ["draft with a number", `kind = 'draft', release_number = 9`],
      [
        "number 0",
        `kind = 'release', release_number = 0, released_by = 'u1', released_at = now()`,
      ],
    ];
    for (const [label, set] of cases) {
      const state = await sqlState(
        pg.query(`update document_versions set ${set} where id = $1`, [id])
      );
      expect(`${label}: ${state}`).toBe(`${label}: 23514`);
    }
    // An explicit draft is a draft.
    expect(
      await sqlState(
        pg.query(`update document_versions set kind = 'draft' where id = $1`, [
          id,
        ])
      )
    ).toBeNull();
  });

  it("one release number per document; drafts repeat; another document may reuse it", async () => {
    expect(await sqlState(release(legacy1, 1, "First cut"))).toBeNull();
    expect(await sqlState(release(legacy2, 1))).toBe("23505");
    expect(await sqlState(release(bRow, 1))).toBeNull();
    // Drafts (NULL number) of one document repeat freely.
    expect(
      await sqlState(
        pg.query(
          `insert into document_versions (document_id, version, content, author, author_id)
           values ($1, 4, 'c', 'user', 'u1'), ($1, 4, 'c', 'user', 'u1')`,
          [docA]
        )
      )
    ).toBeNull();
  });

  it("A RELEASE IS PERMANENT: no column of a released row changes", async () => {
    const cases: Array<[string, string]> = [
      ["label", `label = 'Renamed'`],
      ["number", `release_number = 7`],
      [
        "back to draft",
        `kind = 'draft', release_number = null, label = null, released_by = null, released_at = null`,
      ],
      ["released_by", `released_by = 'u2'`],
      ["content", `content = 'rewritten'`],
      ["version", `version = 9`],
      ["document", `document_id = '${docB}'`],
    ];
    for (const [label, set] of cases) {
      const state = await sqlState(
        pg.query(`update document_versions set ${set} where id = $1`, [legacy1])
      );
      expect(`${label}: ${state}`).toBe(`${label}: 23514`);
    }
    const [row] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, legacy1));
    expect(row).toMatchObject({
      kind: "release",
      releaseNumber: 1,
      label: "First cut",
      releasedBy: "u1",
      content: "c",
      version: 1,
      documentId: docA,
    });
    // A draft stays editable (marking it is the one allowed change).
    expect(
      await sqlState(
        pg.query(
          `update document_versions set message = 'note' where id = $1`,
          [legacy1Twin]
        )
      )
    ).toBeNull();
  });

  it("the release trigger fires BEFORE UPDATE and DELETE, per ROW", async () => {
    const { rows } = await pg.query<{
      event_manipulation: string;
      action_timing: string;
      action_orientation: string;
    }>(
      `select event_manipulation, action_timing, action_orientation
         from information_schema.triggers
        where trigger_name = 'document_versions_release_is_permanent'
          and event_object_table = 'document_versions'
        order by event_manipulation`
    );
    expect(rows).toEqual([
      {
        event_manipulation: "DELETE",
        action_timing: "BEFORE",
        action_orientation: "ROW",
      },
      {
        event_manipulation: "UPDATE",
        action_timing: "BEFORE",
        action_orientation: "ROW",
      },
    ]);
  });

  it("a released row cannot be deleted while its document exists; a draft can", async () => {
    expect(
      await sqlState(
        pg.query(`delete from document_versions where id = $1`, [legacy1])
      )
    ).toBe("23514");
    expect(await exists(legacy1)).toBe(true);
    // A bulk cleanup that sweeps a release is refused whole.
    expect(
      await sqlState(
        pg.query(`delete from document_versions where document_id = $1`, [docA])
      )
    ).toBe("23514");
    expect(await exists(legacy2)).toBe(true);
    expect(
      await sqlState(
        pg.query(`delete from document_versions where id = $1`, [legacy1Twin])
      )
    ).toBeNull();
    expect(await exists(legacy1Twin)).toBe(false);
  });

  it("marking an OLD row moves neither the claim door's last row nor current_version", async () => {
    // The claim door's last row: version desc, created_at desc
    // (claim-document-revision.ts).
    const [last] = await db
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, docA))
      .orderBy(desc(documentVersions.version), desc(documentVersions.createdAt))
      .limit(1);
    expect(last!.id).not.toBe(legacy1);
    expect(
      (
        await pg.query<{ v: number }>(
          `select current_version as v from documents where id = $1`,
          [docA]
        )
      ).rows[0]!.v
    ).toBe(3);
  });

  it("the pointer names a row of THIS document, or one not received yet", async () => {
    // Its own release: fine, and it reads back through documentReadColumns.
    expect(
      await sqlState(
        db
          .update(documents)
          .set({ releasedVersionId: legacy1 })
          .where(eq(documents.id, docA))
      )
    ).toBeNull();
    const [doc] = await db
      .select(documentReadColumns)
      .from(documents)
      .where(eq(documents.id, docA));
    expect(doc!.releasedVersionId).toBe(legacy1);
    // Another document's row: refused, on update and on insert.
    expect(
      await sqlState(
        db
          .update(documents)
          .set({ releasedVersionId: bRow })
          .where(eq(documents.id, docA))
      )
    ).toBe("23514");
    expect(
      await sqlState(
        db.insert(documents).values({
          id: randomUUID(),
          userId: "u1",
          title: "C",
          type: "markdown",
          releasedVersionId: legacy1,
        })
      )
    ).toBe("23514");
    // A row this pod does not hold yet (a peer gets the document first).
    const peerDoc = randomUUID();
    expect(
      await sqlState(
        db.insert(documents).values({
          id: peerDoc,
          userId: "sync",
          title: "Synced",
          type: "markdown",
          releasedVersionId: randomUUID(),
        })
      )
    ).toBeNull();
    // A write that does not name the pointer pays nothing and keeps it.
    await db
      .update(documents)
      .set({ contentRevision: 2 })
      .where(eq(documents.id, docA));
    const [after] = await db
      .select({ p: documents.releasedVersionId })
      .from(documents)
      .where(eq(documents.id, docA));
    expect(after!.p).toBe(legacy1);
  });

  it("REACHABILITY: a release written through Drizzle round-trips", async () => {
    const id = randomUUID();
    const releasedAt = new Date("2026-12-15T10:00:00Z");
    await db.insert(documentVersions).values({
      id,
      documentId: docB,
      version: 5,
      content: "c",
      author: "ai",
      authorId: "agent-1",
      kind: "release",
      releaseNumber: 2,
      label: "Board review",
      releasedBy: "u1",
      releasedAt,
    });
    const [row] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, id));
    expect(row).toMatchObject({
      kind: "release",
      releaseNumber: 2,
      label: "Board review",
      releasedBy: "u1",
      releasedAt,
    });
  });

  it("deleting the DOCUMENT still cascades to its released rows", async () => {
    expect(
      await sqlState(pg.query(`delete from documents where id = $1`, [docA]))
    ).toBeNull();
    expect(await exists(legacy1)).toBe(false);
    expect(await exists(legacy2)).toBe(false);
    expect(
      (
        await pg.query(
          `select 1 from document_versions where document_id = $1`,
          [docA]
        )
      ).rows
    ).toHaveLength(0);
  });
});
