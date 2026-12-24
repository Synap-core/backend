/**
 * `skills.create`: a pod-wide skill is a pod admin's to publish (finding
 * 2b18ca69). A skill scoped `pod` is read by every agent of the pod whatever
 * space its row names (`visibleSkillsWhere`), so naming a space the caller
 * owns never makes it theirs: a space OWNER (any member may create a space)
 * asking for `scope: "pod"` is refused (an inline skill cannot ride a
 * request), and with no scope their skill is their own. A space skill stays
 * theirs to publish; a pod admin publishes pod-wide.
 *
 * The real authority (`skill-write-authority.ts`) over a stubbed role read;
 * the governance gate is stubbed (returns `proposed`, so no insert runs) and
 * records what it was handed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  gated: [] as Array<Record<string, unknown>>,
  admins: new Set<string>(["admin-1"]),
  spaceRole: "owner" as string | undefined,
}));

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
  getWorkspaceRole: async () => h.spaceRole,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (args: { data: Record<string, unknown> }) => {
    h.gated.push(args.data);
    return { proposalId: "proposal-1" };
  },
  createPendingProposal: async () => ({ proposalId: "proposal-1" }),
}));

import { skillsRouter } from "./skills.js";

const WS = "11111111-1111-4111-8111-111111111111";
const as = (userId: string) =>
  skillsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);

const SKILL = {
  name: "house_style",
  kind: "instruction" as const,
  body: "Write short sentences.",
  workspaceId: WS,
};

beforeEach(() => {
  h.gated.length = 0;
  h.spaceRole = "owner";
});

describe("skills.create: a pod-wide skill is a pod admin's", () => {
  it("a space owner naming their space is refused a pod skill, before the gate", async () => {
    await expect(
      as("member-1").create({ ...SKILL, scope: "pod" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.gated).toEqual([]);
  });

  it("with no scope, a space owner's skill is their own, not pod-wide", async () => {
    await as("member-1").create(SKILL);
    expect(h.gated).toHaveLength(1);
    expect(h.gated[0]).toMatchObject({ scope: "user" });
  });

  it("a space owner still publishes a space skill", async () => {
    await as("member-1").create({ ...SKILL, scope: "workspace" });
    expect(h.gated[0]).toMatchObject({ scope: "workspace" });
  });

  it("a pod admin publishes pod-wide, and that is their default", async () => {
    h.spaceRole = undefined;
    await as("admin-1").create({ ...SKILL, scope: "pod" });
    await as("admin-1").create(SKILL);
    expect(h.gated.map((d) => d.scope)).toEqual(["pod", "pod"]);
  });
});
