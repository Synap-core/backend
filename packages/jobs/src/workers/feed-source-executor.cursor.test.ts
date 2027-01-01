/**
 * A fetched feed item is never skipped: the items are queued BEFORE the cursor
 * moves past them, and a step that fails fails the job, so pg-boss fetches
 * again from the same cursor (the consumer skips what it already handled).
 *
 * Real: the executor. Faked: the DB, the provider, the queue, the vault.
 *
 * NEGATIVE CONTROL: move the `send` block after the cursor update and the
 * order case and both "not queued" cases fail; drop `storableItems` and the
 * NUL case fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  params: {} as Record<string, unknown>,
  steps: [] as string[],
  sent: [] as Array<{ items: Array<Record<string, unknown>> }>,
  send: null as null | (() => Promise<string | null>),
  failUpdate: false,
  items: [] as Array<Record<string, unknown>>,
  resolvedStrings: [] as string[],
  holds: (async () => true) as (id: string) => Promise<boolean>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal as () => Promise<object>, {
    principalHoldsPodAccess: async (id: string) => h.holds(id),
    db: {
      query: {
        sourceSubscriptions: {
          findFirst: async () => ({
            id: "sub-1",
            status: "active",
            sourceConfigId: "sc-1",
            params: h.params,
            cursor: "cursor-1",
            lastItemAt: null,
            feedId: "feed-1",
            userId: "owner-1",
            workspaceId: null,
          }),
        },
        sourceConfigs: {
          findFirst: async () => ({
            id: "sc-1",
            enabled: true,
            providerType: "http-api",
            userId: "owner-1",
            config: { endpoint: "https://news.test" },
          }),
        },
      },
      update: () => ({
        set: (v: { cursor?: string }) => ({
          where: async () => {
            if (h.failUpdate) throw new Error("died before the cursor");
            h.steps.push(`cursor ${v.cursor}`);
          },
        }),
      }),
    },
  })
);
vi.mock("@synap/feed-service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sourceProviderRegistry: {
    get: () => ({
      fetch: async () => ({ items: h.items, nextToken: "cursor-2" }),
    }),
  },
}));
vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (_queue: string, data: (typeof h.sent)[number]) => {
      const id = h.send ? await h.send() : "job-1";
      if (id) {
        h.steps.push("queued");
        h.sent.push(data);
      }
      return id;
    },
  }),
}));
vi.mock("../utils/vault-resolver.js", () => ({
  resolveVaultReferences: async (flat: Record<string, string>) => {
    h.resolvedStrings.push(...Object.values(flat));
    return flat;
  },
}));

import { handleFeedSourceExecute } from "./feed-source-executor.js";

const run = () =>
  handleFeedSourceExecute({ data: { subscriptionId: "sub-1" } });

beforeEach(() => {
  h.params = {};
  h.steps = [];
  h.sent = [];
  h.send = null;
  h.failUpdate = false;
  h.resolvedStrings = [];
  h.holds = async () => true;
  h.items = [
    {
      externalId: "1",
      url: "https://news.test/1",
      title: "One",
      publishedAt: new Date("2026-12-01T00:00:00Z"),
    },
  ];
});

describe("a source is read while its owner holds access to the pod", () => {
  it("not otherwise: nothing is read or written, and the next turn asks again", async () => {
    h.holds = async (id) => id !== "owner-1";
    expect(await run()).toMatchObject({ ok: false, itemCount: 0 });
    expect([h.steps, h.resolvedStrings]).toEqual([[], []]);
    h.holds = async () => true;
    expect(await run()).toEqual({ ok: true, itemCount: 1 });
  });

  it("a failed read fails the job, and reads nothing", async () => {
    h.holds = async () => {
      throw new Error("down");
    };
    await expect(run()).rejects.toThrow("down");
    expect([h.steps, h.resolvedStrings]).toEqual([[], []]);
  });
});

describe("a fetched item is queued before the cursor passes it", () => {
  it("queues, then moves the cursor", async () => {
    expect(await run()).toEqual({ ok: true, itemCount: 1 });
    expect(h.steps).toEqual(["queued", "cursor cursor-2"]);
  });

  it("a queue that fails leaves the cursor and fails the job", async () => {
    h.send = async () => {
      throw new Error("queue down");
    };
    await expect(run()).rejects.toThrow("queue down");
    expect(h.steps).toEqual([]);
  });

  it("a queue that silently takes nothing leaves the cursor too", async () => {
    h.send = async () => null;
    await expect(run()).rejects.toThrow(/not queued/);
    expect(h.steps).toEqual([]);
  });

  it("a crash after the queue fetches from the same cursor again", async () => {
    h.failUpdate = true;
    await expect(run()).rejects.toThrow("died before the cursor");
    h.failUpdate = false;
    await run();
    expect(h.steps).toEqual(["queued", "queued", "cursor cursor-2"]);
    expect(h.sent[1]!.items).toEqual(h.sent[0]!.items);
  });

  it("a character Postgres refuses is dropped, not the batch it came in", async () => {
    h.items[0]!.title = "a\u0000b\ud800c \\u0000 \ud83d\ude00 \n";
    await run();
    expect(h.sent[0]!.items[0]!.title).toBe("abc \\u0000 \ud83d\ude00 \n");
  });

  it("text the items brought is never read as a vault reference", async () => {
    h.params = {
      query: "ai",
      seenUrls: ["vault://seen"],
      pendingHighlights: [{ title: "vault://title" }],
    };
    await run();
    expect(h.resolvedStrings).toEqual(["https://news.test", "ai"]);
  });
});
