/**
 * Rules out a needs-you card whose button goes nowhere: every door the pod may
 * send has a pod admin route.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { consolePath } from "@synap-core/types/console";
import { NEEDS_YOU_DOORS } from "@synap-core/types/needs-you";
import { navHref } from "../../../lib/console-nav";

// DoorActs accepts a decision in place (`decision:accept`): its tRPC hooks,
// never called while rendering.
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    entities: { update: { useMutation: () => ({ mutate: () => {} }) } },
  },
}));
import { DoorActs } from "./door-acts";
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

  it("allow opens the request the ref names, not the session row", () => {
    expect(
      needsYouDoorHref("access-request:allow", { ...context, ref: ID })
    ).toBe(consolePath({ page: "accessRequest", id: ID }));
    expect(needsYouDoorHref("access-request:allow", context)).toBe(
      navHref("review", { focus: context.rowKey })
    );
  });

  it("the row's button hands the act's ref to its primary door", () => {
    const html = renderToStaticMarkup(
      createElement(DoorActs, {
        act: {
          door: "access-request:allow",
          label: "Allow",
          secondary: [],
          ref: ID,
        },
        context,
      })
    );
    expect(html).toContain(
      `href="${consolePath({ page: "accessRequest", id: ID })}"`
    );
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
