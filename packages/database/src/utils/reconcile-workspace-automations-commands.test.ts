/**
 * Behavioral test for the automation + command reconcile steps added to
 * `reconcileWorkspaceFromDefinition` (Wave 1 of the report-automation one-door).
 *
 * This drives the REAL door with a definition carrying ONLY `flowAutomations`
 * and `commands` (no profiles/views/links), against a mocked `client-pg`. With
 * no profiles, every other door step is a pure no-op (the profile loop is empty
 * and `resolvePropertyTargetProfiles` early-returns before any DB access), so
 * the only DB writes this exercises are the two steps under test — we assert on
 * the exact rows the door would insert/update and on the returned report.
 *
 * Not a vacuous pass: the assertions read the CAPTURED write payloads, so if the
 * decision (create / overwrite-on-drift / skip) or the hash stamping regressed,
 * these fail.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { vi } from "vitest";
import { createHash } from "node:crypto";
import type { FlowDefinition } from "../schema/automations.js";

// ── Mutable mock state (mirrors persist-assistant-reply.test.ts pattern) ──────
type Row = Record<string, unknown> | undefined;
let existingAutomation: Row = undefined;
let existingCommandTitles: string[] = [];
let existingRelationDefSlugs: string[] = [];
/** The space's inbound webhook sources the binder's lookup returns. */
let inboundSources: Array<Record<string, unknown>> = [];
const captured: {
  inserts: Array<Record<string, unknown>>;
  updates: Array<Record<string, unknown>>;
  /** `starter` rows removed by the flow's sync (`syncPlaybookRunStarters`). */
  deletes: number;
} = { inserts: [], updates: [], deletes: 0 };

vi.mock("../client-pg.js", () => {
  const db = {
    query: {
      workspaces: { findFirst: async () => ({ id: "ws-1", settings: {} }) },
      automations: { findFirst: async () => existingAutomation },
      intelligenceCommands: {
        findMany: async () => existingCommandTitles.map((title) => ({ title })),
      },
      // RelationDefRepository.list() → findMany; .create() → findFirst (dedup).
      relationDefs: {
        findMany: async () =>
          existingRelationDefSlugs.map((slug) => ({ slug })),
        findFirst: async () => undefined,
      },
      views: { findMany: async () => [] },
    },
    // The webhook source binder's lookup (webhook-source-declaration.ts).
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => inboundSources }),
        // The pod's content language, read before the merge: none here.
        orderBy: () => ({ limit: async () => [] }),
      }),
    }),
    // `.values(v)` is awaited directly by the commands step, chained with
    // `.returning()` by RelationDefRepository and with
    // `.onConflictDoNothing().returning()` by `insertAutomation` — support all:
    // a thenable that also carries those methods.
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        captured.inserts.push(v);
        const rows = [{ id: "new-id", ...v }];
        const p = Promise.resolve(rows) as Promise<unknown[]> & {
          returning: () => Promise<unknown[]>;
          onConflictDoNothing: () => unknown;
        };
        p.returning = async () => rows;
        p.onConflictDoNothing = () => p;
        return p;
      },
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: () => {
          captured.updates.push(v);
          const rows = [{ id: "upd-id", ...v }];
          const p = Promise.resolve(rows) as Promise<unknown[]> & {
            returning: () => Promise<unknown[]>;
          };
          p.returning = async () => rows;
          return p;
        },
      }),
    }),
  };
  Object.assign(db, {
    delete: () => ({
      where: async () => {
        captured.deletes += 1;
        return [];
      },
    }),
  });
  return { getDb: async () => db, sql: {} };
});

// The record of what a package gave a space has its own suite, on a database.
vi.mock("./template-given.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./template-given.js")>()),
  recordTemplateGiven: async () => undefined,
}));

const { reconcileWorkspaceFromDefinition, automationSeedHash } =
  await import("./reconcile-workspace-from-definition.js");

// ── Fixtures ──────────────────────────────────────────────────────────────────
const FLOW: FlowDefinition = {
  nodes: [
    {
      id: "trigger",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label: "Start", config: {} },
    },
  ],
  edges: [],
};

const AUTO = {
  name: "Generate report",
  description: "The report automation",
  triggerType: "manual" as const,
  triggerConfig: {},
  flowDefinition: FLOW as unknown as {
    nodes: unknown[];
    edges: unknown[];
    precondition?: string;
  },
  status: "active" as const,
};

/** The door's seed hash (this IS the contract). */
const seedHashOf = (auto: typeof AUTO): string =>
  automationSeedHash(auto.flowDefinition, auto.description);

async function runWith(definition: Record<string, unknown>, dryRun = false) {
  return reconcileWorkspaceFromDefinition({
    accepted: "install",
    seedAutomations: true,
    workspaceId: "ws-1",
    userId: "user-1",
    definition,
    dryRun,
  });
}

beforeEach(() => {
  existingAutomation = undefined;
  existingCommandTitles = [];
  existingRelationDefSlugs = [];
  inboundSources = [];
  captured.inserts = [];
  captured.updates = [];
  captured.deletes = 0;
});

describe("reconcile: automations (version-aware)", () => {
  it("absent → creates the automation, stamping seedVersion = content hash", async () => {
    existingAutomation = undefined;
    const report = await runWith({ flowAutomations: [AUTO] });

    expect(report.automations.created).toEqual(["Generate report"]);
    expect(report.automations.updated).toEqual([]);
    expect(report.automations.skipped).toEqual([]);

    expect(captured.updates).toHaveLength(0);
    expect(captured.inserts).toHaveLength(1);
    const row = captured.inserts[0];
    expect(row.name).toBe("Generate report");
    expect(row.status).toBe("active");
    expect(row.flowDefinition).toEqual(FLOW);
    expect((row.metadata as { seedVersion: string }).seedVersion).toBe(
      seedHashOf(AUTO)
    );
  });

  it("a created automation says which package installed it; an existing one is not re-stamped", async () => {
    const run = () =>
      reconcileWorkspaceFromDefinition({
        accepted: "install",
        seedAutomations: true,
        workspaceId: "ws-1",
        userId: "user-1",
        definition: { flowAutomations: [AUTO] },
        installedByPackage: "grants",
      });
    await run();
    expect(captured.inserts[0]!.metadata).toEqual({
      createdVia: "template",
      seedVersion: seedHashOf(AUTO),
      installedByPackage: "grants",
    });

    existingAutomation = {
      id: "auto-1",
      version: 1,
      metadata: { seedVersion: "old", installedByPackage: "first" },
    };
    await run();
    expect(captured.updates[0]!.metadata).toMatchObject({
      installedByPackage: "first",
    });

    // No package named: no stamp.
    captured.inserts = [];
    existingAutomation = undefined;
    await runWith({ flowAutomations: [AUTO] });
    expect(captured.inserts[0]!.metadata).not.toHaveProperty(
      "installedByPackage"
    );
  });

  it("a seeded cron automation with no declared status is born active with its next slot", async () => {
    existingAutomation = undefined;
    captured.inserts = [];
    const { status: _none, ...undeclared } = AUTO;
    await runWith({
      flowAutomations: [
        {
          ...undeclared,
          triggerType: "cron",
          triggerConfig: { expression: "0 9 * * *" },
        },
      ],
    });
    const row = captured.inserts[0]!;
    expect(row.status).toBe("active");
    expect(row.nextRunAt).toBeInstanceOf(Date);
  });

  it("stored hash differs → overwrites flow, merges metadata, bumps version", async () => {
    existingAutomation = {
      id: "auto-1",
      version: 3,
      // A pre-existing hash that will not match + sibling metadata that MUST survive.
      metadata: {
        seedVersion: "deadbeef",
        tags: ["keep-me"],
        createdVia: "template",
      },
    };
    const report = await runWith({ flowAutomations: [AUTO] });

    expect(report.automations.updated).toEqual(["Generate report"]);
    expect(report.automations.created).toEqual([]);
    expect(report.automations.skipped).toEqual([]);

    expect(captured.inserts).toHaveLength(0);
    expect(captured.updates).toHaveLength(1);
    const upd = captured.updates[0];
    expect(upd.flowDefinition).toEqual(FLOW);
    expect(upd.version).toBe(4); // (3 ?? 1) + 1
    const meta = upd.metadata as Record<string, unknown>;
    expect(meta.seedVersion).toBe(seedHashOf(AUTO));
    // Never clobber the rest of the metadata bag.
    expect(meta.tags).toEqual(["keep-me"]);
    expect(meta.createdVia).toBe("template");
  });

  it("the flow it writes or overwrites keeps its playbook's starter rows in step", async () => {
    const OLD_PB = "11111111-1111-4111-8111-111111111111";
    const NEW_PB = "22222222-2222-4222-8222-222222222222";
    const runs = (playbookId: string) => ({
      nodes: [{ id: "run", type: "playbook_run", data: { playbookId } }],
      edges: [],
    });
    const starting = { ...AUTO, flowDefinition: runs(NEW_PB) };

    // Created: its starter row, written for the new row.
    await runWith({ flowAutomations: [starting] });
    expect(captured.inserts).toContainEqual([
      { playbookId: NEW_PB, automationId: "new-id", role: "starter" },
    ]);
    expect(captured.deletes).toBe(0);

    // Overwritten on drift: the new flow's row, and the old flow's removed.
    captured.inserts = [];
    existingAutomation = {
      id: "auto-1",
      version: 1,
      metadata: { seedVersion: "deadbeef" },
      flowDefinition: runs(OLD_PB),
    };
    await runWith({ flowAutomations: [starting] });
    expect(captured.inserts).toEqual([
      [{ playbookId: NEW_PB, automationId: "auto-1", role: "starter" }],
    ]);
    expect(captured.deletes).toBe(1);
  });

  it("MIGRATION: a legacy int seedVersion (5) differs from any hash → overwrites (self-heals the v5 freeze)", async () => {
    existingAutomation = {
      id: "auto-1",
      version: 1,
      metadata: { seedVersion: 5 }, // the frozen int, as shipped
    };
    const report = await runWith({ flowAutomations: [AUTO] });

    expect(report.automations.updated).toEqual(["Generate report"]);
    expect(captured.updates).toHaveLength(1);
    const upd = captured.updates[0];
    expect(upd.version).toBe(2); // (1 ?? 1) + 1
    expect((upd.metadata as { seedVersion: string }).seedVersion).toBe(
      seedHashOf(AUTO)
    );
    // The load-bearing assertion: 5 (number) is never equal to the hex hash.
    expect((upd.metadata as { seedVersion: unknown }).seedVersion).not.toBe(5);
  });

  it("stored hash equals → skips (no write)", async () => {
    existingAutomation = {
      id: "auto-1",
      version: 7,
      metadata: { seedVersion: seedHashOf(AUTO) },
    };
    const report = await runWith({ flowAutomations: [AUTO] });

    expect(report.automations.skipped).toEqual(["Generate report"]);
    expect(report.automations.created).toEqual([]);
    expect(report.automations.updated).toEqual([]);
    expect(captured.inserts).toHaveLength(0);
    expect(captured.updates).toHaveLength(0);
  });

  it("dryRun → reports the create decision but writes nothing", async () => {
    existingAutomation = undefined;
    const report = await runWith({ flowAutomations: [AUTO] }, true);
    expect(report.automations.created).toEqual(["Generate report"]);
    expect(captured.inserts).toHaveLength(0);
    expect(captured.updates).toHaveLength(0);
  });

  it("the seed hash changes when the flow (or description) changes", () => {
    const other = { ...AUTO, description: "a different description" };
    expect(seedHashOf(other)).not.toBe(seedHashOf(AUTO));
  });
});

// ── 0362: a template's automation declaring an inbound webhook source ────────
// binds like the API's automation insert door does (webhook-source-
// declaration.ts): to the space's source of that name when a person created
// one, never creating one; a malformed declaration is refused and reported.
describe("reconcile: a declared inbound webhook source binds at install", () => {
  const SOURCE_ID = "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a";
  const HOOK = {
    ...AUTO,
    name: "Record GitHub PRs",
    triggerType: "webhook" as const,
    triggerConfig: { webhookSource: { name: "GitHub" } },
  };

  it("the space has the source → inserted bound to it, the declaration kept", async () => {
    inboundSources = [{ id: SOURCE_ID, name: "GitHub", workspaceId: "ws-1" }];
    const report = await runWith({ flowAutomations: [HOOK] });
    expect(report.automations.created).toEqual(["Record GitHub PRs"]);
    expect(captured.inserts[0]!.triggerConfig).toEqual({
      webhookSource: { name: "GitHub" },
      webhookSubscriptionId: SOURCE_ID,
    });
  });

  it("no such source yet → inserted as declared (a person creating it binds it then)", async () => {
    const report = await runWith({ flowAutomations: [HOOK] });
    expect(report.automations.created).toEqual(["Record GitHub PRs"]);
    expect(captured.inserts[0]!.triggerConfig).toEqual({
      webhookSource: { name: "GitHub" },
    });
  });

  it("a malformed declaration is refused and reported, never inserted", async () => {
    const report = await runWith({
      flowAutomations: [
        { ...HOOK, triggerConfig: { webhookSource: { name: "" } } },
      ],
    });
    expect(captured.inserts).toHaveLength(0);
    expect(report.automations.created).toEqual([]);
    expect(report.automations.rejected).toEqual([
      {
        name: "Record GitHub PRs",
        error: expect.stringMatching(/webhookSource must be/),
      },
    ]);
  });
});

describe("reconcile: commands (create-if-missing)", () => {
  const CMD = {
    title: "Summarize Selection",
    promptTemplate: "Summarize @{context:text}",
    derivedInputs: [],
    outputMode: "text",
    canCreateViews: false,
    permissionsProfile: "read_only",
  };

  it("title absent → creates the command", async () => {
    existingCommandTitles = [];
    const report = await runWith({ commands: [CMD] });

    expect(report.commands.created).toEqual(["Summarize Selection"]);
    expect(report.commands.skipped).toEqual([]);

    expect(captured.inserts).toHaveLength(1);
    const row = captured.inserts[0];
    expect(row.title).toBe("Summarize Selection");
    expect(row.promptTemplate).toBe("Summarize @{context:text}");
    expect(row.outputMode).toBe("text");
    expect(row.permissionsProfile).toBe("read_only");
    expect(row.sharedScope).toBe("workspace");
  });

  it("title present → skips (no write, user-owned after first seed)", async () => {
    existingCommandTitles = ["Summarize Selection"];
    const report = await runWith({ commands: [CMD] });

    expect(report.commands.skipped).toEqual(["Summarize Selection"]);
    expect(report.commands.created).toEqual([]);
    expect(captured.inserts).toHaveLength(0);
  });

  it("defaults outputMode/permissionsProfile when omitted", async () => {
    existingCommandTitles = [];
    const report = await runWith({
      commands: [{ title: "Bare", promptTemplate: "do it" }],
    });
    expect(report.commands.created).toEqual(["Bare"]);
    const row = captured.inserts[0];
    expect(row.outputMode).toBe("text");
    expect(row.permissionsProfile).toBe("propose_writes");
  });
});

describe("reconcile: relationDefs (create-if-missing, full metadata)", () => {
  const REL = {
    slug: "assigned_to",
    displayName: "Assigned To",
    description: "Person assigned to task/project",
    isDirectional: true,
    uiHints: { category: "workflow" as const },
  };

  it("slug absent → creates the relation def, preserving ALL metadata", async () => {
    existingRelationDefSlugs = [];
    const report = await runWith({ relationDefs: [REL] });

    expect(report.relationDefs.created).toEqual(["assigned_to"]);
    expect(report.relationDefs.skipped).toEqual([]);

    expect(captured.inserts).toHaveLength(1);
    const row = captured.inserts[0];
    expect(row.slug).toBe("assigned_to");
    expect(row.displayName).toBe("Assigned To");
    // The fields the entityLinks path drops — proven to survive here.
    expect(row.description).toBe("Person assigned to task/project");
    expect(row.isDirectional).toBe(true);
    expect(row.uiHints).toEqual({ category: "workflow" });
  });

  it("slug present (workspace or pod-wide) → skips (no write)", async () => {
    existingRelationDefSlugs = ["assigned_to"];
    const report = await runWith({ relationDefs: [REL] });

    expect(report.relationDefs.skipped).toEqual(["assigned_to"]);
    expect(report.relationDefs.created).toEqual([]);
    expect(captured.inserts).toHaveLength(0);
  });

  it("dryRun → reports the create decision but writes nothing", async () => {
    existingRelationDefSlugs = [];
    const report = await runWith({ relationDefs: [REL] }, true);
    expect(report.relationDefs.created).toEqual(["assigned_to"]);
    expect(captured.inserts).toHaveLength(0);
  });
});

// ── W5d: the report flow's freeze step reaches ALREADY-INSTALLED workspaces ──
//
// Case (a) of the template→installed convergence rule: the marker
// (`metadata.seedVersion`) hashes exactly `{flowDefinition, description}` —
// the two fields the update writes — so ANY change to base's flow graph (a new
// node) is drift and is overwritten on the next boot's base pass. Driven with
// the REAL base template (the local generated `templates.ts`, a pure data
// module) and a pre-W5d copy of its flow (freeze + stamp nodes removed, the
// old `guard → create-report` edge and `assemble` body restored).
describe("reconcile: base report flow gains the chart freeze (W5d)", () => {
  it("an installed report flow WITHOUT freeze-charts gets it — and the stamp moves with it", async () => {
    const { WORKSPACE_TEMPLATES } =
      await import("../../../../../synap-app/packages/workspace-templates/src/templates.js");
    const base = WORKSPACE_TEMPLATES.base as unknown as {
      automations: Array<{
        name: string;
        description?: string;
        flow: {
          nodes: Array<{ id: string; data: Record<string, unknown> }>;
          edges: Array<{ id: string; source: string; target: string }>;
        };
      }>;
    };
    const report = base.automations.find((a) => a.name === "Generate report")!;
    const current = {
      ...AUTO,
      description: report.description,
      flowDefinition: report.flow as never,
    };

    const NEW = new Set(["freeze-charts", "stamp-chart-diagnostics"]);
    expect(report.flow.nodes.filter((n) => NEW.has(n.id))).toHaveLength(2); // non-vacuity
    const oldFlow = JSON.parse(
      JSON.stringify(report.flow)
    ) as typeof report.flow;
    oldFlow.nodes = oldFlow.nodes.filter((n) => !NEW.has(n.id));
    oldFlow.edges = oldFlow.edges.filter(
      (e) => !NEW.has(e.source) && !NEW.has(e.target)
    );
    oldFlow.edges.push({
      id: "e-guard-create",
      source: "guard-assembled",
      target: "create-report",
    });
    const create = oldFlow.nodes.find((n) => n.id === "create-report")!;
    (create.data.config as Record<string, unknown>).body =
      "{{steps.assemble.output}}";
    const installed = { ...current, flowDefinition: oldFlow as never };

    existingAutomation = {
      id: "auto-1",
      version: 7,
      metadata: { seedVersion: seedHashOf(installed), tags: ["keep"] },
    };
    const result = await runWith({ flowAutomations: [current] });

    expect(result.automations.updated).toEqual(["Generate report"]);
    const written = captured.updates[0]!;
    const flow = written.flowDefinition as typeof report.flow;
    expect(flow.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining(["freeze-charts", "stamp-chart-diagnostics"])
    );
    expect(
      (
        flow.nodes.find((n) => n.id === "create-report")!.data.config as Record<
          string,
          unknown
        >
      ).body
    ).toBe("{{steps.freeze-charts.output.markdown}}");
    expect(written.metadata).toEqual({
      seedVersion: seedHashOf(current),
      tags: ["keep"],
    });

    // …and once converged, the next boot is a no-op (the stamp now describes it).
    captured.updates = [];
    existingAutomation = {
      id: "auto-1",
      version: 8,
      metadata: written.metadata,
    };
    const again = await runWith({ flowAutomations: [current] });
    expect(again.automations.skipped).toEqual(["Generate report"]);
    expect(captured.updates).toHaveLength(0);
  });
});

describe("reconcile: injected flow validator (AI fan-out rule)", () => {
  const refuse = (): string => "unfiltered fan-out";

  it("a flow the validator refuses is neither inserted nor updated, and is reported", async () => {
    existingAutomation = undefined;
    const report = await reconcileWorkspaceFromDefinition({
      accepted: "install",
      seedAutomations: true,
      workspaceId: "ws-1",
      userId: "user-1",
      definition: { flowAutomations: [AUTO] },
      validateFlow: refuse,
    });
    expect(captured.inserts).toHaveLength(0);
    expect(captured.updates).toHaveLength(0);
    expect(report.automations.created).toEqual([]);
    expect(report.automations.rejected).toEqual([
      { name: "Generate report", error: "unfiltered fan-out" },
    ]);

    existingAutomation = { id: "a", version: 1, metadata: { seedVersion: 1 } };
    await reconcileWorkspaceFromDefinition({
      accepted: "install",
      seedAutomations: true,
      workspaceId: "ws-1",
      userId: "user-1",
      definition: { flowAutomations: [AUTO] },
      validateFlow: refuse,
    });
    expect(captured.updates).toHaveLength(0);
  });

  it("a passing validator changes nothing", async () => {
    const report = await reconcileWorkspaceFromDefinition({
      accepted: "install",
      seedAutomations: true,
      workspaceId: "ws-1",
      userId: "user-1",
      definition: { flowAutomations: [AUTO] },
      validateFlow: () => null,
    });
    expect(report.automations.created).toEqual(["Generate report"]);
    expect(report.automations.rejected).toBeUndefined();
  });
});

describe("a space template's automations are not this pass's to write", () => {
  const run = () =>
    reconcileWorkspaceFromDefinition({
      accepted: "install",
      workspaceId: "ws-1",
      userId: "u-1",
      definition: { flowAutomations: [AUTO] } as never,
    });

  it("a pod start creates none", async () => {
    existingAutomation = undefined;
    captured.inserts.length = 0;
    const report = await run();
    expect(captured.inserts).toEqual([]);
    expect(report.automations.created).toEqual([]);
  });

  it("a pod start leaves the flow a person edited, also one with no stamp", async () => {
    existingAutomation = {
      id: "a-1",
      metadata: { templateKey: "k" },
      version: 3,
      flowDefinition: { nodes: [{ id: "mine" }], edges: [] },
    };
    captured.updates.length = 0;
    const report = await run();
    expect(captured.updates.some((u) => "flowDefinition" in u)).toBe(false);
    expect(report.automations.updated).toEqual([]);
  });
});

describe("a pod start and the pod's own report automation", () => {
  const V2 = { ...AUTO, description: "A better report automation" };
  /** The row as Synap seeded it, read back from jsonb (keys reordered). */
  const seeded = (over: Record<string, unknown> = {}) => ({
    id: "a-1",
    version: 1,
    status: "active",
    description: AUTO.description,
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: { edges: FLOW.edges, nodes: FLOW.nodes },
    metadata: { seedVersion: seedHashOf(AUTO), tags: ["keep"] },
    ...over,
  });
  const start = (auto: typeof AUTO) =>
    reconcileWorkspaceFromDefinition({
      accepted: "install",
      seedAutomations: "untouched",
      workspaceId: "ws-1",
      userId: "user-1",
      definition: { flowAutomations: [auto] },
    });

  it("one that is not there (new, renamed or deleted) is not created", async () => {
    existingAutomation = undefined;
    const report = await start(AUTO);
    expect(captured.inserts).toEqual([]);
    expect(report.automations.created).toEqual([]);
  });

  it("one nobody touched still improves itself", async () => {
    existingAutomation = seeded();
    const report = await start(V2);
    expect(report.automations.updated).toEqual([AUTO.name]);
    expect(captured.updates[0]).toMatchObject({
      description: V2.description,
      metadata: { seedVersion: seedHashOf(V2), tags: ["keep"] },
    });
  });

  it.each([
    ["its flow", { flowDefinition: { nodes: [{ id: "mine" }], edges: [] } }],
    ["its description", { description: "Mine" }],
    [
      "its trigger",
      { triggerType: "cron", triggerConfig: { cron: "0 9 * * *" } },
    ],
    ["its status (paused)", { status: "paused" }],
    ["a stamp that proves nothing", { metadata: { seedVersion: 5 } }],
  ])("one where a person changed %s is left as it is", async (_what, over) => {
    existingAutomation = seeded(over);
    const report = await start(V2);
    expect(captured.updates).toEqual([]);
    expect(report.automations.skipped).toEqual([AUTO.name]);
  });

  it("a row stamped by the older hash is adopted while it holds the definition, then improves", async () => {
    const older = createHash("sha256")
      .update(
        JSON.stringify({
          flowDefinition: AUTO.flowDefinition,
          description: AUTO.description,
        })
      )
      .digest("hex");
    existingAutomation = seeded({ metadata: { seedVersion: older } });
    await start(AUTO);
    expect(captured.updates).toEqual([
      { metadata: { seedVersion: seedHashOf(AUTO) } },
    ]);
    existingAutomation = seeded({ metadata: captured.updates[0]!.metadata });
    expect((await start(V2)).automations.updated).toEqual([AUTO.name]);
  });
});
