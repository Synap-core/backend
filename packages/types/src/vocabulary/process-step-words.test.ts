/**
 * A process step's runner mark and a process's "What agents load" heading read
 * their words from the vocabulary door, so no surface hand-writes "You" /
 * "An agent" or calls an instruction skill a "Tool" (Process wave plan
 * 0adf8352, W2). A step's GATE words are `trackStepGateLabel`
 * (`@synap-core/types/units`), not this door. The runner set is DERIVED from
 * the leaf (`PROCESS_STEP_RUNNER_KINDS`).
 */
import { describe, expect, it } from "vitest";
import { PROCESS_STEP_RUNNER_KINDS } from "../processes/steps.js";
import { trackStepGateLabel } from "../units/track-step.js";
import {
  STEP_FIELD_LABELS,
  STEP_RUNNER_KIND_LABELS,
  humanizeToken,
  resolveStepFieldLabel,
  resolveFormerObjectNouns,
  resolveObjectNoun,
  resolveStepRunnerLabel,
  resolveToolKindLabel,
  resolveToolKindPlural,
} from "./index.js";
import { vocabularyFr } from "./catalog.fr.js";

describe("step runner words", () => {
  it("every runner kind has its own words, in English and French", () => {
    const labels = PROCESS_STEP_RUNNER_KINDS.map((k) =>
      resolveStepRunnerLabel(k)
    );
    expect(labels).toEqual(
      PROCESS_STEP_RUNNER_KINDS.map((k) => STEP_RUNNER_KIND_LABELS[k])
    );
    expect(new Set(labels).size).toBe(PROCESS_STEP_RUNNER_KINDS.length);
    for (const kind of PROCESS_STEP_RUNNER_KINDS) {
      const fr = resolveStepRunnerLabel(kind, { locale: "fr" });
      expect(fr, kind).toBe(vocabularyFr[`stepRunner.${kind}`]);
      expect(fr, kind).not.toBe(STEP_RUNNER_KIND_LABELS[kind]);
    }
  });

  it("names each kind; no kind is empty, an unknown kind humanizes", () => {
    expect(resolveStepRunnerLabel("person")).toBe("You");
    expect(resolveStepRunnerLabel("ai")).toBe("An agent");
    expect(resolveStepRunnerLabel("automatic")).toBe("Runs by itself");
    expect(resolveStepRunnerLabel(null)).toBe("");
    // The runner mark never repeats the gate's words beside it.
    expect(resolveStepRunnerLabel("person")).not.toBe(
      trackStepGateLabel("human")
    );
    expect(resolveStepRunnerLabel("machine_step")).toBe("Machine step");
  });
});

describe("step field words (the step panel's labels)", () => {
  it("names the approved labels, each field its own words", () => {
    expect(resolveStepFieldLabel("name")).toBe("Name");
    expect(resolveStepFieldLabel("name", { locale: "fr" })).toBe("Nom");
    expect(resolveStepFieldLabel("goal")).toBe("Instruction");
    expect(resolveStepFieldLabel("runner")).toBe("Worked by");
    expect(resolveStepFieldLabel("tools")).toBe("Uses");
    expect(resolveStepFieldLabel("expectedOutputs")).toBe("Makes");
    expect(resolveStepFieldLabel("expression")).toBe("Looks at");
    expect(resolveStepFieldLabel("cases")).toBe("Branches");
    const fields = Object.keys(STEP_FIELD_LABELS);
    expect(new Set(fields.map((f) => resolveStepFieldLabel(f))).size).toBe(
      fields.length
    );
  });

  it("names what an automation step does (its flow node's fields)", () => {
    expect(resolveStepFieldLabel("outputType")).toBe("Does");
    expect(resolveStepFieldLabel("properties")).toBe("Sets");
    expect(resolveStepFieldLabel("checks")).toBe("Requires");
    expect(resolveStepFieldLabel("ifFalse")).toBe("Otherwise");
    expect(resolveStepFieldLabel("ifFalse", { locale: "fr" })).toBe("Sinon");
    // Never the stored key, humanized ("If true", "Output type").
    for (const field of [
      "outputType",
      "ifTrue",
      "inputMapping",
      "playbookId",
    ]) {
      expect(resolveStepFieldLabel(field), field).not.toBe(
        humanizeToken(field)
      );
    }
  });

  it("every field has French words; an unknown field humanizes, none is empty", () => {
    for (const field of Object.keys(STEP_FIELD_LABELS)) {
      const fr = resolveStepFieldLabel(field, { locale: "fr" });
      expect(fr, field).toBe(
        vocabularyFr[`stepField.${field}` as keyof typeof vocabularyFr]
      );
      expect(fr, field).toBeTruthy();
    }
    // No "differs from English" check: "Branches" is spelled the same in both.
    expect(resolveStepFieldLabel("goal", { locale: "fr" })).toBe("Consigne");
    expect(resolveStepFieldLabel("retry_policy")).toBe("Retry policy");
    expect(resolveStepFieldLabel(null)).toBe("");
  });
});

describe("the instruction-skill noun", () => {
  it("a process's instruction skills are Skills, never the umbrella Tool", () => {
    expect(resolveToolKindLabel("skill")).toBe("Skill");
    expect(resolveToolKindPlural("skill")).toBe("Skills");
    expect(resolveToolKindPlural("skill")).not.toBe(
      resolveObjectNoun("skill") + "s"
    );
    expect(resolveToolKindPlural("capability")).toBe("Capabilities");
    expect(resolveToolKindPlural("tool")).toBe("Integrations");
    expect(resolveToolKindPlural("mcp_server")).toBe("Mcp server");
    expect(resolveToolKindPlural(null)).toBe("");
  });
});

describe("a renamed kind's former words", () => {
  it("a playbook was a Template (and a Process): recognisable, never its current word", () => {
    const former = resolveFormerObjectNouns("playbook");
    expect(former).toEqual(expect.arrayContaining(["Template", "Process"]));
    expect(former).not.toContain(resolveObjectNoun("playbook"));
    // A session was a Job (founder G1), until 23 Dec 2026.
    expect(resolveFormerObjectNouns("session")).toEqual(["Job", "Jobs"]);
    expect(resolveFormerObjectNouns("task")).toEqual([]);
    expect(resolveFormerObjectNouns(null)).toEqual([]);
  });
});
