/**
 * The reading of an agent's ask to add a duty (`agentDuty/create`): the duty
 * itself, from the stored payload; nothing guessed when it is missing.
 */
import { describe, expect, it } from "vitest";
import { dutyRequestView } from "./duty.js";
import { readProposal, readingKindOf } from "./index.js";

const DUTY = {
  slug: "support-desk",
  label: "Support desk",
  sentence: "Answers customer questions from your inbox.",
  skills: ["system/synap/asks"],
  writeMode: "ask-first",
  worker: false,
};

describe("an agent's ask to add a duty", () => {
  it("is read as the duty: name, sentence, skills, write mode, worker", () => {
    expect(dutyRequestView({ changeType: "create", duty: DUTY })).toEqual({
      label: "Support desk",
      sentence: "Answers customer questions from your inbox.",
      skills: ["system/synap/asks"],
      writeMode: "ask-first",
      worker: false,
    });
    // The pod's rebuilt request nests the payload under `data`.
    expect(dutyRequestView({ data: { duty: DUTY } })?.label).toBe(
      "Support desk"
    );
  });

  it("is generic when the payload carries no duty", () => {
    expect(dutyRequestView({})).toBeNull();
    expect(dutyRequestView({ duty: { label: "No sentence" } })).toBeNull();
    expect(
      readProposal({
        targetType: "agentDuty",
        proposalType: "create",
        data: {},
      }).body
    ).toEqual({ kind: "generic" });
  });

  it("is registered for agentDuty/create and drawn from the row", () => {
    expect(
      readingKindOf({ targetType: "agentDuty", proposalType: "create" })
    ).toBe("duty");
    const reading = readProposal({
      targetType: "agentDuty",
      proposalType: "create",
      data: { changeType: "create", duty: DUTY },
    });
    expect(reading.key).toBe("agentDuty/create");
    expect(reading.body).toMatchObject({
      kind: "duty",
      duty: { label: "Support desk", writeMode: "ask-first" },
    });
  });
});
