/**
 * A space's BIRTH through the template apply records what the template gave it
 * (`settings.templateGiven`), on PGlite with the real create core and re-sync:
 * a birth and an update must name one item the same way, or everything the
 * space was born with would read as new.
 */
import { beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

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
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
  };
});
vi.mock("./resolve-target.js", () => ({
  resolveTarget: async () => ({ found: false }),
}));
vi.mock("./base-defaults.js", () => ({
  reconcileBaseDefaults: async () => undefined,
}));
vi.mock("../workspace-start-page.js", () => ({
  applyDeclaredStartPage: async () => undefined,
}));
vi.mock("@synap/jobs", () => ({
  getBoss: () => ({ send: async () => undefined }),
}));

import { reconcileWorkspaceFromDefinition } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { applyLayerOne } from "./layer-one.js";

const OWNER = randomUUID();
const DEFINITION = {
  workspaceName: "Studio",
  profiles: [
    {
      slug: "shoot",
      displayName: "Shoot",
      properties: [
        {
          slug: "stage",
          label: "Stage",
          valueType: "string",
          enumValues: ["open"],
          enumOptions: [{ key: "open", label: "Open" }],
        },
      ],
    },
  ],
  views: [{ name: "Shoots", type: "table", scopeProfileSlug: "shoot" }],
  bentoLayout: [
    { widgetType: "clock", pos: { x: 0, y: 0, w: 2, h: 2 }, config: {} },
  ],
  bentoViewBlocks: [{ viewName: "Shoots", pos: { x: 0, y: 2, w: 4, h: 4 } }],
  layoutConfig: { sidebarItems: [{ kind: "profile", profileSlug: "shoot" }] },
};

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into users (id, email) values ($1, 'o@x.test')`,
    [OWNER]
  );
}, 120_000);

it("a birth records every item, by the names an update reads them under", async () => {
  const { workspaceId } = await applyLayerOne({
    definition: DEFINITION as never,
    userId: OWNER,
    packageSlug: "studio",
    createdBy: "user",
  });
  const { rows } = await h.client!.query<{
    r: { given: Record<string, string>; unsure: string[] };
  }>(
    `select settings->'templateGiven'->'studio' as r from workspaces where id = $1`,
    [workspaceId]
  );
  const { items } = await reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: OWNER,
    definition: DEFINITION as never,
    installedByPackage: "studio",
    dryRun: true,
  });
  // Everything is there, and nothing of it reads as something to add.
  expect(items.added).toEqual({});
  expect(Object.keys(items.held)).toHaveLength(7);
  expect(rows[0]!.r).toEqual({ given: items.held, unsure: [] });
});
