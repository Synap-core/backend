/**
 * An import's projects and views (decision 99b638b1) through the materializer:
 *
 *  - a `resilient` project is NOT a plan: the batch keeps per-op resilience,
 *    a project that does not apply is skipped, named, and its members are
 *    filed into no project; a view pinned to it is not made;
 *  - a project the door REUSES by name keeps its subject (never rebound);
 *  - a project with no project door wired is skipped, never a refused batch;
 *  - a view's saved filter, project pin and stable key reach the view door,
 *    with the project's REAL id.
 */
import { describe, it, expect, vi } from "vitest";
import {
  isPlanBatch,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import {
  materializeCompositeGraph,
  type PlanCallers,
  type ViewCreateCaller,
} from "./materialize-composite.js";

const ops = (): CompositeProposalOperation[] => [
  {
    op: "create_entity",
    ref: "src0",
    profileSlug: "note",
    title: "TrailMate",
    projectRef: "vproject0",
  },
  {
    op: "create_entity",
    ref: "src1",
    profileSlug: "note",
    title: "Pitch",
    projectRef: "vproject0",
  },
  {
    op: "create_project",
    ref: "vproject0",
    name: "TrailMate",
    subjectRef: "src0",
    resilient: true,
  },
  {
    op: "create_view",
    ref: "vview0",
    name: "TrailMate",
    viewType: "list",
    workspaceId: "ws-1",
    scopeProfileSlugs: ["note"],
    projectRef: "vproject0",
    stableKey: "import-view:project:trailmate",
  },
  {
    op: "create_view",
    ref: "vview1",
    name: "Notes by folder",
    viewType: "list",
    workspaceId: "ws-1",
    scopeProfileSlugs: ["note"],
    filters: [
      { field: "properties.folder", operator: "starts_with", value: "Z" },
    ],
    stableKey: "import-view:folder:z",
  },
];

function callers(project: { create: PlanCallers["projectCaller"]["create"] }): {
  plan: PlanCallers;
  setSubject: ReturnType<typeof vi.fn>;
} {
  const setSubject = vi.fn(async () => undefined);
  const refuse = async () => {
    throw new Error("not in this test");
  };
  return {
    setSubject,
    plan: {
      projectCaller: { create: project.create, setSubject },
      sessionCaller: { create: refuse, update: refuse },
      linkCaller: { create: refuse, createCrossKind: refuse, remove: refuse },
      documentCaller: { create: refuse },
      trackCaller: { create: refuse, addBlockers: refuse },
      compensate: vi.fn(async () => ({ undone: [], failed: [] })),
    } as unknown as PlanCallers,
  };
}

function entityDoor() {
  let n = 0;
  return {
    create: vi.fn(async (input: Record<string, unknown>) => ({
      id: `ent-${n++}`,
      ...(input ? {} : {}),
    })),
  };
}

const relationDoor = { create: vi.fn(async () => ({ id: "rel" })) };

describe("materializeCompositeGraph — an import's projects and views", () => {
  it("a resilient project is not a plan", () => {
    expect(isPlanBatch(ops())).toBe(false);
    expect(
      isPlanBatch([{ op: "create_project", ref: "p", name: "Plan" }])
    ).toBe(true);
  });

  it("files members into the project, binds its subject, and pins the view with the real id", async () => {
    const { plan, setSubject } = callers({
      create: vi.fn(async () => ({ id: "proj-1", linked: false })),
    });
    const viewCaller: ViewCreateCaller = {
      create: vi.fn(async () => ({ id: "view-x" })),
    };
    const entities = entityDoor();
    await materializeCompositeGraph(ops(), entities, relationDoor, undefined, {
      planCallers: plan,
      viewCaller,
    });
    for (const call of entities.create.mock.calls)
      expect((call[0] as { projectId?: string }).projectId).toBe("proj-1");
    expect(setSubject).toHaveBeenCalledWith({
      projectId: "proj-1",
      subjectEntityId: "ent-0",
    });
    const calls = vi.mocked(viewCaller.create).mock.calls.map((c) => c[0]);
    expect(calls[0]).toMatchObject({
      projectId: "proj-1",
      stableKey: "import-view:project:trailmate",
      entityIds: [],
    });
    expect(calls[1]).toMatchObject({
      filters: [
        { field: "properties.folder", operator: "starts_with", value: "Z" },
      ],
      stableKey: "import-view:folder:z",
    });
    expect(calls[1]).not.toHaveProperty("projectId");
  });

  it("a project that does not apply: members file into none, its view is not made, the rest lands", async () => {
    const { plan } = callers({
      create: vi.fn(async () => {
        throw new Error("project door refused");
      }),
    });
    const viewCaller: ViewCreateCaller = {
      create: vi.fn(async () => ({ id: "view-x" })),
    };
    const entities = entityDoor();
    const result = await materializeCompositeGraph(
      ops(),
      entities,
      relationDoor,
      undefined,
      { planCallers: plan, viewCaller }
    );
    expect(entities.create).toHaveBeenCalledTimes(2);
    for (const call of entities.create.mock.calls)
      expect(call[0]).not.toHaveProperty("projectId");
    // Only the folder list: the project's list went with its project.
    expect(viewCaller.create).toHaveBeenCalledTimes(1);
    expect(vi.mocked(viewCaller.create).mock.calls[0]![0]).toMatchObject({
      stableKey: "import-view:folder:z",
    });
    expect(result.projects).toEqual([]);
    expect(plan.compensate).not.toHaveBeenCalled();
  });

  it("a project the door reuses by name keeps its own subject", async () => {
    const { plan, setSubject } = callers({
      create: vi.fn(async () => ({ id: "proj-old", linked: true })),
    });
    const entities = entityDoor();
    await materializeCompositeGraph(ops(), entities, relationDoor, undefined, {
      planCallers: plan,
      viewCaller: { create: vi.fn(async () => ({ id: "v" })) },
    });
    expect(setSubject).not.toHaveBeenCalled();
    for (const call of entities.create.mock.calls)
      expect((call[0] as { projectId?: string }).projectId).toBe("proj-old");
  });

  it("no project door wired: the project is skipped, never a refused batch", async () => {
    const entities = entityDoor();
    const viewCaller: ViewCreateCaller = {
      create: vi.fn(async () => ({ id: "v" })),
    };
    await materializeCompositeGraph(ops(), entities, relationDoor, undefined, {
      viewCaller,
    });
    expect(entities.create).toHaveBeenCalledTimes(2);
    expect(viewCaller.create).toHaveBeenCalledTimes(1);
  });
});
