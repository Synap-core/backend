/**
 * THE relation writer's "property" path (`writeRelation({ via: "property" })`)
 * keeps what the property → relation sync wrote with its own insert before
 * wave 1: the edge lands in the workspace it is given, carries the property as
 * provenance, is skipped when the same (source, target, type) exists in ANY
 * workspace, and an exposure type is refused by the writer itself (the sync's
 * def filter is no longer the only floor). On PGlite, through the real writer.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const d = drizzle(client, { schema });
  return { ...actual, db: d, getDb: async () => d };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { writeRelation } from "../relation-writer.js";
import { EXPOSURE_RELATION_TYPES } from "../../../utils/project-scope.js";

const USER = randomUUID();
const WS = randomUUID();
const OTHER_WS = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? type === "uuid"
        ? " primary key default gen_random_uuid()"
        : " primary key"
      : "";
    return `"${c.name}" ${type}${pk}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const rowsOf = (source: string, target: string, type: string) =>
  q<{ workspace_id: string | null; user_id: string; metadata: unknown }>(
    `select workspace_id, user_id, metadata from relations
     where source_entity_id = $1 and target_entity_id = $2 and type = $3`,
    [source, target, type]
  ).then((r) => r.rows);

const write = (
  source: string,
  target: string,
  type: string,
  workspaceId: string | null = WS
) =>
  writeRelation({
    via: "property",
    sourceEntityId: source,
    targetEntityId: target,
    type,
    propertySlug: "post-campaign",
    workspaceId,
    userId: USER,
  });

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
});

describe("writeRelation via property", () => {
  it("writes the edge in the given workspace, with the property as provenance", async () => {
    const [src, tgt] = [randomUUID(), randomUUID()];
    expect(await write(src, tgt, "part_of_campaign")).toEqual({
      status: "created",
    });
    expect(await rowsOf(src, tgt, "part_of_campaign")).toEqual([
      {
        workspace_id: WS,
        user_id: USER,
        metadata: { source: "property_sync", propertySlug: "post-campaign" },
      },
    ]);
  });

  it("skips an edge that exists in ANY workspace: no twin", async () => {
    const [src, tgt] = [randomUUID(), randomUUID()];
    expect((await write(src, tgt, "part_of_campaign", OTHER_WS)).status).toBe(
      "created"
    );
    expect(await write(src, tgt, "part_of_campaign", WS)).toEqual({
      status: "exists",
    });
    const rows = await rowsOf(src, tgt, "part_of_campaign");
    expect(rows.map((r) => r.workspace_id)).toEqual([OTHER_WS]);
  });

  it("refuses every exposure type, and writes nothing", async () => {
    expect(EXPOSURE_RELATION_TYPES.length).toBeGreaterThan(0);
    for (const type of EXPOSURE_RELATION_TYPES) {
      const [src, tgt] = [randomUUID(), randomUUID()];
      expect((await write(src, tgt, type)).status, type).toBe("failed");
      expect(await rowsOf(src, tgt, type), type).toEqual([]);
    }
  });
});
