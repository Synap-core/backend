/**
 * A view a template pass CREATES says which package installed it
 * (`metadata.installedByPackage`), through the real
 * `reconcileWorkspaceFromDefinition` on PGlite. The first installer keeps it,
 * and it is never `marketSource`: the updates list reads that as "this view is
 * a package of its own".
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import { pgliteAllTablesDdl } from "../../../api/src/__tests__/pglite-ddl.js";

const q = async <T = any>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const USER = "user-1";
const WS = randomUUID();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

describe("the installing package on a created view", () => {
  it("is stamped on creation, by the first installer only", async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1, 'Ops', $2, '{}'::jsonb, now(), now())`,
      [WS, USER]
    );
    const run = (names: string[], pkg: Record<string, string>) =>
      reconcileWorkspaceFromDefinition({
        workspaceId: WS,
        userId: USER,
        definition: {
          views: names.map((name) => ({ name, type: "whiteboard" })),
        } as never,
        accepted: "install",
        ...pkg,
      });
    await run(["Mine"], {});
    await run(["Mine", "Board"], { installedByPackage: "grants" });
    await run(["Mine", "Board", "Late"], { installedByPackage: "other" });

    const rows = await q<{ name: string; metadata: unknown }>(
      `select name, metadata from views where workspace_id = $1 order by name`,
      [WS]
    );
    expect(rows).toEqual([
      // Born with the name its package gave it, too.
      {
        name: "Board",
        metadata: { installedByPackage: "grants", nameFromTemplate: "Board" },
      },
      {
        name: "Late",
        metadata: { installedByPackage: "other", nameFromTemplate: "Late" },
      },
      { name: "Mine", metadata: {} },
    ]);
  });
});
