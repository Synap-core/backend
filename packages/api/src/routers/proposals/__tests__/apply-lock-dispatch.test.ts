/**
 * An item-pack approval runs under the proposal's shared apply lock
 * (`dispatchProposalApproval` + `ProposalExecutor.holdsItemDecisions`), on the
 * dispositions the row holds once the lock is ours.
 *
 * Call order and lock key are proven with a SPY on the lock (`item-pack.js` is
 * faked): the real lock is a Postgres advisory lock and PGlite has one
 * connection, so a second session blocking on it cannot be shown here (the
 * lock's own behaviour is in `item-pack.pglite.test.ts`; the blocking is
 * NEEDS-DOGFOOD against a real Postgres).
 *
 * Rows:
 *  - a flagged executor runs INSIDE the lock, keyed by its proposal, and the
 *    lock is released after it (also when it throws);
 *  - it sees the row's dispositions as they are then (a leave-out that landed
 *    after the proposal was loaded counts), the rest of `data` untouched;
 *  - the pod's own retry (it carries a claim) runs only while its claim still
 *    holds, asked inside the lock; a person's approval carries none;
 *  - an unflagged executor takes no lock.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  events: [] as string[],
  current: undefined as unknown,
  claimHolds: true,
}));

vi.mock("../../../services/proposals/item-pack.js", () => ({
  withProposalApplyLock: async (id: string, fn: (tx: unknown) => unknown) => {
    h.events.push(`lock:${id}`);
    try {
      return await fn("tx");
    } finally {
      h.events.push(`unlock:${id}`);
    }
  },
  readCurrentDispositions: async (id: string, tx: unknown) => {
    h.events.push(`read:${id}:${String(tx)}`);
    return h.current;
  },
  stillClaimedByThePod: async (id: string, claimed: string, tx: unknown) => {
    h.events.push(`claim:${id}:${claimed}:${String(tx)}`);
    return h.claimHolds;
  },
}));

import {
  dispatchProposalApproval,
  proposalExecRegistry,
  type ProposalExecutor,
  type ProposalExecutorArgs,
} from "../execution-registry.js";

const ID = "proposal-1";
const argsFor = (data: unknown): ProposalExecutorArgs =>
  ({
    proposal: { id: ID, targetType: "t", proposalType: "pack", data },
    payload: null,
    userId: "u",
    input: { proposalId: ID },
    ctx: {},
    deps: {},
  }) as never;

const register = (executor: Partial<ProposalExecutor>) =>
  proposalExecRegistry.register({
    key: "t/pack",
    execute: async () => ({ success: true }),
    ...executor,
  } as never);

const noFailure = async () => undefined;

beforeEach(() => {
  h.events = [];
  h.current = undefined;
  h.claimHolds = true;
  proposalExecRegistry._reset();
});

describe("dispatchProposalApproval: item-pack executors", () => {
  it("runs the executor inside the proposal's lock, after the fresh read, and unlocks after", async () => {
    register({
      holdsItemDecisions: true,
      execute: async () => {
        h.events.push("execute");
        return { success: true };
      },
    });
    await dispatchProposalApproval(argsFor({ items: [] }), noFailure);
    expect(h.events).toEqual([
      `lock:${ID}`,
      `read:${ID}:tx`,
      "execute",
      `unlock:${ID}`,
    ]);
  });

  it("unlocks when the executor throws", async () => {
    register({
      holdsItemDecisions: true,
      execute: async () => {
        throw new Error("boom");
      },
    });
    await expect(
      dispatchProposalApproval(argsFor({}), noFailure)
    ).rejects.toBeTruthy();
    expect(h.events).toEqual([`lock:${ID}`, `read:${ID}:tx`, `unlock:${ID}`]);
  });

  it("hands the executor the row's dispositions as they are now, the rest of data as loaded", async () => {
    h.current = { "shape:b": { status: "reject" } };
    let seen: unknown;
    register({
      holdsItemDecisions: true,
      execute: async (args) => {
        seen = (args.proposal as { data: unknown }).data;
        return { success: true };
      },
    });
    await dispatchProposalApproval(
      argsFor({ items: [{ ref: "a" }], dispositions: {} }),
      noFailure
    );
    expect(seen).toEqual({
      items: [{ ref: "a" }],
      dispositions: { "shape:b": { status: "reject" } },
    });
  });

  it.each([true, false])(
    "the pod's own retry asks, inside the lock, whether its claim still holds (%s)",
    async (holds) => {
      h.claimHolds = holds;
      register({
        holdsItemDecisions: true,
        execute: async () => {
          h.events.push("execute");
          return { success: true };
        },
      });
      const failed = vi.fn(noFailure);
      const run = dispatchProposalApproval(
        argsFor({ autoApply: { claimed: "e1" } }),
        failed
      );
      if (holds) await run;
      else await expect(run).rejects.toBeTruthy();
      expect(h.events).toEqual([
        `lock:${ID}`,
        `read:${ID}:tx`,
        `claim:${ID}:e1:tx`,
        ...(holds ? ["execute"] : []),
        `unlock:${ID}`,
      ]);
      // Undone meanwhile: the row keeps what the person left on it.
      expect(failed).not.toHaveBeenCalled();
    }
  );

  it("an executor that does not hold item decisions takes no lock", async () => {
    register({
      execute: async () => {
        h.events.push("execute");
        return { success: true };
      },
    });
    await dispatchProposalApproval(argsFor({}), noFailure);
    expect(h.events).toEqual(["execute"]);
  });
});
