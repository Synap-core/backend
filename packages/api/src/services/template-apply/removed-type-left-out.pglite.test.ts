/**
 * A first install on a pod where a person deleted a type the template uses
 * (finding 5b5b44b3): it finishes, leaves out what shows that type and names
 * it, and the type does not come back by itself. Through every door: a new
 * space, an extension put on a space, a template put on an existing space, and
 * what an agent's request says before a person approves it.
 *
 * Real: `applyTemplate`, `applyLayerOne`, the compose, the create, the
 * reconcile, the preflight and the finisher, on PGlite. Stubbed: the catalog
 * read, the dependency lookup, the data-change ledger, the job queue, the
 * event delivery. The gate files the request (`checkPermissionOrPropose`): what
 * is asserted is what it is handed.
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
    filed: [] as Array<{ data: Record<string, unknown> }>,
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
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (args: { data: Record<string, unknown> }) => {
    h.filed.push(args);
    return { proposalId: "p", proposalType: "create", reviewUrl: "" };
  },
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
  ProfileRepository,
  readTemplateState,
  restoreDeletedType,
} from "@synap/database";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { buildProposalChanges } from "../../routers/proposals/changes.js";
import { admitTemplateApply, proposeTemplateApply } from "./propose.js";
import { previewSpaceTemplateUpdate } from "../package-updates/space-update-preview.js";
import { applyTemplate } from "./index.js";
import {
  applyItemChoices,
  itemChoices,
  readTemplateItems,
} from "./template-items.js";

const OWNER = randomUUID();
/** Has no space in common with the owner. */
const STRANGER = randomUUID();
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const name = { slug: "name", label: "Name", valueType: "string" };
const flow = (profileSlug: string) => ({
  nodes: [
    {
      id: "t",
      type: "trigger",
      data: { triggerType: "event", config: { filters: { profileSlug } } },
    },
  ],
  edges: [],
});
const automation = (key: string, profileSlug: string) => ({
  key,
  name: key,
  triggerType: "event",
  triggerConfig: {
    eventPattern: "entity.create.completed",
    filters: { profileSlug },
  },
  flowDefinition: flow(profileSlug),
});
/** A template with one of everything that can show a type. */
const clients = (slug: string, version = "1") => ({
  workspaceName: `Space ${slug}`,
  _meta: { slug, version },
  profiles: [
    {
      slug: "lead",
      displayName: "Lead",
      scope: "shared",
      properties: [
        name,
        {
          slug: "lead-audience",
          label: "Audience",
          valueType: "entity_id",
          targetProfileSlug: "audience",
        },
      ],
    },
    {
      slug: "audience",
      displayName: "Audience",
      scope: "shared",
      properties: [],
    },
  ],
  relationDefs: [{ slug: "targets", displayName: "Targets" }],
  entityLinks: [
    {
      sourceProfileSlug: "lead",
      targetProfileSlug: "audience",
      type: "targets",
    },
    { sourceProfileSlug: "lead", targetProfileSlug: "lead", type: "refers" },
  ],
  views: [
    { name: "Leads", type: "table", scopeProfileSlug: "lead" },
    { name: "Audiences", type: "table", scopeProfileSlug: "audience" },
    { name: "Audience board", type: "bento", scopeProfileSlug: "audience" },
  ],
  bentoLayout: [
    {
      widgetType: "count",
      pos: { x: 0, y: 0, w: 1, h: 1 },
      config: { title: "How many audiences", profileSlug: "audience" },
    },
    {
      widgetType: "count",
      pos: { x: 1, y: 0, w: 1, h: 1 },
      config: { title: "How many leads", profileSlug: "lead" },
    },
  ],
  bentoViewBlocks: [
    { viewName: "Leads", pos: { x: 0, y: 1, w: 2, h: 2 } },
    { viewName: "Audiences", pos: { x: 0, y: 3, w: 2, h: 2 } },
  ],
  layoutConfig: {
    primarySurface: { kind: "view", viewName: "Audiences" },
    sidebarItems: [
      { kind: "profile", profileSlug: "lead", label: "Leads" },
      { kind: "profile", profileSlug: "audience", label: "Audiences" },
      { kind: "view", viewName: "Audiences", label: "All audiences" },
    ],
  },
  suggestedEntities: [
    { profileSlug: "lead", title: "Ann", properties: {} },
    { profileSlug: "audience", title: "Shops", properties: {} },
  ],
  suggestedRelations: [
    { sourceRef: "lead:Ann", targetRef: "audience:Shops", type: "targets" },
  ],
  automations: [
    automation("on-lead", "lead"),
    automation("on-audience", "audience"),
  ],
});

const install = (slug: string, onto?: string, body: object = clients(slug)) =>
  applyTemplate({
    definition: body as never,
    actor: { userId: OWNER },
    source: "test",
    ...(onto ? { targetWorkspaceId: onto } : {}),
    identity: {
      packageSlug: slug,
      packageVersion: "1",
      ...(onto ? {} : { proposalId: slug, workspaceName: `Space ${slug}` }),
    },
  });
const plainSpace = async (slug: string) =>
  (
    await install(slug, undefined, {
      workspaceName: `Space ${slug}`,
      _meta: { slug, version: "1" },
    })
  ).workspaceId;

/** The type as a person's delete leaves it. */
async function deletedAudience(owner = OWNER): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints, user_id)
     values ($1, 'audience', 'Audience', 'shared', 'kind', 'pod', true, '{}'::jsonb, $2)`,
    [id, owner]
  );
  await new ProfileRepository(h.db as never).delete(id);
  return id;
}
/** A space the type is shared with. */
const usedIn = (id: string, workspaceId: string) =>
  q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
    [id, workspaceId]
  );
const audiences = () =>
  q(`select id, is_active from profiles where slug = 'audience'`);
const viewsOf = async (id: string) =>
  (
    await q(
      `select name, config from views where workspace_id = $1 and type <> 'bento' order by name`,
      [id]
    )
  ).map((v) => v.name);
const settingsOf = async (id: string) =>
  (await q(`select settings from workspaces where id = $1`, [id]))[0]!.settings;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(
    `insert into users (id, email) values ($1, 'o@x.test'), ($2, 's@x.test')`,
    [OWNER, STRANGER]
  );
}, 120_000);
beforeEach(async () => {
  h.filed.length = 0;
  for (const table of ["space_access", "entities", "profiles"])
    await q(`delete from ${table}`);
});

/** A build stops at its views, after its types. */
const REFUSE_VIEWS = `create or replace function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
  create trigger refuse before insert on views for each row execute function refuse()`;

/** What the template would show of the type, by name. */
const PARTS = [
  'View "Audiences"',
  'View "Audience board"',
  'Link "Lead" to "Audience" (Targets)',
  'Starting record "Shops"',
  'Home block "How many audiences"',
  'Home block "Audiences"',
  'Menu item "Audiences"',
  'Menu item "All audiences"',
];
const SAID = `"Audience" and what uses it (${PARTS.join(", ")}): it was removed on this pod`;
/** What the record keeps of them. */
const KEPT_AS_UNSURE = [
  "automation:on-audience",
  "home:view:Audiences",
  "kind:audience",
  "link:lead->audience:targets",
  "menu:profile:audience",
  "menu:viewName:Audiences",
  "seed:audience:Shops",
  "view:Audiences",
];
const recordOf = async (id: string, slug: string) =>
  (await settingsOf(id)).templateGiven[slug] as {
    given: Record<string, string>;
    unsure: string[];
  };
const automationsOf = async (id: string) =>
  (
    await q(`select name from automations where workspace_id = $1 order by 1`, [
      id,
    ])
  ).map((a) => a.name);

/** The update page as `userId` reads it. */
const read = async (workspaceId: string, slug: string, userId = OWNER) => [
  {
    workspaceId,
    packageSlug: slug,
    items: await readTemplateItems({
      workspaceId,
      packageSlug: slug,
      definition: clients(slug) as never,
      playbooks: [],
      capabilities: undefined,
      automations: clients(slug).automations as never,
      userId,
      rules: undefined,
    }),
  },
];
const typeChoice = async (workspaceId: string, slug: string) =>
  itemChoices((await read(workspaceId, slug))[0]!.items).find(
    (c) => c.label === 'Type "Audience"'
  );
/** The template's next version: one more view. */
const clientsPlus = (slug: string, view: string) => ({
  ...clients(slug, view),
  views: [
    ...clients(slug).views,
    { name: view, type: "table", scopeProfileSlug: "lead" },
  ],
});
const update = (slug: string) =>
  install(slug, undefined, clientsPlus(slug, "New leads"));
/** The person's answer to all that is asked: these ticked, the rest not. */
const answer = async (
  workspaceId: string,
  slug: string,
  ticked: readonly string[]
) => {
  const spaces = await read(workspaceId, slug);
  await applyItemChoices({
    userId: OWNER,
    ids: itemChoices(spaces[0]!.items)
      .filter((c) => ticked.includes(c.label))
      .map((c) => c.id),
    spaces,
  });
};
const spacesOf = async (id: string) =>
  (
    await q(`select workspace_id from space_access where object_id = $1`, [id])
  ).map((r) => r.workspace_id);

describe("a first install on a pod where a person deleted a type it uses", () => {
  it("a new space: everything else is there, and what is not is named", async () => {
    const id = await deletedAudience();
    const { workspaceId, warning } = await install("clients");

    expect(await audiences()).toEqual([{ id, is_active: false }]);
    const settings = await settingsOf(workspaceId);
    expect(readTemplateState(settings)?.state).toBe("active");
    expect(await viewsOf(workspaceId)).toEqual(["Leads"]);
    expect(
      settings.layout.sidebarItems.map((i: { label: string }) => i.label)
    ).toEqual(["Leads"]);
    const [home] = await q(`select config from views where id = $1`, [
      settings.homeDashboardViewId,
    ]);
    expect(home!.config.blocks).toHaveLength(2);
    expect(JSON.stringify(home!.config)).not.toContain("audience");
    expect(
      (
        await q(`select title from entities where workspace_id = $1`, [
          workspaceId,
        ])
      ).map((e) => e.title)
    ).toEqual(["Ann"]);
    expect(await automationsOf(workspaceId)).toEqual(["on-lead"]);

    expect(warning).toContain(`Not added: ${SAID}.`);
    expect(warning).toContain('Automation "on-audience"');
    expect(warning).not.toContain("on-lead");

    const { given, unsure } = await recordOf(workspaceId, "clients");
    expect(unsure).toEqual(expect.arrayContaining(KEPT_AS_UNSURE));
    for (const key of KEPT_AS_UNSURE) expect(given).not.toHaveProperty([key]);
    expect(given).toHaveProperty(["view:Leads"]);
  });

  it("an extension put on a space: the same", async () => {
    const id = await deletedAudience();
    const workspaceId = await plainSpace("host");
    const { warning } = await install("clients-pack", workspaceId);

    expect(await audiences()).toEqual([{ id, is_active: false }]);
    expect(await viewsOf(workspaceId)).toEqual(["Leads"]);
    expect(await automationsOf(workspaceId)).toEqual(["on-lead"]);
    expect(warning).toContain(`Not added: ${SAID}.`);
    expect(warning).toContain('Automation "on-audience"');
    const { unsure } = await recordOf(workspaceId, "clients-pack");
    expect(unsure).toEqual(expect.arrayContaining(KEPT_AS_UNSURE));
    // It landed: its version is on the space.
    expect(
      readTemplateState(await settingsOf(workspaceId))?.packs?.[0]?.version
    ).toEqual(expect.any(String));
  });

  it("a template put on a space that exists: the same", async () => {
    await deletedAudience();
    const workspaceId = await plainSpace("adopted");
    const done = await applyTemplate({
      definition: clients("clients-adopted") as never,
      actor: { userId: OWNER },
      source: "test",
      adoptWorkspaceId: workspaceId,
      identity: { packageSlug: "clients-adopted", packageVersion: "1" },
    });
    expect(done.warning).toContain(`Not added: ${SAID}.`);
    expect(await viewsOf(workspaceId)).toEqual(["Leads"]);
    const { unsure } = await recordOf(workspaceId, "clients-adopted");
    expect(unsure).toEqual(expect.arrayContaining(KEPT_AS_UNSURE));
  });

  it("an agent's request is filed, and says it before the person approves", async () => {
    await deletedAudience();
    const body = clients("asked") as never;
    expect(await admitTemplateApply({ userId: OWNER, body })).toEqual({
      ok: true,
    });
    await proposeTemplateApply({ userId: OWNER, agentUserId: OWNER, body });
    expect(h.filed[0]!.data.notAdded).toEqual([SAID]);
    expect(
      buildProposalChanges(h.filed[0]!.data, "create").find(
        (row) => row.path === "notAdded"
      )
    ).toMatchObject({ label: "Not added", after: [SAID] });
  });

  it("a kind the pod uses as a role still refuses the request", async () => {
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints)
       values ($1, 'audience', 'Audience', 'shared', 'role', 'workspace', true, '{}'::jsonb)`,
      [randomUUID()]
    );
    const refused = await admitTemplateApply({
      userId: OWNER,
      body: clients("clash") as never,
    });
    expect(refused).toMatchObject({ ok: false, refusal: "preflight" });
    expect(
      (refused as { preflight: { notAdded?: string[] } }).preflight.notAdded
    ).toBeUndefined();
  });

  it("nothing deleted: nothing is left out or said", async () => {
    const { workspaceId, warning } = await install("whole");
    expect(warning).toBeNull();
    expect(await viewsOf(workspaceId)).toEqual(["Audiences", "Leads"]);
    expect(await automationsOf(workspaceId)).toEqual([
      "on-audience",
      "on-lead",
    ]);
    expect((await recordOf(workspaceId, "whole")).unsure).toEqual([]);
  });
});

describe("what a person may not know", () => {
  it("a type of a space they never saw is not named", async () => {
    const id = await deletedAudience(STRANGER);
    await usedIn(id, randomUUID());
    const { workspaceId, warning } = await install("unseen");
    expect(warning).toContain(
      "Not added: a type this pod does not offer here."
    );
    expect(warning).not.toContain("removed");
    expect(warning).not.toContain('"Audience"');
    // Nor is it, or anything on it, on the update page.
    expect(
      (await read(workspaceId, "unseen"))[0]!.items.left.map((l) => l.label)
    ).toEqual([]);
    // Another reader of the page, who used it, is asked.
    expect(
      (await read(workspaceId, "unseen", STRANGER))[0]!.items.left.map(
        (l) => l.label
      )
    ).toEqual(['Type "Audience"']);
  });

  it("nothing they get back names it: not the install, the page, the request, an error or the next update", async () => {
    const id = await deletedAudience(STRANGER);
    await usedIn(id, randomUUID());
    // The type's name is nowhere else in the template.
    const body = (slug: string, more: object = {}) =>
      JSON.parse(
        JSON.stringify({ ...clients(slug), ...more })
          .replaceAll("lead-audience", "lead-segment")
          .replace('"label":"Audience"', '"label":"Segment"')
      );
    const v2 = (slug: string) =>
      body(slug, {
        views: clientsPlus(slug, "New leads").views,
        automations: [
          ...clients(slug).automations,
          automation("on-audience-too", "audience"),
        ],
      });
    const got: Record<string, unknown> = {};
    /** All of it but the template itself, which they brought. */
    const says = (value: unknown) =>
      JSON.stringify(value, (key, v) =>
        ["definition", "resyncedDefinition", "packageDefinition"].includes(key)
          ? undefined
          : v
      );

    for (const onto of [undefined, await plainSpace("quiet-host")]) {
      const slug = onto ? "quiet-pack" : "quiet";
      const first = await install(slug, onto, body(slug));
      const { workspaceId } = first;
      const page = () =>
        readTemplateItems({
          workspaceId,
          packageSlug: slug,
          definition: v2(slug),
          playbooks: [],
          capabilities: undefined,
          automations: v2(slug).automations,
          rules: undefined,
          userId: OWNER,
        });
      got[`${slug} install`] = first;
      got[`${slug} page`] = await page();
      got[`${slug} approval of the update`] = await previewSpaceTemplateUpdate({
        userId: OWNER,
        workspaceId,
        slug,
        installedVersion: "1",
        targetVersion: "2",
        body: v2(slug),
      });
      const next = await install(slug, onto, v2(slug));
      expect(next.warning).toContain("a type this pod does not offer here");
      got[`${slug} update`] = next;
      got[`${slug} page after`] = await page();
    }
    const asked = body("quiet-asked") as never;
    got.admission = await admitTemplateApply({ userId: OWNER, body: asked });
    await proposeTemplateApply({
      userId: OWNER,
      agentUserId: OWNER,
      body: asked,
    });
    expect(h.filed[0]!.data.notAdded).toEqual([
      "a type this pod does not offer here",
    ]);
    got.request = h.filed[0]!.data;
    await h.client!.exec(REFUSE_VIEWS);
    try {
      got.error = await install(
        "quiet-error",
        undefined,
        body("quiet-error")
      ).then(
        () => "it installed",
        (e: Error) => e.message.split("\n")[0]
      );
    } finally {
      await h.client!.exec(`drop trigger refuse on views`);
    }
    expect(got.error).toContain("at step 'views[Leads]'");

    expect(got["quiet approval of the update"]).not.toHaveProperty("unread");
    for (const [what, value] of Object.entries(got))
      expect(says(value), what).not.toMatch(/audience/i);
  });

  it("of two deleted types of one name, a yes restores the one they saw", async () => {
    const { workspaceId } = await install("two-names");
    const theirs = (await audiences())[0]!.id;
    await new ProfileRepository(h.db as never).delete(theirs);
    const other = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints, user_id, created_at)
       values ($1, 'audience', 'Audience', 'shared', 'kind', 'pod', true, '{}'::jsonb, $2, now() - interval '1 year')`,
      [other, STRANGER]
    );
    await usedIn(other, randomUUID());
    await new ProfileRepository(h.db as never).delete(other);
    const restore = (userId: string) =>
      restoreDeletedType(h.db as never, "audience", workspaceId, userId);
    const back = async () =>
      (await audiences()).filter((a) => a.is_active).map((a) => a.id);

    await restore(randomUUID());
    expect(await back()).toEqual([]);
    await restore(OWNER);
    expect(await back()).toEqual([theirs]);
  });

  it("one a space of theirs used is named, whoever made it", async () => {
    const id = await deletedAudience(STRANGER);
    await usedIn(id, await plainSpace("theirs-too"));
    expect((await install("seen")).warning).toContain(SAID);
  });

  it("one another space kept to itself changes nothing", async () => {
    const theirs = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints, user_id, workspace_id)
       values ($1, 'audience', 'Audience', 'workspace', 'kind', 'workspace', true, '{}'::jsonb, $2, $3)`,
      [theirs, STRANGER, randomUUID()]
    );
    await new ProfileRepository(h.db as never).delete(theirs);
    const { workspaceId, warning } = await install("private");
    expect(warning).toBeNull();
    expect(await viewsOf(workspaceId)).toEqual(["Audiences", "Leads"]);
  });
});

describe("the update page, after such an install", () => {
  it("offers the type alone, unticked, and a yes brings it back where it was used", async () => {
    const id = await deletedAudience();
    const before = await plainSpace("before");
    await usedIn(id, before);
    const { workspaceId } = await install("yes");
    const [page] = await read(workspaceId, "yes");
    // What shows it waits for the type: one question, not eight.
    expect(itemChoices(page!.items)).toEqual([
      expect.objectContaining({
        label: 'Type "Audience"',
        suggested: false,
        note: "Removed on this pod. A yes brings it back, also in the spaces that used it",
      }),
    ]);

    await answer(workspaceId, "yes", ['Type "Audience"']);
    await update("yes");
    expect(await audiences()).toEqual([{ id, is_active: true }]);
    // Not opened to this space: its own question, as for any type elsewhere.
    expect(await spacesOf(id)).toEqual([before]);
    expect(
      (await read(workspaceId, "yes"))[0]!.items.left.find(
        (l) => l.key === "kind:audience"
      )
    ).toMatchObject({
      why: "access",
      label: '"Audience" can be used in this space',
    });

    // Deleted again: the first yes was for once.
    await new ProfileRepository(h.db as never).delete(id);
    await install("yes", undefined, clientsPlus("yes", "Third"));
    expect(await audiences()).toEqual([{ id, is_active: false }]);
  });

  it("restored in a space that used it, what shows it is asked about next", async () => {
    const id = await deletedAudience();
    const { workspaceId } = await install("used-here");
    await usedIn(id, workspaceId);
    await answer(workspaceId, "used-here", ['Type "Audience"']);
    await update("used-here");
    expect(await audiences()).toEqual([{ id, is_active: true }]);
    const labels = (await read(workspaceId, "used-here"))[0]!.items.left.map(
      (l) => l.label
    );
    expect(labels).toEqual(
      expect.arrayContaining([
        'View "Audiences"',
        'Home block "Audiences"',
        'Menu item "Audiences"',
        'Automation "on-audience"',
      ])
    );
  });

  it("a no is kept: it stays deleted and is not asked again", async () => {
    const id = await deletedAudience();
    const { workspaceId } = await install("no");
    await applyItemChoices({
      userId: OWNER,
      ids: [],
      spaces: await read(workspaceId, "no"),
    });
    await update("no");
    expect(await audiences()).toEqual([{ id, is_active: false }]);
    // Folded: no longer a question, and theirs to take back.
    expect(await typeChoice(workspaceId, "no")).toMatchObject({
      declined: true,
    });
  });

  it("an update nobody answered does not bring it back", async () => {
    const id = await deletedAudience();
    await install("silent");
    await update("silent");
    expect(await audiences()).toEqual([{ id, is_active: false }]);
  });

  it("a yes to a type another space has still asks to use it here", async () => {
    const { workspaceId } = await install("elsewhere", undefined, {
      workspaceName: "Space elsewhere",
      _meta: { slug: "elsewhere", version: "1" },
    });
    const id = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints)
       values ($1, 'audience', 'Audience', 'shared', 'kind', 'pod', true, '{}'::jsonb)`,
      [id]
    );
    await q(
      `update workspaces set settings = jsonb_set(settings, '{templateGiven,elsewhere,unsure}', '["kind:audience"]'::jsonb) where id = $1`,
      [workspaceId]
    );
    const [space] = await read(workspaceId, "elsewhere");
    // Answered as the page would have asked it before the type was here.
    space!.items.left = space!.items.left.map((l) =>
      l.key === "kind:audience" ? { ...l, why: "unsure" as const } : l
    );
    const choice = itemChoices(space!.items).find(
      (c) =>
        c.id === space!.items.left.find((l) => l.key === "kind:audience")!.id
    );
    await applyItemChoices({
      userId: OWNER,
      ids: [choice!.id],
      spaces: [space!],
    });
    await update("elsewhere");
    expect(
      await q(`select workspace_id from space_access where object_id = $1`, [
        id,
      ])
    ).toEqual([]);
    const [after] = await read(workspaceId, "elsewhere");
    expect(after!.items.left.find((l) => l.key === "kind:audience")?.why).toBe(
      "access"
    );
  });
});

it("a type restored while an install was half done: the next try uses it", async () => {
  const id = await deletedAudience();
  // The build stops at its views, after the types.
  await h.client!.exec(REFUSE_VIEWS);
  try {
    for (const slug of ["half", "half-too"])
      await expect(install(slug)).rejects.toThrow("at step 'views[Leads]'");
  } finally {
    await h.client!.exec(`drop trigger refuse on views`);
  }
  // Still deleted: passed over by name again, up to the end.
  await install("half-too").then(({ warning }) =>
    expect(warning).toContain(SAID)
  );
  await new ProfileRepository(h.db as never).reactivate(id);

  const { workspaceId, warning } = await install("half");
  expect(warning).toBeNull();
  expect(await viewsOf(workspaceId)).toEqual(["Audiences", "Leads"]);
  expect(await spacesOf(id)).toEqual([workspaceId]);
});

it("a deleted field and a deleted kind of link leave no trace: the install finishes", async () => {
  await install("first");
  await q(`delete from property_defs where slug = 'lead-audience'`);
  await q(`delete from profile_relations`);
  await q(`delete from relation_defs where slug = 'targets'`);
  const { warning } = await install("second");
  expect(warning).toBeNull();
});
