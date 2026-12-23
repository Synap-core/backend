/**
 * The reject doors tell the truth. `reject` of an id that does not exist
 * answered `{ success: true }`; `batchReject` threw on the first refused row
 * after earlier rows were already rejected and never reached the rest. Real:
 * PGlite, the proposals router, `transitionProposal`. Stubbed: the review
 * ladder (refuses the proposals whose target id is in `h.refused`).
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  refused: new Set<string>(),
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

vi.mock("../review-authority.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    assertCanReviewProposal: async (args: {
      proposal: { targetId: string | null };
    }) => {
      if (h.refused.has(String(args.proposal.targetId))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Not yours" });
      }
    },
  };
});

vi.mock("../apply-approval.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    applyProposalApproval: async () => ({ success: true }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { proposalsRouter } from "../../proposals.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();

const person = () =>
  proposalsRouter.createCaller({ authenticated: true, userId: OWNER } as never);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  await q(`insert into users (id, user_type) values ($1, 'agent')`, [AGENT]);
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'W', '{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, OWNER]
  );
}, 120_000);

/** A pending proposal; `target` lets the stubbed ladder refuse it. */
async function pending(target = randomUUID()): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'update', 'document', $2, $3, $4, $5, '{}'::jsonb, '[]'::jsonb, now(), now())`,
    [id, target, WS, AGENT, OWNER]
  );
  return id;
}
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

describe("reject of an id that does not exist", () => {
  it("is refused NOT_FOUND, not success", async () => {
    await expect(
      person().reject({ proposalId: randomUUID(), reason: "No" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("CONTROL: a real pending proposal is still rejected", async () => {
    const id = await pending();
    await expect(person().reject({ proposalId: id })).resolves.toEqual({
      success: true,
    });
    expect(await statusOf(id)).toBe("rejected");
  });
});

describe("batchReject settles each item alone", () => {
  it("a refused row does not stop the rows after it", async () => {
    const blockedTarget = randomUUID();
    h.refused.add(blockedTarget);
    const first = await pending();
    const refused = await pending(blockedTarget);
    const last = await pending();
    const missing = randomUUID();
    const answer = await person().batchReject({
      proposalIds: [first, refused, missing, last],
      reason: "No",
    });
    expect(answer.rejectedIds).toEqual([first, last]);
    expect(await statusOf(first)).toBe("rejected");
    expect(await statusOf(last)).toBe("rejected");
    expect(await statusOf(refused)).toBe("pending");
    expect(answer.results).toEqual([
      { proposalId: first, success: true, outcome: "rejected" },
      expect.objectContaining({
        proposalId: refused,
        success: false,
        outcome: "failed",
        errorCode: "FORBIDDEN",
      }),
      expect.objectContaining({
        proposalId: missing,
        outcome: "failed",
        errorCode: "NOT_FOUND",
      }),
      { proposalId: last, success: true, outcome: "rejected" },
    ]);
  });

  it("a row decided meanwhile is reported skipped", async () => {
    const id = await pending();
    await q(`update proposals set status = 'approved' where id = $1`, [id]);
    const answer = await person().batchReject({ proposalIds: [id] });
    expect(answer.rejectedIds).toEqual([]);
    expect(answer.results[0]).toMatchObject({
      proposalId: id,
      outcome: "skipped",
    });
  });
});

describe("a rule's card about one thing keeps what the thing looked like at the no", () => {
  it.each(["reject", "batchReject"] as const)("%s", async (door) => {
    const lead = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties) values ($1, $2, 'person', 'Lead', '{}'::jsonb)`,
      [lead, OWNER]
    );
    const id = await pending();
    await q(
      `update proposals set target_type = 'playbook', proposal_type = 'run', data = $2::jsonb where id = $1`,
      [id, JSON.stringify({ automationId: "a", data: { subjectId: lead } })]
    );
    if (door === "reject") await person().reject({ proposalId: id });
    else await person().batchReject({ proposalIds: [id] });
    const { rows } = await q<{ data: Record<string, unknown> }>(
      `select data from proposals where id = $1`,
      [id]
    );
    expect(rows[0]!.data).toEqual({
      automationId: "a",
      data: { subjectId: lead },
      declinedState: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  });
});
