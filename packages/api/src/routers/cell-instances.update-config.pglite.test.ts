/**
 * `cellInstances.updateConfig` on PGlite: what a client that sends the whole
 * config it read (`replace: true`) stores, and what one that says nothing does.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { cellInstancesRouter } from "./cell-instances.js";

const ALICE = randomUUID();
const WS = randomUUID();
const CELL = randomUUID();
const REAL = { label: "Bakers", profileSlug: "task", filter: { open: true } };

const save = (input: { config: Record<string, unknown>; replace?: boolean }) =>
  cellInstancesRouter
    .createCaller({
      authenticated: true,
      userId: ALICE,
      workspaceId: WS,
    } as never)
    .updateConfig({ id: CELL, ...input });
const stored = async () =>
  (
    await h.client!.query<{ config: unknown }>(
      `select config from cell_instances where id = $1`,
      [CELL]
    )
  ).rows[0].config;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into workspaces (id, name, owner_id) values ($1,'space',$2)`,
    [WS, ALICE]
  );
});
beforeEach(async () => {
  await h.client!.query(`delete from cell_instances`);
  await h.client!.query(
    `insert into cell_instances (id, workspace_id, user_id, cell_type, config) values ($1,$2,$3,'stat-card',$4::jsonb)`,
    [CELL, WS, ALICE, JSON.stringify(REAL)]
  );
});

describe("saving a cell's settings", () => {
  it("a client that says nothing and sends nothing changes nothing", async () => {
    const answer = await save({ config: {} });
    expect(await stored()).toEqual(REAL);
    // The answer is what is stored, so the client's own copy is right again.
    expect(answer.config).toEqual(REAL);
  });

  it("a client that says nothing changes the keys it sends, no other", async () => {
    await save({ config: { label: "Bakers to hire" } });
    expect(await stored()).toEqual({ ...REAL, label: "Bakers to hire" });
  });

  it("a client that sends the whole config can remove a key", async () => {
    await save({ config: { profileSlug: "task" }, replace: true });
    expect(await stored()).toEqual({ profileSlug: "task" });
  });
});
