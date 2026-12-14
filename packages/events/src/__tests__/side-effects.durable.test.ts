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

describe("a durable fact's jobs are keyed on the fact (redelivery-safe)", () => {
  const options = (queue: string): Record<string, unknown> => {
    const call = send.mock.calls.find((c) => c[0] === queue);
    expect(call, `no ${queue} job sent`).toBeDefined();
    return (call![2] ?? {}) as Record<string, unknown>;
  };
  const stageToPost = {
    ...BASE,
    action: "stage_changed",
    data: { sessionId: BASE.subjectId, toStage: "post" },
  };

  it("every job of a durable fan-out carries the fact's job id; a second delivery derives the SAME ids", async () => {
    const { factJobId } = await import("../side-effects.js");
    await emitSideEffects({ ...stageToPost, eventId: FACT, durable: true });
    const first = {
      match: options("automation-trigger-match").id,
      recap: options("session-recap").id,
    };
    expect(first).toEqual({
      match: factJobId(
        FACT,
        "automation-trigger-match",
        "automation-trigger-match",
        0
      ),
      recap: factJobId(FACT, "session-recap-trigger", "session-recap", 0),
    });
    send.mockClear();
    // The outbox redelivers the same fact: pg-boss's ON CONFLICT on these
    // ids enqueues nothing new.
    await emitSideEffects({ ...stageToPost, eventId: FACT, durable: true });
    expect({
      match: options("automation-trigger-match").id,
      recap: options("session-recap").id,
    }).toEqual(first);
  });

  it("another fact, other ids", async () => {
    const other = "33333333-3333-4333-8333-333333333333";
    await emitSideEffects({ ...stageToPost, eventId: FACT, durable: true });
    const a = options("session-recap").id;
    send.mockClear();
    await emitSideEffects({ ...stageToPost, eventId: other, durable: true });
    expect(options("session-recap").id).not.toBe(a);
  });

  it("a plain emit (no durable fact) is untouched: no job id", async () => {
    await emitSideEffects({ ...stageToPost, eventId: FACT });
    expect(options("session-recap").id).toBeUndefined();
    expect(options("automation-trigger-match").id).toBeUndefined();
  });
});

describe("the fact-keyed send keeps pg-boss's two call forms", () => {
  const OBJECT_FORM = "object-form-probe";
  let registered = false;
  async function probe() {
    const { registerReactor } = await import("../side-effects.js");
    if (registered) return;
    registered = true;
    // A reactor that enqueues through pg-boss's request-object form.
    registerReactor({
      id: OBJECT_FORM,
      match: (p) => p.action === OBJECT_FORM,
      async handler(p, { boss }) {
        await boss.send({
          name: "probe-queue",
          data: { subjectId: p.subjectId },
          options: { retryLimit: 2 },
        });
      },
    });
  }

  it("the object form reaches pg-boss as ONE argument, keyed on the fact, its options kept", async () => {
    await probe();
    const { factJobId } = await import("../side-effects.js");
    await emitSideEffects({
      ...BASE,
      action: OBJECT_FORM,
      eventId: FACT,
      durable: true,
    });
    const call = send.mock.calls.find(
      (c) => (c[0] as { name?: string })?.name === "probe-queue"
    );
    expect(call, "no object-form send").toBeDefined();
    // pg-boss 10.4.2 checkSendArgs: "send object API only accepts 1 argument".
    expect(call).toHaveLength(1);
    expect(call![0]).toEqual({
      name: "probe-queue",
      data: { subjectId: BASE.subjectId },
      options: {
        retryLimit: 2,
        id: factJobId(FACT, OBJECT_FORM, "probe-queue", 0),
      },
    });
  });

  it("a plain emit's object form is untouched", async () => {
    await probe();
    await emitSideEffects({ ...BASE, action: OBJECT_FORM });
    const call = send.mock.calls.find(
      (c) => (c[0] as { name?: string })?.name === "probe-queue"
    );
    expect(call).toEqual([
      {
        name: "probe-queue",
        data: { subjectId: BASE.subjectId },
        options: { retryLimit: 2 },
      },
    ]);
  });
});
