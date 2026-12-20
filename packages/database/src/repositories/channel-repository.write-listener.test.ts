/**
 * A channel written through the repository reaches its write listeners, which
 * is how it reaches the search index (finding f038f9b1): create, update and
 * delete each tell the listener the action and the channel id; a listener that
 * throws never fails the write.
 *
 * NEGATIVE CONTROL: drop the listener loop in `emitCompleted` and this goes red.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../client-pg.js", () => ({ db: {}, sql: {} }));
vi.mock("./event-repository.js", () => ({
  EventRepository: class {
    async append() {
      return {};
    }
  },
}));

import { ChannelRepository, onChannelWrite } from "./channel-repository.js";

const row = { id: "c1" };
const fakeDb = {
  insert: () => ({ values: () => ({ returning: async () => [row] }) }),
  update: () => ({
    set: () => ({ where: () => ({ returning: async () => [row] }) }),
  }),
};

describe("ChannelRepository write listeners", () => {
  it("create, update and delete each reach the listener, and a throwing one does not fail the write", async () => {
    const heard: unknown[] = [];
    onChannelWrite(() => {
      throw new Error("a broken listener");
    });
    onChannelWrite((w) => {
      heard.push(w);
    });
    const repo = new ChannelRepository(fakeDb as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await repo.create({ id: "c1", userId: "u1" } as never);
    await repo.update("c1", { title: "t" } as never, "u1");
    await repo.delete("c1", "u1");

    expect(heard).toEqual([
      { action: "create", channelId: "c1" },
      { action: "update", channelId: "c1" },
      { action: "delete", channelId: "c1" },
    ]);
    err.mockRestore();
  });
});
