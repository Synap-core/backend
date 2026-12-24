/**
 * PARITY TRIPWIRE: a capture plan's `views[]` (COMPOSITE_VIEW_TYPES) and
 * `synap_create_view` (AGENT_CREATABLE_VIEW_DEFINITIONS) are two doors over the
 * same view catalogue. They once diverged silently (a plan refused graph and
 * timeline that `create_view` took). Both sets are read from code here; the
 * only literal is the NAMED exclusion list, and it is checked from both sides
 * so it cannot rot.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_CREATABLE_VIEW_DEFINITIONS,
  COMPOSITE_VIEW_TYPES,
} from "./views.js";

/**
 * Creatable by an agent but deliberately NOT accepted in a plan's `views[]`.
 * PENDING PRODUCT CALL (whether a plan may file these): until it is made,
 * naming a type here is the decision, not an oversight. A new creatable type
 * that is neither a plan type nor listed here fails this test on purpose:
 * decide which door gets it.
 */
const NOT_IN_PLANS_YET: readonly string[] = [
  "sheet",
  "grid",
  "matrix",
  "masonry",
  "gantt",
  "flow",
  "map",
  "whiteboard",
];

const creatable = AGENT_CREATABLE_VIEW_DEFINITIONS.map((d) => d.key as string);
const composite: readonly string[] = COMPOSITE_VIEW_TYPES;

describe("composite view types vs create_view (parity)", () => {
  it("every type a plan may file is creatable by create_view", () => {
    const refused = composite.filter((t) => !creatable.includes(t));
    expect(refused).toEqual([]);
  });

  it("every creatable type is a plan type or a named exclusion", () => {
    const undecided = creatable.filter(
      (t) => !composite.includes(t) && !NOT_IN_PLANS_YET.includes(t)
    );
    expect(undecided).toEqual([]);
  });

  it("the exclusion list holds only types that are creatable and not plan types", () => {
    const stale = NOT_IN_PLANS_YET.filter(
      (t) => !creatable.includes(t) || composite.includes(t)
    );
    expect(stale).toEqual([]);
  });
});
