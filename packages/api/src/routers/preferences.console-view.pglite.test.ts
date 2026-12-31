/**
 * `preferences.consoleView` / `setViewAs` on PGlite through the REAL doors
 * (decision 7020a986, 29 Dec 2026): a pod owner or admin is shown the admin
 * console until they view as a member; nobody views as more than their own
 * role. The choice is MERGED into `uiPreferences` and into its `console` key
 * (the rest of the row survives).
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

/** The caller's stored `uiPreferences`. */
async function storedUi(userId: string) {
  const { rows } = await h.client!.query<{ ui: Record<string, unknown> }>(
    `select ui_preferences as ui from user_preferences where user_id = $1`,
    [userId]
  );
  return rows[0]?.ui;
}

const ownerView = {
  podRole: "owner",
  viewAs: "owner",
  view: "admin",
  showOperations: true,
};

describe("preferences.consoleView", () => {
  it("shows the owner the admin console, until they view as a member, and back", async () => {
    expect(await as(OWNER).consoleView()).toEqual(ownerView);
    const member = {
      podRole: "owner",
      viewAs: "member",
      view: "member",
      showOperations: false,
    };
    expect(await as(OWNER).setViewAs({ viewAs: "member" })).toEqual(member);
    expect(await as(OWNER).consoleView()).toEqual(member);
    expect(await as(OWNER).setViewAs({ viewAs: "admin" })).toEqual({
      ...ownerView,
      viewAs: "admin",
    });
    expect(await as(OWNER).setViewAs({ viewAs: "owner" })).toEqual(ownerView);
  });

  it("keeps the member console of an owner who had turned operations off, until they choose", async () => {
    await h.client!.query(
      `update user_preferences set ui_preferences = '{"viewModes":{"entities":"table"},"console":{"showOperations":false}}'::jsonb where user_id = $1`,
      [OWNER]
    );
    expect((await as(OWNER).consoleView()).viewAs).toBe("member");
    expect(await as(OWNER).setViewAs({ viewAs: "owner" })).toEqual(ownerView);
    expect(await as(OWNER).consoleView()).toEqual(ownerView);
  });

  it("keeps what sits beside the choice, in uiPreferences and in its console key", async () => {
    await h.client!.query(
      `update user_preferences set ui_preferences = '{"viewModes":{"entities":"table"},"console":{"showOperations":true,"later":"kept"}}'::jsonb where user_id = $1`,
      [OWNER]
    );
    await as(OWNER).setViewAs({ viewAs: "admin" });
    expect(await storedUi(OWNER)).toEqual({
      viewModes: { entities: "table" },
      console: { showOperations: true, later: "kept", viewAs: "admin" },
    });
  });

  it("shows an admin the admin console, or a member's when they ask, never the owner's", async () => {
    const admin = {
      podRole: "admin",
      viewAs: "admin",
      view: "admin",
      showOperations: true,
    };
    expect(await as(ADMIN).consoleView()).toEqual(admin);
    expect((await as(ADMIN).setViewAs({ viewAs: "member" })).view).toBe(
      "member"
    );
    await expect(as(ADMIN).setViewAs({ viewAs: "owner" })).rejects.toThrow(
      /your own role/
    );
    // Refused: what they had chosen stays.
    expect((await as(ADMIN).consoleView()).viewAs).toBe("member");
  });

  it("never gives anyone else the admin console", async () => {
    await expect(as(MEMBER).setViewAs({ viewAs: "admin" })).rejects.toThrow(
      /your own role/
    );
    expect(await as(MEMBER).consoleView()).toEqual({
      podRole: null,
      viewAs: "member",
      view: "member",
      showOperations: false,
    });
  });
});
