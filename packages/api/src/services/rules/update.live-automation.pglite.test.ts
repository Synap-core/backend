/**
 * An agent's edit of an UNAPPROVED rule that owns an ACTIVE automation is a
 * proposal, also when the person set rule edits to "auto" for that agent
 * (security review of 4d504dad, 23 Dec, finding C). Without the hold, the
 * edit rewrote the running automation in place, as the person, past the
 * automation-edit floor no setting lifts.
 *
 * PGlite, every table, the REAL gate (`updateRuleGoverned` →
 * `checkPermissionOrPropose`) and the REAL automation door; only delivery side
 * effects are stubbed (same harness as delete-document.pglite.test.ts).
 *
 * NEGATIVE CONTROL: drop the `!row.approved` branch of `ruleEditHold`
 * (services/rules/update.ts) and "the agent's new THEN never reaches the live
 * automation" goes red: the automation is rewritten and stays active.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    owed: [] as Array<Record<string, unknown>>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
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
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
  oweEvent: async (_tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push(fact);
    return { id: globalThis.crypto.randomUUID(), at: new Date() };
  },
  dispatchOwed: async () => 0,
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { updateRuleGoverned } from "./update.js";
import { buildRuleMetadata } from "./index.js";

const P = randomUUID();
const AG = randomUUID();
const W = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const SENT = (message: string) => ({
  trigger: {
    triggerType: "event",
    subjectCategory: "entity",
    actionVerb: "created",
  },
  conditions: [],
  actions: [{ type: "notify", config: { message } }],
});

/** An agent-authored rule (born unapproved, as create.ts:557 writes it). */
async function seedRule(intent: string, withActiveAutomation: boolean) {
  const ruleId = randomUUID();
  const meta = buildRuleMetadata({
    intent,
    scope: { kind: "workspace" },
    behaviours: [],
  });
  await q(
    `insert into skills (id, user_id, agent_user_id, workspace_id, kind, scope, category, name, description, body, status, approved, tags, metadata)
     values ($1,$2,$3,$4,'instruction','workspace','rule',$5,$5,$5,'active',false,'{rule}',$6::jsonb)`,
    [
      ruleId,
      P,
      AG,
      W,
      intent,
      JSON.stringify({ rule: meta, strength: "guidance" }),
    ]
  );
  let automationId: string | null = null;
  if (withActiveAutomation) {
    automationId = randomUUID();
    await q(
      `insert into automations (id, created_by, workspace_id, name, trigger_type, trigger_config, flow_definition, status, metadata)
       values ($1,$2,$3,'r','event','{"eventPattern":"entity.create.completed"}'::jsonb,
               '{"nodes":[],"edges":[]}'::jsonb,'active',$4::jsonb)`,
      [automationId, P, W, JSON.stringify({ ruleId, kind: "rule" })]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, workspace_id)
       values (gen_random_uuid(),'skill',$1,'automation',$2,'activates',$3,$4)`,
      [ruleId, automationId, P, W]
    );
  }
  return { ruleId, automationId };
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists links_active_uq_test on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  await q(
    `insert into users (id, email, user_type) values ($1,'p@x.test','human')`,
    [P]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type) values ($1,'ag@x.test','agent',$2,'claude-code')`,
    [AG, P]
  );
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1,'W',$2,'ready','{}'::jsonb)`,
    [W, P]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), W, P]
  );
}, 120_000);

const ruleRow = async (id: string) =>
  (
    await q<{ approved: boolean; body: string }>(
      `select approved, body from skills where id = $1`,
      [id]
    )
  )[0]!;

const automationRow = async (id: string) =>
  (
    await q<{ status: string; flow: string }>(
      `select status, flow_definition::text as flow from automations where id = $1`,
      [id]
    )
  )[0]!;

describe("an agent's edit of an unapproved rule, under an auto setting on rule.update", () => {
  beforeAll(async () => {
    await q(
      `insert into governance_rules (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       values ('agent',$1,'workspace',$2,'action','rule.update','auto',$3)`,
      [AG, W, P]
    );
  });

  it("the agent's new THEN never reaches the live automation: the edit is a proposal", async () => {
    const { ruleId, automationId } = await seedRule(
      "Ping on new record.",
      true
    );
    const before = await automationRow(automationId!);
    const r = await updateRuleGoverned({
      userId: P,
      agentUserId: AG,
      workspaceId: W,
      ruleId,
      intent: "Ping on new record, loudly.",
      scope: { kind: "workspace" },
      sentence: SENT("AGENT-CHANGED"),
    } as never);
    expect(r.status).toBe("proposed");
    expect(await automationRow(automationId!)).toEqual(before);
    const live = await q<{ id: string }>(
      `select id from automations where metadata->>'ruleId' = $1 and status = 'active' and flow_definition::text like '%AGENT-CHANGED%'`,
      [ruleId]
    );
    expect(live).toEqual([]);
  });

  it("a rule with no live automation keeps the auto setting: the edit applies, still unapproved", async () => {
    const { ruleId } = await seedRule("Be kind.", false);
    const r = await updateRuleGoverned({
      userId: P,
      agentUserId: AG,
      workspaceId: W,
      ruleId,
      intent: "Be kind and brief.",
      scope: { kind: "workspace" },
    } as never);
    expect(r.status).not.toBe("proposed");
    expect(r.status).not.toBe("denied");
    expect(await ruleRow(ruleId)).toEqual({
      approved: false,
      body: "Be kind and brief.",
    });
  });

  it("the person's own edit of the same live rule applies to its automation", async () => {
    const { ruleId, automationId } = await seedRule(
      "Ping on new record.",
      true
    );
    const r = await updateRuleGoverned({
      userId: P,
      workspaceId: W,
      ruleId,
      intent: "Ping on new record, quietly.",
      scope: { kind: "workspace" },
      sentence: SENT("PERSON-CHANGED"),
    } as never);
    expect(r.status).not.toBe("proposed");
    expect(r.status).not.toBe("denied");
    const after = await automationRow(automationId!);
    expect(after.status).toBe("active");
    expect(after.flow).toContain("PERSON-CHANGED");
  });
});
