/**
 * How an agent runs (the Agents list's three groups, founder 10–11 Dec 2026):
 * the one rule, and its words in English and French. Never "internal" or
 * "external" on screen.
 */
import { describe, expect, it } from "vitest";
import { AGENT_RUNS_ON, resolveAgentRunsOn } from "./runs-on.js";
import {
  AGENT_RUNS_ON_LABELS,
  resolveAgentRunsOnLabel,
} from "../vocabulary/index.js";

describe("resolveAgentRunsOn — the one rule", () => {
  it("the pod's own agent is Managed by Synap, even keyed or on a computer", () => {
    expect(resolveAgentRunsOn({ direction: "house", onComputer: false })).toBe(
      "managed"
    );
    expect(
      resolveAgentRunsOn({
        direction: "house",
        onComputer: true,
        wakeHow: "runner",
      })
    ).toBe("managed");
  });

  it("an agent on a computer runs On a computer", () => {
    expect(
      resolveAgentRunsOn({ direction: "external", onComputer: true })
    ).toBe("computer");
  });

  it("an installed template the pod starts through a runner, still on no computer, is On a computer", () => {
    expect(
      resolveAgentRunsOn({
        direction: "external",
        onComputer: false,
        wakeHow: "runner",
      })
    ).toBe("computer");
  });

  it("anything else connects by itself: no computer, no runner (an MCP client, a connector)", () => {
    expect(
      resolveAgentRunsOn({ direction: "external", onComputer: false })
    ).toBe("self");
    expect(
      resolveAgentRunsOn({
        direction: "external",
        onComputer: false,
        wakeHow: "binding",
      })
    ).toBe("self");
    expect(
      resolveAgentRunsOn({
        direction: "external",
        onComputer: false,
        wakeHow: null,
      })
    ).toBe("self");
  });
});

describe("how an agent runs, in words", () => {
  it.each([
    ["managed", "Managed by Synap", "Géré par Synap"],
    ["computer", "On a computer", "Sur un ordinateur"],
    ["self", "Connects by itself", "Se connecte seul"],
  ])("%s → %s / %s", (value, en, fr) => {
    expect(resolveAgentRunsOnLabel(value)).toBe(en);
    expect(resolveAgentRunsOnLabel(value, "fr")).toBe(fr);
  });

  it("covers exactly the declared values", () => {
    expect(Object.keys(AGENT_RUNS_ON_LABELS).sort()).toEqual(
      [...AGENT_RUNS_ON].sort()
    );
  });

  it("never says internal or external", () => {
    for (const v of AGENT_RUNS_ON)
      for (const locale of ["en", "fr"] as const)
        expect(resolveAgentRunsOnLabel(v, locale)).not.toMatch(
          /intern|extern/i
        );
  });

  it("an unknown value humanizes, nothing leaks", () => {
    expect(resolveAgentRunsOnLabel("in_orbit")).toBe("In orbit");
    expect(resolveAgentRunsOnLabel(null)).toBe("");
  });
});
