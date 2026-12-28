/**
 * The goal door names what is ready: a goal written by hand comes back with
 * the templates it may be, and a list says which reached goal can be started
 * again. REAL: the handlers and the ranker. STUBBED: the tracks service and
 * the template read (`startable.pglite.test.ts` covers it).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  startTrack: vi.fn(),
  listTracks: vi.fn(),
  loadTrackViews: vi.fn(),
  startables: null as unknown,
  submit: vi.fn(),
  stage: vi.fn(),
}));

vi.mock("../../../services/capture-agent/submit-capture-graph.js", () => ({
  submitCaptureGraph: h.submit,
}));

vi.mock(
  "../../../services/intake/record-structure-intake.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    stageCaptureSources: h.stage,
  })
);
vi.mock("../../../utils/workspace-membership.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listMemberWorkspaces: async () => [{ id: "ws-mine", name: "Mine" }],
}));
vi.mock("../../../services/tracks/goal-placement.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readGoalPlacements: async () => new Map(),
}));
vi.mock("../../../services/tracks/tracks-service.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  startTrack: h.startTrack,
  listTracks: h.listTracks,
  loadTrackViews: h.loadTrackViews,
}));
vi.mock("../../../services/playbooks/startable.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readStartables: async () => {
    if (h.startables instanceof Error) throw h.startables;
    return h.startables;
  },
}));

import { PROJECT_TRACK_UNCERTAINTY_LEVELS } from "@synap/database/schema";
import { trackHandlers } from "./track.js";
import type { McpToolContext } from "./shared.js";

const PROJECT = "11111111-2222-4333-8444-555555555555";
const TEMPLATE = "99999999-2222-4333-8444-555555555555";
const goal = (id: string, name: string) => ({
  id,
  name,
  scope: "project",
  description: `${name}, explained.`,
  goalTemplate: null,
  stages: [],
  metadata: {},
});

async function call(
  tool: "synap_start_track" | "synap_list_tracks",
  args: Record<string, unknown>,
  ctx: Record<string, unknown> = {}
) {
  const res = await trackHandlers[tool]!({
    toolName: tool,
    args: { projectId: PROJECT, ...args },
    userId: "u",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    ...ctx,
  } as unknown as McpToolContext);
  return JSON.parse((res.content[0] as { text: string }).text) as Record<
    string,
    any
  >;
}

beforeEach(() => {
  h.stage.mockResolvedValue({
    sourceDocumentIds: [],
    attempted: 0,
    errors: [],
  });
  h.startTrack.mockResolvedValue({
    status: "proposed",
    proposalId: "p1",
    pendingTrackId: "t1",
    missingDomains: [],
  });
  h.startables = {
    goals: [
      goal(TEMPLATE, "Sign the first clients"),
      goal("g2", "Open a way in"),
    ],
    work: [],
  };
});

describe("synap_start_track names the ready templates", () => {
  it("by hand, in the template's words: the one it may be, and the goal is still filed", async () => {
    const out = await call("synap_start_track", {
      name: "Sign my first 3 clients",
    });
    expect(out.status).toBe("proposed");
    expect(out.readyTemplates.mayFit.map((g: { id: string }) => g.id)).toEqual([
      TEMPLATE,
    ]);
  });

  it("by hand, in other words: all of them by name", async () => {
    const out = await call("synap_start_track", {
      name: "Rencontrer dix personnes",
    });
    expect(out.readyTemplates.goals).toEqual([
      "Sign the first clients",
      "Open a way in",
    ]);
  });

  it("started from a template: no hint. A failed read is said, and the goal is filed", async () => {
    const from = await call("synap_start_track", { playbookId: TEMPLATE });
    expect(from).not.toHaveProperty("readyTemplates");
    h.startables = new Error("down");
    const out = await call("synap_start_track", { name: "Sign clients" });
    expect(out.status).toBe("proposed");
    expect(out.readyTemplates).toMatchObject({ status: "unavailable" });
  });
});

describe("synap_start_track with newProject", () => {
  it("files the project and its goal as one plan, one review", async () => {
    h.submit.mockResolvedValue({
      proposalId: "p9",
      writeReceipt: { state: "pending" },
    });
    h.startTrack.mockClear();
    const out = await call("synap_start_track", {
      projectId: undefined,
      newProject: { name: "Dog walking", description: "In Lyon." },
      playbookId: TEMPLATE,
      params: { clients: 3 },
    });
    expect(out).toMatchObject({ status: "proposed", proposalId: "p9" });
    // After the yes the AI still has to learn the goal's next step.
    expect(out.afterYes).toContain("synap_list_projects");
    expect(out.afterYes).toContain("Start nothing in it before");
    expect(h.startTrack).not.toHaveBeenCalled();
    expect(h.submit.mock.calls[0]![0].plan).toEqual({
      projects: [
        { ref: "project", name: "Dog walking", description: "In Lyon." },
      ],
      tracks: [
        {
          ref: "goal",
          projectRef: "project",
          name: "",
          playbookId: TEMPLATE,
          params: { clients: 3 },
        },
      ],
    });
  });

  it("nothing sent vanishes: carried in the plan, or named in the reply", async () => {
    h.submit.mockResolvedValue({
      proposalId: "p9",
      writeReceipt: { state: "pending" },
    });
    h.submit.mockClear();
    const carried = {
      name: "First 3",
      direction: "Up",
      kpi: { label: "Clients", target: 3 },
      endState: "Three dogs, every weekday.",
      dropConditions: ["No answer by March"],
      workKind: "project",
      uncertainty: PROJECT_TRACK_UNCERTAINTY_LEVELS[0],
      criteria: [
        { key: "a", statement: "A is true.", check: { kind: "human" } },
        { key: "b", statement: "B is true.", check: { kind: "human" } },
      ],
    };
    const out = await call("synap_start_track", {
      projectId: undefined,
      newProject: { name: "Dog walking" },
      ...carried,
      parentGoalId: TEMPLATE,
      pillars: [PROJECT],
      loop: { on: true },
      somethingNew: 1,
    });
    const step = h.submit.mock.calls[0]![0].plan.tracks[0];
    expect(step).toMatchObject(carried);
    expect(out.notTaken.fields.sort()).toEqual([
      "loop",
      "parentGoalId",
      "pillars",
      "somethingNew",
    ]);
  });

  it("the person's words are kept and read by the reviewer; words not kept are said", async () => {
    h.submit.mockResolvedValue({
      proposalId: "p9",
      writeReceipt: { state: "pending" },
    });
    const start = () =>
      call("synap_start_track", {
        projectId: undefined,
        newProject: { name: "Dog walking" },
        name: "First 3",
        reasoning: "I need my first three clients.",
      });
    h.stage.mockResolvedValue({
      sourceDocumentIds: ["d1"],
      attempted: 1,
      errors: [],
    });
    h.submit.mockClear();
    expect(await start()).not.toHaveProperty("sourceErrors");
    expect(h.stage.mock.lastCall![0].source).toEqual({
      text: "I need my first three clients.",
    });
    expect(h.submit.mock.lastCall![0]).toMatchObject({
      sourceDocumentIds: ["d1"],
      summary: "I need my first three clients.",
    });
    h.stage.mockResolvedValue({
      sourceDocumentIds: [],
      attempted: 1,
      errors: ["source text: down"],
    });
    expect(await start()).toMatchObject({
      status: "proposed",
      sourceErrors: ["source text: down"],
    });
  });

  it("checks the space like capture does: a space the caller is not in gets nothing staged or filed", async () => {
    h.submit.mockClear();
    h.stage.mockClear();
    const out = await call(
      "synap_start_track",
      {
        projectId: undefined,
        newProject: { name: "Dog walking" },
        name: "First 3",
        reasoning: "Some words.",
      },
      { requestedWorkspaceId: "ws-other", workspaceAccessible: false }
    );
    expect(out.error).toMatch(/no access to workspace ws-other/);
    expect(out.availableWorkspaces).toEqual([{ id: "ws-mine", name: "Mine" }]);
    expect(h.stage).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
    // A space the caller is in goes on as before.
    h.submit.mockResolvedValue({
      proposalId: "p9",
      writeReceipt: { state: "pending" },
    });
    expect(
      await call(
        "synap_start_track",
        {
          projectId: undefined,
          newProject: { name: "Dog walking" },
          name: "X",
        },
        { requestedWorkspaceId: "ws-mine", workspaceAccessible: true }
      )
    ).toMatchObject({ status: "proposed" });
  });

  it("a malformed field is refused to its author, and nothing is filed", async () => {
    h.submit.mockClear();
    const out = await call("synap_start_track", {
      projectId: undefined,
      newProject: { name: "Dog walking" },
      name: "First 3",
      uncertainty: "enormous",
    });
    expect(out.error).toBeTruthy();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("refuses both a project and a new one, and a goal with no name or template", async () => {
    h.submit.mockClear();
    const both = await call("synap_start_track", {
      newProject: { name: "Dog walking" },
      name: "First 3",
    });
    expect(both.error).toMatch(/not both/);
    const bare = await call("synap_start_track", {
      projectId: undefined,
      newProject: { name: "Dog walking" },
    });
    expect(bare.error).toMatch(/Name the goal/);
    expect(h.submit).not.toHaveBeenCalled();
  });
});

describe("synap_list_tracks says what can be started again", () => {
  const row = (status: string, snapshot: unknown) => ({
    id: "t1",
    projectId: PROJECT,
    name: "Sign the first clients",
    status,
    playbookId: null,
    definitionSnapshot: snapshot,
    params: { clients: 3 },
  });
  const list = async (r: unknown) => {
    h.listTracks.mockResolvedValue([r]);
    h.loadTrackViews.mockResolvedValue([r]);
    return call("synap_list_tracks", {});
  };

  it("a reached goal from a template, with its answers", async () => {
    const out = await list(row("completed", { playbookId: TEMPLATE }));
    expect(out.startAgain.goals).toEqual([
      {
        name: "Sign the first clients",
        playbookId: TEMPLATE,
        params: { clients: 3 },
      },
    ]);
  });

  it("not a running one, nor one written by hand", async () => {
    expect(
      await list(row("active", { playbookId: TEMPLATE }))
    ).not.toHaveProperty("startAgain");
    expect(await list(row("completed", {}))).not.toHaveProperty("startAgain");
  });
});
