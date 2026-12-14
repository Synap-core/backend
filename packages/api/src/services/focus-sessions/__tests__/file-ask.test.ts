/**
 * The question door's step (`file-ask-list.ts`, plan b4e8769a §11.4 A3):
 * every slot-list writer files its questions through `fileAskList`, and the
 * envelope a question falls short of is SAID to the agent (`envelopeShortfalls`,
 * warning only until A10), never refused.
 *
 * Each rule pairs the row that passes with its one-fact-away twin. Negative
 * control: `envelopeShortfalls` returning [] (or `fileAskList` dropping the
 * provenance) turns the "short" and "stamped" rows red.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  checkBeforeFiling,
  envelopeAdvisedMessage,
  envelopeShortfalls,
  fileAskList,
  FILE_ASK_DOORS,
  notAskedBeforeFiling,
  notAskedMessage,
  type FileAskContext,
} from "../file-ask-list.js";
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

describe("fileAskList — the step every slot-list writer runs", () => {
  it("with provenance, stamps who asked exactly as the provenance stamp does", () => {
    const after = [BARE];
    const filed = fileAskList([AGENT_SLOT], after, {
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
    const filed = fileAskList([], [own], { door: "pod_care" });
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

describe("the checks before filing (A4): the pod already knew", () => {
  const D = "00000000-0000-4000-8000-0000000000d1";
  const E = "00000000-0000-4000-8000-0000000000e2";
  const ctx = (c: Partial<FileAskContext>): FileAskContext => ({
    now: NOW,
    ...c,
  });
  const param = {
    kind: "playbook_param",
    label: "Answer: Region",
    owner: "human",
    blockedReason: "decision",
    paramName: "region",
    ask: { mode: "choose", options: [{ label: "EU" }, { label: "US" }] },
  } as unknown as ExpectedOutput;
  const confirmOn = (id: string): ExpectedOutput =>
    ({
      ...BARE,
      label: "Adopt the plan?",
      ref: { kind: "entity", id },
    }) as ExpectedOutput;
  const formOn = (stakes?: "commitment"): ExpectedOutput =>
    ({
      kind: "decision",
      label: "Contact details",
      owner: "human",
      blockedReason: "decision",
      ref: { kind: "entity", id: E },
      ask: {
        mode: "form",
        ...(stakes ? { stakes } : {}),
        form: {
          fields: [
            { key: "email", label: "Email", type: "text" },
            { key: "phone", label: "Phone", type: "text" },
          ],
        },
      },
    }) as unknown as ExpectedOutput;

  it("1b: a param question whose value the session holds is answered, never asked", () => {
    const [out] = checkBeforeFiling(
      [],
      [param],
      ctx({ sessionParams: { region: "eu" } })
    );
    expect(out!.retiredReason).toBe("answered_elsewhere");
    expect(out!.resolvedBy).toMatchObject({ ref: "param:region", to: "given" });
    // CONTROL: no value held, the question is filed as asked.
    expect(
      checkBeforeFiling([], [param], ctx({ sessionParams: { region: "" } }))
    ).toEqual([param]);
  });

  it("1c: a confirm about a decided decision is answered; a proposed one is asked", () => {
    const [out] = checkBeforeFiling(
      [],
      [confirmOn(D)],
      ctx({ decisionStatuses: new Map([[D, "accepted"]]) })
    );
    expect(out!.retiredReason).toBe("answered_elsewhere");
    expect(out!.resolvedBy).toMatchObject({
      ref: `decision:${D}`,
      to: "accepted",
    });
    expect(
      checkBeforeFiling(
        [],
        [confirmOn(D)],
        ctx({ decisionStatuses: new Map([[D, "proposed"]]) })
      )
    ).toEqual([confirmOn(D)]);
  });

  it("2: a routine form drops the fields already set, and is answered when none is left", () => {
    const [partial] = checkBeforeFiling(
      [],
      [formOn()],
      ctx({ entityProperties: new Map([[E, { email: "a@b.c", phone: "" }]]) })
    );
    expect(partial!.retiredAt).toBeUndefined();
    expect(
      (
        partial!.ask as { form: { fields: Array<{ key: string }> } }
      ).form.fields.map((f) => f.key)
    ).toEqual(["phone"]);
    const [all] = checkBeforeFiling(
      [],
      [formOn()],
      ctx({
        entityProperties: new Map([[E, { email: "a@b.c", phone: "+33" }]]),
      })
    );
    expect(all!.retiredReason).toBe("answered_elsewhere");
    expect(all!.resolvedBy).toMatchObject({ ref: `entity:${E}`, to: "set" });
  });

  it("2: a commitment form is asked as is (never answered from the pod)", () => {
    const commitment = formOn("commitment");
    expect(
      checkBeforeFiling(
        [],
        [commitment],
        ctx({
          entityProperties: new Map([[E, { email: "a@b.c", phone: "+33" }]]),
        })
      )
    ).toEqual([commitment]);
  });

  it("only a question this write POSES is checked: a stored one is left alone", () => {
    expect(
      checkBeforeFiling(
        [param],
        [param],
        ctx({ sessionParams: { region: "eu" } })
      )
    ).toEqual([param]);
  });

  it("fileAskList runs the checks only with a context, and the door says each", () => {
    expect(fileAskList([], [param], { door: "follow_playbook" })).toEqual([
      param,
    ]);
    const after = fileAskList([], [param], {
      door: "follow_playbook",
      context: ctx({ sessionParams: { region: "eu" } }),
    });
    const notAsked = notAskedBeforeFiling([], after);
    expect(notAsked).toEqual([
      { label: "Answer: Region", from: "session_params", ref: "param:region" },
    ]);
    expect(notAskedMessage(notAsked[0]!)).toMatch(
      /"Answer: Region" was not asked: the session already has this value/
    );
  });
});
