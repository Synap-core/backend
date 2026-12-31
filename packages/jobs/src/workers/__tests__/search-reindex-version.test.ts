/**
 * A pod whose search index predates the indexer reindexes itself once after a
 * deploy: the boot queues ONE `search-reindex` of the collections behind, and a
 * reindex that succeeded stamps them, so the next boot queues nothing. A failed
 * collection stays unstamped and is retried at the next boot.
 */
import { databaseMock } from "@synap/database/testing";
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  stamped: {} as Record<string, number>,
  stampCalls: [] as string[],
  reindexResult: {} as Record<
    string,
    {
      upserted: number;
      deleted: number;
      error?: string;
      rejected?: number;
      rejection?: string;
    }
  >,
  rejectedRecord: {} as Record<
    string,
    { at: string; rejected: number; error: string; attempts: number }
  >,
  recorded: [] as Array<{
    collection: string;
    rejected: number;
    error: string;
  }>,
  rejectionCleared: [] as string[],
  missed: {} as Record<string, string>,
  marked: [] as string[],
  cleared: [] as Array<{ collection: string; startedAt: Date }>,
  queued: [] as string[],
  ready: "ready" as "ready" | "not_ready" | "unknown",
  indexNowError: null as Error | null,
  tracked: true,
  /** The advisory lock, as one queue per name. */
  locks: new Map<string, Promise<unknown>>(),
  running: 0,
  mostRunning: 0,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    withAdvisoryLock: <T>(a: string, b: string, fn: () => Promise<T>) => {
      const run = (h.locks.get(a + b) ?? Promise.resolve()).then(fn);
      h.locks.set(
        a + b,
        run.catch(() => undefined)
      );
      return run;
    },
  })
);

// Its own suite: `closed-files-in-search.pglite.test.ts`.
vi.mock("../closed-files-in-search.js", () => ({
  closeFilesInSearch: async () => ({ closed: 0, left: 0 }),
}));
vi.mock("@synap/search", () => {
  const SEARCH_INDEX_VERSIONS = { entities: 2 };
  return {
    SEARCH_INDEX_VERSIONS,
    collectionsBehind: (stamped: Record<string, number> = {}) =>
      Object.entries(SEARCH_INDEX_VERSIONS)
        .filter(([c, v]) => (stamped[c] ?? 0) < v)
        .map(([c]) => c),
    readSearchIndexVersions: async () => h.stamped,
    stampSearchIndexVersion: async (collection: string) => {
      h.stampCalls.push(collection);
    },
    indexingService: {
      fullReindex: async () => {
        h.mostRunning = Math.max(h.mostRunning, ++h.running);
        await new Promise((r) => setTimeout(r, 5));
        h.running -= 1;
        return h.reindexResult;
      },
      indexNow: async () => {
        if (h.indexNowError) throw h.indexNowError;
      },
      queueIndexing: async (item: { documentId: string }) => {
        h.queued.push(item.documentId);
      },
      getQueueStatus: () => ({}),
      indexedCollections: () => ["entities", "documents", "messages"],
      flushQueue: async () => ({}),
    },
    readSearchIndexMissed: async () => h.missed,
    isSearchMissTracked: async () => h.tracked,
    markSearchIndexMissed: async (collection: string) => {
      h.marked.push(collection);
    },
    clearSearchIndexMissed: async (collection: string, startedAt: Date) => {
      h.cleared.push({ collection, startedAt });
    },
    readSearchIndexRejected: async () => h.rejectedRecord,
    recordSearchIndexRejected: async (
      collection: string,
      input: { rejected: number; error: string }
    ) => {
      h.recorded.push({ collection, ...input });
    },
    clearSearchIndexRejected: async (collection: string) => {
      h.rejectionCleared.push(collection);
    },
    isRejectionCapped: (r?: { attempts: number }) => (r?.attempts ?? 0) >= 3,
    checkSearchReadiness: async () => ({
      status: h.ready,
      checkedAt: new Date().toISOString(),
    }),
  };
});

import {
  enqueueMissedSearchReindex,
  enqueueSearchReindexIfBehind,
  handleBulkIndex,
  handleFullReindex,
  handleSearchIndex,
  seedSearchMissTracking,
  SEARCH_INDEX_MISSED_SINGLETON,
  SEARCH_INDEX_VERSION_SINGLETON,
  BOOT_REINDEX_WINDOW_S,
} from "../search-worker.js";

beforeEach(() => {
  h.stamped = {};
  h.stampCalls = [];
  h.reindexResult = {};
  h.missed = {};
  h.marked = [];
  h.cleared = [];
  h.queued = [];
  h.ready = "ready";
  h.indexNowError = null;
  h.tracked = true;
  h.rejectedRecord = {};
  h.recorded = [];
  h.rejectionCleared = [];
});

describe("search index version at boot", () => {
  it("queues one reindex of the collections behind, under a singleton key", async () => {
    const send = vi.fn(async () => "job-1");
    const queued = await enqueueSearchReindexIfBehind({ send } as never);

    expect(queued).toEqual(["entities"]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      "search-reindex",
      { collections: ["entities"] },
      {
        singletonKey: SEARCH_INDEX_VERSION_SINGLETON,
        singletonSeconds: BOOT_REINDEX_WINDOW_S,
      }
    );
  });

  it("reports nothing queued when the window already holds the reindex (send answers null)", async () => {
    // A second booting process inside BOOT_REINDEX_WINDOW_S: pg-boss's
    // job_i4 refuses the insert and `send` answers null.
    const send = vi.fn(async () => null);
    expect(await enqueueSearchReindexIfBehind({ send } as never)).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("queues nothing when the pod is stamped at the current version", async () => {
    h.stamped = { entities: 2 };
    const send = vi.fn();
    expect(await enqueueSearchReindexIfBehind({ send } as never)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("a successful reindex stamps the collection; a failed one does not", async () => {
    h.reindexResult = { entities: { upserted: 3, deleted: 0 } };
    await handleFullReindex({ data: { collections: ["entities"] } } as never);
    expect(h.stampCalls).toEqual(["entities"]);

    h.stampCalls = [];
    h.reindexResult = {
      entities: { upserted: 0, deleted: 0, error: "Typesense down" },
    };
    await handleFullReindex({ data: { collections: ["entities"] } } as never);
    expect(h.stampCalls).toEqual([]);
  });

  it("never runs two full reindexes at once", async () => {
    const job = { data: { collections: ["entities"] } } as never;
    await Promise.all([handleFullReindex(job), handleFullReindex(job)]);
    expect(h.mostRunning).toBe(1);
  });

  it("an unversioned collection is never stamped", async () => {
    h.reindexResult = { views: { upserted: 1, deleted: 0 } };
    await handleFullReindex({ data: { collections: ["views"] } } as never);
    expect(h.stampCalls).toEqual([]);
  });
});

/**
 * Finding 31554d20: Typesense wedged 1-3 Dec 2026, the fallback queue lived
 * in memory and two restarts dropped 436 records' index writes. A miss is now
 * recorded durably and the catch-up reindexes it once search is ready.
 */
describe("missed search writes survive a restart", () => {
  const job = (collection: string) =>
    ({
      data: {
        collection,
        operation: "upsert",
        documentId: "doc-1",
        timestamp: 1,
      },
    }) as never;

  it("a failed index write is queued in memory AND marked durably", async () => {
    h.indexNowError = new Error("Request failed with HTTP code 503");
    await handleSearchIndex(job("messages"));
    expect(h.queued).toEqual(["doc-1"]);
    expect(h.marked).toEqual(["messages"]);
  });

  it("a write that reached the index marks nothing", async () => {
    await handleSearchIndex(job("messages"));
    expect(h.marked).toEqual([]);
  });

  it("the catch-up queues one reindex of the missed collections once search is ready", async () => {
    h.missed = { messages: "2026-12-01T13:33:48.000Z", views: "x" };
    const send = vi.fn(async () => "job-2");
    await handleBulkIndex({ send } as never);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      "search-reindex",
      { collections: ["messages", "views"] },
      expect.objectContaining({
        singletonKey: SEARCH_INDEX_MISSED_SINGLETON,
        singletonSeconds: expect.any(Number),
      })
    );
  });

  it("waits while search is not ready (a reindex against a wedged engine fails)", async () => {
    h.missed = { entities: "2026-12-01T13:00:06.000Z" };
    h.ready = "not_ready";
    const send = vi.fn(async () => "job-3");
    expect(await enqueueMissedSearchReindex({ send } as never)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("queues nothing when no write was missed", async () => {
    const send = vi.fn(async () => "job-4");
    expect(await enqueueMissedSearchReindex({ send } as never)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("a reindex clears the marks of the collections it covered, with its START time; not a failed one", async () => {
    h.reindexResult = {
      messages: { upserted: 3, deleted: 1 },
      entities: { upserted: 0, deleted: 0, error: "Typesense down" },
    };
    const before = Date.now();
    await handleFullReindex({
      data: { collections: ["messages", "entities"] },
    } as never);
    expect(h.cleared.map((c) => c.collection)).toEqual(["messages"]);
    const startedAt = h.cleared[0]!.startedAt.getTime();
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(startedAt).toBeLessThanOrEqual(Date.now());
  });

  it("a pod that never tracked misses marks every indexed collection once at boot", async () => {
    h.tracked = false;
    expect(await seedSearchMissTracking()).toEqual([
      "entities",
      "documents",
      "messages",
    ]);
    expect(h.marked).toEqual(["entities", "documents", "messages"]);
  });

  it("a pod that already tracks misses marks nothing at boot", async () => {
    expect(await seedSearchMissTracking()).toEqual([]);
    expect(h.marked).toEqual([]);
  });
});

/**
 * Finding 2d40acc3: the 3 Dec 2026 reindex imported 0 of 36 agents ("Field
 * `workspaceId` has been declared in the schema, but is not found in the
 * document.") and still read as a success; its miss mark would have re-run it
 * every 15 min forever. A refusal is now recorded (pod health reads it as
 * degraded), retried a capped number of times, then once per boot.
 */
describe("documents the search index refuses", () => {
  const refusal =
    "Field `workspaceId` has been declared in the schema, but is not found in the document.";

  it("a reindex with refused documents records them, and neither clears nor stamps the collection", async () => {
    h.reindexResult = {
      entities: {
        upserted: 0,
        deleted: 0,
        error: "36 docs failed to import",
        rejected: 36,
        rejection: refusal,
      },
    };
    await handleFullReindex({ data: { collections: ["entities"] } } as never);
    expect(h.recorded).toEqual([
      { collection: "entities", rejected: 36, error: refusal },
    ]);
    expect(h.cleared).toEqual([]);
    expect(h.stampCalls).toEqual([]);
    expect(h.rejectionCleared).toEqual([]);
  });

  it("a clean reindex clears the refusal record; an engine failure leaves it", async () => {
    h.reindexResult = {
      entities: { upserted: 36, deleted: 0 },
      views: { upserted: 0, deleted: 0, error: "Typesense down" },
    };
    await handleFullReindex({
      data: { collections: ["entities", "views"] },
    } as never);
    expect(h.rejectionCleared).toEqual(["entities"]);
    expect(h.recorded).toEqual([]);
  });

  it("the catch-up stops retrying a collection refused REJECTED_RETRY_CAP times, keeps the others", async () => {
    h.missed = {
      agents: "2026-12-03T15:17:00.000Z",
      views: "2026-12-03T15:17:00.000Z",
    };
    h.rejectedRecord = {
      agents: {
        at: "2026-12-03T15:17:00.000Z",
        rejected: 36,
        error: refusal,
        attempts: 3,
      },
    };
    const send = vi.fn(async () => "job-5");
    expect(await enqueueMissedSearchReindex({ send } as never)).toEqual([
      "views",
    ]);
    expect(send).toHaveBeenCalledWith(
      "search-reindex",
      { collections: ["views"] },
      expect.anything()
    );
  });

  it("a refused collection under the cap is still retried by the catch-up", async () => {
    h.missed = { agents: "2026-12-03T15:17:00.000Z" };
    h.rejectedRecord = {
      agents: {
        at: "2026-12-03T15:17:00.000Z",
        rejected: 36,
        error: refusal,
        attempts: 1,
      },
    };
    const send = vi.fn(async () => "job-6");
    expect(await enqueueMissedSearchReindex({ send } as never)).toEqual([
      "agents",
    ]);
  });

  it("each boot retries a refused collection once, even when its version is current", async () => {
    h.stamped = { entities: 2 };
    h.rejectedRecord = {
      agents: {
        at: "2026-12-03T15:17:00.000Z",
        rejected: 36,
        error: refusal,
        attempts: 7,
      },
    };
    const send = vi.fn(async () => "job-7");
    expect(await enqueueSearchReindexIfBehind({ send } as never)).toEqual([
      "agents",
    ]);
    expect(send).toHaveBeenCalledWith(
      "search-reindex",
      { collections: ["agents"] },
      {
        singletonKey: SEARCH_INDEX_VERSION_SINGLETON,
        singletonSeconds: BOOT_REINDEX_WINDOW_S,
      }
    );
  });
});
