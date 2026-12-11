/**
 * A DURABLE event (durable-events plan E2) reaches the matcher marked so: the
 * trigger hop forwards `durable: true` beside the fact's `eventId`, which the
 * matcher then uses as the claim fingerprint. A plain emit's `eventId` stays
 * provenance only: no `durable` key, whatever it carries.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async (..._args: unknown[]) => "job-id");

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
vi.mock("../outbound-webhook-subscribers.js", () => ({
  hasOutboundWebhookSubscriber: async () => false,
}));
// The real core validates its config at import (a database URL); nothing
// here connects.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const { emitSideEffects } = await import("../side-effects.js");

const BASE = {
  subjectType: "focus_session",
  action: "closed",
  subjectId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  workspaceId: "ws-1",
  data: { status: "closed" },
} as const;
const FACT = "22222222-2222-4222-8222-222222222222";

function triggerJob(): Record<string, unknown> {
  const call = send.mock.calls.find((c) => c[0] === "automation-trigger-match");
  expect(call, "no automation-trigger-match job sent").toBeDefined();
  return call![1] as Record<string, unknown>;
}

beforeEach(() => send.mockClear());

describe("the trigger hop marks a durable event", () => {
  it("a durable emit: the job carries its id AND `durable: true`", async () => {
    await emitSideEffects({ ...BASE, eventId: FACT, durable: true });
    const job = triggerJob();
    expect(job.eventId).toBe(FACT);
    expect(job.durable).toBe(true);
    // Never inside `data` (the fingerprint warning on `eventId`).
    expect((job.data as Record<string, unknown>).eventId).toBeUndefined();
  });

  it("a plain emit with an eventId: provenance only, no `durable` key", async () => {
    await emitSideEffects({ ...BASE, eventId: FACT });
    const job = triggerJob();
    expect(job.eventId).toBe(FACT);
    expect("durable" in job).toBe(false);
  });

  it("`durable` without an id marks nothing (nothing to fingerprint by)", async () => {
    await emitSideEffects({ ...BASE, durable: true });
    expect("durable" in triggerJob()).toBe(false);
  });
});
