/**
 * A space's VISUAL IDENTITY (`settings.identity`, decision 8ec6b558: the
 * project's colour slot + icon) through the existing settings door,
 * `workspaces.update`.
 *
 * Driven through the REAL procedure → REAL `WorkspaceRepository.update` → REAL
 * SQL on PGlite. Stubbed: the permission gate (switchable: granted, or
 * proposed with the data captured), the event append and side-effect bus.
 *
 * Pinned:
 *   - a valid identity is stored and comes back through the client-safe
 *     projection the user-facing reads use (`projectWorkspaceSettings`);
 *   - a governed update files the identity in the proposal's data (projected
 *     settings), so the approval replay writes it;
 *   - an invalid identity (slot out of range or not an integer, an icon that
 *     is not one emoji or `glyph:<name>`, an unknown key) is refused as
 *     BAD_REQUEST BEFORE the permission gate, and nothing is written;
 *   - `null` clears it.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  perm: { granted: true } as Record<string, unknown>,
  permCalls: [] as Array<{ data?: { settings?: Record<string, unknown> } }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: async (args: (typeof h.permCalls)[number]) => {
    h.permCalls.push(args);
    return h.perm;
  },
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  emitSideEffects: () => undefined,
  // The door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { projectWorkspaceSettings } from "@synap/database";
import {
  workspaces,
  syncGeneration,
  eventOutbox,
} from "@synap/database/schema";
import { workspacesRouter } from "./workspaces.js";

const OWNER = "owner-1";
const WS = randomUUID();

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

const storedSettings = async () =>
  (
    await h.client!.query<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [WS]
    )
  ).rows[0]!.settings;

const caller = () =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: OWNER,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

beforeAll(async () => {
  for (const t of [workspaces, syncGeneration, eventOutbox])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.query(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'Sales', $2, '{}'::jsonb, now(), now())`,
    [WS, OWNER]
  );
});

beforeEach(() => {
  h.perm = { granted: true };
  h.permCalls.length = 0;
});

describe("workspaces.update — settings.identity", () => {
  it("a valid identity is stored and read back through the client projection", async () => {
    const identity = { colorSlot: 3, icon: "🚀" };
    const res = await caller().update({ id: WS, settings: { identity } });
    expect(res.status).toBe("updated");
    const stored = await storedSettings();
    expect(stored.identity).toEqual(identity);
    const projected = projectWorkspaceSettings({ settings: stored })
      .settings as Record<string, unknown>;
    expect(projected.identity).toEqual(identity);
  });

  it("a governed update carries the identity in the proposal's data", async () => {
    h.perm = { granted: false, proposalId: "p-1" };
    const identity = { colorSlot: 12, icon: "glyph:rocket" };
    const res = await caller().update({ id: WS, settings: { identity } });
    expect(res).toMatchObject({ status: "proposed", proposalId: "p-1" });
    expect(h.permCalls).toHaveLength(1);
    expect(h.permCalls[0]!.data?.settings).toEqual({ identity });
  });

  it.each([
    ["slot 0", { colorSlot: 0 }],
    ["slot 13", { colorSlot: 13 }],
    ["a fractional slot", { colorSlot: 2.5 }],
    ["a slot as text", { colorSlot: "3" }],
    ["two emoji", { icon: "🚀🚀" }],
    ["plain text", { icon: "rocket" }],
    ["a malformed glyph", { icon: "glyph:Rocket_Ship" }],
    ["an unknown key", { colorSlot: 3, colour: "red" }],
    ["not an object", "blue"],
  ])("%s is refused before the gate, nothing written", async (_, identity) => {
    const before = await storedSettings();
    await expect(
      caller().update({ id: WS, settings: { identity } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.permCalls).toHaveLength(0);
    expect(await storedSettings()).toEqual(before);
  });

  it("null clears it", async () => {
    await caller().update({ id: WS, settings: { identity: null } });
    expect((await storedSettings()).identity).toBeNull();
  });
});
