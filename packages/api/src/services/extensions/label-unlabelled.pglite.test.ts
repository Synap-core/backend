/**
 * The label pass (`label-unlabelled.ts`) and what switching off does with a row
 * that carries no label, through the REAL procedure and writers on PGlite.
 * Stubbed as in `switch.pglite.test.ts`: the catalog body of a template, the
 * event append, the audit line and the job queue.
 *
 * Fixtures are shaped like the catalog: `_meta` carries only `slug` (and a
 * name), the install time is the ledger's `packs[].installedAt`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /**
     * Filing a proposal reads through the module's own handle inside its
     * transaction, which one PGlite connection cannot serve: those tests run
     * a transaction's body on the same handle. Everywhere else it is a REAL
     * transaction, so a switch that read outside its own would hang.
     */
    inlineTransactions: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema }) as unknown as {
          transaction: (fn: (tx: unknown) => unknown) => unknown;
        };
        const real = db.transaction.bind(db);
        db.transaction = (fn) => (state.inlineTransactions ? fn(db) : real(fn));
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
    templates: new Map<string, unknown>(),
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    // The structure merge has its own tests; here every row is there already.
    reconcileWorkspaceFromDefinition: async () => ({
      profiles: { added: [] },
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
  // Owed for real (`event_outbox`); the after-commit delivery is not run.
  dispatchOwed: async () => 0,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) =>
    h.templates.get(slug) ?? null,
}));

import { workspacesRouter } from "../../routers/workspaces.js";
import { registerWorkspaceExecutors } from "../../routers/proposals/executors/workspace.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { labelUnlabelledRows } from "./label-unlabelled.js";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

const OWNER = randomUUID();
const WS = randomUUID();
const DAY = 24 * 60 * 60 * 1000;
const INSTALLED = new Date("2026-06-01T10:00:00.000Z");
const at = (ms: number) => new Date(INSTALLED.getTime() + ms).toISOString();
const MIN = 60 * 1000;

const template = (
  slug: string,
  ws: Record<string, unknown>,
  pkg: Record<string, unknown> = {}
) =>
  h.templates.set(slug, {
    source: "cache",
    version: "h-1",
    dependencies: [],
    workspaceDefinition: { profiles: [], views: [], ...ws },
    packageDefinition: { _meta: { slug }, workspaceName: slug, ...pkg },
  });

function publishTemplates() {
  h.templates.clear();
  template("base", {});
  template("ops", { views: [{ name: "Suppliers", type: "table" }] });
  template(
    "grants",
    {
      views: [
        { name: "Grants board", type: "kanban" },
        { name: "Shared board", type: "table" },
        { name: "Suppliers", type: "table" },
      ],
      flowAutomations: [{ name: "Nightly scan" }],
    },
    {}
  );
  template("events", {
    views: [{ name: "Shared board", type: "table" }],
  });
}

const OFF = {
  at: "2026-06-02T00:00:00.000Z",
  by: OWNER,
  hidden: { kinds: [], views: [] },
  paused: { playbooks: [], automations: [] },
  removed: { homeBlocks: [], sidebarItems: [], actionButtons: [] },
};

async function seed(opts: { installedAt?: string; eventsOff?: boolean } = {}) {
  for (const t of [
    "workspaces",
    "workspace_members",
    "profiles",
    "views",
    "playbooks",
    "automations",
    "playbook_automations",
  ])
    await q(`delete from ${t}`);
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Operations',$2,'ops',$3::jsonb)`,
    [
      WS,
      OWNER,
      JSON.stringify({
        template: {
          slug: "ops",
          version: "h-1",
          state: "active",
          at: "t0",
          packs: [
            {
              slug: "grants",
              version: "h-1",
              installedAt: opts.installedAt ?? INSTALLED.toISOString(),
            },
            {
              slug: "events",
              version: "h-1",
              installedAt: INSTALLED.toISOString(),
              ...(opts.eventsOff ? { off: OFF } : {}),
            },
          ],
        },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
    [WS, OWNER]
  );
}

const view = async (name: string, createdAt: string, metadata = "{}") => {
  const id = randomUUID();
  await q(
    `insert into views (id, workspace_id, user_id, name, type, metadata, config, created_at) values ($1,$2,$3,$4,'kanban',$5::jsonb,'{}'::jsonb,$6)`,
    [id, WS, OWNER, name, metadata, createdAt]
  );
  return id;
};
const automation = async (name: string, createdAt: string) => {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, status, metadata, flow_definition, created_at)
     values ($1,$2,$3,$4,'cron','{"expression":"0 3 * * *","timezone":"UTC"}'::jsonb,'active','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,$5)`,
    [id, WS, OWNER, name, createdAt]
  );
  return id;
};
const metaOf = async (table: "views" | "automations", id: string) =>
  (
    await q<{ metadata: Record<string, unknown> }>(
      `select metadata from ${table} where id = $1`,
      [id]
    )
  )[0]!.metadata;
const allMeta = async () => ({
  views: await q(`select id, name, metadata from views order by id`),
  automations: await q(
    `select id, name, metadata from automations order by id`
  ),
});
const settingsOf = async () =>
  (
    await q<{ settings: Record<string, any> }>(
      `select settings from workspaces where id = $1`,
      [WS]
    )
  )[0]!.settings;
const offOf = async (slug = "grants") =>
  (await settingsOf()).template.packs.find(
    (p: { slug: string }) => p.slug === slug
  )?.off;

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);
const turn = (on: boolean, slug = "grants") =>
  as(OWNER).setExtension({ workspaceId: WS, slug, on });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'o@x.test','Owner','human')`,
    [OWNER]
  );
  registerWorkspaceExecutors();
}, 120_000);

beforeEach(async () => {
  h.inlineTransactions = false;
  publishTemplates();
  await seed();
});

describe("an old row that can be proved to be the extension's", () => {
  it("an old view and automation made at install time are labelled; renamed, off still hides the view", async () => {
    const board = await view("Grants board", at(2 * MIN));
    const scan = await automation("Nightly scan", at(-3 * MIN));

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([
      { slug: "grants", views: [board], automations: [scan] },
    ]);
    expect(await metaOf("views", board)).toMatchObject({
      installedByPackage: "grants",
      nameFromTemplate: "Grants board",
    });
    expect(await metaOf("automations", scan)).toMatchObject({
      installedByPackage: "grants",
    });

    await q(`update views set name = 'My board' where id = $1`, [board]);
    await turn(false);
    expect((await offOf()).hidden.views).toEqual([board]);
    expect((await offOf()).paused.automations).toEqual([scan]);
  });

  it("a second run writes nothing", async () => {
    await view("Grants board", at(0));
    await automation("Nightly scan", at(0));
    await labelUnlabelledRows(WS);
    const once = await allMeta();

    const again = await labelUnlabelledRows(WS);

    expect(again.labelled).toEqual([]);
    expect(await allMeta()).toEqual(once);
  });

  it("an existing label, even another package's, is never overwritten", async () => {
    const stamped = await view(
      "Grants board",
      at(0),
      JSON.stringify({ installedByPackage: "events" })
    );
    const before = await allMeta();

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(await metaOf("views", stamped)).toEqual({
      installedByPackage: "events",
    });
    expect(await allMeta()).toEqual(before);
  });
});

describe("an install that stamped its rows leaves proof, and then a bare row is the person's", () => {
  it("a stamped view of the pack in the window: the person's same-name view is not labelled, and off leaves it visible", async () => {
    const stamped = await view(
      "Grants kit",
      at(0),
      JSON.stringify({ installedByPackage: "grants" })
    );
    const mine = await view("Grants board", at(-MIN));

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(await metaOf("views", mine)).toEqual({});
    await turn(false);
    expect((await offOf()).hidden.views).toEqual([stamped]);
    expect((await q(`select id from views where id = $1`, [mine])).length).toBe(
      1
    );
  });

  it("the proof is per kind: a stamped automation does not stop an old view", async () => {
    await q(`delete from automations`);
    const stampedAuto = await automation("Nightly digest", at(0));
    await q(
      `update automations set metadata = '{"installedByPackage":"grants"}'::jsonb where id = $1`,
      [stampedAuto]
    );
    const mineAuto = await automation("Nightly scan", at(MIN));
    const board = await view("Grants board", at(MIN));

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([
      { slug: "grants", views: [board], automations: [] },
    ]);
    expect(await metaOf("automations", mineAuto)).toEqual({});
  });
});

describe("a name that is not proved stays the person's", () => {
  it("a same-name view made days later is not labelled, is listed, and off leaves it visible", async () => {
    const mine = await view("Grants board", at(3 * DAY));
    const nearest = await view("Suppliers", at(0));

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(out.doubtful).toBeGreaterThan(0);
    expect(await metaOf("views", mine)).toEqual({});
    // Also declared by the space's own template: never this extension's.
    expect(await metaOf("views", nearest)).toEqual({});

    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    const grants = extensions.find((e) => e.slug === "grants")!;
    expect(grants.adds!.views).toEqual([
      { id: mine, name: "Grants board", matchedByName: true },
    ]);
    const res = await turn(false);
    expect((await offOf()).hidden.views).toEqual([]);
    expect(res.message).not.toContain("1 view");
    expect((await q(`select id from views where id = $1`, [mine])).length).toBe(
      1
    );
  });

  it("a name two extensions declare, one of them off, is not labelled", async () => {
    await seed({ eventsOff: true });
    const shared = await view("Shared board", at(0));

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(await metaOf("views", shared)).toEqual({});
  });

  it("an empty or unreadable install time labels nothing", async () => {
    await seed({ installedAt: "" });
    const board = await view("Grants board", at(0));

    expect((await labelUnlabelledRows(WS)).labelled).toEqual([]);
    expect(await metaOf("views", board)).toEqual({});
  });

  it("the copy built into the image labels nothing, unless the catalog never served this pod", async () => {
    const board = await view("Grants board", at(0));
    const events = h.templates.get("events") as Record<string, unknown>;
    h.templates.set("events", { ...events, source: "bundle" });

    const out = await labelUnlabelledRows(WS);
    expect(out.labelled).toEqual([]);
    expect(out.skipped).toContain("events");
    expect(await metaOf("views", board)).toEqual({});

    h.templates.set("events", {
      ...events,
      source: "bundle",
      catalogReached: false,
    });
    expect((await labelUnlabelledRows(WS)).labelled).toEqual([
      { slug: "grants", views: [board], automations: [] },
    ]);
  });

  it("base that cannot be read labels nothing", async () => {
    const board = await view("Grants board", at(0));
    h.templates.delete("base");

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(out.skipped).toContain("base");
    expect(await metaOf("views", board)).toEqual({});
  });

  it("a space with nothing unlabelled near an install reads no template", async () => {
    await view("Grants board", at(3 * DAY));
    const resolve = vi.fn(async () => null);

    const out = await labelUnlabelledRows(WS, { resolve });

    expect(out).toEqual({ labelled: [], doubtful: 0 });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("a template on the space that cannot be read labels nothing", async () => {
    const board = await view("Grants board", at(0));
    h.templates.delete("events");

    const out = await labelUnlabelledRows(WS);

    expect(out.labelled).toEqual([]);
    expect(out.skipped).toContain("events");
    expect(await metaOf("views", board)).toEqual({});
  });
});
