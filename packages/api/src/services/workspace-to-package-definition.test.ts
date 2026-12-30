/**
 * workspaceToPackageDefinition — the extraction door round-trips the FULL
 * definition, not the lossy profiles-only subset the frontend hook emits.
 *
 * This case locks the load-bearing requirement of the pod-native extraction
 * door: a live workspace's AUTOMATIONS and PLAYBOOKS (with their grants) are
 * captured into the emitted `PackageDefinition` — the exact layers
 * `useExportWorkspaceAsPackage` drops.
 *
 * Heavy I/O (`db`, repositories, `ProfileResolutionService`) is mocked — the
 * assertion is on the SERIALIZATION mapping, not on a live pod.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { sentinel, rowsByTable, workspaceRow, homeRow } = vi.hoisted(() => ({
  sentinel: {
    workspaces: { id: "id" },
    views: {},
    automations: {},
    playbooks: {},
    capabilities: {},
    entityTemplates: {},
    links: { fromType: "f", linkType: "lt", fromId: "fid" },
    tools: {},
    skills: {},
    widgetDefinitions: {},
  },
  rowsByTable: new Map<unknown, unknown[]>(),
  workspaceRow: {
    ref: { current: null as Record<string, unknown> | null },
  },
  /** The space's Home, as `readScopeHome` answers it (the one store). */
  homeRow: { ref: { current: null as Record<string, unknown> | null } },
}));

vi.mock("../access/context.js", () => ({
  AccessContext: { operator: (c: unknown) => c },
}));
vi.mock("./surfaces/scope-home.js", () => ({
  readScopeHome: async () => homeRow.ref.current,
}));

vi.mock("@synap/database", async (importOriginal) => {
  // The real module (its pure template-state reader `readTemplateState` reads
  // `_meta`); only the names this suite fakes are overridden.
  const actual = await importOriginal<typeof import("@synap/database")>();
  const chainFor = () => {
    let tbl: unknown;
    const chain = {
      from: (t: unknown) => {
        tbl = t;
        return chain;
      },
      where: () => rowsByTable.get(tbl) ?? [],
    };
    return chain;
  };
  return {
    ...actual,
    getDb: async () => ({
      query: {
        workspaces: { findFirst: async () => workspaceRow.ref.current },
        views: {
          findMany: async () => rowsByTable.get(sentinel.views) ?? [],
        },
      },
    }),
    db: { select: () => chainFor() },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
    ne: (...a: unknown[]) => a,
    inArray: (...a: unknown[]) => a,
    ProfileRepository: class {
      async getAccessibleProfiles() {
        return [];
      }
    },
    ProfileResolutionService: class {
      async getEffectiveProperties() {
        return [];
      }
    },
    ProfileScope: {
      SYSTEM: "system",
      SHARED: "shared",
      WORKSPACE: "workspace",
      USER: "user",
    },
    RelationDefRepository: class {
      async list() {
        return [];
      }
    },
    ProfileRelationRepository: class {
      async listForProfiles() {
        return [];
      }
    },
    views: sentinel.views,
    automations: sentinel.automations,
    playbooks: sentinel.playbooks,
    capabilities: sentinel.capabilities,
    entityTemplates: sentinel.entityTemplates,
    links: sentinel.links,
    tools: sentinel.tools,
    skills: sentinel.skills,
    workspaces: sentinel.workspaces,
    widgetDefinitions: sentinel.widgetDefinitions,
  };
});

import { workspaceToPackageDefinition } from "./workspace-to-package-definition.js";

describe("workspaceToPackageDefinition — captures automations + playbooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rowsByTable.clear();
    homeRow.ref.current = null;

    workspaceRow.ref.current = {
      id: "ws-1",
      name: "My Ops Workspace",
      description: "hand-built",
      settings: { workspaceSubtype: "operations", packageSlug: "ops-x" },
    };

    rowsByTable.set(sentinel.automations, [
      {
        name: "Nightly digest",
        description: "runs nightly",
        triggerType: "cron",
        triggerConfig: { cron: "0 2 * * *" },
        flowDefinition: { nodes: [{ id: "n1" }], edges: [] },
        status: "active",
      },
    ]);
    rowsByTable.set(sentinel.playbooks, [
      {
        id: "pb-1",
        name: "Onboard client",
        description: "guided onboarding",
        goalTemplate: "Onboard {{client}}",
        params: [],
        executor: "is-agent",
        inputStrategy: { kind: "none" },
        channelSpec: {},
        subjectProfile: { profileSlug: "client" },
        status: "active",
      },
    ]);
    // Grant edges + capabilities + display templates: none for this case.
    rowsByTable.set(sentinel.links, []);
    rowsByTable.set(sentinel.capabilities, []);
    rowsByTable.set(sentinel.entityTemplates, []);
    rowsByTable.set(sentinel.widgetDefinitions, []);
  });

  it("round-trips automations + playbooks into the PackageDefinition", async () => {
    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    // Provenance + workspace-level fields.
    expect(def.workspaceName).toBe("My Ops Workspace");
    expect(def.workspaceSubtype).toBe("operations");
    expect(def._meta?.slug).toBe("ops-x");

    // The layers the frontend export DROPS are present here.
    expect(def.automations).toHaveLength(1);
    expect(def.automations?.[0]).toMatchObject({
      name: "Nightly digest",
      trigger: { type: "cron", cron: "0 2 * * *" },
    });
    expect(def.automations?.[0].flow?.nodes).toHaveLength(1);

    expect(def.playbooks).toHaveLength(1);
    expect(def.playbooks?.[0]).toMatchObject({
      name: "Onboard client",
      goalTemplate: "Onboard {{client}}",
      subjectProfile: { profileSlug: "client" },
      inputStrategy: { kind: "none" },
    });
  });

  it("exports an app Home (a link document with an appId) as the definition's start page, with no layout in the settings", async () => {
    workspaceRow.ref.current = {
      id: "ws-1",
      name: "Hosted CRM",
      description: "CRM workspace",
      settings: {},
    };
    homeRow.ref.current = {
      id: "doc-1",
      body: "app",
      relation: "home",
      slot: "detail",
      title: "https://crm.synap.live",
      url: "https://crm.synap.live",
      appId: "crm",
      rendererType: "external",
    };

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.layoutConfig).toEqual({
      primarySurface: {
        kind: "app",
        appId: "crm",
        rendererType: "external",
        url: "https://crm.synap.live",
      },
    });
  });

  it("exports a website Home as a url start page, keeping a chosen title and the pod app", async () => {
    homeRow.ref.current = {
      id: "doc-2",
      body: "app",
      relation: "home",
      slot: "detail",
      title: "Our site",
      url: "https://site.example.com",
      podAppClientId: "https://site.example.com/client.json",
    };
    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });
    expect(def.layoutConfig?.primarySurface).toEqual({
      kind: "url",
      url: "https://site.example.com",
      title: "Our site",
      podApp: { clientId: "https://site.example.com/client.json" },
    });
  });

  it("exports a native app Home and a cell Home", async () => {
    homeRow.ref.current = {
      id: "doc-3",
      body: "app",
      relation: "home",
      slot: "detail",
      title: "notes",
      url: "synap://app/notes",
      appId: "notes",
      rendererType: "native",
    };
    let def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });
    expect(def.layoutConfig?.primarySurface).toEqual({
      kind: "app",
      appId: "notes",
      rendererType: "native",
    });
    homeRow.ref.current = {
      id: "cell-1",
      body: "cell",
      relation: "home",
      slot: "detail",
      title: "Cockpit",
      cellKey: "cell:acme:cockpit",
    };
    def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });
    expect(def.layoutConfig?.primarySurface).toEqual({
      kind: "cell",
      cellKey: "cell:acme:cockpit",
    });
  });

  it("a space with no Home exports no primarySurface, and a mirror left in the settings is NOT read", async () => {
    workspaceRow.ref.current = {
      id: "ws-1",
      name: "Home-first",
      description: "No primary application",
      settings: {
        layout: {
          defaultApp: null,
          primarySurface: {
            kind: "app",
            appId: "stale",
            rendererType: "native",
          },
        },
      },
    };

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.layoutConfig).toEqual({ defaultApp: null });
  });

  it("de-references a view Home by name and slug for package re-application", async () => {
    workspaceRow.ref.current = {
      id: "ws-1",
      name: "Sales",
      description: "Pipeline workspace",
      settings: {},
    };
    homeRow.ref.current = {
      id: "view-pipeline",
      body: "view",
      relation: "home",
      slot: "detail",
      title: "Pipeline board",
      viewType: "kanban",
    };
    rowsByTable.set(sentinel.views, [
      {
        id: "view-pipeline",
        name: "Pipeline",
        type: "kanban",
        config: { slug: "pipeline" },
        metadata: {},
        scopeProfileIds: [],
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.layoutConfig?.primarySurface).toEqual({
      kind: "view",
      viewName: "Pipeline",
      viewSlug: "pipeline",
      title: "Pipeline board",
    });
  });

  it("captures an authored Card into def.cells with its renderer fields intact", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "win-rate-gauge",
        name: "Win Rate Gauge",
        category: "app-specific",
        isActive: true,
        rendererSource: "export default function Cell() { return null; }",
        deps: { recharts: "2.12.0" },
        defaultSize: { w: 4, h: 3 },
        configSchema: { type: "object" },
        viewRendererViewTypes: ["kanban"],
        externalHosts: null,
        contentKind: "collection",
        rendererType: "frame",
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells).toHaveLength(1);
    expect(def.cells?.[0]).toEqual({
      key: "win-rate-gauge",
      name: "Win Rate Gauge",
      code: "export default function Cell() { return null; }",
      rendererType: "frame",
      deps: { recharts: "2.12.0" },
      defaultSize: { w: 4, h: 3 },
      configSchema: { type: "object" },
      viewTypes: ["kanban"],
      contentKind: "collection",
      // Emitted even though this row has none — see the revocation case below.
      externalHosts: [],
    });
  });

  /**
   * EGRESS REVOCATION needs a wire representation.
   *
   * Every other cell field is omit-is-silence end to end, so an ABSENT
   * `externalHosts` means "leave the stored grant alone". For a security
   * allowlist that makes removal impossible: author drops an origin →
   * re-export → re-install → the OLD grant survives, and migration 0249's own
   * docblock says no cell reconciler will ever catch it. Grants would widen
   * easily and never narrow.
   */
  it("emits externalHosts: [] for an ungranted Card so a revocation can travel", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "no-egress",
        name: "No Egress",
        category: "app-specific",
        isActive: true,
        rendererType: "frame",
        rendererSource: "export default () => null;",
        externalHosts: null,
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells?.[0]?.externalHosts).toEqual([]);
  });

  it("still emits a real grant verbatim", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "vendor-panel",
        name: "Vendor Panel",
        category: "app-specific",
        isActive: true,
        rendererType: "frame",
        rendererSource: "export default () => null;",
        externalHosts: ["https://api.vendor.com"],
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells?.[0]?.externalHosts).toEqual(["https://api.vendor.com"]);
  });

  it("carries presentation — a kind's whole page must not come back inside the host's chrome", async () => {
    const row = {
      category: "app-specific",
      isActive: true,
      rendererType: "frame",
      rendererSource: "export default () => null;",
    };
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        ...row,
        typeKey: "page-cell",
        name: "Page cell",
        defaultConfig: { presentation: "page" },
      },
      { ...row, typeKey: "plain-cell", name: "Plain cell" },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells?.find((c) => c.key === "page-cell")?.presentation).toBe(
      "page"
    );
    expect(
      def.cells?.find((c) => c.key === "plain-cell")?.presentation
    ).toBeUndefined();
  });

  it("carries minSize — a Card without its floor can land in a grid too small", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "big-chart",
        name: "Big Chart",
        category: "app-specific",
        isActive: true,
        rendererType: "frame",
        rendererSource: "export default () => null;",
        minSize: { w: 4, h: 3 },
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells?.[0]?.minSize).toEqual({ w: 4, h: 3 });
  });

  /**
   * The MECHANISM round trip. This select had no `rendererType` filter and the
   * emitted payload no slot, so an `iframe` HTML Card exported, published, and
   * installed elsewhere as an ESM React cell (`defineCell`'s `"frame"` default)
   * and failed to mount — silently, at every hop.
   */
  it("carries rendererType so an iframe Card does not round-trip as a frame cell", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "html-brief",
        name: "HTML Brief",
        category: "app-specific",
        isActive: true,
        rendererType: "iframe",
        rendererSource: "<!doctype html><html></html>",
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells).toHaveLength(1);
    expect(def.cells?.[0]?.rendererType).toBe("iframe");
  });

  it("skips a builtin row rather than publishing host code as a frame cell", async () => {
    // `renderer_type` defaults to "builtin" on this table. A builtin's renderer
    // is HOST code keyed by name — nothing a package can reconstitute — so the
    // export declines to claim it instead of emitting it as a frame cell.
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "builtin-thing",
        name: "Builtin Thing",
        category: "app-specific",
        isActive: true,
        rendererType: "builtin",
        rendererSource: "whatever",
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells).toBeUndefined();
  });

  it("excludes a cell whose typeKey is package-namespaced (cell:<pkg>:<key> = installed, not authored)", async () => {
    rowsByTable.set(sentinel.widgetDefinitions, [
      {
        typeKey: "cell:some-package:widget",
        name: "Someone Else's Cell",
        category: "installed",
        isActive: true,
        rendererSource: "export default function Cell() { return null; }",
      },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells).toBeUndefined();
  });

  it("omits def.cells entirely when the workspace authored none", async () => {
    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.cells).toBeUndefined();
  });

  it("fails export rather than emitting a stale primary viewId", async () => {
    workspaceRow.ref.current = {
      id: "ws-1",
      name: "Broken",
      settings: {},
    };
    homeRow.ref.current = {
      id: "view-missing",
      body: "view",
      relation: "home",
      slot: "detail",
      title: "Gone",
    };

    await expect(
      workspaceToPackageDefinition({
        workspaceId: "ws-1",
        userId: "user-1",
      })
    ).rejects.toThrow(/workspace view not found/);
  });

  it("exports the space brief as a TEMPLATE (no instance ids) and its rules as package rules", async () => {
    workspaceRow.ref.current = {
      id: "ws-1",
      name: "Brand",
      settings: {
        onboarding: {
          purpose: "The brand's source of truth.",
          anchors: [
            {
              profileSlug: "brand-identity",
              role: "root",
              seedRef: "Brand",
              entityId: "e-1",
            },
          ],
          rules: [{ key: "assets-first", ruleId: "r-1" }],
        },
      },
    };
    rowsByTable.set(sentinel.skills, [
      {
        metadata: {
          rule: {
            intent: "Use approved assets first.",
            seed: { template: "brand-library", key: "assets-first", hash: "h" },
            scope: { kind: "workspace" },
            behaviours: [],
          },
        },
      },
      {
        metadata: {
          rule: {
            intent: "Never use stock photos",
            scope: { kind: "workspace" },
          },
        },
      },
      { metadata: {} },
    ]);

    const def = await workspaceToPackageDefinition({
      workspaceId: "ws-1",
      userId: "user-1",
    });

    expect(def.onboarding).toEqual({
      purpose: "The brand's source of truth.",
      anchors: [
        { profileSlug: "brand-identity", role: "root", seedRef: "Brand" },
      ],
    });
    expect(def.rules).toEqual([
      { key: "assets-first", intent: "Use approved assets first." },
      { key: "never-use-stock-photos", intent: "Never use stock photos" },
    ]);
  });
});
