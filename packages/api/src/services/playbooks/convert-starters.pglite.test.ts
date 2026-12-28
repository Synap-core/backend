/**
 * Process owns its starts, step 2: activator PARAMS and the one-shot,
 * governed conversion of one-step `starter` automations into activators.
 *
 * Real SQL (PGlite, every table from the schema) for the conversion's reads;
 * the two governed writes (`declareActivator`, `archiveStarter`) are a
 * recording fake, because what is asserted is WHICH writes the conversion asks
 * the doors for, and that it asks for none when it must leave a flow alone.
 * The doors' own governance is covered by their suites.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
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
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  return { ...actual, db: pg, getDb: async () => pg };
});

import {
  playbookActivatorSentence,
  toBackendTrigger,
  toFlowDefinition,
  type RuleSentenceValue,
} from "@synap-core/types/automations";
import type { PlaybookActivator, PlaybookParam } from "@synap/playbooks";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { playbookActivatorSchema } from "../../schemas/playbook-process.js";
import { activatorRuleDecl } from "./playbook-activators.js";
import {
  activatorInForce,
  convertStartersToActivators,
  planStarterConversion,
  type StarterConversionDeps,
} from "./convert-starters.js";

const WS = "55555555-5555-4555-8555-555555555555";
const USER = "person-of-the-space";
const NO_SUBJECT = { profileKind: "kind" as const, lifecycleProperty: null };

const DECLARED: PlaybookParam[] = [
  { name: "audience", type: "text", required: true } as PlaybookParam,
  { name: "count", type: "number" } as PlaybookParam,
];

function decl(activator: PlaybookActivator, params = DECLARED) {
  return activatorRuleDecl({
    activator,
    playbookId: "pb-1",
    playbookName: "Prospect list",
    profileSlug: null,
    statusProperty: null,
    subject: NO_SUBJECT,
    declaredParams: params,
    defaultTimezone: "UTC",
  });
}

const weekdays = (
  over: Partial<PlaybookActivator> = {}
): PlaybookActivator => ({
  on: "schedule",
  cron: "0 7 * * 1-5",
  timezone: "Europe/Paris",
  mode: "run",
  ...over,
});

describe("activator params: compile", () => {
  it("passes the params to the compiled playbook_run step", () => {
    const built = decl(weekdays({ params: { audience: "A", count: "10" } }));
    if (!("sentence" in built)) throw new Error(JSON.stringify(built));
    const flow = toFlowDefinition(
      (built.sentence as RuleSentenceValue).actions
    );
    const run = flow.nodes.find((n) => n.type === "playbook_run")!;
    expect((run.data as { paramsMapping: unknown }).paramsMapping).toEqual({
      audience: "A",
      count: "10",
    });
  });

  it("an activator without params compiles byte-identical to before", () => {
    const built = decl(weekdays());
    if (!("sentence" in built)) throw new Error("no sentence");
    const cfg = (built.sentence as RuleSentenceValue).actions[0]!
      .config as Record<string, unknown>;
    expect(Object.keys(cfg).sort()).toEqual(
      ["__actionKey", "__nodeType", "__playbookId"].sort()
    );
    expect(built.key).toBe("schedule:0 7 * * 1-5");
  });

  it("two starts of one trigger that differ by params are two starts", () => {
    const a = decl(weekdays({ params: { audience: "A" } }));
    const b = decl(weekdays({ params: { audience: "B" } }));
    expect(a.key).not.toBe(b.key);
    expect(a.key.startsWith("schedule:0 7 * * 1-5#")).toBe(true);
    if (!("sentence" in a) || !("sentence" in b))
      throw new Error("no sentence");
    expect(JSON.stringify(a.sentence)).not.toBe(JSON.stringify(b.sentence));
  });

  it("refuses a param the playbook does not declare, or of the wrong type", () => {
    expect(decl(weekdays({ params: { nope: "x" } }))).toMatchObject({
      error: expect.stringContaining('"nope" is not a param'),
    });
    expect(decl(weekdays({ params: { count: "lots" } }))).toMatchObject({
      error: expect.stringContaining('"count" must be a number'),
    });
  });

  it("takes one fixed thing as subjectId, a uuid", () => {
    expect(
      decl(weekdays({ params: { subjectId: randomUUID() } }))
    ).toHaveProperty("sentence");
    expect(
      decl(weekdays({ params: { subjectId: "the-thing" } }))
    ).toMatchObject({
      error: expect.stringContaining("subjectId"),
    });
  });

  it("a {{template}} value is resolved at run time, so only its name is checked", () => {
    expect(
      decl(weekdays({ params: { count: "{{trigger.payload.n}}" } }))
    ).toHaveProperty("sentence");
  });

  it("the wire schema refuses bookkeeping names and a manual start's params", () => {
    expect(
      playbookActivatorSchema.safeParse({
        ...weekdays(),
        params: { __mode: "x" },
      }).success
    ).toBe(false);
    expect(
      playbookActivatorSchema.safeParse({
        on: "manual",
        mode: "run",
        params: { audience: "A" },
      }).success
    ).toBe(false);
    expect(
      playbookActivatorSchema.safeParse({
        ...weekdays(),
        params: { audience: "A" },
      }).success
    ).toBe(true);
  });
});

// ── planning one starter ─────────────────────────────────────────────────────

function flowOf(
  data: Record<string, unknown>,
  extraNode = false
): Record<string, unknown> {
  const nodes: Array<Record<string, unknown>> = [
    { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
    { id: "r", type: "playbook_run", position: { x: 0, y: 1 }, data },
  ];
  const edges = [{ id: "e1", source: "t", target: "r" }];
  if (extraNode) {
    nodes.splice(1, 0, {
      id: "c",
      type: "condition",
      position: { x: 0, y: 1 },
      data: {},
    });
    edges.splice(
      0,
      1,
      { id: "e0", source: "t", target: "c" },
      {
        id: "e1",
        source: "c",
        target: "r",
      }
    );
  }
  return { nodes, edges };
}

function cronStarter(
  over: Record<string, unknown> = {},
  data: Record<string, unknown> = {}
) {
  return {
    id: randomUUID(),
    name: "Prospects weekdays",
    status: "active",
    triggerType: "cron",
    triggerConfig: {
      expression: "0 7 * * 1-5",
      cron: "0 7 * * 1-5",
      timezone: "Europe/Paris",
    },
    flowDefinition: flowOf({
      label: "Run",
      playbookId: "pb-1",
      paramsMapping: { audience: "A", count: "10" },
      ...data,
    }),
    ...over,
  };
}

const PB = {
  id: "pb-1",
  name: "Prospect list",
  status: "active",
  workspaceId: WS,
  subjectProfile: {},
  params: DECLARED,
};

describe("planStarterConversion", () => {
  it("turns a schedule starter with params into an activator with them", () => {
    const plan = planStarterConversion({
      starter: cronStarter(),
      playbook: PB,
      subject: NO_SUBJECT,
    });
    expect(plan).toMatchObject({
      ok: true,
      activator: {
        on: "schedule",
        cron: "0 7 * * 1-5",
        timezone: "Europe/Paris",
        mode: "run",
        params: { audience: "A", count: "10" },
      },
    });
  });

  it("turns an event starter that says exactly 'created' into a created activator", () => {
    const sentence = playbookActivatorSentence({
      playbookId: "pb-1",
      profileSlug: "task",
      mode: "run",
      on: "created",
    });
    const trig = toBackendTrigger(sentence.trigger!, sentence.conditions);
    const starter = cronStarter({
      triggerType: trig.triggerType,
      triggerConfig: trig.triggerConfig,
    });
    const playbook = { ...PB, subjectProfile: { profileSlug: "task" } };
    expect(
      planStarterConversion({ starter, playbook, subject: NO_SUBJECT })
    ).toMatchObject({ ok: true, activator: { on: "created" } });
    // The same event with one more filter says more than an activator can.
    const narrower = {
      ...starter,
      triggerConfig: {
        ...(starter.triggerConfig as object),
        filters: {
          ...(trig.triggerConfig as { filters?: object }).filters,
          priority: "high",
        },
      },
    };
    expect(
      planStarterConversion({
        starter: narrower,
        playbook,
        subject: NO_SUBJECT,
      })
    ).toMatchObject({ ok: false });
  });

  it.each([
    [
      "a flow with steps of its own",
      { flowDefinition: flowOf({ playbookId: "pb-1" }, true) },
    ],
    ["a paused starter", { status: "paused" }],
    ["a draft starter", { status: "draft" }],
    [
      "a schedule an activator cannot say",
      { triggerConfig: { expression: "*/5 * * * *", timezone: "UTC" } },
    ],
    ["a webhook trigger", { triggerType: "webhook" }],
  ])("leaves %s alone", (_n, over) => {
    expect(
      planStarterConversion({
        starter: cronStarter(over),
        playbook: PB,
        subject: NO_SUBJECT,
      })
    ).toMatchObject({ ok: false });
  });

  it("leaves a run step that sets what an activator cannot hold", () => {
    for (const data of [
      { goalOverride: "x" },
      { agentType: "dev" },
      { projectId: "p" },
    ]) {
      expect(
        planStarterConversion({
          starter: cronStarter({}, data),
          playbook: PB,
          subject: NO_SUBJECT,
        })
      ).toMatchObject({
        ok: false,
        reason: expect.stringContaining("cannot hold"),
      });
    }
  });

  it("keeps UTC on a schedule starter with no timezone", () => {
    const starter = cronStarter();
    delete (starter.triggerConfig as Record<string, unknown>).timezone;
    const plan = planStarterConversion({
      starter,
      playbook: PB,
      subject: NO_SUBJECT,
    });
    expect(plan).toMatchObject({
      ok: true,
      activator: { on: "schedule", timezone: "UTC" },
    });
  });

  it("skips a schedule starter of a playbook that works on a subject kind", () => {
    const plan = planStarterConversion({
      starter: cronStarter(),
      playbook: { ...PB, subjectProfile: { profileSlug: "prospect" } },
      subject: NO_SUBJECT,
    });
    expect(plan).toMatchObject({
      ok: false,
      reason: expect.stringContaining("subject kind"),
    });
  });

  it("leaves a starter whose params the playbook does not declare", () => {
    expect(
      planStarterConversion({
        starter: cronStarter({}, { paramsMapping: { market: "FR" } }),
        playbook: PB,
        subject: NO_SUBJECT,
      })
    ).toMatchObject({ ok: false, reason: expect.stringContaining("market") });
  });

  it("leaves a starter of a playbook that is not live", () => {
    expect(
      planStarterConversion({
        starter: cronStarter(),
        playbook: { ...PB, status: "archived" },
        subject: NO_SUBJECT,
      })
    ).toMatchObject({ ok: false });
  });
});

// ── the conversion over real rows ────────────────────────────────────────────

async function insertPlaybook(over: {
  name: string;
  params?: PlaybookParam[];
}) {
  const id = randomUUID();
  await h.client!.query(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, subject_profile, params, stages)
     values ($1,$2,'user-1',$3,'g','active','{}'::jsonb,$4::jsonb,'[]'::jsonb)`,
    [id, WS, over.name, JSON.stringify(over.params ?? DECLARED)]
  );
  return id;
}

async function insertStarter(
  playbookId: string,
  over: {
    name: string;
    flow?: Record<string, unknown>;
    cron?: string;
    params?: Record<string, string>;
    status?: string;
  }
) {
  const id = randomUUID();
  const cron = over.cron ?? "0 7 * * 1-5";
  await h.client!.query(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status)
     values ($1,$2,'user-1',$3,'cron',$4::jsonb,$5::jsonb,$6)`,
    [
      id,
      WS,
      over.name,
      JSON.stringify({ expression: cron, cron, timezone: "Europe/Paris" }),
      JSON.stringify(
        over.flow ??
          flowOf({ label: "Run", playbookId, paramsMapping: over.params ?? {} })
      ),
      over.status ?? "active",
    ]
  );
  await h.client!.query(
    `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'starter')`,
    [playbookId, id]
  );
  return id;
}

function recorder(over: Partial<StarterConversionDeps> = {}) {
  const calls = {
    declared: [] as Array<{
      playbookId: string;
      subjectProfile: Record<string, unknown>;
    }>,
    archived: [] as string[],
    checked: [] as string[],
  };
  const deps: StarterConversionDeps = {
    async declareActivator(i) {
      calls.declared.push({
        playbookId: i.playbookId,
        subjectProfile: i.subjectProfile,
      });
      return { status: "applied" };
    },
    async activatorInForce(i) {
      calls.checked.push(i.key);
      return { active: true };
    },
    async archiveStarter(i) {
      calls.archived.push(i.automationId);
      return { status: "proposed", proposalId: randomUUID() };
    },
    ...over,
  };
  return { deps, calls };
}

describe("convertStartersToActivators", () => {
  beforeAll(async () => {
    await h.client!.exec(pgliteAllTablesDdl());
    await h.client!.query(
      "insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'Space', '{}')",
      [WS, USER]
    );
  });
  beforeEach(async () => {
    await h.client!.exec(
      "delete from playbook_automations; delete from links; delete from skills; delete from automations; delete from playbooks;"
    );
  });

  it("files the activator and the starter's retirement, and writes nothing else", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    const starter = await insertStarter(pb, {
      name: "Prospects weekdays",
      params: { audience: "A", count: "10" },
    });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      automationId: starter,
      status: "converted",
      activatorWrite: "applied",
      retireWrite: "proposed",
    });
    expect(out[0]!.proposalIds).toHaveLength(1);
    expect(calls.archived).toEqual([starter]);
    expect(calls.declared).toHaveLength(1);
    expect(
      (calls.declared[0]!.subjectProfile.activators as PlaybookActivator[])[0]
    ).toMatchObject({ on: "schedule", params: { audience: "A", count: "10" } });
    // The conversion itself changed no row: the starter is still live.
    const { rows } = await h.client!.query<{ status: string }>(
      "select status from automations where id = $1",
      [starter]
    );
    expect(rows[0]!.status).toBe("active");
  });

  it("two variants of one process become two activators on it", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, {
      name: "A weekdays",
      params: { audience: "A", count: "10" },
    });
    await insertStarter(pb, {
      name: "B Mondays",
      cron: "0 6 * * 1",
      params: { audience: "B" },
    });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out.map((o) => o.status)).toEqual(["converted", "converted"]);
    // ONE playbook write carries both activators.
    expect(calls.declared).toHaveLength(1);
    expect(calls.archived).toHaveLength(2);
    const last = calls.declared.at(-1)!.subjectProfile
      .activators as PlaybookActivator[];
    expect(last).toHaveLength(2);
    expect(new Set(last.map((a) => a.cron)).size).toBe(2);
  });

  it("leaves a real flow alone and asks the doors for nothing about it", async () => {
    const pb = await insertPlaybook({ name: "Fix a finding" });
    const flow = await insertStarter(pb, {
      name: "Fix a picked finding in code",
      flow: flowOf({ playbookId: pb }, true),
    });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out).toEqual([
      expect.objectContaining({ automationId: flow, status: "skipped" }),
    ]);
    expect(calls.declared).toEqual([]);
    expect(calls.archived).toEqual([]);
  });

  it("a paused starter is left for a person", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "old", status: "paused" });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({ status: "skipped" });
    expect(calls.declared).toEqual([]);
  });

  it("a dry run reports and writes nothing", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
      dryRun: true,
    });
    expect(out[0]).toMatchObject({ status: "would_convert" });
    expect(calls.declared).toEqual([]);
    expect(calls.archived).toEqual([]);
  });

  it("when the activator cannot be declared the starter is NOT retired", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps, calls } = recorder({
      declareActivator: async () => {
        throw new Error("denied");
      },
    });
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({ status: "failed", reason: "denied" });
    expect(calls.archived).toEqual([]);
  });

  it("an activator that is only a proposal does not archive its starter", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps, calls } = recorder({
      declareActivator: async () => ({
        status: "proposed",
        proposalId: randomUUID(),
      }),
    });
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({
      status: "converted",
      activatorWrite: "proposed",
    });
    expect(out[0]!.retireWrite).toBeUndefined();
    expect(calls.archived).toEqual([]);
  });

  it("an applied activator whose rule is not in force is a failure, not an archive", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps, calls } = recorder({
      activatorInForce: async () => ({
        active: false,
        reason: "no compiled rule exists for it",
      }),
    });
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("not in force"),
    });
    expect(calls.archived).toEqual([]);
  });

  it("skips a schedule starter of a playbook with a subject kind, asking the doors for nothing", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await h.client!.query(
      `update playbooks set subject_profile = '{"profileSlug":"prospect"}'::jsonb where id = $1`,
      [pb]
    );
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps, calls } = recorder();
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("subject kind"),
    });
    expect(calls.declared).toEqual([]);
    expect(calls.archived).toEqual([]);
  });

  // A declare that lands on the row, as the real playbook write does.
  const landing: StarterConversionDeps["declareActivator"] = async (i) => {
    await h.client!.query(
      "update playbooks set subject_profile = $2::jsonb where id = $1",
      [i.playbookId, JSON.stringify(i.subjectProfile)]
    );
    return { status: "applied" };
  };

  it("a re-run finishes a starter whose activator went live after the first run", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    const starter = await insertStarter(pb, {
      name: "A",
      params: { audience: "A" },
    });
    const first = recorder({
      declareActivator: landing,
      activatorInForce: async () => ({ active: false, reason: "compiling" }),
    });
    const out1 = await convertStartersToActivators({
      deps: first.deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out1[0]).toMatchObject({ status: "failed" });
    expect(first.calls.archived).toEqual([]);

    // The rule is live now: the second run archives only, declaring nothing.
    const second = recorder({ declareActivator: landing });
    const out2 = await convertStartersToActivators({
      deps: second.deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out2[0]).toMatchObject({
      automationId: starter,
      status: "converted",
      retireWrite: "proposed",
    });
    expect(second.calls.declared).toEqual([]);
    expect(second.calls.archived).toEqual([starter]);
  });

  it("a re-run before the activator is live keeps the starter and says to run again", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    await convertStartersToActivators({
      deps: recorder({
        declareActivator: landing,
        activatorInForce: async () => ({ active: false }),
      }).deps,
      userId: USER,
      workspaceId: WS,
    });
    const again = recorder({
      declareActivator: landing,
      activatorInForce: async () => ({ active: false }),
    });
    const out = await convertStartersToActivators({
      deps: again.deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("run again"),
    });
    expect(again.calls.declared).toEqual([]);
    expect(again.calls.archived).toEqual([]);
  });

  it("an archive that fails after the activator is live says both starts run", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    await insertStarter(pb, { name: "A", params: { audience: "A" } });
    const { deps } = recorder({
      archiveStarter: async () => {
        throw new Error("archive refused");
      },
    });
    const out = await convertStartersToActivators({
      deps,
      userId: USER,
      workspaceId: WS,
    });
    expect(out[0]).toMatchObject({
      status: "failed",
      activatorWrite: "applied",
      reason: expect.stringContaining("both start the process"),
    });
  });

  it("activatorInForce reads the compiled rule, its draft mark and its automations", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    const key = "schedule:test";
    const check = () => activatorInForce({ playbookId: pb, key });
    expect((await check()).active).toBe(false); // no rule

    const rule = randomUUID();
    await h.client!.query(
      `insert into skills (id, user_id, name, category, metadata) values ($1, 'user-1', 'rule', 'rule', $2::jsonb)`,
      [
        rule,
        JSON.stringify({
          rule: {
            v: 1,
            intent: "start",
            scope: { kind: "workspace", workspaceId: WS },
            seed: { template: `playbook-activator:${pb}`, key, hash: "h" },
            behaviours: [],
          },
        }),
      ]
    );
    expect(await check()).toMatchObject({
      active: false,
      reason: expect.stringContaining("no automation"),
    });

    const auto = randomUUID();
    await h.client!.query(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status)
       values ($1,$2,'user-1','compiled','cron','{}'::jsonb,'{}'::jsonb,'paused')`,
      [auto, WS]
    );
    await h.client!.query(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(),'skill',$1,'automation',$2,'activates')`,
      [rule, auto]
    );
    expect(await check()).toMatchObject({
      active: false,
      reason: expect.stringContaining("not active"),
    });

    await h.client!.query(
      "update automations set status = 'active' where id = $1",
      [auto]
    );
    expect(await check()).toEqual({ active: true });

    await h.client!.query(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true') where id = $1`,
      [rule]
    );
    expect(await check()).toMatchObject({
      active: false,
      reason: expect.stringContaining("draft"),
    });
  });

  it("reads only the starters of spaces the caller can see", async () => {
    const pb = await insertPlaybook({ name: "Prospect list" });
    const starter = await insertStarter(pb, {
      name: "A",
      params: { audience: "A" },
    });
    const { deps } = recorder();
    const seenBy = async (userId: string, workspaceId: string | null) =>
      (
        await convertStartersToActivators({
          deps,
          userId,
          workspaceId,
          dryRun: true,
        })
      ).map((o) => o.automationId);
    expect(await seenBy(USER, null)).toEqual([starter]);
    expect(await seenBy("someone-else", null)).toEqual([]);
    expect(await seenBy("someone-else", WS)).toEqual([]);
  });
});
