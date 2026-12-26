/**
 * A param slot retires when its value arrives (decision a93a7086 Q4, finding
 * 08c8dd19) — the pure rule every door shares (`retireSuppliedParamSlots`).
 * The doors themselves are driven on PGlite: the follow in
 * `follow-playbook.pglite.test.ts`, the answer in `ask-converge-w5`, the
 * goal's params in `track-stages`.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput, PlaybookParam } from "@synap/playbooks";
import { AskSchema } from "@synap-core/types/ask";
import {
  missingParamsRefusal,
  missingRecordRefusal,
  paramOwedSlots,
  paramValueFromAnswer,
  retireSuppliedParamSlots,
  suppliedParamNames,
} from "./param-slots.js";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const AUDIENCE = {
  name: "audience",
  label: "Audience",
  type: "text",
  required: true,
} as const;
const BUDGET = {
  name: "budget",
  label: "Budget",
  type: "number",
  required: true,
} as const;
const owed = (...params: PlaybookParam[]) =>
  paramOwedSlots(params, "Billing launch", "2026-12-01T00:00:00.000Z");
const [audience, budget] = [AUDIENCE, BUDGET].map((p) => owed(p)[0]) as [
  ExpectedOutput,
  ExpectedOutput,
];

describe("retireSuppliedParamSlots", () => {
  it("retires the owed slot whose param now has a value, and only that one", () => {
    const next = retireSuppliedParamSlots(
      [audience, budget],
      ["audience"],
      NOW
    );
    expect(next).not.toBeNull();
    expect(next![0]).toMatchObject({
      paramName: "audience",
      retiredAt: NOW.toISOString(),
      retiredReason: "param_supplied",
    });
    expect(next![1]).toBe(budget);
  });

  it("never touches an answered, done, already retired or non-param slot", () => {
    const answered = {
      ...audience,
      answer: { text: "founders", answeredAt: "x", answeredBy: "u" },
    } as ExpectedOutput;
    const done = { ...audience, status: "done" } as ExpectedOutput;
    const retired = {
      ...audience,
      retiredAt: "2026-12-02T00:00:00.000Z",
      retiredReason: "withdrawn",
    } as ExpectedOutput;
    const handedBack = { ...audience, owner: "agent" } as ExpectedOutput;
    const plain = {
      kind: "decision",
      label: "Answer: Audience",
      owner: "human",
      paramName: "audience",
    } as ExpectedOutput;
    expect(
      retireSuppliedParamSlots(
        [answered, done, retired, handedBack, plain],
        ["audience"],
        NOW
      )
    ).toBeNull();
  });

  it("returns null when no name is supplied", () => {
    expect(retireSuppliedParamSlots([audience], [], NOW)).toBeNull();
  });
});

// Plan aad5dabc S7: a playbook asks for its inputs once, pre-filled.
describe("one question per playbook", () => {
  const TONE = { name: "tone", label: "Tone", type: "text" } as const;
  const form = () =>
    paramOwedSlots(
      [AUDIENCE, BUDGET],
      "Billing launch",
      "2026-12-01T00:00:00.000Z",
      undefined,
      [{ param: TONE, value: "warm" }]
    );
  const fieldsOf = (slot: ExpectedOutput) =>
    slot.ask?.mode === "form" ? slot.ask.form.fields : [];

  it("several missing params are one form, the inferred one pre-filled", () => {
    const slots = form();
    expect(slots).toHaveLength(1);
    expect(slots[0]!.label).toBe("Inputs for Billing launch");
    // Through the ONE schema every stored ask is read by: nothing is stripped.
    const parsed = AskSchema.parse(slots[0]!.ask);
    expect(parsed.mode === "form" && parsed.form.fields).toEqual([
      { key: "audience", label: "Audience", type: "text", required: true },
      { key: "budget", label: "Budget", type: "number", required: true },
      {
        key: "tone",
        label: "Tone",
        type: "text",
        required: false,
        initial: "warm",
      },
    ]);
  });

  it("nothing missing asks nothing, whatever was inferred", () => {
    expect(
      paramOwedSlots([], "P", "2026-12-01T00:00:00.000Z", undefined, [
        { param: TONE, value: "warm" },
      ])
    ).toEqual([]);
  });

  it("a credential is never a form field: it keeps its own slot", () => {
    const slots = owed(AUDIENCE, BUDGET, {
      name: "api_token",
      type: "text",
      required: true,
    });
    expect(slots.map((s) => s.paramName)).toEqual(["audience", "api_token"]);
    expect(fieldsOf(slots[0]!).map((f) => f.key)).toEqual([
      "audience",
      "budget",
    ]);
    expect(slots[1]!.ask).toBeUndefined();
  });

  it("a value given elsewhere leaves the form; the last one retires it", () => {
    const [slot] = form();
    const once = retireSuppliedParamSlots([slot!], ["audience"], NOW)!;
    expect(once[0]!.retiredAt).toBeUndefined();
    expect(once[0]!.paramName).toBe("budget");
    expect(fieldsOf(once[0]!).map((f) => f.key)).toEqual(["budget", "tone"]);
    // The pre-filled value is not a question: supplying it changes nothing.
    expect(retireSuppliedParamSlots(once, ["tone"], NOW)).toBeNull();
    expect(retireSuppliedParamSlots(once, ["budget"], NOW)![0]).toMatchObject({
      retiredReason: "param_supplied",
    });
  });

  it("the answer gives each param, typed; an untouched pre-fill writes nothing", () => {
    const [slot] = form();
    const answer = (values: Record<string, unknown>) =>
      paramValueFromAnswer(slot!, { type: "form", values }, "words");
    expect(
      answer({ audience: "founders", budget: "12", tone: "warm" })
    ).toEqual({
      status: "value",
      values: { audience: "founders", budget: 12 },
    });
    expect(
      answer({ audience: "founders", budget: 12, tone: "dry" })
    ).toMatchObject({ values: { tone: "dry" } });
    expect(answer({ audience: "founders" }).status).toBe("invalid");
    expect(answer({ audience: "founders", budget: "lots" }).status).toBe(
      "invalid"
    );
    expect(
      paramValueFromAnswer(slot!, { type: "text" }, "founders").status
    ).toBe("none");
  });
});

describe("suppliedParamNames", () => {
  it("counts a value, never an empty string, null or undefined", () => {
    expect(
      suppliedParamNames({
        audience: "founders",
        budget: 0,
        dryRun: false,
        blank: "  ",
        none: null,
        gone: undefined,
      })
    ).toEqual(["audience", "budget", "dryRun"]);
    expect(suppliedParamNames(undefined)).toEqual([]);
    expect(suppliedParamNames(["audience"])).toEqual([]);
  });
});

describe("missingRecordRefusal", () => {
  it("names the record by its label and the way to come by one", () => {
    expect(
      missingRecordRefusal(
        {
          kind: "brand-voice-guide",
          role: false,
          label: "Brand voice guide",
        },
        [],
        "Write the brand voice"
      )
    ).toBe(
      '"Write the brand voice" works on one Brand voice guide, and none was named. Nothing was started. Use one that fits from elsewhere in the pod, else make it from what the person told you (synap_create_entity, profileSlug "brand-voice-guide"); then start with its id as subjectEntityId.'
    );
  });
  it("in a goal, one from elsewhere is filed into its project too; without a goal nothing is said of it", () => {
    const words = (inGoal: boolean) =>
      missingRecordRefusal(
        {
          kind: "deliverable",
          role: false,
          label: "Deliverable",
          projectId: "p-1",
          inGoal,
        },
        [],
        "Deliver a deliverable"
      );
    expect(words(true)).toContain(
      "Use one that fits from elsewhere in the pod, filed into this project too (synap_file_into_project, projectId p-1), else make it"
    );
    expect(words(false)).not.toContain("synap_file_into_project");
  });
  it("a role is given to a record, and what else is needed is said", () => {
    const words = missingRecordRefusal(
      { kind: "lead", role: true, label: "Lead", projectId: "p-1" },
      [{ name: "tone", type: "text", required: true }],
      "Qualify a lead"
    );
    expect(words).toContain(
      'give it the role "lead" (synap_create_entity, projectId p-1, then synap_attach_facet)'
    );
    expect(words).toContain('It also needs "tone" (text), in params.');
  });
});

describe("missingParamsRefusal", () => {
  const missing = [{ name: "audience", type: "text" as const, required: true }];
  it("a start says nothing was started (E3, unchanged)", () => {
    expect(missingParamsRefusal(missing, "Billing launch")).toBe(
      '"Billing launch" needs "audience" (text). Nothing was started: pass it in params and start again.'
    );
  });
  it("a follow says nothing was changed and how to follow again (Q4)", () => {
    expect(missingParamsRefusal(missing, "Billing launch", "follow")).toBe(
      '"Billing launch" needs "audience" (text). Nothing was changed: pass it in params with followPlaybookId and follow again.'
    );
  });
});
