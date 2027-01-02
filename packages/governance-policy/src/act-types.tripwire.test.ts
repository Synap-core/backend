/**
 * TRIPWIRE — every governed door has ONE act type, and an irreversible one
 * never runs without a person (act types, founder plan f051d7d0, 17 Dec 2026).
 *
 * DERIVED, never hand-listed: the governed set is the engine's own
 * `GOVERNED_WRITE_DOORS` (the gate's doors and the direct proposal doors, the
 * approval-half tripwire's LEFT side) plus the automation outward keys
 * (`NAMED_RULE_ONLY_EVENT_KEYS`), read through `ACT_TYPED_EVENT_KEYS`. A door
 * added to either list with no row in `@synap-core/types/act-types` fails here
 * (and does not compile: `GOVERNED_DOOR_ACT_TYPE`'s `satisfies`); a row left
 * for a door that no longer exists fails here too.
 *
 * THE FLOOR (rung 2.52): every irreversible key is driven through every input
 * that can make the engine execute, alone and all at once, and must still
 * propose with `IRREVERSIBLE_ACT` (or an earlier floor's code). Each widener
 * EXECUTES an ordinary write in the control, so a "propose" here rules out
 * "the floor is missing", not "nothing widened".
 *
 * WHAT IT DOES NOT COVER: a capability run that carries its capability's own
 * governance (rung 2.7, the capability gate): its act type is its verb's,
 * which this engine cannot read. Named in the rung's comment.
 */
import { describe, expect, it } from "vitest";
import {
  ACT_TYPES,
  ACT_TYPE_BY_DOOR,
  actTypeOfEventKey,
  type ActType,
} from "@synap-core/types/act-types";
import {
  ACT_TYPED_EVENT_KEYS,
  GATE_DOOR_REACH,
  GOVERNED_WRITE_DOORS,
  IRREVERSIBLE_ACT_EVENT_KEYS,
  NAMED_RULE_ONLY_EVENT_KEYS,
  POD_CLASS_REACHABLE_EVENT_KEYS,
  decideAgentPolicy,
  isDestructiveAction,
  isReversibleWrite,
  nonWidenableFloorFor,
  type AgentPolicyInput,
  type GateWriteDoor,
} from "./index.js";

/** Split an event key at its FIRST dot (an action may hold one). */
const split = (key: string) => {
  const dot = key.indexOf(".");
  return { subjectType: key.slice(0, dot), action: key.slice(dot + 1) };
};

type Widener = Omit<AgentPolicyInput, "subjectType" | "action">;

/**
 * Every input that can make the engine execute a write, one at a time, each
 * with a CONTROL key it alone opens: the control proposes with no widener and
 * executes with it, so a "propose" on an irreversible key below is the floor,
 * not a widener that opens nothing. Control keys are outside the default
 * auto-approve list (which executes `entity.create` with no widener at all).
 * (A channel that lets an agent act is not here: it only passes a write on to
 * the default list, it opens none itself.)
 */
const WIDENERS: Array<[string, Widener, string]> = [
  [
    "a rule naming the write says auto",
    {
      governanceRuleVerdict: "auto",
      governanceRuleNamesWrite: true,
      governanceRuleId: "rule-exact",
    },
    "view.update",
  ],
  ["a broad auto rule", { governanceRuleVerdict: "auto" }, "view.update"],
  ["the agent owns the space", { isAgentOwnedWorkspace: true }, "view.update"],
  [
    "the optimistic pod: its @internal row and every switch",
    {
      governanceRuleVerdict: "auto",
      floorsYield: {
        agentDefinesKinds: true,
        agentBuildsStructure: true,
        internal: true,
      },
    },
    "automation.create",
  ],
  [
    "it lands as a held draft",
    { heldAsDraft: true, heldBeforeAnyEffect: true },
    "playbook.run",
  ],
  [
    "a routine status move",
    { lifecycleMove: { intoTerminal: false, humanOnly: false } },
    "entity.transition",
  ],
  [
    "an explicit observation",
    { subjectProfileSlug: "user_observation", subjectUoValidated: true },
    "view.update",
  ],
];

/** All of them at once. */
const ALL_WIDENERS: Widener = Object.assign({}, ...WIDENERS.map(([, w]) => w));

const CASES: Array<[string, Widener]> = [
  ...WIDENERS.map(([label, w]) => [label, w] as [string, Widener]),
  ["every widener at once", ALL_WIDENERS],
];

/**
 * Gate doors whose typed reach is `outward` and that send nothing: they bring
 * data INTO the pod or file suggestions for review. Every other outward door
 * must be `send_outside`.
 */
const OUTWARD_INBOUND_DOORS = [
  "channel/bind",
  "channel/create_external",
  "messaging/import_history",
  "proactive/recap",
] as const satisfies readonly GateWriteDoor[];

describe("act types: every governed door is classified", () => {
  it("non-vacuity: the derived set is the whole door set", () => {
    expect(Object.keys(GOVERNED_WRITE_DOORS).length).toBeGreaterThan(150);
    expect(ACT_TYPED_EVENT_KEYS.length).toBeGreaterThanOrEqual(
      Object.keys(GOVERNED_WRITE_DOORS).length
    );
    for (const k of NAMED_RULE_ONLY_EVENT_KEYS)
      expect(ACT_TYPED_EVENT_KEYS).toContain(k);
  });

  it("each governed door has exactly one act type of the six", () => {
    const missing = ACT_TYPED_EVENT_KEYS.filter(
      (key) => actTypeOfEventKey(key) === null
    );
    expect(missing).toEqual([]);
    for (const key of ACT_TYPED_EVENT_KEYS) {
      expect(ACT_TYPES as readonly string[], key).toContain(
        actTypeOfEventKey(key)
      );
    }
  });

  it("no row is stale: every classified door is a governed door", () => {
    const governed = new Set(
      ACT_TYPED_EVENT_KEYS.map((key) => key.replace(".", "/"))
    );
    const stale = Object.keys(ACT_TYPE_BY_DOOR).filter(
      (door) => !governed.has(door)
    );
    expect(stale).toEqual([]);
  });

  it("the act type agrees with the door's typed reach", () => {
    for (const door of Object.keys(GATE_DOOR_REACH) as GateWriteDoor[]) {
      const reach = GATE_DOOR_REACH[door];
      const type = ACT_TYPE_BY_DOOR[door] as ActType;
      // Nothing to restore ⇔ delete; restorable ⇒ tidy.
      expect(type === "delete", door).toBe(reach === "destroy-hard");
      if (reach === "destroy-soft") expect(type, door).toBe("tidy");
      // A send leaves the pod (outward) or is a shell (effect); an outward
      // door is a send unless it is named as bringing data in.
      // One door opens the way out instead of sending: a website a person
      // allows a cell receives what the cell reads, and cannot give it back.
      if (type === "send_outside")
        expect(
          door === "cell/allow_sites" ? ["egress"] : ["outward", "effect"],
          door
        ).toContain(reach);
      if (
        reach === "outward" &&
        !(OUTWARD_INBOUND_DOORS as readonly string[]).includes(door)
      )
        expect(type, door).toBe("send_outside");
      // A publish widens who can see (scope).
      if (type === "publish") expect(reach, door).toBe("scope");
    }
  });

  it("a delete door's verb is destructive, so rung 2.5 floors it too", () => {
    for (const door of Object.keys(GATE_DOOR_REACH) as GateWriteDoor[]) {
      if (ACT_TYPE_BY_DOOR[door] !== "delete") continue;
      expect(
        isDestructiveAction(split(door.replace("/", ".")).action),
        door
      ).toBe(true);
    }
  });

  it("no irreversible door is reversible or opened by a pod class row", () => {
    expect(IRREVERSIBLE_ACT_EVENT_KEYS.length).toBeGreaterThan(10);
    for (const key of IRREVERSIBLE_ACT_EVENT_KEYS) {
      expect(isReversibleWrite(key), key).toBe(false);
      expect(POD_CLASS_REACHABLE_EVENT_KEYS, key).not.toContain(key);
    }
  });
});

describe("act types: an irreversible act never runs without a person", () => {
  it("control: each widener alone opens its control key, which asks without it", () => {
    for (const [label, widener, control] of WIDENERS) {
      expect(decideAgentPolicy(split(control)).verdict, label).toBe("propose");
      expect(
        decideAgentPolicy({ ...widener, ...split(control) }).verdict,
        label
      ).toBe("execute");
    }
  });

  it("every irreversible key proposes under every widener, alone and all at once", () => {
    for (const key of IRREVERSIBLE_ACT_EVENT_KEYS) {
      for (const [label, widener] of CASES) {
        const decided = decideAgentPolicy({ ...widener, ...split(key) });
        expect(decided.verdict, `${key} / ${label}`).toBe("propose");
      }
      // A rule on it could never fire: the floor is non-widenable.
      expect(nonWidenableFloorFor(key), key).not.toBeNull();
    }
  });

  it("the floor is its own rung: a send or a publish no earlier floor catches", () => {
    for (const key of [
      "webhook.send",
      "channel_message.send",
      "capability.run",
      "workspace.configure_public_projection",
      "messaging.messaging.external.send",
      "property_def.retire",
    ]) {
      expect(
        decideAgentPolicy({ ...ALL_WIDENERS, ...split(key) }),
        key
      ).toMatchObject({ verdict: "propose", reasonCode: "IRREVERSIBLE_ACT" });
      expect(nonWidenableFloorFor(key), key).toBe("IRREVERSIBLE_ACT");
    }
  });

  it("does not over-reach: trash and archive still apply on an optimistic pod", () => {
    // The pod's @internal row (rung 2.8) and its switch.
    const optimistic: Widener = {
      governanceRuleVerdict: "auto",
      floorsYield: { internal: true },
    };
    for (const key of ["entity.delete", "automation.archive"]) {
      expect(
        decideAgentPolicy({ ...optimistic, ...split(key) }).verdict,
        key
      ).toBe("execute");
    }
  });

  it("the capability gate's own verdict still decides a run (rung 2.7, not judged here)", () => {
    expect(
      decideAgentPolicy({
        subjectType: "capability",
        action: "run",
        capabilityGovernance: "auto",
      }).verdict
    ).toBe("execute");
  });
});
