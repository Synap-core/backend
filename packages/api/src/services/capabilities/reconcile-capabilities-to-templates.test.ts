/**
 * Tests for the capability-container membership self-heal in
 * `reconcileCapabilitiesToTemplates`.
 *
 * BUG: `capability-containers.addPart` carries a pod-scope authorization floor
 * (container's own `createdBy` or a pod admin, for a `workspaceId: null`
 * container). `create-from-definition.ts`'s `attachPart` calls it but SWALLOWS
 * a rejection (non-fatal — counted as `partsNotAttached`, never thrown). So a
 * non-owning teammate applying a template update that introduces a NEW tool to
 * an ALREADY-EXISTING pod-scoped container leaves that tool row created but
 * with NO `member_of` edge — and `capabilityDefinitionDrift` only diffs
 * SKILLS, so the orphan was invisible to reconcile entirely.
 *
 * Two layers of test:
 *  1. `missingToolMemberships` — the pure diff function (no DB).
 *  2. `reconcileCapabilitiesToTemplates` end-to-end with a mocked db + mocked
 *     collaborators — proves the missing-membership case actually drives a
 *     re-apply through the SAME governed `createCapabilityFromDefinition`
 *     door (never a raw `links` insert), and that a container with complete
 *     membership is a true no-op (idempotent).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { missingToolMemberships } from "./reconcile-capabilities-to-templates.js";

// ── missingToolMemberships (pure) ────────────────────────────────────────────

describe("missingToolMemberships", () => {
  it("reports no missing tools when every declared tool is a member", () => {
    expect(
      missingToolMemberships(
        [{ name: "toolA" }, { name: "toolB" }],
        new Set(["toolA", "toolB"])
      )
    ).toEqual([]);
  });

  it("reports a declared tool with no member_of edge", () => {
    expect(
      missingToolMemberships(
        [{ name: "toolA" }, { name: "toolB" }],
        new Set(["toolA"])
      )
    ).toEqual(["toolB"]);
  });

  it("skips a tool name carrying an unresolved {{param}} placeholder", () => {
    // Same convention as capabilityDefinitionDrift's skill-name skip: a live
    // row's name was interpolated at install time, so it can never be matched
    // by exact template name here — reporting it "missing" would be a false
    // positive that could mint a junk re-apply.
    expect(
      missingToolMemberships([{ name: "{{provider}}_search" }], new Set())
    ).toEqual([]);
  });

  it("is a true no-op (empty) when there are no declared tools", () => {
    expect(missingToolMemberships([], new Set(["toolA"]))).toEqual([]);
  });
});

// ── reconcileCapabilitiesToTemplates (mocked db + collaborators) ────────────

interface Row {
  [key: string]: unknown;
}

// `vi.mock` factories run during module-graph resolution, BEFORE the test
// file's own top-level statements execute (imports always resolve before a
// module's body runs) — so every value a factory closes over, AND every
// value needed to build that value, must come from `vi.hoisted`, which runs
// ahead of even the file's own imports. Table identity is compared against
// the schema module's exports, imported here too — `vi.hoisted`'s callback
// can't reference an import binding directly (imports haven't run yet at that
// point), so it imports the schema module itself via a dynamic `import()`.
const {
  state,
  dbMock,
  loadCapabilityTemplate,
  createCapabilityFromDefinition,
} = vi.hoisted(() => {
  const state: {
    containersRows: Row[];
    memberSkillLinkRows: Row[];
    installedSkillRows: Row[];
    memberToolRows: Row[];
    wayRows: Row[];
    updateCalls: Array<{ table: unknown; set: unknown }>;
  } = {
    containersRows: [],
    memberSkillLinkRows: [],
    installedSkillRows: [],
    memberToolRows: [],
    wayRows: [],
    updateCalls: [],
  };

  // Lazily resolved (only read the first time a query actually runs, well
  // after the schema module has loaded) so this dodges the same hoisting
  // constraint that forced `dbMock` itself in here.
  let schema: {
    capabilities: unknown;
    skills: unknown;
    tools: unknown;
    links: unknown;
  } | null = null;
  async function getSchema() {
    if (!schema) {
      schema = (await import("@synap/database/schema")) as never;
    }
    return schema!;
  }

  function resolveSelect(
    table: unknown,
    joined: unknown,
    s: {
      capabilities: unknown;
      skills: unknown;
      tools: unknown;
      links: unknown;
    }
  ): Row[] {
    if (table === s.capabilities) return state.containersRows;
    if (table === s.links && joined === s.tools) return state.memberToolRows;
    if (table === s.links && !joined) return state.memberSkillLinkRows;
    if (table === s.skills) return state.installedSkillRows;
    if (table === s.tools) return state.wayRows;
    return [];
  }

  const dbMock = {
    select(_cols?: unknown) {
      const chain: {
        _table?: unknown;
        _joined?: unknown;
        from: (table: unknown) => typeof chain;
        innerJoin: (table: unknown) => typeof chain;
        where: (cond: unknown) => Promise<Row[]>;
        then: (
          resolve: (rows: Row[]) => unknown,
          reject: (err: unknown) => unknown
        ) => Promise<unknown>;
      } = {
        from(table: unknown) {
          chain._table = table;
          return chain;
        },
        innerJoin(table: unknown) {
          chain._joined = table;
          return chain;
        },
        where(_cond: unknown) {
          return getSchema().then((s) =>
            resolveSelect(chain._table, chain._joined, s)
          );
        },
        then(resolve, reject) {
          return getSchema()
            .then((s) => resolveSelect(chain._table, chain._joined, s))
            .then(resolve, reject);
        },
      };
      return chain;
    },
    update(table: unknown) {
      return {
        set(setObj: unknown) {
          return {
            where(_cond: unknown) {
              state.updateCalls.push({ table, set: setObj });
              return Promise.resolve();
            },
          };
        },
      };
    },
  };

  return {
    state,
    dbMock,
    loadCapabilityTemplate: vi.fn(),
    createCapabilityFromDefinition: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: dbMock };
});

import { DRIFT_COMPARATOR_VERSION } from "./capability-drift.js";

vi.mock("./catalog-cache-query.js", () => ({
  queryCatalogCache: vi.fn().mockResolvedValue([]),
}));

// PARTIAL mock: the two DB-touching doors are stubbed, but `deriveToolVerbs` /
// `GRANT_DEFAULT_EXEC_MODE` are the REAL pure projection the verb-catalog drift
// check diffs against — stubbing them would compare the reconcile to a fiction.
// (A total `() => ({...})` factory here also silently broke the moment the
// reconcile imported anything new from this module.)
vi.mock("./create-from-definition.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./create-from-definition.js")>();
  return {
    ...actual,
    loadCapabilityTemplate: (...args: unknown[]) =>
      loadCapabilityTemplate(...args),
    createCapabilityFromDefinition: (...args: unknown[]) =>
      createCapabilityFromDefinition(...args),
  };
});

describe("reconcileCapabilitiesToTemplates — tool membership self-heal", () => {
  const container: Row = {
    id: "container-1",
    name: "Test Capability",
    createdBy: "user-1",
    workspaceId: null,
    metadata: { templateKey: "tmpl-key", contentHash: "old-hash" },
  };

  const templateDef = {
    key: "tmpl-key",
    name: "Test Capability",
    updatePolicy: "auto" as const,
    contentHash: "new-hash", // differs from stored → bypasses the fast path
    tools: [{ name: "toolA" }],
    skills: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.containersRows = [container];
    state.memberSkillLinkRows = [];
    state.installedSkillRows = [];
    state.memberToolRows = [];
    state.updateCalls.length = 0;
    loadCapabilityTemplate.mockResolvedValue(templateDef);
    createCapabilityFromDefinition.mockResolvedValue(undefined);
  });

  it("repairs a tool that exists with no member_of edge — re-applies through createCapabilityFromDefinition", async () => {
    // toolA is declared by the template but NOT in the member_of graph — the
    // exact shape `attachPart`'s swallowed authorization rejection leaves
    // behind.
    state.memberToolRows = [];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.applied).toHaveLength(1);
    expect(report.applied[0]!.reason).toContain(
      "missingToolMembership=[toolA]"
    );
    expect(report.conflicts).toHaveLength(0);
    expect(report.skipped).toHaveLength(0);
  });

  it("applies a template that only moved a method's credentialRef", async () => {
    loadCapabilityTemplate.mockResolvedValue({
      ...templateDef,
      tools: [
        {
          name: "toolA",
          methods: [{ key: "app", credentialRef: "code-host://github" }],
        },
      ],
    });
    state.memberToolRows = [{ id: "a1", name: "toolA" }];
    state.wayRows = [
      { methodOf: "a1", authMethod: "app", credentialRef: "nango://github" },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.applied[0]!.reason).toContain("toolDeclarationDrift=[toolA]");
    state.wayRows = [];
  });

  it("is a no-op when every declared tool already has a member_of edge (idempotent)", async () => {
    state.memberToolRows = [{ name: "toolA" }];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
    expect(report.applied).toHaveLength(0);
    expect(report.skipped).toHaveLength(1);
    expect(report.skipped[0]!.reason).toBe("no drift");
  });
});

/**
 * The stamp must be EARNED. `contentHash` is what the fast path trusts to skip a
 * container entirely, so a hash stamped by a comparator that could not see a
 * field is not evidence about that field — it is a self-certifying miss (how
 * `intent` reached zero pods). The stamp therefore carries the comparator
 * version that cleared it, and the fast path honours it only for the current one.
 */
describe("reconcileCapabilitiesToTemplates — earned contentHash stamp", () => {
  const templateDef = {
    key: "tmpl-key",
    name: "Test Capability",
    updatePolicy: "auto" as const,
    contentHash: "hash-v1",
    tools: [{ name: "toolA" }],
    skills: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.memberSkillLinkRows = [];
    state.installedSkillRows = [];
    state.memberToolRows = [{ name: "toolA" }];
    state.updateCalls.length = 0;
    loadCapabilityTemplate.mockResolvedValue(templateDef);
    createCapabilityFromDefinition.mockResolvedValue(undefined);
  });

  it("does NOT fast-path a matching hash stamped by an older comparator", async () => {
    state.containersRows = [
      {
        id: "container-1",
        name: "Test Capability",
        createdBy: "user-1",
        workspaceId: null,
        // Hash matches the template, but no comparator version — i.e. cleared
        // by a comparator that did not read today's field set.
        metadata: { templateKey: "tmpl-key", contentHash: "hash-v1" },
      },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped[0]!.reason).toBe("no drift");
    const stamped = state.updateCalls[0]!.set as {
      metadata: Record<string, unknown>;
    };
    expect(stamped.metadata.comparatorVersion).toBe(DRIFT_COMPARATOR_VERSION);
  });

  it("DOES fast-path a matching hash stamped by the current comparator", async () => {
    state.containersRows = [
      {
        id: "container-1",
        name: "Test Capability",
        createdBy: "user-1",
        workspaceId: null,
        metadata: {
          templateKey: "tmpl-key",
          contentHash: "hash-v1",
          comparatorVersion: DRIFT_COMPARATOR_VERSION,
        },
      },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped[0]!.reason).toBe("up to date (contentHash match)");
    expect(state.updateCalls).toHaveLength(0);
  });

  it("detects a template that only ADDED an intent to a verb (the shipped miss)", async () => {
    loadCapabilityTemplate.mockResolvedValue({
      ...templateDef,
      contentHash: "hash-v2",
      skills: [
        {
          name: "gmail_send",
          kind: "declarative",
          requires: ["toolA"],
          parameters: {},
          intent: "send_message",
        },
      ],
    });
    state.containersRows = [
      {
        id: "container-1",
        name: "Test Capability",
        createdBy: "user-1",
        workspaceId: null,
        metadata: { templateKey: "tmpl-key", contentHash: "hash-v1" },
      },
    ];
    // The live skill row matches the definition on every projected field — the
    // ONLY difference is on the tool's verb catalog, which is where intent lives.
    state.memberSkillLinkRows = [{ fromId: "skill-1" }];
    state.installedSkillRows = [
      {
        name: "gmail_send",
        providerSpec: null,
        parameters: {},
        code: null,
        description: null,
        kind: "declarative",
        scope: "pod",
        category: null,
        agentTypes: null,
        executionMode: "sync",
        timeoutSeconds: 30,
      },
    ];
    state.memberToolRows = [
      {
        name: "toolA",
        capabilityCatalog: [
          {
            id: "gmail_send",
            label: "gmail_send",
            kind: "action",
            argsSchema: {},
            govDefault: "propose",
          },
        ],
      },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied).toHaveLength(1);
    expect(report.applied[0]!.reason).toContain("verbCatalogDrift=[toolA]");
    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
  });

  it("applies a template that only ADDED tools[].metadata defaults — never stamps it clean", async () => {
    loadCapabilityTemplate.mockResolvedValue({
      ...templateDef,
      contentHash: "hash-v2",
      tools: [
        {
          name: "toolA",
          metadata: {
            sync: { enabled: true, kinds: { event: { windowDays: 90 } } },
          },
        },
      ],
    });
    state.containersRows = [
      {
        id: "container-1",
        name: "Test Capability",
        createdBy: "user-1",
        workspaceId: null,
        metadata: {
          templateKey: "tmpl-key",
          contentHash: "hash-v1",
          comparatorVersion: DRIFT_COMPARATOR_VERSION,
        },
      },
    ];
    // Skills and verb catalog already converged; the live tool carries runtime
    // state but none of the template's new defaults.
    state.memberToolRows = [
      { name: "toolA", metadata: { discord: { channel: "c1" } } },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped).toHaveLength(0);
    expect(report.applied).toHaveLength(1);
    expect(report.applied[0]!.reason).toContain("toolMergeDrift=[toolA]");
    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
  });

  it("a user override of a declared tool default is not drift — no re-apply", async () => {
    loadCapabilityTemplate.mockResolvedValue({
      ...templateDef,
      contentHash: "hash-v2",
      tools: [{ name: "toolA", metadata: { sync: { enabled: true } } }],
    });
    state.containersRows = [
      {
        id: "container-1",
        name: "Test Capability",
        createdBy: "user-1",
        workspaceId: null,
        metadata: { templateKey: "tmpl-key", contentHash: "hash-v1" },
      },
    ];
    state.memberToolRows = [
      { name: "toolA", metadata: { sync: { enabled: false } } },
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped[0]!.reason).toBe("no drift");
    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
  });
});

/**
 * The container's COMPUTER BLOCKS (`metadata.computer`) are template-declared
 * config the reconcile must converge. Live, 2026-11-10: media-ffmpeg gained the
 * `range-cut` recipe; the reconcile diffed skills/tools/verbs (no drift),
 * stamped the NEW contentHash over the OLD blocks, and the fast path then
 * skipped the container for good: the pod said "up to date", an installation
 * update found nothing to ask for, and a range-cut run was refused.
 */
describe("reconcileCapabilitiesToTemplates — computer blocks", () => {
  const recipe = (name: string) => ({ name, params: {}, steps: [] });
  const oldBlocks = {
    placement: { runsOn: ["computer"] },
    install: { darwin: [{ run: ["brew", "install", "ffmpeg-full"] }] },
    recipes: [recipe("audio-extract")],
  };
  const newBlocks = {
    ...oldBlocks,
    recipes: [recipe("audio-extract"), recipe("range-cut")],
  };
  const ffmpegDef = (blocks: Record<string, unknown>, contentHash: string) => ({
    key: "media-ffmpeg",
    name: "ffmpeg on your computer",
    updatePolicy: "auto" as const,
    contentHash,
    tools: [],
    skills: [],
    ...blocks,
  });
  const container = (metadata: Record<string, unknown>): Row => ({
    id: "container-ffmpeg",
    name: "ffmpeg on your computer",
    createdBy: "user-1",
    workspaceId: null,
    metadata: { templateKey: "media-ffmpeg", ...metadata },
  });
  const stampedMetadata = () =>
    (state.updateCalls.at(-1)!.set as { metadata: Record<string, unknown> })
      .metadata;

  beforeEach(() => {
    vi.clearAllMocks();
    state.memberSkillLinkRows = [];
    state.installedSkillRows = [];
    state.memberToolRows = [];
    state.updateCalls.length = 0;
    createCapabilityFromDefinition.mockResolvedValue(undefined);
  });

  it("the live shape: the new hash already stamped by v14 over the old blocks → the new blocks land", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef(newBlocks, "h-new"));
    state.containersRows = [
      container({
        contentHash: "h-new",
        comparatorVersion: 14,
        computer: oldBlocks,
        mode: "kept",
      }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied.map((a) => a.reason)).toEqual([
      "reconciled: computerBlocks",
    ]);
    const m = stampedMetadata();
    expect(
      (m.computer as { recipes: Array<{ name: string }> }).recipes.map(
        (r) => r.name
      )
    ).toEqual(["audio-extract", "range-cut"]);
    expect(m.contentHash).toBe("h-new");
    expect(m.comparatorVersion).toBe(DRIFT_COMPARATOR_VERSION);
    expect(m.mode).toBe("kept");
    // Only the pod's definition moved: nothing was re-applied.
    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
  });

  it("a catalog edit that only changes the blocks (new hash) stamps the new blocks, never the old", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef(newBlocks, "h-new"));
    state.containersRows = [
      container({
        contentHash: "h-old",
        comparatorVersion: DRIFT_COMPARATOR_VERSION,
        computer: oldBlocks,
      }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    await reconcileCapabilitiesToTemplates({ personAsked: true });

    expect(stampedMetadata().computer).toEqual(newBlocks);
  });

  it.each([
    ["the blocks", { ...newBlocks }, "drifted=[computerBlocks]"],
    [
      "the settings",
      { ...oldBlocks, metadata: { mode: "new" } },
      "drifted=[settings]",
    ],
    ["what it fills", { ...oldBlocks, fills: ["chat"] }, "drifted=[settings]"],
  ])(
    "a new version that only changes %s waits for a yes: a start writes nothing",
    async (_what, change, reason) => {
      loadCapabilityTemplate.mockResolvedValue(ffmpegDef(change, "h-new"));
      state.containersRows = [
        container({
          contentHash: "h-old",
          comparatorVersion: DRIFT_COMPARATOR_VERSION,
          computer: oldBlocks,
          mode: "old",
        }),
      ];
      const { reconcileCapabilitiesToTemplates } =
        await import("./reconcile-capabilities-to-templates.js");

      const start = await reconcileCapabilitiesToTemplates();
      expect(start.updatesAvailable.map((u) => u.reason)).toEqual([reason]);
      expect(start.applied).toEqual([]);
      expect(state.updateCalls).toHaveLength(0);

      const yes = await reconcileCapabilitiesToTemplates({
        applyNotifyPolicy: true,
      });
      expect(yes.applied).toHaveLength(1);
      expect(yes.updatesAvailable).toEqual([]);
      expect(stampedMetadata().contentHash).toBe("h-new");
    }
  );

  it("a new version that changes nothing here is only noted by a start", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef(oldBlocks, "h-new"));
    state.containersRows = [
      container({ contentHash: "h-old", computer: oldBlocks }),
    ];
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const start = await reconcileCapabilitiesToTemplates();
    expect(start.updatesAvailable).toEqual([]);
    expect(stampedMetadata().contentHash).toBe("h-new");
  });

  it("a dry run reports the blocks and writes nothing", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef(newBlocks, "h-new"));
    state.containersRows = [
      container({ contentHash: "h-new", computer: oldBlocks }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({ dryRun: true });

    expect(report.applied.map((a) => a.reason)).toEqual([
      "would reconcile: computerBlocks",
    ]);
    expect(state.updateCalls).toHaveLength(0);
  });

  it("the stamp after a re-apply keeps the new blocks (never the pre-apply ones)", async () => {
    // A skill drift sends it through the applier; the stamp that follows
    // spreads the metadata read BEFORE the apply, which still holds the old
    // blocks.
    loadCapabilityTemplate.mockResolvedValue({
      ...ffmpegDef(newBlocks, "h-new"),
      skills: [{ name: "ffmpeg_probe", kind: "declarative", parameters: {} }],
    });
    state.containersRows = [
      container({ contentHash: "h-old", computer: oldBlocks }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.applied[0]!.reason).toContain("missing=[ffmpeg_probe]");
    expect(stampedMetadata().computer).toEqual(newBlocks);
  });

  it("CONTROL: blocks equal to the stored ones (key order aside) are no drift", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef(newBlocks, "h-new"));
    const reordered = {
      recipes: newBlocks.recipes,
      install: newBlocks.install,
      placement: newBlocks.placement,
    };
    state.containersRows = [
      container({ contentHash: "h-new", computer: reordered }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped[0]!.reason).toBe("no drift");
    expect(report.applied).toHaveLength(0);
  });

  it("CONTROL: a definition with no computer blocks leaves a stored block alone", async () => {
    loadCapabilityTemplate.mockResolvedValue(ffmpegDef({}, "h-new"));
    state.containersRows = [
      container({ contentHash: "h-old", computer: oldBlocks }),
    ];

    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.skipped[0]!.reason).toBe("no drift");
    expect(stampedMetadata().computer).toEqual(oldBlocks);
  });
});

/**
 * A paramless reconcile must never re-apply a template that bakes an
 * install-time `{{param}}` on ANY field the applier writes — not only in skill
 * NAMES. unipile-linkedin's names are plain while its code bakes the account
 * id: the names-only gate re-applied it with `{}`, blanking the code, and then
 * STAMPED the container converged.
 */
describe("reconcileCapabilitiesToTemplates — install-time params beyond skill names", () => {
  const container: Row = {
    id: "container-1",
    name: "Test Capability",
    createdBy: "user-1",
    workspaceId: null,
    metadata: { templateKey: "tmpl-key", contentHash: "old-hash" },
  };
  const withSkillCode = (code: string) => ({
    key: "tmpl-key",
    name: "Test Capability",
    updatePolicy: "auto" as const,
    contentHash: "new-hash",
    tools: [{ name: "toolA" }],
    skills: [{ name: "acct_sync", kind: "code", code }],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    state.containersRows = [container];
    state.memberSkillLinkRows = [];
    state.installedSkillRows = [];
    state.memberToolRows = [{ name: "toolA" }];
    state.updateCalls.length = 0;
    createCapabilityFromDefinition.mockResolvedValue(undefined);
  });

  it("a param in skill CODE behind a plain name → manual re-apply, never a {} re-apply, never a stamp", async () => {
    loadCapabilityTemplate.mockResolvedValue(
      withSkillCode("const id = '{{accountId}}';")
    );
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
    expect(report.applied).toHaveLength(0);
    expect(report.updatesAvailable).toHaveLength(1);
    expect(report.updatesAvailable[0]!.reason).toContain(
      'skill "acct_sync" code {{accountId}}'
    );
    expect(
      state.updateCalls,
      "a manual-re-apply verdict stamps nothing"
    ).toEqual([]);
  });

  it("a param in a tool's CONFIG → manual re-apply", async () => {
    loadCapabilityTemplate.mockResolvedValue({
      ...withSkillCode("return 1;"),
      tools: [{ name: "toolA", config: { baseUrl: "https://{{host}}" } }],
    });
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
    expect(report.updatesAvailable[0]!.reason).toContain(
      'tool "toolA" config {{host}}'
    );
  });

  it("CONTROL: a {{vault:<ref>}} (resolvable on every apply) still auto-reconciles", async () => {
    loadCapabilityTemplate.mockResolvedValue(
      withSkillCode("secrets.get('{{vault:tokenSecret}}')")
    );
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.applied).toHaveLength(1);
    expect(report.updatesAvailable).toHaveLength(0);
  });
});

/**
 * A skill that would start running on the person's computer (box mode) is never
 * an automatic update: the template's own `updatePolicy` does not matter. The
 * installed row may be unapproved (so the approved-skill hold does not catch
 * it), which is exactly the case the box rule exists for.
 */
describe("reconcileCapabilitiesToTemplates — a skill moving to box waits for the owner", () => {
  const container: Row = {
    id: "container-1",
    name: "Test Capability",
    createdBy: "user-1",
    workspaceId: null,
    metadata: { templateKey: "tmpl-key", contentHash: "old-hash" },
  };
  const boxSkill = {
    name: "crunch",
    kind: "code",
    code: "print(1)",
    executionMode: "box",
    metadata: { box: { language: "python" } },
  };
  const template = (skill: Record<string, unknown>) => ({
    key: "tmpl-key",
    name: "Test Capability",
    updatePolicy: "auto" as const,
    contentHash: "new-hash",
    tools: [{ name: "toolA" }],
    skills: [skill],
  });
  const installed = (executionMode: string) => ({
    id: "skill-1",
    name: "crunch",
    kind: "code",
    code: "print(1)",
    executionMode,
    approved: false,
    metadata: executionMode === "box" ? { box: BOX_NORMALISED } : null,
  });
  const BOX_NORMALISED = {
    language: "python",
    entrypoint: "main.py",
    packages: [],
    hosts: [],
    limits: {
      wallSeconds: 900,
      cpus: 2,
      memoryMb: 2048,
      diskMb: 8192,
      outMb: 200,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.containersRows = [container];
    state.memberSkillLinkRows = [{ fromId: "skill-1" }];
    state.memberToolRows = [{ name: "toolA" }];
    state.updateCalls.length = 0;
    createCapabilityFromDefinition.mockResolvedValue(undefined);
  });

  it("sync -> box under updatePolicy auto is held, never applied", async () => {
    state.installedSkillRows = [installed("sync")];
    loadCapabilityTemplate.mockResolvedValue(template(boxSkill));
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).not.toHaveBeenCalled();
    expect(report.applied).toHaveLength(0);
    expect(report.updatesAvailable).toHaveLength(1);
    expect(report.updatesAvailable[0]!.reason).toContain(
      "crunch run on your computer in a box"
    );
  });

  it("the owner's Apply updates (applyNotifyPolicy) lands it", async () => {
    state.installedSkillRows = [installed("sync")];
    loadCapabilityTemplate.mockResolvedValue(template(boxSkill));
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      applyNotifyPolicy: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.applied).toHaveLength(1);
  });

  it("CONTROL: a skill already in box mode that drifts (new code) still auto-reconciles", async () => {
    state.installedSkillRows = [installed("box")];
    loadCapabilityTemplate.mockResolvedValue(
      template({ ...boxSkill, code: "print(2)" })
    );
    const { reconcileCapabilitiesToTemplates } =
      await import("./reconcile-capabilities-to-templates.js");
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(createCapabilityFromDefinition).toHaveBeenCalledTimes(1);
    expect(report.updatesAvailable).toHaveLength(0);
  });
});
