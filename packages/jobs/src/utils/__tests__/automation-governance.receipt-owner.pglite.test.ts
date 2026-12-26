/**
 * Whose automation ran finds the receipt of what it wrote, also when somebody
 * else's AI set it off and the automation is in no space: a request in no space
 * is shown to whom it is for, and the receipt says so.
 *
 * Real, on PGlite: `checkAutomationWriteOrPropose`, the receipt and the rule
 * that lists it (`unplacedRequestVisibleWhere`). Stubbed: the ladder (the
 * person is not an agent, the AI's write applies), RBAC and side effects.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The AI that is judged; anybody else is a person. */
  agents: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    verifyPermission: async () => ({ allowed: true }),
  };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentGovernanceDecision: async (o: { agentUserId: string }) => ({
    decision: h.agents.has(o.agentUserId) ? "execute" : "not-agent",
  }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: () => undefined,
}));
vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import {
  and,
  db,
  eq,
  proposals,
  unplacedRequestVisibleWhere,
} from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  __resetAutomationAutoApproveReceipts,
  checkAutomationWriteOrPropose,
} from "../automation-governance.js";

const [OWNER, COLLEAGUE, STRANGER, THEIR_AI] = [1, 2, 3, 4].map(() =>
  randomUUID()
) as [string, string, string, string];

/** A write of the owner's automation in no space, set off by `producer`. */
async function runSetOffBy(producer: string) {
  const runId = randomUUID();
  const verdict = await checkAutomationWriteOrPropose({
    ownerId: OWNER,
    // An automation in no space.
    workspaceId: null as never,
    subjectType: "entity",
    action: "update",
    data: { entityId: "e-1", properties: { stage: "review" } },
    automationRunId: runId,
    producerAgentUserId: producer,
  });
  expect(verdict).toEqual({ granted: true });
  return runId;
}
const finds = async (userId: string, runId: string) =>
  (
    await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(eq(proposals.targetId, runId), unplacedRequestVisibleWhere(userId))
      )
  ).length;

beforeAll(async () => {
  for (const value of Object.values(schema))
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  for (const [id, type, by] of [
    [OWNER, "human", null],
    [COLLEAGUE, "human", null],
    [STRANGER, "human", null],
    [THEIR_AI, "agent", COLLEAGUE],
  ])
    await h.client!.query(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $1 || '@x.test', 'x', $2, $3)`,
      [id, type, by]
    );
  h.agents.add(THEIR_AI);
}, 120_000);

beforeEach(async () => {
  __resetAutomationAutoApproveReceipts();
  await h.client!.exec("delete from proposals;");
});

describe("the receipt of an automation in no space, set off by a colleague's AI", () => {
  it("is found by whose automation it is, and still names the AI", async () => {
    const runId = await runSetOffBy(THEIR_AI);
    expect(await finds(OWNER, runId)).toBe(1);
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.targetId, runId));
    expect(row).toMatchObject({
      workspaceId: null,
      status: "auto_approved",
      subjectUserId: OWNER,
      agentUserId: THEIR_AI,
      createdBy: THEIR_AI,
    });
  });

  it("is not found by somebody it does not concern", async () => {
    expect(await finds(STRANGER, await runSetOffBy(THEIR_AI))).toBe(0);
  });
});
