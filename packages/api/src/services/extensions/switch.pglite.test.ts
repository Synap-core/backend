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
 *  - a switch applied on a space that changed since it was planned, an item
 *    paused or started in the space it moved to, an archived space switched;
 *  - rows a compose adds left running when it was switched off meanwhile;
 *  - an agent's call applied, or its approval run as a template install;
 *  - a viewer's call applied, a stranger told the space exists;
 *  and, for the hiding: a list door that still lists a hidden view, a hidden
 * view that no longer opens, a total or a page that counts it, a name told to
 * a key that may not read it.
 *
 * Cannot see: the Hub and MCP wiring (`workspace-ops-doors.test.ts`), a list
 * door not named in LISTS (the tripwire `views-lists-hide-extensions` is what
 * makes a new one say so).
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
    /** What a compose's own merge does to the space, and what happens beside it. */
    duringReconcile: null as null | (() => Promise<unknown>),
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
    reconcileWorkspaceFromDefinition: async () => {
      await h.duringReconcile?.();
      return { profiles: { added: [] } };
    },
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

import {
  runWithActingAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { AccessContext } from "../../access/index.js";
import { listMentionables } from "../../routers/channels/mentionables.js";
import { hubViewsRouter } from "../../routers/hub-protocol/views.js";
import { viewsRouter } from "../../routers/views.js";
import { composeOntoBaseWorkspace } from "../compose-overlay.js";
import { extensionOffInCause } from "../extension-off.js";
import { applyExtensionSwitch, planExtensionSwitch } from "./switch.js";
import { searchObjectCatalogs } from "../capabilities/find-objects.js";
import { withKindRelevance } from "../profiles/space-relevance.js";
import { userPrincipal } from "../../access/door.js";
import { withoutUnlistableEntityHits } from "../retrieval/listable-search-hits.js";
import { surfacesForObject } from "../surfaces/for-object.js";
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
const ADMIN_WS = randomUUID();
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
    "waits",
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
    // Stamped: off acts on it. (A row with no stamp is only listed; see
    // `label-unlabelled.pglite.test.ts`.)
    ["scan", "Nightly scan", "active", stamp("grants")],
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
  h.duringReconcile = null;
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

  it("a resumed clock waits for its next slot; off again, nothing is left to fire", async () => {
    const waiting = async () =>
      (
        await q<{ slot: string }>(
          `select "then"->'params'->>'slot' as slot from waits where subject_id = $1 and state = 'waiting'`,
          [id.scan]
        )
      ).map((w) => w.slot);
    await turn(false);
    await turn(true);
    const [row] = await q<{ next_run_at: Date }>(
      `select next_run_at from automations where id = $1`,
      [id.scan]
    );
    expect(await waiting()).toEqual([row!.next_run_at.toISOString()]);
    await turn(false);
    expect(await waiting()).toEqual([]);
  });

  it("skips what was deleted or changed while it was off, and says so", async () => {
    await turn(false);
    await q(`delete from views where id = $1`, [id.board]);
    await q(`update automations set status = 'archived' where id = $1`, [
      id.scan,
    ]);

    const res = await turn(true);

    expect(res.status).toBe("updated");
    expect(res.skipped.join("; ")).toContain("1 view deleted or moved since");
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
      "Nightly scan": [true, undefined],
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

describe("composing another extension while one is off", () => {
  /** `festivals`: brings `grant` and one view, tile and process of grants'. */
  const DEF = {
    profiles: [{ slug: "grant" }],
    views: [{ name: "Grants board", type: "kanban" }],
    bentoLayout: [
      {
        widgetType: "grants-radar",
        pos: { x: 0, y: 0, w: 4, h: 2 },
        config: { days: 30 },
      },
    ],
  };
  const compose = async () => {
    template("festivals", "Festivals", DEF, {
      playbooks: [{ name: "Find grants" }],
    });
    await composeOntoBaseWorkspace({
      composeTargetWorkspaceId: WS,
      userId: OWNER,
      definition: DEF as never,
      overlay: { slug: "festivals", version: "h-1" },
    });
  };

  it("what it declares shows and runs again, the rest stays off, and switching the first on later restores the rest", async () => {
    // A second kind only `grants` brings.
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, is_active) values (gen_random_uuid(),'dossier','dossier','workspace',$1,true)`,
      [WS]
    );
    const grants = h.templates.get("grants") as {
      workspaceDefinition: { profiles: unknown[] };
    };
    grants.workspaceDefinition.profiles.push({ slug: "dossier" });
    await turn(false);
    expect([...(await offOf()).hidden.kinds].sort()).toEqual([
      "dossier",
      "grant",
    ]);

    await compose();

    const off = await offOf();
    expect(off.hidden).toEqual({ kinds: ["dossier"], views: [] });
    expect(off.paused.playbooks).toEqual([]);
    expect(off.paused.automations).toEqual([id.scan]);
    expect((await settingsOf()).template.packs).toMatchObject([
      { slug: "grants" },
      { slug: "events" },
      { slug: "festivals", version: null },
    ]);
    expect((await statuses("playbooks"))["Find grants"]).toBe("active");
    expect((await statuses("playbooks"))["Paused by me"]).toBe("paused");
    expect(await statuses("automations")).toMatchObject({
      "When a grant opens": "active",
      "Every morning": "paused",
      "Nightly scan": "paused",
    });

    await turn(true);
    expect(await offOf()).toBeUndefined();
    expect((await statuses("automations"))["Nightly scan"]).toBe("active");
    const shown = (await blocksOf()).filter(
      (b) => (b as { viewId?: string }).viewId === id.board
    );
    expect(shown).toHaveLength(1);
  });

  it("composed again, nothing moves", async () => {
    await turn(false);
    await compose();
    const once = await state();
    await compose();
    expect(await state()).toEqual(once);
  });

  it("one that shares nothing leaves the off record as it is", async () => {
    await turn(false);
    const before = await offOf();
    template("other", "Other", {});
    await composeOntoBaseWorkspace({
      composeTargetWorkspaceId: WS,
      userId: OWNER,
      definition: { profiles: [], views: [] } as never,
      overlay: { slug: "other", version: "h-1" },
    });
    expect(await offOf()).toEqual(before);
  });
});

describe("the space changed between the plan and the apply", () => {
  const OFF = { workspaceId: WS, slug: "grants", on: false };
  const ON = { ...OFF, on: true };
  const packs =
    (edit: (list: Record<string, unknown>[]) => unknown) => async () => {
      const { template: t } = await settingsOf();
      await q(
        `update workspaces set settings = jsonb_set(settings, '{template,packs}', $2::jsonb) where id = $1`,
        [WS, JSON.stringify(edit(t.packs))]
      );
    };

  it.each<[string, () => Promise<unknown>]>([
    ["another extension is switched off", () => turn(false, "events")],
    ["another extension is added", packs((l) => [...l, pack("festivals")])],
    [
      "another extension is removed",
      packs((l) => l.filter((p) => p.slug !== "events")),
    ],
    [
      "the space takes another template",
      () =>
        q(
          `update workspaces set settings = jsonb_set(settings, '{template,slug}', '"studio"'::jsonb) where id = $1`,
          [WS]
        ),
    ],
    [
      "an extension is applied again",
      () =>
        q(
          `update workspaces set settings = jsonb_set(settings, '{template,at}', '"t1"'::jsonb) where id = $1`,
          [WS]
        ),
    ],
  ])("%s: nothing is switched, and trying again works", async (_n, change) => {
    const plan = await planExtensionSwitch(OFF, OWNER);
    await change();
    const before = await state();

    await expect(applyExtensionSwitch(plan, OFF, OWNER)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "The extensions of Operations changed meanwhile, so nothing was switched. Try again.",
    });
    expect(await state()).toEqual(before);
  });

  it("the same call planned again applies", async () => {
    const plan = await planExtensionSwitch(OFF, OWNER);
    await turn(false, "events");
    await expect(applyExtensionSwitch(plan, OFF, OWNER)).rejects.toThrow();
    expect(await turn(false)).toMatchObject({ status: "updated" });
    // With `events` off, `grants` is the last that brings it.
    expect([...(await offOf()).hidden.kinds].sort()).toEqual([
      "event",
      "grant",
    ]);
  });

  it("switched off by someone else meanwhile is still `unchanged`, not a refusal", async () => {
    const plan = await planExtensionSwitch(OFF, OWNER);
    await turn(false);
    expect(await applyExtensionSwitch(plan, OFF, OWNER)).toMatchObject({
      status: "unchanged",
    });
  });

  it("a process or automation moved to another space is not paused there", async () => {
    const plan = await planExtensionSwitch(OFF, OWNER);
    const elsewhere = randomUUID();
    await q(`update playbooks set workspace_id = $1 where id = $2`, [
      elsewhere,
      id.find,
    ]);
    await q(`update automations set workspace_id = $1 where id = $2`, [
      elsewhere,
      id.scan,
    ]);

    await applyExtensionSwitch(plan, OFF, OWNER);

    expect((await statuses("playbooks"))["Find grants"]).toBe("active");
    expect((await statuses("automations"))["Nightly scan"]).toBe("active");
    const off = await offOf();
    expect(off.paused.playbooks).toEqual([]);
    expect(off.paused.automations).toEqual([id.trigger]);
  });

  it("an automation moved out while it is being switched on is not started there", async () => {
    await turn(false);
    const elsewhere = randomUUID();
    // The playbook resumes after the rows are read and before the automations
    // are: the one moment a move can fall between the two. (The same filter on
    // the playbooks' own update has no such moment to test it by.)
    await h.client!.exec(`
      create function move_scan() returns trigger language plpgsql as
        $$ begin
          update automations set workspace_id = '${elsewhere}' where id = '${id.scan}';
          return new;
        end $$;
      create trigger move_scan before update on playbooks
        for each row execute function move_scan();`);
    try {
      await turn(true);
    } finally {
      await h.client!.exec(
        `drop trigger move_scan on playbooks; drop function move_scan;`
      );
    }
    expect((await statuses("automations"))["Nightly scan"]).toBe("paused");
    expect((await statuses("automations"))["When a grant opens"]).toBe(
      "active"
    );
  });

  it("an archived space is not switched, planned or applied", async () => {
    const plan = await planExtensionSwitch(OFF, OWNER);
    const archive = () =>
      q(`update workspaces set archived_at = now() where id = $1`, [WS]);
    const refused = {
      code: "PRECONDITION_FAILED",
      message:
        'The space "Operations" is archived, so its extensions cannot be switched. Restore it first.',
    };
    await archive();
    const before = await state();
    await expect(applyExtensionSwitch(plan, OFF, OWNER)).rejects.toMatchObject(
      refused
    );
    await expect(planExtensionSwitch(OFF, OWNER)).rejects.toMatchObject(
      refused
    );
    expect(await state()).toEqual(before);

    await q(`update workspaces set archived_at = null where id = $1`, [WS]);
    await turn(false);
    const on = await planExtensionSwitch(ON, OWNER);
    await archive();
    await expect(applyExtensionSwitch(on, ON, OWNER)).rejects.toMatchObject(
      refused
    );
    expect((await statuses("automations"))["Nightly scan"]).toBe("paused");
  });
});

describe("switched off while it is being composed again", () => {
  const added = { view: randomUUID(), scan: randomUUID() };
  const compose = () =>
    composeOntoBaseWorkspace({
      composeTargetWorkspaceId: WS,
      userId: OWNER,
      definition: (
        h.templates.get("grants") as { workspaceDefinition: unknown }
      ).workspaceDefinition as never,
      overlay: { slug: "grants", version: "h-2" },
    });
  const addRows = async () => {
    await q(
      `insert into views (id, workspace_id, user_id, name, type, metadata, config) values ($1,$2,$3,'New board','kanban',$4::jsonb,'{}'::jsonb)`,
      [added.view, WS, OWNER, stamp("grants")]
    );
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, status, metadata, flow_definition)
       values ($1,$2,$3,'New scan','cron',$4::jsonb,'active',$5::jsonb,'{"nodes":[],"edges":[]}'::jsonb)`,
      [added.scan, WS, OWNER, CRON, stamp("grants")]
    );
  };

  it.each([
    ["alone", async () => undefined],
    ["with another extension off too", () => turn(false, "events")],
  ])(
    "%s: what the compose added is put away with the rest, and comes back with it",
    async (_n, first) => {
      await first();
      h.duringReconcile = async () => {
        await turn(false);
        await addRows();
      };

      const ended = await compose().then(
        () => null,
        (e: unknown) => extensionOffInCause(e)
      );

      expect(ended).toMatchObject({ slug: "grants", workspaceId: WS });
      const off = await offOf();
      expect([...off.hidden.views].sort()).toEqual(
        [id.board, added.view].sort()
      );
      expect([...off.paused.automations].sort()).toEqual(
        [id.trigger, id.scan, added.scan].sort()
      );
      expect(off.paused.playbooks).toEqual([id.find]);
      expect((await statuses("automations"))["New scan"]).toBe("paused");

      await turn(true);
      expect(await offOf()).toBeUndefined();
      expect(await statuses("automations")).toMatchObject({
        "New scan": "active",
        "Nightly scan": "active",
      });
    }
  );

  it("CONTROL: left on, the compose ends and what it added shows and runs", async () => {
    h.duringReconcile = addRows;
    expect(await compose()).toMatchObject({
      pendingPack: { slug: "grants", version: "h-2" },
    });
    expect(await offOf()).toBeUndefined();
    expect((await statuses("automations"))["New scan"]).toBe("active");
  });
});

describe("records: the space's own", () => {
  it("counts one homed or filed here, never a shared one filed for another space or for none", async () => {
    const add = (home: string | null) =>
      q(
        `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title) values (gen_random_uuid(),$1,null,$2,$3,'grant','Shared')`,
        [OWNER, home, id.grant]
      );
    await add(WS);
    await add(randomUUID());
    await add(null);
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(extensions[0]!.stays!.records).toBe(3);
  });
});

describe("names: only what the reader's key may see", () => {
  const spaceOnly = {
    scopes: [
      {
        permissions: ["workspace.read", "workspace.update"],
        workspaceIds: [WS],
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  } as KeyGrant;

  it("a key that reads the space but not its views or processes gets counts, no name; the switch acts on all", async () => {
    const { extensions } = await runWithGrant(spaceOnly, () =>
      as(OWNER).extensions({ workspaceId: WS })
    );
    expect(extensions[0]!.adds).toMatchObject({
      views: [],
      processes: [],
      automations: [],
      unseen: { views: 1, processes: 3, automations: 2 },
    });
    expect(JSON.stringify(extensions)).not.toMatch(/Find grants|Nightly scan/);

    await turn(false);
    await q(`update automations set status = 'archived' where id = $1`, [
      id.scan,
    ]);
    const back = await runWithGrant(spaceOnly, () => turn(true));
    expect(back.status).toBe("updated");
    expect(back.skipped.join()).not.toContain("Nightly scan");
    expect(back.skipped.join()).toContain("1 automation changed");
    expect((await statuses("playbooks"))["Find grants"]).toBe("active");
  });

  it("CONTROL: with no key grant every name is there and nothing is unseen", async () => {
    const { extensions } = await as(VIEWER).extensions({ workspaceId: WS });
    expect(extensions[0]!.adds!.unseen).toEqual({
      views: 0,
      processes: 0,
      automations: 0,
    });
  });

  it("another space's own kind of the same slug is not named, nor taken for this one's", async () => {
    await turn(false);
    await q(`update profiles set is_active = false where id = $1`, [id.grant]);
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, is_active) values (gen_random_uuid(),'grant','Their secret grants','workspace',$1,true)`,
      [randomUUID()]
    );
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(extensions[0]!.adds!.types).toEqual([
      { slug: "grant", name: "grant" },
    ]);
    const res = await turn(true);
    expect(res.skipped.join()).toContain("1 type deleted or moved since");
  });

  it("a process moved to another space while it was off is neither named nor started", async () => {
    await turn(false);
    const elsewhere = randomUUID();
    await q(`update playbooks set workspace_id = $1 where id = $2`, [
      elsewhere,
      id.find,
    ]);
    const { extensions } = await as(OWNER).extensions({ workspaceId: WS });
    expect(JSON.stringify(extensions[0])).not.toContain("Find grants");
    const res = await turn(true);
    expect(res.skipped.join()).toContain("1 process deleted or moved since");
    expect((await statuses("playbooks"))["Find grants"]).toBe("paused");
  });
});

describe("hiding", () => {
  const ME = { userId: OWNER, agentUserId: null };
  /** Every door that lists views, by the ids it lists. */
  const LISTS: Record<string, () => Promise<string[]>> = {
    "views.list": async () =>
      (
        (await viewsRouter
          .createCaller(CTX())
          .list({ workspaceId: WS, limit: 50 })) as {
          items: Array<{ id: string }>;
        }
      ).items.map((v) => v.id),
    "views.adminList": async () =>
      (
        await viewsRouter.createCaller(CTX()).adminList({ workspaceId: WS })
      ).items.map((v) => v.id),
    "hub listViews": async () =>
      (
        (await hub().listViews({ userId: OWNER, workspaceId: WS })) as Array<{
          id: string;
        }>
      ).map((v) => v.id),
    "find (views)": async () => {
      const found = await searchObjectCatalogs({
        query: "grants suppliers",
        userId: OWNER,
        workspaceId: WS,
        catalogs: ["views"],
        limit: 20,
      });
      const views = found.views!;
      if ("error" in views) throw new Error(views.error);
      return views.matches.map((m) => m.id);
    },
    mentionables: async () =>
      JSON.stringify(
        await listMentionables(ME, {
          place: { kind: "space", workspaceId: WS },
          kinds: ["view"],
          limit: 50,
        } as never)
      ).match(/[0-9a-f-]{36}/g) ?? [],
    "surfaces of a kind": async () =>
      (
        await surfacesForObject(
          { userId: OWNER, access: AccessContext.operator({ userId: OWNER }) },
          { kind: "profile", id: id.supplier!, workspaceId: WS }
        )
      ).rows.map((r) => r.id),
    "search hits": async () =>
      (
        await withoutUnlistableEntityHits(
          {
            results: [id.board, id.suppliers].map((v) => ({
              id: v!,
              collection: "views",
              document: { id: v },
            })),
            found: 2,
          },
          userPrincipal(OWNER)
        )
      ).results.map((r) => r.id),
  };
  const CTX = () =>
    ({
      db: h.db,
      authenticated: true,
      userId: OWNER,
      workspaceId: WS,
    }) as never;
  const hub = () =>
    hubViewsRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: OWNER,
      apiKeyId: "key-1",
      scopes: ["hub-protocol.read"],
      isHubProtocol: true,
    } as never);

  beforeEach(async () => {
    // Both boards name the supplier kind, so its own list of surfaces has them.
    await q(
      `update views set scope_profile_ids = array[$1]::uuid[] where id in ($2,$3)`,
      [id.supplier, id.board, id.suppliers]
    );
    // OWNER runs the pod (`views.adminList`).
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
      [ADMIN_WS, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
      [ADMIN_WS, OWNER]
    );
  });

  it.each(Object.keys(LISTS))(
    "%s: off leaves the extension's view out and keeps the others; on lists it again",
    async (door) => {
      const list = LISTS[door]!;
      expect(await list()).toEqual(
        expect.arrayContaining([id.board, id.suppliers])
      );
      await turn(false);
      const off = await list();
      expect(off).not.toContain(id.board);
      expect(off).toContain(id.suppliers);
      await turn(true);
      expect(await list()).toContain(id.board);
    }
  );

  it("a hidden view still opens by its id", async () => {
    await turn(false);
    const { view } = (await viewsRouter
      .createCaller(CTX())
      .get({ id: id.board!, includeContent: false })) as {
      view: { id: string };
    };
    expect(view.id).toBe(id.board);
  });

  it("totals and pages count what is shown", async () => {
    const admin = (over = {}) =>
      viewsRouter
        .createCaller(CTX())
        .adminList({ workspaceId: WS, limit: 1, ...over });
    const before = await admin();
    await turn(false);
    const after = await admin();
    expect(after.total).toBe(before.total - 1);
    expect(after.typeCounts.find((t) => t.type === "kanban")).toBeUndefined();
    const paged = [];
    for (let offset = 0; offset < after.total; offset++)
      paged.push(...(await admin({ offset })).items.map((v) => v.id));
    expect(new Set(paged).size).toBe(after.total);
  });

  it("a list that answers an agent says how many it left out, within what it may see", async () => {
    await turn(false);
    const ask = (over = {}) =>
      hub().listViews({
        userId: OWNER,
        workspaceId: WS,
        withHidden: true,
        ...over,
      });
    expect(await ask()).toMatchObject({ hiddenByExtensions: 1 });
    expect(await ask({ type: "table" })).toMatchObject({
      hiddenByExtensions: 0,
    });
    const found = await searchObjectCatalogs({
      query: "grants",
      userId: STRANGER,
      workspaceId: null,
      catalogs: ["views"],
      limit: 5,
    });
    expect(found.views).toEqual({ matches: [] });
  });

  it("a view with no space, and one moved out of the space, are never hidden", async () => {
    await turn(false);
    const elsewhere = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Other',$2,'{}'::jsonb)`,
      [elsewhere, OWNER]
    );
    await q(`update views set workspace_id = $1 where id = $2`, [
      elsewhere,
      id.board,
    ]);
    const personal = randomUUID();
    await q(
      `insert into views (id, workspace_id, user_id, name, type) values ($1,null,$2,'Mine','table')`,
      [personal, OWNER]
    );
    const all = (await hub().listViews({ userId: OWNER })) as Array<{
      id: string;
    }>;
    expect(all.map((v) => v.id)).toEqual(
      expect.arrayContaining([id.board, personal])
    );
    // The view it hid, now in no space: the comparison must be null safe.
    await q(`update views set workspace_id = null where id = $1`, [id.board]);
    const after = (await hub().listViews({ userId: OWNER })) as Array<{
      id: string;
    }>;
    expect(after.map((v) => v.id)).toContain(id.board);
  });

  it("an unreadable off record hides nothing", async () => {
    await turn(false);
    await q(
      `update workspaces set settings = settings #- '{template,packs,0,off,by}' where id = $1`,
      [WS]
    );
    // The pack is still off; only its record is broken.
    expect(await offOf()).toBeDefined();
    expect(await LISTS["views.list"]!()).toContain(id.board);
  });

  it("a hidden kind reads `other` though it is homed and used here; on, it is own again", async () => {
    const relevance = async () =>
      Object.fromEntries(
        (
          await withKindRelevance(
            ME,
            WS,
            ["grant", "supplier"].map((slug) => ({
              id: id[slug],
              slug,
              workspaceId: WS,
              profileKind: "kind",
            }))
          )
        ).profiles.map((p) => [p.slug, p.relevance])
      );
    expect(await relevance()).toEqual({ grant: "own", supplier: "own" });
    await turn(false);
    expect(await relevance()).toEqual({ grant: "other", supplier: "own" });
    await turn(true);
    expect(await relevance()).toEqual({ grant: "own", supplier: "own" });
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

  it("a stored request names no other space; the answer to the person asking does", async () => {
    template("lab", "Lab", {}, {}, [
      { slug: "grants", kind: "workspace", relation: "require" },
    ]);
    template("events", "Events", { profiles: [{ slug: "event" }] }, {}, [
      { slug: "grants", kind: "workspace", relation: "require" },
    ]);
    const lab = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Secret lab',$2,'lab','{"template":{"slug":"lab","version":"h-1","state":"active","at":"t0"}}'::jsonb)`,
      [lab, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
      [lab, OWNER]
    );
    h.inlineTransactions = true;
    const res = await runWithActingAgent(AGENT, () => turn(false));

    expect(res.status).toBe("proposed");
    expect([...res.warnings].sort()).toEqual([
      "Events (in Operations) requires Grants.",
      "Lab (in Secret lab) requires Grants.",
    ]);
    const stored = JSON.stringify(await q(`select * from proposals`));
    expect(stored).not.toContain("Secret lab");
    expect(stored).toContain("Lab (in another space) requires Grants.");
    // The space the request is about is named on it anyway.
    expect(stored).toContain("Events (in Operations) requires Grants.");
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
