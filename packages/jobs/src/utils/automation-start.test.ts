/**
 * THE ONE STARTER (reactions plan R2): a run's job carries its chain as THE
 * cause record; the executor reads it back (and, one release, the older
 * form); a `sub_automation` child nests under its own limit while its writes
 * still count toward the chain cap (decision f1834397).
 */
import { describe, expect, it } from "vitest";
import {
  causeOfAutomationChain,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import {
  MAX_AUTOMATION_CHAIN_DEPTH,
  MAX_AUTOMATION_NESTING,
} from "@synap-core/types/automations";
import {
  AUTOMATION_EXECUTE_QUEUE,
  nestedRunChain,
  nextRunCause,
  rideAlongOf,
  rootRunCause,
  runChainContextOf,
  startAutomationRun,
} from "./automation-start.js";
import { chainAllowsNextLink } from "./reactions.js";
import type { RunChainContext } from "../workers/automation-executor-types.js";

function fakeBoss() {
  const sent: Array<{ queue: string; data: any; options: unknown }> = [];
  return {
    sent,
    async send(queue: string, data: object, options?: unknown) {
      sent.push({ queue, data, options });
      return "job-1";
    },
  };
}

describe("the causes a run starts with", () => {
  it("a person's run, a tick or a released hold roots its own chain at depth 0", () => {
    expect(rootRunCause("run-1", "auto-a")).toEqual({
      by: "automation",
      automationId: "auto-a",
      transitionId: "run-1",
      chainId: "run-1",
      depth: 0,
      seenAutomationIds: ["auto-a"],
    } satisfies TransitionCause);
  });

  it("an event's run is one link deeper in the event's chain, its automation added to the cycle list", () => {
    const reaction: TransitionCause = {
      reactionId: "r",
      transitionId: "t-2",
      chainId: "t-1",
      depth: 2,
      seenAutomationIds: ["auto-a"],
    };
    expect(nextRunCause(reaction, "run-3", "auto-b")).toEqual({
      by: "automation",
      automationId: "auto-b",
      transitionId: "run-3",
      chainId: "t-1",
      depth: 3,
      seenAutomationIds: ["auto-a", "auto-b"],
    });
    // Nothing caused the event: the run is link 1 of its own chain.
    expect(nextRunCause(null, "run-1", "auto-a")).toMatchObject({
      chainId: "run-1",
      depth: 1,
      seenAutomationIds: ["auto-a"],
    });
  });
});

describe("startAutomationRun", () => {
  it("sends the cause and its ride-alongs, never the older wire form", async () => {
    const boss = fakeBoss();
    await startAutomationRun(
      boss,
      {
        runId: "run-1",
        automationId: "auto-a",
        workspaceId: "ws-1",
        cause: rootRunCause("run-1", "auto-a"),
        runContext: { triggerEventId: "ev-1" },
        producerAgentUserId: null,
      },
      { startAfter: new Date(0) }
    );
    expect(boss.sent).toHaveLength(1);
    const [{ queue, data, options }] = boss.sent;
    expect(queue).toBe(AUTOMATION_EXECUTE_QUEUE);
    expect(data).toEqual({
      runId: "run-1",
      automationId: "auto-a",
      workspaceId: "ws-1",
      cause: rootRunCause("run-1", "auto-a"),
      runContext: { triggerEventId: "ev-1" },
      producerAgentUserId: null,
    });
    expect(options).toEqual({ startAfter: new Date(0) });
  });

  it("refuses a cause that is not the run's own link, and sends nothing", async () => {
    const boss = fakeBoss();
    const start = {
      runId: "run-1",
      automationId: "auto-a",
      workspaceId: "ws-1",
    };
    await expect(
      startAutomationRun(boss, {
        ...start,
        cause: rootRunCause("run-OTHER", "auto-a"),
      })
    ).rejects.toThrow(/own link/);
    await expect(
      startAutomationRun(boss, {
        ...start,
        cause: {
          reactionId: "r",
          transitionId: "run-1",
          chainId: "c",
          depth: 1,
        },
      })
    ).rejects.toThrow(/own link/);
    expect(boss.sent).toEqual([]);
  });
});

describe("runChainContextOf: what the executor reads off a job", () => {
  it("a job the starter sent: its chain under the run's names, with its ride-alongs", async () => {
    const boss = fakeBoss();
    const parent: TransitionCause = {
      reactionId: "r",
      transitionId: "t-1",
      chainId: "t-0",
      depth: 1,
      seenAutomationIds: ["auto-x"],
    };
    await startAutomationRun(boss, {
      runId: "run-2",
      automationId: "auto-b",
      workspaceId: "ws-1",
      cause: nextRunCause(parent, "run-2", "auto-b"),
      runContext: { triggerEventId: "ev-1", requestedByAgentUserId: "ag-1" },
    });
    expect(runChainContextOf(boss.sent[0]!.data)).toEqual({
      automationRunId: "run-2",
      automationId: "auto-b",
      chainDepth: 2,
      rootRunId: "t-0",
      chainAutomationIds: ["auto-x", "auto-b"],
      triggerEventId: "ev-1",
      requestedByAgentUserId: "ag-1",
    });
  });

  it("a job queued before R2 (the older automationContext) reads as it did", () => {
    const legacy: RunChainContext = {
      automationRunId: "run-1",
      automationId: "auto-a",
      chainDepth: 2,
      rootRunId: "run-0",
      chainAutomationIds: ["auto-z", "auto-a"],
      focusSessionId: "s-1",
    };
    expect(
      runChainContextOf({
        runId: "run-1",
        automationId: "auto-a",
        workspaceId: "ws-1",
        automationContext: legacy,
      })
    ).toEqual(legacy);
  });

  it("a job with neither roots its own chain", () => {
    expect(
      runChainContextOf({
        runId: "run-1",
        automationId: "auto-a",
        workspaceId: "ws-1",
      })
    ).toMatchObject({ chainDepth: 0, rootRunId: "run-1" });
  });

  it("the delay resume round-trips: the chain a run re-enqueues is the chain it had", async () => {
    const ctx: RunChainContext = {
      automationRunId: "run-1",
      automationId: "auto-a",
      chainDepth: 2,
      rootRunId: "run-0",
      chainAutomationIds: ["auto-z", "auto-a"],
      focusSessionId: "s-1",
      focusSessionOwned: true,
      // The principal never rides: the executor resolves it again.
      actorAgentUserId: "ag-9",
    };
    const boss = fakeBoss();
    await startAutomationRun(boss, {
      runId: "run-1",
      automationId: "auto-a",
      workspaceId: "ws-1",
      cause: causeOfAutomationChain(ctx),
      runContext: rideAlongOf(ctx),
    });
    const { actorAgentUserId: _principal, ...chain } = ctx;
    expect(runChainContextOf(boss.sent[0]!.data)).toEqual(chain);
  });
});

describe("nestedRunChain: nesting is its own limit, the chain cap still counts", () => {
  const parentAt = (chainDepth: number): RunChainContext => ({
    automationRunId: "run-p",
    automationId: "auto-parent",
    chainDepth,
    rootRunId: "run-root",
    chainAutomationIds: ["auto-root"],
  });

  it("the nesting cap is 5, a constant of its own, looser than the chain cap", () => {
    expect(MAX_AUTOMATION_NESTING).toBe(5);
    expect(MAX_AUTOMATION_NESTING).toBeGreaterThan(MAX_AUTOMATION_CHAIN_DEPTH);
  });

  it("a child is one link deeper in the same chain, its parent in the cycle list", () => {
    expect(
      nestedRunChain(parentAt(1), { runId: "run-c", automationId: "auto-c" })
    ).toEqual({
      ok: true,
      chain: {
        automationRunId: "run-c",
        automationId: "auto-c",
        chainDepth: 2,
        rootRunId: "run-root",
        chainAutomationIds: ["auto-root", "auto-parent"],
      },
    });
  });

  it(`nests up to ${MAX_AUTOMATION_NESTING} deep, and refuses past it`, () => {
    const child = { runId: "run-c", automationId: "auto-c" };
    expect(nestedRunChain(parentAt(MAX_AUTOMATION_NESTING - 1), child).ok).toBe(
      true
    );
    expect(nestedRunChain(parentAt(MAX_AUTOMATION_NESTING), child)).toEqual({
      ok: false,
      reason: `Maximum automation nesting (${MAX_AUTOMATION_NESTING}) exceeded`,
    });
  });

  it("refuses a child the chain already ran", () => {
    expect(
      nestedRunChain(parentAt(1), { runId: "run-c", automationId: "auto-root" })
    ).toMatchObject({ ok: false, reason: /Circular/ });
  });

  it("a nested child's writes count toward the chain cap: past it, they start nothing", () => {
    // A parent at the chain cap may still nest (nesting is looser), but the
    // child's writes carry its chain, one deeper, and no reaction or
    // automation takes a link past the cap.
    const nested = nestedRunChain(parentAt(MAX_AUTOMATION_CHAIN_DEPTH - 1), {
      runId: "run-c",
      automationId: "auto-c",
    });
    expect(nested.ok).toBe(true);
    if (!nested.ok) return;
    const writeCause = causeOfAutomationChain(nested.chain);
    expect(writeCause.depth).toBe(MAX_AUTOMATION_CHAIN_DEPTH);
    expect(chainAllowsNextLink(writeCause)).toBe(false);
    // One level shallower, its writes may still start one more link.
    const shallow = nestedRunChain(parentAt(MAX_AUTOMATION_CHAIN_DEPTH - 2), {
      runId: "run-c",
      automationId: "auto-c",
    });
    expect(
      shallow.ok && chainAllowsNextLink(causeOfAutomationChain(shallow.chain))
    ).toBe(true);
  });
});
