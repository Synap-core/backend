/**
 * Which applies share an existing kind with a space: creating the space and
 * installing onto it do, an accepted update does not. Through the real
 * `applyLayerOne` and `composeOntoBaseWorkspace`, the real create and the real
 * reconcile on PGlite. The rule itself is pinned beside the reconcile
 * (`reconcile-leaves-existing-access.pglite.test.ts`, @synap/database).
 * Stubbed: the catalog read (the caller's own body is applied), the job queue.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // PGlite is one connection: the lock door has nothing to pin.
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { upsertPack, writeTemplateState } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { composeOntoBaseWorkspace } from "../compose-overlay.js";
import { applyLayerOne } from "./layer-one.js";

const OWNER = randomUUID();
const RECIPE = randomUUID();
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const withRecipe = {
  profiles: [{ slug: "recipe", displayName: "Recipe", scope: "shared" }],
};
const apply = (slug: string, version: string, body: object) =>
  applyLayerOne({
    definition: { workspaceName: `Space ${slug}`, ...body } as never,
    userId: OWNER,
    proposalId: slug,
    packageSlug: slug,
    packageVersion: version,
    workspaceName: `Space ${slug}`,
    createdBy: "provisioning",
  });
const usedIn = async () =>
  (
    await q<{ workspace_id: string }>(
      `select workspace_id from space_access where object_id = $1`,
      [RECIPE]
    )
  ).map((r) => r.workspace_id);
const settle = (id: string, version: string) =>
  writeTemplateState(
    h.db as never,
    id,
    { state: "active", version },
    { userId: OWNER }
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);
beforeEach(async () => {
  await q(`delete from space_access`);
  await q(`delete from profiles`);
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints)
     values ($1, 'recipe', 'Recipe', 'shared', 'kind', 'pod', true, '{}'::jsonb)`,
    [RECIPE]
  );
});

describe("which applies share an existing kind with a space", () => {
  it("creating the space does", async () => {
    const { workspaceId } = await apply("born-with", "v-1", withRecipe);
    expect(await usedIn()).toEqual([workspaceId]);
  });

  it("an accepted update does not, and says what it left out", async () => {
    const { workspaceId } = await apply("updated", "v-1", {});
    await settle(workspaceId, "v-1");
    const again = await apply("updated", "v-2", withRecipe);
    expect(again).toMatchObject({ workspaceId, outcome: "reconciled" });
    expect(again.reconciled?.profiles.leftOut).toEqual([
      { slug: "recipe", reason: "not-in-this-space" },
    ]);
    expect(await usedIn()).toEqual([]);
  });

  it("a pack's first install onto a space does; its next version does not", async () => {
    const { workspaceId } = await apply("base", "v-1", {});
    await settle(workspaceId, "v-1");
    const compose = () =>
      composeOntoBaseWorkspace({
        composeTargetWorkspaceId: workspaceId,
        userId: OWNER,
        definition: withRecipe as never,
        packageSlug: "cooking",
        overlay: { slug: "cooking", version: "p-1" },
      } as never);
    await compose();
    expect(await usedIn()).toEqual([workspaceId]);

    await upsertPack(h.db, workspaceId, { slug: "cooking", version: "p-1" });
    await q(`delete from space_access`);
    await compose();
    expect(await usedIn()).toEqual([]);
  });
});
