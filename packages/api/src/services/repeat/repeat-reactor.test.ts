/**
 * The close half of recurring items: which transitions queue a next item.
 * The door itself (exactly one next item) is pinned on PGlite in
 * `@synap/database` `create-next-occurrence.pglite.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ rows: [] as Array<{ id: string }> }));

vi.mock("@synap/database", () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => holder.rows,
  };
  return {
    db: chain,
    entities: { id: "id", deletedAt: "deleted_at", properties: "properties" },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
    isNull: (...a: unknown[]) => a,
    drizzleSql: () => "sql",
  };
});
vi.mock("@synap/jobs/workers/repeat-next.js", () => ({
  REPEAT_NEXT_QUEUE: "repeat.next",
}));
vi.mock("@synap/events", () => ({ registerReactor: vi.fn() }));

import { isRepeatClose, repeatNextReactor } from "./repeat-reactor.js";

const transition = (data: Record<string, unknown>) => ({
  subjectType: "entity",
  action: "transition",
  subjectId: "item-1",
  userId: "user-1",
  data,
});

describe("isRepeatClose", () => {
  it("is the item's own move into done or lost from an open category", () => {
    expect(
      isRepeatClose({ role: null, category: "done", fromCategory: "active" })
    ).toBe(true);
    expect(
      isRepeatClose({ role: null, category: "lost", fromCategory: "open" })
    ).toBe(true);
    expect(
      isRepeatClose({ role: null, category: "done", fromCategory: null })
    ).toBe(true);
  });

  it("is not a role's move, a move between closed options, or a reopen", () => {
    expect(
      isRepeatClose({
        role: "client",
        category: "done",
        fromCategory: "active",
      })
    ).toBe(false);
    expect(
      isRepeatClose({ role: null, category: "lost", fromCategory: "done" })
    ).toBe(false);
    expect(
      isRepeatClose({ role: null, category: "active", fromCategory: "done" })
    ).toBe(false);
    expect(isRepeatClose(undefined)).toBe(false);
  });
});

describe("repeatNextReactor", () => {
  it("matches only entity transitions that close the item", () => {
    expect(
      repeatNextReactor.match?.(
        transition({
          role: null,
          category: "done",
          fromCategory: "active",
        }) as never
      )
    ).toBe(true);
    expect(
      repeatNextReactor.match?.({
        ...transition({ role: null, category: "done", fromCategory: "active" }),
        action: "update",
      } as never)
    ).toBe(false);
  });

  it("queues one job for an item that carries a repeat, none otherwise", async () => {
    const send = vi.fn(async () => "job-1");
    const payload = transition({
      role: null,
      category: "done",
      fromCategory: "active",
      recordedAt: "2026-12-14T10:00:00.000Z",
    });

    holder.rows = [];
    await repeatNextReactor.handler(
      payload as never,
      { boss: { send } } as never
    );
    expect(send).not.toHaveBeenCalled();

    holder.rows = [{ id: "item-1" }];
    await repeatNextReactor.handler(
      payload as never,
      { boss: { send } } as never
    );
    expect(send).toHaveBeenCalledWith("repeat.next", {
      entityId: "item-1",
      reason: "closed",
      closedAt: "2026-12-14T10:00:00.000Z",
    });
  });
});
