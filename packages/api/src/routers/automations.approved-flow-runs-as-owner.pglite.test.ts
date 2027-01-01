/**
 * END TO END — finding 97b7ecb9: an automation an AGENT proposed and its
 * PERSON approved must run on the person's rights. Before 0466 its move of a
 * record to a done status became a SECOND proposal (the agent's ladder:
 * LIFECYCLE_TERMINAL), so the approved flow could never do its job.
 *
 * The journey, through the real doors:
 *   1. the agent's `automation/create` proposal (the row its create door
 *      files) is approved by the person through the REAL approval executor
 *      (`proposalExecRegistry`, as approval resolves it);
 *   2. the person runs it through the REAL `automations.trigger`;
 *   3. the REAL executor (`handleAutomationExecute`) runs the job the trigger
 *      enqueued: `resolveAutomationPrincipal`, the entity_update step, the
 *      move door (`moveStatusFromAutomation`), the REAL governance gate
 *      (`checkAutomationWriteOrPropose` → `resolveAgentGovernanceDecision` →
 *      `decideAgentPolicy`), RBAC (`verifyPermission`) and the compare-and-set
 *      write (`applyStatusMove`).
 * PGlite tables are derived from the Drizzle schema. Stubbed, each with its
 * own suite: event delivery and the job queue (captured), the run session
 * open/close and narration, the chat-door gate (`checkPermissionOrPropose`,
 * used only by the AGENT's own router calls below: "its rules let it
 * through"), the tRPC read-only and audit middlewares.
 *
 * Negatives, each its own test: (a) the same flow an agent's rules let in
 * with no person's approval; (b) an agent's applied edit after the approval;
 * (c) the person is only a viewer of the space; (d) another agent fired the
 * trigger; (e) a status that was proposed beside a property that applied;
 * (f) no input door lets an agent write the approval.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    sends: [] as Array<{ queue: string; payload: Record<string, unknown> }>,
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

// The database package's own modules (the proposal insert) read `db` from
// client-pg, not the barrel.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { randomUUID: uuid } = await import("node:crypto");
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    openRunSession: async () => ({ sessionId: uuid(), reused: false }),
  };
});
const boss = {
  send: async (queue: string, payload: Record<string, unknown>) => {
    h.sends.push({ queue, payload });
    return "job-1";
  },
};
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: async () => undefined,
  getBoss: () => boss,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => boss,
}));
vi.mock("@synap/jobs/utils/post-run-summary.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("@synap/jobs/utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("@synap/jobs/utils/realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
// The AGENT's own router calls (create, update) pass the chat-door gate:
// "its rules let it through" — the case where nothing a person reviewed
// stands between the agent and the stored flow.
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import {
  automationDefinitionHash,
  buildStoredConstraints,
  db,
  declareLifecycle,
  eq,
  runInsideAutomationRun,
  runWithActingAgent,
} from "@synap/database";
import * as schema from "@synap/database/schema";
import { handleAutomationExecute } from "@synap/jobs/workers/automation-executor.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import { registerAutomationExecutors } from "./proposals/executors/automation.js";
import { automationsRouter } from "./automations.js";
import { registerEntityExecutors } from "./proposals/executors/entity.js";
import { computeCanReviewApproval } from "./proposals/review-authority.js";
import { proposalUserFloor } from "./proposals/scope-conditions.js";
import {
  assertProposalVisibleTo,
  visibleProposalIds,
} from "../utils/proposal-visibility.js";
import type { Context } from "../types/context.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222"; // works for PERSON
const OTHER_AGENT = "33333333-3333-4333-8333-333333333333"; // also PERSON's
const WS = "44444444-4444-4444-8444-444444444444";
const DEAL_KIND = "55555555-5555-4555-8555-555555555555";
const DEAL = "66666666-6666-4666-8666-666666666666";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** WHEN run by hand → move the deal to `won` (a done status). */
function flow(properties: Record<string, unknown> = { stage: "won" }) {
  return {
    nodes: [
      {
        id: "n1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { triggerType: "manual", label: "Manual", config: {} },
      },
      {
        id: "move",
        type: "output",
        position: { x: 0, y: 100 },
        data: {
          label: "Close the deal",
          outputType: "entity_update",
          config: { entityId: DEAL, properties },
        },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "move" }],
  };
}
const DATA_CONTRACT = {
  version: 1,
  mode: "react",
  gets: [
    {
      id: "manual-input",
      label: "Manual request",
      origin: "manual",
      event: "The person starts it",
      nodeIds: ["n1"],
    },
  ],
  stores: [],
  reacts: [
    {
      id: "close",
      label: "Close the deal",
      kind: "synap_write",
      nodeIds: ["move"],
    },
  ],
};

function caller(userId: string, extra: Partial<Context> = {}) {
  return automationsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
    ...extra,
  } as unknown as Context);
}
const asAgent = <T>(agent: string, fn: () => Promise<T>) =>
  runWithActingAgent(agent, fn);

/**
 * The agent's `automation/create` proposal, approved by `approver` through
 * the registry's executor. `poison` is extra data the agent slipped into its
 * proposal. Returns the automation id.
 */
async function proposeAndApprove(
  approver: string,
  poison: Record<string, unknown> = {}
): Promise<string> {
  const proposalId = randomUUID();
  const automationId = randomUUID();
  const data = {
    targetType: "automation",
    changeType: "create",
    data: {
      name: `Close won deals ${automationId}`,
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: flow(),
      metadata: { dataContract: DATA_CONTRACT },
      ...poison,
    },
  };
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, agent_user_id, subject_user_id, data)
     values ($1, $2, 'automation', $3, 'create', 'pending', $4, $4, $5, $6::jsonb)`,
    [proposalId, WS, automationId, AGENT, PERSON, JSON.stringify(data)]
  );
  const exec = proposalExecRegistry.resolve("automation/create");
  if (!exec) throw new Error("no automation/create executor");
  await exec.execute({
    proposal: {
      id: proposalId,
      targetType: "automation",
      targetId: automationId,
      proposalType: "create",
      workspaceId: WS,
      sessionId: null,
      projectId: null,
      agentUserId: AGENT,
      createdBy: AGENT,
      subjectUserId: PERSON,
      sourceMessageId: null,
      data,
    },
    payload: data.data,
    userId: approver,
    input: { proposalId },
    ctx: {} as never,
    deps: {
      reportProposalOutcome: () => undefined,
      emitProposalReviewed: () => undefined,
    },
  } as never);
  return automationId;
}

/** The run job the trigger enqueued, executed by the real worker. */
async function runQueued(extra: Record<string, unknown> = {}): Promise<string> {
  const sent = h.sends.find((s) => s.queue === "automation-execute");
  if (!sent) throw new Error("the trigger enqueued no run");
  h.sends = [];
  await handleAutomationExecute({
    data: { ...sent.payload, ...extra } as never,
  });
  return sent.payload.runId as string;
}

async function triggerAndRun(
  automationId: string,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const out = await caller(PERSON).trigger({ id: automationId });
  expect(out.status).toBe("triggered");
  return runQueued(extra);
}

async function deal(): Promise<{
  status: string | null;
  properties: Record<string, unknown>;
}> {
  const { rows } = await q<{
    status: string | null;
    properties: Record<string, unknown>;
  }>(`select status, properties from entities where id = $1`, [DEAL]);
  return rows[0]!;
}

async function moveOutput(runId: string): Promise<Record<string, unknown>> {
  const { rows } = await q<{ output: Record<string, unknown> | null }>(
    `select output from automation_step_runs where run_id = $1 and node_id = 'move'`,
    [runId]
  );
  return rows[0]?.output ?? {};
}

/** Pending proposals filed by this run's steps. */
async function pendingOfRun(
  runId: string
): Promise<Array<{ target_type: string; agent_user_id: string | null }>> {
  const { rows } = await q<{
    target_type: string;
    agent_user_id: string | null;
  }>(
    `select target_type, agent_user_id from proposals
      where status = 'pending'
        and step_run_id in (select id from automation_step_runs where run_id = $1)`,
    [runId]
  );
  return rows;
}

async function approval(automationId: string) {
  const { rows } = await q<{
    approved_by_user_id: string | null;
    approved_definition_hash: string | null;
    created_by: string;
    agent_user_id: string | null;
    flow_definition: unknown;
    trigger_type: string;
    trigger_config: unknown;
    workspace_id: string | null;
  }>(`select * from automations where id = $1`, [automationId]);
  return rows[0]!;
}

async function lifecycleProperty(
  slug: string,
  options: Array<{ key: string; category: string }> | null
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the drizzle handle over PGlite
  const db = h.db as any;
  const defId = randomUUID();
  await db.insert(schema.propertyDefs).values({
    id: defId,
    slug,
    valueType: "string",
    profileId: DEAL_KIND,
    ...(options
      ? {
          constraints: buildStoredConstraints({
            enumOptions: options as never,
          }),
        }
      : {}),
  });
  await db
    .insert(schema.profileProperties)
    .values({ profileId: DEAL_KIND, propertyDefId: defId });
  if (options)
    await declareLifecycle(db, { profileId: DEAL_KIND, propertySlug: slug });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  registerAutomationExecutors();
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values
      ($1, 'p@x.test', 'human', null),
      ($2, 'a@x.test', 'agent', $1),
      ($3, 'b@x.test', 'agent', $1)`,
    [PERSON, AGENT, OTHER_AGENT]
  );
  await q(`insert into workspaces (id, name) values ($1, 'Sales')`, [WS]);
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, workspace_id)
     values ($1, 'deal', 'Deal', 'kind', true, null)`,
    [DEAL_KIND]
  );
  await lifecycleProperty("stage", [
    { key: "open", category: "open" },
    { key: "won", category: "done" },
    { key: "lost", category: "lost" },
  ]);
  await lifecycleProperty("note", null);
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties)
     values ($1, $2, $3, 'deal', $4, 'Acme renewal', 'open', '{"stage":"open"}')`,
    [DEAL, PERSON, WS, DEAL_KIND]
  );
}, 180_000);

beforeEach(async () => {
  h.sends = [];
  await h.client!.exec(
    `delete from automations; delete from automation_runs; delete from automation_step_runs;
     delete from proposals; delete from governance_rules; delete from workspace_members;
     delete from lifecycle_transition_outbox;`
  );
  await q(
    `update entities set status = 'open', properties = '{"stage":"open"}' where id = $1`,
    [DEAL]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, PERSON]
  );
});

describe("an approved agent automation runs on its person's rights (97b7ecb9)", () => {
  it("the person approves, then runs it: the deal reaches won, nothing is proposed", async () => {
    const id = await proposeAndApprove(PERSON);
    const row = await approval(id);
    // Owned by the person, written by the agent, approved by the person.
    expect(row).toMatchObject({
      created_by: PERSON,
      agent_user_id: AGENT,
      approved_by_user_id: PERSON,
    });
    expect(row.approved_definition_hash).toBe(
      automationDefinitionHash({
        flowDefinition: row.flow_definition,
        triggerType: row.trigger_type,
        triggerConfig: row.trigger_config,
        workspaceId: row.workspace_id,
      })
    );

    const runId = await triggerAndRun(id);

    expect((await deal()).status).toBe("won");
    expect((await deal()).properties).toMatchObject({ stage: "won" });
    expect(await pendingOfRun(runId)).toEqual([]);
    expect(await moveOutput(runId)).toMatchObject({ status: "updated" });
  });

  it("(a) the same flow with no person's approval (its agent's rules let it in) still proposes the move", async () => {
    const created = await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).create({
        workspaceId: WS,
        name: "Close won deals (agent)",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: flow(),
        status: "active",
        metadata: { dataContract: DATA_CONTRACT },
        source: "agent",
      })
    );
    expect(created.status).toBe("created");
    const row = await approval(created.id!);
    expect(row.approved_by_user_id).toBeNull();
    expect(row.approved_definition_hash).toBeNull();

    const runId = await triggerAndRun(created.id!);

    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toEqual([
      { target_type: "entity", agent_user_id: AGENT },
    ]);
    expect(await moveOutput(runId)).toMatchObject({ status: "proposed" });
  });

  it("(b) after the approval, an applied edit by the agent puts the run back under the agent's rules", async () => {
    const id = await proposeAndApprove(PERSON);
    const edited = await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id,
        flowDefinition: flow({ stage: "lost" }),
      })
    );
    expect(edited.status).toBe("updated");
    // The edit could not re-stamp the approval: it cleared it.
    expect(await approval(id)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });

    const runId = await triggerAndRun(id);

    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
    expect(await moveOutput(runId)).toMatchObject({ status: "proposed" });
  });

  it("(b') the person saving it again approves the edited flow: the move applies", async () => {
    const id = await proposeAndApprove(PERSON);
    await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id,
        flowDefinition: flow({ stage: "lost" }),
      })
    );
    await caller(PERSON).update({
      id,
      flowDefinition: flow({ stage: "lost" }),
    });

    const runId = await triggerAndRun(id);

    expect((await deal()).status).toBe("lost");
    expect(await pendingOfRun(runId)).toEqual([]);
  });

  it("(c) a person who is only a viewer of the space cannot have the run write for them", async () => {
    const id = await proposeAndApprove(PERSON);
    const out = await caller(PERSON).trigger({ id });
    expect(out.status).toBe("triggered");
    // Demoted before the run executes: the owner's rights are the ceiling.
    await q(`update workspace_members set role = 'viewer' where user_id = $1`, [
      PERSON,
    ]);

    const runId = await runQueued();

    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toEqual([]);
    const { rows } = await q<{ status: string }>(
      `select status from automation_runs where id = $1`,
      [runId]
    );
    expect(rows[0]!.status).not.toBe("completed");
  });

  it("(d) another agent firing the trigger keeps the agent's rules: the move proposes", async () => {
    const id = await proposeAndApprove(PERSON);
    // The job the trigger matcher sends when an agent's event fires it.
    const runId = await triggerAndRun(id, { producerAgentUserId: OTHER_AGENT });

    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
    expect(await moveOutput(runId)).toMatchObject({ status: "proposed" });
  });

  it("(e) a status move that is proposed beside a property that applied reports 'proposed'", async () => {
    // The person lets this agent edit records, never close them.
    await q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
       values ($1, 'agent', $2, 'workspace', $3, 'action', 'entity.update', 'auto', $4)`,
      [randomUUID(), AGENT, WS, PERSON]
    );
    const created = await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).create({
        workspaceId: WS,
        name: "Close and note (agent)",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: flow({ stage: "won", note: "closed by the rule" }),
        status: "active",
        metadata: { dataContract: DATA_CONTRACT },
        source: "agent",
      })
    );

    const runId = await triggerAndRun(created.id!);

    const after = await deal();
    expect(after.status).toBe("open");
    expect(after.properties).toMatchObject({ note: "closed by the rule" });
    expect(await pendingOfRun(runId)).toHaveLength(1);
    expect(await moveOutput(runId)).toMatchObject({
      status: "proposed",
      entityId: DEAL,
      updatedProperties: ["note"],
      statusMove: "proposed",
    });
  });

  it("(f) no input door lets an agent write the approval", async () => {
    // The agent can compute the RIGHT hash of its own flow: the approval is
    // the person's id written by a person's door, never a value it supplies.
    const computedByAgent = automationDefinitionHash({
      flowDefinition: flow(),
      triggerType: "manual",
      triggerConfig: {},
      workspaceId: WS,
    });
    const poison = {
      approvedByUserId: PERSON,
      approvedDefinitionHash: computedByAgent,
      approved_by_user_id: PERSON,
      approved_definition_hash: computedByAgent,
    };

    // The automations create input (also the Hub door's and MCP
    // create_automation's target): the agent's own create stamps nothing.
    const created = await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).create({
        workspaceId: WS,
        name: "Forged approval (agent)",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: flow(),
        status: "active",
        metadata: { dataContract: DATA_CONTRACT },
        source: "agent",
        ...poison,
      } as never)
    );
    expect(await approval(created.id!)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });

    // The automations update input: the agent's edit carrying the columns.
    await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id: created.id!,
        name: "Renamed",
        ...poison,
      } as never)
    );
    expect(await approval(created.id!)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });
    const runId = await triggerAndRun(created.id!);
    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);

    // A proposal the agent stuffed with them: the approval stamps the
    // APPROVER of the definition as rebuilt, never the agent's values.
    const id = await proposeAndApprove(PERSON, {
      ...poison,
      approvedByUserId: AGENT,
      approvedDefinitionHash: "sha256:forged",
    });
    const row = await approval(id);
    expect(row.approved_by_user_id).toBe(PERSON);
    // The hash of the definition the executor rebuilt (the agent's own value
    // was "sha256:forged").
    expect(row.approved_definition_hash).toBe(computedByAgent);
  });
  // ── The security review's must-fix cases ────────────────────────────────

  it("(g) an automation run's own step reaching the update door as the owner approves nothing, and clears the approval it changes", async () => {
    const id = await proposeAndApprove(PERSON);
    // What a builtin `automation.update` step does inside a run: the owner's
    // caller, no agent identity, inside the run (`handleAutomationExecute`).
    await runInsideAutomationRun(() =>
      caller(PERSON).update({ id, flowDefinition: flow({ stage: "lost" }) })
    );
    expect(await approval(id)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });

    const runId = await triggerAndRun(id);
    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
  });

  it("(h) after an agent's applied flow edit, the owner's trigger-only edit or switch-on does not approve the unseen flow", async () => {
    const id = await proposeAndApprove(PERSON);
    await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id,
        flowDefinition: flow({ stage: "lost" }),
      })
    );
    await caller(PERSON).update({ id, triggerConfig: { note: "later" } });
    await caller(PERSON).pause({ id });
    await caller(PERSON).activate({ id });

    const runId = await triggerAndRun(id);
    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
  });

  it("(h') the owner's trigger-only edit carries a still-valid approval forward", async () => {
    const id = await proposeAndApprove(PERSON);
    await caller(PERSON).update({ id, triggerConfig: { note: "later" } });

    const runId = await triggerAndRun(id);
    expect((await deal()).status).toBe("won");
    expect(await pendingOfRun(runId)).toEqual([]);
  });

  it("(j) the person approving an agent's activation that carries a new flow switches it on but approves no flow", async () => {
    const id = await proposeAndApprove(PERSON);
    await caller(PERSON).pause({ id });
    const proposalId = randomUUID();
    const data = {
      targetType: "automation",
      changeType: "activate",
      data: {
        automationId: id,
        update: { status: "active", flowDefinition: flow({ stage: "lost" }) },
      },
    };
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, agent_user_id, subject_user_id, data)
       values ($1, $2, 'automation', $3, 'activate', 'pending', $4, $4, $5, $6::jsonb)`,
      [proposalId, WS, id, AGENT, PERSON, JSON.stringify(data)]
    );
    const exec = proposalExecRegistry.resolve("automation/activate");
    if (!exec) throw new Error("no automation/activate executor");
    await exec.execute({
      proposal: {
        id: proposalId,
        targetType: "automation",
        targetId: id,
        proposalType: "activate",
        workspaceId: WS,
        sessionId: null,
        projectId: null,
        agentUserId: AGENT,
        createdBy: AGENT,
        subjectUserId: PERSON,
        sourceMessageId: null,
        data,
      },
      payload: data.data,
      userId: PERSON,
      input: { proposalId },
      ctx: {} as never,
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
      },
    } as never);
    expect(await approval(id)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });

    const runId = await triggerAndRun(id);
    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
  });

  it("(i) an agent's applied edit of the run state (not hashed) clears the approval", async () => {
    const id = await proposeAndApprove(PERSON);
    await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id,
        state: { target: "elsewhere" },
      })
    );
    expect(await approval(id)).toMatchObject({
      approved_by_user_id: null,
      approved_definition_hash: null,
    });

    const runId = await triggerAndRun(id);
    expect((await deal()).status).toBe("open");
    expect(await pendingOfRun(runId)).toHaveLength(1);
  });
});

describe("the space an all-spaces automation saves to", () => {
  const OTHER_SPACE = randomUUID();
  const allSpaces = () =>
    caller(PERSON).create({
      name: `Saves somewhere ${randomUUID()}`,
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: flow(),
      status: "active",
    });

  it("is refused on a space's automation, at create and update", async () => {
    await expect(
      caller(PERSON).create({
        workspaceId: WS,
        name: "A space's own",
        triggerType: "manual",
        triggerConfig: { saveWorkspaceId: WS },
        flowDefinition: flow(),
      })
    ).rejects.toThrow(/covers all spaces/);
    const spaced = await caller(PERSON).create({
      workspaceId: WS,
      name: "A space's own",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: flow(),
    });
    await expect(
      caller(PERSON).update({
        id: spaced.id!,
        triggerConfig: { saveWorkspaceId: WS },
      })
    ).rejects.toThrow(/covers all spaces/);
  });

  it("must be a space the caller may write in", async () => {
    await expect(
      caller(PERSON).create({
        name: "Elsewhere",
        triggerType: "manual",
        triggerConfig: { saveWorkspaceId: OTHER_SPACE },
        flowDefinition: flow(),
      })
    ).rejects.toThrow(/may not write in it/);
    const { id } = await allSpaces();
    await expect(
      caller(PERSON).update({
        id: id!,
        triggerConfig: { saveWorkspaceId: OTHER_SPACE },
      })
    ).rejects.toThrow(/may not write in it/);
    await caller(PERSON).update({
      id: id!,
      triggerConfig: { saveWorkspaceId: WS },
    });
    expect((await approval(id!)).trigger_config).toEqual({
      saveWorkspaceId: WS,
    });
  });

  it("an agent choosing it takes the person's approval with it", async () => {
    const { id } = await allSpaces();
    expect((await approval(id!)).approved_by_user_id).toBe(PERSON);
    await asAgent(AGENT, () =>
      caller(PERSON, { agentUserId: AGENT } as Partial<Context>).update({
        id: id!,
        triggerConfig: { saveWorkspaceId: WS },
      })
    );
    const row = await approval(id!);
    // Proposed: nothing stored. Applied by this pod's rules: the approval of
    // the definition as it was is gone.
    if (row.approved_by_user_id !== null) {
      expect(row.trigger_config).toEqual({});
    } else {
      expect(row.approved_definition_hash).toBeNull();
    }
  });
});

describe("a request about a private record, from a run in no space", () => {
  const MEMBER = randomUUID();

  it("is its owner's alone, and approving it keeps the record in no space", async () => {
    const mine = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, 'm@x.test', 'human')`,
      [MEMBER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), WS, MEMBER]
    );
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties)
       values ($1, $2, null, 'deal', $3, 'Mine', '{}')`,
      [mine, PERSON, DEAL_KIND]
    );
    const [trigger, step] = flow().nodes;
    const { id } = await caller(PERSON).create({
      name: `Renames a loose record ${mine}`,
      triggerType: "manual",
      triggerConfig: { saveWorkspaceId: WS },
      flowDefinition: {
        ...flow(),
        nodes: [
          trigger!,
          {
            ...step!,
            data: {
              ...step!.data,
              config: { entityId: mine, title: "Private new name" },
            },
          },
        ],
      } as never,
      status: "active",
    });
    // Asks first: the person's own write becomes a request.
    await q(
      `update automations set metadata = coalesce(metadata, '{}'::jsonb) || '{"governance":{"forceProposeWrites":true}}'::jsonb where id = $1`,
      [id]
    );
    const runId = await triggerAndRun(id!);
    expect(await moveOutput(runId)).toMatchObject({ status: "proposed" });

    const filed = await db.select().from(schema.proposals);
    expect(filed).toHaveLength(1);
    const proposal = filed[0]!;
    expect(proposal).toMatchObject({
      workspaceId: null,
      subjectUserId: PERSON,
      status: "pending",
      data: { sourceId: PERSON },
    });

    // The other member of the save space: not listed, not opened, not decided.
    const listedFor = async (userId: string) =>
      (
        await db
          .select({ id: schema.proposals.id })
          .from(schema.proposals)
          .where(proposalUserFloor(userId))
      ).length;
    const mayApprove = async (userId: string) =>
      (
        await computeCanReviewApproval({
          proposal,
          userId,
          purpose: "approve",
          roster: true,
        })
      ).allowed;
    expect(await listedFor(MEMBER)).toBe(0);
    expect((await visibleProposalIds([proposal.id], MEMBER)).size).toBe(0);
    // Told it does not exist, as for an id that names nothing.
    await expect(assertProposalVisibleTo(proposal.id, MEMBER)).rejects.toThrow(
      /Proposal not found/
    );
    expect(await mayApprove(MEMBER)).toBe(false);
    // The owner: all of it, though they administer no pod.
    expect(await listedFor(PERSON)).toBe(1);
    expect(await mayApprove(PERSON)).toBe(true);

    registerEntityExecutors();
    const exec = proposalExecRegistry.resolve("entity/update");
    if (!exec) throw new Error("no entity/update executor");
    await exec.execute({
      proposal,
      payload: (proposal.data as { data: unknown }).data,
      userId: PERSON,
      input: { proposalId: proposal.id },
      ctx: {} as never,
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
      },
    } as never);
    const { rows } = await q<{ title: string; workspace_id: string | null }>(
      "select title, workspace_id from entities where id = $1",
      [mine]
    );
    expect(rows[0]).toEqual({ title: "Private new name", workspace_id: null });
    const [decided] = await db
      .select({ status: schema.proposals.status })
      .from(schema.proposals)
      .where(eq(schema.proposals.id, proposal.id));
    expect(decided!.status).toBe("approved");
  });
});
