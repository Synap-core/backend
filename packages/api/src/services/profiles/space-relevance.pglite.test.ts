/**
 * How a kind matters to a space, on PGlite: the REAL facts statement, the REAL
 * floors and grant hook, the REAL list procedure (`profiles.list`) and the two
 * REAL ordered doors (Hub REST `GET /profiles`, MCP `synap_list_profiles`).
 *
 * The space HERE and one kind per fact, each named for the fact that decides
 * it, so a dropped leg turns exactly its own kind to "other":
 *   own    homed-here, shared-here (space_access), overlaid, produced (intent),
 *          worked (its playbook's subject), made (its playbook's stage output),
 *          lent (subject of a playbook another space shared with it), handed
 *          (subject of a POD-WIDE playbook shared with it);
 *   used   held (a record homed here), filed (a shared record filed for it),
 *          viewed (a view of it scoped to the kind);
 *   other  everywhere (subject of a POD-WIDE playbook), next-door (records,
 *          a view and an overlay of ANOTHER space), untouched;
 *   untold hat (a role).
 *
 * Then: every door returns the same kinds before and after; an "other" kind
 * still creates; the read costs the same for a few kinds and for 200; a key that
 * withholds a fact is never told "other".
 *
 * Stubbed: `db` → PGlite; governance, audit, events and side effects of the
 * create. Not seen: production Postgres plans.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: "event" }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/permission-check.js", async (orig) => ({
  ...(await orig<typeof import("../../utils/permission-check.js")>()),
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../utils/audit-log.js", async (orig) => ({
  ...(await orig<typeof import("../../utils/audit-log.js")>()),
  auditLog: vi.fn(),
}));
vi.mock("../../utils/split-brain-service.js", async (orig) => ({
  ...(await orig<typeof import("../../utils/split-brain-service.js")>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../routers/hub-protocol/rest/_shared.js", async (orig) => ({
  ...(await orig<
    typeof import("../../routers/hub-protocol/rest/_shared.js")
  >()),
  getCaller: async () => hubCaller,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
// Registers the grant read provider the floors call (as the API does at load).
import "../../access/grant-read.js";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { profilesRouter } from "../../routers/profiles.js";
import { entitiesRouter } from "../../routers/entities.js";
import { registerProfilesRoutes } from "../../routers/hub-protocol/rest/profiles.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { readHandlers } from "../../routers/mcp/handlers/read.js";
import { orderProfilesForSpace } from "./order-for-space.js";
import { withKindRelevance } from "./space-relevance.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const HERE = randomUUID();
const NEXT = randomUUID();
const BOBS = randomUUID(); // a space ALICE is not in

const OWN = [
  "handed",
  "homed-here",
  "lent",
  "made",
  "overlaid",
  "produced",
  "shared-here",
  "worked",
];
const USED = ["filed", "held", "viewed"];
const OTHER = ["everywhere", "next-door", "untouched"];
const ROLE = "hat";
const ALL = [...OWN, ...USED, ...OTHER, ROLE];
const idOf = new Map(ALL.map((slug) => [slug, randomUUID()]));

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Row = {
  id: string;
  slug: string;
  displayName: string;
  workspaceId: string | null;
  relevance?: string;
};

const trpc = (workspaceId: string | null = HERE) =>
  profilesRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    workspaceId,
  } as never);
/** The Hub caller's `listProfiles`: the same procedure, as the real one. */
const hubCaller = {
  profiles: {
    listProfiles: (i: { workspaceId?: string }) =>
      trpc(i.workspaceId ?? null).list(),
  },
};
const listed = async () => (await trpc().list()).profiles as unknown as Row[];
const labels = (rows: Row[]) =>
  Object.fromEntries(rows.map((r) => [r.slug, r.relevance]));
const EXPECTED = {
  ...Object.fromEntries(OWN.map((s) => [s, "own"])),
  ...Object.fromEntries(USED.map((s) => [s, "used"])),
  ...Object.fromEntries(OTHER.map((s) => [s, "other"])),
  [ROLE]: undefined,
};

async function rest(query = ""): Promise<unknown> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read"]);
    c.set("userId", ALICE);
    await next();
  });
  registerProfilesRoutes(app);
  const res = await app.request(
    `/profiles?userId=${ALICE}&workspaceId=${HERE}${query}`
  );
  expect(res.status).toBe(200);
  return res.json();
}

async function mcp(args: Record<string, unknown>) {
  const res = await readHandlers.synap_list_profiles!({
    toolName: "synap_list_profiles",
    args: { workspaceId: HERE, ...args },
    userId: ALICE,
    apiKeyScopes: ["mcp.read"],
    caller: hubCaller,
    lensCaller: {},
    workspaceAccessible: true,
  } as never);
  return JSON.parse((res.content[0] as { text: string }).text) as {
    profiles: Row[];
    total: number;
    nextOffset?: number;
  };
}

const playbook = (
  ws: string | null,
  slot: { subject?: string; makes?: string }
) => {
  const id = randomUUID();
  return q(
    `insert into playbooks (id, created_by, workspace_id, name, goal_template, status, subject_profile, expected_outputs, stages)
     values ($1,$2,$3,'P','g','active',$4::jsonb,'[]'::jsonb,$5::jsonb)`,
    [
      id,
      ALICE,
      ws,
      slot.subject ? JSON.stringify({ profileSlug: slot.subject }) : null,
      JSON.stringify(
        slot.makes
          ? [{ key: "s", expectedOutputs: [{ key: "o", kind: slot.makes }] }]
          : []
      ),
    ]
  ).then(() => id);
};
const record = (slug: string, ws: string | null, home?: string) =>
  q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,$4,$5,$6,'R','{}'::jsonb,'{}'::jsonb)`,
    [randomUUID(), ALICE, ws, home ?? null, idOf.get(slug), slug]
  );
const view = (slug: string, ws: string) =>
  q(
    `insert into views (id, workspace_id, user_id, type, category, name, scope_profile_ids)
     values ($1,$2,$3,'table','structured','V',ARRAY[$4]::uuid[])`,
    [randomUUID(), ws, ALICE, idOf.get(slug)]
  );
const overlay = (slug: string, ws: string) =>
  q(
    `insert into property_defs (id, slug, value_type, constraints, ui_hints, workspace_id, profile_id)
     values ($1,'extra','string','{}'::jsonb,'{}'::jsonb,$2,$3)`,
    [randomUUID(), ws, idOf.get(slug)]
  );

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [ALICE, BOB])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  for (const [ws, owner, settings] of [
    [HERE, ALICE, { intent: { label: "Gigs", produces: ["produced"] } }],
    [NEXT, ALICE, {}],
    [BOBS, BOB, { intent: { label: "X", produces: ["untouched"] } }],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,'W',$2,'team',$3::jsonb)`,
      [ws, owner, JSON.stringify(settings)]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  // Every kind is pod-wide (`system`) but the one homed here, so all are
  // listed in every space: the point of the rule.
  for (const slug of ALL)
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, origin)
       values ($1,$2,$2,$3,$4,'pod',$5,true,'{}'::jsonb,'core')`,
      [
        idOf.get(slug),
        slug,
        slug === ROLE ? "role" : "kind",
        slug === "homed-here" ? "workspace" : "system",
        slug === "homed-here" ? HERE : null,
      ]
    );

  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
    [idOf.get("shared-here"), HERE]
  );
  await overlay("overlaid", HERE);
  await playbook(HERE, { subject: "worked" });
  await playbook(HERE, { makes: "made" });
  const lent = await playbook(NEXT, { subject: "lent" });
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('playbook',$1,$2)`,
    [lent, HERE]
  );
  await record("held", HERE);
  await record("filed", null, HERE);
  await view("viewed", HERE);

  await playbook(null, { subject: "everywhere" });
  const handed = await playbook(null, { subject: "handed" });
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('playbook',$1,$2)`,
    [handed, HERE]
  );
  await record("next-door", NEXT);
  await record("next-door", null, NEXT);
  await view("next-door", NEXT);
  await overlay("next-door", NEXT);
  await playbook(NEXT, { subject: "next-door" });
}, 120_000);

describe("the facts of one space", () => {
  it("each fact makes its own kind own or used; a pod-wide playbook makes none", async () => {
    const read = await withKindRelevance(
      { userId: ALICE },
      HERE,
      await listed()
    );
    expect(read.relevanceError).toBeUndefined();
    expect(labels(read.profiles)).toEqual(EXPECTED);
  });

  it("costs the same number of queries for a few kinds and for 200", async () => {
    const rows = await listed();
    const many = Array.from({ length: 200 }, (_, i) => ({
      ...rows[i % rows.length]!,
      id: randomUUID(),
    }));
    const count = async (list: Row[]) => {
      const spy = vi.spyOn(h.client!, "query");
      await withKindRelevance({ userId: ALICE }, HERE, list);
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return n;
    };
    // The spaces the person reads, then the facts.
    expect(await count(rows)).toBe(2);
    expect(await count(many)).toBe(2);
  });

  it("a space the person cannot read says nothing: no label, not `other`", async () => {
    const read = await withKindRelevance({ userId: ALICE }, BOBS, [
      { id: idOf.get("untouched"), slug: "untouched", workspaceId: null },
    ]);
    expect(read.profiles[0]).not.toHaveProperty("relevance");
  });

  it("a failed read is said, keeps every row and still leads with the homed kind", async () => {
    const rows = await listed();
    const spy = vi
      .spyOn(h.client!, "query")
      .mockRejectedValue(new Error("down"));
    const failed = await orderProfilesForSpace({ userId: ALICE }, HERE, rows);
    spy.mockRestore();
    expect(failed.relevanceError).toBeDefined();
    expect(failed.profiles[0]!.slug).toBe("homed-here");
    expect(failed.profiles).toHaveLength(rows.length);
    for (const p of failed.profiles) expect(p).not.toHaveProperty("relevance");
  });
});

describe("a key bounded by a grant", () => {
  const underIn = async (
    workspaceIds: string[] | null,
    permissions: string[]
  ) => {
    const rows = await listed();
    const grant = {
      scopes: [
        { permissions, workspaceIds, projectIds: null, entityIds: null },
      ],
      clientId: null,
    } as KeyGrant;
    return labels(
      (
        await runWithGrant(grant, () =>
          withKindRelevance({ userId: ALICE }, HERE, rows)
        )
      ).profiles
    );
  };

  const under = (...permissions: string[]) => underIn(null, permissions);

  it("pinned to this space, it does not read the playbook lent to it: nothing is `other`", async () => {
    const got = await underIn(
      [HERE],
      ["entity.read", "playbook.read", "view.read"]
    );
    expect(got).toMatchObject({ worked: "own", held: "used", filed: "used" });
    expect(got.lent).toBeUndefined();
    expect(Object.values(got)).not.toContain("other");
  });

  it("reading every fact, it is told what the person is", async () => {
    expect(await under("entity.read", "playbook.read", "view.read")).toEqual(
      EXPECTED
    );
  });

  it("without the playbooks, their kinds are untold and nothing is `other`", async () => {
    const got = await under("entity.read", "view.read");
    expect(got.worked).toBeUndefined();
    expect(got.untouched).toBeUndefined();
    expect(got.produced).toBe("own");
    expect(Object.values(got)).not.toContain("other");
  });

  it("without the views, nothing is `other`", async () => {
    const got = await under("entity.read", "playbook.read");
    expect(got.viewed).toBeUndefined();
    expect(Object.values(got)).not.toContain("other");
  });

  it("reading one kind's records, only that kind can be `other`", async () => {
    const got = await under(
      "entity.untouched.read",
      "playbook.read",
      "view.read"
    );
    expect(got.untouched).toBe("other");
    expect(got.held).toBeUndefined();
    expect(got["next-door"]).toBeUndefined();
  });
});

describe("the doors: same kinds, labelled, own then used then the rest", () => {
  // The role is untold, so it sorts among the others, by name.
  const ORDER = [...OWN, ...USED, ...[...OTHER, ROLE].sort()];

  it("Hub REST GET /profiles, digest and full", async () => {
    const digest = (await rest()) as Row[];
    expect(digest.map((p) => p.slug)).toEqual(ORDER);
    expect(labels(digest)).toEqual(EXPECTED);
    const full = (await rest("&detail=full")) as { profiles: Row[] };
    expect(full.profiles.map((p) => p.slug)).toEqual(ORDER);
    expect(labels(full.profiles)).toEqual(EXPECTED);
  });

  it("MCP synap_list_profiles, across pages", async () => {
    const seen: Row[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const body = await mcp({ limit: 4, offset });
      expect(body.total).toBe(ALL.length);
      seen.push(...body.profiles);
      offset = body.nextOffset;
    }
    expect(seen.map((p) => p.slug)).toEqual(ORDER);
    expect(labels(seen)).toEqual(EXPECTED);
  });

  it("tRPC profiles.list: the label only when asked, in the read's own order", async () => {
    const plain = await listed();
    for (const p of plain) expect(p).not.toHaveProperty("relevance");
    const asked = (await trpc().list({ relevance: true }))
      .profiles as unknown as Row[];
    expect(asked.map((p) => p.id)).toEqual(plain.map((p) => p.id));
    expect(labels(asked)).toEqual(EXPECTED);
    // No space, nothing to matter to.
    const pod = (await trpc(null).list({ relevance: true }))
      .profiles as unknown as Row[];
    expect(pod.length).toBeGreaterThan(0);
    for (const p of pod) expect(p).not.toHaveProperty("relevance");
  });
});

describe("kinds an extension that is off hides", () => {
  const setPacks = (packs: unknown[]) =>
    q(
      `update workspaces set settings = settings || jsonb_build_object('template', $2::jsonb) where id = $1`,
      [
        HERE,
        JSON.stringify({
          slug: "t",
          version: null,
          state: "active",
          at: "",
          packs,
        }),
      ]
    );
  const app = () => {
    const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    a.use("/*", async (c, next) => {
      c.set("scopes", ["hub-protocol.read"]);
      c.set("userId", ALICE);
      await next();
    });
    registerProfilesRoutes(a);
    return a.request(`/profiles?userId=${ALICE}&workspaceId=${HERE}`);
  };

  it("both agent doors say how many, over the whole list; nothing off says nothing", async () => {
    await setPacks([
      {
        slug: "gigs",
        version: null,
        installedAt: "",
        off: {
          at: "t",
          by: ALICE,
          // One of them is not a kind this list has.
          hidden: { kinds: ["held", "filed", "gone"], views: [] },
          paused: { playbooks: [], automations: [] },
          removed: { homeBlocks: [], sidebarItems: [], actionButtons: [] },
        },
      },
    ]);
    const page = (await mcp({ limit: 1 })) as unknown as {
      hiddenKinds?: string;
    };
    expect(page.hiddenKinds).toContain("2 of the kinds listed are hidden");
    const res = await app();
    expect(res.headers.get("X-Synap-Hidden-Kinds")).toBe("2");
    expect(await res.json()).toHaveLength(ALL.length);

    await setPacks([]);
    expect(await mcp({})).not.toHaveProperty("hiddenKinds");
    expect((await app()).headers.get("X-Synap-Hidden-Kinds")).toBeNull();
  });
});

describe("`other` blocks nothing", () => {
  it("a kind that is `other` here still creates here, and is then `used`", async () => {
    const res = (await entitiesRouter
      .createCaller({
        authenticated: true,
        userId: ALICE,
        workspaceId: HERE,
      } as never)
      .create({
        profileSlug: "untouched",
        title: "First one",
        targetWorkspaceId: HERE,
      } as never)) as { id: string };
    const { rows } = await q<{ workspace_id: string; profile_id: string }>(
      `select workspace_id, profile_id from entities where id = $1`,
      [res.id]
    );
    expect(rows).toEqual([
      { workspace_id: HERE, profile_id: idOf.get("untouched") },
    ]);
    const read = await withKindRelevance(
      { userId: ALICE },
      HERE,
      await listed()
    );
    expect(labels(read.profiles).untouched).toBe("used");
  });
});
