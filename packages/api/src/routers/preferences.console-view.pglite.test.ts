/**
 * `preferences.consoleView` / `setShowOperations` on PGlite through the REAL
 * doors (founder, 15 Dec 2026, managed pods U1/U2): the pod OWNER is shown
 * the member console until their own "Show pod operations" choice is on, and
 * can turn it off again; a pod ADMIN always gets the admin console; anyone
 * else the member console. The choice is MERGED into `uiPreferences` (the
 * rest of the row survives).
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
import {
  syncGeneration,
  userPreferences,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { preferencesRouter } from "./preferences.js";

const OWNER = randomUUID();
const ADMIN = randomUUID();
const MEMBER = randomUUID();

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
  // `syncGeneration`: the mutation middleware's replica guard reads it.
  for (const t of [
    users,
    userPreferences,
    syncGeneration,
    workspaces,
    workspaceMembers,
  ])
    await h.client!.exec(ddlFor(t));
  for (const id of [OWNER, ADMIN, MEMBER])
    await h.client!.query(`insert into users (id, email) values ($1,$2)`, [
      id,
      `${id}@x.io`,
    ]);
  const space = randomUUID();
  await h.client!.query(
    `insert into workspaces (id, owner_id, name, settings, system_slug) values ($1,$2,'Pod admin','{}'::jsonb,'pod-admin')`,
    [space, OWNER]
  );
  for (const [userId, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [MEMBER, "editor"],
  ])
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, userId, role]
    );
  await as(OWNER).updateViewMode({ context: "entities", mode: "table" });
});

describe("preferences.consoleView", () => {
  it("shows the owner the member console until they turn operations on", async () => {
    expect(await as(OWNER).consoleView()).toEqual({
      podRole: "owner",
      showOperations: false,
      view: "member",
    });
    expect(await as(OWNER).setShowOperations({ showOperations: true })).toEqual(
      { podRole: "owner", showOperations: true, view: "admin" }
    );
    expect((await as(OWNER).consoleView()).view).toBe("admin");
    // And off again, at any time.
    await as(OWNER).setShowOperations({ showOperations: false });
    expect((await as(OWNER).consoleView()).view).toBe("member");
  });

  it("keeps the rest of uiPreferences when the choice is saved", async () => {
    await as(OWNER).setShowOperations({ showOperations: true });
    const ui = (
      await h.client!.query<{ ui: Record<string, unknown> }>(
        `select ui_preferences as ui from user_preferences where user_id = $1`,
        [OWNER]
      )
    ).rows[0]?.ui;
    expect(ui?.console).toEqual({ showOperations: true });
    expect(ui?.viewModes).toEqual({ entities: "table" });
  });

  it("always gives an admin the admin console, whatever they saved", async () => {
    await as(ADMIN).setShowOperations({ showOperations: false });
    expect(await as(ADMIN).consoleView()).toEqual({
      podRole: "admin",
      showOperations: false,
      view: "admin",
    });
  });

  it("never gives anyone else the admin console", async () => {
    await as(MEMBER).setShowOperations({ showOperations: true });
    expect(await as(MEMBER).consoleView()).toEqual({
      podRole: null,
      showOperations: true,
      view: "member",
    });
  });
});
