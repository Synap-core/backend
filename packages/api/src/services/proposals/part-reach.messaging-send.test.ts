/**
 * A `messaging.send` step reaches the messaging tool it writes through
 * (finding a959d0a3): the review's reach reader read every built-in other than
 * `http.get_json` / `web.read` as "nothing outside your pod", so an AI's
 * automation sending a message looked like it stayed inside. Pure: the
 * reader and a fixed skill lookup.
 */
import { describe, expect, it } from "vitest";
import {
  builtinStepReach,
  flowReach,
  type StepSkillLookup,
} from "./part-reach.js";

const SEND = { name: "messaging.send", kind: "builtin" };
const lookup: StepSkillLookup = {
  byVerb: (verb) => (verb === "messaging.send" ? SEND : undefined),
  byId: () => undefined,
};
const flowOf = (inputMapping: Record<string, unknown>) => ({
  nodes: [
    { id: "t", type: "trigger", data: {} },
    {
      id: "s",
      type: "capability",
      data: { verbId: "messaging.send", inputMapping },
    },
  ],
});

describe("messaging.send reaches its tool", () => {
  it("a tool written out is a connection the step reaches", () => {
    const reach = builtinStepReach("messaging.send", { provider: "whatsapp" });
    expect(reach.connections).toHaveLength(1);
    expect(reach.unreadSteps).toBe(0);
    expect(
      flowReach(flowOf({ provider: "whatsapp" }), lookup).connections
    ).toHaveLength(1);
  });

  it("a tool chosen while it runs is counted as unread, never nothing", () => {
    expect(builtinStepReach("messaging.send", {}).unreadSteps).toBe(1);
    expect(
      builtinStepReach("messaging.send", { provider: "{{trigger.tool}}" })
        .unreadSteps
    ).toBe(1);
    expect(flowReach(flowOf({}), lookup).unreadSteps).toBe(1);
  });

  it("another built-in still reaches nothing (non-vacuity of the switch)", () => {
    expect(builtinStepReach("entity.create", {})).toEqual({
      hosts: [],
      connections: [],
      unreadSteps: 0,
    });
  });
});
