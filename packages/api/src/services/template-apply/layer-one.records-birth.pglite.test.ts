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
    /** Runs once the build is done, before the record is written. */
    built: async (_workspaceId: string): Promise<void> => {},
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
    createWorkspaceFromDefinition: async (input: unknown) => {
      const made = await (
        actual.createWorkspaceFromDefinition as (
          i: unknown
        ) => Promise<{ workspaceId: string }>
      )(input);
      await h.built(made.workspaceId);
      return made;
    },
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

import {
  AUTOMATIONS_LISTED,
  AUTOMATIONS_TO_COME,
  reconcileWorkspaceFromDefinition,
  templateItemKey,
} from "@synap/database";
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

// Whatever door applies it (tRPC, Hub, MCP, an approval): they all build here.
// Negative control: drop `oweBirth` in `createWorkspaceFromDefinition`, and none
// is found.
it("a space built from a template owes one workspace.create, with its key", async () => {
  const { workspaceId } = await applyLayerOne({
    definition: {
      ...DEFINITION,
      workspaceName: "Announced studio",
      profiles: [{ ...DEFINITION.profiles[0]!, slug: "shoot_announced" }],
      views: [],
      bentoViewBlocks: [],
      layoutConfig: undefined,
    } as never,
    userId: OWNER,
    agentUserId: "agent-1",
    proposalId: "studio-announced",
    packageSlug: "studio-announced",
    createdBy: "user",
  });
  const { rows } = await h.client!.query<{
    type: string;
    user_id: string;
    workspace_id: string;
    payload: { data: Record<string, unknown>; agentUserId: string };
  }>(
    `select type, user_id, workspace_id, payload from event_outbox where subject_key = $1 and type = 'workspace.create.completed'`,
    [`workspace:${workspaceId}`]
  );
  expect(rows).toEqual([
    expect.objectContaining({ user_id: OWNER, workspace_id: workspaceId }),
  ]);
  expect(rows[0]!.payload).toMatchObject({
    agentUserId: "agent-1",
    data: {
      id: workspaceId,
      packageSlug: "studio-announced",
      createdBy: "user",
    },
  });
  const key = await h.client!.query<{ provisioning_proposal_id: string }>(
    `select provisioning_proposal_id from workspaces where id = $1`,
    [workspaceId]
  );
  expect(key.rows[0]!.provisioning_proposal_id).toBe("studio-announced");
});

it("a fact that cannot be owed leaves no space", async () => {
  await h.client!.exec(`alter table event_outbox rename to event_outbox_away`);
  try {
    await expect(
      applyLayerOne({
        definition: {
          ...DEFINITION,
          workspaceName: "Unannounced studio",
          profiles: [],
          views: [],
          bentoViewBlocks: [],
          layoutConfig: undefined,
        } as never,
        userId: OWNER,
        packageSlug: "studio-unannounced",
        createdBy: "user",
      })
    ).rejects.toThrow();
  } finally {
    await h.client!.exec(
      `alter table event_outbox_away rename to event_outbox`
    );
  }
  const { rows } = await h.client!.query(
    `select id from workspaces where name = 'Unannounced studio'`
  );
  expect(rows).toEqual([]);
});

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
  // Seven items, and the label the template gave the field "stage" (the
  // record's `fieldLabel:` key, language packs W2b): what a later pass
  // compares the field's label with, so a label the person gives stays theirs.
  expect(items.held).toHaveProperty(["fieldLabel:shoot.stage"], "Stage");
  expect(Object.keys(items.held)).toHaveLength(7 + 1);
  // And that its automations are listed: none is there to ask about.
  expect(rows[0]!.r).toEqual({
    given: { ...items.held, [AUTOMATIONS_LISTED]: AUTOMATIONS_TO_COME },
    unsure: [],
    // Written by software that keeps links: a missing one is told apart.
    knows: expect.arrayContaining(["kind", "link", "view"]),
  });
});

it("an item the build did not make is not recorded as given: the next pass brings it as new", async () => {
  h.built = async (workspaceId) => {
    await h.client!.query(
      `delete from views where workspace_id = $1 and type = 'table'`,
      [workspaceId]
    );
  };
  const definition = {
    ...DEFINITION,
    workspaceName: "Second studio",
    profiles: [{ ...DEFINITION.profiles[0]!, slug: "shoot_two" }],
    views: [{ name: "Shoots", type: "table", scopeProfileSlug: "shoot_two" }],
  };
  const { workspaceId } = await applyLayerOne({
    definition: definition as never,
    userId: OWNER,
    packageSlug: "studio-two",
    createdBy: "user",
  });
  h.built = async () => {};
  const recordNow = async () =>
    (
      await h.client!.query<{
        r: { given: Record<string, string>; unsure: string[] };
      }>(
        `select settings->'templateGiven'->'studio-two' as r from workspaces where id = $1`,
        [workspaceId]
      )
    ).rows[0]!.r;
  const key = templateItemKey.view("Shoots");
  const born = await recordNow();
  expect(born.given).toHaveProperty([templateItemKey.kind("shoot_two")]);
  expect(born.given).not.toHaveProperty([key]);
  expect(born.unsure).not.toContain(key);

  await reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: OWNER,
    definition: definition as never,
    installedByPackage: "studio-two",
    accepted: "update",
  });
  expect((await recordNow()).given).toHaveProperty([key]);
});
