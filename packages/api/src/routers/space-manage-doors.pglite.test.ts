/**
 * Four settings of a space, each changed by who may manage it, on the real
 * routers over PGlite tables: applying a definition to it, the look of its
 * kinds (a pod-wide kind's is a pod admin's), the setup of its agents, and the
 * AI service it runs on. The rights are read from the seeded seats, not stubbed.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  async clientPgModule() {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const schema = await import("@synap/database/schema");
    const client = new PGlite();
    h.client = client as unknown as typeof h.client;
    const db = drizzle(client, { schema });
    return { db, sql: client, getDb: async () => db };
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  // The real package first: loading it asks for this mock again, and the last
  // database made is the one the tables are in.
  const actual = await importOriginal<Record<string, unknown>>();
  const { db } = await h.clientPgModule();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => ({ id: "e" }) },
  };
});
vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { router } from "../trpc.js";
import { agentConfigsRouter } from "./agent-configs.js";
import { intelligenceRegistryRouter } from "./intelligence-registry.js";
import { profilesRouter } from "./profiles.js";
import { definitionEngineProcedures } from "./workspaces/definition-engine.js";
import { setProfileRenderer } from "../services/profiles/set-profile-renderer.js";

const WS = randomUUID();
const POD = randomUUID();
const KIND = randomUUID();
const POD_KIND = randomUUID();
const AGENT = "agent-of-the-space";
const VIEWERS_OWN = "agent-of-the-viewer";
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const as = (userId: string, more: object = {}) =>
  ({ authenticated: true, userId, workspaceId: WS, ...more }) as never;

const definition = (who: string, more?: object) =>
  router(definitionEngineProcedures)
    .createCaller(as(who, more))
    .applyDefinition({
      mode: "update",
      workspaceId: WS,
      definition: {
        relationDefs: [{ slug: "made_here", displayName: "Made here" }],
      },
    });
const look = (who: string, more?: object, profileSlug = "ticket") =>
  profilesRouter
    .createCaller(as(who, more))
    .saveDashboard({ profileSlug, config: { by: who } });
const agent = (who: string, more?: object, targetUserId = AGENT) =>
  agentConfigsRouter.createCaller(as(who, more)).upsert({
    agentType: "custom",
    targetUserId,
    promptAppend: `from ${who}`,
  });
const service = (who: string, more?: object) =>
  intelligenceRegistryRouter
    .createCaller(as(who, more))
    .disconnectFromWorkspace({});

/** What each of them changes, read back from the tables. */
const state = async () => ({
  relations: await q(`select slug from relation_defs`),
  views: await q(`select config from views`),
  renderers: await q(
    `select slug, default_renderers from profiles order by slug`
  ),
  agents: await q(`select user_id, prompt_append from agent_configs`),
  settings: await q(`select settings from workspaces where id = $1`, [WS]),
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The index the real table has: the agent door's insert names it.
  await h.client!.exec(
    `create unique index one_config on agent_configs (user_id, workspace_id, agent_type)`
  );
}, 120_000);
beforeEach(async () => {
  await h.client!.exec(
    `delete from relation_defs; delete from views; delete from profiles; delete from agent_configs; delete from workspace_members; delete from workspaces; delete from users;`
  );
  for (const [id, type, by] of [
    ...["viewer", "editor", "admin", "owner", "outsider", "pod-admin"].map(
      (r) => [r, "human", null]
    ),
    [AGENT, "agent", "owner"],
    [VIEWERS_OWN, "agent", "viewer"],
  ])
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$1,$1,$2,$3)`,
      [id, type, by]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Space','owner',null,$2), ($3,'Pod Admin','pod-admin','pod-admin','{}')`,
    [WS, JSON.stringify({ intelligenceServiceId: "chosen", keep: "me" }), POD]
  );
  for (const [space, user, role] of [
    [WS, "viewer", "viewer"],
    [WS, "editor", "editor"],
    [WS, "admin", "admin"],
    [WS, "owner", "owner"],
    [WS, "pod-admin", "editor"],
    [POD, "pod-admin", "admin"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active) values
       ($1,'ticket','Ticket','workspace',$2,'kind','workspace',true),
       ($3,'everywhere','Everywhere','system',null,'kind','pod',true)`,
    [KIND, WS, POD_KIND]
  );
});

const DOORS = [
  ["applying a definition", definition],
  ["the look of a kind", look],
  ["the setup of an agent", agent],
  ["the AI service", service],
] as const;

describe.each(DOORS)("%s", (_name, act) => {
  it.each(["viewer", "editor", "outsider"])(
    "%s: refused, and nothing changed",
    async (who) => {
      const before = await state();
      await expect(act(who)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await state()).toEqual(before);
    }
  );

  it("a viewer's key: refused, and nothing changed", async () => {
    const before = await state();
    await expect(
      act("viewer", { apiKeyId: randomUUID(), keyType: "user" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await state()).toEqual(before);
  });

  it.each(["admin", "owner"])("%s: done", async (who) => {
    const before = await state();
    await act(who);
    expect(await state()).not.toEqual(before);
  });
});

it("the look of a kind every space reads is a pod admin's, not a space owner's", async () => {
  const before = await state();
  await expect(look("owner", {}, "everywhere")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await state()).toEqual(before);
  await look("pod-admin", {}, "everywhere");
  expect((await state()).views).toEqual([{ config: { by: "pod-admin" } }]);
});

it("their own agent, and their own setup, stay theirs, whatever their seat", async () => {
  await agent("viewer", {}, VIEWERS_OWN);
  await agent("viewer", {}, "viewer");
  expect((await state()).agents).toHaveLength(2);
  await expect(agent("editor", {}, VIEWERS_OWN)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

it("removing the AI service keeps the space's other settings", async () => {
  await service("admin");
  expect((await state()).settings).toEqual([{ settings: { keep: "me" } }]);
});

describe("an old look, still named in the space's settings", () => {
  const OLD = randomUUID();
  const old = (view: { space: string | null; by: string }) =>
    q(
      `insert into views (id, name, type, workspace_id, user_id, config, metadata) values ($1,'Old','bento',$2,$3,'{"old":true}','{}')`,
      [OLD, view.space, view.by]
    ).then(() =>
      q(
        `update workspaces set settings = settings || $2::jsonb where id = $1`,
        [WS, JSON.stringify({ profileBentoViewIds: { ticket: OLD } })]
      )
    );
  const read = (who: string) =>
    profilesRouter
      .createCaller(as(who))
      .resolveDashboard({ profileSlug: "ticket" });

  it("everybody in the space sees it; only who may change the look makes it the kind's", async () => {
    await old({ space: WS, by: "owner" });
    const before = (await state()).renderers;
    for (const who of ["viewer", "editor"]) {
      expect(await read(who)).toMatchObject({ viewId: OLD });
      expect((await state()).renderers).toEqual(before);
    }
    expect(await read("admin")).toMatchObject({ viewId: OLD });
    expect((await state()).renderers).not.toEqual(before);
  });

  it("somebody else's personal view is not shown", async () => {
    await old({ space: null, by: "outsider" });
    expect(await read("admin")).toMatchObject({ viewId: null, config: null });
  });
});

it.each([
  ["somebody's personal view", null],
  ["a view of a space they are not in", POD],
])(
  "a look that points to %s: saving leaves that view alone",
  async (_what, space) => {
    const theirs = randomUUID();
    await q(
      `insert into views (id, name, type, workspace_id, user_id, config, metadata) values ($1,'Mine','bento',$2,'outsider','{"private":true}','{}')`,
      [theirs, space]
    );
    await q(`update profiles set default_renderers = $2 where id = $1`, [
      KIND,
      JSON.stringify({ "entity-profile": { kind: "view", viewId: theirs } }),
    ]);
    const saved = await look("admin");
    expect(saved.viewId).not.toBe(theirs);
    expect(await q(`select config from views where id = $1`, [theirs])).toEqual(
      [{ config: { private: true } }]
    );
    // The next save, by somebody else who may, goes on in the look's own view.
    expect((await look("owner")).viewId).toBe(saved.viewId);
  }
);

describe("the view a kind's look points to", () => {
  const VIEW = randomUUID();
  const view = (space: string | null, by: string, made?: string) =>
    q(
      `insert into views (id, name, type, workspace_id, user_id, config, metadata) values ($1,'Look','bento',$2,$3,'{"the":"look"}',$4)`,
      [
        VIEW,
        space,
        by,
        JSON.stringify(made ? { isProfileBento: true, profileSlug: made } : {}),
      ]
    );
  const point = (kind: string) =>
    q(`update profiles set default_renderers = $2 where id = $1`, [
      kind,
      JSON.stringify({ "entity-profile": { kind: "view", viewId: VIEW } }),
    ]);
  const read = (who: string, profileSlug = "ticket") =>
    profilesRouter.createCaller(as(who)).resolveDashboard({ profileSlug });
  const STANDARD = { viewId: null, config: null, userAuthored: false };
  const SHOWN = { viewId: VIEW, config: { the: "look" } };

  it.each([
    ["of one person", null, undefined],
    ["of another space", POD, undefined],
    ["of another space, made as the look of its own kind", POD, "ticket"],
  ])(
    "a view the reader cannot open, %s: the standard look",
    async (_what, space, made) => {
      await view(space, "outsider", made);
      await point(KIND);
      for (const who of ["viewer", "admin"])
        expect(await read(who)).toEqual(STANDARD);
    }
  );

  it("a view of the space: shown to everybody in it", async () => {
    await view(WS, "owner");
    await point(KIND);
    for (const who of ["viewer", "admin"])
      expect(await read(who)).toMatchObject(SHOWN);
  });

  it("the look made for a kind every space reads: shown to everybody", async () => {
    await view(null, "outsider", "everywhere");
    await point(POD_KIND);
    expect(await read("viewer", "everywhere")).toMatchObject(SHOWN);
  });

  describe("a kind every space reads, with a look of its own in this space", () => {
    const HERE = randomUUID();
    beforeEach(async () => {
      await q(
        `insert into views (id, name, type, workspace_id, user_id, config, metadata) values ($1,'Here','bento',$2,'owner','{"look":"here"}',$3)`,
        [
          HERE,
          WS,
          JSON.stringify({ isProfileBento: true, profileSlug: "everywhere" }),
        ]
      );
      await q(
        `update workspaces set settings = settings || $2::jsonb where id = $1`,
        [WS, JSON.stringify({ profileBentoViewIds: { everywhere: HERE } })]
      );
    });
    const kinds = async () => (await state()).renderers;

    it("a pod admin opens it: they see it, and the kind keeps no look for all", async () => {
      const before = await kinds();
      expect(await read("pod-admin", "everywhere")).toMatchObject({
        viewId: HERE,
      });
      expect(await kinds()).toEqual(before);
    });

    it("the kind points to another space's look: this space shows its own, and the kind is left as it was", async () => {
      await view(randomUUID(), "outsider", "everywhere");
      await point(POD_KIND);
      const before = await kinds();
      for (const who of ["viewer", "pod-admin"])
        expect(await read(who, "everywhere")).toMatchObject({
          viewId: HERE,
          config: { look: "here" },
        });
      expect(await kinds()).toEqual(before);
    });
  });

  it("the look of a kind of no space is made for no space", async () => {
    await q(`update profiles set entity_scope = 'workspace' where id = $1`, [
      POD_KIND,
    ]);
    const saved = await look("pod-admin", {}, "everywhere");
    expect(
      await q(`select workspace_id from views where id = $1`, [saved.viewId])
    ).toEqual([{ workspace_id: null }]);
    expect(await read("viewer", "everywhere")).toMatchObject({
      viewId: saved.viewId,
    });
  });

  const ref = { kind: "view" as const, viewId: VIEW };
  const DOORS_THAT_POINT = {
    "the kind's own settings": (who: string) =>
      profilesRouter
        .createCaller(as(who))
        .update({ id: KIND, defaultDashboardRenderer: ref }),
    "the look of the kind in a space": (who: string) =>
      setProfileRenderer({
        userId: who,
        workspaceId: WS,
        profileSlug: "ticket",
        slot: "dashboard",
        ref,
        scope: "workspace",
      }),
  };
  const pointed = async () => ({
    kinds: await q(`select id, default_renderers from profiles order by id`),
    bindings: await q(`select ref from renderer_bindings`),
    settings: await q(`select settings from workspaces order by id`),
  });

  describe.each(Object.entries(DOORS_THAT_POINT))("%s", (_door, set) => {
    beforeEach(() => q(`delete from renderer_bindings`));

    it.each([
      ["of one person", null],
      ["of another space", POD],
    ])("a view the person cannot open, %s: not found", async (_what, space) => {
      await view(space, "outsider");
      const before = await pointed();
      await expect(set("owner")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await pointed()).toEqual(before);
    });

    it("a view that is not there: the same answer", async () => {
      await expect(set("owner")).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "View not found. Nothing was changed.",
      });
    });

    it("a view they may read: done, and shown", async () => {
      await view(WS, "editor");
      await set("owner");
      expect(await read("viewer")).toMatchObject(SHOWN);
    });
  });

  it("the kind's settings, saved with the look it had: nothing is asked about it", async () => {
    await view(POD, "outsider");
    await point(KIND);
    const saved = await DOORS_THAT_POINT["the kind's own settings"]("owner");
    expect(saved).toBeTruthy();
    expect(await read("owner")).toEqual(STANDARD);
  });
});
