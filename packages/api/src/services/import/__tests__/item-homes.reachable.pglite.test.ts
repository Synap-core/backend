/**
 * `reachableImportWorkspaces` on a real Postgres (PGlite): the spaces an
 * import may place items in are the person's live memberships. An archived
 * space is never a candidate (dogfood 14 Dec 2026: the AI placed vault notes
 * in two archived spaces, "New Workspace" and an old command center).
 */

import { describe, it, expect, vi, beforeAll } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { db } from "@synap/database";
import { reachableImportWorkspaces } from "../item-homes.js";

const LIVE = "11111111-1111-4111-8111-111111111111";
const ARCHIVED = "22222222-2222-4222-8222-222222222222";

beforeAll(async () => {
  await h.client!.exec(`
    create table users (id text primary key, user_type text, created_by_user_id text);
    create table api_keys (user_id text, linked_user_id text, is_active boolean, revoked_at timestamptz);
    create table workspaces (id text primary key, name text not null, description text, archived_at timestamptz);
    create table workspace_members (workspace_id text not null, user_id text not null);
    insert into users values ('person-1', 'human', null);
    insert into workspaces values ('${LIVE}', 'Research', 'Questions', null);
    insert into workspaces values ('${ARCHIVED}', 'New Workspace', null, now());
    insert into workspace_members values ('${LIVE}', 'person-1'), ('${ARCHIVED}', 'person-1');
  `);
});

describe("reachableImportWorkspaces", () => {
  it("offers the person's live spaces only, never an archived one", async () => {
    const spaces = await reachableImportWorkspaces(db, "person-1");
    expect(spaces).toEqual([
      { id: LIVE, name: "Research", description: "Questions" },
    ]);
  });
});
