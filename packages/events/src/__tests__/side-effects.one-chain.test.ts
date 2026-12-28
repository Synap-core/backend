/**
 * ONE CHAIN (reactions plan R2): the trigger hop hands the matcher the emit's
 * chain as THE cause record, whichever form the emit carried it in. The
 * `automation-trigger-match` job carries `cause` only; an emit in the older
 * `automationContext` form (read for one release) goes through `chainCauseOf`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async (..._args: unknown[]) => "job-id");

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
vi.mock("../outbound-webhook-subscribers.js", () => ({
  hasOutboundWebhookSubscriber: async () => false,
}));
// The real core (no wholesale mock: scripts/ci/database-mock-wholesale
// tripwire). It validates its config at import, which needs a database URL;
// nothing here connects. side-effects.ts reads two names: the logger and
// `config.server.vectorSearchEnabled`.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});
vi.mock("@synap-core/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@synap-core/core")>();
  return {
    ...real,
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
    config: {
      ...real.config,
      server: { ...real.config.server, vectorSearchEnabled: true },
    },
  };
});

const { fanOutSideEffects } = await import("../side-effects.js");

const BASE = {
  subjectType: "entity",
  action: "update",
  subjectId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  workspaceId: "ws-1",
  data: { profileSlug: "person" },
} as const;

const CAUSE = {
  by: "automation" as const,
  automationId: "auto-a",
  transitionId: "run-1",
  chainId: "run-0",
  depth: 2,
  seenAutomationIds: ["auto-z", "auto-a"],
};

function triggerJob(): Record<string, unknown> {
  const call = send.mock.calls.find((c) => c[0] === "automation-trigger-match");
  expect(call, "no automation-trigger-match job sent").toBeDefined();
  return call![1] as Record<string, unknown>;
}

beforeEach(() => send.mockClear());

describe("the trigger hop carries the chain as THE cause record (R2)", () => {
  it("an emit with a cause: the job carries it as is", async () => {
    await fanOutSideEffects({ ...BASE, cause: CAUSE });
    const job = triggerJob();
    expect(job.cause).toEqual(CAUSE);
    expect(job).not.toHaveProperty("automationContext");
  });

  it("an emit in the older form: the job carries it as a cause", async () => {
    await fanOutSideEffects({
      ...BASE,
      automationContext: {
        automationRunId: "run-1",
        automationId: "auto-a",
        chainDepth: 2,
        rootRunId: "run-0",
        chainAutomationIds: ["auto-z", "auto-a"],
      },
    });
    const job = triggerJob();
    expect(job.cause).toEqual(CAUSE);
    expect(job).not.toHaveProperty("automationContext");
  });

  it("an emit nothing caused: no chain on the job", async () => {
    await fanOutSideEffects({ ...BASE });
    expect(triggerJob()).not.toHaveProperty("cause");
  });
});
