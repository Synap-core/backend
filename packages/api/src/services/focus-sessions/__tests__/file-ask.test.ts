/**
 * The question door's step (`file-ask-slots.ts`, plan b4e8769a §11.4 A3):
 * every slot-list writer files its questions through `fileAskSlots`, and the
 * envelope a question falls short of is SAID to the agent (`envelopeShortfalls`,
 * warning only until A10), never refused.
 *
 * Each rule pairs the row that passes with its one-fact-away twin. Negative
 * control: `envelopeShortfalls` returning [] (or `fileAskSlots` dropping the
 * provenance) turns the "short" and "stamped" rows red.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  envelopeAdvisedMessage,
  envelopeShortfalls,
  fileAskSlots,
  FILE_ASK_DOORS,
} from "../file-ask-slots.js";
import { stampAskProvenance } from "../slot-asked-event.js";
import { applyOutputMutations } from "../update-session.js";

const NOW = new Date("2026-12-14T09:00:00.000Z");
const AGENT = "00000000-0000-4000-8000-0000000000a1";
const ENTITY = "00000000-0000-4000-8000-0000000000e1";

const AGENT_SLOT: ExpectedOutput = { kind: "decision", label: "Region" };

/** A question with nothing but its mode: short of every envelope field. */
const BARE: ExpectedOutput = {
  kind: "decision",
  label: "Region",
  owner: "human",
  blockedReason: "decision",
  ask: { mode: "confirm" },
};

/** The same question, a full envelope. */
const FULL: ExpectedOutput = {
  ...BARE,
  why: "Two regions fit the latency budget and only you know the contract.",
  unblocks: "The EU launch deploy",
  ask: {
    mode: "confirm",
    prompt: "Launch in eu-west first?",
    yes: { recommended: true },
    stakes: "routine",
    lookedAt: [{ kind: "entity", id: ENTITY }],
  },
} as ExpectedOutput;

describe("fileAskSlots — the step every slot-list writer runs", () => {
  it("with provenance, stamps who asked exactly as the provenance stamp does", () => {
    const after = [BARE];
    const filed = fileAskSlots([AGENT_SLOT], after, {
      door: "output_mutations",
      provenance: { askedBy: AGENT },
    });
    expect(filed).toEqual(
      stampAskProvenance([AGENT_SLOT], after, { askedBy: AGENT })
    );
    expect(filed[0]!.askedBy).toBe(AGENT);
  });

  it("without provenance, keeps the producer's list as built (its own cause stays)", () => {
    const own: ExpectedOutput = {
      ...BARE,
      askCause: { kind: "external_approval", ref: { kind: "run", id: "r1" } },
    } as ExpectedOutput;
    const filed = fileAskSlots([], [own], { door: "pod_care" });
    expect(filed).toEqual([own]);
    expect(filed[0]!.askCause).toEqual(own.askCause);
  });

  it("the update door's mutations file through it (askedBy on the new question)", () => {
    const { outputs } = applyOutputMutations(
      [AGENT_SLOT],
      { addOutput: { ...BARE, label: "Budget" } },
      { askedBy: AGENT }
    );
    const budget = outputs.find((o) => o.label === "Budget");
    expect(budget?.askedBy).toBe(AGENT);
  });

  it("declares each producer's door once", () => {
    expect(new Set(FILE_ASK_DOORS).size).toBe(FILE_ASK_DOORS.length);
    expect(FILE_ASK_DOORS).toContain("block");
    expect(FILE_ASK_DOORS).toContain("decision_reactor");
  });
});

describe("envelopeShortfalls — what a full question carries, said not refused", () => {
  it("a newly posed bare question is short of why, recommendation, lookedAt, stakes", () => {
    const short = envelopeShortfalls([AGENT_SLOT], [BARE], NOW);
    expect(short).toHaveLength(1);
    expect(short[0]!.label).toBe("Region");
    expect(short[0]!.codes).toEqual(
      expect.arrayContaining([
        "why_required",
        "recommended_required",
        "looked_at_required",
        "stakes_required",
      ])
    );
    // `unblocks` is advised by its own rule (decision E), never twice.
    expect(short[0]!.codes).not.toContain("unblocks_required");
  });

  it("a full envelope is not short", () => {
    expect(envelopeShortfalls([AGENT_SLOT], [FULL], NOW)).toEqual([]);
  });

  it("a question already owed, asked again unchanged, is not posed again", () => {
    expect(envelopeShortfalls([BARE], [BARE], NOW)).toEqual([]);
  });

  it("a slot that stays the agent's is no question", () => {
    expect(envelopeShortfalls([], [AGENT_SLOT], NOW)).toEqual([]);
  });

  it("a question born retired (already resolved) is never posed", () => {
    const retired = {
      ...BARE,
      retiredAt: NOW.toISOString(),
      retiredReason: "resolved",
    } as ExpectedOutput;
    expect(envelopeShortfalls([AGENT_SLOT], [retired], NOW)).toEqual([]);
  });

  it("only unblocks missing: nothing more to say here", () => {
    const { unblocks: _u, ...noUnblocks } = FULL;
    expect(
      envelopeShortfalls([AGENT_SLOT], [noUnblocks as ExpectedOutput], NOW)
    ).toEqual([]);
  });

  it("the advice names the question, its codes and each fix, and says it landed", () => {
    const [line] = envelopeAdvisedMessage([
      { label: "Region", codes: ["looked_at_required", "stakes_required"] },
    ]);
    expect(line).toContain('"Region" was filed');
    expect(line).toContain("looked_at_required, stakes_required");
    expect(line).toContain("ask.lookedAt");
    expect(line).toContain("ask.stakes");
    expect(line).not.toMatch(/NOTHING WAS/);
  });
});
