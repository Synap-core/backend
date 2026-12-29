/**
 * WHICH REPLIES CARRY A GOAL'S NEXT STEP. Real handlers; the services and the
 * step's own words are stubbed at their seams (the words have their PGlite
 * test, `goal-next-steps.pglite.test.ts`), so what is under test is the wiring.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  complete: vi.fn(),
  startTrack: vi.fn(),
  sessionSteps: vi.fn(),
  update: vi.fn(),
}));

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
vi.mock(
  "../../../services/focus-sessions/complete-session.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    completeFocusSession: h.complete,
  })
);
vi.mock("../../../services/focus-sessions/update-session.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  updateFocusSession: h.update,
}));
// The handler reads the session's project before the write.
vi.mock("@synap/database", async (orig) => {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => [{ projectId: null }],
  };
  return {
    ...(await orig<Record<string, unknown>>()),
    db: { select: () => chain },
  };
});
vi.mock("../../../services/focus-sessions/session-nudges.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadSessionNudges: async () => null,
  claimPlaybookOffer: async () => true,
}));
vi.mock("../../../services/tracks/tracks-service.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  startTrack: h.startTrack,
  loadWrittenTrackView: async (row: unknown) => row,
}));
vi.mock("../goal-steps.js", () => ({
  goalStepsField: async (_ctx: unknown, goal: { id: string }) => ({
    nextSteps: { next: `next of ${goal.id}` },
  }),
  sessionGoalSteps: h.sessionSteps,
  workLoopWithGoal: async (
    _ctx: unknown,
    session: { trackId?: string | null },
    loop: readonly string[]
  ) => (session.trackId ? [`next of ${session.trackId}`, ...loop] : loop),
}));

import { sessionHandlers } from "./session.js";
import { trackHandlers } from "./track.js";
import { SESSION_WORK_LOOP } from "../session-work-loop.js";
import type { McpToolContext } from "./shared.js";

const SID = "11111111-2222-4333-8444-555555555555";
const GOAL = "66666666-2222-4333-8444-555555555555";
const PROJECT = "77777777-2222-4333-8444-555555555555";

const row = (trackId: string | null) => ({
  id: SID,
  title: "Work",
  goal: "Work",
  status: "active",
  channelId: null,
  currentStage: null,
  playbookId: null,
  subjectEntityId: null,
  trackId,
  expectedOutputs: [],
  criteria: [],
  stages: [],
  metadata: {},
  updatedAt: "2026-12-18T00:00:00Z",
});

function ctx(toolName: string, args: Record<string, unknown>): McpToolContext {
  return {
    toolName,
    args,
    userId: "11111111-1111-4111-8111-111111111111",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "22222222-2222-4222-8222-222222222222",
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: true,
  };
}
const json = (r: unknown) =>
  JSON.parse(
    (r as { content: Array<{ text: string }> }).content[0]!.text
  ) as Record<string, unknown>;

const startSession = async () =>
  json(
    await sessionHandlers.synap_start_session!(
      ctx("synap_start_session", { goal: "Work", templateId: null })
    )
  );
const startGoal = async () =>
  json(
    await trackHandlers.synap_start_track!(
      ctx("synap_start_track", { projectId: PROJECT, name: "Goal" })
    )
  );

beforeEach(() => {
  for (const f of Object.values(h)) f.mockReset();
});

describe("starting a session in a goal", () => {
  it("puts the goal's next step first in the work loop, created or continued", async () => {
    for (const status of ["created", "deduped"]) {
      h.create.mockResolvedValue({
        status,
        session: row(GOAL),
        candidates: [],
      });
      expect((await startSession()).workLoop).toEqual([
        `next of ${GOAL}`,
        ...SESSION_WORK_LOOP,
      ]);
    }
  });

  it("outside a goal the loop is unchanged", async () => {
    h.create.mockResolvedValue({ status: "created", session: row(null) });
    expect((await startSession()).workLoop).toEqual([...SESSION_WORK_LOOP]);
  });
});

describe("ending a session of a goal", () => {
  it("names the goal's next step, reading the session as ended", async () => {
    h.complete.mockResolvedValue({
      session: { ...row(GOAL), status: "closed" },
      pendingProposals: [],
      counts: { pending: 0 },
      warnings: [],
    });
    h.sessionSteps.mockResolvedValue({ next: "the next check" });
    const r = json(
      await sessionHandlers.synap_complete_session!(
        ctx("synap_complete_session", { sessionId: SID })
      )
    );
    expect(r.goalNext).toEqual({ next: "the next check" });
    expect(h.sessionSteps).toHaveBeenCalledWith(expect.anything(), {
      id: SID,
      trackId: GOAL,
      ended: true,
    });
  });
});

describe("a run that hands its record to the person", () => {
  const update = async (args: Record<string, unknown>, playbookId: unknown) => {
    h.update.mockResolvedValue({
      status: "updated",
      session: { ...row(GOAL), playbookId },
    });
    return json(
      await sessionHandlers.synap_update_session!(
        ctx("synap_update_session", { sessionId: SID, ...args })
      )
    );
  };
  const RUN = "88888888-2222-4333-8444-555555555555";

  it("is told the goal's next record, though it stays open", async () => {
    h.sessionSteps.mockResolvedValue({ next: "the next lead" });
    expect((await update({ status: "paused" }, RUN)).goalNext).toEqual({
      next: "the next lead",
    });
  });

  it("is not told at each progress note, nor outside a playbook", async () => {
    expect((await update({ progress: 40 }, RUN)).goalNext).toBeUndefined();
    expect((await update({ status: "paused" }, null)).goalNext).toBeUndefined();
    expect(h.sessionSteps).not.toHaveBeenCalled();
  });
});

describe("starting a goal", () => {
  it("names its next steps once it is started", async () => {
    h.startTrack.mockResolvedValue({
      status: "started",
      track: { id: GOAL },
      missingDomains: [],
    });
    expect((await startGoal()).nextSteps).toEqual({ next: `next of ${GOAL}` });
  });

  it("proposed: says what follows the yes, with the id to read, and no step yet", async () => {
    h.startTrack.mockResolvedValue({
      status: "proposed",
      proposalId: "p1",
      pendingTrackId: GOAL,
      missingDomains: [],
    });
    const r = await startGoal();
    expect(r.afterYes).toContain(`synap_list_tracks with trackId ${GOAL}`);
    expect(r.nextSteps).toBeUndefined();
  });
});
