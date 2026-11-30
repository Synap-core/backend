/**
 * An agent's ask to add a duty is drawn as the duty it creates (the shared
 * reading's `duty` body), never as its raw payload.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dutyRequestRecord } from "./duty-request-model";

describe("an agent's ask to add a duty", () => {
  it("is the duty: its name, what it does, its skills, write mode and worker flag", () => {
    const r = dutyRequestRecord({
      label: "Support desk",
      sentence: "Answers customer questions from your inbox.",
      skills: ["system/synap/asks"],
      writeMode: "ask-first",
      worker: false,
    });
    expect(r).toMatchObject({ title: "Support desk", op: "create" });
    expect(r.fields.map((f) => [f.label, f.after])).toEqual([
      [
        "What it does",
        {
          kind: "text",
          text: "Answers customer questions from your inbox.",
          long: false,
        },
      ],
      ["Skills it loads", { kind: "tags", items: ["system/synap/asks"] }],
      [
        "How its changes land, suggested at approval",
        expect.objectContaining({ kind: "text" }),
      ],
      ["Runs as a worker", { kind: "text", text: "No", long: false }],
    ]);
  });

  it("a duty that suggests nothing says so, and one with no skills shows none", () => {
    const r = dutyRequestRecord({
      label: "Planner",
      sentence: "Plans the week.",
      skills: [],
      writeMode: null,
      worker: true,
    });
    expect(r.fields.map((f) => f.key)).toEqual([
      "sentence",
      "writeMode",
      "worker",
    ]);
    expect(r.fields[1]!.after).toMatchObject({
      text: "As the person approves it",
    });
  });

  it("the decision card draws it from the reading's body", () => {
    const card = readFileSync(
      join(__dirname, "ProposalReviewCard.tsx"),
      "utf8"
    );
    expect(card).toMatch(/reading\.body\.kind === "duty"/);
    expect(card).toMatch(/dutyRequestRecord\(dutyAsk\)/);
  });
});
