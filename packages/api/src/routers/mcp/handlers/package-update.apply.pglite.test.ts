/**
 * `synap_apply_package_update` — an agent updates an installed space to its
 * template's catalog version, and the person approves (founder, 29 Nov 2026:
 * "Updating the Builder space myself is an issue. You should be able to do it
 * yourself. I approve and everything should work.").
 *
 * On PGlite, through the real MCP handler, the real `applyPackageUpdate` (the
 * Hub `POST /package-updates/{slug}/apply` function the CLI calls), the real
 * `listInstalledPackages`, `fileSpaceUpdate`, `resolveCatalogTemplateBody`,
 * `admitTemplateApply`, `proposeTemplateApply`, the real preview
 * (`previewSpaceTemplateUpdate`: automations, capabilities and playbooks read
 * from the rows), the real card rows (`buildProposalChanges`) and the real
 * `workspace/update` executor, which runs the ONE template apply as the
 * approver. Pinned:
 *   - an agent's call files ONE pending `template_update` proposal and applies
 *     nothing; its card lists the hand-edited template automation the update
 *     overwrites and the space capability it removes;
 *   - a key without `mcp.write` is refused; so are a slug nothing is installed
 *     from, a space already current, and a version that is not the catalog's;
 *   - a person's approval applies it as the CLI route's proposal does (the new
 *     playbook, the new stamp), and is REFUSED, nothing applied, when the
 *     catalog moved since filing;
 *   - a space the update does not change reads "Nothing" on its card.
 *
 * Mocked (as in `workspace-template-update-approve.pglite.test.ts`): the
 * layer-1 reconcile (it runs on the database package's own Postgres client),
 * the catalog resolve, the dependency resolver, the preflight, the
 * one-space-per-domain check, the tier check and the gate (one rule: an
 * agent's write files a real pending proposal; a person's applies).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  templates: new Map<string, Record<string, unknown>>(),
  /** What the layer-1 reconcile reports (dry run or not). */
  report: null as null | Record<string, unknown>,
  reconciles: [] as Array<{ dryRun: boolean; workspaceId: string }>,
  locks: [] as string[],
}));

function emptyReport(workspaceId: string, dryRun: boolean) {
  return {
    workspaceId,
    dryRun,
    settings: { merged: [] },
    profiles: {
      added: [],
      reused: [],
      promoted: [],
      deferred: [],
      conflicts: [],
      scopeConflicts: [],
    },
    properties: {
      added: [],
      skipped: [],
      enumsUpdated: [],
      conflicts: [],
      targets: { set: [], unresolved: [] },
    },
    views: { added: [], skipped: [], deferred: [] },
    documents: { added: [], skipped: [] },
    entityLinks: { added: [], updated: [], skipped: [], unresolved: [] },
    home: { created: false, blocksAdded: [], skipped: true },
    layout: { sidebarItemsAdded: [], primarySurfaceChanged: false },
    automations: { created: [], updated: [], skipped: [] },
    commands: { created: [], skipped: [] },
    relationDefs: { created: [], skipped: [] },
    waiting: [],
    alsoChanged: [],
    items: { held: {}, added: {}, left: {}, views: [] },
  };
}

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
    getCatalogSyncStamps: async () => ({}),
    reconcileWorkspaceFromDefinition: async (opts: {
      workspaceId: string;
      dryRun?: boolean;
    }) => {
      h.reconciles.push({
        dryRun: !!opts.dryRun,
        workspaceId: opts.workspaceId,
      });
      return {
        ...emptyReport(opts.workspaceId, !!opts.dryRun),
        ...(h.report ?? {}),
      };
    },
    preflightWorkspaceFromDefinition: async () => ({
      dryRun: true,
      ok: true,
      validationErrors: [],
      profiles: {
        create: [],
        reused: [],
        conflicts: [],
        deferred: [],
        scopeConflicts: [],
      },
      entityLinks: { unresolved: [] },
      views: { wouldOrphan: [] },
    }),
    pendingTemplateDataChanges: async () => [],
    withAdvisoryLock: async (k1: string, k2: string, fn: () => unknown) => {
      h.locks.push(`${k1}:${k2}`);
      return fn();
    },
  };
});
vi.mock("../../../services/capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) =>
    h.templates.get(slug) ?? null,
}));
vi.mock("../../../services/package-dependency-resolver.js", () => ({
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../../services/preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: vi.fn(),
}));
vi.mock(
  "../../../services/workspace-creation-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/workspace-creation-service.js")
    >()),
    checkOneSpacePerDomain: async () => ({ action: "create" }),
  })
);
vi.mock("../../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
// The gate's one rule here: an AGENT's write files a real pending proposal,
// stored the way `createProposal` stores a gated write (`{ data: <gate data> }`);
// a person's write applies.
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../utils/permission-check.js")>();
  return {
    ...actual,
    checkPermissionOrPropose: vi.fn(
      async (
        opts: {
          agentUserId?: string;
          subjectType: string;
          action: string;
          workspaceId?: string | null;
          data?: Record<string, unknown>;
        } & Record<string, unknown>
      ) => {
        if (opts.subjectType === "automation" && opts.action === "create")
          return { allowed: true };
        const aiBranded =
          opts.source === "ai" || opts.source === "intelligence";
        if (!opts.agentUserId && !aiBranded) return { allowed: true };
        const proposalId = randomUUID();
        await h.client!.query(
          `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, agent_user_id, data, status)
           values ($1,$2,$3,$4,$5,$6,$7::jsonb,'pending')`,
          [
            proposalId,
            opts.workspaceId ?? null,
            opts.subjectType,
            String(opts.data?.id ?? proposalId),
            opts.action,
            opts.agentUserId ?? null,
            JSON.stringify({ data: opts.data ?? {} }),
          ]
        );
        return { proposalId, proposalType: opts.action };
      }
    ),
    previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  };
});
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", () => ({
  recordLogOnly: async () => ({ id: "event-1", at: new Date() }),
}));
vi.mock("../../../services/playbooks/playbook-activators.js", () => ({
  convergePlaybookActivatorsSafely: async () => {},
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { UPDATE_LOCK } from "../../../services/package-updates/update-halves.js";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { packageUpdateHandlers } from "./package-updates.js";
import type { McpToolContext } from "./shared.js";
import { buildProposalChanges } from "../../proposals/changes.js";
import { proposalExecRegistry } from "../../proposals/execution-registry.js";
import type { ProposalExecutorArgs } from "../../proposals/execution-registry.js";
import { registerWorkspaceExecutors } from "../../proposals/executors/workspace.js";
import { previewSpaceTemplateUpdate } from "../../../services/package-updates/space-update-preview.js";
import { spaceUpdatePreviewRows } from "../../../services/package-updates/space-update-preview-rows.js";
import {
  LAYER_TWO_KEYS,
  type LayerTwoKey,
} from "../../../services/template-apply/layer-two-keys.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP; // the official catalog's source key

const OWNER = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const EXISTING = {
  name: "Evaluate Feature",
  goalTemplate: "Evaluate {feature}",
};
const ADDED = {
  name: "Design to implementation",
  goalTemplate: "Take {design} from draft to implemented",
  params: [{ name: "design", type: "entity", label: "UI design" }],
  stages: [{ key: "generate", name: "Generate", category: "planned" }],
};
const TRIAGE_FLOW = { nodes: [{ id: "n1", type: "trigger" }], edges: [] };
const TRIAGE = {
  name: "Triage inbox",
  description: "Sort what comes in",
  triggerType: "manual",
  triggerConfig: {},
  flowDefinition: TRIAGE_FLOW,
  status: "active",
};

/** The catalog at `version`: the installed template plus what it adds. */
function template(
  slug: string,
  version: string,
  pkg: Record<string, unknown>,
  capabilities?: string[]
) {
  return {
    version,
    workspaceDefinition: {
      workspaceName: "Dev",
      profiles: [],
      ...(capabilities ? { workspaceCapabilities: capabilities } : {}),
    },
    packageDefinition: {
      _meta: { slug, version },
      workspaceName: "Dev",
      profiles: [],
      ...pkg,
    },
  };
}

async function seedCatalog(slug: string, version: string) {
  await q(`delete from cp_catalog_cache where slug = $1`, [slug]);
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version)
     values ($1,'template',$2,$3,$4)`,
    [CP, slug, `${slug} (catalog)`, version]
  );
}

/** A space holding `slug` at h-v1, with a playbook it already has. */
async function installedSpace(
  slug: string,
  extra: { capabilities?: string[]; version?: string } = {}
): Promise<string> {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, provisioning_proposal_id, settings)
     values ($1,'Builder',$2,$3,$3,$4::jsonb)`,
    [
      ws,
      OWNER,
      slug,
      JSON.stringify({
        packageVersion: extra.version ?? "h-v1",
        provisioningStatus: "active",
        ...(extra.capabilities
          ? { workspaceCapabilities: extra.capabilities }
          : {}),
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), ws, OWNER]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, metadata, version)
     values ($1,$2,$3,$4,$5,'[]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'active','is-agent','{}'::jsonb,1)`,
    [randomUUID(), ws, OWNER, EXISTING.name, EXISTING.goalTemplate]
  );
  return ws;
}

function callTool(
  args: Record<string, unknown>,
  over: Partial<McpToolContext> = {}
) {
  return packageUpdateHandlers.synap_apply_package_update!({
    toolName: "synap_apply_package_update",
    args,
    userId: OWNER,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: AGENT,
    workspaceAccessible: false,
    caller: undefined as never,
    lensCaller: undefined as never,
    ...over,
  });
}

async function reply(
  p: ReturnType<typeof callTool>
): Promise<Record<string, unknown>> {
  const res = await p;
  const first = res.content[0] as { text: string };
  return JSON.parse(first.text) as Record<string, unknown>;
}

async function proposalRows(ws: string) {
  const { rows } = await q<{
    id: string;
    target_type: string;
    target_id: string;
    proposal_type: string;
    status: string;
    data: { data: Record<string, unknown> };
  }>(`select * from proposals where target_id = $1`, [ws]);
  return rows;
}

async function approve(id: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select * from proposals where id = $1`,
    [id]
  );
  const r = rows[0]!;
  const row = {
    id: r.id,
    targetType: r.target_type,
    targetId: r.target_id,
    proposalType: r.proposal_type,
    workspaceId: r.workspace_id ?? null,
    sessionId: null,
    projectId: null,
    agentUserId: r.agent_user_id,
    sourceMessageId: null,
    data: r.data,
  };
  const ex = proposalExecRegistry.resolveExact(
    `${row.targetType}/${row.proposalType}`
  );
  if (!ex) throw new Error(`no executor for ${row.proposalType}`);
  return ex.execute({
    proposal: row,
    payload: null,
    userId: OWNER,
    input: { proposalId: row.id },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

async function stampOf(ws: string): Promise<unknown> {
  const { rows } = await q<{ settings: Record<string, unknown> }>(
    `select settings from workspaces where id = $1`,
    [ws]
  );
  return rows[0]?.settings?.packageVersion;
}

async function playbookNames(ws: string): Promise<string[]> {
  const { rows } = await q<{ name: string }>(
    `select name from playbooks where workspace_id = $1 and status <> 'archived' order by name`,
    [ws]
  );
  return rows.map((r) => r.name);
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(`insert into users (id, email) values ($1, 's@x.test')`, [STRANGER]);
  await q(
    `insert into users (id, email, user_type) values ($1, 'a@x.test', 'agent')`,
    [AGENT]
  );
  // The person is a pod admin (owner of the pod-admin space).
  const podAdmin = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod admin',$2,'pod-admin','{}'::jsonb)`,
    [podAdmin, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), podAdmin, OWNER]
  );
  proposalExecRegistry._reset();
  registerWorkspaceExecutors();
}, 120_000);

beforeEach(() => {
  h.report = null;
  h.reconciles = [];
});

describe("an agent updates an installed space through synap_apply_package_update", () => {
  it("files ONE pending template_update proposal, applies nothing, and its card lists the automation left alone and the removed capability", async () => {
    const slug = "builder-card";
    h.templates.set(
      slug,
      template(slug, "h-v2", { playbooks: [EXISTING], automations: [TRIAGE] }, [
        "entities",
        "documents",
      ])
    );
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug, {
      capabilities: ["entities", "documents", "chat"],
    });
    // The person's own automation, with the name of the template's, paused.
    await q(
      `insert into automations (id, workspace_id, created_by, name, description, trigger_type, trigger_config, flow_definition, status, metadata, version)
       values ($1,$2,$3,'Triage inbox','My own sorting rules','manual','{}'::jsonb,$4::jsonb,'paused','{}'::jsonb,1)`,
      [randomUUID(), ws, OWNER, JSON.stringify(TRIAGE_FLOW)]
    );
    h.report = {
      profiles: { ...emptyReport(ws, true).profiles, added: ["change"] },
      properties: {
        ...emptyReport(ws, true).properties,
        added: [{ profile: "change", slug: "state" }],
      },
      views: { added: ["Changes by state"], skipped: [], deferred: [] },
      alsoChanged: ['Home block "clock"'],
    };

    const out = await reply(callTool({ slug, expectedVersion: "h-v2" }));

    expect(out).toMatchObject({
      status: "proposed",
      installedVersion: "h-v1",
      targetVersion: "h-v2",
    });
    const rows = await proposalRows(ws);
    expect(rows).toHaveLength(1);
    expect(out.proposalIds).toEqual([rows[0]!.id]);
    expect(rows[0]).toMatchObject({
      target_type: "workspace",
      proposal_type: "update",
      status: "pending",
    });
    expect(rows[0]!.data.data).toMatchObject({
      operation: "template_update",
      via: "package-updates.apply",
      packageSlug: slug,
    });
    // Nothing applied: only dry runs reconciled (the lines, the boxes), the
    // stamp and the automation are as they were.
    expect(h.reconciles.length).toBeGreaterThan(0);
    expect(h.reconciles).toEqual(
      h.reconciles.map(() => ({ dryRun: true, workspaceId: ws }))
    );
    expect(await stampOf(ws)).toBe("h-v1");
    const { rows: autos } = await q<{ status: string; description: string }>(
      `select status, description from automations where workspace_id = $1`,
      [ws]
    );
    expect(autos).toEqual([
      { status: "paused", description: "My own sorting rules" },
    ]);

    // The card: the rows the review projection serves for this proposal.
    const card = buildProposalChanges(rows[0]!.data.data, "update");
    const byLabel = Object.fromEntries(card.map((c) => [c.label, c.after]));
    expect(byLabel["Template version"]).toMatch(/^h-v2 /);
    expect(card.find((c) => c.label === "Template version")?.before).toBe(
      "h-v1"
    );
    // In words, as every card says them: a slug is not one.
    expect(byLabel["Kinds added"]).toEqual(["Change"]);
    expect(byLabel["Fields added"]).toEqual(["State (Change)"]);
    expect(byLabel["Views added"]).toEqual(["Changes by state"]);
    expect(byLabel["Also added or changed"]).toEqual(['Home block "clock"']);
    // No template made it: it is the person's own, and stays theirs.
    expect(byLabel["Automations replaced by the template's copy"]).toBe(
      undefined
    );
    expect(
      byLabel["Automations not added: you already have one of this name"]
    ).toEqual(["Triage inbox"]);
    expect(byLabel["Space capabilities removed"]).toEqual(["chat"]);
    expect(byLabel["Existing records"]).toMatch(/^None changed/);
    // Not the whole package's definition bag.
    expect(card.map((c) => c.path)).not.toContain("definition");
  });

  /** One item per kind, and what a person reads of it. */
  const LAYER_TWO_ITEMS: Partial<
    Record<LayerTwoKey, { item: Record<string, unknown>; said: string }>
  > = {
    capabilities: { item: { templateKey: "voice-calls" }, said: "Voice calls" },
    automations: { item: TRIAGE, said: "Triage inbox" },
    playbooks: { item: ADDED, said: ADDED.name },
    loops: {
      item: { definition: { key: "round", name: "Weekly round" } },
      said: "Weekly round",
    },
    cells: {
      item: { key: "map", name: "Pipeline map", code: "new code" },
      said: "Pipeline map",
    },
    actionPlacements: {
      item: {
        profileSlug: "deal",
        surface: "entity-detail",
        kind: "capability",
        ref: "calls.start",
        label: "Call them",
      },
      said: "Call them",
    },
    rules: {
      item: { key: "sunday", intent: "Never call on Sunday" },
      said: "Never call on Sunday",
    },
    skills: {
      item: { slug: "system/synap/creative-director", mode: "always" },
      said: "Creative director",
    },
    teamRoles: {
      item: {
        key: "technician",
        label: { en: "Technician" },
        can: { deal: ["read"] },
      },
      said: "Technician",
    },
  };

  it("every kind the second layer applies is said by name before the yes, one line per item", async () => {
    const slug = "builder-second-layer";
    await q(
      `insert into skills (id, slug, name, kind, body, approved, status)
       values ($1,'system/synap/creative-director','creative-director','instruction','b',true,'active')`,
      [randomUUID()]
    );
    // From the applier's own list: a kind added there with no line fails here.
    const items = LAYER_TWO_KEYS.map((key) => ({
      key,
      ...(LAYER_TWO_ITEMS[key] ?? {
        item: { key, name: `One of ${key}` },
        said: `One of ${key}`,
      }),
    }));
    h.templates.set(
      slug,
      template(
        slug,
        "h-v2",
        Object.fromEntries(items.map(({ key, item }) => [key, [item]]))
      )
    );
    const ws = await installedSpace(slug);
    const linesNow = async () => {
      const preview = await previewSpaceTemplateUpdate({
        userId: OWNER,
        workspaceId: ws,
        slug,
        installedVersion: "h-v1",
        targetVersion: "h-v2",
        body: {},
      });
      expect(preview.unread).toBeUndefined();
      return spaceUpdatePreviewRows(preview)!;
    };
    const lines = (await linesNow()).flatMap((r) =>
      Array.isArray(r.after) ? (r.after as string[]) : []
    );
    for (const { key, said } of items)
      expect(
        lines.filter((l) => l.includes(said)),
        `${key}: ${lines.join(" | ")}`
      ).toHaveLength(1);

    // Reading writes nothing, and a cell changed on this space says so.
    expect(
      (await q(`select id from skills where workspace_id = $1`, [ws])).rows
    ).toEqual([]);
    await q(
      `insert into widget_definitions (id, workspace_id, type_key, name, renderer_source)
       values ($1,$2,$3,'Pipeline map','my own code')`,
      [randomUUID(), ws, `cell:${slug}:map`]
    );
    expect(
      (await linesNow()).find(
        (r) => r.path === "updatePreview.layerTwoReplaced"
      )?.after
    ).toEqual(['Cell "Pipeline map"']);
  });

  it("what is as the template says has no line: a tool, a cell, a button of a renamed playbook", async () => {
    const slug = "builder-unchanged";
    const cell = { key: "map", name: "Pipeline map", code: "code" };
    h.templates.set(
      slug,
      template(slug, "h-v2", {
        playbooks: [EXISTING],
        capabilities: [
          { definition: { key: "voice", name: "Voice", skills: [] } },
        ],
        cells: [cell],
        actionPlacements: [
          {
            profileSlug: "deal",
            surface: "entity-detail",
            kind: "playbook",
            ref: EXISTING.name,
            label: "Evaluate",
          },
        ],
      })
    );
    const ws = await installedSpace(slug);
    const { rows } = await q<{ id: string }>(
      `update playbooks set name = 'My review', metadata = $2::jsonb where workspace_id = $1 returning id`,
      [
        ws,
        JSON.stringify({
          marketSource: {
            packageSlug: slug,
            packageVersion: "h-v1",
            installedAt: "x",
            baseline: { name: EXISTING.name },
          },
        }),
      ]
    );
    await q(
      `insert into capabilities (id, name, template_key, metadata) values ($1,'Voice','voice','{}'::jsonb)`,
      [randomUUID()]
    );
    await q(
      `insert into widget_definitions (id, workspace_id, type_key, name, renderer_source) values ($1,$2,$3,'Pipeline map','code')`,
      [randomUUID(), ws, `cell:${slug}:map`]
    );
    await q(
      `update workspaces set settings = settings || $2::jsonb where id = $1`,
      [
        ws,
        JSON.stringify({
          actionPlacements: [
            {
              profileSlug: "deal",
              surface: "entity-detail",
              kind: "playbook",
              ref: rows[0]!.id,
              label: "Evaluate",
            },
          ],
        }),
      ]
    );
    const shown = spaceUpdatePreviewRows(
      await previewSpaceTemplateUpdate({
        userId: OWNER,
        workspaceId: ws,
        slug,
        installedVersion: "h-v1",
        targetVersion: "h-v2",
        body: {},
      })
    )!;
    expect(
      shown.filter((r) => r.path.startsWith("updatePreview.layerTwo"))
    ).toEqual([]);
  });

  it("a second call while the first waits on the person files nothing", async () => {
    const slug = "builder-twice";
    h.templates.set(slug, template(slug, "h-v2", { playbooks: [EXISTING] }));
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug);
    await reply(callTool({ slug }));
    const again = await reply(callTool({ slug }));
    expect(again).toMatchObject({ status: "refused", code: "CONFLICT" });
    expect(String(again.error)).toMatch(/already waits on the person/);
    expect(await proposalRows(ws)).toHaveLength(1);
  });

  it("a key without mcp.write is refused before anything is read or filed", async () => {
    const slug = "builder-readonly";
    h.templates.set(slug, template(slug, "h-v2", { playbooks: [EXISTING] }));
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug);
    await expect(
      callTool({ slug }, { apiKeyScopes: ["mcp.read"] })
    ).rejects.toThrow(/requires the 'mcp.write' scope/);
    expect(await proposalRows(ws)).toEqual([]);
  });

  it("a person who is not a pod admin is refused", async () => {
    const out = await reply(
      callTool({ slug: "builder-card" }, { userId: STRANGER })
    );
    expect(out).toMatchObject({ status: "refused", code: "FORBIDDEN" });
  });

  it("refuses, with why, a slug nothing is installed from, a space already current and a version that is not the catalog's", async () => {
    const none = await reply(callTool({ slug: "never-installed" }));
    expect(none).toMatchObject({ status: "refused", code: "NOT_INSTALLED" });
    expect(String(none.error)).toMatch(/Nothing on this pod is installed/);

    const current = "builder-current";
    h.templates.set(current, template(current, "h-v2", {}));
    await seedCatalog(current, "h-v2");
    const wsCurrent = await installedSpace(current, { version: "h-v2" });
    const cur = await reply(callTool({ slug: current }));
    expect(cur).toMatchObject({ status: "refused", code: "ALREADY_CURRENT" });
    expect(await proposalRows(wsCurrent)).toEqual([]);

    const moved = "builder-moved";
    h.templates.set(moved, template(moved, "h-v3", {}));
    await seedCatalog(moved, "h-v3");
    const wsMoved = await installedSpace(moved);
    const mv = await reply(callTool({ slug: moved, expectedVersion: "h-v2" }));
    expect(mv).toMatchObject({
      status: "refused",
      code: "VERSION_MOVED",
      latestVersion: "h-v3",
    });
    expect(await proposalRows(wsMoved)).toEqual([]);

    const elsewhere = await reply(
      callTool({ slug: moved, workspaceId: randomUUID() })
    );
    expect(elsewhere).toMatchObject({
      status: "refused",
      code: "NOT_IN_SPACE",
    });
    expect(await proposalRows(wsMoved)).toEqual([]);
  });

  it("the card of a space the update does not change says nothing changes", async () => {
    const slug = "builder-same";
    h.templates.set(slug, template(slug, "h-v2", {}));
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug);
    await reply(callTool({ slug }));
    const [row] = await proposalRows(ws);
    const card = buildProposalChanges(row!.data.data, "update");
    expect(card.map((c) => [c.label, c.after])).toEqual([
      [
        "Template version",
        "h-v2 (if the catalog moves before you approve, approving is refused and nothing is applied)",
      ],
      [
        "What changes on this space",
        "Nothing: this space already matches the template",
      ],
      [
        "Existing records",
        "None changed: no existing record is edited or deleted",
      ],
    ]);
  });
});

describe("the person approves the agent's update", () => {
  it("approving applies it as the CLI route's proposal does: the added playbook, then the new stamp", async () => {
    const slug = "builder-approve";
    h.templates.set(
      slug,
      template(slug, "h-v2", { playbooks: [EXISTING, ADDED] })
    );
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug);
    const out = await reply(callTool({ slug }));
    const [id] = out.proposalIds as string[];

    h.locks = [];
    const result = (await approve(id!)) as unknown as Record<string, unknown>;

    // Never beside a person who accepts the same update on pod admin.
    expect(h.locks[0]).toBe(`${UPDATE_LOCK}:${slug}`);
    expect(result).toMatchObject({ success: true, primaryId: ws });
    expect(await playbookNames(ws)).toEqual([
      "Design to implementation",
      "Evaluate Feature",
    ]);
    expect(await stampOf(ws)).toBe("h-v2");
    const { rows } = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    );
    expect(rows[0]!.status).toBe("approved");
  });

  it("approving is REFUSED, nothing applied, when the catalog moved since the update was filed", async () => {
    const slug = "builder-catalog-moved";
    h.templates.set(
      slug,
      template(slug, "h-v2", { playbooks: [EXISTING, ADDED] })
    );
    await seedCatalog(slug, "h-v2");
    const ws = await installedSpace(slug);
    const out = await reply(callTool({ slug }));
    const [id] = out.proposalIds as string[];
    // The catalog moves on before the person opens the card.
    h.templates.set(
      slug,
      template(slug, "h-v3", { playbooks: [EXISTING, ADDED] })
    );
    await seedCatalog(slug, "h-v3");

    await expect(approve(id!)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(
        /^The catalog moved to h-v3 since this update was filed for h-v2/
      ),
    });
    expect(await playbookNames(ws)).toEqual(["Evaluate Feature"]);
    expect(await stampOf(ws)).toBe("h-v1");
    const { rows } = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    );
    expect(rows[0]!.status).toBe("pending");
  });
});
