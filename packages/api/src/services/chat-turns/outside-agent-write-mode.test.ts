/**
 * An outside AI's turn asks by that AI's EFFECTIVE write mode
 * (`readEffectiveAgentWriteMode`: its posture, the pod's default, the legacy
 * flag, the stricter of its computer's), not by its posture alone. The readers
 * are the seam here (their own derivation is pinned in
 * `effective-agent-permission.pglite.test.ts`); what this pins is that the
 * turn's gate follows what they say.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const spies = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    caller: vi.fn<() => string | null>(),
    effective: vi.fn(),
    governance: vi.fn(),
  };
});

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);
vi.mock("@synap/database/grant-read-hook", () => ({
  getTurnCallerAgentUserId: () => spies.caller(),
}));
vi.mock("@synap/database/agent-governance", () => ({
  readEffectiveAgentWriteMode: (...a: unknown[]) => spies.effective(...a),
  readAgentGovernance: (...a: unknown[]) => spies.governance(...a),
}));

const { outsideAgentWriteModeAsks } =
  await import("./outside-agent-write-mode.js");

type Mode = "pod-default" | "create-with-undo" | "ask-first";
const effectiveIs = (writeMode: Mode, decidedBy = "agent") =>
  spies.effective.mockResolvedValue({
    writeMode,
    line: "",
    decidedBy,
    computerUserId: null,
  });
const governanceIs = (
  posture: Mode | null,
  spaces: Array<{ workspaceId: string; posture: Mode | null }> = []
) =>
  spies.governance.mockResolvedValue({
    posture,
    writesRequireProposal: false,
    rules: [],
    spaces,
    configured: true,
  });
const asks = (
  action = "create",
  workspaceId: string | null = "ws-1",
  subjectType = "entity"
) => outsideAgentWriteModeAsks({ subjectType, action, workspaceId });

beforeEach(() => {
  vi.resetAllMocks();
  spies.caller.mockReturnValue("outside-ai");
  governanceIs(null);
});

describe("outsideAgentWriteModeAsks", () => {
  it("is false outside an outside AI's turn, and reads nothing", async () => {
    spies.caller.mockReturnValue(null);
    expect(await asks()).toBe(false);
    expect(spies.effective).not.toHaveBeenCalled();
  });

  it("a Careful pod (default off, the AI strict) asks even though its posture is permissive", async () => {
    // The AI's own posture is null (permissive) but the pod default is off and
    // its legacy flag is set: the one derivation says ask-first.
    governanceIs(null);
    effectiveIs("ask-first", "pod-default");
    expect(await asks("create")).toBe(true);
    expect(await asks("update")).toBe(true);
  });

  it("an AI on an ask-first computer asks, though its own mode is permissive", async () => {
    governanceIs(null);
    effectiveIs("ask-first", "computer");
    expect(await asks("create")).toBe(true);
    expect(await asks("update")).toBe(true);
  });

  it("an optimistic pod with nothing stricter is unchanged: nothing asks", async () => {
    effectiveIs("pod-default", "pod-default");
    expect(await asks("create")).toBe(false);
    expect(await asks("update")).toBe(false);
  });

  it("'Creates only' asks for a change, not for a create", async () => {
    effectiveIs("create-with-undo");
    expect(await asks("create")).toBe(false);
    expect(await asks("update")).toBe(true);
  });

  it("a read never asks, whatever the mode", async () => {
    effectiveIs("ask-first");
    expect(await asks("read")).toBe(false);
  });

  it("a stricter posture in this space counts beside the effective mode", async () => {
    effectiveIs("pod-default");
    governanceIs(null, [{ workspaceId: "ws-1", posture: "ask-first" }]);
    expect(await asks("create", "ws-1")).toBe(true);
    expect(await asks("create", "ws-2")).toBe(false);
  });

  it("an AI no longer found asks (fail closed)", async () => {
    spies.effective.mockResolvedValue(null);
    expect(await asks()).toBe(true);
  });
});
