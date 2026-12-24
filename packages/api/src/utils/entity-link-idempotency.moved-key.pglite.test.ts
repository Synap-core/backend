/**
 * A stable import key left behind by a MOVE is not that file's any more
 * (intake follow-ups, review M4). Rename `a.md` → `b.md` (the move re-keys the
 * note at `b.md` and sets its `sourcePath`), then create a NEW `a.md`: its
 * create must not link to the moved note (whose content would be dropped),
 * and its key must be re-pointed at the new note so the next run finds it.
 *
 * Through the REAL lookup and register on PGlite (tables from their Drizzle
 * definitions). Rows rule out:
 *   - "every live key holds" (the defect): the old key resolves to the moved
 *     note, and register leaves it there;
 *   - over-reach: a key whose entity still lives at that path, and a legacy
 *     entity with no `sourcePath`, still resolve and are never re-pointed.
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  entities,
  entityExternalLinks,
  entityIdentitySignals,
  secrets,
} from "@synap/database/schema";
import { makeExternalLinkIdempotency } from "./entity-link-idempotency.js";

/** CREATE TABLE from the drizzle definition — columns, types and literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

async function freshDb() {
  const client = new PGlite();
  for (const table of [
    entities,
    entityExternalLinks,
    entityIdentitySignals,
    secrets,
  ]) {
    await client.exec(ddlFor(table as unknown as PgTable));
  }
  await client.exec(
    `create unique index on entity_external_links (provider, external_id, nango_connection_id);`
  );
  return { client, db: drizzle(client) };
}

const USER = "user-1";
const PROVIDER = `import:${USER}:vault-1`;

async function note(
  client: PGlite,
  sourcePath: string | null
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into entities (id, user_id, type, title, properties) values ($1, $2, 'note', 'n', $3::jsonb)`,
    [id, USER, JSON.stringify(sourcePath ? { sourcePath } : {})]
  );
  return id;
}

async function key(client: PGlite, entityId: string, path: string) {
  await client.query(
    `insert into entity_external_links (entity_id, provider, external_id, nango_connection_id)
     values ($1, $2, $3, 'direct-import')`,
    [entityId, PROVIDER, path]
  );
}

async function holderOf(client: PGlite, path: string) {
  const { rows } = await client.query<{ entity_id: string }>(
    `select entity_id from entity_external_links where provider = $1 and external_id = $2`,
    [PROVIDER, path]
  );
  return rows.map((r) => r.entity_id);
}

const door = (db: unknown) =>
  makeExternalLinkIdempotency(db as never, {
    namespace: "import",
    provider: "import",
    userId: USER,
  });

describe("a stable import key left behind by a move", () => {
  it("a new file at the old path misses the moved note, and takes the key", async () => {
    const { client, db } = await freshDb();
    // a.md was moved to b.md: the note says b.md, both keys still point at it.
    const moved = await note(client, "b.md");
    await key(client, moved, "a.md");
    await key(client, moved, "b.md");

    expect(await door(db).lookup(PROVIDER, "a.md")).toBeNull();
    expect(await door(db).lookup(PROVIDER, "b.md")).toBe(moved);

    // The new a.md is created and registers its key: re-pointed to it.
    const fresh = await note(client, "a.md");
    await door(db).register(fresh, PROVIDER, "a.md");
    expect(await holderOf(client, "a.md")).toEqual([fresh]);
    expect(await holderOf(client, "b.md")).toEqual([moved]);
    expect(await door(db).lookup(PROVIDER, "a.md")).toBe(fresh);
  });

  it("CONTROL: a key whose note still lives there, or a legacy note with no sourcePath, holds", async () => {
    const { client, db } = await freshDb();
    const here = await note(client, "c.md");
    await key(client, here, "c.md");
    const legacy = await note(client, null);
    await key(client, legacy, "d.md");

    expect(await door(db).lookup(PROVIDER, "c.md")).toBe(here);
    expect(await door(db).lookup(PROVIDER, "d.md")).toBe(legacy);

    const other = await note(client, "c.md");
    await door(db).register(other, PROVIDER, "c.md");
    await door(db).register(other, PROVIDER, "d.md");
    expect(await holderOf(client, "c.md")).toEqual([here]);
    expect(await holderOf(client, "d.md")).toEqual([legacy]);
  });
});
