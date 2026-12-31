/**
 * An OBSERVATION (`payload.observationType`, plan c9b5b7ac D5a) reaches ONLY
 * the reactors that opt in (`Reactor.observations`): what a key merely
 * reported is never indexed, sent to a webhook, or handed to the generic
 * trigger hop (which would spell `<subjectType>.<action>.completed` and name
 * the person as its producer).
 *
 * The reactor set is DERIVED from the live registry: every built-in reactor
 * is read, and two stand-ins are registered beside them (one opts in, one
 * does not). The payload is chosen so the built-ins WOULD fire on it (a
 * document's update in a space): the control without `observationType` shows
 * them firing, so the observation's silence is the opt-in rule, not a miss.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async (..._args: unknown[]) => "job-id");

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
// An outbound subscriber exists, so webhook delivery would run.
vi.mock("../outbound-webhook-subscribers.js", () => ({
  hasOutboundWebhookSubscriber: async () => true,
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

const { fanOutSideEffects, getReactors, registerReactor } =
  await import("../side-effects.js");

const heard: string[] = [];
registerReactor({
  id: "test-hears-observations",
  observations: true,
  async handler(p) {
    heard.push(`opt-in:${p.observationType ?? "first-party"}`);
  },
});
registerReactor({
  id: "test-deaf-to-observations",
  async handler(p) {
    heard.push(`plain:${p.observationType ?? "first-party"}`);
  },
});

const BASE = {
  subjectType: "document",
  action: "update",
  subjectId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  workspaceId: "ws-1",
  data: { title: "t" },
  eventId: "22222222-2222-4222-8222-222222222222",
  durable: true,
} as const;

beforeEach(() => {
  send.mockClear();
  heard.length = 0;
});

describe("an observation reaches only the reactors that opt in", () => {
  it("CONTROL: a first-party fact of the same shape reaches the built-ins and both stand-ins", async () => {
    const r = await fanOutSideEffects({ ...BASE });
    const queues = send.mock.calls.map((c) => c[0]);
    for (const q of [
      "search-index",
      "webhook-delivery",
      "automation-trigger-match",
    ])
      expect(queues, q).toContain(q);
    expect(heard).toEqual(["opt-in:first-party", "plain:first-party"]);
    expect(r.delivered).toContain("test-deaf-to-observations");
  });

  it("an observation: no built-in sends, the opted-in stand-in hears it, the other does not", async () => {
    const r = await fanOutSideEffects({
      ...BASE,
      observationType: "dev.commit",
      observationContext: {
        agentUserId: null,
        triggerProducerUserId: null,
        grant: null,
        waitRef: null,
      },
    });
    expect(send).not.toHaveBeenCalled();
    expect(heard).toEqual(["opt-in:dev.commit"]);
    // Derived: what ran is exactly the registered reactors that opt in.
    const optedIn = getReactors()
      .filter((x) => x.observations)
      .map((x) => x.id);
    expect(optedIn).toEqual(["test-hears-observations"]);
    expect(r.delivered).toEqual(optedIn);
    // Non-vacuous: the registry holds this package's five built-ins beside the
    // two stand-ins, none of them opted in (the rest are declared rules now).
    expect(getReactors().length).toBeGreaterThanOrEqual(7);
  });
});
