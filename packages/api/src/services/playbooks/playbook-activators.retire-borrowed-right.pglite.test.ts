/**
 * An agent that may `playbook.update` but not `rule.update` archives a
 * playbook: the start rule and its automation must go off (the playbook's own
 * activator retire passes `retiresOwnPlaybookStart`), and nothing else may be
 * borrowed from that right.
 *
 * PGlite, every table, the REAL gate (`updateRuleGoverned` ->
 * `checkPermissionOrPropose`, rung 1's capability list included). The options
 * passed are exactly those `playbook-activators.ts` passes at its retire sites
 * (`asPlaybookChange`). Not driven here: `applyPlaybookActivators` itself
 * (mocked-door coverage in `playbook-activators.test.ts`).
 *
 * NEGATIVE CONTROLS:
 *  - drop the `verifiedStartRetire` branch of `judgedWriteOf`
 *    (utils/permission-check.ts): "archive retires" goes red (capability denial).
 *  - make `verifiedStartRetire` return the claim without `isStartOfPlaybook`:
 *    "a rule this playbook did not make" and "another playbook's id" go red.
 *  - drop the `data?.draft !== true` test there: "re-activating" goes red.
 *  - judge every rule edit as `playbook.update` (ignore the claim check):
 *    "directly" goes red.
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
vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { updateRuleGoverned } from "../rules/update.js";
import { buildRuleMetadata } from "../rules/index.js";
import { activatorSeedTemplate } from "./playbook-activators.js";

const P = randomUUID();
const AG = randomUUID();
const W = randomUUID();
const PB = randomUUID();
const OTHER_PB = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** An APPROVED, live rule with an active automation, stamped with `template`. */
async function seedStart(intent: string, template: string | null) {
  const ruleId = randomUUID();
  const meta = {
    ...buildRuleMetadata({
      intent,
      scope: { kind: "workspace" },
      behaviours: [],
    }),
    ...(template ? { seed: { template, key: "weekly", hash: "h" } } : {}),
  };
  await q(
    `insert into skills (id, user_id, agent_user_id, workspace_id, kind, scope, category, name, description, body, status, approved, tags, metadata)
     values ($1,$2,$3,$4,'instruction','workspace','rule',$5,$5,$5,'active',true,'{rule}',$6::jsonb)`,
    [
      ruleId,
      P,
      AG,
      W,
      intent,
      JSON.stringify({ rule: meta, strength: "guidance" }),
    ]
  );
  const automationId = randomUUID();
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
  // The agent's stored capability list: playbook.update, NOT rule.update.
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type, agent_metadata) values ($1,'ag@x.test','agent',$2,'claude-code',$3::jsonb)`,
    [AG, P, JSON.stringify({ capabilities: ["playbook.update"] })]
  );
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1,'W',$2,'ready','{}'::jsonb)`,
    [W, P]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), W, P]
  );
  for (const id of [PB, OTHER_PB]) {
    await q(
      `insert into playbooks (id, name, workspace_id, created_by, status, stages) values ($1,'Weekly',$2,$3,'archived','[]'::jsonb)`,
      [id, W, P]
    );
  }
  // The person lets the agent change playbooks on its own; rules stay unruled.
  await q(
    `insert into governance_rules (principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
     values ('agent',$1,'workspace',$2,'action','playbook.update','auto',$3)`,
    [AG, W, P]
  );
}, 120_000);

const statusOf = async (automationId: string) =>
  (
    await q<{ status: string }>(
      `select status from automations where id = $1`,
      [automationId]
    )
  )[0]!.status;
const isDraft = async (ruleId: string) =>
  (
    await q<{ draft: boolean }>(
      `select coalesce((metadata->'rule'->>'draft')::boolean, false) as draft from skills where id = $1`,
      [ruleId]
    )
  )[0]!.draft;

/** What `applyPlaybookActivators` passes to retire a start (`asPlaybookChange`). */
const retire = (ruleId: string, playbookId = PB) =>
  updateRuleGoverned({
    userId: P,
    agentUserId: AG,
    ruleId,
    workspaceId: W,
    intent: "Weekly start.",
    scope: { kind: "workspace", workspaceId: W },
    draft: true,
    auditSource: "playbook-activator",
    grantNamedPermission: {
      subject: "playbook",
      action: "update",
      workspaceId: W,
    },
    retiresOwnPlaybookStart: { playbookId },
  } as never);

describe("an agent with playbook.update but not rule.update archives a playbook", () => {
  it("retires the start rule and switches its automation off", async () => {
    const { ruleId, automationId } = await seedStart(
      "Weekly start.",
      activatorSeedTemplate(PB)
    );
    const r = await retire(ruleId);
    expect(r.status).toBe("updated");
    expect(await isDraft(ruleId)).toBe(true);
    expect(await statusOf(automationId)).toBe("archived");
  });

  it("the same agent changing that rule directly is still denied", async () => {
    const { ruleId, automationId } = await seedStart(
      "Weekly start.",
      activatorSeedTemplate(PB)
    );
    const r = await updateRuleGoverned({
      userId: P,
      agentUserId: AG,
      ruleId,
      workspaceId: W,
      intent: "Something else entirely.",
      scope: { kind: "workspace", workspaceId: W },
      draft: true,
    } as never);
    expect(r.status).toBe("denied");
    expect(await isDraft(ruleId)).toBe(false);
    expect(await statusOf(automationId)).toBe("active");
  });

  it("a rule this playbook did not make is denied, with the same claim", async () => {
    const human = await seedStart("A person's rule.", null);
    const other = await seedStart(
      "Another playbook's start.",
      activatorSeedTemplate(OTHER_PB)
    );
    for (const { ruleId, automationId } of [human, other]) {
      const r = await retire(ruleId);
      expect(r.status).toBe("denied");
      expect(await isDraft(ruleId)).toBe(false);
      expect(await statusOf(automationId)).toBe("active");
    }
  });

  it("naming another playbook's id does not borrow its right for this rule", async () => {
    const { ruleId } = await seedStart(
      "Weekly start.",
      activatorSeedTemplate(PB)
    );
    const r = await retire(ruleId, OTHER_PB);
    expect(r.status).toBe("denied");
    expect(await isDraft(ruleId)).toBe(false);
  });

  it("re-activating does not switch the start back on under the borrowed right", async () => {
    const { ruleId, automationId } = await seedStart(
      "Weekly start.",
      activatorSeedTemplate(PB)
    );
    expect((await retire(ruleId)).status).toBe("updated");
    const r = await updateRuleGoverned({
      userId: P,
      agentUserId: AG,
      ruleId,
      workspaceId: W,
      intent: "Weekly start.",
      scope: { kind: "workspace", workspaceId: W },
      sentence: {
        trigger: {
          triggerType: "event",
          subjectCategory: "entity",
          actionVerb: "created",
        },
        conditions: [],
        actions: [{ type: "notify", config: { message: "x" } }],
      },
      draft: false,
      // Even carrying the claim: only a draft is ever covered.
      retiresOwnPlaybookStart: { playbookId: PB },
    } as never);
    expect(r.status).toBe("denied");
    expect(await isDraft(ruleId)).toBe(true);
    expect(await statusOf(automationId)).toBe("archived");
  });
});
