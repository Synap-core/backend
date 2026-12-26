/**
 * A pack lands on a space that is already there: the check before the apply
 * reads the types of THAT space, extensions put on it included, and what an
 * extension could not add is kept on it and shown to the person who ran it.
 *
 * Real, on PGlite: `applyTemplate`, the dependency step, the compose, the
 * reconcile, both layers, the finisher, the check (`admitTemplateApply`) and
 * the Extensions read. Stubbed: the catalog read (`h.catalog`), the job queue,
 * the event delivery, and the gate that files a request (`h.filed`).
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
    /** What the pod's catalog lists, by slug. */
    catalog: {} as Record<string, Record<string, any>>,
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
  resolveWorkspaceTemplate: async (slug: string) => {
    const body = h.catalog[slug];
    return body
      ? {
          slug,
          version: body.builtIn ? undefined : "1",
          workspaceDefinition: body,
          packageDefinition: body,
          dependencies: body.dependencies ?? [],
        }
      : null;
  },
}));
// A template install is a pod admin's; who may run it is not under test.
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => true,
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

import { readTemplateState, upsertPack } from "@synap/database";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { automationsRefusedLines } from "../automations/refused-in-package.js";
import { readSpaceExtensions } from "../extensions/switch.js";
import { resolvePreflightComposeTarget } from "../preflight-compose-target.js";
import { templateStateWire } from "../template-health.js";
import { finishTemplateApply } from "../template-apply-finisher.js";
import { definitionEngineProcedures } from "../../routers/workspaces/definition-engine.js";
import { router } from "../../trpc.js";
import { admitTemplateApply, proposeTemplateApply } from "./propose.js";
import { applyTemplate } from "./index.js";

const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const definitionRouter = router(definitionEngineProcedures);
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

type Dep = { slug: string; relation: string };
const needs = (slug: string, relation = "require"): Dep => ({ slug, relation });
const type = (slug: string, displayName: string) => ({
  slug,
  displayName,
  scope: "shared",
  entityScope: "pod",
  properties: [{ slug: "name", label: "Name", valueType: "string" }],
});
const club = (slug = "club") => ({
  workspaceName: `Space ${slug}`,
  workspaceSubtype: slug,
  _meta: { slug, version: "1", tags: [] },
  profiles: [type(`${slug}-member`, "Member")],
});
/** An extension of the club, with a type of its own. */
const clubEvents = (automations: unknown[] = []) => ({
  workspaceName: "Club events",
  workspaceSubtype: "club",
  _meta: { slug: "club-events", version: "1", tags: [] },
  dependencies: [needs("club", "compose")],
  profiles: [type("club-event", "Club event")],
  automations,
});
/** A pack with no type of its own: its starting record uses the extension's. */
const clubKit = (
  dependencies: Dep[] = [needs("club"), needs("club-events")],
  profileSlug = "club-event"
) => ({
  workspaceName: "Club kit",
  _meta: { slug: "club-kit", version: "1", tags: ["suite"] },
  dependencies,
  profiles: [],
  suggestedEntities: [{ profileSlug, title: "Summer party", properties: {} }],
});
/** Starts a process this pod does not have: refused when it is created. */
const refused = {
  key: "chase",
  name: "Chase members",
  triggerType: "cron",
  triggerConfig: { cron: "0 9 * * 1" },
  flowDefinition: {
    nodes: [
      {
        id: "t",
        type: "trigger",
        data: { triggerType: "cron", config: { cron: "0 9 * * 1" } },
      },
      { id: "write", type: "playbook_run", data: { playbookName: "Write" } },
    ],
    edges: [{ id: "e", source: "t", target: "write" }],
  },
};

const install = (
  body: { _meta: { slug: string; version?: string } },
  userId = OWNER
) =>
  applyTemplate({
    definition: body as never,
    actor: { userId },
    source: "test",
    identity: {
      packageSlug: body._meta.slug,
      packageVersion: "1",
      proposalId: body._meta.slug,
    },
  });
const check = (body: object, userId = OWNER) =>
  admitTemplateApply({ userId, body: body as never });
const targetOf = async (body: object, userId = OWNER) =>
  (await resolvePreflightComposeTarget({ definition: body as never, userId }))
    ?.workspaceId;
const settingsOf = async (id: string) =>
  (await q(`select settings from workspaces where id = $1`, [id]))[0]!.settings;
const entryOf = async (id: string, slug: string) =>
  readTemplateState(await settingsOf(id))!.packs!.find((p) => p.slug === slug)!;
const spacesNow = async () =>
  (await q(`select count(*)::int as n from workspaces`))[0]!.n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(
    `insert into users (id, email) values ($1, 'o@x.test'), ($2, 'm@x.test')`,
    [OWNER, MEMBER]
  );
}, 120_000);
beforeEach(async () => {
  h.catalog = {};
  h.filed.length = 0;
  for (const table of [
    "automations",
    "entities",
    "space_access",
    "profiles",
    "workspace_members",
    "workspaces",
  ])
    await q(`delete from ${table}`);
});

describe("a pack on a space that is already there", () => {
  it("the check knows the types of that space, its extensions' included, and the pack lands there", async () => {
    const { workspaceId } = await install(club());
    await install(clubEvents());

    expect(await check(clubKit())).toEqual({ ok: true });
    expect(await targetOf(clubKit())).toBe(workspaceId);
    const applied = await install(clubKit());
    expect(applied.workspaceId).toBe(workspaceId);
    expect(
      await q(`select title, type, workspace_id from entities`)
    ).toMatchObject([{ title: "Summer party", type: "club-event" }]);
  });

  it("a type that space does not have is still refused", async () => {
    await install(club());
    const verdict = await check(clubKit(undefined, "nowhere"));
    expect(verdict).toMatchObject({ ok: false, refusal: "preflight" });
    expect(JSON.stringify(verdict)).toContain("nowhere");
  });

  it("no space yet, or not one of theirs: judged as before", async () => {
    expect(await targetOf(clubKit())).toBeUndefined();
    expect(await check(clubKit())).toMatchObject({ ok: false });
    await install(club());
    await install(clubEvents());
    expect(await targetOf(clubKit(), MEMBER)).toBeUndefined();
    expect(await check(clubKit(), MEMBER)).toMatchObject({ ok: false });
  });

  it("an extension it requires that is still to be installed counts too: it goes on first", async () => {
    await install(club());
    h.catalog["club-events"] = clubEvents();
    expect(await check(clubKit())).toEqual({ ok: true });
    await install(clubKit());
    expect(await q(`select title from entities`)).toEqual([
      { title: "Summer party" },
    ]);
  });

  it.each([
    ["the first it requires", [needs("club"), needs("shop")], "club"],
    ["never one it only comes after", [needs("shop"), needs("club")], "shop"],
    ["the next when one is nowhere", [needs("gone"), needs("shop")], "shop"],
    ["an extension's own space", [needs("club-events"), needs("shop")], "club"],
  ] as const)(
    "the check and the apply choose the same space: %s",
    async (_name, dependencies, onto) => {
      h.catalog = {
        club: club(),
        shop: club("shop"),
        "club-events": clubEvents(),
      };
      const at = {
        club: (await install(club())).workspaceId,
        shop: (await install(club("shop"))).workspaceId,
      };
      const kit = clubKit([...dependencies], `${onto}-member`);
      expect(await targetOf(kit)).toBe(at[onto]);
      expect((await install(kit)).workspaceId).toBe(at[onto]);
    }
  );

  it("the first it requires is not there yet: no other space stands in for it", async () => {
    h.catalog = { club: club(), shop: club("shop") };
    await install(club("shop"));
    const kit = clubKit([needs("club"), needs("shop")], "club-member");
    expect(await targetOf(kit)).toBeUndefined();
    const landed = (await install(kit)).workspaceId;
    expect((await settingsOf(landed)).workspaceSubtype).toBe("club");
  });

  it("a space made from the pack itself, long ago, is the one both use", async () => {
    await install(club());
    const old = (
      await install({
        workspaceName: "Old kit",
        _meta: { slug: "club-kit", version: "0", tags: [] },
      } as never)
    ).workspaceId;
    const before = await spacesNow();
    const kit = { ...clubKit(), suggestedEntities: [] };
    expect(await targetOf(kit)).toBeUndefined();
    expect((await install(kit)).workspaceId).toBe(old);
    expect(await spacesNow()).toBe(before);
  });
});

/** Types that stay in their space, so only landing there gives them. */
const own = <T extends { profiles: object[] }>(body: T): T => ({
  ...body,
  profiles: body.profiles.map((p) => ({ ...p, scope: "workspace" })),
});

describe("one click on an empty pod: the pack, the space and the extension it requires", () => {
  const kit = {
    ...clubKit(),
    suggestedEntities: [
      { profileSlug: "club-member", title: "Ann", properties: {} },
      { profileSlug: "club-event", title: "Summer party", properties: {} },
    ],
  };
  beforeEach(() => {
    h.catalog = {
      club: own(club()),
      "club-events": own(clubEvents()),
      "club-kit": kit,
    };
  });
  async function landedWhole() {
    const spaces = await q(`select id, settings from workspaces`);
    expect(spaces).toHaveLength(1);
    expect(
      readTemplateState(spaces[0]!.settings)!.packs!.map((p) => [
        p.slug,
        !!p.version,
        p.notAdded,
      ])
    ).toEqual([
      ["club-events", true, undefined],
      ["club-kit", true, undefined],
    ]);
    expect(
      await q(`select title, type, workspace_id from entities order by title`)
    ).toEqual([
      { title: "Ann", type: "club-member", workspace_id: spaces[0]!.id },
      {
        title: "Summer party",
        type: "club-event",
        workspace_id: spaces[0]!.id,
      },
    ]);
  }

  it("by its operator: the check passes, everything lands", async () => {
    const operator = definitionRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: OWNER,
    } as never);
    // This door sends the slug beside a definition with no `_meta`.
    const { _meta: _dropped, ...definition } = kit;
    expect(
      await operator.preflightFromDefinition({
        definition,
        packageSlug: "club-kit",
      })
    ).toMatchObject({ ok: true, validationErrors: [] });
    await operator.createFromDefinition({
      definition,
      packageSlug: "club-kit",
      packageVersion: "1",
    } as never);
    await landedWhole();
  });

  it("by an agent: its request is filed, and lands once approved", async () => {
    expect(await check(kit)).toEqual({ ok: true });
    expect(
      await proposeTemplateApply({
        userId: OWNER,
        agentUserId: AGENT,
        body: kit as never,
      })
    ).toMatchObject({ kind: "proposed" });
    expect(h.filed).toHaveLength(1);
    expect(h.filed[0]!.data.notAdded).toBeUndefined();
    await applyTemplate({
      definition: kit as never,
      actor: { userId: OWNER, agentUserId: AGENT, approved: true },
      source: "test",
      identity: { packageSlug: "club-kit", packageVersion: "1" },
    });
    await landedWhole();
  });

  it("a type nobody brings is refused by name, and so is one that goes to another space", async () => {
    h.catalog.shop = own(club("shop"));
    const wants = (profileSlug: string) =>
      check(
        clubKit(
          [needs("club"), needs("club-events"), needs("shop")],
          profileSlug
        )
      );
    expect(await wants("club-event")).toEqual({ ok: true });
    for (const slug of ["nowhere", "shop-member"]) {
      const verdict = await wants(slug);
      expect(verdict).toMatchObject({ ok: false, refusal: "preflight" });
      expect(JSON.stringify(verdict)).toContain(`'${slug}'`);
    }
  });

  it("a space that is there is not installed again: what only its newer template has is refused", async () => {
    await install(own(club()));
    h.catalog.club = {
      ...own(club()),
      profiles: [{ ...type("club-fee", "Fee"), scope: "workspace" }],
    };
    expect(await check(clubKit(undefined, "club-fee"))).toMatchObject({
      ok: false,
    });
  });

  it("the space is there and the extension is not: its own types count too", async () => {
    await install(own(club()));
    expect(await check(kit)).toEqual({ ok: true });
    await install(kit);
    await landedWhole();
  });
});

describe("the check before an install, on the pack's automations", () => {
  const lines = (definition: object, workspaceId?: string) =>
    automationsRefusedLines({ definition, userId: OWNER, workspaceId });

  it("says which will be refused, with the reason the install then gives", async () => {
    h.catalog.club = club();
    const { workspaceId } = await install(club());
    const said = await lines(clubEvents([refused]), workspaceId);
    expect(said).toHaveLength(1);
    // It only read.
    expect(await q(`select id from automations`)).toEqual([]);
    await install(clubEvents([refused]));
    const [item] = (await entryOf(workspaceId, "club-events")).notAdded!.items;
    expect(said).toEqual([
      `Automation "Chase members" will not be added: ${item!.why}`,
    ]);
  });

  it("a process or a tool that comes with it, or with what it requires, is not missing", async () => {
    const write = { playbooks: [{ name: "Write" }] };
    h.catalog.club = club();
    expect(await lines({ ...clubEvents([refused]), ...write })).toEqual([]);
    h.catalog.club = { ...club(), ...write } as never;
    expect(await lines(clubEvents([refused]))).toEqual([]);

    h.catalog.club = club();
    const [trigger] = refused.flowDefinition.nodes;
    const runs = {
      ...refused,
      flowDefinition: {
        ...refused.flowDefinition,
        nodes: [
          trigger,
          { id: "write", type: "capability", data: { verbId: "club_mail" } },
        ],
      },
    };
    expect(await lines(clubEvents([runs]))).toHaveLength(1);
    const capabilities = [
      { definition: { key: "mail", skills: [{ name: "club_mail" }] } },
    ];
    expect(await lines({ ...clubEvents([runs]), capabilities })).toEqual([]);
  });

  it("a skill it requires is installed first: a step that names it is not said to be refused", async () => {
    h.catalog.club = club();
    const [trigger] = refused.flowDefinition.nodes;
    const says = {
      ...refused,
      flowDefinition: {
        ...refused.flowDefinition,
        nodes: [
          trigger,
          { id: "write", type: "skill", data: { skillName: "greeter" } },
        ],
      },
    };
    const pack = clubEvents([says]);
    expect(await lines(pack)).toHaveLength(1);
    const greeter = { slug: "greeter", kind: "skill", relation: "require" };
    expect(
      await lines({
        ...pack,
        dependencies: [...pack.dependencies, greeter],
      })
    ).toEqual([]);
  });

  it("what it requires is known only from an older copy, or is another source's: nothing is claimed missing", async () => {
    h.catalog.club = club();
    const pack = clubEvents([refused]);
    expect(await lines(pack)).toHaveLength(1);
    expect(
      await automationsRefusedLines({
        definition: pack,
        userId: OWNER,
        fromSource: true,
      })
    ).toEqual([]);
    h.catalog.club = { ...club(), builtIn: true };
    expect(await lines(pack)).toEqual([]);
  });

  it("what it requires cannot be read: a missing name is not claimed, a wrong trigger still is", async () => {
    expect(await lines(clubEvents([refused]))).toEqual([]);
    const badTrigger = {
      ...refused,
      triggerConfig: { cron: "0 9 * * 1", timezone: "Moon/Base" },
    };
    expect(await lines(clubEvents([badTrigger]))).toHaveLength(1);
  });
});

describe("what an extension could not add", () => {
  async function clubWithRefusal() {
    const { workspaceId } = await install(club());
    const applied = await install(clubEvents([refused]));
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
      [randomUUID(), workspaceId, MEMBER]
    );
    return { workspaceId, applied };
  }

  it("stays on its entry, with its name and why, and not on the space's own record", async () => {
    const { workspaceId, applied } = await clubWithRefusal();
    expect(applied.warning).toContain("Chase members");
    const entry = await entryOf(workspaceId, "club-events");
    expect(entry).toMatchObject({
      version: null,
      notAdded: {
        by: OWNER,
        items: [
          {
            name: "Chase members",
            why: expect.stringContaining("does not exist"),
          },
        ],
      },
    });
    const state = readTemplateState(await settingsOf(workspaceId))!;
    expect(state).toMatchObject({ state: "active" });
    expect(state.failures).toBeUndefined();
  });

  it("is read on the space's page: named to who ran it, counted for another member", async () => {
    const { workspaceId } = await clubWithRefusal();
    // Its body was sent, never listed: the page still says it.
    const [own] = await readSpaceExtensions(workspaceId, OWNER);
    expect(own).toMatchObject({
      slug: "club-events",
      notAdded: {
        count: 1,
        items: [{ name: "Chase members" }],
        canRetry: false,
      },
    });
    const [other] = await readSpaceExtensions(workspaceId, MEMBER);
    expect(other!.notAdded).toEqual({ count: 1, items: null, canRetry: false });
    // Nor by the doors every member reads.
    const settings = await settingsOf(workspaceId);
    expect(
      JSON.stringify([
        templateStateWire(readTemplateState(settings)),
        settings.installedPacks,
      ])
    ).not.toContain("Chase members");
    h.catalog = { club: club(), "club-events": clubEvents() };
    const [listed] = await readSpaceExtensions(workspaceId, OWNER);
    expect(listed!.notAdded!.canRetry).toBe(true);
  });

  it("goes once an apply adds everything, and stays while one is only begun", async () => {
    const { workspaceId } = await clubWithRefusal();
    await upsertPack(
      h.db,
      workspaceId,
      { slug: "club-events", started: true },
      { userId: OWNER }
    );
    expect(
      (await entryOf(workspaceId, "club-events")).notAdded?.items
    ).toHaveLength(1);
    await install(clubEvents());
    const entry = await entryOf(workspaceId, "club-events");
    expect(entry.version).not.toBeNull();
    expect(entry.notAdded).toBeUndefined();
  });

  it("a guide it links and the pod does not have is named; the extension is up to date all the same", async () => {
    const { workspaceId } = await install(club());
    const withGuide = {
      ...clubEvents(),
      skills: [{ slug: "system/club/host", mode: "on-demand" }],
    };
    await install(withGuide);
    const entry = await entryOf(workspaceId, "club-events");
    expect(entry.version).toBeTruthy();
    expect(entry.notAdded?.items).toEqual([
      {
        name: "system/club/host",
        why: expect.stringContaining("not on this pod"),
      },
    ]);
    const [shown] = await readSpaceExtensions(workspaceId, OWNER);
    expect(shown!.notAdded!.items).toHaveLength(1);

    await q(
      `insert into skills (id, name, slug, kind, scope, user_id, approved, status, body) values ($1,'host','system/club/host','instruction','pod',$2,true,'active','Greet.')`,
      [randomUUID(), OWNER]
    );
    await install({
      ...withGuide,
      _meta: { ...withGuide._meta, version: "2" },
    });
    expect(
      (await entryOf(workspaceId, "club-events")).notAdded
    ).toBeUndefined();
    await q(`delete from skills`);
  });

  it("complete but for such a guide, and needed by another install: it is not touched", async () => {
    const { workspaceId } = await install(club());
    const withGuide = {
      ...clubEvents(),
      skills: [{ slug: "system/club/host", mode: "on-demand" }],
    };
    await install(withGuide);
    const before = await entryOf(workspaceId, "club-events");
    expect(before.notAdded?.items).toHaveLength(1);
    // The catalog's is newer: applied again, its new type would come.
    h.catalog = {
      club: club(),
      "club-events": {
        ...clubEvents(),
        profiles: [
          type("club-event", "Club event"),
          type("club-late", "Late entry"),
        ],
      },
    };
    expect((await install(clubKit())).workspaceId).toBe(workspaceId);
    expect(await q(`select title from entities`)).toEqual([
      { title: "Summer party" },
    ]);
    expect(
      await q(`select slug from profiles where slug = 'club-late'`)
    ).toEqual([]);
    expect(await entryOf(workspaceId, "club-events")).toEqual(before);
  });

  it("a choice that waits for the person is not something refused", async () => {
    const { workspaceId } = await install(club());
    await install(clubEvents());
    const finish = (lines: { layerOneFailures?: string[] }) =>
      finishTemplateApply({
        workspaceId,
        userId: OWNER,
        built: false,
        overlay: true,
        pendingPack: { slug: "club-events", version: "2" },
        choicesWaiting: ["Waits for your choice: a new view"],
        post: {},
        ...lines,
      });
    expect((await finish({})).state).toBe("partial");
    const entry = await entryOf(workspaceId, "club-events");
    expect(entry.notAdded).toBeUndefined();
    expect(entry.version).not.toBe("2");
    await finish({ layerOneFailures: ["A type was left out"] });
    expect((await entryOf(workspaceId, "club-events")).notAdded!.items).toEqual(
      [{ why: "A type was left out" }]
    );
  });

  it("a step that stopped as a whole is said too, without its raw cause", async () => {
    const { workspaceId } = await install(club());
    await install(clubEvents());
    await finishTemplateApply({
      workspaceId,
      userId: OWNER,
      built: false,
      overlay: true,
      overlaySlug: "club-events",
      post: null,
      layerTwoFailed: { error: new Error("relation secret_table") },
    });
    const entry = await entryOf(workspaceId, "club-events");
    expect(entry.notAdded?.items).toEqual([
      { why: expect.stringContaining("stopped on an error") },
    ]);
    expect(JSON.stringify(await settingsOf(workspaceId))).not.toContain(
      "secret_table"
    );
  });

  it("is kept on a space whose own last update failed", async () => {
    const { workspaceId } = await install(club());
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,state}', '"failed"') where id = $1`,
      [workspaceId]
    );
    await install(clubEvents([refused]));
    expect(
      (await entryOf(workspaceId, "club-events")).notAdded?.items
    ).toHaveLength(1);
    expect(readTemplateState(await settingsOf(workspaceId))!.state).toBe(
      "failed"
    );
  });
});
