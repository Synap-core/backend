/**
 * Agent wake words (the roster's `wake`, plan v2 §3). Each row is pinned, the
 * maps cover exactly the declared values, and an unknown token never leaks.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_WAKE_HOWS,
  AGENT_WAKE_REFUSALS,
  AGENT_WAKE_STATES,
} from "../agents/wake.js";
import {
  AGENT_WAKE_HOW_LABELS,
  AGENT_WAKE_REFUSAL_FIXES,
  AGENT_WAKE_REFUSAL_LABELS,
  AGENT_WAKE_STATE_LABELS,
  resolveAgentWakeHowLabel,
  resolveAgentWakeRefusalFix,
  resolveAgentWakeRefusalLabel,
  resolveAgentWakeStateLabel,
} from "./index.js";

describe("agent wake state words", () => {
  it.each([
    ["awake", "Ready"],
    ["can_wake", "Can start"],
    ["cant_wake", "Can’t start"],
  ])("%s → %s", (state, words) => {
    expect(resolveAgentWakeStateLabel(state)).toBe(words);
  });

  it.each([
    ["awake", "Prêt"],
    ["can_wake", "Peut démarrer"],
    ["cant_wake", "Ne peut pas démarrer"],
  ])("%s → %s in French", (state, words) => {
    expect(resolveAgentWakeStateLabel(state, "fr")).toBe(words);
  });

  it("covers exactly the declared states", () => {
    expect(Object.keys(AGENT_WAKE_STATE_LABELS).sort()).toEqual(
      [...AGENT_WAKE_STATES].sort()
    );
  });
});

describe("agent wake path words", () => {
  it.each([
    ["built_in", "Runs in Synap"],
    ["binding", "Started by its connector"],
    ["runner", "Started on its computer"],
  ])("%s → %s", (how, words) => {
    expect(resolveAgentWakeHowLabel(how)).toBe(words);
  });

  it("covers exactly the declared paths", () => {
    expect(Object.keys(AGENT_WAKE_HOW_LABELS).sort()).toEqual(
      [...AGENT_WAKE_HOWS].sort()
    );
  });
});

describe("agent wake refusal words", () => {
  it.each([
    ["paused", "Paused"],
    ["binding_broken", "Connector broken"],
    ["no_template", "No agent template"],
    ["no_template_wake", "Starts only by hand"],
    ["no_computer", "No computer"],
    ["no_waker", "Nothing can start it yet"],
    ["computer_offline", "Computer offline"],
    ["cli_outdated", "Synap out of date"],
    ["wakes_off", "Starting agents is off"],
  ])("%s → %s", (why, words) => {
    expect(resolveAgentWakeRefusalLabel(why)).toBe(words);
  });

  it("covers exactly the declared reasons", () => {
    expect(Object.keys(AGENT_WAKE_REFUSAL_LABELS).sort()).toEqual(
      [...AGENT_WAKE_REFUSALS].sort()
    );
  });
});

describe("agent wake refusal fixes", () => {
  it("every declared reason has exactly one fix, and only those", () => {
    expect(Object.keys(AGENT_WAKE_REFUSAL_FIXES).sort()).toEqual(
      [...AGENT_WAKE_REFUSALS].sort()
    );
  });

  it.each([
    ["no_template", /Marketplace's Agents tab/],
    ["no_computer", /Move it onto the computer/],
    ["no_waker", /Set that computer up to start its agents/],
    ["computer_offline", /Turn it on/],
    ["cli_outdated", /Update Synap on that computer/],
    ["paused", /Resume it/],
  ])("%s says what to do", (why, words) => {
    expect(resolveAgentWakeRefusalFix(why)).toMatch(words);
  });

  it("an unknown or absent reason gets no fix, never a guess", () => {
    expect(resolveAgentWakeRefusalFix("out_of_coffee")).toBeNull();
    expect(resolveAgentWakeRefusalFix(null)).toBeNull();
  });
});

// Founder decision e324f1be: an agent STARTS. No sleep metaphor and no
// machinery ("waker", "réveil", "protocol") in any word a person reads.
describe("no machinery in the wake words, in any language", () => {
  const MACHINERY = /wak|woken|réveil|protocol|protocole|host job/i;
  it.each(["en", "fr"] as const)("%s", (locale) => {
    const words = [
      ...AGENT_WAKE_STATES.map((s) => resolveAgentWakeStateLabel(s, locale)),
      ...AGENT_WAKE_REFUSALS.map((w) =>
        resolveAgentWakeRefusalLabel(w, locale)
      ),
      ...AGENT_WAKE_REFUSALS.map((w) => resolveAgentWakeRefusalFix(w, locale)),
    ];
    for (const w of words) expect(w).not.toMatch(MACHINERY);
  });
});

describe("unknown or absent tokens", () => {
  it("humanize, never leak the raw token; absent is empty", () => {
    expect(resolveAgentWakeStateLabel("half_awake")).toBe("Half awake");
    expect(resolveAgentWakeHowLabel("carrier_pigeon")).toBe("Carrier pigeon");
    expect(resolveAgentWakeRefusalLabel("out_of_coffee")).toBe("Out of coffee");
    expect(resolveAgentWakeStateLabel(null)).toBe("");
    expect(resolveAgentWakeHowLabel(undefined)).toBe("");
    expect(resolveAgentWakeRefusalLabel("")).toBe("");
  });
});

// Rules out: a wake refusal read in English on a French surface (pod admin's
// "Who runs it"), and a French row missing for a reason.
describe("agent wake refusal words, in French", () => {
  it("the label and the fix come from the catalog", () => {
    expect(resolveAgentWakeRefusalLabel("computer_offline", "fr")).toBe(
      "Ordinateur hors ligne"
    );
    expect(resolveAgentWakeRefusalFix("paused", "fr")).toBe(
      "Il est en pause. Reprenez-le pour qu’il accepte de nouveau du travail."
    );
  });

  it("every reason has its French label and fix", () => {
    for (const why of AGENT_WAKE_REFUSALS) {
      expect(resolveAgentWakeRefusalLabel(why, "fr")).not.toBe(
        AGENT_WAKE_REFUSAL_LABELS[why]
      );
      expect(resolveAgentWakeRefusalFix(why, "fr")).not.toBe(
        AGENT_WAKE_REFUSAL_FIXES[why]
      );
    }
  });

  it("English is unchanged, an unknown reason still humanizes", () => {
    expect(resolveAgentWakeRefusalLabel("paused", "en")).toBe("Paused");
    expect(resolveAgentWakeRefusalLabel("some_new_reason", "fr")).toBe(
      "Some new reason"
    );
    expect(resolveAgentWakeRefusalFix("some_new_reason", "fr")).toBeNull();
  });
});
