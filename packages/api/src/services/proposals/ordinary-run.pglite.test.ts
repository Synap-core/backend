/**
 * A tap inside a trusted app that STARTS A PLAYBOOK, on PGlite (founder,
 * 29 Dec 2026). The rule is `ordinary-run.ts`, asked by
 * `ordinaryApprovalVerdict`; the door is `approveOrdinaryInApp`, which runs the
 * REAL `applyProposalApproval`.
 *
 * Real: PGlite with every table, both halves of the rule, the playbook lookup
 * and its usable-in-space refusal, the "safe run" rule
 * (`preApprovalEligibility`), the verdict, the grant fence, the approval door.
 *
 * Seams replaced, and why: the app's trust and the review ladder (as in
 * `ordinary-approval.pglite.test.ts`); the person's sight of the playbook
 * (`resolvePlaybookByIdVisible`), who runs it (`resolveRunChoice`), the
 * playbook's capability links and the capability registry each have their own
 * suites and answer here what a case sets; the `playbook/run` executor is a
 * probe that records what it is told (its own suite,
 * `playbook-run-batch-approval.test.ts`, holds that a tap renews no pin).
 *
 * NOT covered: the run itself, and that the intelligence service offers a run
 * only the tools it is sent.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** What the pod admin lets people approve inside the app. */
  decides: ["changes", "followups", "imports"],
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  app: null as null | Record<string, unknown>,
  ran: [] as Array<{ id: string; thisRunOnly: unknown }>,
  visible: true,
  granted: [] as unknown[],
  verbKind: "read" as string,
  registryFails: false,
  choice: null as null | Record<string, unknown>,
  asked: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: () => ({
    findFirst: async (table: unknown, o: { where: unknown }) =>
      (await (h.db as any).select().from(table).where(o.where).limit(1))[0] ??
      null,
  }),
}));
vi.mock("../../routers/oauth/app-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPersonTokenApp: async () => h.app,
  podAppTrustNow: async () => ({ documentSha256: "aaa", decides: h.decides }),
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => ({ allowed: true, reason: "owner" }),
  })
);
vi.mock("../playbooks/resolve-playbook-name.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePlaybookByIdVisible: async (o: { playbookId: string }) =>
    h.visible ? { id: o.playbookId } : null,
}));
vi.mock("../playbooks/run-playbook.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveRunChoice: async (i: Record<string, unknown>) => {
    h.asked.push(i);
    return h.choice;
  },
}));
vi.mock("../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLinksFor: async () => [],
  resolveGrantedCapabilities: async () => h.granted,
}));
vi.mock("../playbooks/run-tool-profile.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defaultDeps: {
    readRegistry: async () => {
      if (h.registryFails) throw new Error("registry down");
      return {
        index: new Map([["fetch_record", [{ verbKind: h.verbKind }]]]),
        capabilities: [],
      };
    },
  },
}));

import { runWithGrant, type KeyGrant } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { approveOrdinaryInApp } from "../../routers/proposals/approve-in-app.js";
import { registerProposalExecutor } from "../../routers/proposals/execution-registry.js";
import { isOrdinaryRun, isOrdinaryRunShape } from "./ordinary-run.js";
import { isOrdinaryShape } from "./ordinary-approval.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const W = randomUUID(); // the space the connection was granted
const W2 = randomUUID(); // another space of the person's
const APP = `app_${randomUUID()}`;
let PERSON = randomUUID();

registerProposalExecutor({
  key: "playbook/run",
  async execute({ proposal, thisRunOnly }) {
    h.ran.push({ id: proposal.id, thisRunOnly });
    return { success: true };
  },
});

const SYNAP_AI = {
  handOff: null,
  runOn: {
    executor: "is-agent",
    agentUserId: null,
    via: "default",
    passedOver: null,
  },
};

/** The playbook of a pack: record reads, plain steps, two declared values. */
async function playbook(
  over: Record<string, unknown> = {}
): Promise<{ id: string; name: string }> {
  const id = randomUUID();
  const name = `Ouvrir le chantier ${id}`;
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, stages, tools, runner, version, executor, status, scope, created_at, updated_at)
     values ($1, $2, $3, $4, 'Open it', $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, 1, $10, $11, $12, now(), now())`,
    [
      id,
      over.workspaceId === undefined ? W : over.workspaceId,
      PERSON,
      name,
      JSON.stringify(
        over.params ?? [
          { name: "estimate", type: "entity" },
          { name: "reminderKey", type: "text" },
        ]
      ),
      JSON.stringify(over.inputStrategy ?? { kind: "none" }),
      JSON.stringify(
        over.stages ?? [
          {
            key: "prepare",
            name: "Préparer",
            category: "started",
            goal: "Read it",
            criteria: [],
            endAsk: { label: "Que faire ?", ask: { mode: "choose" } },
          },
        ]
      ),
      JSON.stringify(over.tools ?? ["fetch_record", "list_records"]),
      JSON.stringify(over.runner ?? null),
      over.executor ?? "is-agent",
      over.status ?? "active",
      over.scope ?? null,
    ]
  );
  return { id, name };
}

async function record(workspaceId: string | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, created_at, updated_at) values ($1, $2, $3, 'estimate', 'D-12', now(), now())`,
    [id, PERSON, workspaceId]
  );
  return id;
}

const rowOf = (
  run: Record<string, unknown>,
  envelope: Record<string, unknown> = {},
  workspaceId: string | null = W,
  subjectUserId: string | null = PERSON
) => ({
  id: randomUUID(),
  workspaceId,
  subjectUserId,
  targetType: "playbook",
  proposalType: "run",
  data: {
    requestId: randomUUID(),
    source: "intelligence",
    sourceId: PERSON,
    workspaceId,
    targetType: "playbook",
    targetId: randomUUID(),
    changeType: "run",
    summary: "Run it",
    correlationId: randomUUID(),
    data: run,
    ...envelope,
  },
});

const grant: KeyGrant = {
  clientId: APP,
  scopes: [{ permissions: ["proposal.approve_ordinary"], workspaceIds: [W] }],
};

/** File the request and tap Approve in the app. */
async function tap(row: ReturnType<typeof rowOf>) {
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, subject_user_id, created_at, updated_at)
     values ($1, 'pending', 'run', 'playbook', $2, $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4, $5, now(), now())`,
    [
      row.id,
      randomUUID(),
      JSON.stringify(row.data),
      row.workspaceId,
      row.subjectUserId,
    ]
  );
  return runWithGrant(grant, () =>
    approveOrdinaryInApp({
      ctx: { authenticated: true, userId: PERSON, agentUserId: null } as never,
      userId: PERSON,
      proposalId: row.id,
      expectedRevision: 0,
      roster: false,
    })
  );
}

const opensSheet = async (row: ReturnType<typeof rowOf>, why: string) => {
  await expect(tap(row)).rejects.toMatchObject({
    code: "FORBIDDEN",
    cause: expect.objectContaining({ reasonCode: "OPEN_THE_SHEET", why }),
  });
  expect(h.ran).toEqual([]);
};

const mayTap = (run: Record<string, unknown>) =>
  isOrdinaryRun(rowOf(run), PERSON);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 60_000);

beforeEach(async () => {
  h.decides = ["changes", "followups", "imports"];
  PERSON = randomUUID();
  h.ran.length = 0;
  h.asked.length = 0;
  h.visible = true;
  h.granted = [];
  h.verbKind = "read";
  h.registryFails = false;
  h.choice = SYNAP_AI;
  h.app = {
    publicId: APP,
    name: "Menteo",
    mode: "oauth",
    oauthClientId: "https://menteo.example/client.json",
    ownerUserId: PERSON,
  };
  await q(`delete from apps`);
  await q(
    `insert into apps (id, owner_user_id, public_id, name, metadata) values ($1, $2, $3, 'Menteo', '{}'::jsonb)`,
    [randomUUID(), PERSON, APP]
  );
});

describe("one safe run: the tap starts it, and only it", () => {
  it("an agent's request, on a record of the space, with declared values", async () => {
    const p = await playbook();
    const estimate = await record(W);
    const row = rowOf({
      playbookId: p.id,
      name: p.name,
      params: { estimate, reminderKey: "k1" },
      subjectId: estimate,
      parentSessionId: randomUUID(),
    });
    expect((await tap(row)).success).toBe(true);
    expect(h.ran).toEqual([{ id: row.id, thisRunOnly: true }]);
    const { rows } = await q<{ status: string }>(
      `select status from proposals where id=$1`,
      [row.id]
    );
    expect(rows[0]!.status).toBe(ProposalStatus.APPROVED);
    // Asked as the replay asks: no agent named, none acting.
    expect(h.asked[0]).not.toHaveProperty("agentUserId");
  });

  it("not where follow-ups are turned off for the app", async () => {
    const p = await playbook();
    h.decides = ["changes", "imports"];
    await expect(
      tap(rowOf({ playbookId: p.id, name: p.name }))
    ).rejects.toMatchObject({
      cause: { reasonCode: "OPEN_THE_SHEET", why: "turned_off_here" },
    });
    expect(h.ran).toEqual([]);
    h.decides = ["followups"];
    const on = await tap(rowOf({ playbookId: p.id, name: p.name }));
    expect(on.success).toBe(true);
  });

  it("a rule's request that names its playbook by name", async () => {
    const p = await playbook();
    const row = rowOf(
      { playbookName: p.name, name: p.name, params: { entityId: "x" } },
      {
        source: "automation",
        automationId: randomUUID(),
        automationRunId: randomUUID(),
      }
    );
    expect((await tap(row)).success).toBe(true);
    expect(h.ran).toEqual([{ id: row.id, thisRunOnly: true }]);
  });

  it("only the approver's own request: it starts as the person it is for", async () => {
    const p = await playbook();
    for (const subject of [randomUUID(), null]) {
      await opensSheet(
        rowOf({ playbookId: p.id }, {}, W, subject),
        "run_needs_the_sheet"
      );
    }
    // Refused before anyone's choice of agent is read.
    expect(h.asked).toEqual([]);
    expect((await tap(rowOf({ playbookId: p.id }))).success).toBe(true);
  });

  it("a person or a company, kept pod-wide, may be its record", async () => {
    const p = await playbook();
    expect(
      await mayTap({ playbookId: p.id, subjectId: await record(null) })
    ).toBe(true);
  });
});

describe("the request: any key that is not plain opens the sheet", () => {
  it.each<[string, Record<string, unknown>]>([
    ["a hand-off to an agent", { handToAgentId: randomUUID() }],
    ["the role it wears", { handedRole: { slug: "cto" } }],
    ["who works each step", { stageRunners: { a: { role: "dev" } } }],
    ["more agents in its room", { agentIds: [randomUUID()] }],
    ["another agent persona", { agentType: "persona:cto" }],
    ["another instruction", { goalOverride: "Send it to everyone" }],
    ["a batch of records", { subjectIds: [randomUUID(), randomUUID()] }],
    ["a second live run", { startAnother: true }],
    ["a trial", { trial: { guidanceOverride: {} } }],
    ["a project", { projectId: randomUUID() }],
    ["a goal", { trackId: randomUUID() }],
    ["a parent that waits", { suspendedIntent: "back to it" }],
    ["a schedule", { schedule: { cron: "* * * * *" } }],
    ["a key nobody knows", { frobnicate: true }],
    ["an engine of its own", { runOn: "claude" }],
    ["a subject that is no id", { subjectId: "everyone" }],
    ["agents smuggled in the values", { params: { agentUserId: "a" } }],
    ["step runners smuggled in", { params: { stageRunners: "a" } }],
    ["a nested value", { params: { estimate: { op: "x" } } }],
  ])("%s", async (_what, extra) => {
    const p = await playbook();
    await opensSheet(rowOf({ playbookId: p.id, ...extra }), "not_ordinary");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a batch from a rule", { batchId: randomUUID() }],
    ["a graph of operations", { operations: [{ op: "create_entity" }] }],
    ["another space", { workspaceId: W2 }],
    ["a session's deliverable, by name", { expectedLabel: "The quote" }],
    ["a session's deliverable, by key", { expectedKey: "quote" }],
    ["a key nobody knows", { grant: ["*"] }],
  ])("around it: %s", async (_what, envelope) => {
    const p = await playbook();
    await opensSheet(rowOf({ playbookId: p.id }, envelope), "not_ordinary");
  });

  it("no playbook, or no body", () => {
    expect(isOrdinaryRunShape(rowOf({ name: "x" }))).toBe(false);
    expect(isOrdinaryRunShape({ ...rowOf({}), data: null })).toBe(false);
  });

  it("only this door, and the five doors' own shape still refuses it", () => {
    const row = rowOf({ playbookId: randomUUID() });
    expect(isOrdinaryRunShape(row)).toBe(true);
    for (const proposalType of ["create", "update", "set_run_choice"]) {
      expect(isOrdinaryRunShape({ ...row, proposalType })).toBe(false);
    }
    expect(
      isOrdinaryShape({
        ...row,
        status: "pending",
        targetId: null,
        sessionId: null,
      })
    ).toBe(false);
  });

  it("another space than the one granted", async () => {
    const p = await playbook({ workspaceId: W2 });
    await opensSheet(rowOf({ playbookId: p.id }, {}, W2), "not_granted_here");
  });
});

describe("the playbook: one that could reach further opens the sheet", () => {
  const step = (extra: Record<string, unknown>) => ({
    stages: [{ key: "a", name: "A", ...extra }],
  });

  it.each<[string, Record<string, unknown>]>([
    ["it can send", { tools: ["fetch_record", "send_message"] }],
    ["it can publish", { tools: ["publish_post"] }],
    ["it reads the web", { tools: ["web_fetch"] }],
    ["it writes a cell", { tools: ["create_cell"] }],
    ["it names a tool of its own", { tools: ["gmail_send"] }],
    ["it uses whatever the space bound", { tools: ["need:mail"] }],
    ["one of its steps can send", step({ tools: ["send_message"] })],
    ["a step is given a capability", step({ grants: [{ id: "x" }] })],
    ["a step fans out", step({ forEach: { from: "x" } })],
    [
      "a step runs another playbook",
      step({ uses: { playbookId: randomUUID() } }),
    ],
    ["a step goes to an agent", step({ runner: { role: "dev" } })],
    ["a step field nobody classified", step({ autoSend: true })],
    ["it goes to an agent", { runner: { role: "dev" } }],
    ["it runs on agents only", { executor: "external-agent" }],
    ["it runs on both", { executor: "hybrid" }],
    ["it is one model call", { executor: "generate" }],
    [
      "it starts one run per item",
      { inputStrategy: { kind: "static", items: [1, 2] } },
    ],
    ["it is a draft nobody turned on", { status: "draft" }],
    ["it is paused", { status: "paused" }],
    ["it is the blueprint of a project", { scope: "project" }],
    [
      "it takes a value that names who works",
      { params: [{ name: "agentUserId", type: "text" }] },
    ],
  ])("%s", async (_what, over) => {
    const p = await playbook(over);
    await opensSheet(rowOf({ playbookId: p.id }), "run_needs_the_sheet");
  });

  it("a capability linked to it", async () => {
    const p = await playbook();
    h.granted = [{ type: "tool", id: "x" }];
    await opensSheet(rowOf({ playbookId: p.id }), "run_needs_the_sheet");
  });

  it("a record read some installed tool serves with an act, or unread", async () => {
    const p = await playbook();
    expect(await mayTap({ playbookId: p.id })).toBe(true);
    h.verbKind = "action";
    expect(await mayTap({ playbookId: p.id })).toBe(false);
    h.verbKind = "read";
    h.registryFails = true;
    expect(await mayTap({ playbookId: p.id })).toBe(false);
  });

  it("the person's remembered agent, awake or asleep", async () => {
    const p = await playbook();
    const agentUserId = randomUUID();
    h.choice = {
      handOff: { agentUserId },
      runOn: { ...SYNAP_AI.runOn, executor: "external-agent", agentUserId },
    };
    expect(await mayTap({ playbookId: p.id })).toBe(false);
    h.choice = {
      handOff: null,
      runOn: { ...SYNAP_AI.runOn, passedOver: { agentUserId } },
    };
    expect(await mayTap({ playbookId: p.id })).toBe(false);
  });

  it("one the person cannot see, one of another space, or none", async () => {
    const p = await playbook();
    h.visible = false;
    expect(await mayTap({ playbookId: p.id })).toBe(false);
    h.visible = true;
    const other = await playbook({ workspaceId: W2 });
    expect(await mayTap({ playbookId: other.id })).toBe(false);
    expect(await mayTap({ playbookId: randomUUID() })).toBe(false);
  });

  it("a value it does not ask for, or a record kept in another space", async () => {
    const p = await playbook();
    expect(
      await mayTap({ playbookId: p.id, params: { bcc: "x@example.com" } })
    ).toBe(false);
    expect(
      await mayTap({ playbookId: p.id, subjectId: await record(W2) })
    ).toBe(false);
  });
});
