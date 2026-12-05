/**
 * synap_complete_session — a shortened session id is refused with the terminal
 * "full 36-character UUID" sentence BEFORE the close runs; it used to reach
 * `completeFocusSession` and surface as a storage-layer fault (22P02).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ completeCalls: 0 }));

vi.mock(
  "../../../services/focus-sessions/complete-session.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    completeFocusSession: async () => {
      h.completeCalls += 1;
      throw new Error("invalid input syntax for type uuid");
    },
  })
);

import { sessionHandlers } from "./session.js";
import type { McpToolContext } from "./shared.js";

const call = (sessionId: string) =>
  sessionHandlers.synap_complete_session!({
    toolName: "synap_complete_session",
    args: { sessionId, summary: "done" },
    userId: "user-1",
    apiKeyScopes: ["mcp.write"],
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
  } as McpToolContext);

describe("synap_complete_session, malformed sessionId", () => {
  beforeEach(() => {
    h.completeCalls = 0;
  });

  it("an 8-character prefix is refused as a short id and never reaches the close", async () => {
    const res = await call("1234abcd");
    expect(res.isError).toBe(true);
    expect((res.content?.[0] as { text: string }).text).toContain(
      "full 36-character UUID"
    );
    expect(h.completeCalls).toBe(0);
  });

  it("a full uuid does reach the close", async () => {
    await call("11111111-1111-4111-8111-111111111111").catch(() => undefined);
    expect(h.completeCalls).toBe(1);
  });
});
