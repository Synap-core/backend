/**
 * The RELATION clause of the list filter grammar (L-across, plan df4792f8)
 * through the REAL door: Hub `GET /entities?filters=` -> `entities.list` ->
 * `entityListFiltersWhere` -> `ViewFilterCompiler`, run as SQL on PGlite.
 * `{field: "relation", operator: "is_not_empty" | "is_empty", relation:
 * {type, direction, kind?, statuses?}}` is `[NOT] EXISTS` over `relations`.
 *
 * "Every app has a shipped change" reads: the apps with NO shipped change
 * (`is_empty`) are none. Rows rule out:
 *   - a clause that ignores the status (APP_DRAFT's change is a draft);
 *   - one that ignores the kind (APP_NOTE is linked by a note, not a change);
 *   - one that ignores the direction (APP_OUT ships a change itself, out);
 *   - one that counts what the reader cannot see (APP_HIDDEN: its change is in
 *     a space the reader is not in), a deleted record (APP_GONE) or a demo
 *     one (APP_DEMO: its change is filed only into a sample project);
 *   - one that counts a link that was let go (APP_ENDED: released, kept);
 *   - one that loses a limited key's own links, or counts one past its limit
 *     (the record, or the link itself), or answers a key that reads no link;
 *   - one that counts a link its reader could not read at any other door;
 *   - one that reads the listed record's home as the linked one's (a
 *     colleague's private change, on an app filed for a space of the reader);
 *   - a wrong shape read as "no condition" (each is a 400).
 *
 * Cannot see: production Postgres; the views and board doors (same compiler,
 * same floor builder).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { entitiesRouter } from "../../entities.js";
import { registerEntitiesRoutes } from "./entities.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const SPACE = randomUUID();
const ELSEWHERE = randomUUID(); // the reader is no member here
const APP = randomUUID(); // kind
const CHANGE = randomUUID(); // kind
const NOTE = randomUUID(); // kind
const DEMO = randomUUID(); // a sample project
const APP_SHIPPED = randomUUID();
const APP_DRAFT = randomUUID();
const APP_NOTE = randomUUID();
const APP_OUT = randomUUID();
const APP_HIDDEN = randomUUID();
const APP_GONE = randomUUID();
const APP_DEMO = randomUUID();
const APP_ENDED = randomUUID();
const APP_NONE = randomUUID();
const ALL_APPS = [
  APP_SHIPPED,
  APP_DRAFT,
  APP_NOTE,
  APP_OUT,
  APP_HIDDEN,
  APP_GONE,
  APP_DEMO,
  APP_ENDED,
  APP_NONE,
];

const KEY_ID = randomUUID();
/** Held to one space; held to some permissions. */
const SPACE_KEY = randomUUID();
const READ_KEY = randomUUID();
/** The same permissions, without the links. */
const NO_LINKS_KEY = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    STRANGER,
    "stranger@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, "agent@example.test", OWNER]
  );
  for (const [id, owner] of [
    [SPACE, OWNER],
    [ELSEWHERE, STRANGER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb)`,
      [id, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
  for (const [id, slug] of [
    [APP, "app"],
    [CHANGE, "change"],
    [NOTE, "note"],
  ] as const) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1,$2,$2,'kind','system','workspace',true,'{}'::jsonb,null)`,
      [id, slug]
    );
  }
  const entity = (
    id: string,
    profileId: string,
    type: string,
    status: string | null,
    opts: { owner?: string; space?: string; deleted?: boolean } = {}
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status, deleted_at)
       values ($1,$2,$3,$4,$5,'t','{}'::jsonb,'{}'::jsonb,$6,$7)`,
      [
        id,
        opts.owner ?? OWNER,
        opts.space ?? SPACE,
        profileId,
        type,
        status,
        opts.deleted ? new Date().toISOString() : null,
      ]
    );
  const link = (from: string, to: string, type = "ships") =>
    q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type)
       values ($1,$2,$3,$4,$5,'entity','entity',$6)`,
      [randomUUID(), OWNER, SPACE, from, to, type]
    );
  for (const app of ALL_APPS) await entity(app, APP, "app", "live");
  /** A change that ships `app` (change -> app). */
  const ships = async (
    app: string,
    status: string,
    opts: Parameters<typeof entity>[4] = {}
  ) => {
    const id = randomUUID();
    await entity(id, CHANGE, "change", status, opts);
    await link(id, app);
    return id;
  };
  await ships(APP_SHIPPED, "shipped");
  await ships(APP_DRAFT, "draft");
  const note = randomUUID();
  await entity(note, NOTE, "note", "shipped");
  await link(note, APP_NOTE);
  // The app is the link's SOURCE here: the clause asks for links IN.
  const outward = randomUUID();
  await entity(outward, CHANGE, "change", "shipped");
  await link(APP_OUT, outward);
  const ended = await ships(APP_ENDED, "shipped");
  await q(
    `update relations set state = 'released' where source_entity_id = $1 and target_entity_id = $2`,
    [ended, APP_ENDED]
  );
  await ships(APP_HIDDEN, "shipped", { owner: STRANGER, space: ELSEWHERE });
  await ships(APP_GONE, "shipped", { deleted: true });
  const demo = await ships(APP_DEMO, "shipped");
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, sample, settings, metadata)
     values ($1,$2,$3,'Demo','active',true,'{}'::jsonb,'{}'::jsonb)`,
    [DEMO, OWNER, SPACE]
  );
  await link(demo, DEMO, "belongs_to_project");
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1,$2,$3,$4,'{*}'::text[],null,$4)`,
    [randomUUID(), KEY_ID, AGENT, OWNER]
  );
  for (const [key, permissions, spaces] of [
    [SPACE_KEY, "{*}", `{${SPACE}}`],
    [READ_KEY, "{entity.read,facet.read,relation.read}", null],
    [NO_LINKS_KEY, "{entity.read,facet.read}", null],
  ])
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [randomUUID(), key, AGENT, OWNER, permissions, spaces]
    );
}, 120_000);

const askWith = (key: string) =>
  h.getApiKeyStatus.mockImplementation(async () => ({
    status: "valid",
    record: {
      id: key,
      userId: AGENT,
      linkedUserId: OWNER,
      parentKeyId: null,
      scope: ["hub-protocol.read"],
      keyType: "hub_inbound",
      workspaceId: null,
      expiresAt: null,
    },
  }));
beforeEach(() => askWith(KEY_ID));

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const get = (params: string, filters: unknown) =>
  app().request(
    `/api/hub/entities?limit=50${params}&filters=${encodeURIComponent(
      JSON.stringify(filters)
    )}`,
    { headers: { authorization: "Bearer synap_full" } }
  );

const countOf = (filters: unknown) =>
  app().request(
    `/api/hub/entities/counts?profileSlugs=app&filters=${encodeURIComponent(
      JSON.stringify(filters)
    )}`,
    { headers: { authorization: "Bearer synap_full" } }
  );

async function ids(res: Response): Promise<string[]> {
  expect(res.status).toBe(200);
  return ((await res.json()) as Array<{ id: string }>).map((r) => r.id).sort();
}

/** The apps the list door gives, which the count door must number the same. */
async function listed(filters: unknown): Promise<string[]> {
  const rows = await ids(await get("&profileSlug=app", filters));
  const counted = await countOf(filters);
  const text = await counted.text();
  expect(counted.status, text).toBe(200);
  expect(JSON.parse(text).total, text).toBe(rows.length);
  return rows;
}

const sorted = (...xs: string[]) => [...xs].sort();
const shippedChange = {
  type: "ships",
  direction: "in",
  kind: "change",
  statuses: ["shipped"],
};
const relation = (operator: string, r: Record<string, unknown>) => [
  { field: "relation", operator, relation: r },
];

describe("a list filtered on a link", () => {
  it("control: the app list holds every app", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", [
          { field: "type", operator: "equals", value: "app" },
        ])
      )
    ).toEqual(sorted(...ALL_APPS));
  });

  it("has a shipped change: only the app whose change the reader sees, live, real and shipped", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", shippedChange))
      )
    ).toEqual([APP_SHIPPED]);
  });

  it("has no shipped change: every other app (the goal's 'none left' count)", async () => {
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_empty", shippedChange))
      )
    ).toEqual(sorted(...ALL_APPS.filter((a) => a !== APP_SHIPPED)));
  });

  it("without statuses, a change in any status counts; without a kind, a note does too", async () => {
    const { statuses: _s, ...anyStatus } = shippedChange;
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", anyStatus))
      )
    ).toEqual(sorted(APP_SHIPPED, APP_DRAFT));
    const { kind: _k, ...anyKind } = shippedChange;
    expect(
      await ids(
        await get("&profileSlug=app", relation("is_not_empty", anyKind))
      )
    ).toEqual(sorted(APP_SHIPPED, APP_NOTE));
  });

  it("direction out reads the links the app is the source of", async () => {
    expect(
      await ids(
        await get(
          "&profileSlug=app",
          relation("is_not_empty", { ...shippedChange, direction: "out" })
        )
      )
    ).toEqual([APP_OUT]);
  });

  const SHIPPED = relation("is_not_empty", shippedChange);
  const NOT_SHIPPED = relation("is_empty", shippedChange);

  it.each([
    ["one space", SPACE_KEY],
    ["some permissions", READ_KEY],
  ])("a key held to %s gets the same two answers", async (_limit, key) => {
    askWith(key);
    expect(await listed(SHIPPED)).toEqual([APP_SHIPPED]);
    expect(await listed(NOT_SHIPPED)).toEqual(
      sorted(...ALL_APPS.filter((a) => a !== APP_SHIPPED))
    );
  });

  /** The apps a person lists, with no key. */
  const personLists = async (filters: unknown, among = ALL_APPS) => {
    const caller = entitiesRouter.createCaller({
      authenticated: true,
      userId: OWNER,
      workspaceId: null,
    } as never);
    const input = { profileSlug: "app", filters };
    const text = JSON.stringify(
      await caller.list({ ...input, limit: 50 } as never)
    );
    const seen = (ids: readonly string[]) =>
      [...new Set(ids)].filter((a) => text.includes(a)).sort();
    // The count says no more than the list.
    const { total } = await caller.count(input as never);
    expect(total).toBe(seen([...ALL_APPS, ...among]).length);
    return seen(among);
  };

  it("so does a person, with no key", async () => {
    expect(await personLists(SHIPPED)).toEqual([APP_SHIPPED]);
    expect(await personLists(NOT_SHIPPED)).toEqual(
      sorted(...ALL_APPS.filter((a) => a !== APP_SHIPPED))
    );
  });

  it("a key that reads no link is refused in words, never told 'has none'", async () => {
    askWith(NO_LINKS_KEY);
    // CONTROL: it reads the list itself.
    expect(
      await ids(
        await get("&profileSlug=app", [
          { field: "type", operator: "equals", value: "app" },
        ])
      )
    ).toEqual(sorted(...ALL_APPS));
    for (const filters of [SHIPPED, NOT_SHIPPED]) {
      for (const res of [
        await get("&profileSlug=app", filters),
        await countOf(filters),
      ]) {
        const text = await res.text();
        expect(res.status, text).toBe(400);
        expect(text).toContain("may not read links");
        expect(text).not.toContain('"total"');
        expect(ALL_APPS.filter((a) => text.includes(a))).toEqual([]);
      }
    }
  });

  /** Rows of one case, taken away after it. */
  async function withRows(
    rows: {
      entities: Array<{
        id: string;
        kind: [string, string];
        owner?: string;
        space: string | null;
        home?: string | null;
      }>;
      link: { from: string; to: string; space: string | null; by?: string };
    },
    run: () => Promise<void>
  ) {
    const link = randomUUID();
    for (const e of rows.entities)
      await q(
        `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data, status)
         values ($1,$2,$3,$4,$5,$6,'t','{}'::jsonb,'{}'::jsonb,'shipped')`,
        [e.id, e.owner ?? OWNER, e.space, e.home ?? null, ...e.kind]
      );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type)
       values ($1,$2,$3,$4,$5,'entity','entity','ships')`,
      [
        link,
        rows.link.by ?? OWNER,
        rows.link.space,
        rows.link.from,
        rows.link.to,
      ]
    );
    try {
      await run();
    } finally {
      await q(`delete from relations where id = $1`, [link]);
      for (const e of rows.entities)
        await q(`delete from entities where id = $1`, [e.id]);
    }
  }
  /** A second space the person reads and the space key does not. */
  const secondSpace = async () => {
    const id = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S2',$2,'{}'::jsonb)`,
      [id, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, OWNER]
    );
    return id;
  };

  it.each([
    ["a record kept in another space", "record"],
    ["a link kept in another space, between two records it reads", "link"],
  ])("%s does not count for a key held to one space", async (_what, far) => {
    const other = await secondSpace();
    const change = randomUUID();
    await withRows(
      {
        entities: [
          {
            id: change,
            kind: [CHANGE, "change"],
            space: far === "record" ? other : SPACE,
          },
        ],
        link: {
          from: change,
          to: APP_NONE,
          space: far === "link" ? other : null,
        },
      },
      async () => {
        // CONTROL: with every space open, that link counts.
        expect(await listed(SHIPPED)).toEqual(sorted(APP_SHIPPED, APP_NONE));
        askWith(SPACE_KEY);
        expect(await listed(SHIPPED)).toEqual([APP_SHIPPED]);
        expect(await listed(NOT_SHIPPED)).toContain(APP_NONE);
      }
    );
  });

  it("a link in no space, between two records of its space, counts for that key", async () => {
    const change = randomUUID();
    await withRows(
      {
        entities: [{ id: change, kind: [CHANGE, "change"], space: SPACE }],
        link: { from: change, to: APP_NONE, space: null },
      },
      async () => {
        askWith(SPACE_KEY);
        expect(await listed(SHIPPED)).toEqual(sorted(APP_SHIPPED, APP_NONE));
      }
    );
  });

  it.each<[string, string, string | null, boolean]>([
    ["a colleague's, kept in no space", STRANGER, null, false],
    [
      "a colleague's, in a space the person is not in",
      STRANGER,
      ELSEWHERE,
      false,
    ],
    ["a colleague's, in a space they share", STRANGER, SPACE, true],
    ["their own, kept in no space", OWNER, null, true],
  ])(
    "between two records the person reads, a link counts as any door reads it: %s",
    async (_what, by, space, counts) => {
      const change = randomUUID();
      await withRows(
        {
          entities: [{ id: change, kind: [CHANGE, "change"], space: SPACE }],
          link: { from: change, to: APP_NONE, space, by },
        },
        async () => {
          expect(await personLists(SHIPPED, [APP_NONE])).toEqual(
            counts ? [APP_NONE] : []
          );
          expect(await personLists(NOT_SHIPPED, [APP_NONE])).toEqual(
            counts ? [] : [APP_NONE]
          );
        }
      );
    }
  );

  it("a colleague's private record is not counted, by its kind and status neither", async () => {
    const { kind: _k, statuses: _s, ...anyLink } = shippedChange;
    const { statuses: _t, ...ofKind } = shippedChange;
    const app = randomUUID();
    const change = randomUUID();
    const rows = (owner: string): Parameters<typeof withRows>[0] => ({
      entities: [
        // Kept in no space, filed for one the person is in.
        { id: app, kind: [APP, "app"], space: null, home: SPACE },
        // Kept in no space and filed for none: its owner's alone.
        { id: change, kind: [CHANGE, "change"], owner, space: null },
      ],
      link: { from: change, to: app, space: null },
    });
    const asked = async () =>
      Promise.all(
        [anyLink, ofKind, shippedChange].map(async (link) => [
          await personLists(relation("is_not_empty", link), [app]),
          await personLists(relation("is_empty", link), [app]),
        ])
      );
    await withRows(rows(STRANGER), async () => {
      expect(await asked()).toEqual([
        [[], [app]],
        [[], [app]],
        [[], [app]],
      ]);
    });
    // CONTROL: the person's own private change counts, all three ways.
    await withRows(rows(OWNER), async () => {
      expect(await asked()).toEqual([
        [[app], []],
        [[app], []],
        [[app], []],
      ]);
    });
  });

  it("a wrong shape is a 400, never a filter that keeps every row", async () => {
    for (const filters of [
      relation("equals", shippedChange),
      [{ field: "relation", operator: "is_not_empty" }],
      [
        {
          field: "title",
          operator: "is_not_empty",
          relation: shippedChange,
        },
      ],
      relation("is_not_empty", { ...shippedChange, direction: "both" }),
      relation("is_not_empty", { ...shippedChange, extra: 1 }),
    ]) {
      const res = await get("&profileSlug=app", filters);
      expect(res.status, JSON.stringify(filters)).toBe(400);
    }
  });
});

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
};

/**
 * What the filter costs on many records: the plan of the SQL the doors really
 * sent, run on a made base (3 000 apps, 3 000 changes, 12 000 links) with the
 * indexes of the baseline. Rows read must grow with the records and the links,
 * never with their product. Cannot see: production's own numbers, or its time.
 */
describe("what the filter reads on many records", () => {
  const MANY = 3_000;
  const LINKS_EACH = 4;
  const BIG = randomUUID();

  beforeAll(async () => {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1,'big','Big','kind','system','workspace',true,'{}'::jsonb,null)`,
      [BIG]
    );
    const made = (profile: string, type: string) =>
      q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status)
         select md5($4::text || n::text)::uuid, $1::text, $2::uuid, $3::uuid, $4::text, 't', '{}'::jsonb, '{}'::jsonb, 'shipped'
         from generate_series(1, ${MANY}) n`,
        [OWNER, SPACE, profile, type]
      );
    await made(BIG, "big");
    await made(CHANGE, "change");
    // Half of the apps have links; half of those links are kept in no space.
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type)
       select gen_random_uuid(), $1::text, case when l % 2 = 0 then $2::uuid end,
              md5('change' || (1 + (n * 7 + l * 131) % ${MANY})::text)::uuid,
              md5('big' || (1 + n % ${MANY / 2})::text)::uuid, 'entity', 'entity', 'ships'
       from generate_series(1, ${MANY}) n, generate_series(1, ${LINKS_EACH}) l`,
      [OWNER, SPACE]
    );
    await h.client!.exec(`
      create index on relations (source_entity_id);
      create index on relations (target_entity_id);
      create index on relations (workspace_id);
      create index on relations (type);
      create index on entities (profile_id);
      create index on entities (workspace_id);
      create index on entities (home_workspace_id);
      create index on entity_facets (entity_id) where deleted_at is null;
      analyze;`);
  }, 120_000);

  /** Rows of `entities` and `relations` a plan went through, kept or not. */
  const rowsRead = (n: PlanNode): number =>
    (["entities", "relations"].includes(n["Relation Name"] ?? "")
      ? (n["Actual Rows"] + (n["Rows Removed by Filter"] ?? 0)) *
        n["Actual Loops"]
      : 0) + (n.Plans ?? []).reduce((sum, c) => sum + rowsRead(c), 0);

  it.each([
    ["a full key", KEY_ID],
    ["a key held to one space", SPACE_KEY],
    ["a key held to some permissions", READ_KEY],
  ])(
    "%s: no more than its records and links, many times over",
    async (_who, key) => {
      askWith(key);
      for (const operator of ["is_not_empty", "is_empty"]) {
        const sent = vi.spyOn(h.client!, "query");
        const res = await get(
          "&profileSlug=big",
          relation(operator, shippedChange)
        );
        const calls = sent.mock.calls.filter(([sql]) =>
          sql.includes("relation_filter_other")
        );
        sent.mockRestore();
        expect(res.status, await res.clone().text()).toBe(200);
        // The page and its total.
        expect(calls.length).toBeGreaterThanOrEqual(2);
        for (const [sql, params] of calls) {
          const { rows } = await q(
            `explain (analyze, format json) ${sql}`,
            params
          );
          const raw = Object.values(rows[0]!)[0];
          const [top] = (typeof raw === "string" ? JSON.parse(raw) : raw) as [
            { Plan: PlanNode },
          ];
          const read = rowsRead(top.Plan);
          // The plan was read at all.
          expect(read).toBeGreaterThan(0);
          // Once per pair would be 3 000 x 6 000 = 18 million.
          const size = 2 * MANY + MANY * LINKS_EACH;
          expect(read, JSON.stringify(top.Plan).slice(0, 4_000)).toBeLessThan(
            40 * size
          );
        }
      }
    },
    120_000
  );
});
