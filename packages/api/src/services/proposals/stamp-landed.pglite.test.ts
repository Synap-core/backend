/**
 * WRITE time — the landed stamp. An approval's executor result (the real
 * `automation/create` executor) reaches `data.landed` through `stampLanded`,
 * joined with what the apply recorded on the row. Stamped once, and only on an
 * applied row. PGlite tables derived from the Drizzle schema.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
// The cell door's own write is its tests'; here only what it reports matters.
const defined = vi.hoisted(() => ({
  next: { id: "", changeType: "created" as "created" | "updated" },
}));
// The approver may make the cell live (owner/admin, founder 7 Dec 2026): the
// rule is `cell-live-authority`'s, pinned in its own tests; this one is about
// what an approval records.
vi.mock("../cells/cell-live-authority.js", () => ({
  cellLiveRefusal: async () => null,
}));
vi.mock("../cells/define-cell.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cells/define-cell.js")>()),
  defineCell: async () => defined.next,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  emitSideEffects: () => undefined,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerAutomationExecutors } from "../../routers/proposals/executors/automation.js";
import { registerCellExecutors } from "../../routers/proposals/executors/cell.js";
import { proposalLanded } from "@synap-core/types/proposals/landed";
import { stampLanded } from "./stamp-landed.js";

const PERSON = "person-1";
const WS = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const FLOW = {
  nodes: [
    {
      id: "n1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label: "Manual", config: {} },
    },
  ],
  edges: [],
};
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
    { id: "run", label: "Run the process", kind: "process", nodeIds: ["n1"] },
  ],
};

async function insertProposal(p: {
  status: string;
  proposalType: string;
  targetType: string;
  targetId?: string;
  data: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, data)
     values ($1, $2, $3, $4, $5, $6, $7, $7, $8::jsonb)`,
    [
      id,
      WS,
      p.targetType,
      p.targetId ?? randomUUID(),
      p.proposalType,
      p.status,
      PERSON,
      JSON.stringify(p.data),
    ]
  );
  return id;
}

/** The stamp as stored, and what the row reads as landed (records + stamp). */
async function landedOf(
  id: string
): Promise<{ stamp: unknown; landed: unknown }> {
  const { rows } = await q<{
    status: string;
    proposal_type: string;
    target_type: string;
    target_id: string;
    data: Record<string, unknown>;
  }>(
    `select status, proposal_type, target_type, target_id, data from proposals where id = $1`,
    [id]
  );
  const r = rows[0]!;
  return {
    stamp: r.data.landed,
    landed: proposalLanded({
      status: r.status,
      proposalType: r.proposal_type,
      targetType: r.target_type,
      targetId: r.target_id,
      data: r.data,
    }),
  };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  registerAutomationExecutors();
  registerCellExecutors();
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from automations; delete from proposals;");
});

describe("stampLanded — what an approval made, written once", () => {
  it("the object the executor created is read from its target; the stamp holds nothing more", async () => {
    const automationId = randomUUID();
    const data = {
      targetType: "automation",
      changeType: "create",
      data: {
        name: "Weekly digest",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: FLOW,
        metadata: { dataContract: DATA_CONTRACT },
      },
    };
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, data)
       values ($1, $2, 'automation', $3, 'create', 'pending', $4, $4, $5::jsonb)`,
      [proposalId, WS, automationId, PERSON, JSON.stringify(data)]
    );
    const result = await proposalExecRegistry
      .resolve("automation/create")!
      .execute({
        proposal: {
          id: proposalId,
          targetType: "automation",
          targetId: automationId,
          proposalType: "create",
          workspaceId: WS,
          sessionId: null,
          projectId: null,
          agentUserId: null,
          createdBy: PERSON,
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
    // The executor writes the automation under the proposal's target id.
    const { rows } = await q<{ id: string }>(
      `select id from automations where id = $1`,
      [automationId]
    );
    expect(rows).toHaveLength(1);

    const created = [{ kind: "automation", id: automationId, role: "created" }];
    await stampLanded(proposalId, result);
    expect(await landedOf(proposalId)).toEqual({ stamp: [], landed: created });

    // Once: a later stamp (a re-approve joining it) changes nothing.
    await stampLanded(proposalId, { primaryId: randomUUID() });
    expect(await landedOf(proposalId)).toEqual({ stamp: [], landed: created });
  });

  it("joins the apply's records; a run's primary is its session, a key is no object", async () => {
    const s1 = randomUUID();
    const s2 = randomUUID();
    const run = await insertProposal({
      status: "approved",
      proposalType: "run",
      targetType: "playbook",
      data: { runResult: { started: [{ sessionId: s1 }, { sessionId: s2 }] } },
    });
    await stampLanded(run, { primaryId: s1, primaryKind: "session" });
    expect(await landedOf(run)).toEqual({
      stamp: [{ kind: "session", id: s1, role: "created" }],
      landed: [
        { kind: "session", id: s1, role: "created" },
        { kind: "session", id: s2, role: "created" },
      ],
    });

    const agentId = randomUUID();
    const key = await insertProposal({
      status: "approved",
      proposalType: "connect",
      targetType: "agent",
      targetId: agentId,
      data: {},
    });
    await stampLanded(key, {
      primaryId: randomUUID(),
      primaryKind: null,
      effect: {
        applied: "verified",
        rows: 1,
        ids: [randomUUID()],
        subject: "api_keys",
      },
    });
    // The key and the grant are not objects; the agent it connected is.
    expect(await landedOf(key)).toEqual({
      stamp: [],
      landed: [{ kind: "agent", id: agentId, role: "updated" }],
    });
  });

  it("a verified effect's ids land under the kind of the table it wrote", async () => {
    const moved = randomUUID();
    const id = await insertProposal({
      status: "approved",
      proposalType: "update_pack",
      targetType: "entity",
      data: {},
    });
    await stampLanded(id, {
      effect: {
        applied: "verified",
        rows: 1,
        ids: [moved],
        subject: "entities",
      },
    });
    const moves = [{ kind: "entity", id: moved, role: "updated" }];
    expect(await landedOf(id)).toEqual({ stamp: moves, landed: moves });
  });

  it("an undecided row is not stamped", async () => {
    const id = await insertProposal({
      status: "pending",
      proposalType: "create",
      targetType: "automation",
      data: {},
    });
    await stampLanded(id, { primaryId: randomUUID() });
    expect(await landedOf(id)).toEqual({ stamp: undefined, landed: [] });
  });

  it("a defined cell lands as a cell, with the role its door reports", async () => {
    const approveDefine = async (changeType: "created" | "updated") => {
      const cellId = randomUUID();
      defined.next = { id: cellId, changeType };
      const data = {
        data: { name: "Win rate", rendererSource: "<div>win rate</div>" },
      };
      const proposalId = await insertProposal({
        status: "pending",
        proposalType: "define",
        targetType: "cell",
        data,
      });
      const result = await proposalExecRegistry
        .resolveExact("cell/define")!
        .execute({
          proposal: {
            id: proposalId,
            targetType: "cell",
            targetId: randomUUID(),
            proposalType: "define",
            workspaceId: WS,
            sessionId: null,
            projectId: null,
            agentUserId: null,
            createdBy: PERSON,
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
      await stampLanded(proposalId, result);
      return { cellId, landed: await landedOf(proposalId) };
    };
    // `define` is no create verb: the role is the door's, not the verb's.
    const made = await approveDefine("created");
    const cells = [{ kind: "cell", id: made.cellId, role: "created" }];
    expect(made.landed).toEqual({ stamp: cells, landed: cells });
    const redefined = await approveDefine("updated");
    const again = [{ kind: "cell", id: redefined.cellId, role: "updated" }];
    expect(redefined.landed).toEqual({ stamp: again, landed: again });
  });
});
