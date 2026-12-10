/**
 * ONE CHAIN ACROSS BOTH ENGINES (reactions plan R2). A loop that runs through
 * automations AND reactions stops at the one cap, `MAX_AUTOMATION_CHAIN_DEPTH`.
 *
 * The walk below hands each hop to the code that makes it in production, in
 * order, with nothing hand-built between:
 *   matcher      `decideDispatch` (automations) → `nextRunCause` →
 *                `startAutomationRun` (the job)
 *   executor     `runChainContextOf` (the job read back) →
 *                `causeOfAutomationChain` (what `moveStatusFromAutomation`
 *                stamps on the move's `cause`)
 *   reactions    `decideDispatch` (rules) → the decided write's cause (what
 *                the effect's door stamps on its move)
 *   fan-out      `chainCauseOf` (what the dispatcher and the side-effect
 *                reactor hand the matcher).
 * The seams themselves are pinned where they live: the move's stored cause
 * (`facet-update-status-move.pglite.test.ts`), the fan-out
 * (`lifecycle-transition.test.ts`, `side-effects.one-chain.test.ts`), the
 * matcher reading it (`automation-trigger-matcher.chain-floor.test.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  causeOfAutomationChain,
  chainCauseOf,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";
import {
  decideDispatch,
  type PlannedWrite,
  type ReactionDeclaration,
} from "./reactions.js";
import {
  nextRunCause,
  runChainContextOf,
  startAutomationRun,
} from "./automation-start.js";

/** A rule that reacts to every thing's move, chaining like a roll-up. */
const B: ReactionDeclaration = {
  id: "rule-b",
  title: "B",
  when: { subjectType: "entity" },
  via: {
    link: "relation",
    relation: "part_of",
    parent: "target",
    relationDefId: "rd",
    sourceProfileId: "p1",
    targetProfileId: "p2",
  },
  do: { effect: "roll_up" },
  order: 1,
  chains: true,
  source: "declared",
  enabled: true,
};

const write = (n: number): PlannedWrite => ({
  target: { subjectType: "entity", subjectId: `thing-${n}` },
  to: `s${n}`,
  toCategory: "active",
  expectedFrom: null,
  ownerUserId: "u1",
  detail: {},
  say: { name: `Thing ${n}`, applied: "moved" },
});

type Hop =
  | { engine: "automation"; id: string; depth: number }
  | { engine: "reaction"; id: string; depth: number }
  | { engine: "stop"; at: "matcher" | "reactions"; code: string };

/**
 * Walk a chain: every move fires rule B, and every move B makes may start the
 * next automation of `automations` (each matches every event). Returns the
 * hops in order, ending with where and why the chain stopped.
 */
async function walk(input: {
  start: "a person's move fires an automation" | "a person's move fires B";
  automations: string[];
}): Promise<Hop[]> {
  const hops: Hop[] = [];
  let n = 0;
  const sent: any[] = [];
  const boss = {
    async send(_q: string, data: object) {
      sent.push(data);
    },
  };

  /** The matcher: one event (its cause) → at most one run. */
  async function matcher(
    eventCause: TransitionCause | null
  ): Promise<TransitionCause | null> {
    const { runs, skippedRuns } = decideDispatch({
      cause: eventCause,
      automations: input.automations.map((id) => ({ id, match: () => true })),
    });
    if (runs.length === 0) {
      hops.push({
        engine: "stop",
        at: "matcher",
        code: skippedRuns.map((s) => s.code).join(","),
      });
      return null;
    }
    const { id } = runs[0]!.candidate;
    const runId = `run-${++n}`;
    await startAutomationRun(boss, {
      runId,
      automationId: id,
      workspaceId: "ws",
      cause: nextRunCause(eventCause, runId, id),
    });
    // The executor reads its job back; the run's status move carries this.
    const ctx = runChainContextOf(sent.at(-1));
    const moveCause = causeOfAutomationChain(ctx);
    hops.push({ engine: "automation", id, depth: moveCause.depth });
    return moveCause;
  }

  /** The reactions worker: one move (its cause) → B's move, or a stop. */
  function reactions(source: {
    transitionId: string;
    cause: TransitionCause | null;
  }): TransitionCause | null {
    const { decided, skipped } = decideDispatch({
      cause: source.cause,
      reactions: {
        source: {
          transitionId: source.transitionId,
          cause: source.cause ?? undefined,
        },
        planned: [{ reaction: B, writes: [write(++n)] }],
        causedBy: null,
      },
    }).reactions;
    if (decided.length === 0) {
      hops.push({
        engine: "stop",
        at: "reactions",
        code: skipped.map((s) => s.code).join(","),
      });
      return null;
    }
    hops.push({ engine: "reaction", id: B.id, depth: decided[0]!.cause.depth });
    return decided[0]!.cause;
  }

  // A person's move: nothing caused it.
  let cause: TransitionCause | null = null;
  let next: "matcher" | "reactions" =
    input.start === "a person's move fires B" ? "reactions" : "matcher";
  for (let guard = 0; guard < 20; guard++) {
    if (next === "matcher") {
      cause = await matcher(cause);
      if (!cause) return hops;
      next = "reactions";
    } else {
      const made = reactions({ transitionId: `t-${++n}`, cause });
      if (!made) return hops;
      // The fan-out hands the matcher the move's own cause.
      cause = chainCauseOf({ cause: made });
      next = "matcher";
    }
  }
  throw new Error("the chain never stopped");
}

describe("one chain across automations and reactions (R2)", () => {
  it(`ping-pong A automation → B reaction → A automation: A never runs twice in one chain`, async () => {
    expect(
      await walk({
        start: "a person's move fires an automation",
        automations: ["A"],
      })
    ).toEqual([
      { engine: "automation", id: "A", depth: 1 },
      { engine: "reaction", id: "rule-b", depth: 2 },
      // The reaction's move carries the chain's cycle list across: A is in it.
      { engine: "stop", at: "matcher", code: "cycle" },
    ]);
  });

  it(`a loop through two automations and a reaction stops at the cap (${MAX_AUTOMATION_CHAIN_DEPTH}), at the reactions engine`, async () => {
    expect(
      await walk({
        start: "a person's move fires an automation",
        automations: ["A1", "A2"],
      })
    ).toEqual([
      { engine: "automation", id: "A1", depth: 1 },
      { engine: "reaction", id: "rule-b", depth: 2 },
      { engine: "automation", id: "A2", depth: 3 },
      { engine: "stop", at: "reactions", code: "chain_depth" },
    ]);
  });

  it(`a loop that starts with a reaction stops at the cap (${MAX_AUTOMATION_CHAIN_DEPTH}), at the matcher`, async () => {
    expect(
      await walk({
        start: "a person's move fires B",
        automations: ["A1", "A2"],
      })
    ).toEqual([
      { engine: "reaction", id: "rule-b", depth: 1 },
      { engine: "automation", id: "A1", depth: 2 },
      { engine: "reaction", id: "rule-b", depth: 3 },
      { engine: "stop", at: "matcher", code: "chain_depth,chain_depth" },
    ]);
  });

  it("one depth constant governs both engines: no hop of any walk passes it", async () => {
    for (const start of [
      "a person's move fires an automation",
      "a person's move fires B",
    ] as const) {
      const hops = await walk({ start, automations: ["A1", "A2", "A3", "A4"] });
      const depths = hops.flatMap((h) => ("depth" in h ? [h.depth] : []));
      expect(Math.max(...depths)).toBe(MAX_AUTOMATION_CHAIN_DEPTH);
      expect(hops.at(-1)).toMatchObject({
        engine: "stop",
        code: /chain_depth/,
      });
    }
  });
});
