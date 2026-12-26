/**
 * The lock on a live source's verbs, on a real Postgres: `liveSourceVerbColumn`
 * says, in the query that loads a skill, whether a `mode: "live"` mapping of
 * any tool row names its verb (the list verb or the items verb), and
 * `refuseLiveSourceVerb` refuses every caller but the live read.
 *
 * It runs the EXACT fragment the loaders select (not a copy): its jsonpath
 * only fails at runtime.
 *
 * ENGINE: PGlite; `skills` and `tools` are created from their drizzle
 * definitions (enums mapped to text, constraints dropped).
 */

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, eq } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { skills, tools } from "@synap/database/schema";
import {
  liveSourceVerbColumn,
  refuseLiveSourceVerb,
  toolHasLiveKind,
} from "./live-verbs.js";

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

const mapping = (mode: string | undefined, verb: string, items?: string) => ({
  version: 1,
  shape: "record",
  form: "declared",
  ...(mode ? { mode } : {}),
  read: {
    verb,
    collection: "items",
    pageMax: 50,
    params: {},
    ...(items
      ? {
          items: {
            read: { verb: items, collection: "items", pageMax: 50 },
            record: { id: "id", title: "name" },
          },
        }
      : {}),
  },
  record: { kind: "playlist", id: "id", title: "name" },
});

async function seed(metadata: unknown) {
  const client = new PGlite();
  await client.exec(ddlFor(skills as unknown as PgTable));
  await client.exec(ddlFor(tools as unknown as PgTable));
  await client.query(
    `insert into tools (id, name, metadata) values ($1, 'acme-music', $2::jsonb)`,
    [randomUUID(), JSON.stringify(metadata)]
  );
  for (const name of [
    "list_playlists",
    "list_playlist_tracks",
    "list_albums",
    "search",
  ]) {
    await client.query(
      `insert into skills (id, name, kind) values ($1, $2, 'declarative')`,
      [randomUUID(), name]
    );
  }
  const db = drizzle(client);
  return async (name: string) => {
    const [row] = await db
      .select({ liveSource: liveSourceVerbColumn })
      .from(skills)
      .where(eq(skills.name, name));
    return row!.liveSource;
  };
}

describe("a live source's verbs are named by the mapping, in the loading query", () => {
  const metadata = {
    sync: {
      enabled: true,
      kinds: {
        "record.playlist": {
          mapping: mapping("live", "list_playlists", "list_playlist_tracks"),
        },
        "record.album": { mapping: mapping(undefined, "list_albums") },
      },
    },
  };

  it("the list verb and the items verb of a live mapping are live", async () => {
    const live = await seed(metadata);
    expect(await live("list_playlists")).toBe(true);
    expect(await live("list_playlist_tracks")).toBe(true);
  });

  it("a verb of a kept kind, and a verb no mapping names, are not", async () => {
    const live = await seed(metadata);
    expect(await live("list_albums")).toBe(false);
    expect(await live("search")).toBe(false);
  });

  it("a mapping that is not a valid one still locks its verbs (the raw declaration decides)", async () => {
    const live = await seed({
      sync: {
        kinds: {
          "record.playlist": {
            mapping: { mode: "live", read: { verb: "search" }, junk: 1 },
          },
        },
      },
    });
    expect(await live("search")).toBe(true);
  });

  it("a tool row with no sync declaration locks nothing", async () => {
    const live = await seed({});
    expect(await live("list_playlists")).toBe(false);
  });
});

describe("refuseLiveSourceVerb", () => {
  it("refuses every caller of a live verb but the live read", () => {
    expect(refuseLiveSourceVerb({ liveSource: true }, undefined)).toMatchObject(
      { kind: "error", errorClass: "permission" }
    );
    expect(refuseLiveSourceVerb({ liveSource: true }, false)).not.toBeNull();
    expect(refuseLiveSourceVerb({ liveSource: true }, true)).toBeNull();
  });

  it("lets any other verb through", () => {
    expect(refuseLiveSourceVerb({ liveSource: false }, undefined)).toBeNull();
    expect(refuseLiveSourceVerb({}, undefined)).toBeNull();
  });
});

describe("toolHasLiveKind", () => {
  it("reads the raw declaration", () => {
    expect(
      toolHasLiveKind({
        sync: { kinds: { "record.x": { mapping: { mode: "live" } } } },
      })
    ).toBe(true);
    expect(
      toolHasLiveKind({ sync: { kinds: { "record.x": { mapping: {} } } } })
    ).toBe(false);
    expect(toolHasLiveKind(null)).toBe(false);
  });
});
