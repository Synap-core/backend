/**
 * The projector through the REAL needs-you reads on PGlite: a session fact
 * files one row, the same fact again changes nothing, and the fact that clears
 * the ask settles the row. `needs_you_items` comes from its migrations.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.tables = Object.values(actual).filter((v) => is(v, PgTable));
  const schema = await import("@synap/database/schema");
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { projectFact } from "./project-subject.js";

const ME = "user-me";
const LABEL = "Pick the plan";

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
    const def = [
      "created_at",
      "updated_at",
      "timestamp",
      "started_at",
    ].includes(c.name)
      ? " default now()"
      : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const migration = (file: string) =>
  readFileSync(
    new URL(`../../../../../database/migrations/${file}`, import.meta.url),
    "utf8"
  );

const items = async () =>
  (
    await q<{
      attention_key: string;
      user_id: string;
      kind: string;
      projected_at: Date;
      settled_at: Date | null;
      settled_fact_id: string | null;
    }>(`select * from needs_you_items`)
  ).rows;

const outputs = (slotStatus: string) =>
  JSON.stringify([
    // Still the agent's to do, so the session is not up for review.
    { kind: "code", label: "Build it", status: "pending" },
    {
      kind: "decision",
      label: LABEL,
      owner: "human",
      status: slotStatus,
      blockedReason: "decision",
      owedSince: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);

beforeAll(async () => {
  await h.client!.exec(migration("0568_needs_you_items.sql"));
  await h.client!.exec(migration("0569_needs_you_items_cause_key.sql"));
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
}, 60_000);

describe("needs-you projector: a session's facts", { timeout: 60_000 }, () => {
  it("files one row, leaves it alone on a redelivery, then settles it", async () => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
       values ($1, $2, 'Plan', 'Plan', 'active', 'playbook', $3::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
      [id, ME, outputs("pending")]
    );
    const asked = {
      factType: "focus_session.slot_asked.completed",
      subjectId: id,
      factId: randomUUID(),
    };
    await projectFact(asked);
    const [filed, ...more] = await items();
    expect(more).toEqual([]);
    expect(filed).toMatchObject({
      user_id: ME,
      kind: "owed-slot",
      settled_at: null,
    });

    await projectFact(asked);
    expect(await items()).toEqual([filed]);

    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [id, outputs("done")]
    );
    const cleared = randomUUID();
    await projectFact({
      factType: "slot.transition.completed",
      subjectId: `${id}/${LABEL}`,
      factId: cleared,
    });
    const [settled, ...rest] = await items();
    expect(rest).toEqual([]);
    expect(settled!.attention_key).toBe(filed!.attention_key);
    expect(settled!.settled_at).not.toBeNull();
    expect(settled!.settled_fact_id).toBe(cleared);
  });
});
