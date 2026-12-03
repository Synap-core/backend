/**
 * No outbound subscriber, no `webhook-delivery` job (finding 00156f49: 24,359
 * fan-out jobs a day on a pod with zero outbound subscriptions).
 *
 * Driven through the REAL emit loop and registry (`emitSideEffects`) with the
 * queue and the subscriber read mocked; then the cache itself: one read per
 * TTL, a read in flight shared, and a failed read enqueues (unmeasured is not
 * "none").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async (..._args: unknown[]) => "job-id");
const subscriber = vi.fn(async () => false);

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
vi.mock("../outbound-webhook-subscribers.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../outbound-webhook-subscribers.js")
  >()),
  hasOutboundWebhookSubscriber: () => subscriber(),
}));
// The real core (no wholesale mock: scripts/ci/database-mock-wholesale
// tripwire). It validates its config at import, which needs a database URL;
// nothing here connects.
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
const { createSubscriberCache } =
  await import("../outbound-webhook-subscribers.js");

const UPDATE = {
  subjectType: "entity",
  action: "update",
  subjectId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  workspaceId: "ws-1",
  data: { profileSlug: "person" },
} as const;

const queuesSent = () => send.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  send.mockClear();
  subscriber.mockReset();
});

describe("webhook-delivery reactor asks for a subscriber first", () => {
  it("enqueues no webhook-delivery job when no outbound subscription is active", async () => {
    subscriber.mockResolvedValue(false);
    await emitSideEffects({ ...UPDATE });
    expect(subscriber).toHaveBeenCalled();
    expect(queuesSent()).not.toContain("webhook-delivery");
    // The other reactors still ran: only the webhook job is skipped.
    expect(queuesSent()).toContain("automation-trigger-match");
    expect(queuesSent()).toContain("cross-thread-notify");
  });

  it("enqueues it, unchanged, when one is", async () => {
    subscriber.mockResolvedValue(true);
    await emitSideEffects({ ...UPDATE });
    const call = send.mock.calls.find((c) => c[0] === "webhook-delivery");
    expect(call?.[1]).toMatchObject({
      eventType: "entity.update.completed",
      subjectId: UPDATE.subjectId,
      userId: "user-1",
    });
  });
});

describe("createSubscriberCache", () => {
  it("reads once per TTL, then again after it", async () => {
    let t = 1_000;
    const read = vi.fn(async () => false);
    const has = createSubscriberCache(read, 10_000, () => t);
    expect(await has()).toBe(false);
    t += 9_999;
    expect(await has()).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    t += 2;
    read.mockResolvedValueOnce(true);
    expect(await has()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shares a read already in flight", async () => {
    let release!: (v: boolean) => void;
    const read = vi.fn(() => new Promise<boolean>((r) => (release = r)));
    const has = createSubscriberCache(read);
    const a = has();
    const b = has();
    release(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a failed read answers yes (the worker decides) and is not cached", async () => {
    const read = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce(false);
    const has = createSubscriberCache(read);
    expect(await has()).toBe(true);
    expect(await has()).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
