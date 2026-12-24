/**
 * The scheduled `playbook_run` step hands the spine a `goalResolver` that
 * speaks only {{mustache}}: a template written with the declared params'
 * single braces comes back UNCHANGED (that is the leak that started two
 * prospect-list runs on a literal `{audience}`), and the spine's funnel renders
 * it with the declared params and defaults. Pinned here, on the resolver the
 * step really builds; the funnel's half is in @synap/api
 * (`run-playbook.agent-draft.pglite.test.ts`, `playbook-params.test.ts`).
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../capability-dispatch.js", () => ({
  getPlaybookRunner: () => async (input: Record<string, unknown>) => {
    h.calls.push(input);
    return {
      run: { id: "r-1", status: "running" },
      session: { id: "s-1", channelId: null },
    };
  },
  getSessionScheduler: () => null,
}));
vi.mock("../../utils/automation-governance.js", () => ({
  guardProducerEffect: async () => ({ allow: true }),
  PolicyBlockedError: class extends Error {},
}));

const { executePlaybookRun } = await import("./playbook-run.js");

const TEMPLATE = "Build a list for {audience}: about {count} accounts.";

describe("executePlaybookRun — a single-brace goal reaches the spine unrendered", () => {
  it("the goalResolver returns a {param} template unchanged and the raw override rides along", async () => {
    await executePlaybookRun(
      { playbookId: "pb-1", goalOverride: TEMPLATE },
      { trigger: { payload: {}, subject: null }, steps: {} } as never,
      "ws-1",
      "owner-1"
    );
    const input = h.calls[0]!;
    const resolve = input.goalResolver as (t: string) => string | undefined;
    expect(resolve(TEMPLATE)).toBe(TEMPLATE);
    expect(input.goalTemplateOverride).toBe(TEMPLATE);
  });
});
