/**
 * Per-mode diagnose for a key the grant FENCES (phase 2a): the REAL adapters
 * against real SQL (PGlite), through `diagnoseRouter`, two grants side by side.
 *
 * Rows rule out:
 *  - a fenced key counting proposals, sessions or playbook runs its grant does
 *    not read (the review queue, the session class, the run feed);
 *  - a key without `<subject>.read` told 0 instead of "withheld";
 *  - a refused mode answered, or refused with advice that does not name the
 *    mode and the modes the key may use;
 *  - a granted space and a ghost space answered in different shapes;
 *  - the unfenced answer changed.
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
import { readHandlers } from "../../routers/mcp/handlers/read.js";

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

const reader = { userId: ALICE };
void reader;
const WS_GHOST = "12121212-1212-4212-8212-121212121212";
const S_WS = "a0000000-0000-4000-8000-000000000001";
const S_OTHER = "a0000000-0000-4000-8000-000000000002";
const PR_WS = "b0000000-0000-4000-8000-000000000001";
const PR_OTHER = "b0000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  for (const ws of [WS, WS, WS_OTHER]) {
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, created_at, dedup_hash)
       values (gen_random_uuid(),$1,'entity',gen_random_uuid()::text,'create','{}'::jsonb,'pending',$2,now(),'same-change')`,
      [ws, ALICE]
    );
  }
  for (const [id, ws] of [
    [S_WS, WS],
    [S_OTHER, WS_OTHER],
  ]) {
    await q(
      `insert into focus_sessions (id, workspace_id, user_id, title, goal, status, metadata, started_at, created_at, updated_at)
       values ($1,$2,$3,'a session','g','active','{}'::jsonb,now(),now(),now())`,
      [id, ws, ALICE]
    );
  }
  const pb = (await q<{ id: string }>(`select id from playbooks limit 1`))
    .rows[0]!.id;
  for (const [id, ws] of [
    [PR_WS, WS],
    [PR_OTHER, WS_OTHER],
  ]) {
    await q(
      `insert into playbook_runs (id, workspace_id, playbook_id, executor, status, started_at)
       values ($1,$2,$3,'is-agent','running',now())`,
      [id, ws, pb]
    );
  }
});

const scope = (permissions: string[], workspaceIds: string[]) => ({
  permissions,
  workspaceIds,
  projectIds: null,
  entityIds: null,
});
const grantOf = (permissions: string[], ...spaces: string[]) =>
  ({ scopes: [scope(permissions, spaces)], clientId: null }) as KeyGrant;
const READS = ["proposal.read", "session.read", "playbook.read"];
const run = (g: KeyGrant | null, input: Record<string, unknown>) => {
  clearSpaceContractCache();
  const go = () =>
    diagnoseRouter({ userId: ALICE, ...input } as Parameters<
      typeof diagnoseRouter
    >[0]);
  return g ? runWithGrant(g, go) : go();
};
const pending = (r: unknown) =>
  (r as { detail: { pending: number } }).detail.pending;
const idsOf = (rows: Array<{ id: string }>) => rows.map((x) => x.id).sort();

describe("type proposal: a fenced key counts only the proposals its grant reads", () => {
  it("two grants, two counts; the unfenced key counts all", async () => {
    expect(pending(await run(grantOf(READS, WS), { type: "proposal" }))).toBe(
      2
    );
    expect(
      pending(await run(grantOf(READS, WS_OTHER), { type: "proposal" }))
    ).toBe(1);
    expect(pending(await run(null, { type: "proposal" }))).toBe(3);
  });
  it("a grant on a space with no proposals answers in the same shape as a granted one", async () => {
    const granted = await run(grantOf(READS, WS), { type: "proposal" });
    const ghost = await run(grantOf(READS, WS_GHOST), { type: "proposal" });
    expect(pending(ghost)).toBe(0);
    expect(Object.keys(ghost as object).sort()).toEqual(
      Object.keys(granted as object).sort()
    );
    expect(Object.keys((ghost as { detail: object }).detail).sort()).toEqual(
      Object.keys((granted as { detail: object }).detail).sort()
    );
  });
  it("a key that does not read proposals is told WITHHELD, never 0", async () => {
    const r = (await run(grantOf(["session.read"], WS), {
      type: "proposal",
    })) as { summary: string; detail: Record<string, unknown> };
    expect(r.detail.withheld).toBe(true);
    expect(r.detail).not.toHaveProperty("pending");
    expect(r.summary).toMatch(/Withheld/);
  });
});

describe("type session and the run feeds", () => {
  it("type session lists only the sessions the grant reads", async () => {
    for (const [space, id] of [
      [WS, S_WS],
      [WS_OTHER, S_OTHER],
    ] as const) {
      const r = (await run(grantOf(READS, space), {
        type: "session",
      })) as unknown as {
        detail: { running: Array<{ id: string }> };
      };
      expect(idsOf(r.detail.running)).toEqual([id]);
    }
  });
  it("flowType session and playbook list only what the grant reads; the unfenced key lists both", async () => {
    const feed = async (g: KeyGrant | null, flowType: string) =>
      idsOf(
        ((await run(g, { flowType })) as { runs: Array<{ id: string }> }).runs
      );
    expect(await feed(grantOf(READS, WS), "session")).toEqual([S_WS]);
    expect(await feed(grantOf(READS, WS), "playbook")).toEqual([PR_WS]);
    expect(await feed(grantOf(READS, WS_OTHER), "playbook")).toEqual([
      PR_OTHER,
    ]);
    expect(await feed(null, "playbook")).toEqual([PR_WS, PR_OTHER].sort());
  });
  it("a feed the key cannot read is withheld, not empty", async () => {
    const r = await run(grantOf(["proposal.read"], WS), {
      flowType: "playbook",
    });
    expect(r).toHaveProperty("error");
    expect((r as { error: string }).error).toMatch(/Withheld/);
  });
});

describe("no arguments: a summary over what the grant reads", () => {
  it("counts what the grant reads and withholds what it does not", async () => {
    const r = (await run(
      grantOf(["proposal.read", "session.read"], WS),
      {}
    )) as unknown as {
      mode: string;
      detail: {
        proposals: { detail: { pending: number } };
        sessions: { detail: { running: unknown[] } };
      };
    };
    expect(r.mode).toBe("granted-summary");
    expect(r.detail.proposals.detail.pending).toBe(2);
    expect(r.detail.sessions.detail.running).toHaveLength(1);
    const noSessions = (await run(grantOf(["proposal.read"], WS), {})) as {
      detail: { sessions: { detail: Record<string, unknown> } };
    };
    expect(noSessions.detail.sessions.detail.withheld).toBe(true);
  });
});

describe("type entity answers a fenced key its static pointer", () => {
  it("reads nothing", async () => {
    const r = (await run(grantOf(READS, WS), { type: "entity" })) as {
      summary: string;
    };
    expect(r.summary).toMatch(/per-object/);
  });
});

const clusters = (r: unknown) =>
  (r as { detail: { duplicateClusters: Array<{ count: number }> } }).detail
    .duplicateClusters;
const mineOutside = (r: unknown) =>
  (r as { detail: { mineOutsideLens: number } }).detail.mineOutsideLens;
const pinned = (
  permissions: string[],
  extra: { entityIds?: string[]; projectIds?: string[] }
) =>
  ({
    scopes: [
      {
        permissions,
        workspaceIds: [WS],
        projectIds: extra.projectIds ?? null,
        entityIds: extra.entityIds ?? null,
      },
    ],
    clientId: null,
  }) as KeyGrant;

describe("duplicate clusters and 'mine' are counted over what the grant reads", () => {
  // The three pending proposals share one dedup hash: two sit in WS, one in
  // WS_OTHER. One pod-wide cluster of 3, but only 2 inside WS and 1 inside
  // WS_OTHER (a lone row is no cluster).
  it("a twin pair is counted only for the rows the grant reads", async () => {
    expect(clusters(await run(null, { type: "proposal" }))[0]!.count).toBe(3);
    expect(
      clusters(await run(grantOf(READS, WS), { type: "proposal" }))[0]!.count
    ).toBe(2);
    expect(
      clusters(await run(grantOf(READS, WS_OTHER), { type: "proposal" }))
    ).toEqual([]);
  });
  it("'mine' is bounded too: nothing of yours sits 'outside the lens' because of the grant", async () => {
    expect(
      mineOutside(await run(grantOf(READS, WS), { type: "proposal" }))
    ).toBe(0);
  });
});

describe("a scope that holds the permission but reaches nothing says so, never a bare none", () => {
  const OF = /Of what this key reads/;
  it.each([
    [
      "entity-pinned",
      pinned(["proposal.read", "session.read", "playbook.read"], {
        entityIds: [S_WS],
      }),
    ],
    [
      "project-pinned",
      pinned(["proposal.read", "session.read", "playbook.read"], {
        projectIds: ["88888888-8888-4888-8888-888888888888"],
      }),
    ],
  ])("%s proposal.read and session.read", async (_n, g) => {
    for (const input of [{ type: "proposal" }, { type: "session" }, {}]) {
      const r = (await run(g, input)) as { summary: string; detail: unknown };
      expect(r.summary, JSON.stringify(input)).toMatch(OF);
    }
    const feed = (await run(g, { flowType: "playbook" })) as {
      scope: string;
      runs: unknown[];
    };
    expect(feed.scope).toMatch(/of what this key's grant reads/);
    expect(feed.runs).toEqual([]);
  });
  it("a sessions class over a granted space says it too", async () => {
    const r = (await run(grantOf(READS, WS), { type: "session" })) as {
      summary: string;
    };
    expect(r.summary).toMatch(OF);
  });
  it("a granted space and a ghost space answer sessions in one shape", async () => {
    const granted = await run(grantOf(READS, WS), { type: "session" });
    const ghost = await run(grantOf(READS, WS_GHOST), { type: "session" });
    const shape = (x: unknown) =>
      JSON.stringify(x, (_k, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.keys(v).sort()
          : Array.isArray(v)
            ? "rows"
            : typeof v
      );
    expect(shape(ghost)).toBe(shape(granted));
  });
});

describe("a fenced feed carries only the fields the grant bounds", () => {
  it("no project, subject, room, replay or where; the unfenced feed keeps them", async () => {
    const fenced = (await run(grantOf(READS, WS), {
      flowType: "playbook",
    })) as unknown as {
      runs: Array<Record<string, unknown>>;
    };
    expect(fenced.runs).toHaveLength(1);
    for (const k of [
      "projectId",
      "subjectEntityId",
      "channelId",
      "replayOf",
      "correlationId",
      "where",
      "summary",
      "error",
    ])
      expect(fenced.runs[0], k).not.toHaveProperty(k);
    expect(Object.keys(fenced.runs[0]!).sort()).toEqual(
      [
        "completedAt",
        "flowId",
        "flowName",
        "flowType",
        "id",
        "lastActivityAt",
        "startedAt",
        "status",
        "workspaceId",
      ].sort()
    );
    const open = (await run(null, { flowType: "playbook" })) as unknown as {
      mode: string;
      runs: Array<Record<string, unknown>>;
    };
    expect(open.mode).toBe("run-feed");
    expect(open.runs[0]).toHaveProperty("projectId");
  });
});

describe("garbage arguments through the MCP handler are refused cleanly, never a 500", () => {
  const call = (args: Record<string, unknown>) =>
    runWithGrant(grantOf(READS, WS), () => {
      clearSpaceContractCache();
      const handler = readHandlers.synap_diagnose;
      if (!handler) throw new Error("synap_diagnose has no handler");
      return handler({
        toolName: "synap_diagnose",
        args,
        userId: ALICE,
        apiKeyScopes: ["mcp.read"],
        agentUserId: undefined,
      } as unknown as Parameters<typeof handler>[0]);
    });
  it.each([
    ["flowType foo", { flowType: "foo" }],
    ["flowType array", { flowType: ["session"] }],
    ["flowType constructor", { flowType: "constructor" }],
    ["flowType __proto__", { flowType: "__proto__" }],
    ["type array", { type: ["proposal"] }],
    ["type toString", { type: "toString" }],
    ["type object", { type: { a: 1 } }],
  ])("%s", async (_n, args) => {
    const err = await call(args).then(
      () => null,
      (e: Error) => e
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("not a mode this key can use");
    expect((err as Error).message).not.toContain("undefined");
    expect((err as Error).message).toContain("Your key can diagnose:");
  });
  it("a string limit and a non-string id/workspaceId do not crash", async () => {
    await expect(
      call({ flowType: "session", limit: "5" })
    ).resolves.toBeDefined();
    await expect(call({ id: ["x"] })).rejects.toThrow(/not a mode/);
    await expect(
      call({ type: "proposal", workspaceId: ["x"] })
    ).resolves.toBeDefined();
  });
});

describe("every other mode is refused with a message that names it and what the key may use", () => {
  it.each([
    ["type agent", { type: "agent" }, /type "agent"/],
    ["type capability", { type: "capability" }, /type "capability"/],
    ["type run", { type: "run" }, /type "run"/],
    ["type workspace", { type: "workspace" }, /type "workspace"/],
    ["type usage", { type: "usage" }, /type "usage"/],
    [
      "type work",
      { type: "work" },
      /type "work" reads pod-wide health numbers, which no grant bounds yet/,
    ],
    [
      "type reactions",
      { type: "reactions" },
      /type "reactions" reads pod-wide health numbers, which no grant bounds yet/,
    ],
    ["agentId", { agentId: "a1" }, /agentId/],
    ["runId", { runId: "r1", flowType: "playbook" }, /runId/],
    [
      "flowType automation",
      { flowType: "automation" },
      /flowType "automation"/,
    ],
    ["flowType capture", { flowType: "capture" }, /flowType "capture"/],
    ["flowType chat", { flowType: "chat" }, /flowType "chat"/],
    ["a feed with no flowType", { flowId: "x" }, /without flowType/],
  ])("%s", async (_n, input, names) => {
    const err = await run(grantOf(READS, WS), input).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    const m = (err as Error).message;
    expect(m).toMatch(names);
    expect(m).toContain("Your key can diagnose:");
    expect(m).toContain('type "proposal"');
    expect(m).toContain('flowType "session"');
    expect(m).toContain("a space its grant names");
  });
});
