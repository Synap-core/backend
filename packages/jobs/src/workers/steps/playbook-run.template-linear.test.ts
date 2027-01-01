/**
 * A playbook step reads the `{{ }}` references of its parameter mapping in one
 * pass over the text, however long it is, and still resolves an ordinary
 * reference.
 *
 * SEAM: the real step (`executePlaybookRun`) with the subject read from a
 * stubbed `db.query.entities.findFirst`, the runner and the propose door
 * recorded (as `playbook-run.unless.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({ proposals: 0 }));

vi.mock("../entity-query-scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../entity-query-scope.js")>()),
  runEntityVisibilityWhere: () => undefined,
  runReadWhere: async () => undefined,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      query: {
        entities: {
          findFirst: async () => ({ id: "post-1", properties: {} }),
        },
      },
    },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
    isNull: (...a: unknown[]) => a,
    entities: { id: "id" },
    events: {},
    countWorkerPendingApprovals: async () => 0,
    WORKER_HELD_OUTPUT_KEY: "__held",
  })
);
vi.mock("../capability-dispatch.js", () => ({
  getPlaybookRunner: () => async () => ({
    run: { id: "r-1", status: "running" },
    session: { id: "s-1", channelId: null },
  }),
  getSessionScheduler: () => null,
  getPlaybookReadinessGate: () => async () => ({ ready: true }),
}));
vi.mock("../../utils/automation-governance.js", () => ({
  guardProducerEffect: async () => ({ proceed: true }),
  PolicyBlockedError: class extends Error {},
  proposeRulePlaybookRun: async () => {
    h.proposals++;
    return { proposalId: "p-1", deduped: false };
  },
}));

const { executePlaybookRun } = await import("./playbook-run.js");
const { resolveTemplate } = await import("../template-resolve.js");

// Generous for a cold CI runner.
const BUDGET_MS = 1000;
const CONTEXT = {
  trigger: { payload: { name: "Ana" }, subject: "post-1" },
  steps: {},
} as never;

const step = (paramsMapping: Record<string, string>) =>
  executePlaybookRun(
    {
      playbookId: "pb",
      playbookName: "Pb",
      mode: "propose",
      paramsMapping,
    } as never,
    CONTEXT,
    "ws-1",
    "owner-1",
    { automationId: "auto-1", automationRunId: "run-1" } as never
  );

beforeEach(() => {
  h.proposals = 0;
});

describe("a parameter mapping is read in linear time", () => {
  it("files a step whose mapping is 200,000 open braces within the budget", async () => {
    const started = performance.now();
    const out = await step({ entityId: "{{".repeat(100_000) });
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    expect(out).toMatchObject({ status: "proposed" });
  });

  it("resolves a template of 200,000 open braces within the budget", () => {
    const started = performance.now();
    resolveTemplate("{{".repeat(100_000), CONTEXT);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
  });

  it("still resolves an ordinary reference", () => {
    expect(resolveTemplate("Hi {{trigger.payload.name}}!", CONTEXT)).toBe(
      "Hi Ana!"
    );
  });

  it("leaves a reference that spans lines as written", () => {
    const text = "{{\n  name\n}}";
    expect(resolveTemplate(text, CONTEXT)).toBe(text);
  });
});
