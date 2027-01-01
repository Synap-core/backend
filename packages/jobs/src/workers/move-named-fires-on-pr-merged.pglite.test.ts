/**
 * END TO END on PGlite (founder decision a74280cf; finding 54095e11): a
 * `dev.pr_merged` fact recorded by the founder's AGENT fires the founder's
 * stored "A merged PR closes the findings it names" automation
 * (`__fixtures__/fixes-finding-automation.ts`), and its steps move the
 * finding the PR body names to fixed.
 *
 * Real: the trigger matcher's selection (`handleAutomationTriggerMatch`: the
 * person binding `actorsOfSamePerson`, the actor's workspace floor through
 * `membershipHolderIds`, the rule-expiry and audience floors), the flow's
 * guard (`executeGuardStep`, its repository check read from the automation's
 * STATE) and the `move_named` step with the real status door. Replaced: the
 * run creation (`fireAutomationRun`, recorded: what it is asked to start is
 * the proof), the governance verdict (granted: the ladder is tested where it
 * lives) and event delivery.
 *
 * 54095e11 said an automation only matched events whose userId was its
 * createdBy, so an agent's fact never fired its person's rule. This
 * automation lives in a SPACE, and a pod-wide fact reaches a space's
 * automations through the ACTOR's workspace floor, which resolves an agent to
 * the person it acts for (`membershipHolderIds`). The rows prove it: the
 * fact's actor is the AGENT, the automation's owner is the PERSON, and
 * another person's automation in a space the agent's person is not in never
 * fires. (The pod-wide branch's person binding, decision 782c862e, is
 * `automation-trigger-matcher.pod-wide.test.ts`'s; this automation does not
 * ride it.)
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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
  };
  return state;
});
const fired = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init() };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({ send: async () => "job" }),
    dispatchLifecycleTransition: async () => undefined,
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/automation-fire.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    fireAutomationRun: async (args: Record<string, unknown>) => {
      fired.push(args);
    },
  };
});
vi.mock("../utils/automation-governance.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkAutomationWriteOrPropose: async () => ({ granted: true }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import * as schema from "@synap/database/schema";
import { buildStoredConstraints, declareLifecycle } from "@synap/database";
import { handleAutomationTriggerMatch } from "./automation-trigger-matcher.js";
import { executeGuardStep } from "./steps/control-flow.js";
import { executeOutputStep } from "./steps/output.js";
import type { StepContext } from "./automation-executor-types.js";
import { FIXES_FINDING_AUTOMATION as CARD } from "./__fixtures__/fixes-finding-automation.js";
import { automationsMovingOnFact } from "./move-named-on-fact.js";

const FOUNDER = randomUUID();
const AGENT = randomUUID(); // an agent the founder created (posts dev facts)
const OTHER_PERSON = randomUUID();
const BUILDER = randomUUID(); // the founder's space
const ELSEWHERE = randomUUID(); // a space only OTHER_PERSON is in
const RULE = randomUUID();
const FOREIGN_RULE = randomUUID();
const FINDING_KIND = randomUUID();
const FINDING = randomUUID();

const PR_URL = "https://github.com/Synap-core/backend/pull/2001";
const fact = (over: Record<string, unknown> = {}) => ({
  repo: "Synap-core/backend",
  number: 2001,
  url: PR_URL,
  intoDefault: true,
  body: `Fixes the loop.\n\nFixes-finding: ${FINDING.slice(0, 8)}\n`,
  ...over,
});

async function automation(
  id: string,
  owner: string,
  workspaceId: string
): Promise<void> {
  await h.client!.query(
    `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, state)
     values ($1, $2, $3, $4, 'active', 'event', $5::jsonb, $6::jsonb, $7::jsonb)`,
    [
      id,
      CARD.name,
      workspaceId,
      owner,
      JSON.stringify(CARD.triggerConfig),
      JSON.stringify(CARD.flowDefinition),
      JSON.stringify(CARD.state),
    ]
  );
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => {
      try {
        getTableConfig(t as PgTable);
        return true;
      } catch {
        return false;
      }
    }
  );
  for (const t of new Map(
    tables.map((t) => [getTableConfig(t).name, t])
  ).values())
    await h.client!.exec(pgliteTableDdl(t));
  // The producer key's index (0502): what makes a second owe of it a no-op.
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  await h.client!.query(
    `insert into users (id, email, user_type, created_by_user_id) values
       ($1, 'founder@example.test', 'human', null),
       ($2, 'agent@example.test', 'agent', $1),
       ($3, 'other@example.test', 'human', null)`,
    [FOUNDER, AGENT, OTHER_PERSON]
  );
  await h.client!.query(
    `insert into workspaces (id, name, owner_id) values ($1, 'Builder', $2), ($3, 'Elsewhere', $4)`,
    [BUILDER, FOUNDER, ELSEWHERE, OTHER_PERSON]
  );
  await h.client!.query(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner')`,
    [BUILDER, FOUNDER, ELSEWHERE, OTHER_PERSON]
  );
  await automation(RULE, FOUNDER, BUILDER);
  await automation(FOREIGN_RULE, OTHER_PERSON, ELSEWHERE);

  await h.client!.query(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, workspace_id) values ($1, 'finding', 'Finding', 'kind', true, null)`,
    [FINDING_KIND]
  );
  const db = (await h.init()) as any;
  const defId = randomUUID();
  await db.insert(schema.propertyDefs).values({
    id: defId,
    slug: "status",
    valueType: "string",
    profileId: FINDING_KIND,
    constraints: buildStoredConstraints({
      enumOptions: [
        { key: "open", category: "open" },
        { key: "fixing", category: "active" },
        { key: "fixed", category: "done" },
        { key: "verified", category: "done" },
        { key: "wont_fix", category: "lost", humanOnly: true },
      ] as never,
    }),
  });
  await db
    .insert(schema.profileProperties)
    .values({ profileId: FINDING_KIND, propertyDefId: defId });
  await declareLifecycle(db, {
    profileId: FINDING_KIND,
    propertySlug: "status",
  });
  // A pod-wide finding, filed by the founder's agent for the founder.
  await h.client!.query(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, status_category, properties)
     values ($1, $2, null, 'finding', $3, 'Findings stay open after merge', 'fixing', 'active', $4::jsonb)`,
    [
      FINDING,
      FOUNDER,
      FINDING_KIND,
      JSON.stringify({
        status: "fixing",
        evidence: "9 Dec: 8 findings still open",
      }),
    ]
  );
}, 120_000);

describe("a merged PR closes the findings it names (stored automation)", () => {
  it("a dev.pr_merged recorded by the founder's agent fires the founder's automation, not another person's", async () => {
    fired.length = 0;
    await handleAutomationTriggerMatch({
      data: {
        eventType: "dev.pr_merged",
        subjectId: "Synap-core/backend#2001",
        userId: AGENT,
        workspaceId: null,
        data: fact(),
      },
    } as never);
    expect(fired.map((f) => [f.automationId, f.runWorkspaceId])).toEqual([
      [RULE, BUILDER],
    ]);
  });

  it("an unverified run (a code-host delivery) moves nothing and says why (finding 56960c4a)", async () => {
    const ctx = {
      trigger: { payload: { data: fact() }, subject: null },
      steps: {},
      automation: { id: RULE, state: CARD.state },
    } as unknown as StepContext;
    const close = CARD.flowDefinition.nodes.find((n) => n.id === "close")!;
    const out = await executeOutputStep(
      close.data as never,
      ctx,
      BUILDER,
      {
        automationRunId: "run-0",
        automationId: RULE,
        chainDepth: 0,
        rootRunId: "run-0",
        chainAutomationIds: [],
        unverified: true,
      } as never,
      FOUNDER,
      FOUNDER,
      { nodeId: "close", stepRunId: "sr-0" }
    );
    expect(out).toMatchObject({
      status: "unverified",
      held: true,
      moved: 0,
      outcomes: [{ entityId: FINDING, result: "unverified" }],
    });
    const { rows } = await h.client!.query<{
      status: string;
      properties: Record<string, unknown>;
    }>(`select status, properties from entities where id = $1`, [FINDING]);
    expect(rows[0]!.status).toBe("fixing");
    expect(rows[0]!.properties.evidence).toBe("9 Dec: 8 findings still open");
  });

  it("the person's automation is the one an unverified merge would set off, only when its body names a record", async () => {
    expect(
      await automationsMovingOnFact({
        userId: FOUNDER,
        eventType: "dev.pr_merged",
        data: fact(),
      })
    ).toEqual([CARD.name]);
    expect(
      await automationsMovingOnFact({
        userId: FOUNDER,
        eventType: "dev.pr_merged",
        data: fact({ body: "No finding named here." }),
      })
    ).toEqual([]);
    expect(
      await automationsMovingOnFact({
        userId: FOUNDER,
        eventType: "dev.pr_closed",
        data: fact(),
      })
    ).toEqual([]);
  });

  it("an automation with any other step an unverified run holds is asked about too, a read-only one is not", async () => {
    const flow = (outputType: string) => ({
      nodes: [
        { id: "t", type: "trigger", data: { label: "t" } },
        {
          id: "x",
          type: "output",
          data: { label: "x", outputType, config: {} },
        },
      ],
      edges: [{ id: "e", source: "t", target: "x" }],
    });
    const ids: string[] = [];
    for (const [name, outputType] of [
      ["Writes on merge", "entity_update"],
      ["Only notes state", "set_state"],
    ] as const) {
      const id = randomUUID();
      ids.push(id);
      await h.client!.query(
        `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, state)
         values ($1, $2, $3, $4, 'active', 'event', $5::jsonb, $6::jsonb, '{}'::jsonb)`,
        [
          id,
          name,
          BUILDER,
          FOUNDER,
          JSON.stringify(CARD.triggerConfig),
          JSON.stringify(flow(outputType)),
        ]
      );
    }
    try {
      const names = await automationsMovingOnFact({
        userId: FOUNDER,
        eventType: "dev.pr_merged",
        data: fact({ body: "No finding named here." }),
      });
      expect(names).toEqual(["Writes on merge"]);
    } finally {
      for (const id of ids)
        await h.client!.query(`delete from automations where id = $1`, [id]);
    }
  });

  it("its steps move the named finding to fixed, with the PR in its evidence", async () => {
    const ctx = {
      trigger: { payload: { data: fact() }, subject: null },
      steps: {},
      automation: { id: RULE, state: CARD.state },
    } as unknown as StepContext;
    const guard = CARD.flowDefinition.nodes.find((n) => n.id === "ours")!;
    expect(executeGuardStep(guard.data as never, ctx)).toMatchObject({
      status: "passed",
    });
    const close = CARD.flowDefinition.nodes.find((n) => n.id === "close")!;
    const out = await executeOutputStep(
      close.data as never,
      ctx,
      BUILDER,
      {
        automationRunId: "run-1",
        automationId: RULE,
        chainDepth: 0,
        rootRunId: "run-1",
        chainAutomationIds: [],
      } as never,
      FOUNDER,
      FOUNDER,
      { nodeId: "close", stepRunId: "sr-1" }
    );
    expect(out).toMatchObject({ status: "applied", moved: 1 });
    const { rows } = await h.client!.query<{
      status: string;
      properties: Record<string, unknown>;
    }>(`select status, properties from entities where id = $1`, [FINDING]);
    expect(rows[0]!.status).toBe("fixed");
    expect(rows[0]!.properties.evidence).toBe(
      `9 Dec: 8 findings still open\nFixed by Synap-core/backend#2001 (${PR_URL}), merged.`
    );
  });

  it("the guard refuses a merge into another branch, or a repository not in the automation's state", () => {
    const guard = CARD.flowDefinition.nodes.find((n) => n.id === "ours")!;
    const ctxFor = (data: Record<string, unknown>) =>
      ({
        trigger: { payload: { data }, subject: null },
        steps: {},
        automation: { id: RULE, state: CARD.state },
      }) as unknown as StepContext;
    expect(() =>
      executeGuardStep(
        guard.data as never,
        ctxFor(fact({ intoDefault: false }))
      )
    ).toThrow(/default/);
    expect(() =>
      executeGuardStep(
        guard.data as never,
        ctxFor(fact({ repo: "someone/fork" }))
      )
    ).toThrow(/our repositories/);
  });
});
