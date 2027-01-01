/**
 * The marketplace applier hands the install's mode to the enabler, and to
 * nothing else (founder, 13 Dec 2026, card "tools-on-by-default" on session
 * 97983dfa). What each mode turns on is proven on real rows in
 * `enable-on-install.pglite.test.ts`; here, the wiring around it:
 *   - every caller that names no mode (catalog refresh, package updates,
 *     dependencies, renderers…) turns nothing on and never loads the enabler;
 *   - a person's mode and an approved agent install's mode reach it with the
 *     rows this install wrote;
 *   - an agent caller turns nothing on, whatever mode it passes.
 *
 * Driven through the REAL `applyMarketInstall`; the governed applier and the
 * enabler are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { createCapabilityMock, enableMock, CREATED } = vi.hoisted(() => {
  const CREATED = {
    // No tool: the webhook and connection reads after the apply stay off the
    // database (as in marketplace-install.capability-unwrap.test.ts).
    tools: [],
    skills: [
      { name: "s", status: "created", skillId: "skill-1", proposalId: null },
    ],
  };
  return {
    CREATED,
    createCapabilityMock: vi.fn(async (def: { key?: string }) => ({
      capabilityKey: def.key ?? "(none)",
      created: CREATED,
    })),
    enableMock: vi.fn(async () => [
      { kind: "skill" as const, id: "skill-1", ok: true as const },
    ]),
  };
});

vi.mock("./create-from-definition.js", () => ({
  assertPackageKeysAllowed: async () => undefined,
  createCapabilityFromDefinition: createCapabilityMock,
  loadCapabilityTemplate: vi.fn(),
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
vi.mock("./enable-on-install.js", () => ({
  enableInstalledActions: enableMock,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getWorkspaceMembership: vi.fn(async () => ({ role: "owner" })),
  };
});

import { applyMarketInstall } from "./marketplace-install.js";

const SPEC = {
  key: "acme",
  name: "Acme",
  tools: [],
  skills: [],
};

const install = (extra: Record<string, unknown> = {}) =>
  applyMarketInstall({
    kind: "capability",
    slug: "acme",
    definition: SPEC,
    userId: "user-1",
    workspaceId: "ws-1",
    ...extra,
  });

describe("applyMarketInstall — what an install turns on", () => {
  beforeEach(() => {
    createCapabilityMock.mockClear();
    enableMock.mockClear();
  });

  it("a caller that names no mode turns nothing on", async () => {
    const result = await install();
    expect(enableMock).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("enabled");
  });

  it("a person's install hands `all` and the rows it wrote to the enabler", async () => {
    const result = await install({ enableOnInstall: "all" });
    expect(enableMock).toHaveBeenCalledWith({
      userId: "user-1",
      mode: "all",
      created: CREATED,
      door: "market.install",
    });
    expect(result).toMatchObject({
      enabled: [{ kind: "skill", id: "skill-1", ok: true }],
    });
  });

  it("an approved agent install hands `reads`", async () => {
    await install({ enableOnInstall: "reads" });
    expect(enableMock).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "reads" })
    );
  });

  it("an agent caller turns nothing on, whatever mode it passes", async () => {
    await install({ enableOnInstall: "all", agentUserId: "agent-1" });
    expect(enableMock).not.toHaveBeenCalled();
  });
});
