/**
 * `flowUsesOwnerAccountsWith`: which flows work with their owner's accounts
 * or lens, so only the owner starts them by hand (`assertMayStartAutomation`).
 *
 * Each row is one a looser rule would get wrong: a connection read through a
 * skill, a built-in verb `flowReach` reads as reaching nothing, a read in the
 * owner's lens, the pod's AI fed by such a read, a step type the rule has not
 * judged. The pod-only rows pin that a shared button of plain pod writes
 * stays shared. Every key of `BUILTIN_VERBS` must be classified (pod-only or
 * the owner's), so a new built-in fails here until somebody decides. The
 * steps' skills come from a stub lookup, the same shape
 * `readFlowStepSkillLookup` returns; the reach is read by the real
 * `flowReach`. Not covered here: the external-channel count (it reads the
 * channels table) and the door itself (the pglite test of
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
import {
  flowUsesOwnerAccountsWith,
  OWNER_SCOPED_BUILTINS,
  POD_ONLY_BUILTINS,
} from "./outward-flow.js";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";

const SKILLS: Record<string, SkillReachRow> = {
  "gmail.send": {
    name: "gmail.send",
    kind: "declarative",
    providerSpec: { tool: "google-mail" },
  },
  "ai.generate": { name: "ai.generate", kind: "builtin" },
  "entity.create": { name: "entity.create", kind: "builtin" },
  "entity_facet.attach": { name: "entity_facet.attach", kind: "builtin" },
  "entity.query": { name: "entity.query", kind: "builtin" },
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
    [
      "web.read of a public page",
      flowOf(step("web.read", { url: "https://x.test" })),
    ],
    ["a records read in the owner's lens", flowOf(step("entity.query"))],
    ["a query step", flowOf({ type: "query", data: {} })],
    [
      "the pod's AI fed by a records read",
      flowOf(step("entity.query"), step("ai.generate")),
    ],
    ["a conversations read", flowOf({ type: "messages_query", data: {} })],
    ["a record read", flowOf({ type: "entity_read", data: {} })],
    ["a playbook step", flowOf({ type: "playbook_run", data: {} })],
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
      "a record, then a role on it",
      flowOf(step("entity.create"), step("entity_facet.attach")),
    ],
    [
      "the pod's AI on the run's own input, then a record",
      flowOf(step("ai.generate"), step("entity.create")),
    ],
    [
      "arithmetic on the run's input",
      flowOf({ type: "compute", data: { operation: "now" } }),
    ],
    [
      "a decision and a pod write",
      flowOf(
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

describe("every built-in verb is classified", () => {
  it("each key of BUILTIN_VERBS is pod-only or the owner's, never both", () => {
    const keys = Object.keys(BUILTIN_VERBS);
    // Non-vacuity: the registry is read, and holds the verbs named here.
    expect(keys.length).toBeGreaterThan(50);
    expect(keys).toContain("entity.create");
    expect(keys).toContain("messaging.send");
    const unclassified = keys.filter(
      (k) => !POD_ONLY_BUILTINS.has(k) && !OWNER_SCOPED_BUILTINS.has(k)
    );
    expect(unclassified).toEqual([]);
    expect(
      [...POD_ONLY_BUILTINS].filter((k) => OWNER_SCOPED_BUILTINS.has(k))
    ).toEqual([]);
    // A name in either list that is no longer a built-in is stale.
    const stale = [...POD_ONLY_BUILTINS, ...OWNER_SCOPED_BUILTINS].filter(
      (k) => !keys.includes(k)
    );
    expect(stale).toEqual([]);
  });
});
