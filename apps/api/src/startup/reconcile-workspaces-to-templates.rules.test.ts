/**
 * The boot pass converges TEMPLATE RULES (package `rules[]`) — not only the
 * install door. Before this, a space installed before its template shipped
 * rules never received them: `applyTemplateRules` ran only inside
 * `applyPackagePostWorkspace`.
 *
 * Driven through the real `reconcileWorkspacesToTemplates` with the doors
 * spied. Asserts the template's OWN rules value reaches the rule applier for
 * the right space/owner/template, and that a pass whose rules did not
 * converge withholds the whole-template `packageVersion` stamp.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const RULES = [
  { key: "brand-read-before-generating", intent: "Read the brand first." },
];

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  reconcileWorkspaceFromDefinition: vi.fn(),
  reconcileWorkspacePlaybooksToTemplate: vi.fn(),
  reconcileInstalledPacks: vi.fn(),
  applyTemplateRules: vi.fn(),
  finishBootConvergence: vi.fn(),
  noteBaseDefaultsAtStart: vi.fn(
    async (_i: Record<string, unknown>) => "current"
  ),
  rulesConverged: true,
}));

vi.mock("@synap-core/core", () => ({
  // Imported by the real template-state module's identity guard (never hit).
  ConflictError: class ConflictError extends Error {},
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@synap/database", async () => ({
  templateNamesOffered: (
    await vi.importActual<
      typeof import("../../../../packages/database/src/utils/template-item-name.js")
    >("../../../../packages/database/src/utils/template-item-name.js")
  ).templateNamesOffered,
  templateWaits: (
    await vi.importActual<
      typeof import("../../../../packages/database/src/utils/template-given.js")
    >("../../../../packages/database/src/utils/template-given.js")
  ).templateWaits,
  layerOneUnconvergedLines: (
    await vi.importActual<
      typeof import("../../../../packages/database/src/utils/lifecycle-convergence.js")
    >("../../../../packages/database/src/utils/lifecycle-convergence.js")
  ).layerOneUnconvergedLines,
  // The ONE template-state reader is pure — the real one (its own module, not
  // the whole package), so the template key is read as the boot pass reads it.
  readTemplateState: (
    await vi.importActual<
      typeof import("../../../../packages/database/src/utils/template-state.js")
    >("../../../../packages/database/src/utils/template-state.js")
  ).readTemplateState,
  workspaces: {
    id: "id",
    ownerId: "ownerId",
    settings: "settings",
    packageSlug: "packageSlug",
    archivedAt: "archivedAt",
  },
  getDb: async () => ({
    select: () => ({ from: async () => h.rows }),
  }),
  reconcileWorkspaceFromDefinition: h.reconcileWorkspaceFromDefinition,
  pendingTemplateDataChanges: async () => [],
  sql: {},
  holdsTemplateStamp: () => false,
}));

vi.mock("@synap/api", () => ({
  resolveWorkspaceTemplate: async (slug: string) => ({
    version: "2.0.0",
    source: "bundle",
    dependencies: [],
    workspaceDefinition: {
      flowAutomations: [],
      commands: [],
      relationDefs: [],
    },
    packageDefinition: {
      playbooks: [],
      ...(slug === "brand-library" ? { rules: RULES } : {}),
    },
  }),
  leaveAsIsAtStart: () => false,
  templateGuessOf: () => null,
  // Its own suite: installed-template.pglite.test.ts (@synap/api).
  installedTemplateOf: async () => undefined,
  markInstalledAutomations: async () => undefined,
  orderWorkspacesByTemplateDependencies: <T>(items: T[]) => items,
  reconcileWorkspacePlaybooksToTemplate:
    h.reconcileWorkspacePlaybooksToTemplate,
  playbookReportConverged: () => true,
  reconcileInstalledPacks: h.reconcileInstalledPacks,
  resolveTemplateCatalog: async () => ({
    latestBySlug: new Map(),
    entryBySlug: new Map(),
    complete: false,
  }),
  readOverlayLedger: () => [],
  applyTemplateRules: h.applyTemplateRules,
  templateRulesConverged: () => h.rulesConverged,
  baseDefaultsVersion: () => "h-base",
  isSuperseded: () => false,
  noteBaseDefaultsAtStart: h.noteBaseDefaultsAtStart,
  finishBootConvergence: h.finishBootConvergence,
}));

import { reconcileWorkspacesToTemplates } from "./reconcile-workspaces-to-templates.js";

/** The version the boot pass handed the finisher's boot channel, if any. */
const stamped = () =>
  (
    h.finishBootConvergence.mock.calls
      .map(
        (c) => c[0] as { workspaceId: string; template?: { version: string } }
      )
      .find((a) => a.workspaceId === "ws-brand") ?? null
  )?.template?.version;
/** The domain pass is the call that carries `packageSlug`. */
const domainPass = () =>
  h.reconcileWorkspaceFromDefinition.mock.calls
    .map((c) => c[0] as { packageSlug?: string })
    .find((a) => a.packageSlug === "brand-library");

describe("reconcileWorkspacesToTemplates — template rules", () => {
  beforeEach(() => {
    h.reconcileWorkspaceFromDefinition.mockReset().mockResolvedValue({
      profiles: { added: [] },
      properties: { added: [], conflicts: [] },
      entityLinks: { added: [] },
      home: { blocksAdded: [] },
      layout: { sidebarItemsAdded: [], primarySurfaceChanged: false },
    });
    h.reconcileWorkspacePlaybooksToTemplate
      .mockReset()
      .mockResolvedValue({ failed: [], results: [] });
    h.reconcileInstalledPacks.mockReset().mockResolvedValue([]);
    h.applyTemplateRules.mockReset().mockResolvedValue([]);
    h.finishBootConvergence.mockReset().mockResolvedValue({
      versionStamped: true,
      packsRecorded: 0,
      uncovered: [],
    });
    h.rulesConverged = true;
    h.rows = [
      {
        id: "ws-brand",
        ownerId: "owner-1",
        settings: { packageSlug: "brand-library" },
        packageSlug: "brand-library",
        archivedAt: null,
      },
    ];
  });

  it("hands the template's own rules to the rule applier for that space", async () => {
    await reconcileWorkspacesToTemplates();
    expect(h.applyTemplateRules).toHaveBeenCalledTimes(1);
    expect(h.applyTemplateRules.mock.calls[0]![0]).toEqual({
      workspaceId: "ws-brand",
      userId: "owner-1",
      templateSlug: "brand-library",
      rules: RULES,
      atStart: true,
    });
  });

  it("applies none of Synap's defaults: it only notes where the space stands", async () => {
    h.noteBaseDefaultsAtStart.mockClear();
    await reconcileWorkspacesToTemplates();
    expect(h.noteBaseDefaultsAtStart).toHaveBeenCalledTimes(1);
    expect(h.noteBaseDefaultsAtStart.mock.calls[0]![0]).toMatchObject({
      workspaceId: "ws-brand",
      userId: "owner-1",
    });
  });

  it("stamps the version when rules converged, withholds it when not", async () => {
    await reconcileWorkspacesToTemplates();
    expect(stamped()).toBe("2.0.0");

    h.reconcileWorkspaceFromDefinition.mockClear();
    h.finishBootConvergence.mockClear();
    h.rulesConverged = false;
    await reconcileWorkspacesToTemplates();
    expect(domainPass()).toBeDefined();
    expect(stamped()).toBeUndefined();
  });

  it("a throwing rule applier costs the stamp, never the space's reconcile", async () => {
    h.applyTemplateRules.mockRejectedValue(new Error("db down"));
    h.rulesConverged = false;
    await reconcileWorkspacesToTemplates();
    expect(domainPass()).toBeDefined();
    expect(stamped()).toBeUndefined();
  });
});
