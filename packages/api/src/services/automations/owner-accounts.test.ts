/**
 * `flowUsesOwnerAccountsWith`: which flows work with their owner's accounts,
 * so only the owner starts them by hand (`assertMayStartAutomation`).
 *
 * Each row is one a looser rule would get wrong: a connection read through a
 * skill, a built-in verb `flowReach` reads as reaching nothing, a step type
 * the rule has not judged, a reader behind `web.read`. The pod-only rows pin
 * that a shared button stays shared. The steps' skills come from a stub
 * lookup, the same shape `readFlowStepSkillLookup` returns; the reach is read
 * by the real `flowReach`. Not covered here: the external-channel count (it
 * reads the channels table) and the door itself (the pglite test of
 * `automations.trigger`).
 */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

import {
  flowReach,
  type SkillReachRow,
  type StepSkillLookup,
} from "../proposals/part-reach.js";
import { flowUsesOwnerAccountsWith } from "./outward-flow.js";

const SKILLS: Record<string, SkillReachRow> = {
  "gmail.send": {
    name: "gmail.send",
    kind: "declarative",
    providerSpec: { tool: "google-mail" },
  },
  "ai.generate": { name: "ai.generate", kind: "builtin" },
  "entity.create": { name: "entity.create", kind: "builtin" },
  "connector.health_check": { name: "connector.health_check", kind: "builtin" },
  "computer.run_recipe": { name: "computer.run_recipe", kind: "builtin" },
  "web.read": { name: "web.read", kind: "builtin" },
};

const lookup: StepSkillLookup = {
  byVerb: (verb) => SKILLS[verb],
  byId: () => undefined,
};

function flowOf(...steps: Array<Record<string, unknown>>) {
  return {
    nodes: [
      { id: "t", type: "trigger", data: { triggerType: "manual" } },
      ...steps.map((s, i) => ({ id: `s${i}`, ...s })),
    ],
    edges: [],
  };
}

function uses(flow: unknown): boolean {
  const outward = {
    outward: false,
    reach: flowReach(flow, lookup),
    externalMessages: 0,
  };
  return flowUsesOwnerAccountsWith(flow, lookup, outward).uses;
}

const step = (verbId: string, inputMapping: Record<string, unknown> = {}) => ({
  type: "capability",
  data: { verbId, inputMapping },
});

describe("a flow that works with its owner's accounts", () => {
  it.each([
    ["a skill sending through a connection", flowOf(step("gmail.send"))],
    [
      "a built-in that probes the owner's connections",
      flowOf(step("connector.health_check")),
    ],
    [
      "a built-in that runs on the owner's computer",
      flowOf(step("computer.run_recipe")),
    ],
    [
      "web.read through a reader",
      flowOf(step("web.read", { url: "https://x.test", reader: "jina" })),
    ],
    ["a verb no skill answers", flowOf(step("nobody.answers"))],
    ["a playbook step", flowOf({ type: "playbook_run", data: {} })],
    ["sandboxed code", flowOf({ type: "compute", data: {} })],
    ["another automation", flowOf({ type: "sub_automation", data: {} })],
    ["a step type nobody judged", flowOf({ type: "teleport", data: {} })],
    [
      "a webhook signed with a saved key",
      flowOf({
        type: "output",
        data: {
          outputType: "webhook",
          config: {
            url: "https://hooks.x.test/in",
            headers: {
              Authorization: "vault://0b6c5f3e-1d2a-4c3b-9e8f-7a6b5c4d3e2f",
            },
          },
        },
      }),
    ],
    ["nodes that are not a list", { nodes: { a: 1 } }],
  ])("%s", (_label, flow) => {
    expect(uses(flow)).toBe(true);
  });
});

describe("a flow that stays a shared button", () => {
  it.each([
    [
      "the pod's AI, then a record",
      flowOf(step("ai.generate"), step("entity.create")),
    ],
    [
      "web.read of a public page",
      flowOf(step("web.read", { url: "https://x.test" })),
    ],
    [
      "reads, a decision and a pod write",
      flowOf(
        { type: "query", data: {} },
        { type: "condition", data: {} },
        { type: "output", data: { outputType: "entity_update", config: {} } }
      ),
    ],
    [
      "a webhook to a written-out address, unsigned",
      flowOf({
        type: "output",
        data: {
          outputType: "webhook",
          config: { url: "https://hooks.x.test/in" },
        },
      }),
    ],
  ])("%s", (_label, flow) => {
    expect(uses(flow)).toBe(false);
  });
});
