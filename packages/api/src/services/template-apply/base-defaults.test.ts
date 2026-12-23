/**
 * The pod's own report automation is CREATED only when a space is born. A pod
 * start runs the same defaults over every space, and may only refresh it where
 * nobody touched it (`reconcile-workspace-automations-commands.test.ts` pins
 * what each mode does to the row).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  reconcile: vi.fn(async (_o: Record<string, unknown>) => ({})),
  general: { workspaceId: null as string | null, created: false },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reconcileWorkspaceFromDefinition: h.reconcile,
  db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) },
  ensureGeneralSpace: async () => h.general,
}));
vi.mock("../capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => "owner",
}));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  materializePodAdminsIntoWorkspace: async () => undefined,
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => BASE,
}));

const REPORT = { name: "Generate report" };
const BASE = {
  workspaceDefinition: { flowAutomations: [REPORT] },
} as never;

import { reconcileBaseDefaults } from "./base-defaults.js";
import { ensurePodGeneralSpace } from "../pod-general-space.js";

describe("the pod's own defaults", () => {
  beforeEach(() => {
    h.reconcile.mockClear();
    h.general = { workspaceId: null, created: false };
  });

  it("a space being born gets the report automation", async () => {
    await reconcileBaseDefaults({ workspaceId: "w", userId: "u" });
    expect(h.reconcile.mock.calls[0]![0]).toMatchObject({
      seedAutomations: true,
      definition: { flowAutomations: [REPORT] },
    });
  });

  it("a pod start only refreshes an untouched one", async () => {
    await reconcileBaseDefaults({
      workspaceId: "w",
      userId: "u",
      base: BASE,
      atStart: true,
    });
    expect(h.reconcile.mock.calls[0]![0]).toMatchObject({
      seedAutomations: "untouched",
    });
  });

  it("the general space a start makes is born with them; an existing one is left alone", async () => {
    await ensurePodGeneralSpace();
    expect(h.reconcile).not.toHaveBeenCalled();
    h.general = { workspaceId: "general", created: true };
    await ensurePodGeneralSpace();
    expect(h.reconcile.mock.calls[0]![0]).toMatchObject({
      workspaceId: "general",
      seedAutomations: true,
    });
  });
});
