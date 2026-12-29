/**
 * WHERE a fact comes from (`resolveFanOutOrigin`): `"sync"` must reach the
 * delivery, or the matcher can never skip a bulk sync write. Two ways in:
 *   1. the caller says so (`origin`);
 *   2. DERIVED from the proposal that authorized the write: approving a
 *      connection's import names it, and it carries `data.connectionSync`. This
 *      is how the approval path gets the origin without knowing about sync.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  lookups: [] as Array<{ proposalId: string; on: unknown }>,
  syncProposals: new Set<string>(),
  failNext: 0,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  isConnectionSyncProposal: async (proposalId: string, on?: unknown) => {
    h.lookups.push({ proposalId, on });
    if (h.failNext > 0) {
      h.failNext -= 1;
      throw new Error("db blip");
    }
    return h.syncProposals.has(proposalId);
  },
}));

import {
  __resetSyncProposalMemo,
  resolveFanOutOrigin,
} from "./fan-out-origin.js";

const SYNC_PROP = "11111111-1111-4111-8111-111111111111";
const PLAIN_PROP = "22222222-2222-4222-8222-222222222222";
const resolve = (proposalId?: string, origin?: "sync", on?: unknown) =>
  resolveFanOutOrigin(
    { subjectType: "entity", proposalId, origin },
    on as never
  );

beforeEach(() => {
  h.lookups.length = 0;
  h.syncProposals = new Set([SYNC_PROP]);
  h.failNext = 0;
  __resetSyncProposalMemo();
});

describe("resolveFanOutOrigin", () => {
  it("takes the caller's word, with no lookup", async () => {
    expect(await resolve(PLAIN_PROP, "sync")).toBe("sync");
    expect(await resolve()).toBeUndefined();
    expect(h.lookups).toEqual([]);
  });

  it("derives sync from a connection-sync proposal, and nothing from another", async () => {
    expect(await resolve(SYNC_PROP)).toBe("sync");
    expect(await resolve(PLAIN_PROP)).toBeUndefined();
  });

  it("approving a 200-record import reads the proposal ONCE", async () => {
    const origins = await Promise.all(
      Array.from({ length: 200 }, () => resolve(SYNC_PROP))
    );
    expect(new Set(origins)).toEqual(new Set(["sync"]));
    expect(h.lookups).toHaveLength(1);
  });

  it("reads on the caller's transaction when it is given one", async () => {
    const tx = { select: () => undefined };
    await resolve(SYNC_PROP, undefined, tx);
    expect(h.lookups).toEqual([{ proposalId: SYNC_PROP, on: tx }]);
  });

  it("a transient failure is retried once; a lasting one gives no origin, never a throw", async () => {
    h.failNext = 1;
    expect(await resolve(SYNC_PROP)).toBe("sync");
    expect(h.lookups).toHaveLength(2);

    __resetSyncProposalMemo();
    h.failNext = 2;
    expect(await resolve(SYNC_PROP)).toBeUndefined();
    // Not remembered: the next write asks again.
    expect(await resolve(SYNC_PROP)).toBe("sync");
  });
});
