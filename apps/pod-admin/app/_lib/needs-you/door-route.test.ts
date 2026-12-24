/**
 * Rules out a needs-you card whose button goes nowhere: every door the pod may
 * send has a pod admin route.
 */
import { describe, expect, it } from "vitest";
import { NEEDS_YOU_DOORS } from "@synap-core/types/needs-you";
import { needsYouDoorHref, type DoorContext } from "./door-route";

const ID = "6f1c2c1e-0000-4000-8000-000000000001";
const context: DoorContext = {
  rowKey: `permission:${ID}`,
  target: { kind: "session", id: ID },
  sessionId: ID,
};

describe("needsYouDoorHref", () => {
  it("every door has a route, with or without what the row knows", () => {
    for (const door of NEEDS_YOU_DOORS) {
      for (const c of [context, { rowKey: "r" }]) {
        expect(needsYouDoorHref(door, c), door).toMatch(/^\/[a-z]/);
      }
    }
  });

  it("hand-off and cancel open the session at their panel", () => {
    expect(needsYouDoorHref("session:hand-off", context)).toBe(
      `/open/session/${ID}#run-${ID}`
    );
    expect(needsYouDoorHref("session:cancel", context)).toBe(
      `/open/session/${ID}#cancel`
    );
  });
});
