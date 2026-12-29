/**
 * The team's choice of tools at the pod-admin doors (founder, 29 Dec 2026).
 *
 *  - `connectors.session` (the page's Connect button): a tool the team has not
 *    offered is FORBIDDEN with its own `reasonCode` and a plain sentence, and
 *    no session is asked of the broker; an offered tool, a pod that never
 *    chose, and a reconnect of an account the person holds are not refused.
 *  - `connectors.setTeamTools`: a pod admin signed in in person only, never
 *    an agent key or a member; the list reaches the store as the sender wrote
 *    it, `null` offers every tool again.
 *  - `connectors.teamTools`: any signed-in member reads it; `canManage` says
 *    whether they may change it.
 *
 * The rule itself and its SQL are proven in
 * connectors/team-tools.pglite.test.ts; the REST doors in
 * hub-protocol/rest/connectors.team-tools.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  refusal: vi.fn(),
  read: vi.fn(),
  update: vi.fn(),
  isPodAdmin: vi.fn(),
  createSession: vi.fn(),
  listConnections: vi.fn(),
}));

vi.mock("../connectors/team-tools.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamToolRefusal: (...a: unknown[]) => h.refusal(...a),
  readTeamTools: () => h.read(),
  updateTeamTools: (...a: unknown[]) => h.update(...a),
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: (...a: unknown[]) => h.isPodAdmin(...a),
}));
vi.mock("../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
  resolveBroker: async () => ({
    ok: true,
    broker: {
      mode: "nango",
      listIntegrationsResult: async () => ({
        ok: true,
        integrations: [
          {
            uniqueKey: "google-mail",
            provider: "google-mail",
            displayName: "G",
          },
          { uniqueKey: "slack", provider: "slack", displayName: "Slack" },
          { uniqueKey: "notion", provider: "notion", displayName: "Notion" },
        ],
      }),
      listConnectionsResult: (...a: unknown[]) => h.listConnections(...a),
      createSession: (...a: unknown[]) => h.createSession(...a),
      getConnectUrl: () => undefined,
    },
  }),
}));
vi.mock("../connectors/sync-kinds.js", () => ({
  loadProviderSyncKinds: vi.fn(async () => new Map()),
}));
vi.mock("../services/capabilities/connection-replacement.js", () => ({
  cancelConnectionReplacements: vi.fn(async () => undefined),
  requestConnectionReplacement: vi.fn(async () => true),
  readPendingReplacements: vi.fn(async () => []),
  REPLACEMENT_WINDOW_MINUTES: 30,
}));
vi.mock(
  "../services/capabilities/capability-nango-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reconcileLiveConnections: vi.fn(async () => undefined),
  })
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectorsRouter } from "./connectors-trpc.js";
import type { Context } from "../types/context.js";

const caller = (extra: Record<string, unknown> = {}) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    session: { id: "s1" },
    ...extra,
  } as unknown as Context);

const WS = "11111111-1111-4111-8111-111111111111";
const STATE = {
  restricted: true,
  offered: ["slack"],
  changedBy: "admin-1",
  changedAt: "2026-12-29T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.refusal.mockResolvedValue(null);
  h.read.mockResolvedValue(STATE);
  h.update.mockResolvedValue(STATE);
  h.isPodAdmin.mockResolvedValue(false);
  h.createSession.mockResolvedValue({
    redirectUrl: "https://connect.example.test/s",
    sessionToken: "tok",
  });
  h.listConnections.mockResolvedValue({ ok: true, connections: [] });
});

describe("connectors.session", () => {
  it("refuses a tool the team has not offered, with its own code", async () => {
    h.refusal.mockResolvedValue({
      code: "TOOL_NOT_OFFERED",
      error: "Your team has not offered google-mail yet.",
    });
    await expect(
      caller().session({ providerId: "google-mail", workspaceId: WS })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Your team has not offered google-mail yet.",
      cause: { reasonCode: "TOOL_NOT_OFFERED" },
    });
    expect(h.refusal).toHaveBeenCalledWith("user-1", "google-mail");
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("starts an offered tool (or any, on a pod that never chose)", async () => {
    await expect(
      caller().session({ providerId: "google-mail", workspaceId: WS })
    ).resolves.toMatchObject({ connectLink: "https://connect.example.test/s" });
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });

  it("does not refuse a reconnect of an account the person holds", async () => {
    h.refusal.mockResolvedValue({ code: "TOOL_NOT_OFFERED", error: "no" });
    h.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        {
          connectionId: "c1",
          provider: "google-mail",
          userId: "user-1",
          createdAt: null,
        },
      ],
    });
    await expect(
      caller().session({
        providerId: "google-mail",
        replaces: "c1",
        workspaceId: WS,
      })
    ).resolves.toMatchObject({ connectLink: "https://connect.example.test/s" });
    expect(h.refusal).not.toHaveBeenCalled();
  });
});

describe("connectors.setTeamTools", () => {
  beforeEach(() => h.isPodAdmin.mockResolvedValue(true));

  it("a signed-in pod admin sets the list", async () => {
    await expect(
      caller().setTeamTools({ offered: ["slack"] })
    ).resolves.toMatchObject({ restricted: true, canManage: true });
    expect(h.update).toHaveBeenCalledWith("user-1", ["slack"]);
  });

  it("null offers every tool again", async () => {
    await caller().setTeamTools({ offered: null });
    expect(h.update).toHaveBeenCalledWith("user-1", null);
  });

  it("a member is refused", async () => {
    h.isPodAdmin.mockResolvedValue(false);
    await expect(caller().setTeamTools({ offered: [] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("an agent key or a Hub call is refused even when its owner is an admin", async () => {
    await expect(
      caller({ session: undefined, agentUserId: "a1" }).setTeamTools({
        offered: [],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller({ isHubProtocol: true }).setTeamTools({ offered: [] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("refuses an over-long key", async () => {
    await expect(
      caller().setTeamTools({ offered: ["x".repeat(201)] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("connectors.teamTools", () => {
  it("a member reads it and is told they cannot change it", async () => {
    await expect(caller().teamTools()).resolves.toEqual({
      ...STATE,
      canManage: false,
    });
  });

  it("an admin is told they can", async () => {
    h.isPodAdmin.mockResolvedValue(true);
    expect((await caller().teamTools()).canManage).toBe(true);
  });
});

describe("connectors.providers", () => {
  it("a member is shown the offered tools only; an admin, every tool", async () => {
    const ids = async () =>
      (await caller().providers()).providers.map((p) => p.id);
    expect(await ids()).toEqual(["slack"]);
    h.isPodAdmin.mockResolvedValue(true);
    expect(await ids()).toEqual(["google-mail", "slack", "notion"]);
  });

  it("a pod that never chose shows every tool to a member", async () => {
    h.read.mockResolvedValue({
      restricted: false,
      offered: [],
      changedBy: null,
      changedAt: null,
    });
    expect((await caller().providers()).providers.map((p) => p.id)).toEqual([
      "google-mail",
      "slack",
      "notion",
    ]);
  });
});
