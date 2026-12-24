/**
 * `resolvePodOwnerUserId` is deterministic (A5): the OWNER of the pod-admin
 * space, else its EARLIEST-joined admin. It read `findFirst` over
 * owner|admin with no order, so a pod with an owner and admins answered
 * whichever row the planner met first, and its 16 callers (notices, seeds,
 * attributions) could land on an admin.
 *
 * On PGlite, a heap scan returns rows in insertion order, so each case
 * inserts the row the old read would have answered FIRST and the right
 * answer after it: the unordered read fails here, the ordered one passes.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { workspaces, workspaceMembers } from "@synap/database/schema";
import { resolvePodOwnerUserId } from "./pod-owner.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const POD_ADMIN_WS = randomUUID();

async function member(userId: string, role: string, joinedAt: string) {
  await h.client!.query(
    `insert into workspace_members (id, workspace_id, user_id, role, joined_at)
     values ($1, $2, $3, $4, $5)`,
    [randomUUID(), POD_ADMIN_WS, userId, role, joinedAt]
  );
}

beforeAll(async () => {
  await h.client!.exec(ddlFor(workspaces as never));
  await h.client!.exec(ddlFor(workspaceMembers as never));
  await h.client!.query(
    `insert into workspaces (id, name, system_slug) values ($1, 'Pod admin', 'pod-admin')`,
    [POD_ADMIN_WS]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from workspace_members;`);
});

describe("resolvePodOwnerUserId", () => {
  it("answers the owner, not an admin who joined (and was stored) first", async () => {
    await member("admin-early", "admin", "2026-01-01T00:00:00Z");
    await member("the-owner", "owner", "2026-06-01T00:00:00Z");
    expect(await resolvePodOwnerUserId()).toBe("the-owner");
  });

  it("with no owner, answers the EARLIEST-joined admin, whatever the storage order", async () => {
    await member("admin-late", "admin", "2026-06-01T00:00:00Z");
    await member("admin-early", "admin", "2026-01-01T00:00:00Z");
    expect(await resolvePodOwnerUserId()).toBe("admin-early");
  });

  it("ignores editors and viewers, and answers null with no owner or admin", async () => {
    await member("an-editor", "editor", "2025-01-01T00:00:00Z");
    expect(await resolvePodOwnerUserId()).toBeNull();
    await member("the-admin", "admin", "2026-01-01T00:00:00Z");
    expect(await resolvePodOwnerUserId()).toBe("the-admin");
  });
});
