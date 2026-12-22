/**
 * Switching an extension off and on (`workspaces.setExtension`,
 * `workspaces.extensions`) through the REAL procedure, the REAL permission
 * gate, the REAL approval executor and the REAL writers, on PGlite with every
 * table. Stubbed: what a template's catalog body says (`resolveWorkspace
 * Template`), the event append, the audit line and the job queue.
 *
 * The space: template `ops`, extensions `grants` (the one switched) and
 * `events`, both on. Rows rule out:
 *  - a round trip that does not give back exactly the earlier state;
 *  - something the person had paused started again, a trigger replaced by a new
 *    automation, a missed run caught up;
 *  - a record or a link touched;
 *  - a failure midway that leaves the space half switched;
 *  - a kind, view, process or automation shared with the space's template or
 *    another ON extension taken from them, one shared with an extension that
 *    is OFF left hidden when this one comes back;
 *  - an agent's call applied, or its approval run as a template install;
 *  - a viewer's call applied, a stranger told the space exists.
 *
 * Cannot see: the hiding of the listed kinds and views (another change), the
 * Hub and MCP wiring (`workspace-ops-doors.test.ts`).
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
  return { ...actual, db, getDb: async () => db, eventRepository };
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

import { runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerWorkspaceExecutors } from "../../routers/proposals/executors/workspace.js";
import { storedProposalFields } from "../../routers/proposals/executors/shared.js";
import { workspacesRouter } from "../../routers/workspaces.js";
import { buildProposalSummary } from "../../utils/permission-check.js";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

const OWNER = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const id = Object.fromEntries(
  [
    "grant",
    "supplier",
    "event",
    "company",
    "board",
    "suppliers",
    "renamed",
    "home",
    "find",
    "personPaused",
    "draft",
    "weekly",
    "trigger",
    "pausedTrigger",
    "scan",
    "broken",
    "digest",
    "rec1",
    "rec2",
    "rec3",
    "link",
  ].map((k) => [k, randomUUID()])
) as Record<string, string>;

/** A template as the resolver returns it. */
const template = (
  slug: string,
  name: string,
  ws: Record<string, unknown>,
  pkg: Record<string, unknown> = {},
  dependencies: unknown[] = []
) =>
  h.templates.set(slug, {
    source: "cache",
    version: "h-1",
    dependencies,
    workspaceDefinition: { profiles: [], views: [], ...ws },
    packageDefinition: { _meta: { slug, name }, workspaceName: name, ...pkg },
  });

const GRANTS_BUTTON = {
  profileSlug: "grant",
  surface: "detail",
  kind: "playbook",
  label: "Find",
};

function publishTemplates() {
  h.templates.clear();
  template("base", "Base", {
    flowAutomations: [{ name: "Weekly digest" }],
  });
  template(
    "ops",
    "Operations",
    {
      profiles: [{ slug: "supplier" }],
      views: [{ name: "Suppliers", type: "table" }],
      layoutConfig: {
        sidebarItems: [{ kind: "profile", profileSlug: "supplier" }],
      },
    },
    { playbooks: [{ name: "Weekly review" }] }
  );
  template("events", "Events", { profiles: [{ slug: "event" }] });
  template(
    "grants",
    "Grants",
    {
      profiles: [
        { slug: "grant" },
        { slug: "supplier" },
        { slug: "event" },
        { slug: "company" },
      ],
      views: [
        { name: "Grants board", type: "kanban" },
        { name: "Suppliers", type: "table" },
        { name: "Old grants", type: "table" },
      ],
      flowAutomations: [
        { name: "Nightly scan" },
        { name: "Broken scan" },
        { name: "Weekly digest" },
      ],
      layoutConfig: {
        sidebarItems: [
          { kind: "profile", profileSlug: "supplier" },
          { kind: "profile", profileSlug: "grant" },
          { kind: "view", viewName: "Grants board" },
        ],
      },
      bentoLayout: [
        {
          widgetType: "grants-radar",
          pos: { x: 0, y: 0, w: 4, h: 2 },
          config: { days: 30 },
        },
      ],
      bentoViewBlocks: [{ viewName: "Grants board", pos: {} }],
    },
    {
      playbooks: [
        { name: "Find grants" },
        { name: "Paused by me" },
        { name: "Draft pack" },
        { name: "Weekly review" },
      ],
      actionPlacements: [{ ...GRANTS_BUTTON, ref: "Find grants" }],
    }
  );
}

const stamp = (slug: string) => JSON.stringify({ installedByPackage: slug });
const market = (slug: string) =>
  JSON.stringify({ marketSource: { packageSlug: slug } });
const CRON = JSON.stringify({ expression: "0 3 * * *", timezone: "UTC" });
const MISSED = "2026-01-01T03:00:00.000Z";

const BLOCKS = [
  { id: "mine", kind: "widget", widgetType: "notes", pos: { y: 0 } },
  {
    id: "overlay-widget-0-a1",
    kind: "widget",
    widgetType: "grants-radar",
    config: { days: 30 },
    pos: { y: 4 },
  },
  // The same tile, placed by the person: it is theirs.
  {
    id: "my-radar",
    kind: "widget",
    widgetType: "grants-radar",
    config: { days: 30 },
    pos: { y: 8 },
  },
  { id: "overlay-view-0-a2", kind: "view", viewId: id.board, pos: { y: 12 } },
  { id: "mine-last", kind: "view", viewId: id.suppliers, pos: { y: 16 } },
];
const SIDEBAR = [
  { kind: "profile", profileSlug: "grant" },
  { kind: "profile", profileSlug: "supplier" },
  { kind: "view", viewName: "Grants board", viewId: id.board },
  { kind: "external", url: "https://x.example" },
];
const BUTTONS = [
  { ...GRANTS_BUTTON, ref: id.find },
  {
    profileSlug: "supplier",
    surface: "detail",
    kind: "capability",
    ref: "mail.send",
    label: "Mail",
  },
];
const pack = (slug: string) => ({ slug, version: "h-1", installedAt: "t0" });

async function seed() {
  for (const t of [
    "workspaces",
    "workspace_members",
    "profiles",
    "views",
    "playbooks",
    "automations",
    "playbook_automations",
    "entities",
    "links",
    "focus_sessions",
    "proposals",
  ])
    await q(`delete from ${t}`);
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Operations',$2,'ops',$3::jsonb)`,
    [
      WS,
      OWNER,
      JSON.stringify({
        theme: "dark",
        layout: { sidebarItems: SIDEBAR, theme: "dark" },
        actionPlacements: BUTTONS,
        template: {
          slug: "ops",
          version: "h-1",
          state: "active",
          at: "t0",
          packs: [pack("grants"), pack("events")],
        },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(),$1,$2,'owner'), (gen_random_uuid(),$1,$3,'viewer')`,
    [WS, OWNER, VIEWER]
  );
  for (const [slug, scope, home] of [
    ["grant", "workspace", WS],
    ["supplier", "workspace", WS],
    ["event", "workspace", WS],
    ["company", "system", null],
  ] as const)
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, is_active) values ($1,$2,$3,$4,$5,true)`,
      [id[slug], slug, slug, scope, home]
    );
  for (const [key, name, type, meta, config] of [
    ["board", "Grants board", "kanban", stamp("grants"), "{}"],
    ["suppliers", "Suppliers", "table", "{}", "{}"],
    // Was "Old grants", older than the stamp, renamed by the person.
    ["renamed", "My grants", "table", "{}", "{}"],
    [
      "home",
      "Home",
      "bento",
      JSON.stringify({ homeScope: "workspace" }),
      JSON.stringify({ layout: "bento", blocks: BLOCKS }),
    ],
  ])
    await q(
      `insert into views (id, workspace_id, user_id, name, type, metadata, config) values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
      [id[key!], WS, OWNER, name, type, meta, config]
    );
  for (const [key, name, status, meta] of [
    ["find", "Find grants", "active", market("grants")],
    ["personPaused", "Paused by me", "paused", market("grants")],
    ["draft", "Draft pack", "draft", market("grants")],
    ["weekly", "Weekly review", "active", market("ops")],
  ])
    await q(
      `insert into playbooks (id, workspace_id, name, status, metadata, created_by) values ($1,$2,$3,$4,$5::jsonb,$6)`,
      [id[key!], WS, name, status, meta, OWNER]
    );
  for (const [key, name, status, meta] of [
    ["trigger", "When a grant opens", "active", "{}"],
    ["pausedTrigger", "Every morning", "paused", "{}"],
    // Older than the stamp: matched by its name.
    ["scan", "Nightly scan", "active", "{}"],
    ["broken", "Broken scan", "error", stamp("grants")],
    ["digest", "Weekly digest", "active", "{}"],
  ])
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, status, metadata, next_run_at, flow_definition)
       values ($1,$2,$3,$4,'cron',$5::jsonb,$6,$7::jsonb,$8,'{"nodes":[],"edges":[]}'::jsonb)`,
      [id[key!], WS, OWNER, name, CRON, status, meta, MISSED]
    );
  for (const trigger of ["trigger", "pausedTrigger"])
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'activator')`,
      [id.find, id[trigger]]
    );
  for (const [key, kind] of [
    ["rec1", "grant"],
    ["rec2", "grant"],
    ["rec3", "supplier"],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title) values ($1,$2,$3,$4,$5,$6)`,
      [id[key!], OWNER, WS, id[kind!], kind, key]
    );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, workspace_id) values ($1,'entity',$2,'entity',$3,'relates_to',$4)`,
    [id.link, id.rec1, id.rec3, WS]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, playbook_id, goal, status) values
       (gen_random_uuid(),$1,$2,$3,'Run','active'), (gen_random_uuid(),$1,$2,$3,'Done','closed')`,
    [OWNER, WS, id.find]
  );
}

const statuses = async (table: "playbooks" | "automations") =>
  Object.fromEntries(
    (
      await q<{ name: string; status: string }>(
        `select name, status from ${table} order by name`
      )
    ).map((r) => [r.name, r.status])
  );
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
const blocksOf = async () =>
  (
    await q<{ config: { blocks: Array<{ id: string }> } }>(
      `select config from views where id = $1`,
      [id.home]
    )
  )[0]!.config.blocks;

/** All a person could see change, `at` stamps and planned slots aside. */
const state = async () => {
  const {
    template: t,
    installedPacks: _mirror,
    ...settings
  } = await settingsOf();
  return {
    settings: {
      layout: settings.layout,
      actionPlacements: settings.actionPlacements,
      theme: settings.theme,
    },
    packs: t.packs,
    views: await q(`select id, name, config, metadata from views order by id`),
    playbooks: await q(`select id, name, status from playbooks order by id`),
    automations: await q(
      `select id, name, status, trigger_config, metadata from automations order by id`
    ),
    records: await q(`select * from entities order by id`),
    links: await q(`select * from links order by id`),
    // Its own runs: the gate opens a session for an agent's proposals.
    sessions: await q(
      `select * from focus_sessions where playbook_id is not null order by id`
    ),
    kinds: await q(`select * from profiles order by id`),
  };
};

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);
const turn = (on: boolean, slug = "grants", userId = OWNER) =>
  as(userId).setExtension({ workspaceId: WS, slug, on });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
       ($1,'o@x.test','Owner','human'), ($2,'v@x.test','Viewer','human'), ($3,'s@x.test','Stranger','human')`,
    [OWNER, VIEWER, STRANGER]
  );
  await q(
    `insert into users (id, email, user_type, agent_type, created_by_user_id) values ($1,'a@x.test','agent','claude-code',$2)`,
    [AGENT, OWNER]
  );
  registerWorkspaceExecutors();
}, 120_000);

beforeEach(async () => {
  h.inlineTransactions = false;
  publishTemplates();
  await seed();
});

describe("off", () => {
  it("lists what it brought and only that, pauses only what was running, and says so", async () => {
    const res = await turn(false);

    expect(res).toMatchObject({ status: "updated", warnings: [], skipped: [] });
    expect(res.message).toBe(
      "Grants is off in Operations. Hidden: 1 type, 1 view. Paused: 1 process, 1 automation. 2 records and their links stay. 1 open session continues."
    );
    const off = await offOf();
    expect(off).toMatchObject({
      by: OWNER,
      hidden: { kinds: ["grant"], views: [id.board] },
      paused: { playbooks: [id.find] },
    });
    expect([...off.paused.automations].sort()).toEqual(
      [id.trigger, id.scan].sort()
    );
    expect(await statuses("playbooks")).toEqual({
      "Draft pack": "draft",
      "Find grants": "paused",
      "Paused by me": "paused",
      "Weekly review": "active",
    });
    expect(await statuses("automations")).toEqual({
      "Broken scan": "error",
      "Every morning": "paused",
      "Nightly scan": "paused",
      "Weekly digest": "active",
      "When a grant opens": "paused",
    });
  });

  it("takes its home blocks, sidebar items and buttons out; the person's own tile and the shared item stay", async () => {
    await turn(false);

    expect((await blocksOf()).map((b) => b.id)).toEqual([
      "mine",
      "my-radar",
      "mine-last",
    ]);
    const settings = await settingsOf();
    expect(settings.layout).toEqual({
      sidebarItems: [SIDEBAR[1], SIDEBAR[3]],
      theme: "dark",
    });
    expect(settings.actionPlacements).toEqual([BUTTONS[1]]);
  });

  it("a failure midway leaves the space as it was, and the same call then works", async () => {
    const before = await state();
    await h.client!.exec(`
      create function refuse_pause() returns trigger language plpgsql as
        $$ begin raise exception 'pause refused'; end $$;
      create trigger refuse_pause before update on automations
        for each row execute function refuse_pause();`);
    try {
      await expect(turn(false)).rejects.toThrow();
      expect(await state()).toEqual(before);
    } finally {
      await h.client!.exec(
        `drop trigger refuse_pause on automations; drop function refuse_pause;`
      );
    }

    expect(await turn(false)).toMatchObject({ status: "updated" });
    expect((await offOf()).paused.playbooks).toEqual([id.find]);
  });

  it("said twice, the second changes nothing", async () => {
    await turn(false);
    const once = await state();
    expect(await turn(false)).toMatchObject({ status: "unchanged" });
    expect(await state()).toEqual(once);
  });

  it.each([
    ["its own template", "grants"],
    ["the space's template", "ops"],
    ["another extension that is on", "events"],
  ])(
    "%s cannot be read: refused with the reason, nothing written",
    async (_n, slug) => {
      const before = await state();
      h.templates.delete(slug);
      await expect(turn(false)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: expect.stringContaining(`"${slug}"`),
      });
      expect(await state()).toEqual(before);
    }
  );

  it("the space's own template has no switch", async () => {
    await expect(turn(false, "ops")).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining("own template"),
    });
  });
});

describe("on", () => {
  it("off then on gives back exactly the earlier state; no record, link, kind or session changes", async () => {
    const before = await state();
    await turn(false);
    const during = await state();
    expect(during).not.toEqual(before);
    for (const same of ["records", "links", "sessions", "kinds"] as const)
      expect(during[same]).toEqual(before[same]);

    const res = await turn(true);

    expect(res.message).toBe(
      "Grants is on in Operations. Shown again: 1 type, 1 view. Resumed: 1 process, 1 automation."
    );
    expect(await state()).toEqual(before);
  });

  it("a missed run is not caught up: each resumed clock is planned forward", async () => {
    const slot = async (key: string) =>
      (
        await q<{ next_run_at: Date | null }>(
          `select next_run_at from automations where id = $1`,
          [id[key]]
        )
      )[0]!.next_run_at;
    await turn(false);
    expect(await slot("scan")).toBeNull();
    await turn(true);
    expect((await slot("scan"))!.getTime()).toBeGreaterThan(Date.now());
    expect((await slot("trigger"))!.getTime()).toBeGreaterThan(Date.now());
  });

  it("skips what was deleted or changed while it was off, and says so", async () => {
    await turn(false);
    await q(`delete from views where id = $1`, [id.board]);
    await q(`update automations set status = 'archived' where id = $1`, [
      id.scan,
    ]);

    const res = await turn(true);

    expect(res.status).toBe("updated");
    expect(res.skipped.join("; ")).toContain("1 view deleted since");
    expect(res.skipped.join("; ")).toContain('"Nightly scan" was changed');
    expect(res.message).toContain("Not put back:");
    expect((await statuses("automations"))["Nightly scan"]).toBe("archived");
    expect((await blocksOf()).map((b) => b.id)).toEqual([
      "mine",
      "overlay-widget-0-a1",
      "my-radar",
      "mine-last",
    ]);
    expect(await offOf()).toBeUndefined();
  });

  it("works from the stored ids when its template can no longer be read", async () => {
    const before = await state();
    await turn(false);
    h.templates.delete("grants");
    expect(await turn(true)).toMatchObject({ status: "updated" });
    expect(await state()).toEqual(before);
  });

  it("an unreadable off record is refused and kept", async () => {
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,packs,0,off}', '"yes"'::jsonb) where id = $1`,
      [WS]
    );
    const before = await state();
    await expect(turn(true)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await state()).toEqual(before);
  });

  it("what it shares with an extension that is off too comes back with it", async () => {
    await turn(false, "grants");
    // The last one of the two that brought `event`: it hides it.
    await turn(false, "events");
    expect((await offOf("events")).hidden.kinds).toEqual(["event"]);

    await turn(true, "grants");

    expect((await offOf("events")).hidden.kinds).toEqual([]);
    expect(await offOf("grants")).toBeUndefined();
  });
});

describe("the read", () => {
  it("says before the switch what it would hide, pause and leave, and who requires it", async () => {
    template("events", "Events", { profiles: [{ slug: "event" }] }, {}, [
      { slug: "grants", kind: "workspace", relation: "require" },
    ]);
    const { extensions } = await as(VIEWER).extensions({ workspaceId: WS });

    expect(extensions.map((e) => [e.slug, e.state])).toEqual([
      ["grants", "on"],
      ["events", "on"],
    ]);
    expect(extensions[0]).toMatchObject({
      name: "Grants",
      offAt: null,
      refusal: null,
      adds: {
        types: [{ slug: "grant", name: "grant" }],
        views: [{ id: id.board, name: "Grants board" }],
        homeBlocks: 2,
        sidebarItems: 2,
        actionButtons: 1,
      },
      stays: { records: 2 },
      requiredBy: [
        {
          slug: "events",
          name: "Events",
          space: { id: WS, name: "Operations" },
        },
      ],
    });
    const { adds } = extensions[0]!;
    expect(
      Object.fromEntries(adds!.processes.map((p) => [p.name, p.willPause]))
    ).toEqual({
      "Find grants": true,
      "Paused by me": false,
      "Draft pack": false,
    });
    expect(
      Object.fromEntries(
        adds!.automations.map((a) => [a.name, [a.willPause, a.matchedByName]])
      )
    ).toEqual({
      "Nightly scan": [true, true],
      "Broken scan": [false, undefined],
    });
    // The warning is said by the switch too, and does not block it.
    expect(await turn(false)).toMatchObject({
      status: "updated",
      warnings: ["Events (in Operations) requires Grants."],
    });
  });

  it("off: what is hidden and paused, read from the record alone", async () => {
    await turn(false);
    h.templates.delete("grants");
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(extensions[0]).toMatchObject({
      slug: "grants",
      state: "off",
      offAt: expect.any(String),
      refusal: null,
      adds: {
        types: [{ slug: "grant" }],
        views: [{ name: "Grants board" }],
        processes: [{ name: "Find grants", willPause: false }],
        automations: [{ name: "Nightly scan", willPause: false }],
        homeBlocks: 2,
        sidebarItems: 2,
        actionButtons: 1,
      },
      stays: { records: 2 },
      openSessions: 1,
    });
  });

  it("a template that cannot be read says why there is no switch", async () => {
    h.templates.delete("grants");
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(extensions[0]).toMatchObject({
      slug: "grants",
      state: "on",
      adds: null,
      refusal: expect.stringContaining("cannot be read"),
    });
  });

  it("a space whose own template is an overlay lists no switch for it", async () => {
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,slug}', '"grants"'::jsonb), package_slug = 'grants' where id = $1`,
      [WS]
    );
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(extensions.map((e) => e.slug)).toEqual(["events"]);
  });
});

describe("governance", () => {
  const proposalsNow = () =>
    q<{ id: string; status: string; data: Record<string, any> }>(
      `select id, status, data from proposals`
    );

  it("an agent's call is a proposal and writes nothing; approving it runs the switch, not an install", async () => {
    const before = await state();
    h.inlineTransactions = true;
    const res = await runWithActingAgent(AGENT, () => turn(false));
    expect(res).toMatchObject({
      status: "proposed",
      proposalId: expect.any(String),
    });
    expect(await state()).toEqual(before);

    const [filed] = await q<Record<string, any>>(`select * from proposals`);
    expect(JSON.stringify(filed!.data)).toContain(
      "Grants is off in Operations"
    );
    // The title names the extension and the space, never one as the other.
    const asked = storedProposalFields(filed as never);
    expect(buildProposalSummary("workspace", "update", asked)).toBe(
      'Switch "Grants" off in Operations'
    );
    h.inlineTransactions = false;
    const out = await proposalExecRegistry
      .resolve("workspace/update")!
      .execute({
        proposal: {
          id: filed!.id,
          targetType: "workspace",
          targetId: WS,
          proposalType: "update",
          workspaceId: WS,
          agentUserId: AGENT,
          data: filed!.data,
        },
        payload: filed!.data,
        userId: OWNER,
        input: { proposalId: filed!.id },
        ctx: {},
        deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
      } as never);

    expect(out).toMatchObject({ success: true, primaryId: WS });
    expect(await offOf()).toMatchObject({
      by: OWNER,
      hidden: { kinds: ["grant"] },
      paused: { playbooks: [id.find] },
    });
    expect((await proposalsNow()).map((p) => p.status)).toEqual(["approved"]);
  });

  it("a viewer's call is never applied", async () => {
    const before = await state();
    h.inlineTransactions = true;
    const res = await turn(false, "grants", VIEWER).then(
      (r) => r.status,
      (e: { code?: string }) => e.code
    );
    expect(["proposed", "FORBIDDEN"]).toContain(res);
    expect(await state()).toEqual(before);
  });

  it("a stranger is told the space is not there, by the switch and by the read", async () => {
    const before = await state();
    await expect(turn(false, "grants", STRANGER)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      as(STRANGER).extensions({ workspaceId: WS })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await state()).toEqual(before);
  });
});
