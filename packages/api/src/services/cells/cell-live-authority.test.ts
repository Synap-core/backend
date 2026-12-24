/**
 * `cellLiveRefusal`: who may make a cell version live (founder, 7 Dec 2026).
 * An owner or admin of the space; a pod admin for a pod-wide cell; never an
 * acting agent, whatever its person's role. The person's role and pod-admin
 * standing are switched; the rule is the real one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  role: null as string | null,
  podAdmin: false,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {},
  getWorkspaceMembership: async () => (h.role ? { role: h.role } : null),
}));
vi.mock("../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.podAdmin,
}));

import { runWithActingAgent } from "@synap/database";
import { cellLiveRefusal } from "./cell-live-authority.js";
import {
  CELL_LIVE_REQUIRES_ADMIN,
  cellLiveRuleMessage,
} from "./cell-live-rule.js";

beforeEach(() => {
  h.role = null;
  h.podAdmin = false;
});

describe("cellLiveRefusal", () => {
  it.each(["owner", "admin"])("a space %s may", async (role) => {
    h.role = role;
    expect(await cellLiveRefusal("p", "ws-1")).toBeNull();
  });

  it.each(["editor", "viewer", null])(
    "a space %s may not, and reads who can and the route",
    async (role) => {
      h.role = role;
      expect(await cellLiveRefusal("p", "ws-1")).toEqual({
        ok: false,
        status: 403,
        code: CELL_LIVE_REQUIRES_ADMIN,
        error: cellLiveRuleMessage("space"),
      });
    }
  );

  it("a pod-wide cell: a pod admin only (a space role does not count)", async () => {
    h.role = "owner";
    expect(await cellLiveRefusal("p", null)).toMatchObject({
      error: cellLiveRuleMessage("pod"),
    });
    h.podAdmin = true;
    expect(await cellLiveRefusal("p", null)).toBeNull();
  });

  it("an acting agent never may, even with an owner and pod admin behind it", async () => {
    h.role = "owner";
    h.podAdmin = true;
    await runWithActingAgent("agent-1", async () => {
      expect(await cellLiveRefusal("p", "ws-1")).toMatchObject({
        code: CELL_LIVE_REQUIRES_ADMIN,
      });
      expect(await cellLiveRefusal("p", null)).toMatchObject({
        code: CELL_LIVE_REQUIRES_ADMIN,
      });
    });
  });

  it("the message names who can and the draft route", () => {
    expect(cellLiveRuleMessage("space")).toMatch(/owner or admin/);
    expect(cellLiveRuleMessage("space")).toMatch(/cells\.versions\.saveDraft/);
    expect(cellLiveRuleMessage("pod")).toMatch(/pod admin/);
  });
});
