/**
 * Index statistics and queue status count the whole pod, so they answer a pod
 * admin only. Real: the router and the pod-admin check on PGlite. Stubbed: the
 * two search services.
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
vi.mock("@synap/search", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  collectionService: { getCollectionStats: async () => ({ entities: 3 }) },
  indexingService: { getQueueStatus: () => ({ pending: 0 }) },
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { typesenseRouter } from "./typesense.js";

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const POD_ADMIN_WS = randomUUID();

const as = (userId: string) =>
  typesenseRouter.createCaller({ authenticated: true, userId } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into workspaces (id, name, owner_id, settings, system_slug)
     values ($1,'Pod admin',$2,'{}'::jsonb,'pod-admin')`,
    [POD_ADMIN_WS, ADMIN]
  );
  await h.client!.query(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [POD_ADMIN_WS, ADMIN]
  );
});

describe("pod-wide index reads", () => {
  it("answer a pod admin", async () => {
    await expect(as(ADMIN).getStats()).resolves.toEqual({ entities: 3 });
    await expect(as(ADMIN).getQueueStatus()).resolves.toEqual({ pending: 0 });
  });

  it("getStats refuses a person who is not a pod admin", async () => {
    await expect(as(MEMBER).getStats()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("getQueueStatus refuses a person who is not a pod admin", async () => {
    await expect(as(MEMBER).getQueueStatus()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
