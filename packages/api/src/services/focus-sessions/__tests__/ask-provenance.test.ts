/**
 * WHO asked — `askedBy` / `askCause` are SERVER-STAMPED by the door that hands
 * a slot to the person, carried while it is owed, dropped with the ownership,
 * and never authored by a client (founder, 2026-10-26:
 * "Never 'An agent'"). Pure: the stamp, the real mutation door, the merge.
 */
import { describe, it, expect } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import { stampAskProvenance } from "../slot-asked-event.js";
import { stampBlocked, stampUnblocked } from "../block-output.js";
import {
  applyOutputMutations,
  mergeExpectedOutputs,
  reconcileOwedSince,
} from "../update-session.js";

const AGENT = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

const agentSlot: ExpectedOutput = { kind: "doc", label: "Stripe key" };
const owedBy = (askedBy: string): ExpectedOutput => ({
  kind: "doc",
  label: "Stripe key",
  owner: "human",
  blockedReason: "credential",
  owedSince: "2026-10-20T00:00:00.000Z",
  ask: { mode: "confirm", prompt: "Use the live key?" },
  askedBy,
});

describe("stampAskProvenance — the one stamp", () => {
  it("stamps the acting agent on a slot this write newly handed over", () => {
    const after = stampBlocked([agentSlot], "Stripe key", "credential");
    const [s] = stampAskProvenance([agentSlot], after, { askedBy: AGENT });
    expect(s!.askedBy).toBe(AGENT);
  });

  it("a re-ask by ANOTHER agent keeps who handed it over; an unchanged owed slot keeps its asker", () => {
    const stored = owedBy(AGENT);
    const [kept] = stampAskProvenance([stored], [{ ...stored }], {
      askedBy: OTHER,
    });
    expect(kept!.askedBy).toBe(AGENT);
    // Rewording someone else's question does not make it yours: the asker
    // may withdraw its own question at once (`isOwnAsk`).
    const reasked = { ...stored, ask: { mode: "confirm" as const } };
    const [moved] = stampAskProvenance([stored], [reasked], { askedBy: OTHER });
    expect(moved!.askedBy).toBe(AGENT);
  });

  it("an agent re-posing keeps the pod's cause and never lowers a commitment", () => {
    const cause = { kind: "gate" as const };
    const raised = { ...owedBy(AGENT), askedBy: undefined, askCause: cause };
    const [s1] = stampAskProvenance(
      [raised],
      [{ ...raised, ask: { mode: "confirm" as const, prompt: "Go?" } }],
      { askedBy: AGENT }
    );
    expect(s1!.askCause).toEqual(cause);
    expect(s1!.askedBy).toBeUndefined();

    const commitment = {
      ...owedBy(AGENT),
      ask: {
        mode: "confirm" as const,
        prompt: "Deploy?",
        stakes: "commitment" as const,
      },
    };
    const [s2] = stampAskProvenance(
      [commitment],
      [
        {
          ...commitment,
          ask: { mode: "confirm" as const, prompt: "Deploy now?" },
        },
      ],
      { askedBy: AGENT }
    );
    expect(s2!.ask).toMatchObject({
      prompt: "Deploy now?",
      stakes: "commitment",
    });
    // Its own ROUTINE question it may reword freely, still its own.
    const [s3] = stampAskProvenance(
      [owedBy(AGENT)],
      [
        {
          ...owedBy(AGENT),
          ask: { mode: "confirm" as const, prompt: "Test key?" },
        },
      ],
      { askedBy: AGENT }
    );
    expect(s3!.askedBy).toBe(AGENT);
    expect((s3!.ask as { stakes?: string }).stakes).toBeUndefined();
  });

  it("a system producer re-posing names its new cause", () => {
    const old = { kind: "decision" as const, at: "2026-11-01" };
    const raised = { ...owedBy(AGENT), askedBy: undefined, askCause: old };
    const fresh = { kind: "decision" as const, at: "2026-12-01" };
    const [s] = stampAskProvenance(
      [raised],
      [{ ...raised, ask: { mode: "confirm" as const, prompt: "Accept?" } }],
      { askCause: fresh }
    );
    expect(s!.askCause).toEqual(fresh);
  });

  it("the person handing it to themselves names NOBODY (an old asker never rides)", () => {
    const stored = { ...owedBy(AGENT), owner: "agent" as const };
    const after = stampBlocked([stored], "Stripe key", "decision");
    const [s] = stampAskProvenance([stored], after, {});
    expect(s!.askedBy).toBeUndefined();
  });

  it("a system producer names its cause", () => {
    const after = stampBlocked([agentSlot], "Stripe key", "decision");
    const cause = {
      kind: "decision" as const,
      ref: { kind: "entity", id: "d" },
    };
    const [s] = stampAskProvenance([agentSlot], after, { askCause: cause });
    expect(s!.askCause).toEqual(cause);
    expect(s!.askedBy).toBeUndefined();
  });
});

describe("the doors stamp it (reachability, not shape)", () => {
  it("applyOutputMutations — an agent's addOutput owed from birth", () => {
    const { outputs } = applyOutputMutations(
      [],
      {
        addOutput: {
          kind: "doc",
          label: "Pick a tone",
          owner: "human",
          blockedReason: "decision",
          ask: { mode: "confirm" },
        },
      },
      { askedBy: AGENT }
    );
    expect(outputs[0]!.askedBy).toBe(AGENT);
  });

  it("applyOutputMutations — an agent's wholesale patch handing a slot over", () => {
    const { outputs } = applyOutputMutations(
      [agentSlot],
      {
        expectedOutputs: [
          { ...agentSlot, owner: "human", blockedReason: "credential" },
        ],
      },
      { keepUnlisted: true, askedBy: AGENT }
    );
    expect(outputs[0]!.askedBy).toBe(AGENT);
  });

  it("the person's own patch on an owed slot keeps the agent that asked it", () => {
    const stored = owedBy(AGENT);
    const { outputs } = applyOutputMutations([stored], {
      expectedOutputs: [{ kind: "doc", label: "Stripe key", owner: "human" }],
    });
    expect(outputs[0]!.askedBy).toBe(AGENT);
  });
});

describe("authority and lifetime", () => {
  it("a client cannot author or change it — refused like every receipt", () => {
    expect(() =>
      mergeExpectedOutputs(
        [owedBy(AGENT)],
        [{ ...owedBy(AGENT), askedBy: OTHER }]
      )
    ).toThrow(/server-stamped/i);
    // On a slot being born it is dropped, never believed.
    const [born] = mergeExpectedOutputs(
      [],
      [{ ...owedBy(OTHER), label: "Fresh" }]
    );
    expect(born!.askedBy).toBeUndefined();
  });

  it("it goes with the ownership: unblock, hand back, reconcile", () => {
    expect(
      stampUnblocked([owedBy(AGENT)], "Stripe key")[0]!.askedBy
    ).toBeUndefined();
    const withCause = {
      ...owedBy(AGENT),
      askCause: { kind: "run" as const },
    };
    const back = reconcileOwedSince({ ...withCause, owner: "agent" });
    expect(back.askedBy).toBeUndefined();
    expect(back.askCause).toBeUndefined();
  });
});
