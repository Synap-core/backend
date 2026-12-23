/**
 * A field Synap's own code needs on a built-in type is never retired at the
 * normal door: the answer is a plain sentence (rename it, or leave it off your
 * views). Any other field of the same built-in type, and the same slug on a
 * person's own type, stay retirable. Real PGlite, tables from the schema.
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
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  inspectPropertyDefRetirement,
  SYSTEM_NEEDS_FIELD_REASON,
} from "./retire-property-def.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of new Map(
    tables.map((t) => [getTableConfig(t).name, t])
  ).values())
    await h.client!.exec(ddlFor(t));
}, 60_000);

async function field(
  profileScope: string,
  profileSlug: string,
  fieldSlug: string
): Promise<string> {
  const profileId = randomUUID();
  const defId = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active) values ($1,$2,$2,'kind',$3,'pod',true)`,
    [profileId, profileSlug, profileScope]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, profile_id) values ($1,$2,'string','{}'::jsonb,$3)`,
    [defId, fieldSlug, profileId]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
    [profileId, defId]
  );
  return defId;
}

describe("retiring a field Synap needs", () => {
  it("refuses the title of a built-in type, with the plain sentence", async () => {
    const id = await field("system", "decision", "title");
    const r = await inspectPropertyDefRetirement(id);
    expect(r?.decision).toEqual({
      verdict: "refused",
      reasons: [SYSTEM_NEEDS_FIELD_REASON],
    });
    expect(SYSTEM_NEEDS_FIELD_REASON).toMatch(/rename it/);
  });

  it("refuses a lifecycle's status field of a built-in type", async () => {
    const id = await field("system", "issue", "issueStatus");
    expect((await inspectPropertyDefRetirement(id))?.decision.verdict).toBe(
      "refused"
    );
  });

  it("another field of a built-in type stays retirable", async () => {
    const id = await field("system", "decision", "alternatives");
    expect((await inspectPropertyDefRetirement(id))?.decision.verdict).toBe(
      "retirable"
    );
  });

  it("the same slug on a person's own type stays retirable", async () => {
    const id = await field("workspace", "my-kind", "title");
    expect((await inspectPropertyDefRetirement(id))?.decision.verdict).toBe(
      "retirable"
    );
  });
});
