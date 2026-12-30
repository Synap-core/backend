/**
 * WHAT EACH TEMPLATE LEVEL PROMISES (`@synap-core/core/template-level`, which
 * says each promise and what it does not cover). The catalog sends this pod
 * templates that count on it, so a protection that goes missing turns this
 * file red.
 *
 * Two halves:
 *   - level 2, one space's life, here: installed, edited, started, updated, updated
 *     again. Real: `applyTemplate`, the start's proof and re-sync, the page's
 *     choices, on PGlite. Stubbed: the catalog, the setup of a capability, the
 *     dependency lookup, the data-change ledger, the job queue, the event delivery;
 *   - what other suites already prove (`PROVEN`, level by level): each is
 *     named, and removing, renaming or skipping one is red here. They run in the same
 *     full suite, so one that fails is red there.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => {
  process.env.CONTROL_PLANE_URL = "https://cp.example.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The capabilities an apply set up or rewrote, by key. */
    setUp: [] as string[],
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // PGlite is one connection: the lock door has nothing to pin.
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
  // Read through postgres-js itself, which PGlite is not.
  pendingTemplateDataChanges: async () => [],
}));
vi.mock(
  "../services/capabilities/resolve-workspace-template.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveWorkspaceTemplate: async () => null,
  })
);
vi.mock(
  "../services/package-dependency-resolver.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolvePackageDependencies: async () => ({
      installed: [],
      composeRequested: false,
      composeTargetWorkspaceId: undefined,
    }),
  })
);
vi.mock(
  "../services/capabilities/create-from-definition.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadCapabilityTemplate: async (key: string) => ({
      key,
      name: key,
      skills: [{ name: `${key}_send` }],
    }),
    createCapabilityFromDefinition: async (def: { key: string }) => {
      h.setUp.push(def.key);
      return { capabilityKey: def.key, created: {}, proposals: [] };
    },
  })
);
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { TEMPLATE_LEVEL } from "@synap-core/core/template-level";
import {
  ProfileRepository,
  readTemplateState,
  reconcileWorkspaceFromDefinition,
} from "@synap/database";
import { appliedPackageVersion } from "../services/applied-package-version.js";
import {
  toWorkspaceDefinitionInput,
  type ResolvedWorkspaceTemplate,
} from "../services/capabilities/resolve-workspace-template.js";
import { applyTemplate } from "../services/template-apply/index.js";
import { installedForStart } from "../services/template-apply/installed-template.js";
import {
  applyItemChoices,
  itemChoices,
  readTemplateItems,
} from "../services/template-apply/template-items.js";
import { linksUniqueEdgeDdl, pgliteAllTablesDdl } from "./pglite-ddl.js";

const OWNER = randomUUID();
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const SLUG = "sales";
type State = { key: string; label: string; tone: string };
const state = (key: string, label: string, tone: string): State => ({
  key,
  label,
  tone,
});
const field = (slug: string, label: string) => ({
  slug,
  label,
  valueType: "string",
});
const template = (t: {
  about: string;
  fields: Array<ReturnType<typeof field>>;
  states: State[];
  views: string[];
  tiles: string[];
  menu: string[];
}) => ({
  workspaceName: "Sales",
  workspaceVisibility: "pod_visible",
  _meta: { slug: SLUG },
  profiles: [
    {
      slug: "deal",
      displayName: "Deal",
      scope: "shared",
      description: t.about,
      properties: [
        ...t.fields,
        {
          ...field("stage", "Stage"),
          enumValues: t.states.map((s) => s.key),
          enumOptions: t.states,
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
  views: t.views.map((name) => ({
    name,
    type: "table",
    scopeProfileSlug: "deal",
  })),
  bentoLayout: t.tiles.map((text, y) => ({
    widgetType: "text",
    pos: { x: 0, y, w: 2, h: 1 },
    config: { text },
  })),
  layoutConfig: {
    sidebarItems: t.menu.map((appId) => ({ kind: "app", appId, label: appId })),
  },
});
type Template = ReturnType<typeof template>;

const V1_FIELDS = [field("amount", "Amount"), field("note", "Note")];
const V1 = template({
  about: "What you sell",
  fields: V1_FIELDS,
  states: [
    state("open", "Open", "info"),
    state("won", "Won", "success"),
    state("lost", "Lost", "danger"),
  ],
  views: ["Deals", "Notes"],
  tiles: ["hello", "bye"],
  menu: ["home", "inbox"],
});
/** Changes every text and colour, and brings one new thing of each sort. */
const V2 = template({
  about: "What you sell, and to whom",
  fields: [
    ...V1_FIELDS,
    field("why-bought", "Why they bought"),
    field("signed-by", "Who signed"),
  ],
  states: [
    state("open", "Open deal", "neutral"),
    state("won", "Closed won", "info"),
    state("lost", "Closed lost", "neutral"),
    state("paused", "Paused", "warning"),
  ],
  views: ["Deals", "Notes", "Won deals"],
  tiles: ["hello", "bye", "news"],
  menu: ["home", "inbox", "board"],
});
/** The next one says all that again, and adds a single field. */
const V3: Template = {
  ...V2,
  profiles: [
    {
      ...V2.profiles[0]!,
      properties: [...V2.profiles[0]!.properties, field("source", "Source")],
    } as never,
    V2.profiles[1]!,
  ],
};

const versionOf = (t: Template) => appliedPackageVersion(t as never);
/** The yes: an install the first time, then an accepted update. */
const accept = (t: Template) =>
  applyTemplate({
    definition: t as never,
    actor: { userId: OWNER },
    source: "test",
    identity: {
      packageSlug: SLUG,
      packageVersion: versionOf(t),
      proposalId: SLUG,
      workspaceName: "Sales",
    },
  });
/** What a pod start does to this space (`reconcileWorkspacesToTemplates`). */
async function start(id: string, t: Template): Promise<void> {
  const resolved = {
    source: "cache",
    version: versionOf(t),
    dependencies: [],
    packageDefinition: t,
    workspaceDefinition: toWorkspaceDefinitionInput(t as never),
  } as unknown as ResolvedWorkspaceTemplate;
  await reconcileWorkspaceFromDefinition({
    workspaceId: id,
    userId: OWNER,
    definition: resolved.workspaceDefinition as never,
    packageSlug: SLUG,
    ...(await installedForStart({
      workspaceId: id,
      slug: SLUG,
      resolved,
      layer: (d) => d,
    })),
  });
}
const read = async (id: string, t: Template) => [
  {
    workspaceId: id,
    packageSlug: SLUG,
    items: await readTemplateItems({
      workspaceId: id,
      packageSlug: SLUG,
      definition: toWorkspaceDefinitionInput(t as never) as never,
      playbooks: [],
      capabilities: undefined,
      automations: undefined,
      rules: undefined,
      userId: OWNER,
    }),
  },
];
/** The boxes the update page draws. */
const boxes = async (id: string, t: Template) =>
  itemChoices((await read(id, t))[0]!.items);
/** The person's answer to every box: these ticked, the rest refused. */
const answer = async (id: string, t: Template, ticked: string[] = []) => {
  const spaces = await read(id, t);
  await applyItemChoices({
    userId: OWNER,
    ids: itemChoices(spaces[0]!.items)
      .filter((c) => ticked.includes(c.label))
      .map((c) => c.id),
    spaces,
  });
};

const settingsOf = async (id: string) =>
  (await q(`select settings from workspaces where id = $1`, [id]))[0]!.settings;
const stageOf = async () =>
  (
    await q(
      `select d.id, d.constraints from property_defs d join profiles p on p.id = d.profile_id where p.slug = 'deal' and d.slug = 'stage'`
    )
  )[0]!;
const homeOf = async (id: string) =>
  (
    await q(`select id, config from views where id = $1`, [
      (await settingsOf(id)).homeDashboardViewId,
    ])
  )[0]!;

/** Everything of the space an edit below touches, as it stands. */
async function look(id: string) {
  const settings = await settingsOf(id);
  const { constraints } = await stageOf();
  const home = JSON.stringify((await homeOf(id)).config);
  const names = async (sql: string, params?: unknown[]) =>
    (await q<{ name: string }>(sql, params)).map((r) => r.name);
  return {
    spaceName: (
      await names(`select name from workspaces where id = $1`, [id])
    )[0],
    visibility: settings.workspaceVisibility,
    about: (
      await q(
        `select ui_hints->>'description' as about from profiles where slug = 'deal'`
      )
    )[0]!.about as string,
    types: await names(
      `select slug as name from profiles where is_active and slug in ('deal','audience') order by 1`
    ),
    fields: await names(
      `select d.slug as name from property_defs d join profiles p on p.id = d.profile_id where p.slug = 'deal' order by 1`
    ),
    states: Object.fromEntries(
      (constraints.enumOptions as State[]).map((s) => [
        s.key,
        `${s.label}, ${s.tone}`,
      ])
    ) as Record<string, string>,
    views: await names(
      `select name from views where workspace_id = $1 and type <> 'bento' order by 1`,
      [id]
    ),
    tiles: ["hello", "bye", "news"].filter((t) => home.includes(`"${t}"`)),
    menu: (settings.layout.sidebarItems as Array<{ appId: string }>).map(
      (m) => m.appId
    ),
  };
}
type Look = Awaited<ReturnType<typeof look>>;

/** A person renames, rewords, adds and removes one thing of each sort. */
async function edit(id: string): Promise<void> {
  await q(`update workspaces set name = 'My sales' where id = $1`, [id]);
  await q(
    `update workspaces set settings = jsonb_set(settings, '{workspaceVisibility}', '"private"') where id = $1`,
    [id]
  );
  await q(
    `update profiles set ui_hints = ui_hints || '{"description":"My words"}'::jsonb where slug = 'deal'`
  );
  await q(
    `delete from profile_properties l using property_defs d where d.id = l.property_def_id and d.slug = 'note'`
  );
  await q(`delete from property_defs where slug = 'note'`);
  const stage = await stageOf();
  const states = [
    ...(stage.constraints.enumOptions as State[])
      .filter((s) => s.key !== "lost")
      .map((s) =>
        s.key === "won" ? { ...s, label: "Signed", tone: "warning" } : s
      ),
    state("parked", "Parked", "info"),
  ];
  await q(`update property_defs set constraints = $2::jsonb where id = $1`, [
    stage.id,
    JSON.stringify({
      ...stage.constraints,
      enum: states.map((s) => s.key),
      enumOptions: states,
    }),
  ]);
  await q(`update views set name = 'My deals' where name = 'Deals'`);
  await q(`delete from views where name = 'Notes'`);
  const home = await homeOf(id);
  await q(`update views set config = $2::jsonb where id = $1`, [
    home.id,
    JSON.stringify({
      ...home.config,
      blocks: (home.config.blocks as unknown[]).filter(
        (b) => !JSON.stringify(b).includes('"bye"')
      ),
    }),
  ]);
  const settings = await settingsOf(id);
  await q(
    `update workspaces set settings = jsonb_set(settings, '{layout,sidebarItems}', $2::jsonb) where id = $1`,
    [
      id,
      JSON.stringify(
        (settings.layout.sidebarItems as Array<{ appId: string }>).filter(
          (m) => m.appId !== "inbox"
        )
      ),
    ]
  );
  const [audience] = await q(`select id from profiles where slug = 'audience'`);
  await new ProfileRepository(h.db as never).delete(audience!.id);
}

/** Each edit above, said as the protection that keeps it. */
function kept(now: Look): Record<string, boolean> {
  return {
    "the space's own name": now.spaceName === "My sales",
    "an owner's private space": now.visibility === "private",
    "a type's reworded description": now.about === "My words",
    "a deleted type": !now.types.includes("audience"),
    "a deleted field": !now.fields.includes("note"),
    "a state's own label and colour": now.states.won === "Signed, warning",
    "a state they added": now.states.parked === "Parked, info",
    "a state they removed": !("lost" in now.states),
    "a renamed view, with no second one":
      now.views.includes("My deals") && !now.views.includes("Deals"),
    "a deleted view": !now.views.includes("Notes"),
    "a removed Home tile": !now.tiles.includes("bye"),
    "a removed menu item": !now.menu.includes("inbox"),
  };
}
const nothingLost = async (id: string, when: string) =>
  expect(
    Object.entries(kept(await look(id)))
      .filter(([, held]) => !held)
      .map(([what]) => what),
    `lost ${when}`
  ).toEqual([]);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  // The catalog still has the version the space was made from.
  vi.stubGlobal("fetch", async (url: unknown) =>
    String(url).endsWith(`/api/packages/${SLUG}/${versionOf(V1)}`)
      ? Response.json({ package: { slug: SLUG, definition: V1 } })
      : new Response("no", { status: 404 })
  );
}, 120_000);
afterAll(() => vi.unstubAllGlobals());

/** Installed at V1, then edited. */
async function editedSpace(): Promise<string> {
  const { workspaceId } = await accept(V1);
  // Not one of the edits is there before the person makes it.
  expect(Object.values(kept(await look(workspaceId)))).not.toContain(true);
  await edit(workspaceId);
  await nothingLost(workspaceId, "by the edits themselves");
  return workspaceId;
}

describe("level 2: neither a start nor an accepted update of a space's template loses an edit", () => {
  beforeEach(async () => {
    for (const table of [
      "events",
      "views",
      "profile_relations",
      "relation_defs",
      "profile_properties",
      "property_defs",
      "space_access",
      "profiles",
      "capabilities",
      "workspaces",
    ])
      await q(`delete from ${table}`);
    h.setUp.length = 0;
  });

  it("a start, a yes with nothing ticked, a start, and the next yes keep every edit, and ask nothing twice", async () => {
    const id = await editedSpace();
    await start(id, V1);
    await nothingLost(id, "by a start on the version it has");

    await start(id, V2);
    await nothingLost(id, "by a start on a new version");
    // A start brings new types and fields alone; the rest waits for a yes.
    const started = await look(id);
    expect(started.fields).toEqual(
      expect.arrayContaining(["signed-by", "why-bought"])
    );
    expect(started.views).not.toContain("Won deals");

    const asked = await boxes(id, V2);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((c) => c.suggested)).toEqual([]);
    await answer(id, V2);
    await accept(V2);
    await nothingLost(id, "by an accepted update");
    // It did land: what nobody touched is the new version's.
    const updated = await look(id);
    expect(updated.states).toMatchObject({
      open: "Open deal, neutral",
      paused: "Paused, warning",
    });
    expect(updated.views).toContain("Won deals");
    expect(updated.tiles).toContain("news");
    expect(updated.menu).toContain("board");
    expect(readTemplateState(await settingsOf(id))).toMatchObject({
      state: "active",
      version: versionOf(V2),
    });

    await start(id, V2);
    await nothingLost(id, "by a start after the update");
    // What they refused is not asked again by a version that says the same.
    expect(
      (await boxes(id, V3)).filter((c) => !c.saidNo).map((c) => c.label)
    ).toEqual([]);
    await accept(V3);
    await nothingLost(id, "by the next accepted update");
    expect((await look(id)).fields).toContain("source");
  }, 120_000);

  it("a pod that gets this software and the new templates in one go: nothing is lost, and its two new fields wait for a tick", async () => {
    const id = await editedSpace();
    // Older than the record of what its template gave.
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    await start(id, V2);
    await nothingLost(id, "by its first start");
    expect((await look(id)).fields).toEqual(["amount", "stage"]);

    const NEW_FIELDS = [
      'Field "Why they bought" (Deal)',
      'Field "Who signed" (Deal)',
    ];
    const asked = await boxes(id, V2);
    expect(asked.map((c) => c.label)).toEqual(
      expect.arrayContaining(NEW_FIELDS)
    );
    expect(asked.filter((c) => c.suggested)).toEqual([]);

    await answer(id, V2, NEW_FIELDS);
    await accept(V2);
    await nothingLost(id, "by its first accepted update");
    expect((await look(id)).fields).toEqual([
      "amount",
      "signed-by",
      "stage",
      "why-bought",
    ]);
  }, 120_000);

  it("a yes to the space does not rewrite a capability that is installed", async () => {
    const naming = (t: Template): Template =>
      ({ ...t, capabilities: [{ templateKey: "mail" }] }) as Template;
    await accept(naming(V1));
    expect(h.setUp).toEqual(["mail"]);
    await q(
      `insert into capabilities (id, name, template_key, created_by, metadata) values ($1, 'mail', 'mail', $2, '{"templateKey":"mail"}'::jsonb)`,
      [randomUUID(), OWNER]
    );
    h.setUp.length = 0;
    await accept(naming(V2));
    expect(
      (await look((await q(`select id from workspaces`))[0]!.id)).views
    ).toContain("Won deals");
    expect(h.setUp).toEqual([]);
  }, 120_000);
});

type Proven = Array<[protection: string, file: string, titles: string[]]>;

/** Level 2: each protection the space above cannot show, and what proves it. */
const NO_EDIT_LOST: Proven = [
  [
    "a start loses nothing on a type built into Synap",
    "packages/database/src/utils/ensure-system-profiles-keeps-edits.pglite.test.ts",
    [
      "Question: a renamed state keeps its name, an added one keeps its place",
      "Decision: a field the person took off stays off",
      "whatever a start can write, cleared by a person, is not written back over two starts",
      "the same on an OLD pod, whose kinds and fields carry no record at all: nothing cleared is written back",
    ],
  ],
  [
    "a cleared value stays cleared",
    "packages/database/src/utils/template-given.pglite.test.ts",
    ["stays cleared through an accepted update, or is named with its reason"],
  ],
  [
    "each sort of item, over every record a pod may have",
    "packages/api/src/services/template-apply/installed-template.table.pglite.test.ts",
    ["version $version, record $record"],
  ],
  [
    "a name the person chose",
    "packages/database/src/utils/reconcile-template-names.pglite.test.ts",
    ["names the person chose are theirs, never offered"],
  ],
  [
    "an automation they changed, paused or took away",
    "packages/api/src/services/package-apply-post-workspace.automation-status.pglite.test.ts",
    [
      "a %s row keeps its status whether the template omits it or says active",
      "edited: kept, and replaced only when ticked",
      "taken away (%s): it stays away, with no question",
    ],
  ],
  [
    "what starts a playbook",
    "packages/api/src/services/playbooks/template-triggers.pglite.test.ts",
    ["a person %s: theirs is kept, the rest arrives"],
  ],
  [
    "a rule whose automation they changed",
    "packages/api/src/services/rules/template-rules.at-start.pglite.test.ts",
    ["one whose person %s: a yes keeps theirs until they take these words"],
  ],
  [
    "a playbook they edited, archived or wrote themselves",
    "packages/api/src/routers/hub-protocol/rest/packages.update-playbooks.pglite.test.ts",
    [
      "POST /packages/apply on an UNCHANGED space creates the added playbook, converges the reworked one, keeps the owner's edit and archive",
      "a pod start writes no text the template changed; one that is as the template says counts as reached",
      "a person's own playbook with the template's name: no start and no update touches it, and none is made beside it",
    ],
  ],
  [
    "an item the template removed",
    "packages/api/src/routers/hub-protocol/rest/packages.update-playbooks.pglite.test.ts",
    [
      "a removed playbook: unedited is offered, edited is kept, the person's own is not listed; only a ticked one is archived",
    ],
  ],
  [
    "a starting record they renamed or deleted",
    "packages/api/src/services/template-apply/starting-records.pglite.test.ts",
    [
      "the event log says they were here: none comes back, nothing is asked, a new one arrives",
    ],
  ],
  [
    "a refused line, on both pages",
    "packages/api/src/services/package-updates/owner-update.pglite.test.ts",
    [
      "two versions in a row ask it once; a change of the template opens that line alone",
    ],
  ],
  [
    "Synap's own defaults, removed or edited",
    "packages/api/src/services/template-apply/base-defaults.pglite.test.ts",
    ["what a person removed or edited stays so, at a start and at an accept"],
  ],
  [
    "an installed capability, its skills and their approval",
    "packages/api/src/services/package-apply-post-workspace.installed-capability.pglite.test.ts",
    [
      "%s, with a new version of its own: said before, and left as it is",
      "%s, at the catalog's version: left too",
    ],
  ],
  [
    "a skill they edited, and their approval of it",
    "packages/api/src/services/capabilities/create-from-definition.reapply-keeps-approval.pglite.test.ts",
    [
      "a person edited a skill and accepts the space's update: its code and its approval are unchanged",
    ],
  ],
];

/** Level 3: a goal is worked from its first step to its checks. */
const GOAL_IS_WORKED: Proven = [
  [
    "the next step comes from the playbooks the goal names for a check",
    "packages/api/src/services/tracks/__tests__/goal-next-steps.pglite.test.ts",
    [
      "marks the first check an AI can move, with the call that starts its playbook",
      "the goal's own playbook never stands in for the ones a check names",
      "a run without its record was no turn, a second one is: never offered for ever",
      "a kind whose records cannot be listed is never called missing",
    ],
  ],
  [
    "every playbook of the templates beside this repo: the start offered is one the pod takes, or the record comes first and then it is (of one that launches by itself, only the call is read)",
    "packages/api/src/services/tracks/__tests__/goal-next-steps.templates.pglite.test.ts",
    ["$name", "both cases were met"],
  ],
  [
    "a start without its record is refused with the way to make one",
    "packages/api/src/services/focus-sessions/param-slots.retire.test.ts",
    [
      "names the record by its label and the way to come by one",
      "a role is given to a record, and what else is needed is said",
    ],
  ],
  [
    "an agent that starts a playbook gets its main text",
    "packages/api/src/services/focus-sessions/__tests__/create-session.playbook-slots.pglite.test.ts",
    [
      "with %s, its rules and its values stand in the reply",
      "one longer than its room says what is left out and how to read it",
    ],
  ],
  [
    "a run starts at the step its record has reached",
    "packages/api/src/services/focus-sessions/__tests__/fitting-start.pglite.test.ts",
    [
      "says so: in the reply, and in what the run is told at its kickoff",
      "a lead already qualified starts at the step that reaches it (a role)",
      "never past a gate the status does not speak for: a scheduled post starts at Schedule",
    ],
  ],
  [
    "a step that finishes its record needs the proof of the steps skipped",
    "packages/api/src/services/focus-sessions/__tests__/final-step-proof.pglite.test.ts",
    [
      "Send → Paid without proof is refused, and names the check of the skipped step",
      "with the proof posted, Send → Paid opens",
      "a person by hand is never held, by either door",
    ],
  ],
  [
    "a check reads the record as it stands, and what the run closed with as a claim beside it",
    "packages/api/src/services/focus-sessions/__tests__/grade-ended-run.pglite.test.ts",
    [
      "is graded once, and the agent is told so, with what a fail means",
      "a claim the record contradicts does not pass, and is shown as a claim",
      "two rightly dropped leads pass, so a goal that starts its own runs goes on",
    ],
  ],
  [
    "a graded run is told what holds its close: a failed check, a question owed, never the person's own check",
    "packages/api/src/services/focus-sessions/__tests__/person-check.pglite.test.ts",
    [
      "nothing does once only the person's own check is left",
      "a failed check does, by name",
      "so does a question the person still owes",
    ],
  ],
  [
    "a check reads the documents the run made",
    "packages/api/src/services/focus-sessions/evaluations/judge-material.test.ts",
    [
      "the judge receives the produced document's body and the entity's text",
      "the document an outcome points at reaches the judge, under its slot",
    ],
  ],
  [
    "a template that is sent is what is applied, the second time too",
    "packages/api/src/services/template-apply/template-apply.contract.pglite.test.ts",
    [
      "an update sent before this pod's catalog has it lands, and a third send changes nothing",
      "the preview says what the send will do, not what the catalog holds",
    ],
  ],
];

/** Level 4: a space's Home may be a page its template ships. */
const PAGE_HOME: Proven = [
  [
    "a template's page is stored as an HTML page with its declared reads, and the space opens on it",
    "packages/database/src/utils/template-documents.pglite.test.ts",
    [
      "(7) a page Home: the page is stored as an HTML page with its declared reads, and the space opens on it",
      "(8) the create door refuses a page Home it cannot open, before any write",
    ],
  ],
  [
    "an update opens the space on the page it ships, else its fallback view",
    "packages/api/src/services/template-apply/template-home.pglite.test.ts",
    [
      "the page the space holds becomes its Home, by its id",
      "a page the person deleted is not the Home: its fallback view is",
    ],
  ],
];

/**
 * Level 5: a goal template's counted check takes its window and filter values
 * from the goal's answers, filters, and reads a number field.
 */
const GOAL_CHECK_GRAMMAR: Proven = [
  [
    "a package's goal template may name a param in a filter's value or its window, and one it does not declare is refused",
    "packages/api/src/schemas/goal-template.test.ts",
    [
      "is accepted when it names a declared param, and a literal still is",
      "is refused when the param is not declared",
      "is accepted when it names a declared number param, and a literal still is",
    ],
  ],
  [
    "the goal's start writes the answers into the check's window",
    "packages/api/src/services/tracks/__tests__/tracks.pglite.test.ts",
    [
      "copies the answer as the check's window, and the default when none is given",
      "refuses a window out of range or not whole, and a required one left out, and starts nothing",
    ],
  ],
  [
    "a filtered check counts only what matches, through the list's filter door",
    "packages/api/src/services/tracks/__tests__/goal-check-filters.pglite.test.ts",
    [
      "the start writes the answer into the filter, and the check counts only that practice's logs",
      "a filter on a secret field is refused: unmeasured, never a count",
      "a record the owner may not read still refuses a filtered check: unmeasured, never failed",
    ],
  ],
  [
    "a check reads a number field of the goal's project",
    "packages/api/src/services/tracks/__tests__/goal-number-field.pglite.test.ts",
    ["sums the goal's project across spaces, and says it summed"],
  ],
];

/** Level 6: the person's go answer to a stage-end question moves the run. */
const STAGE_GO_ANSWER: Proven = [
  [
    "a package's stage may say which answer goes on, and one no answer can give is refused",
    "packages/api/src/services/runs/__tests__/stage-end-ask.test.ts",
    ["names a declared option, or the write door refuses it"],
  ],
  [
    "the go answer moves the run through the answer door; any other answer leaves it",
    "packages/api/src/services/runs/__tests__/stage-end-ask.pglite.test.ts",
    ["$said: the run stands on $stage"],
  ],
];

/**
 * Level 7: a goal template's counted check counts over a calendar period in
 * the owner's zone, and over N periods in a row.
 */
const GOAL_CALENDAR: Proven = [
  [
    "a package's goal template may name a choice param in its period or reduce, and one that offers a value the check does not take is refused",
    "packages/api/src/schemas/goal-template.test.ts",
    [
      "is accepted when it names a declared choice param whose options the check takes, and a literal still is",
      "is refused when the param is not declared, not a choice, or offers a value the check does not take",
    ],
  ],
  [
    "a period counts from its first instant in the goal owner's zone; a new one starts at 0, untold, and asks a yes again",
    "packages/api/src/services/tracks/__tests__/goal-calendar-period.pglite.test.ts",
    [
      '"this month" on the 1st reads only this month in the owner\'s zone',
      "a goal met in December is not taken back on 1 January, and nobody is told",
      "a yes given in December is asked again on 1 January; a check with no period keeps its rule",
      "the start writes the person's choice into the check's period",
    ],
  ],
  [
    "N in a row: every ended bucket of the throughput must reach the bar, filtered",
    "packages/api/src/services/tracks/__tests__/goal-calendar-period.pglite.test.ts",
    [
      "3, 3, 2 with min and at least 3 is unmet; the running week and another practice are left out",
    ],
  ],
  [
    "a count of records: each matching record once, in its period",
    "packages/api/src/services/tracks/__tests__/goal-calendar-period.pglite.test.ts",
    ["a post moved from Published to Measured still counts once in its week"],
  ],
];

/** Level 8: a template may give a kind its page, and the page may read a record's members. */
const KIND_PAGE: Proven = [
  [
    "a template's page for its kind is bound by the real apply: set on install, replaced on update, kept once the person picks another",
    "packages/api/src/services/template-apply/template-kind-pages.apply.pglite.test.ts",
    [
      "is set on install, replaced on update, and kept once the person picks another",
    ],
  ],
  [
    "the page cell keeps its presentation and the relations.members read its source names",
    "packages/api/src/services/template-apply/template-kind-pages.apply.pglite.test.ts",
    [
      "the page cell keeps presentation page and the read relations.members its code names",
    ],
  ],
  [
    "a package that declares a page for a kind or a cell it does not ship is refused",
    "packages/api/src/routers/hub-protocol/rest/packages.kind-pages.test.ts",
    [
      "a cell the package does not ship: refused",
      "a kind the package does not declare: refused",
    ],
  ],
  [
    "relations.members is a read this pod answers",
    "packages/api/src/services/surfaces/frame-read-ops.relation-members.test.ts",
    [
      "reads the record's page in the door's space and answers the procedure's own",
    ],
  ],
];

/** What each level above 1 rests on. A level with no proof cannot be declared. */
const PROVEN: Record<number, Proven> = {
  2: NO_EDIT_LOST,
  3: GOAL_IS_WORKED,
  4: PAGE_HOME,
  5: GOAL_CHECK_GRAMMAR,
  6: STAGE_GO_ANSWER,
  7: GOAL_CALENDAR,
  8: KIND_PAGE,
};

const ROOT = resolve(import.meta.dirname, "../../../..");
/** Is a test of that title in `source`, and does it run? */
function runs(file: string, title: string): boolean {
  const source = file.replace(/^\s*\/\/.*$/gm, "");
  // One of these on a group, or an `only` anywhere, can silence any test here.
  if (
    /\bdescribe(\.\w+)*\.(skip|todo|skipIf|runIf)\b/.test(source) ||
    /\b(it|test|describe)(\.\w+)*\.only\b/.test(source)
  )
    return false;
  return [`"${title}"`, `'${title}'`, `\`${title}\``].some((quoted) => {
    const before = source.slice(0, Math.max(0, source.indexOf(quoted)));
    // `it("…"`, or `it.each([…])("…"`.
    if (!/(\bit|\))\(\s*$/.test(before)) return false;
    // The call this title belongs to, however it is spelled: held back by
    // nothing, and not chosen by a condition (`(x ? it.skip : it)("…"`).
    const call = [
      ...before.matchAll(/\b(?:it|test)(?:\.\w+)*(?=\s*[(<`)])/g),
    ].at(-1);
    return (
      !!call &&
      !/\.(skip|todo|skipIf|runIf|fails)\b/.test(call[0]) &&
      before[call.index + call[0].length] !== ")"
    );
  });
}

describe("what other suites prove is still there", () => {
  it("each level up to the one this pod declares says what holds it", () => {
    expect(Object.keys(PROVEN).map(Number)).toEqual(
      Array.from({ length: TEMPLATE_LEVEL - 1 }, (_, i) => i + 2)
    );
  });

  it.each(
    Object.entries(PROVEN).flatMap(([level, proven]) =>
      proven.map(([protection, file, titles]) => ({
        protection: `level ${level}: ${protection}`,
        file,
        titles,
      }))
    )
  )("$protection", ({ file, titles }) => {
    const path = resolve(ROOT, file);
    expect(existsSync(path), file).toBe(true);
    const source = readFileSync(path, "utf8");
    expect(titles.filter((title) => !runs(source, title))).toEqual([]);
  });

  it("a test that is gone, skipped or only quoted does not count", () => {
    expect(runs('it("kept", fn)', "kept")).toBe(true);
    expect(runs('it.each([1])(\n  "kept", fn)', "kept")).toBe(true);
    expect(runs('it("other", fn)', "kept")).toBe(false);
    expect(runs('it.skip("kept", fn)', "kept")).toBe(false);
    expect(runs('it.skip.each([1])("kept", fn)', "kept")).toBe(false);
    expect(runs('it.runIf(x)(\n  "kept", fn)', "kept")).toBe(false);
    expect(runs('it.runIf(x)("other", fn); it("kept", fn)', "kept")).toBe(true);
    expect(runs('it.each<Row>([1])("kept", fn)', "kept")).toBe(true);
    // A test before it that runs says nothing of this one.
    for (const held of [
      "it.skip.each<Row>([1])",
      "test.skip.each([1])",
      "test.runIf(x)",
      "(x ? it : it.skip)",
      "(x ? it.skip : it)",
    ])
      expect(runs(`it("a", fn); ${held}("kept", fn)`, "kept"), held).toBe(
        false
      );
    expect(runs('it.only("other", fn); it("kept", fn)', "kept")).toBe(false);
    expect(runs('describe.skip("d", () => { it("kept", fn) })', "kept")).toBe(
      false
    );
    expect(runs('  // it("kept", fn)', "kept")).toBe(false);
    expect(runs('const said = "kept";', "kept")).toBe(false);
  });
});
