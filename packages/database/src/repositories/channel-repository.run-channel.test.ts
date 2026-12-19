/**
 * A process's RUN channel opens on a fresh pod (finding 86b0b2c3): its
 * orchestrator row (Synap AI's `agents` row, slug `orchestrator`) is written
 * only by the intelligence service's roster sync, so a pod whose AI has not
 * synced yet has none, and every text capture failed with "no active
 * orchestrator agent" though narrating a process needs no agent.
 *
 * Rows, each ruling out a wrong outcome:
 *  - no orchestrator row: the channel is created, with no agent (rules out
 *    the refusal);
 *  - an orchestrator row: the channel is assigned to it (rules out dropping
 *    the assignment that lets free text flip to an agent turn).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../client-pg.js", () => ({ db: {}, sql: {} }));
vi.mock("./event-repository.js", () => ({
  EventRepository: class {
    async append() {
      return {};
    }
  },
}));

import { ChannelRepository } from "./channel-repository.js";

const h = vi.hoisted(() => ({
  orchestratorRows: [] as Array<{ id: string }>,
  inserted: [] as Array<Record<string, unknown>>,
}));

/** A fake handle: no run channel yet; the orchestrator read is `limit`. */
const fakeDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        // findRunChannel: none exists yet.
        orderBy: () => ({ limit: async () => [] }),
        // The orchestrator read.
        limit: async () => h.orchestratorRows,
      }),
    }),
  }),
  insert: () => ({
    values: (v: Record<string, unknown>) => {
      h.inserted.push(v);
      return { returning: async () => [v] };
    },
  }),
};

const repo = () => new ChannelRepository(fakeDb as never);

beforeEach(() => {
  h.orchestratorRows = [];
  h.inserted.length = 0;
});

describe("ensureRunChannel on a pod whose AI has not synced its roster", () => {
  it("opens the channel with no agent instead of refusing", async () => {
    const channel = await repo().ensureRunChannel("capture", "flow-1", "u1");
    expect(channel).toMatchObject({
      channelType: "run",
      contextObjectType: "capture",
      contextObjectId: "flow-1",
    });
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]!.assignedAgentId).toBeNull();
  });

  it("assigns the orchestrator once its row exists", async () => {
    h.orchestratorRows = [{ id: "orchestrator-row" }];
    await repo().ensureRunChannel("capture", "flow-2", "u1");
    expect(h.inserted[0]!.assignedAgentId).toBe("orchestrator-row");
  });
});
