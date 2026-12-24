/**
 * The write door of model overrides (pod admin, Intelligence › Models ›
 * Overrides), through the REAL procedures:
 *  - only a pod admin reaches it (FORBIDDEN otherwise, nothing written);
 *  - a model no enabled provider offers is refused (the same list the picker
 *    and the app chat door use), nothing written;
 *  - a space must exist; a person must be a human of this pod (an agent's
 *    turns run for its person, never under its own override);
 *  - an accepted write reaches the store with the target and model as sent.
 * Not covered here: `agentConfigs.upsert` refusing the reserved `*` agent type
 * (its workspace membership check reads the database before the input).
 * What the store then does to a turn is `model-overrides.pglite.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    admin: true,
    set: vi.fn(),
    clear: vi.fn(),
    workspace: vi.fn(),
    user: vi.fn(),
  };
});

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => h.admin,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setModelOverride: (...a: unknown[]) => h.set(...a),
  clearModelOverride: (...a: unknown[]) => h.clear(...a),
  db: {
    query: {
      workspaces: { findFirst: (...a: unknown[]) => h.workspace(...a) },
      users: { findFirst: (...a: unknown[]) => h.user(...a) },
    },
  },
}));

// Every mutation passes the read-only guard, which reads the split-brain state
// from the real `db` singleton (mocked away above): stub it to "writable", as
// the other router tests do.
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../services/chat-turns/enabled-models.js", () => ({
  listEnabledModels: async () => [
    {
      id: "openrouter/anthropic/claude-sonnet-4.5",
      label: "anthropic/claude-sonnet-4.5",
      providerId: "openrouter",
      providerName: "OpenRouter",
      tier: null,
      isDefault: true,
    },
  ],
}));

const { agentConfigsRouter } = await import("./agent-configs.js");

const caller = () =>
  agentConfigsRouter.createCaller({
    authenticated: true,
    userId: "admin-1",
    workspaceId: "33333333-3333-4333-8333-333333333333",
  } as never);

const WS = "11111111-1111-4111-8111-111111111111";
const MODEL = "openrouter/anthropic/claude-sonnet-4.5";

beforeEach(() => {
  h.admin = true;
  h.set.mockReset().mockResolvedValue(undefined);
  h.clear.mockReset().mockResolvedValue(1);
  h.workspace.mockReset().mockResolvedValue({ id: WS });
  h.user.mockReset().mockResolvedValue({ id: "ann", userType: "human" });
});

describe("agentConfigs.setModelOverride", () => {
  it("a space: written with the target and model as sent", async () => {
    await caller().setModelOverride({
      target: { kind: "space", workspaceId: WS },
      modelId: MODEL,
    });
    expect(h.set).toHaveBeenCalledWith(
      { kind: "space", workspaceId: WS },
      MODEL
    );
  });

  it("a person: written with the target and model as sent", async () => {
    await caller().setModelOverride({
      target: { kind: "person", userId: "ann" },
      modelId: MODEL,
    });
    expect(h.set).toHaveBeenCalledWith(
      { kind: "person", userId: "ann" },
      MODEL
    );
  });

  it.each([
    ["a model nobody offers", "openrouter/not-a-model"],
    ["a bare id without its provider", "anthropic/claude-sonnet-4.5"],
  ])("%s: refused, nothing written", async (_n, modelId) => {
    await expect(
      caller().setModelOverride({
        target: { kind: "space", workspaceId: WS },
        modelId,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.set).not.toHaveBeenCalled();
  });

  it("an unknown space: NOT_FOUND, nothing written", async () => {
    h.workspace.mockResolvedValue(undefined);
    await expect(
      caller().setModelOverride({
        target: { kind: "space", workspaceId: WS },
        modelId: MODEL,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.set).not.toHaveBeenCalled();
  });

  it.each([
    ["an agent user", { id: "bot", userType: "agent" }],
    ["nobody", undefined],
  ])("a person who is %s: NOT_FOUND, nothing written", async (_n, row) => {
    h.user.mockResolvedValue(row);
    await expect(
      caller().setModelOverride({
        target: { kind: "person", userId: "bot" },
        modelId: MODEL,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.set).not.toHaveBeenCalled();
  });

  it("not a pod admin: FORBIDDEN, nothing written", async () => {
    h.admin = false;
    await expect(
      caller().setModelOverride({
        target: { kind: "space", workspaceId: WS },
        modelId: MODEL,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().clearModelOverride({
        target: { kind: "space", workspaceId: WS },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.set).not.toHaveBeenCalled();
    expect(h.clear).not.toHaveBeenCalled();
  });
});

describe("agentConfigs.clearModelOverride", () => {
  it("removes the target's override; nothing there is NOT_FOUND", async () => {
    await caller().clearModelOverride({
      target: { kind: "person", userId: "ann" },
    });
    expect(h.clear).toHaveBeenCalledWith({ kind: "person", userId: "ann" });
    h.clear.mockResolvedValue(0);
    await expect(
      caller().clearModelOverride({ target: { kind: "person", userId: "ann" } })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
