/**
 * Which applies share an existing kind with a space: creating the space and
 * installing onto it do, an accepted update does not. Through the real
 * `applyLayerOne` and `composeOntoBaseWorkspace`, the real create and the real
 * reconcile on PGlite. The rule itself is pinned beside the reconcile
 * (`reconcile-leaves-existing-access.pglite.test.ts`, @synap/database).
 * The result a person reads goes through the real `applyTemplate` and finisher.
 * Stubbed: the catalog read (the caller's own body is applied), the dependency
 * lookup, the data-change ledger (none pending), the job queue and the event
 * delivery.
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
  // The data-change ledger is read through postgres-js itself, which PGlite is
  // not: an unreadable ledger holds the version, whatever else happened.
  pendingTemplateDataChanges: async () => [],
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("../package-dependency-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import {
  readTemplateState,
  upsertPack,
  writeTemplateState,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import { composeOntoBaseWorkspace } from "../compose-overlay.js";
import { applyTemplate } from "./index.js";
import {
  applyItemChoices,
  itemChoices,
  readTemplateItems,
} from "./template-items.js";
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
  // The real table's composite key: sharing twice is one row.
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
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
      { slug: "recipe", name: "Recipe", reason: "not-in-this-space" },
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

const stateOf = async (id: string) =>
  readTemplateState(
    (
      await q<{ settings: Record<string, unknown> }>(
        `select settings from workspaces where id = $1`,
        [id]
      )
    )[0]!.settings
  );
const shareRecipe = (workspaceId: string) =>
  q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
    [RECIPE, workspaceId]
  );

describe("an update that left something out", () => {
  const bodyOf = (slug: string, version: string) => ({
    workspaceName: `Space ${slug}`,
    _meta: { slug, version },
    ...withRecipe,
  });
  const update = (slug: string, version: string, onto?: string) =>
    applyTemplate({
      definition: bodyOf(slug, version) as never,
      actor: { userId: OWNER },
      source: "test",
      ...(onto ? { targetWorkspaceId: onto } : {}),
      identity: {
        packageSlug: slug,
        packageVersion: version,
        ...(onto ? {} : { proposalId: slug, workspaceName: `Space ${slug}` }),
      },
    });

  it("names it in the result, and records the version once nothing is left out", async () => {
    const { workspaceId } = await apply("waits", "v-1", {});
    await settle(workspaceId, "v-1");

    const first = await update("waits", "v-2");
    expect(first.warning).toContain('"Recipe"');
    expect(await stateOf(workspaceId)).toMatchObject({
      version: "v-1",
      state: "partial",
    });

    await shareRecipe(workspaceId);
    const second = await update("waits", "v-2");
    expect(second.warning).toBeNull();
    // The version of the body that was applied, never the caller's label.
    expect(await stateOf(workspaceId)).toMatchObject({
      version: appliedPackageVersion(bodyOf("waits", "v-2")),
      state: "active",
    });
  });

  it("lets the version land once the person was asked and said no", async () => {
    const { workspaceId } = await apply("declined", "v-1", {});
    await settle(workspaceId, "v-1");
    const read = async () => [
      {
        workspaceId,
        packageSlug: "declined",
        items: await readTemplateItems({
          workspaceId,
          packageSlug: "declined",
          definition: withRecipe as never,
          playbooks: [],
          capabilities: undefined,
          automations: undefined,
          rules: undefined,
        }),
      },
    ];
    const [asked] = await read();
    expect(itemChoices(asked!.items)).toMatchObject([
      { label: '"Recipe" can be used in this space', suggested: false },
    ]);
    await applyItemChoices({
      userId: OWNER,
      ids: [],
      spaces: await read(),
    });

    const result = await update("declined", "v-2");

    expect(result.warning).toBeNull();
    expect(await stateOf(workspaceId)).toMatchObject({ state: "active" });
    expect(await usedIn()).toEqual([]);
  });

  it("does the same for a pack: its name in the result, its version as before", async () => {
    const { workspaceId } = await apply("host", "v-1", {});
    await settle(workspaceId, "v-1");
    await upsertPack(h.db, workspaceId, { slug: "cooking", version: "p-1" });

    const result = await update("cooking", "p-2", workspaceId);

    expect(result.warning).toContain('"Recipe"');
    const packs = (await stateOf(workspaceId))?.packs;
    expect(packs).toMatchObject([{ slug: "cooking", version: "p-1" }]);
  });
});

it("a rename onto a name the space already uses says so, unticked", () => {
  const rename = {
    id: "name:kind:1",
    rowId: "1",
    what: "kind" as const,
    key: "engagement",
    from: "Engagement",
    to: "Job",
    outcome: "offered" as const,
    suggested: false,
    sameName: true as const,
  };
  const choices = (name: object) =>
    itemChoices({
      names: [{ ...rename, ...name }],
      left: [],
      reach: [],
      moves: [],
      removed: [],
      doubles: [],
      settled: [],
      unread: null,
    });
  // Other spaces see the new name too: one reason never hides the other.
  expect(choices({ otherSpaces: 2 })[0]!.note).toBe(
    'You already have a type called "Job". 2 other spaces use this kind and will see the new name'
  );
  expect(choices({})).toEqual([
    {
      id: "name:kind:1",
      label: 'Kind "Engagement" becomes "Job"',
      suggested: false,
      note: 'You already have a type called "Job"',
    },
  ]);
});

describe("a first install that failed", () => {
  it("is a first install again when it is retried, then an update", async () => {
    const { workspaceId } = await apply("mine", "m-1", {});
    await settle(workspaceId, "m-1");
    const adopt = (version: string) =>
      applyLayerOne({
        definition: { workspaceName: "Adopted", ...withRecipe } as never,
        userId: OWNER,
        packageSlug: "adopted",
        packageVersion: version,
        createdBy: "provisioning",
        adoptWorkspaceId: workspaceId,
      });
    await q(`alter table space_access rename to space_access_away`);
    await expect(adopt("a-1")).rejects.toThrow();
    await q(`alter table space_access_away rename to space_access`);
    expect(await usedIn()).toEqual([]);

    await adopt("a-1");
    expect(await usedIn()).toEqual([workspaceId]);

    await settle(workspaceId, "a-1");
    await q(`delete from space_access`);
    await adopt("a-2");
    expect(await usedIn()).toEqual([]);
  });
});

describe("an extension put back on a space where its automation was archived", () => {
  const install = (workspaceId: string, version: string) =>
    applyTemplate({
      definition: {
        workspaceName: "Alerts",
        _meta: { slug: "alerts", version },
        automations: [
          {
            key: "digest",
            name: "Digest",
            description: version,
            triggerType: "manual",
            triggerConfig: {},
            flowDefinition: { nodes: [], edges: [] },
          },
        ],
      } as never,
      actor: { userId: OWNER },
      source: "test",
      targetWorkspaceId: workspaceId,
      identity: { packageSlug: "alerts", packageVersion: version },
    });

  it("a first install brings it; one archived since stays away", async () => {
    const { workspaceId } = await apply("office", "v-1", {});
    await settle(workspaceId, "v-1");
    await q(
      `insert into automations (id, workspace_id, created_by, name, status, trigger_type, trigger_config, flow_definition, metadata)
       values (gen_random_uuid(), $1, $2, 'Digest', 'archived', 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb,
               '{"templateKey":"digest","installedByPackage":"alerts"}'::jsonb)`,
      [workspaceId, OWNER]
    );
    const statuses = async () =>
      (
        await q<{ status: string }>(
          `select status from automations where workspace_id = $1 order by status`,
          [workspaceId]
        )
      ).map((r) => r.status);

    await install(workspaceId, "a-1");
    const now = await statuses();
    expect(now).toHaveLength(2);
    expect(now.filter((status) => status === "archived")).toHaveLength(1);

    await q(`update automations set status = 'archived'`);
    await install(workspaceId, "a-2");
    expect(await statuses()).toEqual(["archived", "archived"]);
  });
});
