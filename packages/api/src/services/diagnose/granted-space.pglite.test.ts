/**
 * A key the grant FENCES may diagnose the space its grant NAMES, and nothing
 * else: the REAL adapters (contract read, playbooks, properties, ignores)
 * against real SQL (PGlite), through `diagnoseRouter`.
 *
 * Rows rule out:
 *  - a granted space not answered (the founder's bug: GRANT_DOOR_UNSUPPORTED);
 *  - a space the grant does not name, or the person cannot see, answered
 *    differently from an id that is nothing (an existence oracle);
 *  - a project-only or pod-wide-read grant (names no space) reading a space;
 *  - the fenced answer carrying a sibling's name or id, the pod-scoped share,
 *    entity counts or kinds (not bounded by the grant);
 *  - a whole-pod mode (health, class, agent, run, flow feed) answering a
 *    fenced key;
 *  - the unfenced answer changed.
 *
 * Cannot see: the Hub and MCP doors (their fence rows live in
 * `access/grant-door-fence.test.ts`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const FINDING = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  const lifecycle = {
    propertySlug: "findingStatus",
    options: [
      { key: "open", category: "open" },
      { key: "fixing", category: "active" },
      { key: "fixed", category: "active" },
      { key: "verified", category: "done" },
      { key: "wont_fix", category: "lost", humanOnly: true },
    ],
    unclassified: [],
    initialStatus: "open",
  };
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    countWorkerPendingApprovals: async () => 0,
    countWorkerPendingApprovalsBulk: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, 0])),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle(profileId: string) {
        return profileId === FINDING ? lifecycle : null;
      }
      async getEffectiveLifecycles(ids: readonly string[]) {
        return new Map(
          ids.map((id) => [id, id === FINDING ? lifecycle : null])
        );
      }
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { clearSpaceContractCache } from "../space-contract/space-start-read.js";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { diagnoseRouter } from "./index.js";
import { fencedIdRefusal } from "./fenced-modes.js";

const ALICE = "user-alice";
const BOB = "user-bob";
const WS = "55555555-5555-4555-8555-555555555555";
const WS_HID = "77777777-7777-4777-8777-777777777777"; // Bob's: Alice cannot see it

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function playbook(o: {
  name: string;
  profileSlug: string | null;
  stages: unknown[];
  guidance?: unknown[];
}) {
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, tools, version, executor, status, subject_profile, guidance, metadata, created_at, updated_at)
     values (gen_random_uuid(),$1,$2,$3,'g','[]','{"kind":"none"}','{}','[]',$4::jsonb,'[]','[]',3,'is-agent','active',$5::jsonb,$6::jsonb,'{}',now(),now())`,
    [
      WS,
      ALICE,
      o.name,
      JSON.stringify(o.stages),
      JSON.stringify(o.profileSlug ? { profileSlug: o.profileSlug } : {}),
      JSON.stringify(o.guidance ?? []),
    ]
  );
}

const REL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_KIND = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function prop(o: {
  slug: string;
  profile: string;
  type?: string;
  relationDefId?: string | null;
  workspaceId?: string | null;
}) {
  const id = (
    await q<{ id: string }>(
      `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints, relation_def_id, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,$3,$4,'{}','{}',$5,now(),now()) returning id`,
      [
        o.slug,
        o.profile,
        o.workspaceId ?? null,
        o.type ?? "entity_id",
        o.relationDefId ?? null,
      ]
    )
  ).rows[0]!.id;
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
    [o.profile, id]
  );
  return id;
}

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Alice',$2,'human'), ($3,'Bob',$4,'human')`,
    [ALICE, "a@x.io", BOB, "b@x.io"]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'finding','finding','kind','workspace'), ($2,'other','other','kind','workspace')`,
    [FINDING, OTHER_KIND]
  );
  await q(
    `insert into relation_defs (id, slug, created_at, updated_at) values ($1,'part_of',now(),now())`,
    [REL]
  );
  const spaces: Array<[string, string, string, unknown]> = [
    [
      WS,
      "Builder",
      ALICE,
      {
        intent: { label: "Product", produces: ["finding"], primary: "finding" },
        onboarding: {
          purpose: "Keep findings moving",
          skills: [
            { slug: "triage", mode: "always" },
            { slug: "voice", mode: "always" },
          ],
          rules: [{ key: "triage-voice" }],
        },
        healthIgnores: {
          "always-on-skills": {
            reason: "voice is the brand's second always-on skill, on purpose",
          },
          "no-such:finding": { reason: "stale" },
        },
      },
    ],
    [WS_OTHER, "Other", ALICE, {}],
    [WS_HID, "Bob's", BOB, {}],
  ];
  for (const [id, name, owner, settings] of spaces) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at) values ($1,$2,$3,$4::jsonb,now(),now())`,
      [id, name, owner, JSON.stringify(settings)]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'owner',now())`,
      [id, owner]
    );
  }
  await playbook({
    name: "Fix a finding",
    profileSlug: "finding",
    guidance: [{ ref: "skill:triage" }],
    stages: [
      { key: "fix", name: "Fix", subjectStatus: " fixing " },
      {
        key: "v",
        name: "Verify",
        subjectStatus: "fixed",
        onApproved: " verified ",
      },
    ],
  });
  await playbook({
    name: "Weekly triage",
    profileSlug: "finding",
    stages: [{ key: "t", name: "Triage", subjectStatus: "shipped" }],
  });
  await playbook({
    name: "Paused daily",
    profileSlug: "finding",
    stages: [],
  });
  await prop({ slug: "duplicateOf", profile: FINDING });
  await prop({ slug: "parent", profile: FINDING, relationDefId: REL });
  await prop({ slug: "title2", profile: FINDING, type: "string" });
  await prop({ slug: "elsewhere", profile: FINDING, workspaceId: WS_OTHER });
  await prop({ slug: "link", profile: OTHER_KIND });
});

const GHOST = "12121212-1212-4212-8212-121212121212";
const P_SEEN = "88888888-8888-4888-8888-888888888888";

const grantOn = (...spaces: string[]) =>
  ({
    scopes: [
      {
        permissions: ["entity.finding.read"],
        workspaceIds: spaces,
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  }) as KeyGrant;
const projectOnly = {
  scopes: [
    {
      permissions: ["entity.finding.read"],
      workspaceIds: null,
      projectIds: [P_SEEN],
      entityIds: null,
    },
  ],
  clientId: null,
} as KeyGrant;
const star = {
  scopes: [
    {
      permissions: ["*"],
      workspaceIds: null,
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: null,
} as KeyGrant;

const diag = (grant: KeyGrant | null, id: string) => {
  clearSpaceContractCache();
  const run = () => diagnoseRouter({ userId: ALICE, id });
  return grant ? runWithGrant(grant, run) : run();
};
// A fenced key's answer for any id that is not a space its grant names: the
// permission said as one (never "not found", live 17 Dec 2026), the same
// whatever is behind the id.
const ghostOf = (id: string) => ({ error: fencedIdRefusal(id) });

describe("diagnose answers a fenced key the health of the space its grant names", () => {
  it("a key granted the space gets that space's health, and only its own row", async () => {
    const r = (await diag(grantOn(WS), WS)) as {
      mode: string;
      kind: string;
      id: string;
      state: Record<string, unknown>;
      why: Record<string, unknown>;
    };
    expect([r.mode, r.kind, r.id]).toEqual(["object", "workspace", WS]);
    expect(r.state.name).toBe("Builder");
    const health = r.state.spaceHealth as { checks?: unknown[] };
    expect(Array.isArray(health.checks)).toBe(true);
    expect(health.checks!.length).toBeGreaterThan(0);
    // Not bounded by the grant: absent, and said so.
    const all = JSON.stringify(r);
    for (const k of [
      "entityCount",
      "profileSlugs",
      "podScoped",
      "overlapsWith",
    ])
      expect(all).not.toContain(k === "overlapsWith" ? k : `"${k}"`);
    expect(all).not.toContain(WS_OTHER);
    expect(all).not.toContain('"Other"');
    expect(r.why.withheld).toBeTruthy();
  });

  it("a key granted only ANOTHER space gets exactly what a ghost id gets", async () => {
    const asked = await diag(grantOn(WS_OTHER), WS);
    expect(asked).toEqual(ghostOf(WS));
    // Same answer, id aside, as an id that is nothing.
    const ghost = await diag(grantOn(WS_OTHER), GHOST);
    expect(JSON.stringify(asked).replace(WS, "<id>")).toBe(
      JSON.stringify(ghost).replace(GHOST, "<id>")
    );
  });

  it("a space the person cannot see reads as absent even when the grant names it", async () => {
    expect(await diag(grantOn(WS_HID), WS_HID)).toEqual(ghostOf(WS_HID));
  });

  it("a project-only grant names no space", async () => {
    expect(await diag(projectOnly, WS)).toEqual(ghostOf(WS));
  });

  it("an id that is not a workspace answers a fenced key as an absent id", async () => {
    expect(await diag(grantOn(WS), FINDING)).toEqual(ghostOf(FINDING));
  });

  it("an object id (a session, a view) is said NOT ALLOWED by id, never 'not found'", async () => {
    const asked = (await diag(grantOn(WS), FINDING)) as { error?: string };
    expect(asked.error).toMatch(
      /^Not allowed by id: a scoped key diagnoses by id only a space its grant names/
    );
    expect(asked.error).toMatch(/synap_get_session/);
    expect(asked.error).not.toMatch(/No diagnosable object found/);
    // A malformed id is still told to pass the full one.
    expect(await diag(grantOn(WS), "433f512b")).toEqual({
      error: `"433f512b" is not a full id — pass the complete UUID (the list tools return it verbatim)`,
    });
  });

  it("an unfenced key (no grant, or a bare *) is answered as before: the whole landscape", async () => {
    for (const g of [null, star]) {
      const r = (await diag(g, WS)) as {
        state: Record<string, unknown>;
        why: Record<string, unknown>;
      };
      expect(r.state).toHaveProperty("entityCount");
      expect(r.state).toHaveProperty("podScoped");
      expect(r.why).toHaveProperty("overlapsWith");
      expect(r.state).toHaveProperty("spaceHealth");
    }
  });
});

const scope = (
  permissions: string[],
  workspaceIds: string[] | null,
  extra: { projectIds?: string[]; entityIds?: string[] } = {}
) => ({
  permissions,
  workspaceIds,
  projectIds: extra.projectIds ?? null,
  entityIds: extra.entityIds ?? null,
});
const grantOf = (...scopes: ReturnType<typeof scope>[]) =>
  ({ scopes, clientId: null }) as KeyGrant;

describe("a space is named for a diagnosis only by an entity-reading scope that covers it whole", () => {
  it("entity read on one space plus document read on another: the other answers as a ghost", async () => {
    const g = grantOf(
      scope(["entity.finding.read"], [WS_OTHER]),
      scope(["document.read"], [WS])
    );
    expect(await diag(g, WS)).toEqual(ghostOf(WS));
  });
  it("an entity-pinned or project-pinned scope on the space covers it whole: not named", async () => {
    expect(
      await diag(
        grantOf(scope(["entity.finding.read"], [WS], { entityIds: [FINDING] })),
        WS
      )
    ).toEqual(ghostOf(WS));
    expect(
      await diag(
        grantOf(scope(["entity.finding.read"], [WS], { projectIds: [P_SEEN] })),
        WS
      )
    ).toEqual(ghostOf(WS));
  });
});

type Check = {
  id: string;
  status: string;
  reason?: string;
  findings: unknown[];
};
const checksOf = (r: unknown): Check[] =>
  (r as { state: { spaceHealth: { checks: Check[] } } }).state.spaceHealth
    .checks;
const PLAYBOOK_DERIVED = [
  "playbook-overlap",
  "playbook-budget",
  "rule-without-reader",
  "status-without-owner",
  "playbook-undeclared-status",
  "produced-vs-declared",
  "outputs-undeclared",
];

describe("the health a fenced key gets says what it could not read", () => {
  it("an entity-only key: every playbook-derived check cannot_tell with the grant reason, never ok", async () => {
    const checks = checksOf(await diag(grantOn(WS), WS));
    for (const id of PLAYBOOK_DERIVED) {
      const c = checks.find((x) => x.id === id)!;
      expect(c.status, id).toBe("cannot_tell");
      expect(c.reason, id).toContain("grant");
      expect(c.findings, id).toEqual([]);
    }
  });
  it("a key that also reads playbooks whole gets them evaluated", async () => {
    const g = grantOf(scope(["entity.finding.read", "playbook.read"], [WS]));
    const checks = checksOf(await diag(g, WS));
    // Overlap stays cannot_tell for ANY fenced key: schedules (workers) are
    // read by no grant seam, so they are said withheld.
    for (const id of PLAYBOOK_DERIVED.filter((x) => x !== "playbook-overlap"))
      expect(checks.find((x) => x.id === id)!.status, id).not.toBe(
        "cannot_tell"
      );
  });
  it("an unfenced key is unchanged: evaluated", async () => {
    const checks = checksOf(await diag(star, WS));
    expect(checks.find((x) => x.id === "playbook-budget")!.status).not.toBe(
      "cannot_tell"
    );
  });
  it("property definitions are listed only for the kinds the key reads", async () => {
    const readsOther = grantOf(scope(["entity.other.read"], [WS]));
    expect(JSON.stringify(await diag(readsOther, WS))).not.toContain(
      "duplicateOf"
    );
    const readsFinding = grantOf(scope(["entity.finding.read"], [WS]));
    expect(JSON.stringify(await diag(readsFinding, WS))).toContain(
      "duplicateOf"
    );
  });
});

describe("a key of limited permissions with no pin covers every space the person reads, if it reads entities", () => {
  const unpinned = (...permissions: string[]) =>
    grantOf(scope(permissions, null));
  it("an unpinned entity-read scope diagnoses any space the person can see", async () => {
    const g = unpinned("entity.finding.read");
    for (const space of [WS, WS_OTHER]) {
      const r = (await diag(g, space)) as { id: string; kind: string };
      expect([r.kind, r.id]).toEqual(["workspace", space]);
    }
  });
  it("the person's floor still applies: a space the person cannot see is a ghost", async () => {
    expect(await diag(unpinned("entity.finding.read"), WS_HID)).toEqual(
      ghostOf(WS_HID)
    );
  });
  it("an unpinned scope without entity read is a ghost (pod-wide subjects only, or documents only)", async () => {
    expect(await diag(unpinned("proposal.read", "session.read"), WS)).toEqual(
      ghostOf(WS)
    );
    expect(await diag(unpinned("document.read"), WS)).toEqual(ghostOf(WS));
  });
  it("an object-pinned or project-pinned scope with no space is a ghost", async () => {
    expect(
      await diag(
        grantOf(scope(["entity.finding.read"], null, { entityIds: [FINDING] })),
        WS
      )
    ).toEqual(ghostOf(WS));
    expect(
      await diag(
        grantOf(scope(["entity.finding.read"], null, { projectIds: [P_SEEN] })),
        WS
      )
    ).toEqual(ghostOf(WS));
  });
  it("a scope pinned to ANOTHER space does not name this one, even beside an unpinned document scope", async () => {
    expect(
      await diag(
        grantOf(
          scope(["entity.finding.read"], [WS_OTHER]),
          scope(["document.read"], null)
        ),
        WS
      )
    ).toEqual(ghostOf(WS));
  });
  it("its health says what it could not read: playbooks are withheld unless the unpinned scope reads them", async () => {
    const entityOnly = checksOf(
      await diag(unpinned("entity.finding.read"), WS)
    );
    expect(entityOnly.find((x) => x.id === "playbook-budget")!.status).toBe(
      "cannot_tell"
    );
    const withPlaybooks = checksOf(
      await diag(unpinned("entity.finding.read", "playbook.read"), WS)
    );
    expect(
      withPlaybooks.find((x) => x.id === "playbook-budget")!.status
    ).not.toBe("cannot_tell");
  });
});

describe("review of the unpinned-scope fix (empty pins, mixed grants, other shapes)", () => {
  const unpinned = (...permissions: string[]) =>
    grantOf(scope(permissions, null));
  it.each([
    ["workspaceIds", { workspaceIds: [] }],
    ["projectIds", { projectIds: [] }],
    ["entityIds", { entityIds: [] }],
  ])("an EMPTY %s pins to nothing: a ghost, never a 500", async (_n, pin) => {
    const g = {
      scopes: [
        {
          permissions: ["entity.read"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
          ...pin,
        },
      ],
      clientId: null,
    } as KeyGrant;
    expect(await diag(g, WS)).toEqual(ghostOf(WS));
  });
  it("a mixed grant: unpinned entity.read beside a write scope pinned to WS names only WS", async () => {
    const g = grantOf(
      scope(["entity.read"], null),
      scope(["entity.finding.update"], [WS])
    );
    expect(((await diag(g, WS)) as { id: string }).id).toBe(WS);
    expect(await diag(g, WS_OTHER)).toEqual(ghostOf(WS_OTHER));
  });
  it("an unpinned * beside a narrower scope (not full access) names every space the person reads", async () => {
    const g = grantOf(scope(["*"], null), scope(["entity.finding.read"], [WS]));
    for (const space of [WS, WS_OTHER])
      expect(((await diag(g, space)) as { id: string }).id).toBe(space);
    expect(await diag(g, WS_HID)).toEqual(ghostOf(WS_HID));
  });
  it("an unpinned WRITE-only scope reads no entity: a ghost", async () => {
    expect(await diag(unpinned("entity.finding.create"), WS)).toEqual(
      ghostOf(WS)
    );
  });
  it("a kind-limited unpinned read names the space, with the kinds limited", async () => {
    const r = await diag(unpinned("entity.other.read"), WS);
    expect((r as { id: string }).id).toBe(WS);
    expect(JSON.stringify(r)).not.toContain("duplicateOf");
  });
  it("a grant with a client id (an app's) is read the same way", async () => {
    const g = {
      scopes: [scope(["entity.finding.read"], null)],
      clientId: "app-1",
    } as KeyGrant;
    expect(((await diag(g, WS)) as { id: string }).id).toBe(WS);
  });
});

describe("every other diagnose mode stays refused for a fenced key", () => {
  const refused = (input: Parameters<typeof diagnoseRouter>[0]) =>
    runWithGrant(grantOn(WS), () => diagnoseRouter(input));
  const MESSAGE = /Your key can diagnose:/;
  it.each([
    ["the workspace landscape", { type: "workspace" as const }],
    ["usage", { type: "usage" as const }],
    ["pod health: work", { type: "work" as const }],
    ["pod health: reactions", { type: "reactions" as const }],
    ["an agent", { agentId: "agent-1" }],
    ["a run", { runId: "r1", flowType: "playbook" as const }],
    ["a run feed of an unbounded ledger", { flowType: "automation" as const }],
    ["an agent beside a granted id", { id: WS, agentId: "agent-1" }],
    [
      "a run beside a granted id",
      { id: WS, runId: "r1", flowType: "playbook" as const },
    ],
  ])("%s", async (_n, extra) => {
    await expect(refused({ userId: ALICE, ...extra })).rejects.toThrow(MESSAGE);
  });
});
