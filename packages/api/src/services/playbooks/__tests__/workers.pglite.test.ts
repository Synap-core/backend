/**
 * `enableWorker` against real SQL (PGlite) — the OVERLAP rule (work model L4).
 *
 *  - refused when the worker is LIVE for the whole space, or for the same
 *    project (another track of it included), with the WORKER_SCOPE_OVERLAP
 *    code and the holder named — asserted on the code, not on "it threw";
 *  - allowed for two DIFFERENT projects;
 *  - a paused space-wide run does not block a project enablement;
 *  - re-enabling an enablement a person disabled turns the SAME rule back on;
 *  - FB2 item 4: the race settles on the SMALLEST live id, a step-back that
 *    did not apply is never reported as a refusal, and RESUME and the
 *    approval of an agent's enable/resume run the same overlap check;
 *  - goals that run R1: `listEnabledWorkers({ trackId })` returns only the
 *    workers enabled ON that goal (two goals of one project), and
 *    `listWorkerViews` reads each one's runs into its health and next run.
 *
 * Mocked, each proven elsewhere: the rule door (a stateful fake that writes
 * the rule row exactly as `createRuleGoverned` stamps it — so the overlap
 * read runs on real rows), project/track filing, the activator pass.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000 });

const h = vi.hoisted(() => ({
  bulkCalls: [] as string[][],
  pending: new Map<string, number>(),
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: { profiles: actual.profiles as never },
  });
  const mocked = {
    ...actual,
    getDb: async () => db,
    // Its SQL is proven in database `worker-enablement.pglite.test.ts`; here
    // it reads the fixture's pending map and records each call.
    countWorkerPendingApprovalsBulk: async (ids: readonly string[]) => {
      h.bulkCalls.push([...ids]);
      return new Map(ids.map((id) => [id, h.pending.get(id) ?? 0]));
    },
    ProfileResolutionService: class {
      async getEffectiveLifecycle() {
        return { propertySlug: "commercialStage" };
      }
    },
  };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});

async function insertRule(input: {
  intent: string;
  scope: unknown;
  sentence?: unknown;
  seed?: unknown;
}): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, user_id, name, category, metadata) values ($1, 'user-1', 'rule', 'rule', $2::jsonb)`,
    [
      id,
      JSON.stringify({
        rule: {
          v: 1,
          intent: input.intent,
          scope: input.scope,
          sentence: input.sentence,
          seed: input.seed,
          behaviours: [],
        },
      }),
    ]
  );
  return id;
}
vi.mock("../../rules/create.js", () => ({
  createRuleGoverned: vi.fn(
    async (input: Parameters<typeof insertRule>[0]) => ({
      status: "created",
      ruleId: await insertRule(input),
      automationIds: [],
    })
  ),
}));
vi.mock("../../rules/update.js", () => ({
  updateRuleGoverned: vi.fn(
    async (input: { ruleId: string; draft?: boolean }) => {
      await h.client!.query(
        input.draft
          ? `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true') where id = $1`
          : `update skills set metadata = metadata #- '{rule,draft}' where id = $1`,
        [input.ruleId]
      );
      return { status: "updated", ruleId: input.ruleId, automationIds: [] };
    }
  ),
}));
vi.mock("../playbook-activators.js", async (importOriginal) => ({
  // NB: `convergeActivatorsAtBoot` calls the module's OWN pass, not this mock.
  ...(await importOriginal<Record<string, unknown>>()),
  applyPlaybookActivators: vi.fn(async () => ({
    status: "applied",
    outcomes: [],
  })),
}));
// The goals' names go through the project_tracks floor (`scopedDb`), proven
// in the access suites; here the floor lets the caller see both goals, and
// every playbook (the playbook floor is proven in move-to-space.pglite).
vi.mock("../../../access/index.js", () => ({
  AccessContext: { from: (a: unknown) => a },
  scopedDb: () => ({
    predicate: () => undefined,
    findMany: async () => [
      { id: "99999999-9999-4999-8999-999999999991", name: "Ship weekly" },
      { id: "99999999-9999-4999-8999-999999999992", name: "Keep docs fresh" },
    ],
  }),
}));
vi.mock("../../projects/load-visible-project.js", () => ({
  loadVisibleProject: vi.fn(async (_db: unknown, id: string) => ({ id })),
}));
vi.mock("../../tracks/tracks-service.js", () => ({
  getTrack: vi.fn(async (id: string) =>
    TRACK_PROJECT[id] ? { id, projectId: TRACK_PROJECT[id] } : null
  ),
  resolveTrackFiling: vi.fn(async (p: { trackId: string }) => ({
    projectId: TRACK_PROJECT[p.trackId],
    trackId: p.trackId,
    trackStage: null,
  })),
}));

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import {
  playbooks,
  skills,
  profiles,
  workspaces,
  workspaceMembers,
  apiKeys,
  podMembers,
  projectMembers,
  users,
  links,
  automations,
  automationRuns,
  proposals,
  focusSessions,
  playbookAutomations,
  db,
  setAutomationStatus,
} from "@synap/database";
import {
  WORKER_SCOPE_OVERLAP,
  assertNoWorkerOverlap,
  enableWorker,
  listEnabledWorkers,
  automationGoalsAndHealth,
  goalRunsOf,
  listWorkerViews,
  playbookGoalsAndHealth,
  setWorkerPaused,
  withPlaybookSchedules,
} from "../workers.js";
import { updateRuleGoverned } from "../../rules/update.js";
import {
  ACTIVATOR_COMPILE_VERSION,
  convergeActivatorsAtBoot,
} from "../playbook-activators.js";
import { createRuleGoverned } from "../../rules/create.js";

const USER = "user-1";
const WS = "55555555-5555-4555-8555-555555555555";
const PB = "66666666-6666-4666-8666-666666666666";
const P1 = "77777777-7777-4777-8777-777777777777";
const P2 = "88888888-8888-4888-8888-888888888888";
const T1 = "99999999-9999-4999-8999-999999999991";
const T2 = "99999999-9999-4999-8999-999999999992";
const TRACK_PROJECT: Record<string, string> = { [T1]: P1, [T2]: P1 };
const KEY = "enters_status:review";

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  for (const t of [
    playbooks,
    skills,
    profiles,
    workspaces,
    workspaceMembers,
    apiKeys,
    podMembers,
    projectMembers,
    users,
    links,
    automations,
    automationRuns,
    proposals,
    focusSessions,
    playbookAutomations,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  // A cron automation's slot Wait follows its status.
  await h.client!.exec(pgliteWaitsDdl());
  await q(`insert into users (id, email) values ($1, 'u@example.test')`, [
    USER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [WS, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values (gen_random_uuid(), 'deal', 'Deal', 'kind', 'workspace')`
  );
  await q(
    `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile)
     values ($1, 'Review', 'active', $2, $3, 'g', $4::jsonb)`,
    [
      PB,
      WS,
      USER,
      JSON.stringify({
        profileSlug: "deal",
        activators: [
          { on: "enters_status", status: "review", mode: "propose" },
        ],
      }),
    ]
  );
});

beforeEach(async () => {
  await h.client!.exec(
    "delete from skills; delete from links; delete from automations; delete from automation_runs; delete from proposals; delete from focus_sessions;"
  );
  vi.mocked(updateRuleGoverned).mockClear();
});

const enable = (o: {
  projectId?: string;
  trackId?: string;
  sessionId?: string;
}) => enableWorker({ userId: USER, playbookId: PB, activatorKey: KEY, ...o });
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { reasonCode?: string; holder?: unknown }) => ({
      code: e.reasonCode ?? "OTHER",
      holder: e.holder,
    })
  );
async function spaceRule(draft: boolean) {
  const id = await insertRule({
    intent: "space",
    scope: { kind: "workspace", workspaceId: WS },
    seed: { template: `playbook-activator:${PB}`, key: KEY, hash: "h" },
  });
  if (draft)
    await q(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true') where id = $1`,
      [id]
    );
  return id;
}

describe("enableWorker — overlap is refused, naming the holder", () => {
  it("LIVE for the whole space → WORKER_SCOPE_OVERLAP (space holder)", async () => {
    const holder = await spaceRule(false);
    expect(await refusal(enable({ projectId: P1 }))).toEqual({
      code: WORKER_SCOPE_OVERLAP,
      holder: {
        ruleId: holder,
        scope: "space",
        projectId: null,
        trackId: null,
        sessionId: null,
      },
    });
    // Refused BEFORE anything was written.
    const { rows } = await q(`select count(*)::int as n from skills`);
    expect((rows[0] as { n: number }).n).toBe(1);
  });

  it("a PAUSED space run does not block a project", async () => {
    await spaceRule(true);
    expect(await enable({ projectId: P1 })).toMatchObject({
      status: "enabled",
    });
  });

  it("the same project twice — and a second track of that project — is refused", async () => {
    const first = await enable({ trackId: T1 });
    expect(first).toMatchObject({ status: "enabled" });
    const again = await refusal(enable({ projectId: P1 }));
    expect(again?.code).toBe(WORKER_SCOPE_OVERLAP);
    expect(again?.holder).toMatchObject({
      scope: "project",
      projectId: P1,
      trackId: T1,
    });
    expect((await refusal(enable({ trackId: T2 })))?.code).toBe(
      WORKER_SCOPE_OVERLAP
    );
  });

  it("two DIFFERENT projects never overlap", async () => {
    expect(await enable({ projectId: P1 })).toMatchObject({
      status: "enabled",
    });
    expect(await enable({ projectId: P2 })).toMatchObject({
      status: "enabled",
    });
    const { rows } = await q(`select count(*)::int as n from skills`);
    expect((rows[0] as { n: number }).n).toBe(2);
  });

  it("re-enabling an enablement a person DISABLED turns the same rule back on", async () => {
    const first = (await enable({ projectId: P1 })) as { ruleId: string };
    await q(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true') where id = $1`,
      [first.ruleId]
    );
    expect(await enable({ projectId: P1 })).toEqual({
      status: "enabled",
      ruleId: first.ruleId,
      reactivated: true,
    });
    const { rows } = await q(`select count(*)::int as n from skills`);
    expect((rows[0] as { n: number }).n).toBe(1);
  });
});

describe("enableWorker — a race past the check", () => {
  it("two enables that both passed the check: the later row steps back to a draft and its caller is refused", async () => {
    // Another process's enable of the same (worker, project) lands between
    // our check and our write — with the SMALLER id, so it is the survivor.
    const RIVAL = "00000000-0000-4000-8000-000000000001";
    vi.mocked(createRuleGoverned).mockImplementationOnce(async (input) => {
      await q(
        `insert into skills (id, user_id, name, category, metadata) values ($1, 'user-1', 'rule', 'rule', $2::jsonb)`,
        [
          RIVAL,
          JSON.stringify({
            rule: {
              v: 1,
              intent: "rival",
              scope: {},
              seed: {
                template: `playbook-worker:${PB}`,
                key: `${KEY}@project:${P1}`,
                hash: "h",
              },
              behaviours: [],
            },
          }),
        ]
      );
      return {
        status: "created",
        ruleId: await insertRule(input as never),
        automationIds: [],
      } as never;
    });
    const out = await refusal(enable({ projectId: P1 }));
    expect(out?.code).toBe(WORKER_SCOPE_OVERLAP);
    expect(out?.holder).toMatchObject({ ruleId: RIVAL });
    const { rows } = await q(
      `select id, (metadata->'rule'->>'draft') as draft from skills order by id`
    );
    expect(rows).toEqual([
      { id: RIVAL, draft: null },
      { id: expect.any(String), draft: "true" },
    ]);
  });
});

/** A live (or paused) project enablement row with a chosen id. */
async function projectRule(id: string, projectId: string, draft = false) {
  await q(
    `insert into skills (id, user_id, name, category, metadata) values ($1, 'user-1', 'rule', 'rule', $2::jsonb)`,
    [
      id,
      JSON.stringify({
        rule: {
          v: 1,
          intent: "rival",
          scope: {},
          seed: {
            template: `playbook-worker:${PB}`,
            key: `${KEY}@project:${projectId}`,
            hash: "h",
          },
          behaviours: [],
          ...(draft ? { draft: true } : {}),
        },
      }),
    ]
  );
  return id;
}

describe("enableWorker — FB2 item 4: the race names the smallest holder", () => {
  it("three concurrent enables (A < ours < C): ours sees A, not C, and steps back", async () => {
    const A = "00000000-0000-4000-8000-000000000001";
    const OURS = "80000000-0000-4000-8000-000000000000";
    const C = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    vi.mocked(createRuleGoverned).mockImplementationOnce(async (input) => {
      // C is written FIRST, so a holder picked in row order is C (> ours).
      await projectRule(C, P1);
      await projectRule(A, P1);
      const ours = input as unknown as {
        intent: string;
        scope: unknown;
        seed: unknown;
      };
      await q(
        `insert into skills (id, user_id, name, category, metadata) values ($1, 'user-1', 'rule', 'rule', $2::jsonb)`,
        [
          OURS,
          JSON.stringify({
            rule: {
              v: 1,
              intent: ours.intent,
              scope: ours.scope,
              seed: ours.seed,
              behaviours: [],
            },
          }),
        ]
      );
      return { status: "created", ruleId: OURS, automationIds: [] } as never;
    });
    const out = await refusal(enable({ projectId: P1 }));
    expect(out?.code).toBe(WORKER_SCOPE_OVERLAP);
    expect(out?.holder).toMatchObject({ ruleId: A });
    const { rows } = await q(
      `select (metadata->'rule'->>'draft') as draft from skills where id = $1`,
      [OURS]
    );
    expect(rows).toEqual([{ draft: "true" }]);
  });

  it("a step-back the rule door did not apply is an error, never an overlap refusal", async () => {
    const RIVAL = "00000000-0000-4000-8000-000000000001";
    vi.mocked(createRuleGoverned).mockImplementationOnce(async (input) => {
      await projectRule(RIVAL, P1);
      return {
        status: "created",
        ruleId: await insertRule(input as never),
        automationIds: [],
      } as never;
    });
    vi.mocked(updateRuleGoverned).mockImplementationOnce(
      async () => ({ status: "proposed", proposalId: "prop-1" }) as never
    );
    const err = await enable({ projectId: P1 }).then(
      () => null,
      (e: { code?: string; reasonCode?: string; message: string }) => e
    );
    expect(err?.reasonCode).toBeUndefined();
    expect(err?.code).toBe("INTERNAL_SERVER_ERROR");
    expect(err?.message).toMatch(/could not step back \(proposed\)/);
  });
});

describe("setWorkerPaused — FB2 item 4: resume runs the overlap check", () => {
  it("resuming the space run while a project runs it is refused, naming the project", async () => {
    const space = await spaceRule(true);
    const p1 = await projectRule("00000000-0000-4000-8000-0000000000aa", P1);
    expect(
      await refusal(
        setWorkerPaused({ userId: USER, ruleId: space, paused: false })
      )
    ).toEqual({
      code: WORKER_SCOPE_OVERLAP,
      holder: {
        ruleId: p1,
        scope: "project",
        projectId: P1,
        trackId: null,
        sessionId: null,
      },
    });
    expect(updateRuleGoverned).not.toHaveBeenCalled();
  });

  it("resuming a project while the space run is live is refused", async () => {
    const space = await spaceRule(false);
    const p1 = await projectRule(randomUUID(), P1, true);
    expect(
      (
        await refusal(
          setWorkerPaused({ userId: USER, ruleId: p1, paused: false })
        )
      )?.holder
    ).toMatchObject({ ruleId: space, scope: "space" });
  });

  it("a resume with nothing else live goes through; pausing never checks", async () => {
    const p1 = await projectRule(randomUUID(), P1, true);
    await projectRule(randomUUID(), P2);
    expect(
      await setWorkerPaused({ userId: USER, ruleId: p1, paused: false })
    ).toEqual({ status: "updated", state: "running" });
    await spaceRule(false);
    expect(
      await setWorkerPaused({ userId: USER, ruleId: p1, paused: true })
    ).toEqual({ status: "updated", state: "paused" });
  });
});

describe("assertNoWorkerOverlap — FB2 item 4: the approval of an agent's enable/resume", () => {
  it("a create's seed for a project the space already runs is refused", async () => {
    await spaceRule(false);
    await expect(
      assertNoWorkerOverlap({
        seed: {
          template: `playbook-worker:${PB}`,
          key: `${KEY}@project:${P1}`,
        },
      })
    ).rejects.toMatchObject({ reasonCode: WORKER_SCOPE_OVERLAP });
  });

  it("an update with no seed reads the rule's own, and leaves the rule itself out", async () => {
    const space = await spaceRule(true);
    expect(await assertNoWorkerOverlap({ ruleId: space })).toBeUndefined();
    await projectRule(randomUUID(), P1);
    await expect(
      assertNoWorkerOverlap({ ruleId: space })
    ).rejects.toMatchObject({
      reasonCode: WORKER_SCOPE_OVERLAP,
    });
  });

  it("a rule that is not a worker's passes", async () => {
    await spaceRule(false);
    expect(
      await assertNoWorkerOverlap({ seed: { template: "pack:x", key: KEY } })
    ).toBeUndefined();
  });
});

describe("listEnabledWorkers — FB2 item 9: a constant number of reads", () => {
  /** A rule's live behaviour: an automation + the activates edge. */
  async function behaviour(ruleId: string, status: string) {
    const automationId = randomUUID();
    await q(
      `insert into automations (id, created_by, name, status) values ($1, $2, 'a', $3)`,
      [automationId, USER, status]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata) values ($1, 'skill', $2, 'automation', $3, 'activates', '{}'::jsonb)`,
      [randomUUID(), ruleId, automationId]
    );
    return automationId;
  }
  function pendingIn(automationId: string, n: number) {
    h.pending.set(automationId, n);
  }
  /** Statements PGlite runs while `fn` does. */
  async function readsDuring(fn: () => Promise<unknown>) {
    const client = h.client as unknown as {
      query: (...a: unknown[]) => Promise<unknown>;
    };
    const real = client.query.bind(client);
    let n = 0;
    client.query = (...a: unknown[]) => {
      n++;
      return real(...a);
    };
    try {
      await fn();
    } finally {
      client.query = real;
    }
    return n;
  }

  it("each row carries its active automation and its pending count", async () => {
    const space = await spaceRule(false);
    const spaceAuto = await behaviour(space, "active");
    await behaviour(space, "archived");
    await pendingIn(spaceAuto, 2);
    const p1 = await projectRule(randomUUID(), P1);
    await behaviour(p1, "archived");
    const paused = await projectRule(randomUUID(), P2, true);
    const rows = await listEnabledWorkers({ userId: USER });
    const by = Object.fromEntries(rows.map((r) => [r.ruleId, r]));
    expect(by[space]).toMatchObject({
      state: "running",
      automationId: spaceAuto,
      pendingApprovals: 2,
    });
    expect(by[p1]).toMatchObject({ automationId: null, pendingApprovals: 0 });
    expect(by[paused]).toMatchObject({ state: "paused", automationId: null });
    expect(
      (await listEnabledWorkers({ userId: USER, liveOnly: true })).map(
        (r) => r.ruleId
      )
    ).toEqual([space]);
  });

  it("five enablements cost the same reads as one (no per-rule query)", async () => {
    h.bulkCalls.length = 0;
    const one = await projectRule(randomUUID(), P1);
    await pendingIn(await behaviour(one, "active"), 1);
    const base = await readsDuring(() => listEnabledWorkers({ userId: USER }));
    expect(base).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) {
      const r = await projectRule(randomUUID(), randomUUID());
      await pendingIn(await behaviour(r, "active"), 1);
    }
    const rows = await listEnabledWorkers({ userId: USER });
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.pendingApprovals === 1)).toBe(true);
    expect(await readsDuring(() => listEnabledWorkers({ userId: USER }))).toBe(
      base
    );
    // One pending read per list, over every live automation at once.
    expect(h.bulkCalls.at(-1)).toHaveLength(5);
  });
});

describe("convergeActivatorsAtBoot — D4: once per compile version", () => {
  async function playbook(o: {
    activators: unknown[];
    status?: string;
    metadata?: unknown;
  }) {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile, metadata)
       values ($1, 'P', $2, $3, $4, 'g', $5::jsonb, $6::jsonb)`,
      [
        id,
        o.status ?? "active",
        WS,
        USER,
        JSON.stringify({ profileSlug: "deal", activators: o.activators }),
        JSON.stringify(o.metadata ?? {}),
      ]
    );
    return id;
  }
  const rulesOf = async (pbId: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int as n from skills where metadata->'rule'->'seed'->>'template' = $1`,
        [`playbook-activator:${pbId}`]
      )
    ).rows[0]!.n;
  const versionOf = async (pbId: string) =>
    (
      await q<{ v: string | null }>(
        `select metadata->'activatorRules'->>'compileVersion' as v from playbooks where id = $1`,
        [pbId]
      )
    ).rows[0]!.v;

  it("passes over the playbooks behind the compile version and stamps them, starting nothing; skips the current and the paused", async () => {
    const CREATED = [{ on: "created", mode: "propose" }];
    const behind = await playbook({ activators: CREATED });
    const current = await playbook({
      activators: CREATED,
      metadata: {
        activatorRules: {
          template: "x",
          rules: {},
          compileVersion: ACTIVATOR_COMPILE_VERSION,
        },
      },
    });
    // The memory's version only counts for ITS template: here it does.
    await q(
      `update playbooks set metadata = jsonb_set(metadata, '{activatorRules,template}', to_jsonb($2::text)) where id = $1`,
      [current, `playbook-activator:${current}`]
    );
    const paused = await playbook({ activators: CREATED, status: "paused" });

    const r = await convergeActivatorsAtBoot();
    expect(r.failed).toBe(0);
    // Its declared trigger never had a rule: a pod start does not create one.
    expect(await rulesOf(behind)).toBe(0);
    expect(await versionOf(behind)).toBe(String(ACTIVATOR_COMPILE_VERSION));
    expect(await rulesOf(current)).toBe(0);
    expect(await rulesOf(paused)).toBe(0);

    await q(`delete from playbooks where id = any($1::uuid[])`, [
      [behind, current, paused],
    ]);
  });
});

// ── goals that run: a goal's workers, and how they are doing ───────────────

/** A project enablement row, written as the rule door stamps it. */
const workerRule = (o: { activatorKey: string; trackId?: string }) =>
  insertRule({
    intent: "worker",
    scope: { kind: "workspace", workspaceId: WS, projectId: P1 },
    seed: {
      template: `playbook-worker:${PB}`,
      key: `${o.activatorKey}@project:${P1}${o.trackId ? `@track:${o.trackId}` : ""}`,
      hash: "h",
    },
  });

async function automationFor(
  ruleId: string,
  o: { status?: string; error?: string; nextRunAt?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, created_by, name, trigger_type, status, error_message, next_run_at)
     values ($1, $2, 'worker', 'event', $3, $4, $5)`,
    [id, USER, o.status ?? "active", o.error ?? null, o.nextRunAt ?? null]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type, created_at)
     values (gen_random_uuid(), $1, 'skill', $2, 'automation', $3, 'activates', now())`,
    [USER, ruleId, id]
  );
  return id;
}

const runAt = (automationId: string, status: string, minute: number) =>
  q(
    `insert into automation_runs (id, automation_id, status, started_at)
     values (gen_random_uuid(), $1, $2, $3)`,
    [
      automationId,
      status,
      `2026-11-01T09:${String(minute).padStart(2, "0")}:00Z`,
    ]
  );

describe("listEnabledWorkers — a goal reads only ITS workers (R1)", () => {
  it("two goals of one project never see each other's workers, nor the project's", async () => {
    const mine = await workerRule({ activatorKey: KEY, trackId: T1 });
    const theirs = await workerRule({
      activatorKey: "schedule:0 9 * * *",
      trackId: T2,
    });
    const projectWide = await workerRule({ activatorKey: "count:review:3" });
    const forT1 = await listEnabledWorkers({ userId: USER, trackId: T1 });
    expect(forT1.map((w) => w.ruleId)).toEqual([mine]);
    const forT2 = await listEnabledWorkers({ userId: USER, trackId: T2 });
    expect(forT2.map((w) => w.ruleId)).toEqual([theirs]);
    // The project still reads all three: the strict filter is the goal's only.
    const forP1 = await listEnabledWorkers({ userId: USER, projectId: P1 });
    expect(forP1.map((w) => w.ruleId).sort()).toEqual(
      [mine, theirs, projectWide].sort()
    );
  });
});

describe("listWorkerViews — trigger words, runs and health from the pod", () => {
  it("failures since the last success read failing, oldest → newest marks", async () => {
    const rule = await workerRule({ activatorKey: KEY, trackId: T1 });
    const auto = await automationFor(rule);
    await runAt(auto, "completed", 1);
    await runAt(auto, "failed", 2);
    await runAt(auto, "skipped", 3);
    await runAt(auto, "failed", 4);
    const [w] = await listWorkerViews({ userId: USER, trackId: T1 });
    expect(w).toMatchObject({
      ruleId: rule,
      automationId: auto,
      trigger: { kind: "event" },
      lastRunAt: "2026-11-01T09:04:00.000Z",
      nextRunAt: null,
      health: { state: "failing", consecutiveFailures: 2, offReason: null },
    });
    expect(w!.trigger.words).toBeTruthy();
    expect(w!.health.marks.map((m) => m.mark)).toEqual([
      "done",
      "failed",
      "skipped",
      "failed",
    ]);
  });

  it("an automation the breaker turned off reads off, with its sentence; a paused one reads paused", async () => {
    const rule = await workerRule({ activatorKey: KEY, trackId: T1 });
    await automationFor(rule, {
      status: "error",
      error: "Turned off automatically after 3 failed runs in a row.",
    });
    const [off] = await listWorkerViews({ userId: USER, trackId: T1 });
    expect(off).toMatchObject({
      automationId: null,
      health: {
        state: "off",
        offReason: "Turned off automatically after 3 failed runs in a row.",
      },
    });
    await q(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true') where id = $1`,
      [rule]
    );
    const [paused] = await listWorkerViews({ userId: USER, trackId: T1 });
    expect(paused).toMatchObject({
      state: "paused",
      health: { state: "paused" },
    });
  });

  it("a schedule worker carries the pod's next run, said in words, never a raw cron", async () => {
    const PB2 = "66666666-6666-4666-8666-666666666667";
    await q(
      `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile)
       values ($1, 'Daily check', 'active', $2, $3, 'g', $4::jsonb)`,
      [
        PB2,
        WS,
        USER,
        JSON.stringify({
          profileSlug: "deal",
          activators: [{ on: "schedule", cron: "0 9 * * *", mode: "propose" }],
        }),
      ]
    );
    try {
      const rule = await insertRule({
        intent: "worker",
        scope: { kind: "workspace", workspaceId: WS, projectId: P1 },
        seed: {
          template: `playbook-worker:${PB2}`,
          key: `schedule:0 9 * * *@project:${P1}@track:${T1}`,
          hash: "h",
        },
      });
      await automationFor(rule, { nextRunAt: "2026-11-02T09:00:00Z" });
      const [w] = await listWorkerViews({ userId: USER, trackId: T1 });
      expect(w).toMatchObject({
        playbookId: PB2,
        trigger: { kind: "schedule" },
        nextRunAt: "2026-11-02T09:00:00.000Z",
        lastRunAt: null,
        health: { state: "healthy", marks: [] },
      });
      expect(w!.trigger.words).not.toContain("*");
      // The playbook reads project the same worker as the schedule.
      const [read] = await withPlaybookSchedules(USER, [
        { id: PB2, schedule: null },
      ]);
      expect(read!.schedule).toMatchObject({ cron: "0 9 * * *", on: true });
    } finally {
      await q(`delete from playbooks where id = $1`, [PB2]);
    }
  });
});

describe("goalRunsOf — a page of goals, its runs in fixed reads", () => {
  it("each goal gets ITS workers' rollup; a goal with none gets the empty one", async () => {
    const rule = await workerRule({ activatorKey: KEY, trackId: T1 });
    const auto = await automationFor(rule);
    h.pending.set(auto, 2);
    await runAt(auto, "completed", 5);
    h.bulkCalls.length = 0;
    const runs = await goalRunsOf({ userId: USER, trackIds: [T1, T2] });
    expect(runs.get(T1)).toMatchObject({
      workerCount: 1,
      runningCount: 1,
      pendingApprovals: 2,
      health: "waiting",
      lastRunAt: "2026-11-01T09:05:00.000Z",
    });
    expect(runs.get(T2)).toMatchObject({
      workerCount: 0,
      runningCount: 0,
      rhythm: null,
      health: "not_running",
      marks: [],
    });
    // One approvals read for the whole page, not one per goal.
    expect(h.bulkCalls).toHaveLength(1);
    h.pending.clear();
  });
});

describe("pod admin rows — the goal an automation or a playbook serves", () => {
  it("an automation activated by a goal's worker names that goal; another names none; both get a health", async () => {
    const rule = await workerRule({ activatorKey: KEY, trackId: T1 });
    const served = await automationFor(rule);
    await runAt(served, "failed", 6);
    const loose = randomUUID();
    const page = await automationGoalsAndHealth({
      userId: USER,
      automations: [
        { id: served, status: "active", errorMessage: null },
        { id: loose, status: "paused", errorMessage: null },
      ],
    });
    expect(page.get(served)).toMatchObject({
      goal: { id: T1, name: "Ship weekly" },
      health: { state: "failing", consecutiveFailures: 1 },
    });
    expect(page.get(loose)).toMatchObject({
      goal: null,
      health: { state: "paused" },
    });
  });

  it("a playbook names the goals its workers serve and its worst worker's health", async () => {
    const rule = await workerRule({ activatorKey: KEY, trackId: T1 });
    await automationFor(rule, { status: "error", error: "Turned off." });
    const page = await playbookGoalsAndHealth({
      userId: USER,
      playbookIds: [PB, "66666666-6666-4666-8666-666666666668"],
    });
    expect(page.get(PB)).toMatchObject({
      goals: [{ id: T1, name: "Ship weekly" }],
      health: { state: "off", offReason: "Turned off." },
    });
    expect(page.get("66666666-6666-4666-8666-666666666668")).toEqual({
      goals: [],
      health: null,
    });
  });
});

// Goals that run: the "How often?" clock on enable (`howOftenEnable`, the one
// derivation). A declared schedule is that declared worker; on a playbook with
// no subject (it declares none) the person's clock compiles through the same
// governed rule door, in the mode they chose (default propose).
describe("enableWorker — a 'How often?' clock", () => {
  const PB_SCHED = "66666666-6666-4666-8666-666666666668";
  const PB_FREE = "66666666-6666-4666-8666-666666666669";
  beforeAll(async () => {
    await q(
      `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile)
       values ($1, 'Weekly deals', 'active', $3, $4, 'g', $5::jsonb),
              ($2, 'Weekly newsletter', 'active', $3, $4, 'g', null)`,
      [
        PB_SCHED,
        PB_FREE,
        WS,
        USER,
        JSON.stringify({
          profileSlug: "deal",
          activators: [{ on: "schedule", cron: "0  9 * * 1", mode: "run" }],
        }),
      ]
    );
  });
  const created = () =>
    vi.mocked(createRuleGoverned).mock.calls.at(-1)![0] as unknown as {
      agentUserId?: string;
      seed: { key: string };
      sentence: {
        trigger: { triggerType: string };
        actions: Array<{ config: Record<string, unknown> }>;
      };
    };

  it("a clock the playbook declares enables THAT declared worker", async () => {
    const res = await enableWorker({
      userId: USER,
      playbookId: PB_SCHED,
      schedule: { kind: "weekly", day: 1, time: "09:00" },
      trackId: T1,
    });
    expect(res).toMatchObject({ status: "enabled" });
    const call = created();
    expect(call.seed.key).toBe(`schedule:0 9 * * 1@project:${P1}@track:${T1}`);
    // The declared worker's compile: its worker spec, over its subject kind.
    expect(call.sentence.actions[0]!.config.__worker).toMatchObject({
      key: "schedule:0 9 * * 1",
      profileSlug: "deal",
    });
    // A clock it does not declare is refused, naming what it declares.
    await expect(
      enableWorker({
        userId: USER,
        playbookId: PB_SCHED,
        schedule: { kind: "daily", time: "09:00" },
        trackId: T2,
      })
    ).rejects.toThrow(
      /declares no worker on that schedule.*schedule:0 9 \* \* 1/
    );
  });

  it("on a playbook with no subject, the person's clock compiles: one run per tick, filed in the goal, asked first by default", async () => {
    const res = await enableWorker({
      userId: USER,
      agentUserId: "agent-1",
      playbookId: PB_FREE,
      schedule: { kind: "daily", time: "07:30" },
      trackId: T1,
    });
    expect(res).toMatchObject({ status: "enabled" });
    const call = created();
    // Through the one rule door, as the agent (whose write it proposes).
    expect(call.agentUserId).toBe("agent-1");
    expect(call.seed.key).toBe(`schedule:30 7 * * *@project:${P1}@track:${T1}`);
    expect(call.sentence.trigger.triggerType).toBe("cron");
    const node = call.sentence.actions[0]!.config;
    expect(node).toMatchObject({ __mode: "propose" });
    expect(node).not.toHaveProperty("__worker");
    expect(Object.values(node)).toEqual(
      expect.arrayContaining([PB_FREE, P1, T1])
    );
    const [w] = await listEnabledWorkers({ userId: USER, trackId: T1 });
    expect(w).toMatchObject({
      playbookId: PB_FREE,
      activatorKey: "schedule:30 7 * * *",
      activator: { on: "schedule", cron: "30 7 * * *", mode: "propose" },
      profileSlug: null,
      mode: "propose",
      size: "per_moment",
    });
  });

  it("a chosen clock may just run; its mode is read back off its rule", async () => {
    await enableWorker({
      userId: USER,
      playbookId: PB_FREE,
      schedule: { kind: "weekly", day: 5, time: "17:00" },
      mode: "run",
      trackId: T2,
    });
    expect(created().sentence.actions[0]!.config).not.toHaveProperty("__mode");
    const [w] = await listEnabledWorkers({ userId: USER, trackId: T2 });
    expect(w).toMatchObject({
      mode: "run",
      activatorKey: "schedule:0 17 * * 5",
    });
  });

  it("an event, an hourly clock or a bad time is never a chosen worker", async () => {
    const free = (o: Record<string, unknown>) =>
      enableWorker({ userId: USER, playbookId: PB_FREE, trackId: T1, ...o });
    await expect(free({ activatorKey: "created" })).rejects.toThrow(
      /declares no worker/
    );
    await expect(free({ activatorKey: "schedule:0 * * * *" })).rejects.toThrow(
      /declares no worker/
    );
    await expect(
      free({ schedule: { kind: "daily", time: "24:00" } })
    ).rejects.toThrow(/not a time/);
    await expect(
      free({
        activatorKey: "schedule:0 9 * * *",
        schedule: { kind: "daily", time: "09:00" },
      })
    ).rejects.toThrow(/activatorKey, or a schedule/);
    const { rows } = await q(`select count(*)::int as n from skills`);
    expect((rows[0] as { n: number }).n).toBe(0);
  });

  it("the activator pass keeps a live chosen clock, and retires it once the playbook is archived", async () => {
    const res = (await enableWorker({
      userId: USER,
      playbookId: PB_FREE,
      schedule: { kind: "daily", time: "07:30" },
      mode: "run",
      trackId: T1,
    })) as { ruleId: string };
    const real = await vi.importActual<
      typeof import("../playbook-activators.js")
    >("../playbook-activators.js");
    vi.mocked(updateRuleGoverned).mockClear();
    const pass = await real.applyPlaybookActivators({
      playbookId: PB_FREE,
      userId: USER,
    });
    expect(pass.outcomes).toEqual([
      expect.objectContaining({ ruleId: res.ruleId, status: "unchanged" }),
    ]);
    expect(updateRuleGoverned).not.toHaveBeenCalled();
    await q(`update playbooks set status = 'archived' where id = $1`, [
      PB_FREE,
    ]);
    try {
      await real.applyPlaybookActivators({ playbookId: PB_FREE, userId: USER });
      expect(updateRuleGoverned).toHaveBeenCalledWith(
        expect.objectContaining({ ruleId: res.ruleId, draft: true })
      );
    } finally {
      await q(`update playbooks set status = 'active' where id = $1`, [
        PB_FREE,
      ]);
    }
  });
});

describe("a SESSION starts a worker (scope `session`)", () => {
  const S_MINE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const S_THEIRS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const S_ENDED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
  const S_LOOSE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";

  beforeEach(async () => {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, goal, status) values
         ($1, $5, $6, $7, $8, 'mine', 'active'),
         ($2, 'user-2', $6, $7, null, 'theirs', 'active'),
         ($3, $5, $6, $7, null, 'ended', 'closed'),
         ($4, $5, $6, null, null, 'unfiled', 'active')`,
      [S_MINE, S_THEIRS, S_ENDED, S_LOOSE, USER, WS, P1, T1]
    );
  });
  const created = () =>
    vi.mocked(createRuleGoverned).mock.calls.at(-1)![0] as unknown as {
      scope: { projectId?: string };
      seed: { key: string };
      sentence: { actions: Array<{ config: Record<string, unknown> }> };
    };
  const countRules = async () =>
    (
      (await q(`select count(*)::int as n from skills`)).rows[0] as {
        n: number;
      }
    ).n;

  it("a session the caller does not own is NOT_FOUND, and nothing is written", async () => {
    // Negative control: without the owner floor this enable succeeds.
    await expect(enable({ sessionId: S_THEIRS })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(enable({ sessionId: "not-a-uuid" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await countRules()).toBe(0);
  });

  it("an ENDED session is refused: its worker would never run", async () => {
    await expect(enable({ sessionId: S_ENDED })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await countRules()).toBe(0);
  });

  it("a session is named alone — never beside a project or goal", async () => {
    await expect(
      enableWorker({
        userId: USER,
        playbookId: PB,
        activatorKey: KEY,
        sessionId: S_MINE,
        projectId: P2,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await countRules()).toBe(0);
  });

  it("my session: filed where the session is, every run its child, listed as a session worker", async () => {
    const res = (await enableWorker({
      userId: USER,
      playbookId: PB,
      activatorKey: KEY,
      sessionId: S_MINE,
    })) as { status: string; ruleId: string };
    expect(res.status).toBe("enabled");
    const call = created();
    expect(call.seed.key).toBe(
      `${KEY}@project:${P1}@track:${T1}@session:${S_MINE}`
    );
    expect(call.scope.projectId).toBe(P1);
    // The compiled node carries the parent (negative control: absent before
    // the session scope existed) and the session's filing.
    expect(call.sentence.actions[0]!.config).toMatchObject({
      __parentSessionId: S_MINE,
      __projectId: P1,
      __trackId: T1,
    });
    const [w] = await listEnabledWorkers({ userId: USER, sessionId: S_MINE });
    expect(w).toMatchObject({
      ruleId: res.ruleId,
      scope: "session",
      sessionId: S_MINE,
      projectId: P1,
      trackId: T1,
    });
    // Another session's filter does not see it.
    expect(
      await listEnabledWorkers({ userId: USER, sessionId: S_LOOSE })
    ).toEqual([]);
  });

  it("when its session ends, the worker reads as STOPPED (derived, nothing stored), and no longer live", async () => {
    const res = (await enableWorker({
      userId: USER,
      playbookId: PB,
      activatorKey: KEY,
      sessionId: S_MINE,
    })) as { status: string; ruleId: string };
    const [open] = await listEnabledWorkers({
      userId: USER,
      sessionId: S_MINE,
    });
    expect(open!.state).toBe("running");

    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      S_MINE,
    ]);
    // Negative control: without the session read this stays "running".
    const [ended] = await listEnabledWorkers({
      userId: USER,
      sessionId: S_MINE,
    });
    expect(ended).toMatchObject({
      ruleId: res.ruleId,
      state: "stopped",
      automationId: null,
    });
    expect(
      await listEnabledWorkers({
        userId: USER,
        sessionId: S_MINE,
        liveOnly: true,
      })
    ).toEqual([]);
    // Its rule was not touched: the state is read, never written.
    const [rule] = (
      await q(`select metadata from skills where id = $1`, [res.ruleId])
    ).rows as Array<{ metadata: { rule: { draft?: boolean } } }>;
    expect(rule!.metadata.rule.draft).toBeUndefined();
  });

  it("an unfiled session's worker works over the space: no project lens, no filing", async () => {
    await enableWorker({
      userId: USER,
      playbookId: PB,
      activatorKey: KEY,
      sessionId: S_LOOSE,
    });
    const call = created();
    expect(call.seed.key).toBe(`${KEY}@session:${S_LOOSE}`);
    expect(call.scope).not.toHaveProperty("projectId");
    const node = call.sentence.actions[0]!.config;
    expect(node.__parentSessionId).toBe(S_LOOSE);
    expect(node).not.toHaveProperty("__projectId");
  });

  it("overlaps like its project: a live project enablement holds it back, and it holds a project back", async () => {
    const p1 = await projectRule("00000000-0000-4000-8000-0000000000bb", P1);
    const out = await refusal(enable({ sessionId: S_MINE }));
    expect(out?.code).toBe(WORKER_SCOPE_OVERLAP);
    expect(out?.holder).toMatchObject({ ruleId: p1, scope: "project" });
    await q(`delete from skills`);
    await enable({ sessionId: S_LOOSE });
    const back = await refusal(enable({ projectId: P2 }));
    expect(back?.code).toBe(WORKER_SCOPE_OVERLAP);
    expect(back?.holder).toMatchObject({
      scope: "session",
      sessionId: S_LOOSE,
      projectId: null,
    });
  });

  it("the activator pass recompiles a session enablement from its key alone: unchanged", async () => {
    const res = (await enableWorker({
      userId: USER,
      playbookId: PB,
      activatorKey: KEY,
      sessionId: S_MINE,
    })) as { ruleId: string };
    const real = await vi.importActual<
      typeof import("../playbook-activators.js")
    >("../playbook-activators.js");
    vi.mocked(updateRuleGoverned).mockClear();
    const pass = await real.applyPlaybookActivators({
      playbookId: PB,
      userId: USER,
    });
    // Negative control: a key that lost the session recompiles WITHOUT the
    // parent, so the hash moves and the rule is rewritten ("updated").
    expect(pass.outcomes).toContainEqual(
      expect.objectContaining({ ruleId: res.ruleId, status: "unchanged" })
    );
    expect(updateRuleGoverned).not.toHaveBeenCalledWith(
      expect.objectContaining({ ruleId: res.ruleId })
    );
  });
});

/**
 * A playbook still carrying the retired `schedule` column: the boot pass folds
 * it into a `schedule` activator compiled through the rule door; only once
 * that rule settled does it pause and unlink the cron automation that drove
 * it and clear the column.
 */
describe("a retired schedule becomes an activator, on a write and never at a pod start", () => {
  async function scheduled(o: {
    schedule: unknown;
    subjectProfile?: unknown;
    driver: "active" | "paused";
    status?: string;
  }) {
    const id = randomUUID();
    const automationId = randomUUID();
    await q(
      `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile, schedule)
       values ($1, $2, $3, $4, $5, 'g', $6::jsonb, $7::jsonb)`,
      [
        id,
        `Scheduled ${id.slice(0, 4)}`,
        o.status ?? "active",
        WS,
        USER,
        JSON.stringify(o.subjectProfile ?? null),
        JSON.stringify(o.schedule),
      ]
    );
    await q(
      `insert into automations (id, created_by, name, trigger_type, trigger_config, status, next_run_at)
       values ($1, $2, 'backing', 'cron', '{"expression":"*/15 * * * *"}'::jsonb, $3, now())`,
      [automationId, USER, o.driver]
    );
    await q(
      `insert into playbook_automations (id, playbook_id, automation_id, role)
       values (gen_random_uuid(), $1, $2, 'schedule')`,
      [id, automationId]
    );
    return { id, automationId };
  }
  const row = async (id: string) =>
    (
      await q<{ schedule: unknown; subject_profile: Record<string, unknown> }>(
        `select schedule, subject_profile from playbooks where id = $1`,
        [id]
      )
    ).rows[0]!;
  const driver = async (playbookId: string, automationId: string) => ({
    status: (
      await q<{ status: string }>(
        `select status from automations where id = $1`,
        [automationId]
      )
    ).rows[0]!.status,
    linked: (
      await q<{ n: number }>(
        `select count(*)::int as n from playbook_automations where playbook_id = $1 and role = 'schedule'`,
        [playbookId]
      )
    ).rows[0]!.n,
  });
  type CreateCall = {
    seed?: { template: string; key: string };
    draft?: boolean;
    sentence?: { trigger?: { cronTimezone?: string } };
  };
  const createsFor = (pbId: string) =>
    vi
      .mocked(createRuleGoverned)
      .mock.calls.map(([c]) => c as CreateCall)
      .filter((c) => c.seed?.template === `playbook-activator:${pbId}`);
  const ruleOf = async (pbId: string) =>
    (
      await q<{ id: string; draft: boolean | null }>(
        `select id, (metadata->'rule'->>'draft')::boolean as draft from skills where metadata->'rule'->'seed'->>'template' = $1`,
        [`playbook-activator:${pbId}`]
      )
    ).rows;
  const pass = async (pbId: string) => {
    const real = await vi.importActual<
      typeof import("../playbook-activators.js")
    >("../playbook-activators.js");
    return real.applyPlaybookActivators({ playbookId: pbId, userId: USER });
  };

  it("a subject-less daily run keeps its UTC: one live rule, the old automation stopped, a later start adds nothing", async () => {
    await q(`update users set timezone = 'Asia/Kolkata' where id = $1`, [USER]);
    vi.mocked(createRuleGoverned).mockClear();
    const pb = await scheduled({
      schedule: { cron: "0 8 * * *", enabled: true },
      driver: "active",
    });
    try {
      // A pod start replaces nothing: the schedule's own automation still runs.
      expect((await convergeActivatorsAtBoot()).failed).toBe(0);
      expect((await row(pb.id)).schedule).not.toBeNull();
      expect(await driver(pb.id, pb.automationId)).toEqual({
        status: "active",
        linked: 1,
      });
      expect(createsFor(pb.id)).toHaveLength(0);

      await pass(pb.id);
      const after = await row(pb.id);
      expect(after.schedule).toBeNull();
      expect(after.subject_profile.activators).toEqual([
        { on: "schedule", cron: "0 8 * * *", timezone: "UTC", mode: "run" },
      ]);
      // No second live automation: the one that drove it is paused, unlinked.
      expect(await driver(pb.id, pb.automationId)).toEqual({
        status: "paused",
        linked: 0,
      });
      const mine = createsFor(pb.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.seed!.key).toBe("schedule:0 8 * * *");
      expect(mine[0]!.draft).toBeUndefined();
      expect(mine[0]!.sentence?.trigger?.cronTimezone).toBe("UTC");

      await convergeActivatorsAtBoot();
      expect(createsFor(pb.id)).toHaveLength(1);
    } finally {
      await q(`update users set timezone = 'UTC' where id = $1`, [USER]);
      await q(`delete from playbooks where id = $1`, [pb.id]);
    }
  });

  it("a declared schedule naming no zone compiles in its owner's zone", async () => {
    await q(`update users set timezone = 'Asia/Kolkata' where id = $1`, [USER]);
    vi.mocked(createRuleGoverned).mockClear();
    const id = randomUUID();
    await q(
      `insert into playbooks (id, name, status, workspace_id, created_by, goal_template, subject_profile)
       values ($1, 'Daily', 'active', $2, $3, 'g', $4::jsonb)`,
      [
        id,
        WS,
        USER,
        JSON.stringify({
          activators: [{ on: "schedule", cron: "0 8 * * *", mode: "run" }],
        }),
      ]
    );
    try {
      await pass(id);
      expect(createsFor(id)[0]!.sentence?.trigger?.cronTimezone).toBe(
        "Asia/Kolkata"
      );
    } finally {
      await q(`update users set timezone = 'UTC' where id = $1`, [USER]);
      await q(`delete from playbooks where id = $1`, [id]);
    }
  });

  it("a per-thing schedule runs per thing, its filter kept; a paused automation installs the rule paused", async () => {
    vi.mocked(createRuleGoverned).mockClear();
    const filter = '{"properties.billing":"monthly"}';
    const pb = await scheduled({
      schedule: { cron: "0 8 1 * *", enabled: true },
      subjectProfile: { profileSlug: "deal", filter },
      driver: "paused",
    });
    try {
      await pass(pb.id);
      const after = (await row(pb.id)).subject_profile;
      expect(after.filter).toBe(filter);
      expect(after.activators).toEqual([
        {
          on: "schedule",
          cron: "0 8 1 * *",
          timezone: "UTC",
          mode: "run",
          size: "per_thing",
          startsPaused: true,
        },
      ]);
      const mine = createsFor(pb.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.draft).toBe(true);
    } finally {
      await q(`delete from playbooks where id = $1`, [pb.id]);
    }
  });

  it("a rule the door refuses leaves the old automation firing and the column set: the next pass tries again", async () => {
    vi.mocked(createRuleGoverned).mockClear();
    vi.mocked(createRuleGoverned).mockResolvedValueOnce({
      status: "denied",
      reason: "refused for the test",
    } as never);
    const pb = await scheduled({
      schedule: { cron: "0 8 * * *", enabled: true },
      driver: "active",
    });
    try {
      await pass(pb.id);
      expect((await row(pb.id)).schedule).toEqual({
        cron: "0 8 * * *",
        enabled: true,
      });
      expect((await row(pb.id)).subject_profile).toBeNull();
      expect(await driver(pb.id, pb.automationId)).toEqual({
        status: "active",
        linked: 1,
      });
      await pass(pb.id);
      expect((await row(pb.id)).schedule).toBeNull();
      expect(await driver(pb.id, pb.automationId)).toEqual({
        status: "paused",
        linked: 0,
      });
    } finally {
      await q(`delete from playbooks where id = $1`, [pb.id]);
    }
  });

  it("the person's pause outlives every later pass; schedule enabled switches the rule on and off", async () => {
    const pb = await scheduled({
      schedule: { cron: "0 8 * * *", enabled: true },
      driver: "active",
    });
    try {
      await pass(pb.id);
      const [rule] = await ruleOf(pb.id);
      // The person pauses the rule (a draft this module did not retire).
      await updateRuleGoverned({ ruleId: rule!.id, draft: true } as never);
      vi.mocked(updateRuleGoverned).mockClear();
      await q(`update playbooks set name = 'Renamed' where id = $1`, [pb.id]);
      await pass(pb.id);
      expect((await ruleOf(pb.id))[0]!.draft).toBe(true);
      expect(updateRuleGoverned).not.toHaveBeenCalled();

      // The schedule toggle (`enabled: true`) turns it back on.
      await q(`update playbooks set schedule = $2::jsonb where id = $1`, [
        pb.id,
        JSON.stringify({ cron: "0 8 * * *", enabled: true }),
      ]);
      await pass(pb.id);
      expect(updateRuleGoverned).toHaveBeenCalledWith(
        expect.objectContaining({ ruleId: rule!.id, draft: false })
      );
      expect((await ruleOf(pb.id))[0]!.draft).toBeNull();
      expect((await row(pb.id)).schedule).toBeNull();

      // …and `enabled: false` pauses it again.
      vi.mocked(updateRuleGoverned).mockClear();
      await q(`update playbooks set schedule = $2::jsonb where id = $1`, [
        pb.id,
        JSON.stringify({ cron: "0 8 * * *", enabled: false }),
      ]);
      await pass(pb.id);
      expect(updateRuleGoverned).toHaveBeenCalledWith(
        expect.objectContaining({ ruleId: rule!.id, draft: true })
      );
      expect((await ruleOf(pb.id))[0]!.draft).toBe(true);
    } finally {
      await q(`delete from playbooks where id = $1`, [pb.id]);
    }
  });

  it("a cron no activator can say keeps its automation: paused while the playbook is not live, resumed when it is", async () => {
    const pb = await scheduled({
      schedule: { cron: "*/15 * * * *", enabled: true },
      driver: "active",
    });
    const person = await scheduled({
      schedule: { cron: "*/15 * * * *", enabled: true },
      driver: "paused",
    });
    const waiting = async (automationId: string) =>
      (
        await q<{ n: number }>(
          `select count(*)::int as n from waits where subject_id = $1 and state = 'waiting'`,
          [automationId]
        )
      ).rows[0]!.n;
    try {
      await convergeActivatorsAtBoot();
      expect((await row(pb.id)).schedule).toEqual({
        cron: "*/15 * * * *",
        enabled: true,
      });
      expect(await driver(pb.id, pb.automationId)).toEqual({
        status: "active",
        linked: 1,
      });

      await q(`update playbooks set status = 'paused' where id = $1`, [pb.id]);
      await pass(pb.id);
      expect((await driver(pb.id, pb.automationId)).status).toBe("paused");

      await q(`update playbooks set status = 'active' where id = $1`, [pb.id]);
      await pass(pb.id);
      expect((await driver(pb.id, pb.automationId)).status).toBe("active");
      expect(await waiting(pb.automationId)).toBe(1);

      // One a person paused is never resumed by the pass.
      await pass(person.id);
      expect((await driver(person.id, person.automationId)).status).toBe(
        "paused"
      );
    } finally {
      await q(`delete from playbooks where id = any($1::uuid[])`, [
        [pb.id, person.id],
      ]);
    }
  });

  describe("a pod start never switches such an automation back on", () => {
    const UNSAYABLE = { cron: "*/15 * * * *", enabled: true };
    const setPlaybookStatus = (id: string, status: string) =>
      q(`update playbooks set status = $2 where id = $1`, [id, status]);
    /** A person's switch from before a move cleared the mark: it stays. */
    const byHand = (automationId: string, status: string) =>
      q(`update automations set status = $2 where id = $1`, [
        automationId,
        status,
      ]);
    const statusOf = async (pb: { id: string; automationId: string }) =>
      (await driver(pb.id, pb.automationId)).status;

    it("one a person paused by hand on a live playbook, though an old mark says we did", async () => {
      const pb = await scheduled({ schedule: UNSAYABLE, driver: "active" });
      try {
        // The playbook is paused: this pass pauses the automation and marks it.
        await setPlaybookStatus(pb.id, "paused");
        await pass(pb.id);
        expect(await statusOf(pb)).toBe("paused");
        // The person switches it on by hand, then the playbook: the mark stays.
        await byHand(pb.automationId, "active");
        await setPlaybookStatus(pb.id, "active");
        await pass(pb.id);
        // Later, the person pauses it on purpose.
        await byHand(pb.automationId, "paused");

        expect((await convergeActivatorsAtBoot()).failed).toBe(0);
        expect(await statusOf(pb)).toBe("paused");
      } finally {
        await q(`delete from playbooks where id = $1`, [pb.id]);
      }
    });

    it("a person's switch by hand clears the mark: no later save undoes their pause", async () => {
      const pb = await scheduled({ schedule: UNSAYABLE, driver: "active" });
      // The one place every door moves a status through.
      const move = (from: "active" | "paused", to: "active" | "paused") =>
        setAutomationStatus(db, { id: pb.automationId, from, to });
      try {
        await setPlaybookStatus(pb.id, "paused");
        await pass(pb.id);
        expect(await move("paused", "active")).toHaveLength(1);
        await setPlaybookStatus(pb.id, "active");
        expect(await move("active", "paused")).toHaveLength(1);

        await pass(pb.id);
        expect(await statusOf(pb)).toBe("paused");
      } finally {
        await q(`delete from playbooks where id = $1`, [pb.id]);
      }
    });

    it("a person pausing what we had already paused makes it theirs: the playbook coming back leaves it", async () => {
      const pb = await scheduled({ schedule: UNSAYABLE, driver: "active" });
      try {
        await setPlaybookStatus(pb.id, "paused");
        await pass(pb.id);
        expect(
          await setAutomationStatus(db, {
            id: pb.automationId,
            from: "paused",
            to: "paused",
          })
        ).toHaveLength(1);

        await setPlaybookStatus(pb.id, "active");
        await pass(pb.id);
        expect(await statusOf(pb)).toBe("paused");
      } finally {
        await q(`delete from playbooks where id = $1`, [pb.id]);
      }
    });

    it("one whose playbook came back while its pass failed: the next save resumes it", async () => {
      const pb = await scheduled({ schedule: UNSAYABLE, driver: "active" });
      try {
        await setPlaybookStatus(pb.id, "paused");
        await pass(pb.id);
        await setPlaybookStatus(pb.id, "active"); // its own pass failed

        expect((await convergeActivatorsAtBoot()).failed).toBe(0);
        expect(await statusOf(pb)).toBe("paused");
        await pass(pb.id);
        expect(await statusOf(pb)).toBe("active");
      } finally {
        await q(`delete from playbooks where id = $1`, [pb.id]);
      }
    });
  });
});
