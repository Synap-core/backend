/**
 * An AGENT's template update of an installed space, from the apply door's
 * proposal to the approved rows — on PGlite, through the real
 * `POST /packages/apply` door, the real `workspace/update` executor, the real
 * ONE apply (`applyTemplate`: resolveTarget → plan → layer one re-sync),
 * the real `applyPackagePostWorkspace` and the real `playbooks.create`.
 *
 * The incident (perso pod, 2026-10-12): `synap market update builder-workspace`
 * with an agent key filed `Create Space "Dev"` with a random target, although
 * "Builder" already held the slug. Approving it reconciled layer 1 and STAMPED
 * the new version, but ran layer 2 as the proposing agent, so the template's new
 * playbook (a floored write) was re-filed as a second proposal and never
 * created — while the stamp said the space was current, so every later update
 * reported "up to date". Pinned here:
 *   (1) the proposal is an UPDATE of the space holding the slug, under its real
 *       name, titled through the vocabulary door;
 *   (2) approving it creates the new playbook (as the approver) AND stamps the
 *       new version;
 *   (3) when layer 2 does not land, the version is NOT stamped.
 *
 * Not under test (mocked): layer-1 schema reconcile (`reconcileWorkspaceFromDefinition`
 * — its own suites), the CP catalog resolve (`resolveWorkspaceTemplate`), the
 * dependency resolver and the activator compile. The permission gate is mocked
 * with the one rule that matters here: an AGENT's floored write proposes, a
 * person's applies.
 */
import { afterAll, describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  templates: new Map<string, Record<string, unknown>>(),
  gateCalls: [] as Array<Record<string, unknown>>,
  freshSlugs: new Set<string>(),
  /** What `pendingTemplateDataChanges` answers (the data-change hold). */
  pendingDataChanges: [] as unknown[],
  /** Every playbook write files a real pending proposal (a floor). */
  proposePlaybooks: false,
}));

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
    // Layer 1 is not under test: report an additive reconcile that wrote nothing.
    reconcileWorkspaceFromDefinition: async () => ({
      profiles: { added: 0 },
      properties: { added: [], conflicts: [] },
      views: { added: 0 },
      entityLinks: { added: 0 },
    }),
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
    pendingTemplateDataChanges: async () => h.pendingDataChanges,
    // PGlite is one connection and `actual.sql` is a real pool: the lock door
    // (a reserved pool connection) has nothing to pin here, so it just runs.
    // Unmocked, every apply took a real Postgres connection (green only where
    // one listens, ECONNREFUSED on the devbox).
    withAdvisoryLock: async (_k1: string, _k2: string, fn: () => unknown) =>
      fn(),
    // A FRESH create's layer-1 engine runs on the database package's own
    // client (not this PGlite): stand it in with the row it would write,
    // following its contract (left "pending", the version handed back). A
    // resume / any other create still runs the real function.
    createWorkspaceFromDefinition: async (input: Record<string, unknown>) => {
      const slug = input.packageSlug as string | undefined;
      if (!slug || !h.freshSlugs.has(slug) || input.resumeFrom)
        return (
          actual.createWorkspaceFromDefinition as (i: unknown) => unknown
        )(input);
      const { randomUUID: uuid } = await import("node:crypto");
      const id = uuid();
      await client.query(
        `insert into workspaces (id, name, owner_id, package_slug, provisioning_proposal_id, provisioning_status, settings)
         values ($1,$2,$3,$4,$4,'pending','{"provisioningStatus":"pending"}'::jsonb)`,
        [id, input.workspaceName, input.userId, slug]
      );
      await client.query(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
        [uuid(), id, input.userId]
      );
      return {
        workspaceId: id,
        profileIds: [],
        viewIds: [],
        entityIds: [],
        ...(input.packageVersion
          ? { pendingVersionStamp: input.packageVersion }
          : {}),
      };
    },
  };
});
vi.mock(
  "../../../../services/capabilities/resolve-workspace-template.js",
  () => ({
    resolveWorkspaceTemplate: async (slug: string) =>
      h.templates.get(slug) ?? null,
  })
);
vi.mock("../../../../services/package-dependency-resolver.js", () => ({
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../../../services/preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: vi.fn(),
}));
vi.mock(
  "../../../../services/workspace-creation-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../services/workspace-creation-service.js")
    >()),
    checkOneSpacePerDomain: async () => ({ action: "create" }),
  })
);
// The gate's one rule that matters here: a floored write by an AGENT files a
// proposal (nothing is created); a person's write applies.
vi.mock("../../../../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../utils/permission-check.js")
    >();
  return {
    buildProposalSummary: actual.buildProposalSummary,
    checkPermissionOrPropose: vi.fn(
      async (opts: { agentUserId?: string } & Record<string, unknown>) => {
        h.gateCalls.push(opts);
        // A floor on playbook writes, whoever writes (perso pod, 18 Nov 2026:
        // Operations' new playbook was re-filed): a real pending row, so the
        // apply's warning reads it as waiting.
        if (h.proposePlaybooks && opts.subjectType === "playbook") {
          const proposalId = randomUUID();
          await h.client!.query(
            `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status)
             values ($1,$2,'playbook',$3,'create','{}'::jsonb,'pending')`,
            // One placeholder per column: PGlite refuses one $n deduced as
            // two types (uuid id, text target_id).
            [
              proposalId,
              (opts.workspaceId as string | null) ?? null,
              proposalId,
            ]
          );
          return { proposalId, proposalType: "create" };
        }
        // `automation.create` is in DEFAULT_AUTO_APPROVE: an agent's create
        // applies, and the automations door's draft floor is what keeps it
        // from firing. Every other agent write proposes.
        if (opts.subjectType === "automation" && opts.action === "create")
          return { allowed: true };
        // The real gate's ANONYMOUS path: a write branded AI (`source: "ai" |
        // "intelligence"`) with no agent is an unattributed AI write, and a
        // structure write (a playbook) proposes (2.09). Without this rule the
        // mock hid the bug where the approved / person apply branded its new
        // playbook "intelligence" and re-filed it (perso pod, 18 Nov 2026).
        const aiBranded =
          opts.source === "ai" || opts.source === "intelligence";
        return opts.agentUserId || aiBranded
          ? { proposalId: randomUUID(), proposalType: "create" }
          : { allowed: true };
      }
    ),
    previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
    proposedMessageFor: vi.fn(() => "proposed"),
  };
});
vi.mock("../../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", () => ({
  recordLogOnly: async () => ({ id: "event-1", at: new Date() }),
}));
vi.mock(
  "../../../../services/playbooks/playbook-activators.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    convergePlaybookActivatorsSafely: async () => {},
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteTableDdl } from "../../../../__tests__/pglite-ddl.js";
import { registerPackagesRoutes } from "../../../hub-protocol/rest/packages.js";
import type {
  HubHono,
  HubVariables,
} from "../../../hub-protocol/rest/_shared.js";
import { appliedPackageVersion } from "../../../../services/applied-package-version.js";
import { buildProposalSummary } from "../../../../utils/permission-check.js";
import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerWorkspaceExecutors } from "../workspace.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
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

/** The catalog's current template (v2): the installed one plus an added playbook. */
function templateV2(slug: string, added: Record<string, unknown>) {
  const content = {
    workspaceName: "Dev",
    profiles: [],
    playbooks: [EXISTING, added],
  };
  // As the Control Plane mints it: the hash of the content.
  const version = appliedPackageVersion(content);
  const packageDefinition = { _meta: { slug, version }, ...content };
  return {
    version,
    workspaceDefinition: { workspaceName: "Dev", profiles: [] },
    packageDefinition,
  };
}

async function installedSpace(slug: string): Promise<string> {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, provisioning_proposal_id, settings)
     values ($1,'Builder',$2,$3,$3,$4::jsonb)`,
    [
      ws,
      OWNER,
      slug,
      JSON.stringify({ packageVersion: "h-v1", provisioningStatus: "active" }),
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

function buildApp(): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("agentUserId", AGENT);
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    await next();
  });
  registerPackagesRoutes(app);
  return app;
}

/**
 * `market update <slug>` as the agent: the door files a proposal. Persist it
 * the way `createProposal` stores a gated write (`{ data: <gate data> }`) and
 * hand back the row the approve executor reads.
 */
async function agentUpdate(slug: string, body?: Record<string, unknown>) {
  h.gateCalls.length = 0;
  const res = await buildApp().request("/packages/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? h.templates.get(slug)!.packageDefinition),
  });
  const reply = (await res.json()) as Record<string, unknown>;
  expect(reply.status, JSON.stringify(reply)).toBe("proposed");
  const gate = h.gateCalls.find((c) => c.subjectType === "workspace")!;
  const data = gate.data as Record<string, unknown>;
  const id = randomUUID();
  const row = {
    id,
    targetType: "workspace",
    targetId: String(data.id ?? randomUUID()),
    proposalType: gate.action as string,
    workspaceId: (gate.workspaceId as string | null) ?? null,
    sessionId: null,
    projectId: null,
    agentUserId: AGENT,
    sourceMessageId: null,
    data: { data },
  };
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status)
     values ($1,$2,$3,$4,$5,$6::jsonb,'pending')`,
    [
      id,
      row.workspaceId,
      row.targetType,
      row.targetId,
      row.proposalType,
      JSON.stringify(row.data),
    ]
  );
  return { gate, data, row };
}

async function approve(row: Record<string, unknown>) {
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

/** The proposal row after the approval: its status and what the apply did. */
async function decidedRow(
  id: unknown
): Promise<{ status: string; runResult: unknown }> {
  const { rows } = await q<{ status: string; data: Record<string, unknown> }>(
    `select status, data from proposals where id = $1`,
    [id]
  );
  return { status: rows[0]!.status, runResult: rows[0]!.data?.runResult };
}

async function playbookNames(ws: string): Promise<string[]> {
  const { rows } = await q<{ name: string }>(
    `select name from playbooks where workspace_id = $1 and status <> 'archived' order by name`,
    [ws]
  );
  return rows.map((r) => r.name);
}

// The door asks the live catalog, by name, whether a body is a former version:
// here it gives what this file's catalog holds, never the real one (some of
// these slugs are real templates).
beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const slug = decodeURIComponent(String(url).split("/").pop()!);
      const version = h.templates.get(slug)?.version;
      return version
        ? new Response(JSON.stringify({ package: { version } }))
        : new Response("not here", { status: 503 });
    })
  );
});
afterAll(() => {
  vi.unstubAllGlobals();
});

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  // The approver owns the pod: a template install is a pod admin's to
  // approve (finding e5d12f7d).
  const podAdminSpace = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1, 'Pod admin', $2, 'pod-admin')`,
    [podAdminSpace, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), podAdminSpace, OWNER]
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'a@x.test', 'agent')`,
    [AGENT]
  );
  proposalExecRegistry._reset();
  registerWorkspaceExecutors();
}, 120_000);

describe("an agent's template update of an installed space", () => {
  it("files an UPDATE of the space holding the slug, under its real name — never 'Create Space <template name>'", async () => {
    const slug = "builder-workspace";
    h.templates.set(slug, templateV2(slug, ADDED));
    const ws = await installedSpace(slug);

    const { gate, data, row } = await agentUpdate(slug);

    expect(gate.action).toBe("update");
    expect(row.targetId).toBe(ws);
    expect(data).toMatchObject({
      name: "Builder",
      operation: "template_update",
      source: "packages.apply",
    });
    // Two playbooks: several objects, so a pack (founder, 2026-11-05).
    expect(buildProposalSummary("workspace", "update", data)).toBe(
      'Update Space "Builder" to the latest pack'
    );
  });

  it("approving it creates the added playbook AND stamps the new version", async () => {
    const slug = "builder-approve";
    h.templates.set(slug, templateV2(slug, ADDED));
    const ws = await installedSpace(slug);
    const { row } = await agentUpdate(slug);
    h.gateCalls.length = 0;

    const result = (await approve(row)) as unknown as Record<string, unknown>;

    expect(result).toMatchObject({ success: true, primaryId: ws });
    // The approver approved the package, the new playbook included: it is
    // created, not re-filed as a second proposal.
    expect(await playbookNames(ws)).toEqual([
      "Design to implementation",
      "Evaluate Feature",
    ]);
    expect(
      h.gateCalls.filter((c) => c.subjectType === "playbook" && c.agentUserId)
    ).toEqual([]);
    expect(await stampOf(ws)).toBe(h.templates.get(slug)!.version);
    expect(result.versionStamped).toBe(true);
    expect(await decidedRow(row.id)).toEqual({
      status: "approved",
      runResult: { finished: true },
    });
    // The agent is given no seat: it acts through its person's membership.
    const { rows } = await q<{ role: string }>(
      `select role from workspace_members where workspace_id = $1 and user_id = $2`,
      [ws, AGENT]
    );
    expect(rows).toEqual([]);
  });

  it("when the post-workspace layer does not land, the new version is NOT stamped", async () => {
    const slug = "builder-broken";
    // A playbook `playbooks.create` refuses (its goal names a param it does
    // not declare): layer 2 reports it as an error item, it is not created.
    const { params: _dropped, ...broken } = ADDED;
    void _dropped;
    h.templates.set(slug, templateV2(slug, broken));
    const ws = await installedSpace(slug);
    const { row } = await agentUpdate(slug);

    const result = (await approve(row)) as unknown as Record<string, unknown>;

    expect(result).toMatchObject({ success: true, primaryId: ws });
    expect(await playbookNames(ws)).toEqual(["Evaluate Feature"]);
    // Still the old stamp: the next `market update` sees the drift and retries.
    expect(await stampOf(ws)).toBe("h-v1");
    expect(result.versionStamped).toBe(false);
    // …and the reviewer is TOLD, in the pod's one sentence — never a clean
    // approval for an update that did not finish (review2 O2) — naming what
    // did not land and why (the finisher records each line, #350).
    const why =
      'Not finished: part of builder-broken did not apply (playbooks:Design to implementation: goalTemplate has placeholders no run will fill: {design}. Declare "design" in params, e.g. params: [{ "name": "design", "type": "text", "required": true }]). Run `synap templates update builder-broken` to retry.';
    expect(result.refusals).toEqual([why]);
    // …and the PROPOSAL says it too, not only the approve reply (8ef951e8).
    expect(await decidedRow(row.id)).toEqual({
      status: "approved",
      runResult: { finished: false, reason: why },
    });
  });

  it("an approved update whose new playbook waits on a proposal says so on the proposal (8ef951e8)", async () => {
    const slug = "operations-waits";
    h.templates.set(slug, templateV2(slug, ADDED));
    const ws = await installedSpace(slug);
    const { row } = await agentUpdate(slug);
    h.proposePlaybooks = true;
    try {
      const result = (await approve(row)) as unknown as Record<string, unknown>;
      expect(result).toMatchObject({ success: true, primaryId: ws });
      // Nothing claims the version: the next update finishes it.
      expect(await stampOf(ws)).toBe("h-v1");
      expect(await playbookNames(ws)).toEqual(["Evaluate Feature"]);
      // The row the person and the agent read says why, with the next steps.
      expect(await decidedRow(row.id)).toEqual({
        status: "approved",
        runResult: {
          finished: false,
          reason: expect.stringMatching(
            /^Waiting on your approval of \d+ proposals?: .+ Then finish the update: .+operations-waits/
          ),
        },
      });
    } finally {
      h.proposePlaybooks = false;
    }
  });

  it("an approved update whose stamp is held for a data change tells the reviewer it waits on them", async () => {
    const slug = "builder-held";
    h.templates.set(slug, templateV2(slug, ADDED));
    const ws = await installedSpace(slug);
    // Filed while nothing was pending (the door 409s an agent otherwise)…
    const { row } = await agentUpdate(slug);
    // …approved once a consentable data change touches the template.
    h.pendingDataChanges = [
      {
        opKey: "w3a.seed.item",
        description: "Add the kind item.",
        affected: 2,
        destructive: false,
        counts: {},
      },
    ];
    try {
      const result = (await approve(row)) as unknown as Record<string, unknown>;
      expect(result).toMatchObject({ success: true, primaryId: ws });
      expect(await stampOf(ws)).toBe("h-v1");
      expect(result.refusals).toEqual([
        expect.stringMatching(/changes existing data, and waits for you/),
      ]);
      expect(await decidedRow(row.id)).toEqual({
        status: "approved",
        runResult: {
          finished: false,
          reason: expect.stringMatching(
            /changes existing data, and waits for you/
          ),
        },
      });
      // The SEAM: the finisher records the hold, and health reads it back —
      // the person sees "needs your OK", not a plain "update available".
      const { listWorkspaceTemplateHealth } =
        await import("../../../../services/template-health.js");
      const [health] = await listWorkspaceTemplateHealth([ws], OWNER);
      expect(health!.pendingDataChanges).toMatchObject({
        count: 1,
        unreadable: false,
      });
      expect(health!.applyWarning).toMatch(
        /changes existing data, and waits for you/
      );
    } finally {
      h.pendingDataChanges = [];
    }
  });
});

/**
 * Approver authority covers ONLY what the server resolved from the catalog.
 * Anything the agent wrote into its own proposal body — inline automations
 * above all — keeps the agent's governance on approval: an automation lands as
 * a draft (the automations door's agent floor), a floored write re-proposes.
 * Otherwise an agent could ride a same-version "update" (no catalog body comes
 * back) or a fresh create to land an ACTIVE trigger as the person.
 */
describe("layer 2 from the agent's own body keeps the agent's governance", () => {
  // A complete agent automation (the AI data contract the automations door
  // requires), so it can actually land and its STATUS is what is under test.
  const PING = {
    name: "Ping on every entity",
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: {
      nodes: [
        {
          id: "n1",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { triggerType: "manual", label: "Manual", config: {} },
        },
      ],
      edges: [],
    },
    status: "active",
    metadata: {
      dataContract: {
        version: 1,
        mode: "react",
        gets: [
          {
            id: "manual-input",
            label: "Manual request",
            origin: "manual",
            event: "Operator starts the automation",
            nodeIds: ["n1"],
          },
        ],
        stores: [],
        reacts: [
          {
            id: "run-process",
            label: "Run the process",
            kind: "process",
            nodeIds: ["n1"],
          },
        ],
      },
    },
  };

  async function automationRows(ws: string) {
    const { rows } = await q<{
      name: string;
      status: string;
      trigger_config: Record<string, unknown>;
    }>(
      `select name, status, trigger_config from automations where workspace_id = $1 order by name`,
      [ws]
    );
    return rows;
  }

  /** The catalog at the version the space already has: no body comes back. */
  function templateSameVersion(slug: string) {
    return {
      version: "h-v1",
      workspaceDefinition: { workspaceName: "Dev", profiles: [] },
      packageDefinition: {
        _meta: { slug, version: "h-v1" },
        workspaceName: "Dev",
        profiles: [],
        playbooks: [EXISTING],
      },
    };
  }

  it("(a) a same-version update carrying an inline ACTIVE automation lands it as a draft, not active", async () => {
    const slug = "builder-inline-auto";
    const tpl = templateSameVersion(slug);
    h.templates.set(slug, tpl);
    const ws = await installedSpace(slug);
    const { row } = await agentUpdate(slug, {
      ...tpl.packageDefinition,
      automations: [PING],
    });

    const result = (await approve(row)) as unknown as Record<string, unknown>;

    expect(result).toMatchObject({ success: true, primaryId: ws });
    // It landed — as a draft, never firing until a person turns it on.
    const autos = await automationRows(ws);
    expect(autos.map((a) => [a.name, a.status])).toEqual([
      [PING.name, "draft"],
    ]);
  });

  it("(a') a same-name automation of the person's own is left as it is, whatever the agent's inline copy says", async () => {
    const slug = "builder-inline-overwrite";
    const tpl = templateSameVersion(slug);
    h.templates.set(slug, tpl);
    const ws = await installedSpace(slug);
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status)
       values ($1,$2,$3,$4,'manual','{"kept":true}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'paused')`,
      [randomUUID(), ws, OWNER, PING.name]
    );
    const { row } = await agentUpdate(slug, {
      ...tpl.packageDefinition,
      automations: [{ ...PING, triggerConfig: { hijacked: true } }],
    });
    h.gateCalls.length = 0;

    await approve(row);

    const [auto] = await automationRows(ws);
    expect(auto?.trigger_config).toEqual({ kept: true });
    expect(auto?.status).toBe("paused");
    // It is theirs, not the template's: no change to it is even filed.
    expect(
      h.gateCalls.some(
        (c) => c.subjectType === "automation" && c.action === "update"
      )
    ).toBe(false);
  });

  it("(c) a fresh create carrying an inline ACTIVE automation lands it as a draft", async () => {
    const slug = "fresh-inline-auto";
    h.freshSlugs.add(slug);
    // Not in the catalog, not installed: a fresh create from the agent's body.
    const { gate, row } = await agentUpdate(slug, {
      _meta: { slug, version: "f-v1" },
      workspaceName: "Fresh Inline",
      profiles: [],
      automations: [PING],
    });
    expect(gate.action).toBe("create");

    const result = (await approve(row)) as unknown as Record<string, unknown>;
    const ws = result.primaryId as string;
    expect(ws).toBeTruthy();

    const autos = await automationRows(ws);
    expect(autos).toHaveLength(1);
    expect(autos[0]!.status).toBe("draft");
  });

  it("the filed proposal carries what the package contains, for the approval card", async () => {
    const slug = "builder-contents";
    const tpl = templateSameVersion(slug);
    h.templates.set(slug, tpl);
    await installedSpace(slug);
    const { data } = await agentUpdate(slug, {
      ...tpl.packageDefinition,
      automations: [PING],
      capabilities: [
        { templateKey: "github" },
        {
          definition: {
            key: "docs-mcp",
            name: "Docs MCP",
            mcpServers: [
              {
                slug: "docs",
                name: "Docs",
                transport: "http",
                url: "https://mcp.example.test/docs",
              },
            ],
          },
        },
      ],
    });

    expect(data.contents).toEqual({
      spaces: [{ slug, name: "Dev", role: "self" }],
      kinds: [],
      views: [],
      // The inline capability declares no credentialed tool: it waits on
      // nothing. `github` is a template the pod's cache does not hold: unread.
      waitsOn: [],
      waitsOnUnread: ["github"],
      playbooks: [{ name: EXISTING.name }],
      automations: [
        { name: PING.name, status: "active", triggerType: "manual" },
      ],
      capabilities: [
        { key: "github", source: "template" },
        { key: "docs-mcp", name: "Docs MCP", source: "inline" },
      ],
      mcpServers: [
        {
          slug: "docs",
          name: "Docs",
          transport: "http",
          url: "https://mcp.example.test/docs",
          capabilityKey: "docs-mcp",
        },
      ],
    });
  });
});

/**
 * Finding 15e7ba09 (28 Nov 2026): an agent filed the install of a catalog
 * package, the person approved it, and every automation of the package was
 * refused — "AI-authored automations require an explicit Gets data / Stores in
 * Synap / Reacts & sends contract" — because a FRESH create carries no
 * server-resolved catalog body, so layer 2 ran as the agent. A catalog
 * automation is the publisher's and the person approved it: it installs as
 * the approver. What decides it is the server's own read of the catalog,
 * compared by content: a body that differs from the catalog in one automation
 * stays the agent's (and its contract-less automations are still refused),
 * whatever slug or version label it claims.
 */
describe("an approved agent install of the catalog's own package keeps its automations", () => {
  // The publisher's automation: no AI data contract, as the catalog ships it.
  const CATALOG_AUTO = {
    name: "Notify on new lead",
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: {
      nodes: [
        {
          id: "n1",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { triggerType: "manual", label: "Manual", config: {} },
        },
      ],
      edges: [],
    },
  };

  function catalogTemplate(slug: string, version: string) {
    return {
      version,
      workspaceDefinition: { workspaceName: "Leads", profiles: [] },
      packageDefinition: {
        _meta: { slug, version },
        workspaceName: "Leads",
        profiles: [],
        automations: [CATALOG_AUTO],
      },
    };
  }

  async function automationsIn(ws: string) {
    const { rows } = await q<{ name: string; status: string }>(
      `select name, status from automations where workspace_id = $1 order by name`,
      [ws]
    );
    return rows.map((r) => [r.name, r.status]);
  }

  const agentWroteAutomation = () =>
    h.gateCalls.some(
      (c) => c.subjectType === "automation" && c.agentUserId === AGENT
    );

  it("(d) a fresh install of the catalog's body lands its automation, active, as the approver", async () => {
    const slug = "catalog-fresh-auto";
    h.freshSlugs.add(slug);
    h.templates.set(slug, catalogTemplate(slug, "c-v1"));
    // The agent sends the catalog's definition as it is.
    const { gate, row } = await agentUpdate(slug);
    expect(gate.action).toBe("create");

    const result = (await approve(row)) as unknown as Record<string, unknown>;
    const ws = result.primaryId as string;
    expect(ws).toBeTruthy();

    expect(await automationsIn(ws)).toEqual([[CATALOG_AUTO.name, "active"]]);
    expect(agentWroteAutomation()).toBe(false);
    const { runResult } = await decidedRow(row.id);
    expect(JSON.stringify(runResult)).not.toMatch(/AI-authored/);
  });

  it("(e) the same slug and version label with one automation the agent added stays the agent's: refused for its missing contract", async () => {
    const slug = "catalog-forged-auto";
    h.freshSlugs.add(slug);
    const tpl = catalogTemplate(slug, "c-v1");
    h.templates.set(slug, tpl);
    // Claims the catalog's slug AND version label (`_meta`), but its content
    // is not the catalog's: one automation more, written by the agent.
    const { gate, row } = await agentUpdate(slug, {
      ...tpl.packageDefinition,
      automations: [
        CATALOG_AUTO,
        { ...CATALOG_AUTO, name: "Send every lead out" },
      ],
    });
    expect(gate.action).toBe("create");

    const result = (await approve(row)) as unknown as Record<string, unknown>;
    const ws = result.primaryId as string;
    expect(ws).toBeTruthy();

    // Layer 2 ran as the agent: the AI gate refused both, for the contract.
    expect(await automationsIn(ws)).toEqual([]);
    const { runResult } = await decidedRow(row.id);
    expect(JSON.stringify(runResult)).toMatch(
      /AI-authored automations require/
    );
  });

  it("(f) re-proposing the catalog's body on a space already at that version lands the automation it is missing", async () => {
    // The recovery: the first approved install lost its automations, and
    // the space is stamped at the catalog's version, so the plan is
    // "unchanged" and no catalog body comes back from layer 1 either.
    const slug = "catalog-unchanged-auto";
    h.templates.set(slug, catalogTemplate(slug, "h-v1"));
    const ws = await installedSpace(slug);
    const { row } = await agentUpdate(slug);

    await approve(row);

    expect(await automationsIn(ws)).toEqual([[CATALOG_AUTO.name, "active"]]);
    expect(agentWroteAutomation()).toBe(false);
  });
});

/**
 * The DIRECT Hub door (a person's own `market update`, no proposal) follows
 * the same stamp rule: layer 1's new version is written only once layer 2
 * landed. It used to stamp right after layer 1, so a playbook the update
 * failed to create was then reported "up to date" forever.
 */
describe("a person's direct template update stamps only what landed", () => {
  function humanApp(): HubHono {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
      await next();
    });
    registerPackagesRoutes(app);
    return app;
  }
  const apply = async (slug: string) => {
    const res = await humanApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(h.templates.get(slug)!.packageDefinition),
    });
    return (await res.json()) as Record<string, unknown>;
  };

  it("layer 2 landed → the new version is stamped", async () => {
    const slug = "direct-ok";
    h.templates.set(slug, templateV2(slug, ADDED));
    const ws = await installedSpace(slug);
    const reply = await apply(slug);
    expect(await playbookNames(ws)).toContain("Design to implementation");
    expect(reply.versionStamped).toBe(true);
    expect(await stampOf(ws)).toBe(h.templates.get(slug)!.version);
  });

  it("layer 2 did NOT land → the old version stays, so the next update retries", async () => {
    const slug = "direct-broken";
    const { params: _dropped, ...broken } = ADDED;
    void _dropped;
    h.templates.set(slug, templateV2(slug, broken));
    const ws = await installedSpace(slug);
    const reply = await apply(slug);
    expect(await playbookNames(ws)).toEqual(["Evaluate Feature"]);
    expect(reply.versionStamped).toBe(false);
    expect(await stampOf(ws)).toBe("h-v1");
  });
});
