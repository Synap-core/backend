/**
 * The boot reconcile never touches an ARCHIVED workspace (R7, 2026-09-27).
 *
 * Before: the SELECT had no archived filter, so every boot re-grew a retired
 * workspace — the base pass re-created its deleted "Generate report"
 * automation as active, the domain pass re-added template profiles/views, the
 * pack pass re-synced its overlays. Driven through the real function with the
 * three reconcile doors spied, over one live + one archived workspace that
 * both carry a resolvable template identity, so the ONLY thing separating
 * them is `archivedAt`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const LIVE = "ws-live";
const ARCHIVED = "ws-archived";

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  reconcileWorkspaceFromDefinition: vi.fn(),
  reconcileWorkspacePlaybooksToTemplate: vi.fn(),
  reconcileInstalledPacks: vi.fn(),
  resolveTemplateCatalog: vi.fn(),
  noteBaseDefaultsAtStart: vi.fn(),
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
  readTemplateState: (
    await vi.importActual<
      typeof import("../../../../packages/database/src/utils/template-state.js")
    >("../../../../packages/database/src/utils/template-state.js")
  ).readTemplateState,
  pendingTemplateDataChanges: async () => [],
  sql: {},
  holdsTemplateStamp: () => false,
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
}));

vi.mock("@synap/api", () => ({
  resolveWorkspaceTemplate: async (slug: string) => ({
    version: "1.0.0",
    source: "bundle",
    dependencies: [],
    workspaceDefinition: {
      flowAutomations: [],
      commands: [],
      relationDefs: [],
      slug,
    },
    packageDefinition: { playbooks: [] },
  }),
  orderWorkspacesByTemplateDependencies: <T>(items: T[]) => items,
  reconcileWorkspacePlaybooksToTemplate:
    h.reconcileWorkspacePlaybooksToTemplate,
  reconcileInstalledPacks: h.reconcileInstalledPacks,
  resolveTemplateCatalog: h.resolveTemplateCatalog,
  readOverlayLedger: (settings: { installedPacks?: Array<{ slug: string }> }) =>
    (settings?.installedPacks ?? []).map((p) => ({
      slug: p.slug,
      version: null,
    })),
  playbookReportConverged: () => true,
  applyTemplateRules: async () => [],
  templateRulesConverged: () => true,
  baseDefaultsVersion: () => "h-base",
  isSuperseded: () => false,
  noteBaseDefaultsAtStart: h.noteBaseDefaultsAtStart,
  leaveAsIsAtStart: () => false,
  templateGuessOf: () => null,
  // Its own suite: installed-template.pglite.test.ts (@synap/api).
  installedTemplateOf: async () => undefined,
  markInstalledAutomations: async () => undefined,
  finishBootConvergence: async () => ({
    versionStamped: true,
    packsRecorded: 0,
    uncovered: [],
  }),
}));

import { reconcileWorkspacesToTemplates } from "./reconcile-workspaces-to-templates.js";

const CATALOG = {
  latestBySlug: new Map(),
  entryBySlug: new Map(),
  complete: true,
};

const touched = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map((c) => (c[0] as { workspaceId: string }).workspaceId);

describe("reconcileWorkspacesToTemplates — archived workspaces are frozen", () => {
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
      .mockResolvedValue({ failed: [] });
    h.reconcileInstalledPacks.mockReset().mockResolvedValue([]);
    h.noteBaseDefaultsAtStart.mockReset().mockResolvedValue("current");
    h.resolveTemplateCatalog.mockReset().mockResolvedValue(CATALOG);
    h.rows = [
      {
        id: LIVE,
        ownerId: "u1",
        settings: { packageSlug: "builder-workspace" },
        packageSlug: "builder-workspace",
        archivedAt: null,
      },
      {
        id: ARCHIVED,
        ownerId: "u1",
        settings: { packageSlug: "dev-dashboard" },
        packageSlug: "dev-dashboard",
        archivedAt: new Date("2026-09-27T00:00:00Z"),
      },
    ];
  });

  it("reconciles the live workspace through every pass (non-vacuity)", async () => {
    await reconcileWorkspacesToTemplates();
    // base pass (the base-defaults door) + domain pass
    expect(touched(h.noteBaseDefaultsAtStart)).toContain(LIVE);
    expect(
      touched(h.reconcileWorkspaceFromDefinition).filter((id) => id === LIVE)
    ).toHaveLength(1);
    expect(touched(h.reconcileWorkspacePlaybooksToTemplate)).toContain(LIVE);
    expect(touched(h.reconcileInstalledPacks)).toContain(LIVE);
  });

  it("never touches the archived one — base, domain, playbooks, packs", async () => {
    await reconcileWorkspacesToTemplates();
    expect(touched(h.reconcileWorkspaceFromDefinition)).not.toContain(ARCHIVED);
    expect(touched(h.noteBaseDefaultsAtStart)).not.toContain(ARCHIVED);
    expect(touched(h.reconcileWorkspacePlaybooksToTemplate)).not.toContain(
      ARCHIVED
    );
    expect(touched(h.reconcileInstalledPacks)).not.toContain(ARCHIVED);
  });

  // The overlay pass says WHY an overlay did not resolve only if it is handed
  // the catalog standing; a failed read must reach it as null ("catalog
  // unknown"), never as an empty catalog.
  it("hands the overlay pass the catalog it read once, over every overlay slug", async () => {
    h.rows[0]!.settings = {
      packageSlug: "builder-workspace",
      installedPacks: [{ slug: "business-developer" }],
    };
    await reconcileWorkspacesToTemplates();
    expect(h.resolveTemplateCatalog).toHaveBeenCalledTimes(1);
    expect(h.resolveTemplateCatalog.mock.calls[0]![0]).toContain(
      "business-developer"
    );
    const call = h.reconcileInstalledPacks.mock.calls.find(
      (c) => (c[0] as { workspaceId: string }).workspaceId === LIVE
    )!;
    expect((call[0] as { catalog: unknown }).catalog).toBe(CATALOG);
  });

  it("a catalog read that FAILED reaches the overlay pass as null", async () => {
    h.resolveTemplateCatalog.mockRejectedValue(new Error("db down"));
    await reconcileWorkspacesToTemplates();
    const call = h.reconcileInstalledPacks.mock.calls.find(
      (c) => (c[0] as { workspaceId: string }).workspaceId === LIVE
    )!;
    expect((call[0] as { catalog: unknown }).catalog).toBeNull();
  });
});
