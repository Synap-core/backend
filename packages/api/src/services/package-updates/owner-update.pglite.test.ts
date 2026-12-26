/**
 * THE OWNER OF A SPACE accepts its template's update, without being a pod
 * admin, on a real engine: the door, the plan, the template apply and layer
 * one's reconcile are real; layer two's applier records what it is handed,
 * and the catalog is served from a map.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    catalog: new Map<string, Record<string, unknown>>(),
    /** What layer 2 was handed. */
    layerTwo: [] as Array<Record<string, unknown>>,
    keepsCapabilities: [] as unknown[],
    /** Changes to records the engine says are pending. */
    pending: [] as Array<Record<string, unknown>>,
    ran: [] as string[],
    layerTwoFails: null as string | null,
    /** The account its capabilities wait for. */
    needsAccount: null as string | null,
    /** What the real layer 2 would do on the way. */
    duringLayerTwo: null as null | (() => Promise<void>),
    /** Why the pod would refuse a move, by what is left behind. */
    refusesMove: null as null | ((leave: string[]) => string | null),
    locks: new Map<string, Promise<unknown>>(),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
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
  // The repositories' own event store is bound to a real connection.
  const { EventRepository } =
    actual as unknown as typeof import("@synap/database");
  vi.spyOn(EventRepository.prototype, "append").mockImplementation(
    async (event) => event as never
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    getCatalogSyncStamps: async () => ({}),
    // One at a time per key, as the real lock.
    withAdvisoryLock: async (k1: string, k2: string, fn: () => unknown) => {
      const key = `${k1}:${k2}`;
      const run = (h.locks.get(key) ?? Promise.resolve()).then(fn, fn);
      h.locks.set(
        key,
        run.then(
          () => undefined,
          () => undefined
        )
      );
      return run;
    },
    pendingTemplateDataChanges: async () => h.pending,
    runConsentedDataChanges: async (_sql: unknown, keys: string[]) => {
      h.ran.push(...keys);
      h.pending = [];
      return { hadError: false, results: [] };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) => h.catalog.get(slug) ?? null,
}));
vi.mock("../package-apply-post-workspace.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyPackagePostWorkspace: async (input: {
    body: Record<string, unknown>;
    keepInstalledCapabilities?: boolean;
  }) => {
    h.keepsCapabilities.push(input.keepInstalledCapabilities);
    h.layerTwo.push(input.body);
    await h.duringLayerTwo?.();
    if (h.layerTwoFails) throw new Error(h.layerTwoFails);
    const waits = input.body.capabilities as
      Array<{ templateKey: string }> | undefined;
    return h.needsAccount && waits?.length
      ? {
          capabilities: waits.map((c) => ({
            key: c.templateKey,
            status: "error",
            message: `Needs setup: connect ${h.needsAccount}.`,
            needsSetup: true,
          })),
        }
      : {};
  },
}));
vi.mock("../move-to-space.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../move-to-space.js")>();
  return {
    ...actual,
    moveOutlook: async (input: { leave?: string[] }) =>
      h.refusesMove
        ? { refused: h.refusesMove(input.leave ?? []), warnings: [] }
        : actual.moveOutlook(input as never),
  };
});
vi.mock("../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../playbooks/playbook-activators.js", () => ({
  convergePlaybookActivatorsSafely: async () => undefined,
}));

import {
  DELETED_BY_A_PERSON,
  runWithActingAgent,
  TEMPLATE_RECORD_KINDS,
  templateItemKey,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  applyOwnSpaceUpdate as applySent,
  getOwnSpaceUpdatePlan,
  sayNotNow,
  skipOwnSpaceUpdate,
} from "./owner-update.js";
import { guideWritten } from "../capabilities/guides-left-off.js";
import { answerAdminPart } from "./admin-part.js";
import {
  assertItemChoices,
  dateOldNos,
  ownItems,
  readSpaceTemplateItems,
} from "../template-apply/template-items.js";
import { applyWholeUpdateAsPerson } from "./apply-whole.js";
import { getCatalogChoice, takeCatalogVersion } from "./catalog-choice.js";
import { leaveAsIsAtStart } from "../template-apply/start-left-as-is.js";
import type { Context } from "../../types/context.js";
import { getPackageUpdatePlan, listPackageUpdates } from "./plan.js";
import { syncSpaceUpdateNotices } from "./space-update-notices.js";
import { listSpacePackages } from "./standing.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const ANN = randomUUID();
const BOB = randomUUID();
const EVE = randomUUID();
const MINE = randomUUID();
const THEIRS = randomUUID();
const DEAL = randomUUID();
const STAGE = randomUUID();
const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

/** What only this space reads, and what every space does. */
const IN_THE_SPACE = {
  workspaceName: "Clients",
  workspaceSubtype: "crm",
  profiles: [
    {
      slug: "deal",
      displayName: "Deal",
      properties: [{ slug: "budget", label: "Budget", valueType: "number" }],
    },
    {
      slug: "sponsor",
      displayName: "Sponsor",
      scope: "workspace",
      profileKind: "role",
      entityScope: "workspace",
      properties: [],
    },
  ],
  views: [{ name: "All deals", type: "table", scopeProfileSlug: "deal" }],
};
const FOR_EVERY_SPACE = {
  ...IN_THE_SPACE,
  profiles: [
    {
      ...IN_THE_SPACE.profiles[0]!,
      properties: [
        ...IN_THE_SPACE.profiles[0]!.properties,
        {
          slug: "stage",
          label: "Stage",
          valueType: "string",
          enumValues: ["new", "won"],
        },
      ],
      lifecycle: {
        property: "stage",
        options: [
          { key: "new", label: "New", category: "open" },
          { key: "won", label: "Won", category: "done" },
        ],
      },
    },
    IN_THE_SPACE.profiles[1]!,
    { slug: "invoice", displayName: "Invoice", properties: [] },
  ],
};
const publish = (definition: object, more: object = {}) =>
  h.catalog.set("crm", {
    source: "cache",
    version: "h-2",
    dependencies: [],
    workspaceDefinition: definition,
    packageDefinition: { _meta: { slug: "crm" }, ...definition, ...more },
  });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The one-row rules the real tables have.
  await h.client!.exec(
    `create unique index if not exists one_grant on space_access (object_type, object_id, workspace_id)`
  );
  await h.client!.exec(
    `create unique index if not exists one_link on profile_properties (profile_id, property_def_id)`
  );
}, 180_000);

beforeEach(async () => {
  h.layerTwo.length = 0;
  h.keepsCapabilities.length = 0;
  h.pending = [];
  h.ran.length = 0;
  h.layerTwoFails = null;
  h.needsAccount = null;
  h.refusesMove = null;
  await h.client!.exec(
    `delete from notifications; delete from profile_relations; delete from relation_defs; delete from space_access; delete from views; delete from playbook_automations; delete from automations; delete from playbooks; delete from profile_properties; delete from property_defs; delete from profiles; delete from workspace_members; delete from workspaces; delete from cp_catalog_cache; delete from users;`
  );
  for (const id of [ANN, BOB, EVE])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'P','human')`,
      [id, `${id}@x.test`]
    );
  for (const [id, owner, slug] of [
    [MINE, ANN, "crm"],
    [THEIRS, BOB, "other"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, package_slug, provisioning_proposal_id, settings) values ($1,$2,$3,$4,$4,$5::jsonb)`,
      [
        id,
        `Space of ${slug}`,
        owner,
        slug,
        JSON.stringify({
          packageSlug: slug,
          template: { slug, version: "h-1", state: "active" },
          // What the template gave it: anything else it brings is new here.
          templateGiven: {
            [slug]: {
              given: { "kind:deal": "" },
              unsure: [],
              knows: TEMPLATE_RECORD_KINDS,
            },
          },
        }),
      ]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), MINE, EVE]
  );
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version) values ($1,'template','crm','CRM','h-2')`,
    [CP]
  );
  // A kind every space uses, with its own list of choices.
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints) values ($1,'deal','Deal','system','kind','pod',true,'{}'::jsonb)`,
    [DEAL]
  );
  await q(
    `insert into property_defs (id, slug, value_type, profile_id, constraints, ui_hints) values ($1,'stage','string',$2,'{"enum":["new"]}'::jsonb,'{}'::jsonb)`,
    [STAGE, DEAL]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
    [DEAL, STAGE]
  );
  publish(IN_THE_SPACE);
});

const as = (userId: string) => ({ userId });
const at = { workspaceId: MINE, slug: "crm" };
/** As their page sends it: with a list of ticks goes what it showed. */
const applyOwnSpaceUpdate: typeof applySent = async (ctx, input) => {
  const shownItems =
    input.acceptItems && !input.shownItems
      ? await getOwnSpaceUpdatePlan(ctx, input).then(
          (plan) =>
            plan.spaces!.flatMap((s) => (s.choices ?? []).map((c) => c.id)),
          () => undefined
        )
      : input.shownItems;
  return applySent(ctx, { ...input, ...(shownItems ? { shownItems } : {}) });
};
const accept = (userId = ANN) =>
  applyOwnSpaceUpdate(as(userId), {
    ...at,
    expectedVersion: "h-2",
    acceptItems: [],
  });
/** Every row another space reads. */
const everySpaces = async () => ({
  kinds: await q(
    `select * from profiles where workspace_id is distinct from $1 or entity_scope <> 'workspace' order by slug`,
    [MINE]
  ),
  fields: await q(
    `select * from property_defs where workspace_id is null order by slug`
  ),
  links: await q(
    `select l.* from profile_properties l join property_defs d on d.id = l.property_def_id where d.workspace_id is null`
  ),
  spaces: await q(`select * from workspaces where id <> $1`, [MINE]),
  capabilities: await q(`select id from capabilities`),
  relations: await q(`select * from profile_relations`),
  grants: await q(`select * from space_access`),
});
const mine = async () => ({
  fields: (
    await q<{ slug: string }>(
      `select slug from property_defs where workspace_id = $1 order by slug`,
      [MINE]
    )
  ).map((r) => r.slug),
  kinds: (
    await q<{ slug: string }>(
      `select slug from profiles where workspace_id = $1 order by slug`,
      [MINE]
    )
  ).map((r) => r.slug),
  views: (
    await q<{ name: string }>(
      `select name from views where workspace_id = $1 order by name`,
      [MINE]
    )
  ).map((r) => r.name),
});
const offered = async () =>
  (await listSpacePackages()).find((p) => p.slug === "crm")!.hasUpdate;

/** A kind this template made in Ann's space, and every space reads. */
async function sharedKindChanges() {
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, origin, ui_hints) values ($1,'offer','Offer','shared',$2,'kind','pod',true,'template','{"nameFromPackage":"crm"}'::jsonb)`,
    [randomUUID(), MINE]
  );
  await q(
    `insert into space_access (object_type, object_id, workspace_id) select 'profile', id, $1 from profiles where slug = 'offer'`,
    [MINE]
  );
  // What the template gave this space so far: the field is new to it.
  await q(
    `update workspaces set settings = settings || $2::jsonb where id = $1`,
    [
      MINE,
      JSON.stringify({
        templateGiven: {
          crm: {
            given: { "kind:offer": "", "kind:deal": "" },
            unsure: [],
            knows: TEMPLATE_RECORD_KINDS,
          },
        },
      }),
    ]
  );
  publish({
    ...IN_THE_SPACE,
    profiles: [
      { ...IN_THE_SPACE.profiles[0]!, presentation: { card: "wide" } },
      {
        slug: "offer",
        displayName: "Offer",
        scope: "shared",
        // Made by this template in this space, and read by every other: its
        // words and its new field are not its owner's to change alone.
        description: "What we propose",
        properties: [{ slug: "terms", label: "Terms", valueType: "string" }],
      },
    ],
  });
}

describe("the owner of a space accepts its update", () => {
  it("one that stays in the space: read, applied, and offered no more", async () => {
    const before = await everySpaces();
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(plan.forAdmin).toEqual([]);
    expect(plan.spaces!.map((s) => s.workspaceId)).toEqual([MINE]);
    expect((await accept()).status).toBe("applied");
    expect(await mine()).toEqual({
      fields: ["budget"],
      kinds: ["sponsor"],
      views: ["All deals"],
    });
    expect(await everySpaces()).toEqual(before);
    expect(await offered()).toBe(false);
  });

  it("brings a guide that stays off: their answer says it, with its page when they may turn it on", async () => {
    publish(IN_THE_SPACE, {
      playbooks: [{ name: "Follow up", goalTemplate: "Write back" }],
    });
    const guide = randomUUID();
    await q(
      `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status, metadata) values ($1,'greet members','instruction','workspace',$2,$3,false,'active','{}'::jsonb)`,
      [guide, MINE, ANN]
    );
    h.duringLayerTwo = () =>
      guideWritten(guide, {
        fresh: true,
        from: { slug: "crm", name: "CRM" },
      });
    try {
      const done = await accept();
      expect(done).toMatchObject({
        status: "applied",
        guidesOff: [{ count: 1, guides: [{ id: guide }] }],
      });
      expect(done).not.toHaveProperty("warning");
    } finally {
      h.duringLayerTwo = null;
      await q(`delete from skills where id = $1`, [guide]);
    }
  });

  it("one that reaches further: their part lands, nothing every space reads is written, and the rest is said and stays offered", async () => {
    publish(FOR_EVERY_SPACE, {
      capabilities: [{ templateKey: "gmail" }],
      playbooks: [{ name: "Follow up", goalTemplate: "Write back" }],
    });
    h.pending = [
      {
        opKey: "x",
        description: "Dates become days",
        affected: 3,
        destructive: false,
      },
    ];
    const before = await everySpaces();
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(plan.dataChanges).toBeUndefined();
    expect([...plan.forAdmin!].sort()).toEqual([
      'Capability "Gmail"',
      "Choices of Stage (Deal), a kind other spaces use",
      "Dates become days",
      'Kind "Invoice", which every space can use',
      'Path of "Deal", a kind other spaces use',
    ]);
    const done = await accept();
    expect(done).toMatchObject({ status: "applied" });
    // The page they accepted lists what waits: no second telling of it.
    expect(done).not.toHaveProperty("warning");
    expect(await mine()).toEqual({
      fields: ["budget"],
      kinds: ["sponsor"],
      views: ["All deals"],
    });
    expect(await everySpaces()).toEqual(before);
    expect(h.layerTwo).toHaveLength(1);
    expect(h.layerTwo[0]!.capabilities).toBeUndefined();
    expect(h.layerTwo[0]!.playbooks).toHaveLength(1);
    expect(await offered()).toBe(true);
  });

  it.each([
    [
      "a path",
      {
        lifecycle: {
          property: "stage",
          options: [
            { key: "new", label: "New", category: "open" },
            { key: "won", label: "Won", category: "done" },
          ],
        },
        properties: [{ slug: "stage", label: "Stage", valueType: "string" }],
      },
      {},
      'Path of "Deal", a kind other spaces use',
    ],
    [
      "a new name",
      {},
      {
        profiles: [
          IN_THE_SPACE.profiles[0]!,
          {
            slug: "offer",
            displayName: "Proposal",
            formerNames: ["Offer"],
            scope: "shared",
            properties: [],
          },
        ],
      },
      'Kind "Offer" becomes "Proposal"',
    ],
    [
      "a link every space reads",
      {},
      {
        entityLinks: [
          {
            sourceProfileSlug: "deal",
            targetProfileSlug: "deal",
            type: "follows",
          },
        ],
      },
      'Link from "Deal" to "Deal", which every space reads',
    ],
    [
      "a kind another space shares with others",
      {},
      {
        profiles: [
          IN_THE_SPACE.profiles[0]!,
          {
            slug: "report",
            displayName: "Report",
            scope: "shared",
            properties: [],
          },
        ],
      },
      'Kind "Report", which every space can use',
    ],
  ])(
    "on a kind other spaces use, %s waits for a pod admin",
    async (_what, deal, more, line) => {
      await q(
        `update property_defs set constraints = '{"enum":["new","won"],"enumOptions":[{"key":"new","label":"New","category":"open"},{"key":"won","label":"Won","category":"done"}]}'::jsonb where id = $1`,
        [STAGE]
      );
      await q(
        `insert into relation_defs (id, slug, display_name) values ($1,'follows','Follows')`,
        [randomUUID()]
      );
      await q(
        `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'report','Report','shared',$2,'kind','pod',true,'{}'::jsonb)`,
        [randomUUID(), THEIRS]
      );
      // Made in this space, and shared with every other.
      const offer = randomUUID();
      await q(
        `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'offer','Offer','shared',$2,'kind','pod',true,'{}'::jsonb)`,
        [offer, MINE]
      );
      await q(
        `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
        [offer, MINE]
      );
      publish({
        ...IN_THE_SPACE,
        profiles: [
          { ...IN_THE_SPACE.profiles[0]!, ...deal },
          IN_THE_SPACE.profiles[1]!,
        ],
        ...more,
      });
      const before = await everySpaces();
      expect((await getOwnSpaceUpdatePlan(as(ANN), at)).forAdmin).toEqual([
        line,
      ]);
      await accept();
      expect(await everySpaces()).toEqual(before);
      expect(await offered()).toBe(true);
    }
  );

  it("the look of a shared kind, its new field, and whose name it holds, are left as they are", async () => {
    await sharedKindChanges();
    const before = await everySpaces();
    const { forAdmin } = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(forAdmin).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Field .*Terms.*, on a kind other spaces use$/),
        expect.stringMatching(/^Description of "Offer" .*, a kind other/),
      ])
    );
    await accept();
    expect(await everySpaces()).toEqual(before);
    // No copy of it in this space alone either.
    expect((await mine()).fields).toEqual(["budget"]);
  });

  it("where new ones of a shared kind start is asked of an admin, never of the owner", async () => {
    const [offer, status] = [randomUUID(), randomUUID()];
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'offer','Offer','shared',$2,'kind','pod',true,'{"nameFromPackage":"another"}'::jsonb)`,
      [offer, THEIRS]
    );
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [offer, MINE]
    );
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, constraints) values ($1,'status','string',$2,'{"enum":["draft","active"],"enumOptions":[{"key":"draft","category":"open"},{"key":"active","category":"active"}],"defaultValue":"active"}'::jsonb)`,
      [status, offer]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle, default_value) values ($1,$2,false,null)`,
      [offer, status]
    );
    publish({
      ...IN_THE_SPACE,
      profiles: [
        ...IN_THE_SPACE.profiles,
        {
          slug: "offer",
          displayName: "Offer",
          scope: "shared",
          properties: [
            {
              slug: "status",
              label: "Status",
              valueType: "string",
              enumValues: ["draft", "active"],
            },
          ],
          lifecycle: {
            property: "status",
            initialStatus: "draft",
            options: [
              { key: "draft", category: "open" },
              { key: "active", category: "active" },
            ],
          },
        },
      ],
    });
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    const start = expect.stringMatching(
      /^Starting value of "Status" \(Offer\)/
    );
    expect(plan.forAdmin).toContainEqual(start);
    expect(
      plan.spaces!.flatMap((s) => (s.choices ?? []).map((c) => c.label))
    ).not.toContainEqual(start);
    await accept();
    expect(
      await q(
        `select default_value, is_lifecycle from profile_properties where property_def_id = $1`,
        [status]
      )
    ).toEqual([{ default_value: null, is_lifecycle: false }]);
  });

  it("of every kind of choice, only those known to stay in the space are its owner's", async () => {
    const theirs = randomUUID();
    const own = randomUUID();
    for (const [id, slug, scope, entityScope] of [
      [theirs, "lead", "shared", "pod"],
      [own, "note-card", "workspace", "workspace"],
    ])
      await q(
        `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,$2,$2,$3,$4,'role',$5,true,'{}'::jsonb)`,
        [id, slug, scope, MINE, entityScope]
      );
    const name = (what: string, rowId = randomUUID()) => ({
      id: `name:${what}:${rowId}`,
      what,
      rowId,
      from: "Old",
      to: "New",
      outcome: "offered",
      suggested: true,
    });
    const real = await readSpaceTemplateItems("crm", MINE, ANN);
    const all = {
      ...real.items,
      names: [
        name("space"),
        name("view"),
        name("playbook"),
        name("kind", own),
        name("kind", theirs),
        name("a new sort of name"),
      ],
      removed: [
        { id: "removed:playbook:1", name: "Old review", state: "offer" },
      ],
      left: [
        { id: "item:1", key: "view:Board", why: "removed", label: "Board" },
        { id: "item:2", key: "kind:lead", why: "access", label: "Lead" },
        {
          id: "item:3",
          key: "starts:lead.status",
          why: "maybe-edited",
          label: "Start",
          shared: true,
        },
        { id: "item:4", key: "x:y", why: "a new reason", label: "Later" },
      ],
      // It lets more people in: never the owner's.
      reach: [
        {
          id: "reach:1",
          label: 'Skill "Send" can be used by everyone on the pod',
        },
      ],
    } as unknown as typeof real.items;
    // Each list there is today is decided on, and none is left to a default.
    expect(Object.keys(real.items).sort()).toEqual([
      "doubles",
      "left",
      "moves",
      "names",
      "reach",
      "removed",
      "settled",
      "unread",
    ]);
    const split = await ownItems(all, MINE, ANN);
    expect(split.items.names.map((n) => n.what)).toEqual([
      "space",
      "view",
      "playbook",
      "kind",
    ]);
    expect(split.items.names[3]!.rowId).toBe(own);
    expect(split.items.removed).toHaveLength(1);
    expect(split.items).toMatchObject({ reach: [] });
    expect(split.items.left.map((l) => l.label)).toEqual(["Board"]);
    expect(split.shared.names.map((n) => n.what)).toEqual([
      "kind",
      "a new sort of name",
    ]);
    expect(split.shared.removed).toEqual([]);
    expect(split.forAdmin).toEqual([
      'Kind "Old" becomes "New"',
      'Kind "Old" becomes "New"',
    ]);
    // Touched, or nobody can tell: never in the single yes.
    expect(split.asks.map((a) => a.label)).toEqual([
      "Start",
      "Later",
      'Skill "Send" can be used by everyone on the pod',
    ]);
    // What the owner is not offered, the server refuses from them.
    for (const id of [
      `name:kind:${theirs}`,
      split.shared.names[1]!.id,
      "reach:1",
      "item:2",
      "item:3",
      "item:4",
    ])
      expect(() =>
        assertItemChoices(
          [id],
          [{ workspaceId: MINE, packageSlug: "crm", items: split.items }]
        )
      ).toThrow(/can no longer be made/);
  });

  it("a choice that is an admin's, sent by the owner all the same: refused, and nothing is written", async () => {
    const offer = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'offer','Offer','shared',$2,'kind','pod',true,'{}'::jsonb)`,
      [offer, MINE]
    );
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [offer, MINE]
    );
    publish({
      ...IN_THE_SPACE,
      profiles: [
        ...IN_THE_SPACE.profiles,
        {
          slug: "offer",
          displayName: "Proposal",
          formerNames: ["Offer"],
          scope: "shared",
          properties: [],
        },
      ],
    });
    const { items } = await readSpaceTemplateItems("crm", MINE, ANN);
    const [rename] = items.names.filter((n) => n.rowId === offer);
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(plan.forAdmin).toContain('Kind "Offer" becomes "Proposal"');
    expect(JSON.stringify(plan.spaces)).not.toContain(rename!.id);
    const before = await everySpaces();
    await expect(
      applyOwnSpaceUpdate(as(ANN), {
        ...at,
        expectedVersion: "h-2",
        acceptItems: [rename!.id],
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await everySpaces()).toEqual(before);
    expect((await mine()).fields).toEqual([]);
  });

  it("their notice is settled, even while a part waits for a pod admin", async () => {
    publish(FOR_EVERY_SPACE);
    await syncSpaceUpdateNotices();
    await accept();
    expect(
      await q(`select status from notifications where user_id = $1`, [ANN])
    ).toEqual([{ status: "actioned" }]);
  });

  it.each([
    ["another space's owner", () => as(BOB)],
    ["an editor of this space", () => as(EVE)],
    [
      "an agent of its owner",
      () => ({ ...as(ANN), agentUserId: randomUUID() }),
    ],
  ])("%s is refused, and nothing is written", async (_who, ctx) => {
    const before = [await everySpaces(), await mine()];
    for (const call of [
      () => getOwnSpaceUpdatePlan(ctx(), at),
      () => applyOwnSpaceUpdate(ctx(), { ...at, expectedVersion: "h-2" }),
    ]) {
      const err = await call().catch((e: Error) => e);
      expect((err as Error).message).toContain("Only the owner of this space");
      expect((err as Error).message).not.toContain("Space of crm");
    }
    expect([await everySpaces(), await mine()]).toEqual(before);
  });

  it('"Not now" is the owner\'s alone, and closes their notice', async () => {
    publish(IN_THE_SPACE);
    await syncSpaceUpdateNotices();
    const mine = async () =>
      (
        await q<{ status: string }>(
          `select status from notifications where user_id = $1`,
          [ANN]
        )
      ).map((n) => n.status);
    expect(await mine()).toEqual(["unread"]);
    const said = { slug: "crm", workspaceId: MINE };
    await expect(sayNotNow({ userId: EVE }, said)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // Without the space it is a pod admin's.
    await expect(
      sayNotNow({ userId: ANN }, { slug: "crm" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await mine()).toEqual(["unread"]);
    await sayNotNow({ userId: ANN }, said);
    expect(await mine()).toEqual(["actioned"]);
  });

  it("the pod's list says who may accept when no admin may: the owner, else nobody", async () => {
    publish(IN_THE_SPACE);
    const listed = async () =>
      (await listPackageUpdates({ userId: BOB })).updates.find(
        (u) => u.slug === "crm"
      )!;
    expect((await listed()).waitsFor).toBe("owner");
    await q(
      `delete from workspace_members where user_id = $1 and workspace_id = $2`,
      [ANN, MINE]
    );
    const orphan = await listed();
    expect(orphan.waitsFor).toBe("nobody");
    expect(JSON.stringify(orphan)).not.toContain("Space of crm");
  });

  it("a credential acting as an agent is refused too", async () => {
    await expect(
      runWithActingAgent(randomUUID(), () => accept())
    ).rejects.toThrow("Only the owner of this space");
  });

  it("a template their space does not hold, or a version it no longer is: nothing", async () => {
    await expect(
      getOwnSpaceUpdatePlan(as(ANN), { ...at, slug: "other" })
    ).rejects.toThrow("No update waits");
    await expect(
      applyOwnSpaceUpdate(as(ANN), { ...at, expectedVersion: "h-1" })
    ).rejects.toThrow("The catalog moved");
    expect(await mine()).toEqual({ fields: [], kinds: [], views: [] });
  });
});

describe("a space that may be newer than the catalog: a person chooses the catalog's version", () => {
  const SENT = { version: "h-sent", catalog: "h-2" };
  const state = async () =>
    (
      await q<{ t: { version: string; given?: Record<string, unknown> } }>(
        `select settings->'template' as t from workspaces where id = $1`,
        [MINE]
      )
    )[0]!.t;
  /** What the next start decides, on the state as it is now. */
  const startLeavesIt = async () => {
    const now = await state();
    return leaveAsIsAtStart({
      workspaceId: MINE,
      slug: "crm",
      resolved: { source: "cache", version: "h-2", catalogReached: true },
      recordedVersion: now.version,
      state: now as never,
    });
  };
  const untouched = async () => {
    expect((await state()).given).toEqual({ crm: SENT });
    expect(await startLeavesIt()).toBe(true);
  };
  const by = (userId: string) => ({ userId }) as unknown as Context;
  const choose = (userId: string, more: object = {}) =>
    takeCatalogVersion(by(userId), {
      ...at,
      expectedVersion: "h-2",
      acceptItems: [],
      shownItems: [],
      ...more,
    });
  const makePodAdmin = async (userId: string) => {
    const pod = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
      [pod, userId]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), pod, userId]
    );
  };
  beforeEach(async () => {
    await q(
      `update workspaces set settings = settings || $2::jsonb where id = $1`,
      [
        MINE,
        JSON.stringify({
          packageVersion: SENT.version,
          template: {
            slug: "crm",
            version: SENT.version,
            state: "active",
            given: { crm: SENT },
          },
        }),
      ]
    );
  });

  it("the owner of a private space: reads it, says yes, and the space follows the catalog again", async () => {
    await untouched();
    expect(await offered()).toBe(false);
    const read = await getCatalogChoice(by(ANN), at);
    expect(read.differs).toContain("it may be newer");
    expect(read.spaces!.map((s) => s.workspaceId)).toEqual([MINE]);
    expect((await choose(ANN)).status).toBe("applied");
    expect((await mine()).views).toEqual(["All deals"]);
    expect(await state()).toMatchObject({
      version: "h-2",
      state: "active",
      given: { crm: { version: "h-2" } },
    });
    expect((await state()).given!.crm).not.toHaveProperty("catalog");
    expect(await startLeavesIt()).toBe(false);
    await expect(getCatalogChoice(by(ANN), at)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("nobody else: another space's owner, an editor, a pod admin who is not in it, an agent", async () => {
    await makePodAdmin(BOB);
    for (const who of [BOB, EVE]) {
      await expect(getCatalogChoice(by(who), at)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(choose(who)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(
      runWithActingAgent(randomUUID(), () => choose(ANN))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await mine()).views).toEqual([]);
    await untouched();
  });

  it("refused, or stopped half way: what held the catalog back is still there, and a start leaves the space alone", async () => {
    await expect(choose(ANN, { expectedVersion: "h-1" })).rejects.toMatchObject(
      { code: "CONFLICT" }
    );
    await untouched();
    publish(IN_THE_SPACE, {
      playbooks: [{ name: "Follow up", goalTemplate: "Write back" }],
    });
    h.layerTwoFails = "stopped";
    await choose(ANN).catch(() => undefined);
    // Its views came: it did stop half way, and is not the catalog's yet.
    expect((await mine()).views).toEqual(["All deals"]);
    await untouched();
    h.layerTwoFails = null;
    await choose(ANN);
    expect((await state()).given).toEqual({ crm: { version: "h-2" } });
  });

  it("a pod admin who may write in it: a change to records not agreed to is refused, and nothing is lost", async () => {
    await makePodAdmin(ANN);
    h.pending = [
      {
        opKey: "days",
        description: "Dates become days",
        affected: 3,
        destructive: false,
      },
    ];
    await expect(choose(ANN)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect((await mine()).views).toEqual([]);
    await untouched();
    expect((await choose(ANN, { acceptDataChanges: ["days"] })).status).toBe(
      "applied"
    );
    expect((await state()).given).toEqual({ crm: { version: "h-2" } });
  });

  it("part of it is every space's: the owner's yes brings theirs, and a pod admin is asked for the rest", async () => {
    await makePodAdmin(BOB);
    publish(FOR_EVERY_SPACE);
    expect((await listPackageUpdates({ userId: BOB })).parts).toEqual([]);
    expect((await getCatalogChoice(by(ANN), at)).forAdmin).toContain(
      'Kind "Invoice", which every space can use'
    );
    await choose(ANN);
    expect((await mine()).views).toEqual(["All deals"]);
    expect((await state()).version).toBe(SENT.version);
    // Their part is in: an ordinary update that waits for its other half.
    expect(await offered()).toBe(true);
    const [part] = (await listPackageUpdates({ userId: BOB })).parts;
    expect(
      await answerAdminPart(as(BOB), { id: part!.id, answer: "yes" })
    ).toEqual({ outcome: "added" });
    expect(await state()).toMatchObject({ version: "h-2", state: "active" });
  });
});

/**
 * Changing a kind's look by hand asks for the manage right of the space
 * (`profiles.saveDashboard`). An update does not pass there: it makes no look,
 * and a pod admin who may write in the space takes the rest of it, as its admin
 * or as an editor, and nobody is left half way.
 */
describe("an update whose template has a look for a kind, by a pod admin seated in the space", () => {
  const LOOK = "Sponsors at a glance";
  it.each(["admin", "editor"])(
    "as its %s: the rest lands, and no look is made",
    async (role) => {
      const pod = randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
        [pod, EVE]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
        [randomUUID(), pod, EVE]
      );
      await q(
        `update workspace_members set role = $1 where workspace_id = $2 and user_id = $3`,
        [role, MINE, EVE]
      );
      publish({
        ...IN_THE_SPACE,
        views: [
          ...IN_THE_SPACE.views,
          {
            name: LOOK,
            type: "bento",
            scopeProfileSlug: "sponsor",
            blocks: [],
          },
        ],
      });
      const plan = await getPackageUpdatePlan("crm", { userId: EVE });
      const shown = plan.spaces!.flatMap((s) =>
        (s.choices ?? []).map((c) => c.id)
      );
      const said = await applyWholeUpdateAsPerson(
        EVE,
        (await listSpacePackages()).find((p) => p.slug === "crm")!,
        {
          expectedVersion: "h-2",
          acceptItems: shown,
          shownItems: shown,
        } as never
      );
      expect(said).toMatchObject({ status: "applied" });
      expect(await offered()).toBe(false);
      expect((await mine()).views).toEqual(["All deals"]);
    }
  );
});

describe("an update that also reaches every space is answered in two halves", () => {
  const POD = randomUUID();
  beforeEach(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
      [POD, BOB]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), POD, BOB]
    );
    publish(FOR_EVERY_SPACE, {
      capabilities: [{ templateKey: "gmail" }],
      playbooks: [{ name: "Follow up", goalTemplate: "Write back" }],
    });
    h.pending = [
      {
        opKey: "days",
        description: "Dates become days",
        affected: 3,
        destructive: false,
      },
    ];
  });
  const LINES = [
    'Capability "Gmail"',
    "Choices of Stage (Deal), a kind other spaces use",
    "Dates become days",
    'Kind "Invoice", which every space can use',
    'Path of "Deal", a kind other spaces use',
  ];
  const listed = () => listPackageUpdates({ userId: BOB });
  const part = async () => (await listed()).parts[0]!;
  const answer = async (say: "yes" | "no", id?: string) =>
    answerAdminPart(as(BOB), { id: id ?? (await part()).id, answer: say });
  const invoice = async () =>
    (await q(`select id from profiles where slug = 'invoice'`)).length;
  const toldTo = async (userId: string) =>
    (
      await q<{ title: string }>(
        `select title from notifications where user_id = $1 and status = 'unread'`,
        [userId]
      )
    ).map((n) => n.title);

  it("an admin sees what every space would use, and neither the space nor its name", async () => {
    const { parts } = await listed();
    expect(parts).toHaveLength(1);
    expect([...parts[0]!.lines].sort()).toEqual(LINES);
    const said = JSON.stringify(parts);
    for (const hidden of ["Space of crm", MINE, ANN, '"crm"'])
      expect(said).not.toContain(hidden);
  });

  it("the owner first: the admin is told, and their yes adds the rest without entering the space", async () => {
    await syncSpaceUpdateNotices();
    await accept();
    expect(await offered()).toBe(true);
    expect(await toldTo(ANN)).toEqual([]);
    expect(await toldTo(BOB)).toEqual([
      "Parts for the whole pod wait, from a private space",
    ]);
    const list = await listed();
    // The owner answered: only the pod's part is left to list.
    expect(list.updates.map((u) => u.slug)).not.toContain("crm");
    expect((await getOwnSpaceUpdatePlan(as(ANN), at)).answered).toEqual({
      owner: "yes",
    });
    expect(await answer("yes")).toEqual({ outcome: "added" });
    expect(await invoice()).toBe(1);
    expect(h.ran).toEqual(["days"]);
    expect(h.layerTwo.at(-1)!.capabilities).toHaveLength(1);
    // An update of a space: one installed at another version is not rewritten.
    expect(h.keepsCapabilities.at(-1)).toBe(true);
    expect(await offered()).toBe(false);
    expect(await toldTo(BOB)).toEqual([]);
    expect(
      await q(
        `select user_id from workspace_members where workspace_id = $1 and user_id = $2`,
        [MINE, BOB]
      )
    ).toEqual([]);
  });

  it("a shared kind's new field and words: the admin's yes writes them once, on the kind", async () => {
    await sharedKindChanges();
    const kind = async () => ({
      terms: await q(
        `select workspace_id from property_defs where slug = 'terms'`
      ),
      words: await q(
        `select ui_hints->>'description' as said from profiles where slug = 'offer'`
      ),
    });
    await accept();
    expect(await kind()).toEqual({ terms: [], words: [{ said: null }] });
    expect(await answer("yes")).toEqual({ outcome: "added" });
    expect(await kind()).toEqual({
      terms: [{ workspace_id: null }],
      words: [{ said: "What we propose" }],
    });
  });

  it("the admin first: nothing is written until the owner's yes, which brings both", async () => {
    const before = await everySpaces();
    expect(await answer("yes")).toEqual({ outcome: "agreed" });
    expect(await everySpaces()).toEqual(before);
    expect((await listed()).parts).toEqual([]);
    expect((await getOwnSpaceUpdatePlan(as(ANN), at)).answered).toEqual({
      admin: "yes",
    });
    await accept();
    expect(await invoice()).toBe(1);
    expect(h.ran).toEqual(["days"]);
    expect((await mine()).fields).toEqual(["budget"]);
    expect(await offered()).toBe(false);
  });

  it.each(["the owner first", "the admin first"])(
    "an admin's no, %s: the version lands and nothing every space reads is written",
    async (order) => {
      const before = await everySpaces();
      if (order === "the owner first") await accept();
      expect(await answer("no")).toEqual({ outcome: "left-out" });
      if (order === "the admin first") await accept();
      expect({ ...(await everySpaces()), spaces: null }).toEqual({
        ...before,
        spaces: null,
      });
      expect(h.ran).toEqual([]);
      expect((await mine()).fields).toEqual(["budget"]);
      expect(await offered()).toBe(false);
    }
  );

  it("the owner's no: the version is recorded, nothing is written, and no admin is asked", async () => {
    const before = await everySpaces();
    await expect(
      skipOwnSpaceUpdate(as(EVE), { ...at, expectedVersion: "h-2" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await skipOwnSpaceUpdate(as(ANN), { ...at, expectedVersion: "h-2" });
    expect(await offered()).toBe(false);
    expect((await mine()).fields).toEqual([]);
    expect(await everySpaces()).toEqual(before);
    expect((await listed()).parts).toEqual([]);
  });

  it("two admins at once: one lands, the other is told it is done", async () => {
    await accept();
    const { id } = await part();
    const both = await Promise.all([answer("yes", id), answer("yes", id)]);
    expect(both.map((r) => r.outcome).sort()).toEqual(["added", "already"]);
    expect(h.ran).toEqual(["days"]);
    // And later still.
    expect(await answer("no", id)).toEqual({ outcome: "already" });
  });

  it("two admins before the owner: the second is told the other part still waits", async () => {
    const { id } = await part();
    const both = await Promise.all([answer("yes", id), answer("yes", id)]);
    expect(both.map((r) => r.outcome).sort()).toEqual([
      "agreed",
      "already-waits",
    ]);
  });

  it("two owners at once: one lands, the other is told what still waits", async () => {
    await q(
      `update workspace_members set role = 'owner' where workspace_id = $1`,
      [MINE]
    );
    const both = await Promise.all([accept(ANN), accept(EVE)]);
    expect(both.map((r) => ("warning" in r ? r.warning : null)).sort()).toEqual(
      ["Your part is already accepted; the other part still waits.", null]
    );
    expect(h.layerTwo).toHaveLength(1);
  });

  it("an answer covers only what was shown, and only a person gives it", async () => {
    const { id } = await part();
    await expect(
      answerAdminPart(
        { ...as(BOB), agentUserId: randomUUID() },
        { id, answer: "yes" }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await answer("yes", id);
    publish(
      {
        ...FOR_EVERY_SPACE,
        profiles: [
          ...FOR_EVERY_SPACE.profiles,
          { slug: "receipt", displayName: "Receipt", properties: [] },
        ],
      },
      { capabilities: [{ templateKey: "gmail" }] }
    );
    // More than they agreed to: asked again, and the old id answers nothing.
    expect((await part()).lines).toContain(
      'Kind "Receipt", which every space can use'
    );
    await accept();
    expect(await invoice()).toBe(0);
    expect(await offered()).toBe(true);
  });

  it("nothing is left for an admin, it arrived another way: the owner's yes is finished", async () => {
    // Only a kind is left to them.
    h.pending = [];
    publish({
      ...IN_THE_SPACE,
      profiles: [
        ...IN_THE_SPACE.profiles,
        { slug: "invoice", displayName: "Invoice", properties: [] },
      ],
    });
    await accept();
    expect(await offered()).toBe(true);
    expect((await listed()).parts).toHaveLength(1);
    const kind = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, ui_hints) values ($1,'invoice','Invoice','system','kind','pod',true,'{}'::jsonb)`,
      [kind]
    );
    expect((await listed()).parts).toEqual([]);
    expect(await offered()).toBe(true);
    await syncSpaceUpdateNotices();
    expect(await offered()).toBe(false);
    expect(await toldTo(BOB)).toEqual([]);
  });

  it("a yes that does not finish: the admin reads nothing of the space, its owner is asked again with why", async () => {
    await syncSpaceUpdateNotices();
    await accept();
    h.layerTwoFails = 'the view "Secret plans" was refused';
    const said = await answer("yes");
    expect(said).toEqual({
      outcome: "unfinished",
      warning: "The rest of this update waits in a space you cannot see.",
    });
    expect((await listed()).parts).toEqual([]);
    expect(await toldTo(ANN)).toEqual(['"Space of crm" has an update waiting']);
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(plan.answered).toEqual({ admin: "yes" });
    expect(plan.unfinished).toContain("Secret plans");
    h.layerTwoFails = null;
    await accept();
    expect(await offered()).toBe(false);
  });

  describe("all of it lands but what waits for the owner's account", () => {
    const WAITS = ['"Space of crm" waits for your setup'];
    const waitsFor = async () =>
      (await listSpacePackages()).find((p) => p.slug === "crm")!.setupIn?.[0]
        ?.needs;
    beforeEach(async () => {
      h.needsAccount = "google";
      await syncSpaceUpdateNotices();
    });

    it("both said yes: its owner is told what it waits for, and no admin is", async () => {
      expect(await toldTo(ANN)).toEqual([
        '"Space of crm" has an update waiting',
      ]);
      await accept();
      expect(await toldTo(ANN)).toEqual([]);
      expect((await answer("yes")).outcome).toBe("unfinished");
      expect(await offered()).toBe(false);
      expect(await waitsFor()).toEqual(["Google"]);
      expect(await toldTo(ANN)).toEqual(WAITS);
      expect(await toldTo(BOB)).toEqual([]);
      const list = await listed();
      expect(list.parts).toEqual([]);
      expect(JSON.stringify(list)).not.toContain("Space of crm");
      const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
      expect(plan.waitsForSetup).toEqual(["Google"]);
      expect(plan.unfinished).toBeUndefined();

      // Too early: still theirs, and still said.
      await accept();
      expect(await waitsFor()).toEqual(["Google"]);
      expect(await toldTo(ANN)).toEqual(WAITS);

      h.needsAccount = null;
      await accept();
      expect(await waitsFor()).toBeUndefined();
      expect(await toldTo(ANN)).toEqual([]);
    });

    it("no admin was asked before: they are once its owner says it is there, and their yes finishes it", async () => {
      await q(
        `update workspaces set settings = jsonb_set(settings, '{template}', $2::jsonb) where id = $1`,
        [
          MINE,
          JSON.stringify({
            slug: "crm",
            version: null,
            pendingVersion: "h-2",
            state: "partial",
            needsSetup: ["capabilities:gmail: Needs setup: connect google."],
            at: "2026-12-20T00:00:00.000Z",
          }),
        ]
      );
      await syncSpaceUpdateNotices();
      expect(await toldTo(ANN)).toEqual(WAITS);
      expect((await listed()).parts).toEqual([]);
      expect(await toldTo(BOB)).toEqual([]);

      h.needsAccount = null;
      await accept();
      expect((await listed()).parts).toHaveLength(1);
      expect(await toldTo(BOB)).toEqual([
        "Parts for the whole pod wait, from a private space",
      ]);
      expect(await answer("yes")).toEqual({ outcome: "added" });
      expect(await waitsFor()).toBeUndefined();
      expect([await toldTo(ANN), await toldTo(BOB)]).toEqual([[], []]);
    });
  });
});

describe("in the admin's half, what somebody of the space touched has its own box", () => {
  const POD = randomUUID();
  const OFFER = randomUUID();
  const STATUS = randomUUID();
  const SEED = { profileSlug: "deal", title: "First deal" };
  type Says = {
    label?: string;
    terms?: string;
    must?: boolean;
    seed?: string;
    lead?: boolean;
    audience?: boolean;
    /** Its capability lets this skill be used in every space. */
    opens?: boolean;
    about: string;
  };
  const release = async (version: string, says: Says) => {
    const definition = {
      ...IN_THE_SPACE,
      profiles: [
        IN_THE_SPACE.profiles[0]!,
        {
          slug: "offer",
          displayName: "Offer",
          scope: "shared",
          // Nobody touched it: every yes takes it.
          description: says.about,
          properties: [
            {
              slug: "status",
              label: "Status",
              valueType: "string",
              enumOptions: [{ key: "draft", label: says.label ?? "Draft" }],
              enumValues: ["draft"],
            },
            ...(says.terms
              ? [
                  {
                    slug: "terms",
                    label: says.terms,
                    valueType: "string",
                    required: says.must ?? false,
                  },
                ]
              : []),
          ],
        },
        ...(says.audience
          ? [
              {
                slug: "audience",
                displayName: "Audience",
                scope: "shared",
                properties: [],
              },
            ]
          : []),
        ...(says.lead
          ? [
              {
                slug: "lead",
                displayName: "Lead",
                scope: "shared",
                properties: [],
              },
            ]
          : []),
      ],
      ...(says.seed
        ? { suggestedEntities: [{ ...SEED, properties: { note: says.seed } }] }
        : {}),
    };
    h.catalog.set("crm", {
      source: "cache",
      version,
      dependencies: [],
      workspaceDefinition: definition,
      packageDefinition: {
        _meta: { slug: "crm" },
        ...definition,
        ...(says.opens
          ? {
              capabilities: [
                {
                  templateKey: "mail",
                  definition: {
                    key: "mail",
                    skills: [{ name: "send_mail", scope: "pod" }],
                  },
                },
              ],
            }
          : {}),
      },
    });
    await q(`update cp_catalog_cache set version = $1 where slug = 'crm'`, [
      version,
    ]);
  };
  const setRecord = (given: Record<string, string>, unsure: string[] = []) =>
    q(`update workspaces set settings = settings || $2::jsonb where id = $1`, [
      MINE,
      JSON.stringify({
        templateGiven: {
          crm: {
            given: {
              "kind:deal": "",
              "kind:offer": "",
              [templateItemKey.field("offer", "status")]: "",
              [templateItemKey.state("offer", "status", "draft")]: "Draft",
              ...given,
            },
            unsure,
            knows: TEMPLATE_RECORD_KINDS,
          },
        },
      }),
    ]);
  /** The template is an extension of the space: only those bring records. */
  const asExtension = () =>
    q(
      `update workspaces set package_slug = 'base', settings = settings || $2::jsonb where id = $1`,
      [
        MINE,
        JSON.stringify({
          packageSlug: "base",
          template: {
            slug: "base",
            version: "b-1",
            state: "active",
            packs: [{ slug: "crm", version: "h-1" }],
          },
        }),
      ]
    );

  beforeEach(async () => {
    await q(`delete from entities`);
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
      [POD, BOB]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), POD, BOB]
    );
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, origin, ui_hints) values ($1,'offer','Offer','shared',$2,'kind','pod',true,'template','{"nameFromPackage":"crm"}'::jsonb)`,
      [OFFER, MINE]
    );
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [OFFER, MINE]
    );
    await q(
      `insert into property_defs (id, slug, value_type, profile_id, constraints, ui_hints) values ($1,'status','string',$2,'{"enum":["draft"],"enumOptions":[{"key":"draft","label":"Draft"}]}'::jsonb,'{"label":"Status"}'::jsonb)`,
      [STATUS, OFFER]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
      [OFFER, STATUS]
    );
  });

  /** A type of another space, which this one may not use now. */
  const lead = async () => {
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'lead','Lead','shared',$2,'kind','pod',true,'{}'::jsonb)`,
      [randomUUID(), THEIRS]
    );
  };
  const usesLead = async () =>
    (
      await q<{ slug: string }>(
        `select p.slug from space_access a join profiles p on p.id = a.object_id where p.slug = 'lead' and a.workspace_id = $1`,
        [MINE]
      )
    ).map((x) => x.slug);
  const TOUCHED = {
    "a shared type the space gave up": {
      says: { lead: true },
      later: null,
      label: '"Lead" can be used in one more space',
      note: "Given up in a space you cannot see",
      reaches: false,
      touch: async () => {
        await lead();
        await setRecord({ [templateItemKey.kind("lead")]: "" });
      },
      here: usesLead,
      left: [],
      taken: ["lead"],
    },
    "a shared type, new or given up": {
      says: { lead: true },
      later: null,
      label: '"Lead" can be used in one more space',
      note: "New, or given up in a space you cannot see",
      reaches: false,
      touch: async () => {
        await lead();
        await setRecord({}, [templateItemKey.kind("lead")]);
      },
      here: usesLead,
      left: [],
      taken: ["lead"],
    },
    "an edited label": {
      says: { label: "Sketch" },
      later: { label: "Outline" },
      label: 'State "Sketch" (Offer)',
      note: "Changed in a space you cannot see",
      reaches: true,
      touch: async () => {
        await setRecord({});
        await q(
          `update property_defs set constraints = '{"enum":["draft"],"enumOptions":[{"key":"draft","label":"Private words"}]}'::jsonb where id = $1`,
          [STATUS]
        );
      },
      here: async () =>
        (
          await q<{ l: string }>(
            `select constraints #>> '{enumOptions,0,label}' as l from property_defs where id = $1`,
            [STATUS]
          )
        ).map((x) => x.l),
      left: ["Private words"],
      taken: ["Sketch"],
    },
    "a removed field": {
      says: { terms: "Terms" },
      // The same words, another field.
      later: { terms: "Terms", must: true },
      label: 'Field "Terms" (Offer)',
      note: "Removed in a space you cannot see",
      reaches: true,
      touch: () => setRecord({ [templateItemKey.field("offer", "terms")]: "" }),
      here: async () =>
        (
          await q<{ slug: string }>(
            `select slug from property_defs where slug = 'terms'`
          )
        ).map((x) => x.slug),
      left: [],
      taken: ["terms"],
    },
  } as const;
  const part = async () => (await listPackageUpdates({ userId: BOB })).parts[0];
  /** By default every box was on their page. */
  const say = async (
    acceptItems: string[],
    answer: "yes" | "no" = "yes",
    shownItems?: string[] | null
  ) => {
    const waits = (await part())!;
    const shown = shownItems ?? (waits.choices ?? []).map((c) => c.id);
    return answerAdminPart(as(BOB), {
      id: waits.id,
      answer,
      acceptItems,
      ...(shownItems === null ? {} : { shownItems: shown }),
    });
  };
  /** The boxes still asked, and those folded as refused before. */
  const boxes = async () => {
    const all = (await part())?.choices ?? [];
    return {
      asked: all.filter((c) => !c.saidNo),
      folded: all.filter((c) => c.saidNo),
    };
  };
  const own = (expectedVersion: string) =>
    applyOwnSpaceUpdate(as(ANN), { ...at, expectedVersion, acceptItems: [] });
  const about = async () =>
    (
      await q<{ said: string }>(
        `select ui_hints->>'description' as said from profiles where id = $1`,
        [OFFER]
      )
    )[0]!.said;

  describe.each(Object.entries(TOUCHED))("%s", (_name, t) => {
    beforeEach(async () => {
      await t.touch();
      await release("h-2", { ...t.says, about: "One" });
    });

    it("is a box with its reason, and never one of the lines", async () => {
      const shown = (await part())!;
      expect(shown.choices).toEqual([
        {
          id: expect.any(String),
          label: t.label,
          note: t.note,
          suggested: false,
          ...(t.reaches ? { reachesOthers: true } : {}),
        },
      ]);
      expect(shown.lines).not.toContain(t.label);
      expect(shown.lines).toHaveLength(1);
      const sent = JSON.stringify(shown);
      for (const hidden of ["Private words", "Space of crm", MINE, ANN])
        expect(sent).not.toContain(hidden);
      // Its owner reads that it waits too.
      expect(
        (await getOwnSpaceUpdatePlan(as(ANN), at)).forAdmin
      ).toContainEqual(t.label);
    });

    it.each(["the owner first", "the admin first"])(
      "the single yes leaves it and takes the rest; it is asked again only once the template changes it (%s)",
      async (order) => {
        const both = async (version: string) => {
          if (order === "the owner first") await own(version);
          const r = await say([]);
          if (order === "the admin first") await own(version);
          return r;
        };
        expect((await both("h-2")).outcome).toMatch(/^(added|agreed)$/);
        expect(await t.here()).toEqual(t.left);
        expect(await about()).toBe("One");
        expect(await offered()).toBe(false);

        await release("h-3", { ...t.says, about: "Two" });
        const next = (await part())!;
        expect(next.lines).toHaveLength(1);
        expect(await boxes()).toMatchObject({
          asked: [],
          folded: [{ label: t.label, suggested: false, saidNo: true }],
        });
        await both("h-3");
        expect(await t.here()).toEqual(t.left);
        expect(await about()).toBe("Two");
        expect(await offered()).toBe(false);

        // Nothing but what they left: the admin is not asked at all.
        await release("h-4", { ...t.says, about: "Two" });
        expect(await part()).toBeUndefined();
        await own("h-4");
        expect(await t.here()).toEqual(t.left);
        expect(await offered()).toBe(false);

        if (!t.later) return;
        await release("h-5", { ...t.later, about: "Two" });
        expect(await boxes()).toMatchObject({
          asked: [{ label: expect.any(String) }],
          folded: [],
        });
      }
    );

    it("left once, they change their mind: ticked in the fold, it is written", async () => {
      await own("h-2");
      await say([]);
      await release("h-3", { ...t.says, about: "Two" });
      await own("h-3");
      const [folded] = (await boxes()).folded;
      expect(await say([folded!.id])).toEqual({ outcome: "added" });
      expect(await t.here()).toEqual(t.taken);
      expect(await offered()).toBe(false);
    });

    it("folded and not opened, it holds nothing and stays refused", async () => {
      await own("h-2");
      await say([]);
      await release("h-3", { ...t.says, about: "Two" });
      await own("h-3");
      expect(await say([], "yes", [])).toEqual({ outcome: "added" });
      expect(await t.here()).toEqual(t.left);
      await release("h-4", { ...t.says, about: "Three" });
      expect((await boxes()).folded).toHaveLength(1);
    });

    it.each(["the owner first", "the admin first"])(
      "ticked, it is written once (%s)",
      async (order) => {
        if (order === "the owner first") await own("h-2");
        const [box] = (await part())!.choices!;
        await say([box!.id]);
        if (order === "the admin first") {
          expect(await t.here()).toEqual(t.left);
          await own("h-2");
        }
        expect(await t.here()).toEqual(t.taken);
        expect(await offered()).toBe(false);
        await release("h-3", { ...t.says, about: "Two" });
        expect(await part()).not.toHaveProperty("choices");
        await own("h-3");
        await say([]);
        expect(await t.here()).toEqual(t.taken);
      }
    );

    it("a no leaves it, and is remembered", async () => {
      await own("h-2");
      expect(await say([], "no")).toEqual({ outcome: "left-out" });
      expect(await t.here()).toEqual(t.left);
      expect(await offered()).toBe(false);
      await release("h-3", { ...t.says, about: "Two" });
      expect(await boxes()).toMatchObject({
        asked: [],
        folded: [{ label: t.label }],
      });
    });
  });

  it("a shared type the space never had is a line: the single yes takes it", async () => {
    await lead();
    await setRecord({});
    await release("h-2", { lead: true, about: "One" });
    const waits = (await part())!;
    expect(waits.lines).toContain('Kind "Lead", which every space can use');
    expect(waits).not.toHaveProperty("choices");
    await own("h-2");
    await say([]);
    expect(await usesLead()).toEqual(["lead"]);
  });

  it("who is owner and admin reads on each line of the whole space what a yes changes elsewhere", async () => {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [randomUUID(), POD, ANN]
    );
    await TOUCHED["an edited label"].touch();
    await lead();
    await setRecord({
      [templateItemKey.field("offer", "terms")]: "",
      [templateItemKey.field("deal", "budget")]: "",
      [templateItemKey.kind("lead")]: "",
    });
    await release("h-2", {
      label: "Sketch",
      terms: "Terms",
      lead: true,
      about: "One",
    });
    const { spaces } = await getPackageUpdatePlan("crm", { userId: ANN });
    const read = spaces!
      .find((s) => s.workspaceId === MINE)!
      .choices!.map((c) => [c.label, c.note, c.reachesOthers ?? false]);
    expect(read.sort()).toEqual([
      [
        '"Lead" can be used in this space',
        "Given up here: tick it to use it again",
        false,
      ],
      // Theirs alone, though the type is every space's.
      [
        'Field "Budget" (Deal)',
        "Removed here: tick it to bring it back",
        false,
      ],
      ['Field "Terms" (Offer)', "Removed here: tick it to bring it back", true],
      [
        'State "Private words" (Offer) becomes "Sketch"',
        "You changed it: tick it to replace yours with the template's",
        true,
      ],
    ]);
  });

  describe("a skill the template opens to every space", () => {
    const LABEL =
      'Skill "send_mail" can be used in every space, and its capability\'s tools with it';
    /** A capability with one skill and one tool, in `home`; null = the pod's. */
    const mail = async (
      home: string | null,
      whose: { scope: string; userId: string } = {
        scope: "workspace",
        userId: ANN,
      }
    ) => {
      const [cap, skill, tool] = [randomUUID(), randomUUID(), randomUUID()];
      await h.client!.exec(
        `delete from links; delete from skills; delete from tools`
      );
      await q(
        `insert into capabilities (id, name, workspace_id, created_by, template_key, metadata) values ($1,'Mail',$2,$3,'mail','{"templateKey":"mail"}'::jsonb)`,
        [cap, home, ANN]
      );
      await q(
        `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status, provider_spec, metadata) values ($1,'send_mail','declarative',$4,$2,$3,true,'active','{}'::jsonb,'{}'::jsonb)`,
        [skill, home, whose.userId, whose.scope]
      );
      await q(
        `insert into tools (id, name, kind, executor, workspace_id, created_by, approved, config) values ($1,'mail','external','is-agent',$2,$3,true,'{}'::jsonb)`,
        [tool, home, ANN]
      );
      for (const [type, id] of [
        ["skill", skill],
        ["tool", tool],
      ])
        await q(
          `insert into links (id, from_type, from_id, link_type, to_type, to_id) values (gen_random_uuid(),$1,$2,'member_of','capability',$3)`,
          [type, id, cap]
        );
      await setRecord({});
      await release("h-2", { opens: true, about: "One" });
      return { cap, skill, id: `reach:${skill}:scope:pod` };
    };
    beforeEach(async () => {
      await q(`delete from capabilities`);
    });
    const reach = async () =>
      (
        await q<{ scope: string; workspace_id: string | null }>(
          `select scope, workspace_id from skills`
        )
      ).map((x) => [x.scope, x.workspace_id]);
    const HOME = [["workspace", MINE]];
    const owners = async () =>
      (await getOwnSpaceUpdatePlan(as(ANN), at)).spaces!.flatMap(
        (s) => s.choices ?? []
      );
    const answers = (acceptItems: string[], expectedVersion = "h-2") =>
      applyOwnSpaceUpdate(as(ANN), { ...at, expectedVersion, acceptItems });

    it("of the space: its owner's own box, unticked, that says what goes with it", async () => {
      const { id } = await mail(MINE);
      expect(await owners()).toEqual([
        {
          id,
          label: LABEL,
          note: "Every space on this pod can then use it, with its tools and connection. You can undo this on the skill's page, unless its capability gets new parts or another space builds on it first.",
          suggested: false,
        },
      ]);
      // Not a word of it to an admin, nor among what waits for one.
      expect(JSON.stringify(await part())).not.toMatch(
        /send_mail|every space, /
      );
      expect(
        (await getOwnSpaceUpdatePlan(as(ANN), at)).forAdmin
      ).not.toContainEqual(LABEL);
    });

    it("only the owner's own tick opens it", async () => {
      const { id } = await mail(MINE);
      await answers([]);
      await say([]);
      expect(await reach()).toEqual(HOME);
      expect(await offered()).toBe(false);
      await release("h-3", { opens: true, about: "Two" });
      expect(await owners()).toMatchObject([{ id, saidNo: true }]);
      await answers([id], "h-3");
      expect(await reach()).toEqual([["pod", null]]);
    });

    it("an admin's yes, or its id slipped into their answer, opens nothing", async () => {
      const { id, skill } = await mail(MINE);
      const print = createHash("sha256")
        .update(JSON.stringify([MINE, id, LABEL]))
        .digest("hex")
        .slice(0, 32);
      for (const forged of [id, skill, print])
        for (const shown of [[], [forged]])
          await expect(say([forged], "yes", shown)).rejects.toMatchObject({
            code: "CONFLICT",
          });
      // And as if the owner sent it: they are not that.
      await expect(
        applyOwnSpaceUpdate(as(BOB), {
          ...at,
          expectedVersion: "h-2",
          acceptItems: [id],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await say([]);
      await answers([]);
      expect(await reach()).toEqual(HOME);
    });

    it("an answer kept with such an id opens nothing when the owner accepts", async () => {
      const { id } = await mail(MINE);
      await say([]);
      await q(
        `update workspaces set settings = jsonb_set(jsonb_set(settings, '{updateParts,crm,admin,ticked}', $2::jsonb), '{updateParts,crm,admin,choices}', $2::jsonb) where id = $1`,
        [MINE, JSON.stringify([id])]
      );
      await answers([]);
      expect(await reach()).toEqual(HOME);
    });

    it("what cannot be opened is refused before the update writes anything", async () => {
      const { id } = await mail(MINE);
      // Every space has another tool of that name: theirs to rename first.
      await q(
        `insert into tools (id, name, kind, executor, created_by, approved, config) values ($1,'mail','external','is-agent',$2,true,'{}'::jsonb)`,
        [randomUUID(), ANN]
      );
      // Another tick beside it, that would be written first.
      await setRecord({}, [templateItemKey.field("deal", "budget")]);
      const field = (await owners()).find(
        (c) => c.label === 'Field "Budget" (Deal)'
      )!;
      const before = await q(`select settings from workspaces where id = $1`, [
        MINE,
      ]);
      await expect(answers([id, field.id])).rejects.toThrow(/can't be opened/);
      expect(await reach()).toEqual(HOME);
      expect((await mine()).fields).toEqual([]);
      expect(
        await q(`select settings from workspaces where id = $1`, [MINE])
      ).toEqual(before);
    });

    it("a person's own: that person's box alone, and nobody's when they are not the owner", async () => {
      const eves = await mail(MINE, { scope: "user", userId: EVE });
      expect(await owners()).toEqual([]);
      expect(await part()).not.toHaveProperty("choices");
      await expect(answers([eves.id])).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(await reach()).toEqual([["user", MINE]]);
      await q(`delete from capabilities`);
      const anns = await mail(MINE, { scope: "user", userId: ANN });
      expect(await owners()).toMatchObject([{ id: anns.id }]);
      expect(await part()).not.toHaveProperty("choices");
      await answers([anns.id]);
      expect(await reach()).toEqual([["pod", null]]);
    });

    it("of the whole pod: an admin's box, never the owner's", async () => {
      const { id } = await mail(null);
      expect(await owners()).toEqual([]);
      await expect(answers([id])).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      const [box] = (await part())!.choices!;
      expect(box).toMatchObject({ label: LABEL, suggested: false });
      await answers([]);
      expect(await reach()).toEqual([["workspace", null]]);
      await say([box!.id]);
      expect(await reach()).toEqual([["pod", null]]);
    });
  });

  describe("a shared type a person deleted on this pod", () => {
    const NOTE =
      "Removed on this pod. A yes brings it back, also in the spaces that used it";
    /** Ann's type. Used by `space`, whose people could see it. */
    const audience = async (space: string) => {
      const id = randomUUID();
      await q(
        `insert into profiles (id, slug, display_name, scope, user_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'audience','Audience','shared',$2,'kind','pod',false,$3::jsonb)`,
        [id, ANN, JSON.stringify({ retired: { reason: DELETED_BY_A_PERSON } })]
      );
      await q(
        `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
        [id, space]
      );
      await setRecord({}, [templateItemKey.kind("audience")]);
      await release("h-2", { audience: true, about: "One" });
    };
    const active = async () =>
      (
        await q<{ is_active: boolean }>(
          `select is_active from profiles where slug = 'audience'`
        )
      ).map((p) => p.is_active);

    it("is the admin's question; ticked, it is back once", async () => {
      await audience(THEIRS);
      const shown = (await part())!;
      expect(shown.choices).toEqual([
        {
          id: expect.any(String),
          label: 'Type "Audience"',
          note: NOTE,
          suggested: false,
        },
      ]);
      // Never among the owner's own boxes.
      expect(
        (await getOwnSpaceUpdatePlan(as(ANN), at)).spaces!.flatMap(
          (s) => s.choices ?? []
        )
      ).toEqual([]);
      await own("h-2");
      expect(await active()).toEqual([false]);
      await say([shown.choices![0]!.id]);
      expect(await active()).toEqual([true]);
    });

    it("an admin who could never see it reads nothing of it, and it holds nothing", async () => {
      await audience(MINE);
      const shown = (await part())!;
      expect(shown).not.toHaveProperty("choices");
      expect(JSON.stringify(shown)).not.toMatch(/audience|removed/i);
      await own("h-2");
      expect(await say([])).toEqual({ outcome: "added" });
      expect(await offered()).toBe(false);
      expect(await active()).toEqual([false]);
      // Nothing else is new: they are not asked, nor told that anything waits.
      await release("h-3", { audience: true, about: "One" });
      expect(await part()).toBeUndefined();
      await own("h-3");
      expect(await offered()).toBe(false);
    });

    it("of two admins, only the one who could see it is asked; the other's yes does not wait for it", async () => {
      await audience(MINE);
      // Eve only reads Ann's space, and is an admin of the pod.
      await q(
        `update workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2`,
        [MINE, EVE]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
        [randomUUID(), POD, EVE]
      );
      const read = async (userId: string) =>
        (await listPackageUpdates({ userId })).parts;
      const [eves] = await read(EVE);
      expect(eves!.choices).toMatchObject([{ label: 'Type "Audience"' }]);
      const [bobs] = await read(BOB);
      expect(bobs).not.toHaveProperty("choices");
      // The id he never got is refused from him.
      await expect(
        say([eves!.choices![0]!.id], "yes", [eves!.choices![0]!.id])
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await own("h-2");
      expect(await say([])).toEqual({ outcome: "added" });
      expect(await offered()).toBe(false);
      // Alone, it is only hers to read.
      await release("h-3", { audience: true, about: "One" });
      expect(await read(BOB)).toEqual([]);
      expect(await read(EVE)).toHaveLength(1);
    });

    it("the owner's yes alone never brings it back, whatever the record holds", async () => {
      await audience(THEIRS);
      await setRecord({ "back:kind:audience": "" });
      await own("h-2");
      expect(await active()).toEqual([false]);
    });

    it("refused, it is folded, and theirs to take back", async () => {
      await audience(THEIRS);
      await own("h-2");
      await say([]);
      expect(await active()).toEqual([false]);
      expect(await offered()).toBe(false);
      await release("h-3", { audience: true, about: "Two" });
      await own("h-3");
      const { asked, folded } = await boxes();
      expect(asked).toEqual([]);
      expect(folded).toMatchObject([{ label: 'Type "Audience"', note: NOTE }]);
      await say([folded[0]!.id]);
      expect(await active()).toEqual([true]);
    });
  });

  it("a box that is not the part's, or ticked and not shown: refused, and nothing is kept", async () => {
    await TOUCHED["a removed field"].touch();
    await release("h-2", { terms: "Terms", about: "One" });
    await own("h-2");
    const [box] = (await part())!.choices!;
    for (const [ticked, shown] of [
      [["another"], ["another"]],
      [[], ["another"]],
      [[box!.id], []],
    ])
      await expect(say(ticked!, "yes", shown)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    expect((await part())!.choices).toHaveLength(1);
    expect(await about()).toBeNull();
  });

  it("something touched after the admin's answer: they are asked again, and nothing is written over it", async () => {
    await setRecord({});
    await release("h-2", { label: "Sketch", about: "One" });
    expect(await part()).not.toHaveProperty("choices");
    await say([]);
    await TOUCHED["an edited label"].touch();
    await own("h-2");
    expect((await part())!.choices).toHaveLength(1);
    expect(await offered()).toBe(true);
    expect(await TOUCHED["an edited label"].here()).toEqual(["Private words"]);
    expect(await say([])).toEqual({ outcome: "added" });
    expect(await TOUCHED["an edited label"].here()).toEqual(["Private words"]);
    expect(await offered()).toBe(false);
  });

  /** Two boxes: a label they edited, a field that is new or removed. */
  const twoBoxes = async () => {
    await TOUCHED["an edited label"].touch();
    await q(
      `update workspaces set settings = jsonb_set(settings, '{templateGiven,crm,unsure}', $2::jsonb) where id = $1`,
      [MINE, JSON.stringify([templateItemKey.field("offer", "terms")])]
    );
    await release("h-2", { label: "Sketch", terms: "Terms", about: "One" });
    const { choices } = (await part())!;
    expect(choices).toHaveLength(2);
    const of = (label: string) => choices!.find((c) => c.label === label)!.id;
    return {
      label: of(TOUCHED["an edited label"].label),
      field: of(TOUCHED["a removed field"].label),
    };
  };
  const label = TOUCHED["an edited label"].here;
  const field = TOUCHED["a removed field"].here;

  it.each(["the owner first", "the admin first"])(
    "a yes that did not see every box is kept, and written once with the last one (%s)",
    async (order) => {
      const box = await twoBoxes();
      if (order === "the owner first") await own("h-2");
      const first = (await part())!.id;
      expect(await say([box.label], "yes", [box.label])).toEqual({
        outcome: "partly",
      });
      expect(await label()).toEqual(["Private words"]);
      expect(await about()).toBeNull();
      expect(await part()).toMatchObject({
        lines: [],
        choices: [{ id: box.field }],
      });
      // The same page sent twice answers nothing more.
      expect(
        await answerAdminPart(as(BOB), { id: first, answer: "no" })
      ).toEqual({ outcome: "already" });
      if (order === "the admin first") {
        await own("h-2");
        expect(await label()).toEqual(["Private words"]);
      }
      expect(await offered()).toBe(true);
      // None of the last: what was agreed before stays agreed.
      expect(await say([], "no")).toEqual({ outcome: "added" });
      expect(await label()).toEqual(["Sketch"]);
      expect(await field()).toEqual([]);
      expect(await about()).toBe("One");
      expect(await offered()).toBe(false);
      await release("h-3", { label: "Sketch", terms: "Terms", about: "Two" });
      expect(await boxes()).toMatchObject({
        asked: [],
        folded: [{ id: box.field }],
      });
    }
  );

  it("a no leaves the whole version out; a box they did not see is asked with the next", async () => {
    const box = await twoBoxes();
    await own("h-2");
    expect(await say([], "no", [box.label])).toEqual({ outcome: "left-out" });
    expect(await label()).toEqual(["Private words"]);
    expect(await field()).toEqual([]);
    expect(await about()).toBeNull();
    expect(await offered()).toBe(false);
    await release("h-3", { label: "Sketch", terms: "Terms", about: "Two" });
    expect(await boxes()).toMatchObject({
      asked: [{ id: box.field }],
      folded: [{ id: box.label }],
    });
  });

  it("a page that does not say what it showed answers no box", async () => {
    const box = await twoBoxes();
    await own("h-2");
    expect(await say([], "yes", null)).toEqual({ outcome: "partly" });
    expect((await part())!.choices!.map((c) => c.id).sort()).toEqual(
      [box.label, box.field].sort()
    );
    expect(await offered()).toBe(true);
  });

  it("a box alone, left unticked: left out, and the update is done", async () => {
    await TOUCHED["a removed field"].touch();
    await release("h-2", { terms: "Terms", about: "One" });
    await own("h-2");
    await say([]);
    await release("h-3", { terms: "Conditions", about: "One" });
    expect(await part()).toMatchObject({ lines: [] });
    await own("h-3");
    expect(await offered()).toBe(true);
    expect(await say([])).toEqual({ outcome: "left-out" });
    expect(await offered()).toBe(false);
  });

  describe("a starting record is stored in the space alone: its owner answers", () => {
    const records = async () =>
      (
        await q<{ title: string; workspace_id: string }>(
          `select title, workspace_id from entities`
        )
      ).map((r) => [r.title, r.workspace_id]);
    const NAME = 'Starting record "First deal"';
    const box = async () =>
      (await getOwnSpaceUpdatePlan(as(ANN), at))
        .spaces!.flatMap((s) => s.choices ?? [])
        .find((c) => c.label === NAME);
    const answers = (expectedVersion: string, acceptItems: string[]) =>
      applyOwnSpaceUpdate(as(ANN), { ...at, expectedVersion, acceptItems });

    it.each([
      ["left", []],
      ["ticked", [["First deal", MINE]]],
    ] as const)("new or removed, %s", async (said, made) => {
      await asExtension();
      await setRecord({}, [templateItemKey.seed(SEED)]);
      await release("h-2", { seed: "one", about: "One" });
      const mineToAnswer = (await box())!;
      expect(mineToAnswer).toMatchObject({ suggested: false });
      expect(mineToAnswer).not.toHaveProperty("reachesOthers");
      // No admin reads its title.
      expect(JSON.stringify(await part())).not.toContain("First deal");
      await answers("h-2", said === "ticked" ? [mineToAnswer.id] : []);
      expect(await records()).toEqual(made);
      await say([]);
      expect(await offered()).toBe(false);
      await release("h-3", { seed: "one", about: "Two" });
      // Refused, it is folded; made, there is nothing left to say.
      expect(await box()).toEqual(
        said === "ticked"
          ? undefined
          : expect.objectContaining({ saidNo: true })
      );
      await answers("h-3", []);
      await say([]);
      expect(await records()).toEqual(made);
    });

    it("refused, then taken back from the fold: it is made once", async () => {
      await asExtension();
      await setRecord({}, [templateItemKey.seed(SEED)]);
      await release("h-2", { seed: "one", about: "One" });
      await answers("h-2", []);
      await say([]);
      await release("h-3", { seed: "one", about: "Two" });
      await answers("h-3", [(await box())!.id]);
      await say([]);
      expect(await records()).toEqual([["First deal", MINE]]);
      await release("h-4", { seed: "one", about: "Three" });
      expect(await box()).toBeUndefined();
    });

    it("one known to be removed is not asked, nor brought back", async () => {
      await asExtension();
      await setRecord({ [templateItemKey.seed(SEED)]: "" });
      await release("h-2", { seed: "one", about: "One" });
      expect(await box()).toBeUndefined();
      await answers("h-2", []);
      await say([]);
      expect(await records()).toEqual([]);
    });
  });

  describe("on the page of the whole space and of its owner, a no is folded", () => {
    const BUDGET = 'Field "Budget" (Deal)';
    const VIEW = 'View "All deals"';
    /** Another version: `budget` and `view` are what the template says there. */
    const serve = async (version: string, must = false, view = "table") => {
      const definition = {
        ...IN_THE_SPACE,
        profiles: [
          {
            ...IN_THE_SPACE.profiles[0]!,
            properties: [
              {
                slug: "budget",
                label: "Budget",
                valueType: "number",
                required: must,
              },
              {
                slug: `new_${version.slice(2)}`,
                label: version,
                valueType: "string",
              },
            ],
          },
        ],
        views: [{ name: "All deals", type: view, scopeProfileSlug: "deal" }],
      };
      h.catalog.set("crm", {
        source: "cache",
        version,
        dependencies: [],
        workspaceDefinition: definition,
        packageDefinition: { _meta: { slug: "crm" }, ...definition },
      });
      await q(`update cp_catalog_cache set version = $1 where slug = 'crm'`, [
        version,
      ]);
    };
    const pages = {
      "the owner's page": async () =>
        (await getOwnSpaceUpdatePlan(as(ANN), at)).spaces![0]!.choices!,
      "the whole-space page": async () =>
        (await getPackageUpdatePlan("crm", { userId: ANN })).spaces!.find(
          (s) => s.workspaceId === MINE
        )!.choices!,
    };
    const accepts = (expectedVersion: string, acceptItems: string[]) =>
      applyOwnSpaceUpdate(as(ANN), { ...at, expectedVersion, acceptItems });
    const nos = async () =>
      (
        await q<{ d: string[] | null }>(
          `select settings #> '{template,declinedItems}' as d from workspaces where id = $1`,
          [MINE]
        )
      )[0]!.d ?? [];
    const here = async () => [
      ...(await mine()).fields,
      ...(await mine()).views,
    ];

    beforeEach(async () => {
      await setRecord({
        [templateItemKey.field("deal", "budget")]: "",
        [templateItemKey.view("All deals")]: "",
      });
      await serve("h-2");
    });

    describe.each(Object.entries(pages))("%s", (_page, read) => {
      const lines = async () =>
        (await read()).map((c) => [c.label, c.saidNo ?? false]).sort();

      it("two versions in a row ask it once; a change of the template opens that line alone", async () => {
        expect(await lines()).toEqual([
          [BUDGET, false],
          [VIEW, false],
        ]);
        await accepts("h-2", []);
        for (const version of ["h-3", "h-4"]) {
          await serve(version);
          // Nothing to choose, and it still waits for its yes.
          expect(await lines()).toEqual([
            [BUDGET, true],
            [VIEW, true],
          ]);
          expect(await offered()).toBe(true);
          await accepts(version, []);
          expect(await offered()).toBe(false);
        }
        await serve("h-5", true);
        expect(await lines()).toEqual([
          [BUDGET, false],
          [VIEW, true],
        ]);
        await accepts("h-5", []);
        await serve("h-6", true, "list");
        expect(await lines()).toEqual([
          [BUDGET, true],
          [VIEW, false],
        ]);
        expect(await here()).not.toContain("budget");
        expect(await here()).not.toContain("All deals");
      });

      it("they change their mind: ticked in the fold, it is made", async () => {
        await accepts("h-2", []);
        await serve("h-3");
        const folded = (await read()).find((c) => c.label === BUDGET)!;
        await accepts("h-3", [folded.id]);
        expect(await here()).toContain("budget");
        expect(await here()).not.toContain("All deals");
        await serve("h-4");
        expect(await lines()).toEqual([[VIEW, true]]);
      });

      it("a no from before its value was kept: a start gives it today's, and a later change opens it", async () => {
        await accepts("h-2", []);
        const old = (await nos()).filter((d) => !d.includes("="));
        expect(old).toHaveLength(2);
        const [space] = await q<{ settings: Record<string, unknown> }>(
          `update workspaces set settings = jsonb_set(settings, '{template,declinedItems}', $2::jsonb) where id = $1 returning settings`,
          [MINE, JSON.stringify([...old, "item:gone"])]
        );
        await serve("h-3");
        expect(await lines()).toEqual([
          [BUDGET, true],
          [VIEW, true],
        ]);
        const at2 = { id: MINE, ownerId: ANN, settings: space!.settings };
        expect(await dateOldNos(at2)).toBe(3);
        const [after] = await q<{ settings: unknown }>(
          `select settings from workspaces where id = $1`,
          [MINE]
        );
        // Once: the next start has nothing left to date.
        expect(await dateOldNos({ ...at2, settings: after!.settings })).toBe(0);
        await serve("h-4", true);
        expect(await lines()).toEqual([
          [BUDGET, false],
          [VIEW, true],
        ]);
      });
    });

    it("a template that does not resolve at that start dates nothing", async () => {
      await accepts("h-2", []);
      const old = (await nos()).filter((d) => !d.includes("="));
      const [space] = await q<{ settings: unknown }>(
        `update workspaces set settings = jsonb_set(settings, '{template,declinedItems}', $2::jsonb) where id = $1 returning settings`,
        [MINE, JSON.stringify(old)]
      );
      h.catalog.delete("crm");
      expect(
        await dateOldNos({ id: MINE, ownerId: ANN, settings: space!.settings })
      ).toBe(0);
      expect(await nos()).toEqual(old);
    });
  });

  describe("only what their page showed is answered", () => {
    const FIELD = 'Field "Budget" (Deal)';
    const VIEW = 'View "All deals"';
    beforeEach(async () => {
      await setRecord({}, [
        templateItemKey.field("deal", "budget"),
        templateItemKey.view("All deals"),
      ]);
      await release("h-2", { about: "One" });
    });
    const page = async () =>
      (await getOwnSpaceUpdatePlan(as(ANN), at)).spaces!.flatMap(
        (s) => s.choices ?? []
      );
    const boxOf = async (label: string) =>
      (await page()).find((c) => c.label === label)!;
    const sent = (more: object, expectedVersion = "h-2") =>
      applySent(as(ANN), { ...at, expectedVersion, ...more });

    it.each(["the admin has not answered", "the admin said yes"])(
      "a yes with no list, while there are choices for them, is not recorded (%s)",
      async (when) => {
        expect((await part())!.lines).not.toEqual([]);
        if (when === "the admin said yes") await say([]);
        await expect(sent({})).rejects.toMatchObject({
          message:
            "Reload the page: there are choices for you. Nothing was written.",
          cause: { reasonCode: "PAGE_OUT_OF_DATE" },
        });
        expect(
          (await getOwnSpaceUpdatePlan(as(ANN), at)).answered
        ).not.toHaveProperty("owner");
        if (when === "the admin has not answered") await say([]);
        expect(await offered()).toBe(true);
        expect((await page()).map((c) => c.saidNo ?? false)).toEqual([
          false,
          false,
        ]);
        expect(await about()).toBeNull();
      }
    );

    it("a box that came after their page is no no of theirs: it is asked, and the update waits for it", async () => {
      const [field, view] = [await boxOf(FIELD), await boxOf(VIEW)];
      await say([]);
      const answer = await sent({ acceptItems: [], shownItems: [field.id] });
      expect(answer).toMatchObject({
        warning: expect.stringContaining(
          "Reload the page: there are new choices for you."
        ),
      });
      expect(await offered()).toBe(true);
      // Their page leads back to the boxes while their yes is not recorded.
      expect(
        (await getOwnSpaceUpdatePlan(as(ANN), at)).answered
      ).not.toHaveProperty("owner");
      expect(await boxOf(VIEW)).not.toHaveProperty("saidNo");
      expect(await boxOf(FIELD)).toMatchObject({ saidNo: true });
      await sent({ acceptItems: [], shownItems: [view.id] });
      expect(await offered()).toBe(false);
    });

    it("ticks with no word of what was shown: written, and nothing else is a no", async () => {
      const [field, view] = [await boxOf(FIELD), await boxOf(VIEW)];
      await sent({ acceptItems: [view.id] });
      expect((await mine()).views).toEqual(["All deals"]);
      expect(await boxOf(FIELD)).toMatchObject({ id: field.id });
      expect(await boxOf(FIELD)).not.toHaveProperty("saidNo");
      expect(await offered()).toBe(true);
    });

    it("a tick that was not on the page: refused, nothing written", async () => {
      const [field, view] = [await boxOf(FIELD), await boxOf(VIEW)];
      await expect(
        sent({ acceptItems: [view.id], shownItems: [field.id] })
      ).rejects.toMatchObject({ cause: { reasonCode: "PAGE_OUT_OF_DATE" } });
      expect((await mine()).views).toEqual([]);
    });
  });

  describe("what waits for a person is a box on their page", () => {
    /** An automation of Ann's that runs that playbook, in its space. */
    const runs = async (playbook: string, name = "My recap", at = THEIRS) => {
      const id = randomUUID();
      await q(
        `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, metadata) values ($1,$2,$3,$4,'cron','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active','{}'::jsonb)`,
        [id, at, ANN, name]
      );
      if (at === THEIRS)
        await q(
          `insert into playbook_automations (id, playbook_id, automation_id) values ($1,$2,$3)`,
          [randomUUID(), playbook, id]
        );
      return id;
    };
    /**
     * "Run it", of the template "other", is now part of this one. The pod's
     * own move door answers: Ann writes in its space, unless `seat` is false.
     */
    const movesHere = async (
      o: { automations?: string[]; seat?: boolean } = {}
    ) => {
      const playbook = randomUUID();
      if (o.seat !== false)
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
          [randomUUID(), THEIRS, ANN]
        );
      await q(
        `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata) values ($1,$2,$3,'Run it','g','active','is-agent',$4::jsonb)`,
        [
          playbook,
          THEIRS,
          BOB,
          // As an install stamps it: without a baseline it is no template's.
          JSON.stringify({
            marketSource: {
              packageSlug: "other",
              packageVersion: "h-1",
              installedAt: "2026-09-01T00:00:00.000Z",
              baseline: { name: "Run it", goalTemplate: "g" },
            },
          }),
        ]
      );
      const own: string[] = [];
      for (const name of o.automations ?? [])
        own.push(await runs(playbook, name));
      publish(IN_THE_SPACE, {
        playbooks: [{ name: "Run it", goalTemplate: "g", movedFrom: "other" }],
      });
      // The pod finds it there: else every case below would prove nothing.
      const { items } = await readSpaceTemplateItems("crm", MINE, ANN);
      expect(
        items.moves.map((m) => [m.rowId, m.own.length, m.refused === null])
      ).toEqual([[playbook, own.length, o.seat !== false]]);
      return {
        playbook,
        own,
        move: `move:playbook:${playbook}`,
        carry: own.map((id) => `carry:automation:${id}`),
      };
    };
    type Moves = Awaited<ReturnType<typeof movesHere>>;
    const homes = async () =>
      Object.fromEntries(
        (
          await q<{ id: string; workspace_id: string }>(
            `select id, workspace_id from playbooks where name = 'Run it' union all select id, workspace_id from automations where id in (select automation_id from playbook_automations)`
          )
        ).map((x) => [x.id, x.workspace_id === MINE ? "here" : "there"])
      );
    const field = templateItemKey.field("deal", "budget");
    const STATES: Record<string, () => Promise<Moves | void>> = {
      "nothing to choose": async () => undefined,
      "a removed field": async () => void (await setRecord({ [field]: "" })),
      "a field that may be removed": async () =>
        void (await setRecord({}, [field])),
      "a view that may be removed": async () =>
        void (await setRecord({}, [templateItemKey.view("All deals")])),
      "a move": () => movesHere(),
      "a move the pod refuses": () => movesHere({ seat: false }),
      "a move and their automation": () =>
        movesHere({ automations: ["My recap"] }),
      "a move whose automation cannot come": async () => {
        // Ann has one of that name here already.
        await runs("", "My recap", MINE);
        const moves = await movesHere({ automations: ["My recap"] });
        const { items } = await readSpaceTemplateItems("crm", MINE, ANN);
        expect(items.moves[0]!.own[0]!.refused).toContain("My recap");
        return moves;
      },
      "a field and a move the pod refuses": async () => {
        await setRecord({}, [field]);
        return movesHere({ seat: false });
      },
      ...Object.fromEntries(
        Object.entries(TOUCHED).map(([name, t]) => [
          name,
          async () => {
            await t.touch();
            await release("h-2", { ...t.says, about: "One" });
          },
        ])
      ),
    };
    type Sent = { acceptItems?: string[]; shownItems?: string[] };
    const pages = {
      "the owner's page": {
        reader: async () => undefined,
        boxes: async () =>
          (await getOwnSpaceUpdatePlan(as(ANN), at)).spaces!.flatMap(
            (s) => s.choices!
          ),
        yes: (sent: Sent) =>
          applySent(as(ANN), { ...at, expectedVersion: "h-2", ...sent }),
        // Theirs is done: landed, or only a pod admin's answer is missing.
        done: async () =>
          !(await offered()) ||
          !!(await getOwnSpaceUpdatePlan(as(ANN), at)).answered?.owner,
      },
      "the whole-space page": {
        // Its doors are a pod admin's alone.
        reader: () =>
          q(
            `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
            [randomUUID(), POD, ANN]
          ),
        boxes: async () =>
          (await getPackageUpdatePlan("crm", { userId: ANN })).spaces!.find(
            (s) => s.workspaceId === MINE
          )!.choices!,
        yes: async (sent: Sent) =>
          applyWholeUpdateAsPerson(
            ANN,
            (await listSpacePackages()).find((p) => p.slug === "crm")!,
            { expectedVersion: "h-2", ...sent } as never
          ),
        done: async () => !(await offered()),
      },
    };
    const YES: Record<string, (ids: string[]) => Sent | null> = {
      "with every box shown": (ids) => ({ acceptItems: [], shownItems: ids }),
      "with the first box alone": (ids) => ({
        acceptItems: [],
        shownItems: ids.slice(0, 1),
      }),
      "with no box shown": () => ({ acceptItems: [], shownItems: [] }),
      "with no list": () => ({}),
      "with every box ticked": (ids) => ({ acceptItems: ids, shownItems: ids }),
      ...Object.fromEntries(
        [0, 1, 2].map((n) => [
          `with box ${n + 1} ticked alone`,
          (ids: string[]) =>
            ids[n] ? { acceptItems: [ids[n]!], shownItems: ids } : null,
        ])
      ),
    };

    describe.each(Object.entries(pages))("%s", (_page, page) => {
      describe.each(Object.entries(STATES))("%s", (_state, make) => {
        it.each(Object.entries(YES))(
          "a yes %s is done, or leaves a box",
          async (_yes, send) => {
            await page.reader();
            const moves = await make();
            const before = await page.boxes();
            expect(before.length).toBeLessThan(4); // each is ticked alone
            const sent = send(before.map((c) => c.id));
            if (!sent) return;
            const told = await page.yes(sent).then(
              (r) => ("warning" in r ? r.warning : undefined) ?? "",
              (err: Error) => {
                // The one refusal there is: they were shown no box to answer.
                expect(err.message).toMatch(/^Reload the page/);
                return err.message;
              }
            );
            const done = await page.done();
            const open = done
              ? []
              : (await page.boxes()).filter((c) => !c.saidNo);
            expect({ told, done, open: open.length > 0 }).toMatchObject(
              done ? { done: true } : { done: false, open: true }
            );
            if (/choices? for you|for your choice/.test(told))
              expect(open).not.toEqual([]);
            // Only what they ticked came here.
            const here = (id: string) => sent.acceptItems?.includes(id);
            if (moves)
              expect(await homes()).toEqual({
                [moves.playbook]: here(moves.move) ? "here" : "there",
                ...Object.fromEntries(
                  moves.own.map((id, n) => [
                    id,
                    here(moves.move) && here(moves.carry[n]!)
                      ? "here"
                      : "there",
                  ])
                ),
              });
            // Every box was answered: nothing is left to ask.
            if (sent.shownItems?.length === before.length)
              expect(done).toBe(true);
          }
        );
      });

      const said = async () =>
        JSON.stringify(
          await q(
            `select settings->'template' as t from workspaces where id = $1`,
            [MINE]
          )
        );
      /** The template also gave the view a new name: a second choice to write. */
      const alsoRenames = async () => {
        await q(
          `insert into views (id, workspace_id, user_id, name, type, metadata) values ($1,$2,$3,'Deals','table','{"installedByPackage":"crm","nameFromTemplate":"Deals"}'::jsonb)`,
          [randomUUID(), MINE, ANN]
        );
        publish(
          {
            ...IN_THE_SPACE,
            views: [{ ...IN_THE_SPACE.views[0]!, formerNames: ["Deals"] }],
          },
          {
            playbooks: [
              { name: "Run it", goalTemplate: "g", movedFrom: "other" },
            ],
          }
        );
        const ids = (await page.boxes()).map((c) => c.id);
        expect(ids.filter((id) => id.startsWith("name:view:"))).toHaveLength(1);
        return ids;
      };

      it("an automation added after their page was drawn stays, and is no no of theirs", async () => {
        await page.reader();
        const { playbook, move } = await movesHere();
        const shownItems = (await page.boxes()).map((c) => c.id);
        const late = await runs(playbook);
        await page.yes({ acceptItems: [move], shownItems });
        expect(await homes()).toEqual({ [playbook]: "here", [late]: "there" });
        expect(await said()).not.toContain(late);
        expect(await page.done()).toBe(true);
      });

      it("a move the pod would refuse as it was ticked: nothing is written", async () => {
        await page.reader();
        // Each automation alone may come, not both.
        h.refusesMove = (leave) => (leave.length ? null : "Not both.");
        const { playbook, own } = await movesHere({
          automations: ["My recap", "My notes"],
        });
        const ids = await alsoRenames();
        expect(ids).toHaveLength(4);
        await expect(
          page.yes({ acceptItems: ids, shownItems: ids })
        ).rejects.toMatchObject({
          message: expect.stringMatching(/Not both\. Nothing was written/),
          // The code the page shows the sentence for.
          cause: { reasonCode: "CANNOT_OPEN" },
        });
        expect((await mine()).views).toEqual(["Deals"]);
        expect(Object.values(await homes())).toEqual([
          "there",
          "there",
          "there",
        ]);
        expect(own).toHaveLength(2);
        expect(playbook).toBeTruthy();
      });

      it.each([true, false])(
        "a move refused only when it is made: the rest is written, both are said, and it stays offered while it can come (%s)",
        async (possible) => {
          await page.reader();
          // The look before said yes; one of that name came here since.
          h.refusesMove = () => null;
          const moves = await movesHere({ automations: ["My recap"] });
          await runs("", "My recap", MINE);
          const ids = await alsoRenames();
          const { warning } = (await page.yes({
            acceptItems: ids,
            shownItems: ids,
          })) as { warning?: string };
          expect(warning).toMatch(
            /"Run it" did not come here, and stays in Space of other: .*The other changes you ticked were made\./
          );
          expect((await mine()).views).toEqual(["All deals"]);
          expect(Object.values(await homes())).toEqual(["there", "there"]);
          // They said yes to it: it is asked again, and then it comes.
          expect(await page.done()).toBe(false);
          if (!possible) {
            // Refused for good: no box, and nothing waits on it.
            h.refusesMove = () => "Not now.";
            expect(await page.boxes()).toEqual([]);
            await page.yes({ acceptItems: [], shownItems: [] });
            expect(Object.values(await homes())).toEqual(["there", "there"]);
            expect(await page.done()).toBe(true);
            return;
          }
          h.refusesMove = null;
          const again = await page.boxes();
          expect(again.map((c) => [c.id, c.saidNo ?? false])).toEqual([
            [moves.move, false],
          ]);
          await page.yes({
            acceptItems: [moves.move],
            shownItems: [moves.move],
          });
          expect(await homes()).toEqual({
            [moves.playbook]: "here",
            [moves.own[0]!]: "there",
          });
          expect(await page.done()).toBe(true);
        }
      );

      it("a move the pod refuses draws no box, and is still told", async () => {
        await page.reader();
        await STATES["a move the pod refuses"]!();
        expect((await page.boxes()).map((c) => c.id)).not.toContainEqual(
          expect.stringMatching(/^move:/)
        );
        const plan =
          page === pages["the owner's page"]
            ? await getOwnSpaceUpdatePlan(as(ANN), at)
            : await getPackageUpdatePlan("crm", { userId: ANN });
        expect(JSON.stringify(plan.spaces)).toContain(
          "only somebody of that space can move it"
        );
        const told = (await page.yes({})) as { warning?: string };
        // One without a page says it too; the owner read it on theirs.
        if (page === pages["the whole-space page"])
          expect(told.warning).toContain("cannot come from another space");
        expect(await page.done()).toBe(true);
      });
    });

    describe.each(Object.entries(STATES))(
      "a pod admin's page: %s",
      (_state, make) => {
        it.each([true, false])(
          "it lists only what they can answer (boxes shown: %s)",
          async (all) => {
            await make();
            const waits = await part();
            if (!waits) return;
            expect(
              waits.lines.length + (waits.choices ?? []).length
            ).toBeGreaterThan(0);
            await say([], "yes", all ? undefined : []);
            const left = await part();
            if (all) expect(left).toBeUndefined();
            else if (left)
              expect((left.choices ?? []).filter((c) => !c.saidNo)).not.toEqual(
                []
              );
          }
        );
      }
    );
  });

  it("a record change that retires a type is on nobody's page, and holds no update", async () => {
    await setRecord({});
    await release("h-2", { about: "One" });
    h.pending = [
      {
        opKey: "retire",
        description: "Old notes become notes",
        affected: 3,
        destructive: true,
      },
    ];
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    expect(JSON.stringify([plan, await part()])).not.toContain("Old notes");
    await own("h-2");
    await say([]);
    expect(h.ran).toEqual([]);
    expect(await offered()).toBe(false);
  });

  it("nothing an admin gets back holds a word of the private space", async () => {
    const PRIVATE = ["Our own label", "Our own text", "Our quiet board"];
    await setRecord({
      [templateItemKey.field("offer", "terms")]: "",
      [templateItemKey.about("offer")]: "One",
    });
    await q(
      `update property_defs set constraints = '{"enum":["draft"],"enumOptions":[{"key":"draft","label":"Our own label"}]}'::jsonb where id = $1`,
      [STATUS]
    );
    await q(
      `update profiles set ui_hints = ui_hints || '{"description":"Our own text"}'::jsonb where id = $1`,
      [OFFER]
    );
    await q(
      `insert into views (id, workspace_id, user_id, name, type) values ($1,$2,$3,'Our quiet board','table')`,
      [randomUUID(), MINE, ANN]
    );
    const renamed = async () => {
      await release("h-2", { label: "Sketch", terms: "Terms", about: "Two" });
      const entry = h.catalog.get("crm") as {
        workspaceDefinition: { profiles: Array<Record<string, unknown>> };
      };
      for (const p of entry.workspaceDefinition.profiles)
        if (p.slug === "offer")
          Object.assign(p, { displayName: "Proposal", formerNames: ["Offer"] });
    };
    await renamed();
    const alone = await part();
    // Their own type has the very name the shared one would take.
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,'our-proposal','Proposal','workspace',$2,$3,'kind','workspace',true,'{}'::jsonb)`,
      [randomUUID(), MINE, ANN]
    );
    const beside = await part();
    expect(beside!.choices!.map((c) => c.label)).toContain(
      'Kind "Offer" becomes "Proposal"'
    );
    // Not told apart, by any word.
    expect(beside!.choices!.map((c) => [c.label, c.note])).toEqual(
      alone!.choices!.map((c) => [c.label, c.note])
    );
    await own("h-2");
    const said = [
      alone,
      beside,
      await listPackageUpdates({ userId: BOB }),
      await say([]),
      await q(`select title, body from notifications where user_id = $1`, [
        BOB,
      ]),
    ];
    const all = JSON.stringify(said);
    for (const hidden of [
      ...PRIVATE,
      "Space of crm",
      "our-proposal",
      MINE,
      ANN,
    ])
      expect(all).not.toContain(hidden);
    expect(all).not.toMatch(/already a type/i);
  });
});

describe("an item that waits in a space the reader is not in", () => {
  const [AWAY, POD, CAT] = [randomUUID(), randomUUID(), randomUUID()];
  /** What a person of that space wrote, and its ids. */
  const HIDDEN = ["Quiet room", "Our own plan", AWAY];
  /** As an install stamps it: without a baseline it is no template's. */
  const INSTALLED = JSON.stringify({
    marketSource: {
      packageSlug: "away",
      key: "run-it",
      packageVersion: "h-1",
      installedAt: "2026-09-01T00:00:00.000Z",
      baseline: { name: "Run it", goalTemplate: "g" },
    },
  });
  const ITEMS = {
    playbooks: [
      { name: "Run it", key: "run-it", goalTemplate: "g", movedFrom: "away" },
    ],
    views: [
      ...IN_THE_SPACE.views,
      { name: "Run board", type: "table", movedFrom: "away" },
    ],
  };
  beforeEach(async () => {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'P','human') on conflict do nothing`,
      [CAT, `${CAT}@x.test`]
    );
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{"systemSlug":"pod-admin"}'::jsonb)`,
      [POD, BOB]
    );
    await q(
      `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Quiet room',$2,'away','{"packageSlug":"away"}'::jsonb)`,
      [AWAY, CAT]
    );
    for (const [space, user, role] of [
      [POD, BOB, "admin"],
      [AWAY, CAT, "owner"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
    await q(`delete from playbooks where workspace_id = $1`, [AWAY]);
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata) values ($1,$2,$3,'Our own plan','g','active','is-agent',$4::jsonb)`,
      [randomUUID(), AWAY, CAT, INSTALLED]
    );
    await q(
      `insert into views (id, workspace_id, user_id, name, type) values ($1,$2,$3,'Run board','table')`,
      [randomUUID(), AWAY, CAT]
    );
    publish({ ...FOR_EVERY_SPACE, views: ITEMS.views }, ITEMS);
    // The pod finds both there: else nothing below would prove a word.
    const { items } = await readSpaceTemplateItems("crm", MINE, ANN);
    expect([items.moves.length, items.doubles.length]).toEqual([1, 1]);
  });
  const seat = (user: string, space = AWAY, role = "editor") =>
    q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  /** The whole-space page and its yes are a pod admin's alone. */
  const admin = () => seat(ANN, POD, "admin");
  const noNames = (read: unknown) => {
    const all = JSON.stringify(read);
    expect(HIDDEN.filter((word) => all.includes(word))).toEqual([]);
  };
  const wholePage = () => getPackageUpdatePlan("crm", { userId: ANN });
  const wholeYes = async (sent: object) => {
    const { applyWholeUpdateAsPerson: apply } =
      await import("./apply-whole.js");
    return apply(
      ANN,
      (await listSpacePackages()).find((p) => p.slug === "crm")!,
      { expectedVersion: "h-2", ...sent } as never
    );
  };
  const saved = () =>
    q(`select settings from workspaces where id = $1`, [MINE]);

  it("the owner's page says it neutrally", async () => {
    const plan = await getOwnSpaceUpdatePlan(as(ANN), at);
    noNames(plan);
    expect(JSON.stringify(plan)).toContain("a space you are not in");
    expect(JSON.stringify(plan)).toContain("Run it");
  });
  it("the page of the whole space says it neutrally", async () => {
    await admin();
    const plan = await wholePage();
    noNames(plan);
    expect(JSON.stringify(plan)).toContain("a space you are not in");
  });
  it("the owner's receipt", async () => {
    noNames(await accept());
    noNames(await saved());
  });
  it.each([
    ["with a list", { acceptItems: [], shownItems: [] }],
    ["without a list", {}],
  ])("the receipt of the whole space, %s", async (how, sent) => {
    await admin();
    const { warning } = (await wholeYes(sent)) as { warning?: string };
    noNames(warning);
    // With a list, their page said it.
    if (how === "without a list")
      expect(warning).toContain("cannot come from another space");
    noNames(await saved());
  });

  it("the pod admin's half, its answer and every notice, even when the owner is in that space", async () => {
    await seat(ANN);
    const before = await listPackageUpdates({ userId: BOB });
    expect(before.parts).toHaveLength(1);
    noNames(before);
    await accept();
    const { id, choices } = (await listPackageUpdates({ userId: BOB }))
      .parts[0]!;
    noNames(
      await answerAdminPart(as(BOB), {
        id,
        answer: "yes",
        acceptItems: [],
        shownItems: (choices ?? []).map((c) => c.id),
      } as never)
    );
    await syncSpaceUpdateNotices();
    noNames(await q(`select * from notifications where user_id <> $1`, [CAT]));
  });
  it("one who is in both spaces reads the names; what is saved on the space holds none", async () => {
    await seat(ANN);
    await admin();
    expect(JSON.stringify(await getOwnSpaceUpdatePlan(as(ANN), at))).toContain(
      "Quiet room"
    );
    const { installTemplateFromCatalog } =
      await import("../../routers/workspaces.js");
    await installTemplateFromCatalog(
      { userId: ANN, agentUserId: null },
      { slug: "crm", workspaceId: MINE }
    );
    expect(JSON.stringify(await saved())).toContain("Waits for your choice");
    noNames(await saved());
  });
  it("an item already in this space is never said to come from another", async () => {
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata) values ($1,$2,$3,'Our copy','g','active','is-agent',$4::jsonb)`,
      [randomUUID(), MINE, ANN, INSTALLED]
    );
    const { items } = await readSpaceTemplateItems("crm", MINE, ANN);
    const { forAnyReader, itemsWaiting } =
      await import("../template-apply/template-items.js");
    const move = forAnyReader(items).moves.find((m) => m.what === "playbook")!;
    expect(move).toMatchObject({
      from: "Our copy",
      fromSpaceName: "this space",
    });
    const line = itemsWaiting(items).find((l) => l.includes("Our copy"))!;
    expect(line).not.toContain("another space");
    const { keptLine } = await import("../template-apply/other-space-words.js");
    expect(keptLine(line)).toBe(line);
  });

  it("the preview an agent's request keeps, whoever filed it", async () => {
    await seat(ANN);
    const { previewSpaceTemplateUpdate } =
      await import("./space-update-preview.js");
    noNames(
      await previewSpaceTemplateUpdate({
        userId: ANN,
        workspaceId: MINE,
        slug: "crm",
        installedVersion: "h-1",
        targetVersion: "h-2",
        body: {},
        anyReader: true,
      } as never)
    );
  });

  it("what was kept before is said neutrally when read, and stays as it is in the data", async () => {
    const old = {
      choice: `Waits for your choice: Playbook "Our own plan" comes here from Quiet room, and becomes "Run it"`,
      refused: `"Our own plan" cannot come from Quiet room: You cannot change the playbook "Our own plan"`,
    };
    const { templateApplyWarning } = await import("../template-health.js");
    for (const line of Object.values(old)) {
      const settings = {
        template: { slug: "crm", state: "partial", at: "", failures: [line] },
      };
      const said = templateApplyWarning("crm", settings, []);
      noNames(said);
      expect(said).toContain("see the update's page");
      expect(settings.template.failures).toEqual([line]);
    }
    const inner = {
      operation: "template_update",
      updatePreview: {
        installedVersion: "h-1",
        targetVersion: "h-2",
        changes: {
          kindsAdded: [],
          fieldsAdded: [],
          fieldsLeft: [],
          viewsAdded: [],
          linksAdded: [],
          documentsAdded: [],
          automationsAdded: [],
          automationsReplaced: [],
          capabilitiesRemoved: [],
          playbooksAdded: [],
          playbooksUpdated: [],
          playbooksKept: [],
          itemsMoved: [
            { what: "playbook", name: "Our own plan", from: "Quiet room" },
            {
              what: "playbook",
              name: "Our own plan",
              from: "Quiet room",
              refused: old.refused,
            },
          ],
          secondCopies: [{ name: "Run board", from: "Quiet room" }],
        },
      },
      runResult: { finished: false, reason: `Not finished (${old.choice}).` },
    };
    const { projectProposalRowForViewer, projectProposalDataForViewer } =
      await import("../../routers/proposals/failure-projection.js");
    const { buildProposalChanges } =
      await import("../../routers/proposals/changes.js");
    const row = { id: "p", data: { ...inner, data: inner } };
    const before = JSON.stringify(row);
    noNames(projectProposalRowForViewer(row));
    noNames(projectProposalDataForViewer(inner));
    const rows = buildProposalChanges(inner, "update");
    expect(JSON.stringify(rows)).toContain("another space");
    noNames(rows);
    expect(JSON.stringify(row)).toBe(before);
    // What is kept now passes as it is.
    const now = `Waits for your choice: Playbook "Run it" comes here from another space`;
    expect(
      templateApplyWarning(
        "crm",
        {
          template: { slug: "crm", state: "partial", at: "", failures: [now] },
        },
        []
      )
    ).toContain(now);
  });
});
