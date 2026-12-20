/**
 * From a channel write to the `channels` index job (finding f038f9b1): the
 * real `ChannelRepository` write, the real listener registered by
 * `registerChannelSearchIndex` and the real `enqueueSearchIndex`; only the
 * queue (and the database handle) are stand-ins.
 *
 * NEGATIVE CONTROL: do not register the listener (or name `chat_threads`) and
 * this goes red.
 */
import { describe, expect, it, vi } from "vitest";

import { databaseMock } from "@synap/database/testing";

// Only the handles are replaced; the repository and `onChannelWrite` are real.
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {}, sql: {} })
);

const { ChannelRepository } = await import("@synap/database");
const { registerChannelSearchIndex } =
  await import("./channel-search-index-hook.js");

describe("a channel write enqueues a search-index job on `channels`", () => {
  it("create, update and delete", async () => {
    const send = vi.fn(async (..._a: unknown[]) => "job");
    registerChannelSearchIndex(() => ({ send }) as never);
    const row = { id: "c9" };
    const fakeDb = {
      insert: () => ({ values: () => ({ returning: async () => [row] }) }),
      update: () => ({
        set: () => ({ where: () => ({ returning: async () => [row] }) }),
      }),
    };
    const repo = new ChannelRepository(fakeDb as never);
    // The repository's own bus append needs a database: stand it in.
    (repo as unknown as { eventRepo: unknown }).eventRepo = {
      append: async () => ({}),
    };

    await repo.create({ id: "c9", userId: "u1" } as never);
    await repo.update("c9", { title: "t" } as never, "u1");
    await repo.delete("c9", "u1");

    expect(send.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [
        "search-index",
        expect.objectContaining({
          collection: "channels",
          operation: "upsert",
          documentId: "c9",
        }),
      ],
      [
        "search-index",
        expect.objectContaining({
          collection: "channels",
          operation: "upsert",
        }),
      ],
      [
        "search-index",
        expect.objectContaining({
          collection: "channels",
          operation: "delete",
          documentId: "c9",
        }),
      ],
    ]);
  });
});
