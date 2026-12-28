/**
 * A pod-wide ROLE attach reaches the automation matcher.
 *
 * Founder pod 2026-10-13: a lead captured by an agent lands pod-wide (its facet
 * carries no workspace), and the matcher reactor dropped every null-workspace
 * event except an inbound message — so CRM's "Qualify a lead" activator
 * (`entity_facet.attach.completed`, filter `profileSlug: lead`) never fired.
 * The matcher already matches a null-workspace event across the user's spaces
 * and runs it in the automation's own space; the reactor must hand it over.
 *
 * Since 2026-12-28 every no-space event reaches the matcher; what it may
 * start is decided there.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async (..._args: unknown[]) => "job-id");

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
// No database here: the webhook reactor's subscriber check answers "none".
vi.mock("../outbound-webhook-subscribers.js", () => ({
  hasOutboundWebhookSubscriber: async () => false,
}));
vi.mock("@synap-core/core", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
  config: { server: { vectorSearchEnabled: true } },
}));

const { fanOutSideEffects } = await import("../side-effects.js");

const matcherJobs = () =>
  send.mock.calls
    .filter((c) => c[0] === "automation-trigger-match")
    .map((c) => c[1] as Record<string, unknown>);

beforeEach(() => send.mockClear());

describe("automation matcher reactor — pod-wide role attach", () => {
  it("hands a pod-wide lead attach to the matcher, profileSlug in data", async () => {
    await fanOutSideEffects({
      subjectType: "entity_facet",
      action: "attach",
      subjectId: "facet-1",
      userId: "user-1",
      workspaceId: null,
      data: { entityId: "entity-1", facetId: "facet-1", profileSlug: "lead" },
    });
    const jobs = matcherJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      eventType: "entity_facet.attach.completed",
      workspaceId: null,
      data: { profileSlug: "lead" },
    });
  });

  // « Lead → client » W1: a shared role attached from a space keeps the space
  // as its lens and tells the matcher the subject is pod-wide, so the
  // matcher also reaches the other spaces' rules. A space-bound facet's
  // event carries no flag.
  it("forwards podWideSubject for a shared role attached from a space, and only then", async () => {
    await fanOutSideEffects({
      subjectType: "entity_facet",
      action: "attach",
      subjectId: "facet-1",
      userId: "user-1",
      workspaceId: "ws-crm",
      podWideSubject: true,
      data: { entityId: "entity-1", facetId: "facet-1", profileSlug: "client" },
    });
    await fanOutSideEffects({
      subjectType: "entity_facet",
      action: "attach",
      subjectId: "facet-2",
      userId: "user-1",
      workspaceId: "ws-crm",
      data: { entityId: "entity-1", facetId: "facet-2", profileSlug: "client" },
    });
    const [podWide, spaceBound] = matcherJobs();
    expect(podWide).toMatchObject({
      workspaceId: "ws-crm",
      podWideSubject: true,
    });
    // Never inside `data`: `data` feeds the event fingerprint.
    expect(podWide!.data).not.toHaveProperty("podWideSubject");
    expect(spaceBound).toMatchObject({ workspaceId: "ws-crm" });
    expect(spaceBound).not.toHaveProperty("podWideSubject");
  });

  // Which automations such an event may start is the matcher's rule
  // (`noSpaceEventReachesEverySpace`), so the reactor hands every one over.
  it("hands every other no-space event to the matcher too, origin kept", async () => {
    for (const [subjectType, action] of [
      ["entity", "create"],
      ["entity_facet", "update"],
      ["entity_facet", "detach"],
    ] as const) {
      await fanOutSideEffects({
        subjectType,
        action,
        subjectId: "x",
        userId: "user-1",
        workspaceId: null,
        origin: "sync",
        data: {},
      });
    }
    const jobs = matcherJobs();
    expect(jobs).toHaveLength(3);
    for (const job of jobs) {
      expect(job).toMatchObject({ workspaceId: null, origin: "sync" });
    }
  });
});
