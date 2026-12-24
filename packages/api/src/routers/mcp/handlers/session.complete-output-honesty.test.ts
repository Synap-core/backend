/**
 * `synap_update_session` never reports `status: "updated"` for a
 * `completeOutput` that did nothing (control-plane ticket 3593f1b6).
 *
 * Driven through the REAL handler with the update service stubbed at its seam
 * (it answers what the service really answers for a claim that matched nothing:
 * `updated` + `completeOutput.result: "no_match"`). The reply is what is under
 * test: an error naming the existing keys when nothing else changed, `partial`
 * when other fields landed, and the success paths untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  update: vi.fn(),
  /** The project the session has BEFORE the write (the handler's pre-write read). */
  priorProjectId: null as string | null,
}));

// The handler reads the session's project before the write (to tell a real
// filing from the URL lens): answered here, the rest of `@synap/database` real.
vi.mock("@synap/database", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => [{ projectId: h.priorProjectId }],
  };
  return { ...actual, db: { select: () => chain } };
});

vi.mock("../../../services/focus-sessions/update-session.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return { ...actual, updateFocusSession: h.update };
});
vi.mock("../../../services/focus-sessions/session-nudges.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    loadSessionNudges: async () => null,
    claimPlaybookOffer: async () => true,
  };
});

import { sessionHandlers } from "./session.js";
import type { McpToolContext } from "./shared.js";

const SID = "11111111-2222-4333-8444-555555555555";

const row = () => ({
  id: SID,
  title: "t",
  status: "active",
  projectId: null,
  expectedOutputs: [
    { label: "Draft PR", status: "open" },
    { label: "Findings report", status: "open" },
  ],
});

const NO_MATCH = {
  label: "Draft PRR",
  completed: 0,
  refusedHumanOwned: 0,
  result: "no_match",
  message:
    'No deliverable is labelled exactly "Draft PRR". Nothing was changed.',
};

function ctx(args: Record<string, unknown>): McpToolContext {
  return {
    toolName: "synap_update_session",
    args,
    userId: "11111111-1111-4111-8111-111111111111",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "22222222-2222-4222-8222-222222222222",
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: true,
  };
}

async function call(args: Record<string, unknown>) {
  const r = (await sessionHandlers.synap_update_session!(
    ctx({ sessionId: SID, ...args })
  )) as { content: Array<{ text: string }>; isError?: boolean };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { json: JSON.parse(r.content[0]!.text) as Record<string, any>, r };
}

beforeEach(() => {
  h.update.mockReset();
  h.priorProjectId = null;
});

describe("synap_update_session: completeOutput that did nothing", () => {
  it("answers an error naming the existing output keys when nothing else changed", async () => {
    h.update.mockResolvedValue({
      status: "updated",
      session: row(),
      completeOutput: NO_MATCH,
    });
    const { json } = await call({ completeOutput: "Draft PRR" });
    expect(json.status).toBeUndefined();
    expect(json.error).toMatch(/changed nothing \(no_match\)/);
    expect(json.error).toContain("draft-pr");
    expect(json.error).toContain("findings-report");
    expect(json.outputKeys).toEqual(["draft-pr", "findings-report"]);
    expect(json.completeOutput.result).toBe("no_match");
  });

  it("a refused claim (the human's slot) is an error too", async () => {
    h.update.mockResolvedValue({
      status: "updated",
      session: row(),
      completeOutput: {
        ...NO_MATCH,
        label: "Draft PR",
        refusedHumanOwned: 1,
        result: "refused",
        message: "is the human's slot",
      },
    });
    const { json } = await call({ completeOutput: "Draft PR" });
    expect(json.error).toMatch(/changed nothing \(refused\)/);
  });

  it("answers `partial` with the verdict visible when other fields were applied", async () => {
    h.update.mockResolvedValue({
      status: "updated",
      session: row(),
      completeOutput: NO_MATCH,
    });
    const { json } = await call({ completeOutput: "Draft PRR", progress: 40 });
    expect(json.status).toBe("partial");
    expect(json.completeOutput.result).toBe("no_match");
    expect(json.completeOutputNudge).toContain("draft-pr");
    expect(json.completeOutputNudge).toMatch(/NOT applied/);
    expect(json.session.id).toBe(SID);
  });

  it("an expectedStatus guard alone is not another change", async () => {
    h.update.mockResolvedValue({
      status: "updated",
      session: row(),
      completeOutput: NO_MATCH,
    });
    const { json } = await call({
      completeOutput: "Draft PRR",
      expectedStatus: "active",
    });
    expect(json.error).toMatch(/changed nothing/);
  });

  it("a claim that landed stays `updated`", async () => {
    for (const result of ["completed", "claimed"]) {
      h.update.mockResolvedValue({
        status: "updated",
        session: row(),
        completeOutput: { ...NO_MATCH, completed: 1, result },
      });
      const { json } = await call({ completeOutput: "Draft PR" });
      expect(json.status).toBe("updated");
      expect(json.error).toBeUndefined();
      expect(json.completeOutputNudge).toBeUndefined();
    }
  });

  it("an update with no completeOutput stays `updated`", async () => {
    h.update.mockResolvedValue({ status: "updated", session: row() });
    const { json } = await call({ progress: 10 });
    expect(json.status).toBe("updated");
  });
  describe("a projectId sent with an unmatched completeOutput", () => {
    const PROJ_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const PROJ_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    it("a DIFFERENT projectId (a real filing, applied: the row now holds it) is `partial`, not an error", async () => {
      h.priorProjectId = PROJ_A;
      h.update.mockResolvedValue({
        status: "updated",
        // The row AFTER the write already carries the sent project.
        session: { ...row(), projectId: PROJ_B },
        completeOutput: NO_MATCH,
      });
      const { json } = await call({
        completeOutput: "Draft PRR",
        projectId: PROJ_B,
      });
      expect(json.error).toBeUndefined();
      expect(json.status).toBe("partial");
      expect(json.completeOutputNudge).toMatch(/NOT applied/);
    });

    it("an EQUAL projectId (the URL lens) is not a change: still the error", async () => {
      h.priorProjectId = PROJ_A;
      h.update.mockResolvedValue({
        status: "updated",
        session: { ...row(), projectId: PROJ_A },
        completeOutput: NO_MATCH,
      });
      const { json } = await call({
        completeOutput: "Draft PRR",
        projectId: PROJ_A,
      });
      expect(json.status).toBeUndefined();
      expect(json.error).toMatch(/changed nothing \(no_match\)/);
    });
  });
});
