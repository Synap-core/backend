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
