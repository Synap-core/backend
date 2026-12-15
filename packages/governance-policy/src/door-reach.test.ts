/**
 * TRIPWIRE — every gate door carries ONE typed reach, and the reach agrees with
 * the floors that already exist.
 *
 * `GATE_DOOR_REACH` is compile-checked against `GateWriteDoor` (a door with no
 * reach does not build). This file is the runtime half, because vitest does not
 * typecheck: it pins the key set against the reversibility class (both are
 * keyed on every gate door) and the DERIVED constraints, each of which a wrong
 * reach would break:
 *   - a destructive action (the rung-2.5 predicate) is a destroy reach, and a
 *     destroy reach is a destructive action;
 *   - a reversible door is internal (a reversible write never leaves the pod
 *     or widens scope);
 *   - a door the structure floor (2.09) holds is struct, the schema floor
 *     (2.08) door is schema.
 *
 * NOT covered, measured: whether an `outward` door is really outward. No floor
 * names those doors today (H3 of the Simple/Careful research), so there is no
 * second source to compare with; the classification is read off each door's
 * own comment in `REVERSIBILITY_DOOR_CLASS`.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_SCHEMA_DEFINITION_EVENT_KEYS,
  AGENT_STRUCTURE_DOOR_CLASS,
  DOOR_REACHES,
  GATE_DOOR_REACH,
  REVERSIBILITY_DOOR_CLASS,
  isDestructiveAction,
  type DoorReach,
} from "./index.js";

type Door = keyof typeof GATE_DOOR_REACH;
const doors = Object.keys(GATE_DOOR_REACH) as Door[];
const actionOf = (door: string) => door.slice(door.indexOf("/") + 1);

describe("every gate door has one typed reach", () => {
  it("non-vacuity: the scan sees the doors", () => {
    expect(doors.length).toBeGreaterThan(100);
    expect(GATE_DOOR_REACH["entity/create"]).toBe("internal");
    expect(GATE_DOOR_REACH["channel/create_external"]).toBe("outward");
  });

  it("the reach map names exactly the doors the reversibility class names", () => {
    expect([...doors].sort()).toEqual(
      Object.keys(REVERSIBILITY_DOOR_CLASS).sort()
    );
  });

  it("each reach is one of the declared reaches", () => {
    for (const door of doors)
      expect(DOOR_REACHES as readonly string[], door).toContain(
        GATE_DOOR_REACH[door]
      );
  });

  it("a destroy reach is exactly a destructive action (rung 2.5)", () => {
    const isDestroy = (r: DoorReach) => r.startsWith("destroy");
    const wrong = doors.filter(
      (door) =>
        isDestroy(GATE_DOOR_REACH[door]) !== isDestructiveAction(actionOf(door))
    );
    expect(wrong).toEqual([]);
  });

  it("a reversible door is internal", () => {
    const wrong = doors.filter(
      (door) =>
        REVERSIBILITY_DOOR_CLASS[door] === "reversible" &&
        GATE_DOOR_REACH[door] !== "internal"
    );
    expect(wrong).toEqual([]);
  });

  it("the structure floor's doors are struct, the schema floor's door is schema", () => {
    const structure = (
      Object.keys(AGENT_STRUCTURE_DOOR_CLASS) as Array<
        keyof typeof AGENT_STRUCTURE_DOOR_CLASS
      >
    ).filter((d) => AGENT_STRUCTURE_DOOR_CLASS[d] === "floored");
    expect(structure.length).toBeGreaterThan(5);
    for (const door of structure)
      expect(GATE_DOOR_REACH[door as Door], door).toBe("struct");
    const schemaDoors = doors.filter((d) =>
      (AGENT_SCHEMA_DEFINITION_EVENT_KEYS as readonly string[]).includes(
        d.replace("/", ".")
      )
    );
    expect(schemaDoors).toEqual(["profile/create"]);
    expect(GATE_DOOR_REACH["profile/create"]).toBe("schema");
  });
});
