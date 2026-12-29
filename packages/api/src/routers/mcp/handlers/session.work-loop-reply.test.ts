/**
 * R5 P3 — the work loop left the always-on MCP `instructions` and rides in
 * `synap_start_session`'s reply (`workLoop`), so an agent learns it when it
 * starts or resumes a session. Driven through the real handler; the session
 * service and the nudge loader are stubbed at their module seams (the
 * `session.write-echo.test.ts` pattern). The loop's words are pinned in
 * `instructions-work-loop.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ create: vi.fn() }));

// A person's team role (interaction acts) is not under test here: nobody's
// role says anything. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../../utils/role-interaction.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
  assertRoleMayPostToChannel: async () => undefined,
  assertRoleMayAnswerSession: async () => undefined,
}));
vi.mock("../../../services/focus-sessions/create-session.js", () => ({
  createFocusSession: h.create,
}));
vi.mock("../../../services/focus-sessions/session-nudges.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    loadSessionNudges: async () => null,
    claimPlaybookOffer: async () => true,
  };
});

import { sessionHandlers } from "./session.js";
import { SESSION_WORK_LOOP } from "../session-work-loop.js";
import type { McpToolContext } from "./shared.js";

const SID = "11111111-2222-4333-8444-555555555555";
const ROOM = "66666666-2222-4333-8444-555555555555";

const row = () => ({
  id: SID,
  title: "Ship the purpose line",
  goal: "Ship the purpose line",
  status: "active",
  channelId: ROOM,
  currentStage: null,
  playbookId: null,
  subjectEntityId: null,
  expectedOutputs: [],
  criteria: [],
  stages: [],
  metadata: {},
  updatedAt: "2026-12-18T00:00:00Z",
});

function ctx(args: Record<string, unknown>): McpToolContext {
  return {
    toolName: "synap_start_session",
    args,
    userId: "11111111-1111-4111-8111-111111111111",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "22222222-2222-4222-8222-222222222222",
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: true,
  };
}

const start = async () => {
  const r = await sessionHandlers.synap_start_session!(
    ctx({
      goal: "Ship the purpose line",
      templateId: null,
      criteria: [
        { key: "tsc", statement: "tsc clean", check: { kind: "evidence" } },
      ],
    })
  );
  return JSON.parse(
    ((r as { content: unknown[] }).content[0] as { text: string }).text
  ) as Record<string, unknown>;
};

beforeEach(() => h.create.mockReset());

describe("synap_start_session teaches the work loop in its reply", () => {
  it("a created session carries `workLoop`, the loop the instructions no longer hold", async () => {
    h.create.mockResolvedValue({ status: "created", session: row() });
    const r = await start();
    expect(r.status).toBe("created");
    expect(r.workLoop).toEqual([...SESSION_WORK_LOOP]);
    // Non-vacuity: the loop names the room and the hand-back.
    expect(JSON.stringify(r.workLoop)).toContain("`session.channelId`");
    expect(JSON.stringify(r.workLoop)).toContain("`wait_for_answer`");
  });

  it("a deduped start (continue the open one) carries it too", async () => {
    h.create.mockResolvedValue({
      status: "deduped",
      session: row(),
      candidates: [],
    });
    const r = await start();
    expect(r.status).toBe("deduped");
    expect(r.workLoop).toEqual([...SESSION_WORK_LOOP]);
  });
});
