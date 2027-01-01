/**
 * A command run answers only the person who ran it: `intelligence.listRuns`
 * and `intelligence.getRun`, two members of one space. Real: the router, the
 * membership gate, the reads on PGlite.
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
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { intelligenceRouter } from "./intelligence.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const WS = randomUUID();
const ALICE_RUN = randomUUID();
const BOB_RUN = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const as = (userId: string) =>
  intelligenceRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into workspaces (id, name, owner_id) values ($1,'A',$2)`, [
    WS,
    ALICE,
  ]);
  for (const [user, role] of [
    [ALICE, "owner"],
    [BOB, "editor"],
  ]) {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)`,
      [WS, user, role]
    );
  }
  for (const [id, user] of [
    [ALICE_RUN, ALICE],
    [BOB_RUN, BOB],
  ]) {
    await q(
      `insert into command_runs (id, thread_id, command_id, workspace_id, user_id, status, started_at)
       values ($1,$2,$3,$4,$5,'completed', now())`,
      [id, randomUUID(), randomUUID(), WS, user]
    );
  }
});

describe("command runs answer the person who ran them", () => {
  it("listRuns lists the caller's own runs only", async () => {
    const alice = await as(ALICE).listRuns({});
    const bob = await as(BOB).listRuns({});
    expect(alice.runs.map((r) => r.id)).toEqual([ALICE_RUN]);
    expect(bob.runs.map((r) => r.id)).toEqual([BOB_RUN]);
  });

  it("getRun answers its own person, NOT_FOUND to another member", async () => {
    await expect(as(BOB).getRun({ id: BOB_RUN })).resolves.toMatchObject({
      id: BOB_RUN,
    });
    await expect(as(ALICE).getRun({ id: BOB_RUN })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
