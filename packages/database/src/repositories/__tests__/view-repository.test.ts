import { describe, it, expect, beforeEach, vi } from "vitest";
import { type EventRepository } from "../event-repository.js";
import { ViewRepository } from "../view-repository.js";

const mockDb = {
  query: {
    views: {
      findFirst: vi.fn(),
    },
  },
  insert: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
} as any;

describe("ViewRepository", () => {
  let viewRepo: ViewRepository;
  let mockEventRepo: EventRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEventRepo = {
      append: vi.fn(),
    } as any;

    // View repository logic often maps config -> metadata or similar.
    // We assume standard insert/update mocking for now.
    mockDb.insert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi
          .fn()
          .mockResolvedValue([{ id: "view-1", name: "Test View" }]),
      }),
    });

    mockDb.update.mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi
            .fn()
            .mockResolvedValue([{ id: "view-1", name: "Updated View" }]),
        }),
      }),
    });

    mockDb.delete.mockReturnValue({
      where: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ id: "view-1" }]),
      }),
    });

    viewRepo = new ViewRepository(mockDb, mockEventRepo);
  });

  describe("create", () => {
    it("should create view and emit completed event", async () => {
      // "kanban" isn't a canvas (whiteboard/mindmap) or composite (bento)
      // type, so create() categorizes it as "structured" and requires
      // scopeProfileIds — see ViewRepository.create's category check.
      const view = await viewRepo.create(
        {
          name: "Test View",
          type: "kanban",
          workspaceId: "ws-1",
          config: {},
          scopeProfileIds: ["profile-1"],
          userId: "user-1",
        },
        "user-1"
      );

      expect(view.name).toBe("Test View");
      expect(mockDb.insert).toHaveBeenCalled();
      // Event `type` is `${subjectType}.${action}.${phase}` with subjectType
      // = "view" (singular, as configured in ViewRepository's
      // `super(db, eventRepo, { subjectType: "view" })`).
      expect(mockEventRepo.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "view.create.completed",
          subjectId: "view-1",
        })
      );
    });
  });

  describe("update", () => {
    it("should update view and emit completed event", async () => {
      const updated = await viewRepo.update(
        "view-1",
        {
          name: "Updated View",
        },
        "user-1"
      );

      expect(updated.name).toBe("Updated View");
      expect(mockEventRepo.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "view.update.completed",
        })
      );
    });

    it("persists a renderer type change", async () => {
      await viewRepo.update("view-1", { type: "masonry" }, "user-1");

      const updateChain = mockDb.update.mock.results[0]?.value as {
        set: ReturnType<typeof vi.fn>;
      };
      expect(updateChain.set).toHaveBeenCalledWith(
        expect.objectContaining({ type: "masonry" })
      );
    });
  });

  describe("category follows the type (one derivation)", () => {
    const setArg = (n: number) => {
      const chain = mockDb[n === 0 ? "update" : "insert"].mock.results[0]
        ?.value as { set?: ReturnType<typeof vi.fn> };
      return chain.set!.mock.calls[0]![0] as { category?: string };
    };

    it.each([
      ["pipeline", "composite"],
      ["bento", "composite"],
      ["whiteboard", "canvas"],
      ["table", "structured"],
      ["sheet", "structured"],
    ])("update to type %s recomputes category %s", async (type, category) => {
      await viewRepo.update("view-1", { type }, "user-1");
      expect(setArg(0).category).toBe(category);
    });

    it("an update that leaves the type alone does not touch category", async () => {
      await viewRepo.update("view-1", { name: "x" }, "user-1");
      expect(setArg(0)).not.toHaveProperty("category");
    });

    it("create stores the derived category (pipeline is composite, not structured)", async () => {
      await viewRepo.create(
        { name: "P", type: "pipeline", workspaceId: "ws-1" } as never,
        "user-1"
      );
      const chain = mockDb.insert.mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(chain.values.mock.calls[0]![0].category).toBe("composite");
    });
  });

  describe("delete", () => {
    it("should delete view and emit completed event", async () => {
      await viewRepo.delete("view-1", "user-1");
      expect(mockEventRepo.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "view.delete.completed",
        })
      );
    });
  });
});

describe("ViewRepository.update judges scopeProfileIds by the TYPE's category", () => {
  const repo = () => {
    const eventRepo = { append: vi.fn() } as unknown as EventRepository;
    return new ViewRepository(mockDb, eventRepo);
  };

  beforeEach(() => {
    mockDb.update.mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([{ id: "view-1" }]),
        }),
      }),
    });
  });

  it("an old pipeline row stored 'structured' may clear its scope", async () => {
    mockDb.query.views.findFirst.mockResolvedValue({
      id: "view-1",
      type: "pipeline",
      category: "structured",
    });
    await expect(
      repo().update("view-1", { scopeProfileIds: [] }, "user-1")
    ).resolves.toBeDefined();
  });

  it("CONTROL: a table (structured by type) still refuses an empty scope, whatever is stored", async () => {
    mockDb.query.views.findFirst.mockResolvedValue({
      id: "view-1",
      type: "table",
      category: "composite",
    });
    await expect(
      repo().update("view-1", { scopeProfileIds: [] }, "user-1")
    ).rejects.toThrow(/scopeProfileIds/);
  });
});
