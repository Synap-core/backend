/**
 * `preferences.updateDocumentPage` on PGlite through the REAL door (founder,
 * 4 Dec 2026: the reader sets the document page's width, remembered per
 * person): it saves `uiPreferences.documentPage` and MERGES (the rest of
 * `uiPreferences` survives), clears with `null`, and refuses a width outside
 * the page's range.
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
  await as(U).updateViewMode({ context: "entities", mode: "table" });
});


describe("preferences.updateDocumentPage", () => {
  it("saves the page width and keeps everything else in uiPreferences", async () => {
    await as(U).updateDocumentPage({ width: 960 });
    const read = async () =>
      (
        await h.client!.query<{ ui: Record<string, unknown> }>(
          `select ui_preferences as ui from user_preferences where user_id = $1`,
          [U]
        )
      ).rows[0]?.ui;
    expect((await read())?.documentPage).toEqual({ width: 960 });
    expect((await read())?.viewModes).toEqual({ entities: "table" });
    // `null` is the page's default again.
    await as(U).updateDocumentPage({ width: null });
    expect((await read())?.documentPage).toEqual({ width: null });
  });

  it("refuses a width outside the page's range, or not a whole px", async () => {
    await expect(as(U).updateDocumentPage({ width: 200 })).rejects.toThrow();
    await expect(as(U).updateDocumentPage({ width: 99999 })).rejects.toThrow();
    await expect(as(U).updateDocumentPage({ width: 700.5 })).rejects.toThrow();
  });
});
