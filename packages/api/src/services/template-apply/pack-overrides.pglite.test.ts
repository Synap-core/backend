/**
 * An overlay's explicit `overrides:` (catalog README "Layers: base, overlays,
 * packs"): it may rename the space, a kind's displayName or the Home, and then
 * owns that name. What wins, per key: the person's edit, then the overlay, then
 * the base. Through the real install and update doors on PGlite: the base by
 * `applyLayerOne`, the overlay by `composeOntoBaseWorkspace`, an update's
 * renames by `readTemplateItems` + `applyItemChoices`, the Home by
 * `planTemplateHome` (the preview and the apply are one function). Stubbed: the
 * catalog read, the dependency lookup, the data-change ledger, the job queue
 * and the event delivery.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
import {
  composeOntoBaseWorkspace,
  overlayDefinitionForIdentifiedBase,
} from "../compose-overlay.js";
import { applyLayerOne } from "./layer-one.js";
import { planTemplateHome } from "./template-home.js";
import {
  applyItemChoices,
  itemChoices,
  readTemplateItems,
} from "./template-items.js";

const OWNER = randomUUID();
const OVERLAY = "pack-ops";
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);

/**
 * One base per test (a template is installed once per pod): its own slug,
 * space name and kind, so no test shares a row with another.
 */
function scenario(n: number) {
  const base = `ops-${n}`;
  const kind = `job${n}`;
  const names = {
    space: `Client work ${n}`,
    kind: `Job ${n}`,
    overlaySpace: `Operations ${n}`,
    overlayKind: `Engagement ${n}`,
  };
  const overrides = [
    { key: "workspace.name", reason: "The trade calls it Operations." },
    { key: `profiles.${kind}.displayName`, reason: "A job is an engagement." },
  ];
  const baseBody = (more: object = {}) => ({
    workspaceName: names.space,
    profiles: [{ slug: kind, displayName: names.kind }],
    ...more,
  });
  /** The base's own update: it once called them what the overlay does now. */
  const baseUpdate = baseBody({
    formerWorkspaceNames: [names.overlaySpace],
    profiles: [
      {
        slug: kind,
        displayName: names.kind,
        formerNames: [names.overlayKind],
      },
    ],
  });
  const overlayBody = (withOverrides: boolean) => ({
    workspaceName: names.overlaySpace,
    profiles: [{ slug: kind, displayName: names.overlayKind }],
    ...(withOverrides ? { overrides } : {}),
  });
  let workspaceId = "";
  return {
    base,
    names,
    overlayBody,
    baseUpdate,
    get workspaceId() {
      return workspaceId;
    },
    async installBase(version = "v-1", body: object = baseBody()) {
      const done = await applyLayerOne({
        definition: body as never,
        userId: OWNER,
        proposalId: base,
        packageSlug: base,
        packageVersion: version,
        workspaceName: names.space,
        createdBy: "provisioning",
      });
      workspaceId = done.workspaceId;
      await writeTemplateState(
        h.db as never,
        workspaceId,
        { state: "active", version },
        { userId: OWNER }
      );
      return done;
    },
    async compose(version: string, withOverrides: boolean) {
      const report = await composeOntoBaseWorkspace({
        composeTargetWorkspaceId: workspaceId,
        userId: OWNER,
        definition: overlayBody(withOverrides) as never,
        overlay: { slug: OVERLAY, version },
      });
      // The finisher's part: the version landed.
      await upsertPack(h.db, workspaceId, { slug: OVERLAY, version });
      return report;
    },
    async live() {
      const [space] = await q<{ name: string }>(
        `select name from workspaces where id = $1`,
        [workspaceId]
      );
      const [type] = await q<{ display_name: string }>(
        `select display_name from profiles where slug = $1 and owner_id = $2`,
        [kind, workspaceId]
      );
      return { space: space?.name, kind: type?.display_name };
    },
    async personRenames(space: string, kindName: string) {
      await q(`update workspaces set name = $2 where id = $1`, [
        workspaceId,
        space,
      ]);
      await q(
        `update profiles set display_name = $3 where slug = $1 and owner_id = $2`,
        [kind, workspaceId, kindName]
      );
    },
    /** What an update of `slug` to `definition` offers on this space. */
    async offered(slug: string, definition: object) {
      const items = await readTemplateItems({
        workspaceId,
        packageSlug: slug,
        definition: definition as never,
        playbooks: [],
        capabilities: undefined,
        automations: undefined,
        rules: undefined,
      });
      return {
        items,
        names: items.names.filter((c) => c.outcome === "offered"),
      };
    },
  };
}

const packsOf = async (workspaceId: string) =>
  readTemplateState(
    (
      await q<{ settings: Record<string, unknown> }>(
        `select settings from workspaces where id = $1`,
        [workspaceId]
      )
    )[0]!.settings
  )?.packs;

describe("an overlay that overrides the space's name and a kind's", () => {
  it("gives its names on install, and records what it overrides", async () => {
    const s = scenario(1);
    await s.installBase();
    expect(await s.live()).toEqual({
      space: s.names.space,
      kind: s.names.kind,
    });

    await s.compose("p-1", true);

    expect(await s.live()).toEqual({
      space: s.names.overlaySpace,
      kind: s.names.overlayKind,
    });
    expect(await packsOf(s.workspaceId)).toMatchObject([
      {
        slug: OVERLAY,
        overrides: ["profiles.job1.displayName", "workspace.name"],
      },
    ]);
  });

  it("without an overrides entry, the base's names stay (today's rule)", async () => {
    const s = scenario(2);
    await s.installBase();

    await s.compose("p-1", false);

    expect(await s.live()).toEqual({
      space: s.names.space,
      kind: s.names.kind,
    });
    expect((await packsOf(s.workspaceId))?.[0]?.overrides).toBeUndefined();
    // Nor does its next version offer them: a name it does not override is
    // the base's.
    expect((await s.offered(OVERLAY, s.overlayBody(false))).names).toEqual([]);
  });

  it("an overlay that starts overriding in an update offers its names, ticked", async () => {
    const s = scenario(3);
    await s.installBase();
    await s.compose("p-1", false);

    const { items, names } = await s.offered(OVERLAY, s.overlayBody(true));
    expect(names.map((c) => [c.what, c.from, c.to, c.suggested])).toEqual(
      expect.arrayContaining([
        ["space", s.names.space, s.names.overlaySpace, true],
        ["kind", s.names.kind, s.names.overlayKind, true],
      ])
    );
    await applyItemChoices({
      userId: OWNER,
      ids: itemChoices(items)
        .filter((c) => c.suggested)
        .map((c) => c.id),
      spaces: [{ workspaceId: s.workspaceId, packageSlug: OVERLAY, items }],
    });

    expect(await s.live()).toEqual({
      space: s.names.overlaySpace,
      kind: s.names.overlayKind,
    });
  });

  it("the base's own update does not take an overridden name back", async () => {
    const s = scenario(4);
    await s.installBase();
    await s.compose("p-1", true);

    // The base once called them what the overlay does now: without the
    // override it would offer to rename them back.
    expect((await s.offered(s.base, s.baseUpdate)).names).toEqual([]);
    await s.installBase("v-2", s.baseUpdate);

    expect(await s.live()).toEqual({
      space: s.names.overlaySpace,
      kind: s.names.overlayKind,
    });
  });

  it("a name the person gave survives both layers' updates", async () => {
    const s = scenario(5);
    await s.installBase();
    await s.compose("p-1", true);
    await s.personRenames("My shop", "Gig");

    expect((await s.offered(s.base, s.baseUpdate)).names).toEqual([]);
    expect((await s.offered(OVERLAY, s.overlayBody(true))).names).toEqual([]);
    await s.installBase("v-2", s.baseUpdate);
    await s.compose("p-2", true);

    expect(await s.live()).toEqual({ space: "My shop", kind: "Gig" });
  });

  it("a name the person gave before the overlay came stays theirs", async () => {
    const s = scenario(6);
    await s.installBase();
    await s.personRenames("Our desk", "Task");

    await s.compose("p-1", true);

    expect(await s.live()).toEqual({ space: "Our desk", kind: "Task" });
  });
});

describe("an overlay that overrides the Home", () => {
  const home = { kind: "cell", cellKey: "pack-ops:board" };
  const withHome = (overrides: boolean) =>
    ({
      workspaceName: "Operations",
      layoutConfig: { primarySurface: home, sidebarItems: [] },
      ...(overrides
        ? {
            overrides: [
              { key: "home", reason: "The trade opens on its board." },
            ],
          }
        : {}),
    }) as never;

  it("keeps it when composed onto a base that has its own template", () => {
    expect(
      (
        overlayDefinitionForIdentifiedBase(withHome(true)) as {
          layoutConfig?: { primarySurface?: unknown };
        }
      ).layoutConfig?.primarySurface
    ).toEqual(home);
    // Without the entry it is stripped, as before.
    expect(
      (
        overlayDefinitionForIdentifiedBase(withHome(false)) as {
          layoutConfig?: { primarySurface?: unknown };
        }
      ).layoutConfig
    ).not.toHaveProperty("primarySurface");
  });

  it("sets it on the space, where without the entry it is only offered", async () => {
    const s = scenario(7);
    await s.installBase();
    const plan = (overrides: boolean) =>
      planTemplateHome({
        workspaceId: s.workspaceId,
        packageSlug: OVERLAY,
        definition: withHome(overrides),
      });

    expect(await plan(false)).toMatchObject({ act: "offer", extension: true });
    expect(await plan(true)).toMatchObject({
      act: "set",
      choice: { kind: "cell", cellKey: home.cellKey },
    });
  });

  it("the base's own update only offers its Home once the overlay overrides it", async () => {
    const s = scenario(8);
    await s.installBase();
    const baseHome = {
      workspaceName: s.names.space,
      layoutConfig: {
        primarySurface: { kind: "cell", cellKey: "ops-8:start" },
        sidebarItems: [],
      },
    } as never;
    const plan = () =>
      planTemplateHome({
        workspaceId: s.workspaceId,
        packageSlug: s.base,
        definition: baseHome,
      });
    expect(await plan()).toMatchObject({ act: "set" });

    await upsertPack(h.db, s.workspaceId, {
      slug: OVERLAY,
      version: "p-1",
      overrides: ["home"],
    });

    expect(await plan()).toMatchObject({ act: "offer" });
    expect(await plan()).not.toHaveProperty("extension");
  });
});
