/**
 * `create-with-undo` is an OPTIONAL, STRICTER-ONLY per-agent preset on top of
 * the pod default "reversible writes act" (`@reversible`). These pin its
 * derivation from the reversibility class and that it can never loosen. The
 * end-to-end decisions (writer → store → resolver, with and without the pod
 * row) are pinned in @synap/database `agent-posture.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  GATE_DOOR_REACH,
  OWN_ORGANISE_EVENT_KEYS,
  INTERNAL_CLASS_EVENT_KEYS,
  POD_CLASS_REACHABLE_EVENT_KEYS,
  POD_CLASS_REACHES,
  REVERSIBLE_EVENT_KEYS,
  decideAgentPolicy,
  isReversibleWrite,
  type DoorReach,
} from "./index.js";
import {
  AGENT_POSTURE_NAMES,
  classifyFloorEntry,
  resolveAgentPosture,
} from "./postures.js";
import {
  AGENT_WRITE_MODES,
  agentPostureOfWriteMode,
} from "@synap-core/types/agents";

describe("create-with-undo (stricter preset)", () => {
  const posture = resolveAgentPosture("create-with-undo");

  it("never loosens: rung 5 stays strict and it widens nothing", () => {
    expect(posture.writesRequireProposal).toBe(true);
    expect(posture.autoApproveFor).toEqual([]);
  });

  it("proposes exactly the pod-class-reachable writes that are edits — derived from the reach", () => {
    // Non-vacuity: the class really carries edits today.
    expect(posture.proposeFor).toEqual(
      expect.arrayContaining([
        "entity.update",
        "facet.update",
        "facet.detach",
        "document.update",
      ])
    );
    for (const k of POD_CLASS_REACHABLE_EVENT_KEYS) {
      expect(posture.proposeFor.includes(k), k).toBe(
        classifyFloorEntry(k) === "write"
      );
    }
    // It only ever takes back lanes a pod class row can open.
    for (const k of posture.proposeFor)
      expect(POD_CLASS_REACHABLE_EVENT_KEYS, k).toContain(k);
  });

  it("keeps creates and the agent's own orchestration on the direct lane", () => {
    for (const p of [
      "entity.create",
      "document.create",
      "relation.create",
      "facet.attach",
      "focus_session.update",
      "playbook_run.update",
      "track.update",
    ])
      expect(posture.proposeFor, p).not.toContain(p);
  });

  it("with the pod default AND the preset, the ENGINE agrees: creates execute, edits propose, deletes floor", () => {
    const run = (subjectType: string, action: string) => {
      const key = `${subjectType}.${action}`;
      return decideAgentPolicy({
        subjectType,
        action,
        writesRequireProposal: posture.writesRequireProposal,
        // Most specific row wins: the agent's own propose row over the pod class row.
        governanceRuleVerdict: posture.proposeFor.includes(key)
          ? "propose"
          : isReversibleWrite(key)
            ? "auto"
            : undefined,
      }).verdict;
    };
    expect(run("entity", "create")).toBe("execute");
    expect(run("entity", "update")).toBe("propose");
    expect(run("entity", "delete")).toBe("propose");
    expect(run("property_def", "create")).toBe("propose");
  });
});

describe("ask-first (the per-agent 'Require approval for writes' override)", () => {
  const posture = resolveAgentPosture("ask-first");

  it("never loosens, and takes back every reversible create and edit", () => {
    expect(posture.writesRequireProposal).toBe(true);
    expect(posture.autoApproveFor).toEqual([]);
    expect(posture.proposeFor).toEqual(
      expect.arrayContaining([
        "entity.create",
        "entity.update",
        "document.update",
      ])
    );
    for (const k of POD_CLASS_REACHABLE_EVENT_KEYS) {
      const c = classifyFloorEntry(k);
      expect(posture.proposeFor.includes(k), k).toBe(
        c === "create" || c === "write"
      );
    }
  });

  it("with the pod default on, the ENGINE proposes a reversible write for this agent", () => {
    const verdict = decideAgentPolicy({
      subjectType: "entity",
      action: "update",
      writesRequireProposal: true,
      governanceRuleVerdict: posture.proposeFor.includes("entity.update")
        ? "propose"
        : "auto",
    }).verdict;
    expect(verdict).toBe("propose");
  });
});

describe("the write modes a person chooses map onto the pod's postures", () => {
  it("every non-default mode is a posture, and every posture is a mode", () => {
    const stored = AGENT_WRITE_MODES.map(agentPostureOfWriteMode).filter(
      (p): p is NonNullable<typeof p> => p !== null
    );
    expect([...stored].sort()).toEqual([...AGENT_POSTURE_NAMES].sort());
  });
});

/**
 * ASK-FIRST KEEPS ASKING when a pod switch opens more than `@reversible`
 * (C1 of the Simple/Careful wave). A posture is an agent's own `propose` rows;
 * a pod class row is less specific, so a door the pod row opens and the
 * posture does not name would silently start acting for an "ask first" agent.
 * The set is DERIVED from the typed door reach, so the scan cannot fall behind.
 */
describe("a posture covers every door a pod class row can open", () => {
  const askFirst = resolveAgentPosture("ask-first");

  it("non-vacuity: the reachable set reaches past @reversible into structure, schema and own-organise", () => {
    expect(POD_CLASS_REACHABLE_EVENT_KEYS.length).toBeGreaterThan(
      REVERSIBLE_EVENT_KEYS.length + 20
    );
    for (const k of [
      "automation.create",
      "automation.activate",
      "playbook.update",
      "workspace.create",
      "profile.create",
      "property_def.update",
      "project.file_entities",
      "entity.delete",
      // `@internal` opens rules and skills by name (optimistic pod).
      "rule.create",
      "skill.update",
    ])
      expect(POD_CLASS_REACHABLE_EVENT_KEYS, k).toContain(k);
    // An outward or scope door, a tool and a hard delete are never a pod
    // class row's to open.
    for (const k of [
      "channel.create_external",
      "share.create",
      "tool.create",
      "capability.create",
      "relation.delete",
    ])
      expect(POD_CLASS_REACHABLE_EVENT_KEYS, k).not.toContain(k);
  });

  it("every create or edit a pod class row can open is an ask-first propose row", () => {
    const reachable = (
      Object.keys(GATE_DOOR_REACH) as Array<keyof typeof GATE_DOOR_REACH>
    )
      .filter((door) =>
        (POD_CLASS_REACHES as readonly DoorReach[]).includes(
          GATE_DOOR_REACH[door]
        )
      )
      .map((door) => door.replace("/", "."));
    const missing = [
      ...reachable,
      ...INTERNAL_CLASS_EVENT_KEYS,
      ...OWN_ORGANISE_EVENT_KEYS,
    ].filter((k) => {
      const c = classifyFloorEntry(k);
      return (
        (c === "create" || c === "write") && !askFirst.proposeFor.includes(k)
      );
    });
    expect(missing).toEqual([]);
  });

  it("the only reachable keys ask-first leaves direct are the agent's own orchestration and the engine's pure reads", () => {
    const direct = POD_CLASS_REACHABLE_EVENT_KEYS.filter(
      (k) => !askFirst.proposeFor.includes(k)
    );
    expect(direct.length).toBeGreaterThan(0);
    for (const k of direct)
      expect(["orchestration", "read"], k).toContain(classifyFloorEntry(k));
    // The reads it leaves direct are the ones the engine already treats as
    // pure reads (`context.link`, left direct by the @reversible-derived set
    // on main too), never a write the reach added.
    const reads = direct.filter((k) => classifyFloorEntry(k) === "read");
    for (const k of reads) expect(REVERSIBLE_EVENT_KEYS, k).toContain(k);
    // A NEW goal is not bookkeeping: it asks.
    expect(askFirst.proposeFor).toContain("track.create");
  });

  it("with a structure floor yielding and a pod auto row, the ENGINE still proposes for an ask-first agent", () => {
    for (const [subjectType, action] of [
      ["automation", "create"],
      ["automation", "activate"],
      ["profile", "create"],
      ["project", "create"],
    ] as const) {
      const key = `${subjectType}.${action}`;
      const run = (proposeFor: readonly string[]) =>
        decideAgentPolicy({
          subjectType,
          action,
          writesRequireProposal: true,
          // Both floor families switched on: the floors yield to the rules.
          floorsYield: {
            agentDefinesKinds: true,
            agentBuildsStructure: true,
          },
          // Most specific row wins: the agent's own propose row, else the
          // pod-wide auto row a Simple-mode class would write.
          governanceRuleVerdict: proposeFor.includes(key) ? "propose" : "auto",
          governanceRuleNamesWrite: true,
        }).verdict;
      // Control: with no posture row, the pod row would act.
      expect(run([]), key).toBe("execute");
      expect(run(askFirst.proposeFor), key).toBe("propose");
    }
  });
});
