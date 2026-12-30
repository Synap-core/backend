/**
 * S3 — promoting `connector.auth.expired` / `system.intelligence_degraded`
 * from notification-only to a domain-typed event on the spine.
 *
 * `notifyConnectorUnhealthy()` is the ONE function both alerts share (the IS
 * variant calls it with an overridden `notificationType`), so promoting it
 * here covers both. Everything except the mapping and the owed fact under
 * test is mocked — DB writes, Discord posting, and NotificationService are
 * not what this test is pinning. The cooldown claim against a real database
 * is pinned by `notify-connector-unhealthy.claim.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  createNotification: vi.fn(async () => "notif-1"),
  oweFact: vi.fn(async (_fact: Record<string, unknown>) => {}),
  // The cooldown claim: rows returned = this call won the window.
  claimed: [{ id: "tool-1" }] as Array<{ id: string }>,
  dbUpdate: vi.fn(() => ({
    set: () => ({ where: () => ({ returning: async () => h.claimed }) }),
  })),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      ...actual.db,
      transaction: async (fn: (tx: object) => unknown) =>
        fn({ update: h.dbUpdate }),
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  oweEvent: async (_tx: unknown, fact: Record<string, unknown>) => {
    await h.oweFact(fact);
    return { id: "fact-1", at: new Date(), type: fact.type, duplicate: false };
  },
  dispatchOwed: async () => 0,
}));

vi.mock("../../notifications/NotificationService.js", () => ({
  NotificationService: { create: h.createNotification },
}));

vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(async () => {}),
}));

import { SynapEventSchema } from "@synap-core/core";
import { notifyConnectorUnhealthy } from "./notify-connector-unhealthy.js";

const baseOpts = {
  connectorKey: "google",
  connectorName: "Google Workspace",
  reconnectHint: "Reconnect via Settings",
  userId: "user-1",
  workspaceId: "ws-1",
  watermarkToolId: "tool-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.createNotification.mockResolvedValue("notif-1");
  h.oweFact.mockResolvedValue(undefined);
  h.claimed = [{ id: "tool-1" }];
});

describe("notifyConnectorUnhealthy — event-spine promotion", () => {
  it("owes connector.auth_expire.completed for the default connector.auth.expired alert", async () => {
    await notifyConnectorUnhealthy(baseOpts);

    expect(h.oweFact).toHaveBeenCalledTimes(1);
    const event = h.oweFact.mock.calls[0]![0];
    expect(event.type).toBe("connector.auth_expire.completed");
    expect(event.subjectType).toBe("connector");
    expect(event.subjectId).toBe("tool-1"); // same subject the watermark uses
    expect(event.source).toBe("system");
  });

  it("owes intelligence.degrade.completed when the caller overrides notificationType", async () => {
    await notifyConnectorUnhealthy({
      ...baseOpts,
      watermarkTable: "intelligence_services",
      notificationType: "system.intelligence_degraded",
    });

    const event = h.oweFact.mock.calls[0]![0];
    expect(event.type).toBe("intelligence.degrade.completed");
    expect(event.subjectType).toBe("intelligence_service");
    expect(event.subjectId).toBe("tool-1");
  });

  it("owes a service's fact under a subject the event log accepts", async () => {
    // A service is keyed by a name, not a uuid: the real log schema judges it.
    const accepts = (subjectType: string, subjectId: string) =>
      SynapEventSchema.safeParse({
        id: "11111111-1111-4111-8111-111111111111",
        version: "v1",
        type: "intelligence.degrade.completed",
        subjectType,
        subjectId,
        data: {},
        userId: "user-1",
        source: "system",
      }).success;
    await notifyConnectorUnhealthy({
      ...baseOpts,
      watermarkTable: "intelligence_services",
      watermarkToolId: "synap-hub",
      notificationType: "system.intelligence_degraded",
    });
    const event = h.oweFact.mock.calls[0]![0];
    expect(
      accepts(event.subjectType as string, event.subjectId as string)
    ).toBe(true);
    // CONTROL: any other subject still needs a uuid.
    expect(accepts("entity", "synap-hub")).toBe(false);
    expect(accepts("intelligence_service", "")).toBe(false);
  });

  it("dedupes the fact via the SAME 6h cooldown as the notification", async () => {
    // The claim updated no row: the window is already held (nudged inside 6h).
    h.claimed = [];
    const recent = await notifyConnectorUnhealthy(baseOpts);

    expect(recent).toBe(false);
    expect(h.createNotification).not.toHaveBeenCalled();
    expect(h.oweFact).not.toHaveBeenCalled();
  });

  it("never throws when the fact cannot be owed: the claim goes with it, and the next tick tries again", async () => {
    h.oweFact.mockRejectedValue(new Error("boom"));
    await expect(notifyConnectorUnhealthy(baseOpts)).resolves.toBe(false);
    expect(h.createNotification).not.toHaveBeenCalled();
  });
});
