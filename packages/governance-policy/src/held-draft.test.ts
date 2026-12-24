import { describe, it, expect } from "vitest";
import {
  GATE_WRITE_DOORS,
  HELD_DRAFT_EVENT_KEYS,
  PROPOSE_REASON,
  decideAgentPolicy,
  isHeldDraftWrite,
} from "./index.js";

/**
 * FB1020 B6 — an agent's direct playbook run "waits as a draft for you to
 * accept" (founder). The run door holds it on the person's draft session;
 * their accept starts it. Live (dogfood e3c39721 §5), the gate PROPOSED the
 * run first under default rules, so the draft was unreachable for an agent.
 *
 * The engine half pinned here:
 *  - `playbook.run` held as a draft: the plain default (rung 9) yields →
 *    execute (the door then holds it); not held → propose, as before;
 *  - the yield is a closed list: the flag on any other key changes nothing;
 *  - every floor and rule ABOVE rung 5 still proposes with its reason
 *    (rules out "a held draft skips governance");
 *  - rung 5 (`writesRequireProposal`, "this agent asks before every change")
 *    yields to the hold ONLY when the door holds the whole write
 *    (`heldBeforeAnyEffect`): the person's accept IS the ask (founder,
 *    4 Dec 2026, decision 70205778 "fix the engine order"). A one-shot run
 *    the door marks held but runs at once still proposes, and so does a
 *    SAFE run, which starts at once with no hold (founder decision
 *    6207d8da, 22 Dec 2026). Rung 7 tightens.
 */
const RUN = { subjectType: "playbook", action: "run" } as const;

describe("held draft — the default ask yields to the person's accept", () => {
  it("an agent's run held as a draft executes into the hold; not held, it proposes", () => {
    expect(decideAgentPolicy({ ...RUN, heldAsDraft: true })).toEqual({
      verdict: "execute",
    });
    expect(decideAgentPolicy({ ...RUN })).toEqual({ verdict: "propose" });
  });

  it("the list is closed: the flag on another write changes nothing", () => {
    expect(HELD_DRAFT_EVENT_KEYS).toEqual(["playbook.run"]);
    expect(isHeldDraftWrite("playbook.update")).toBe(false);
    for (const write of [
      { subjectType: "playbook", action: "update" },
      { subjectType: "project", action: "create" },
    ]) {
      expect(decideAgentPolicy({ ...write, heldAsDraft: true })).toEqual(
        decideAgentPolicy(write)
      );
    }
  });

  it("every floor and rule above rung 5 still proposes a held run", () => {
    const cases = [
      [{ governanceRuleVerdict: "propose" as const }, "GOVERNANCE_RULE"],
      [{ originTrust: "untrusted" as const }, "UNTRUSTED_ORIGIN"],
      [{ ceilingVerdict: "propose" as const }, "DAILY_WRITE_CEILING"],
      [{ forcePropose: true }, undefined],
    ] as const;
    for (const [extra, code] of cases) {
      // With and without the rung-5 flag: the yield never reaches above 5.
      for (const writesRequireProposal of [false, true]) {
        const decided = decideAgentPolicy({
          ...RUN,
          ...extra,
          writesRequireProposal,
          heldAsDraft: true,
          heldBeforeAnyEffect: true,
        });
        expect(decided.verdict, JSON.stringify(extra)).toBe("propose");
        if (code) {
          expect(
            decided.verdict === "propose" ? decided.reasonCode : undefined
          ).toBe(code);
        }
      }
      if (code) expect(PROPOSE_REASON).toHaveProperty(code);
    }
  });
});

// Derived from the engine's own lists, so a new held-draft key or gate door
// joins these checks by existing.
const split = (key: string) => {
  const dot = key.indexOf(".");
  return { subjectType: key.slice(0, dot), action: key.slice(dot + 1) };
};
const ALL_KEYS = Object.keys(GATE_WRITE_DOORS).map((d) => d.replace("/", "."));
/** What the run door sends for a run it holds whole. */
const HELD = { heldAsDraft: true, heldBeforeAnyEffect: true } as const;
const WRITES_REQUIRE_PROPOSAL = {
  verdict: "propose",
  reason: PROPOSE_REASON.WRITES_REQUIRE_PROPOSAL,
  reasonCode: "WRITES_REQUIRE_PROPOSAL",
} as const;

describe("held draft — rung 5 (writes need approval) yields to the hold", () => {
  it("each held-draft write: held whole → the draft, flag on or off; not held → rung 5", () => {
    expect(HELD_DRAFT_EVENT_KEYS.length).toBeGreaterThan(0);
    for (const key of HELD_DRAFT_EVENT_KEYS) {
      const write = split(key);
      for (const writesRequireProposal of [false, true]) {
        expect(
          decideAgentPolicy({ ...write, writesRequireProposal, ...HELD }),
          `${key} writesRequireProposal=${writesRequireProposal}`
        ).toEqual({ verdict: "execute" });
      }
      // Not held (an approved replay, a human-less path): rung 5 as before.
      expect(
        decideAgentPolicy({ ...write, writesRequireProposal: true })
      ).toEqual(WRITES_REQUIRE_PROPOSAL);
    }
  });

  it("marked held but not held whole (a one-shot run): rung 5 still proposes, rung 9 unchanged", () => {
    for (const key of HELD_DRAFT_EVENT_KEYS) {
      const write = split(key);
      expect(
        decideAgentPolicy({
          ...write,
          writesRequireProposal: true,
          heldAsDraft: true,
        })
      ).toEqual(WRITES_REQUIRE_PROPOSAL);
      // Without the flag the default yields as it did before rung 5 moved.
      expect(decideAgentPolicy({ ...write, heldAsDraft: true })).toEqual({
        verdict: "execute",
      });
      // Held whole without the draft mark is no hold at all.
      expect(
        decideAgentPolicy({
          ...write,
          writesRequireProposal: true,
          heldBeforeAnyEffect: true,
        })
      ).toEqual(WRITES_REQUIRE_PROPOSAL);
    }
  });

  it("a SAFE agent run (founder 6207d8da: starts at once, not held whole): the default executes it, and every ask above the default still asks", () => {
    // What the run door sends for a safe run: marked, never held whole.
    const SAFE = { ...RUN, heldAsDraft: true } as const;
    expect(decideAgentPolicy(SAFE)).toEqual({ verdict: "execute" });
    // "This agent asks before every change": the run is a proposal, never a
    // start nobody asked for.
    expect(decideAgentPolicy({ ...SAFE, writesRequireProposal: true })).toEqual(
      WRITES_REQUIRE_PROPOSAL
    );
    for (const extra of [
      { governanceRuleVerdict: "propose" as const },
      { originTrust: "untrusted" as const },
      { ceilingVerdict: "propose" as const },
      { forcePropose: true },
    ]) {
      expect(
        decideAgentPolicy({ ...SAFE, ...extra }).verdict,
        JSON.stringify(extra)
      ).toBe("propose");
    }
  });

  it("negative control: the hold on any other write leaves rung 5 proposing", () => {
    for (const write of [
      { subjectType: "entity", action: "create" },
      { subjectType: "project", action: "create" },
    ]) {
      expect(
        decideAgentPolicy({ ...write, writesRequireProposal: true, ...HELD })
      ).toEqual(WRITES_REQUIRE_PROPOSAL);
    }
  });

  it("rung 7 (channel) still tightens a held run under the flag", () => {
    const base = { ...RUN, writesRequireProposal: true, ...HELD };
    expect(
      decideAgentPolicy({
        ...base,
        channelCapabilities: {
          canDraft: true,
          canPropose: true,
          canAct: false,
        },
      })
    ).toMatchObject({ verdict: "propose", reasonCode: "CHANNEL_PROPOSE" });
    expect(
      decideAgentPolicy({
        ...base,
        channelCapabilities: {
          canDraft: true,
          canPropose: false,
          canAct: false,
        },
      }).verdict
    ).toBe("deny");
  });

  it("a computer whose writes need approval (host pass) lets a held run reach the draft too, and still asks for a one-shot", () => {
    const host = { ...RUN, writesRequireProposal: true, hostPass: true };
    expect(decideAgentPolicy({ ...host, ...HELD })).toEqual({
      verdict: "execute",
    });
    expect(decideAgentPolicy({ ...host, heldAsDraft: true })).toMatchObject({
      verdict: "propose",
    });
  });

  it("nothing else moves: across every gate door, the hold changes a verdict only on the held list, and only propose → execute", () => {
    expect(ALL_KEYS.length).toBeGreaterThan(0);
    expect(ALL_KEYS).toContain("playbook.run");
    let moved = 0;
    for (const key of ALL_KEYS) {
      for (const writesRequireProposal of [false, true]) {
        const write = { ...split(key), writesRequireProposal };
        const plain = decideAgentPolicy(write);
        const held = decideAgentPolicy({ ...write, ...HELD });
        if (!isHeldDraftWrite(key)) {
          expect(held, `${key} wrp=${writesRequireProposal}`).toEqual(plain);
          continue;
        }
        expect(plain.verdict).toBe("propose");
        expect(held).toEqual({ verdict: "execute" });
        moved += 1;
      }
    }
    expect(moved).toBe(HELD_DRAFT_EVENT_KEYS.length * 2);
  });
});
