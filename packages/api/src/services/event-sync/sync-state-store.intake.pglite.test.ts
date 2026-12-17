/**
 * `setKindIntake` — where a connection's intake rules are stored
 * (`metadata.sync.kinds.<kind>.intake.<connectionId>`), on a real Postgres so
 * the jsonb path SQL is tested: it creates missing parents, replaces only this
 * connection's rules, and leaves the kind's config, its run state and every
 * other connection's rules as they were; a run-state write after it keeps the
 * rules; a disconnect's state clear keeps them too.
 *
 * ENGINE: PGlite; `tools` is created from its drizzle definition (enums mapped
 * to text, constraints dropped).
 */

import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { db: undefined as unknown };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { tools } from "@synap/database/schema";
import {
  clearConnectionSyncState,
  patchKindState,
  setKindIntake,
} from "./sync-state-store.js";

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

async function freshTool(metadata: unknown): Promise<{
  client: PGlite;
  toolId: string;
  read: () => Promise<Record<string, any>>;
}> {
  const client = new PGlite();
  await client.exec(ddlFor(tools as unknown as PgTable));
  holder.db = drizzle(client);
  const toolId = randomUUID();
  await client.query(
    `insert into tools (id, metadata) values ($1, $2::jsonb)`,
    [toolId, JSON.stringify(metadata)]
  );
  const read = async () => {
    const r = await client.query<{ metadata: Record<string, any> }>(
      `select metadata from tools where id = $1`,
      [toolId]
    );
    return r.rows[0]!.metadata;
  };
  return { client, toolId, read };
}

const PROMOS = {
  exclude: [
    {
      key: "promotions",
      label: "Promotions",
      when: [
        { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
      ],
    },
  ],
};

describe("setKindIntake", () => {
  it("creates every missing parent on a row with no sync block", async () => {
    const { toolId, read } = await freshTool({ other: 1 });
    await expect(
      setKindIntake(
        { toolId, kind: "email.thread", connectionId: "conn-1" },
        PROMOS
      )
    ).resolves.toBe(true);
    const m = await read();
    expect(m.other).toBe(1);
    expect(m.sync.kinds["email.thread"].intake["conn-1"]).toEqual(PROMOS);
  });

  it("replaces only this connection's rules; config, run state and others stay", async () => {
    const before = {
      sync: {
        enabled: true,
        kinds: {
          "email.thread": {
            enabled: true,
            windowDays: 30,
            suggestedRules: {
              forums: { label: "Forums", when: [{ path: "x" }] },
            },
            connections: { "conn-1": { cursor: "2026-12-01T00:00:00.000Z" } },
            intake: {
              "conn-1": {
                exclude: [{ key: "old", label: "Old", when: [{ path: "y" }] }],
              },
              "conn-2": {
                exclude: [
                  { key: "theirs", label: "Theirs", when: [{ path: "z" }] },
                ],
              },
            },
          },
          event: { enabled: true },
        },
      },
    };
    const { toolId, read } = await freshTool(before);
    await setKindIntake(
      { toolId, kind: "email.thread", connectionId: "conn-1" },
      PROMOS
    );
    const k = (await read()).sync.kinds;
    expect(k["email.thread"].intake["conn-1"]).toEqual(PROMOS);
    expect(k["email.thread"].intake["conn-2"]).toEqual(
      before.sync.kinds["email.thread"].intake["conn-2"]
    );
    expect(k["email.thread"].connections).toEqual(
      before.sync.kinds["email.thread"].connections
    );
    expect(k["email.thread"].windowDays).toBe(30);
    expect(k["email.thread"].suggestedRules).toEqual(
      before.sync.kinds["email.thread"].suggestedRules
    );
    expect(k.event).toEqual({ enabled: true });
  });

  it("a run-state write keeps the rules, and a disconnect's clear keeps them", async () => {
    const { toolId, read } = await freshTool({});
    await setKindIntake(
      { toolId, kind: "email.thread", connectionId: "conn-1" },
      PROMOS
    );
    await patchKindState(
      { toolId, kind: "email.thread", connectionId: "conn-1" },
      { phase: "synced", cursor: "2026-12-02T00:00:00.000Z" }
    );
    let k = (await read()).sync.kinds["email.thread"];
    expect(k.intake["conn-1"]).toEqual(PROMOS);
    expect(k.connections["conn-1"].phase).toBe("synced");

    await clearConnectionSyncState(["conn-1"]);
    k = (await read()).sync.kinds["email.thread"];
    expect(k.connections).toEqual({});
    expect(k.intake["conn-1"]).toEqual(PROMOS);
  });

  it("says false when the tool row does not exist", async () => {
    await freshTool({});
    await expect(
      setKindIntake(
        { toolId: randomUUID(), kind: "event", connectionId: "c" },
        { exclude: [] }
      )
    ).resolves.toBe(false);
  });
});
