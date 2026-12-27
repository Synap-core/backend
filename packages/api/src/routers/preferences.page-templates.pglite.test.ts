/**
 * The person's own page templates (`preferences.pageTemplates`,
 * `savePageTemplate`, `removePageTemplate`) on PGlite through the REAL door:
 * a save MERGES into `uiPreferences`, the same name in a type replaces, a
 * recipe the shared list does not hold is refused, and a person reads and
 * edits theirs only.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig } from "drizzle-orm/pg-core";
import { syncGeneration, userPreferences, users } from "@synap/database/schema";
import { preferencesRouter } from "./preferences.js";

const U = randomUUID();
const OTHER = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: Parameters<typeof getTableConfig>[0]): string {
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
        : c.name === "ui_preferences"
          ? " default '{}'::jsonb"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const as = (userId: string) =>
  preferencesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    db: h.db,
  } as never);

beforeAll(async () => {
  // `syncGeneration`: the mutation middleware's replica guard reads it (an
  // empty table = this pod is not a read-only replica).
  for (const t of [users, userPreferences, syncGeneration])
    await h.client!.exec(ddlFor(t));
  await h.client!.query(`insert into users (id, email) values ($1,$2)`, [
    U,
    `${U}@x.io`,
  ]);
  await h.client!.query(`insert into users (id, email) values ($1,$2)`, [
    OTHER,
    `${OTHER}@x.io`,
  ]);
  await as(U).updateViewMode({ context: "entities", mode: "table" });
});

const names = async (userId = U) =>
  (await as(userId).pageTemplates()).templates.map(
    (t) => `${t.recipe.type}:${t.name}`
  );

describe("the person's page templates", () => {
  it("saves a recipe under a name and keeps the rest of uiPreferences", async () => {
    expect(await names()).toEqual([]);
    const { templates } = await as(U).savePageTemplate({
      name: " Weekly ",
      type: "page",
      template: "update",
      settings: { width: "wide" },
    });
    expect(templates).toMatchObject([
      {
        name: "Weekly",
        recipe: {
          type: "page",
          template: "update",
          settings: { width: "wide", theme: "paper" },
        },
      },
    ]);
    const { rows } = await h.client!.query<{ ui: Record<string, unknown> }>(
      `select ui_preferences as ui from user_preferences where user_id = $1`,
      [U]
    );
    expect(rows[0]?.ui.viewModes).toEqual({ entities: "table" });
  });

  it("the same name replaces within its type only", async () => {
    await as(U).savePageTemplate({
      name: "Weekly",
      type: "page",
      template: "report",
    });
    await as(U).savePageTemplate({
      name: "Weekly",
      type: "slides",
      template: "pitch",
    });
    expect((await names()).sort()).toEqual(["page:Weekly", "slides:Weekly"]);
  });

  it("refuses a recipe the shared list does not hold", async () => {
    await expect(
      as(U).savePageTemplate({ name: "X", type: "page", template: "pitch" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("another person has their own, and cannot remove these", async () => {
    // Their first save makes their preferences row.
    await as(OTHER).savePageTemplate({
      name: "Mine",
      type: "pdf",
      template: "memo",
    });
    expect(await names(OTHER)).toEqual(["pdf:Mine"]);
    const [first] = (await as(U).pageTemplates()).templates;
    await as(OTHER).removePageTemplate({ id: first!.id });
    expect(await names()).toHaveLength(2);
    await as(U).removePageTemplate({ id: first!.id });
    expect(await names()).toHaveLength(1);
  });
});
