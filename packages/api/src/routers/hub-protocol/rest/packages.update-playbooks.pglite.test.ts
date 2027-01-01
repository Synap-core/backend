/**
 * A template UPDATE reaches an EXISTING space's playbooks — through the real
 * `POST /packages/apply` door, the real applier and the real `playbooks.create`
 * / `playbooks.update` on PGlite.
 *
 * The defect: boot reports a playbook the template added after install as
 * `missing` (it never creates one) and used to stamp the template version
 * anyway. The next `synap templates update <slug>` then read `outcome:
 * "unchanged"` and skipped the whole post-workspace layer, so "Win a deal" (and
 * every other new catalog playbook) reached an existing CRM space never.
 *
 * Pinned here, from the door's input to the stored rows:
 *  (1) a template playbook with no row is CREATED, also on an "unchanged" apply,
 *      stamped with its source and with its activators converged;
 *  (2) a reworked playbook (new stages + activators) converges and its
 *      activators are converged into rules;
 *  (3) an owner-edited field is kept, an owner-archived playbook is not brought
 *      back;
 *  and boot's report withholds the stamp while a playbook is missing.
 *
 * The activator compile itself (activators → governed rules) is
 * `playbook-activators.test.ts`'s; here the pass is spied to prove it RUNS for
 * each created / changed row.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  converged: [] as string[],
  /** Passes that ran as a pod start: they compile nothing new. */
  atStart: [] as string[],
  materialize: null as null | ((...a: unknown[]) => unknown),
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
    // Layer 1's own dry run is not under test: nothing is left there.
    reconcileWorkspaceFromDefinition: async () => ({
      items: { held: {}, added: {}, left: {}, views: [] },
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
  };
});
vi.mock("../../../services/preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: vi.fn(),
}));
// Layer 1 (the space itself) is not under test: the space exists and its
// stamp already equals the template's — the "unchanged" outcome.
// The ONE apply (`applyTemplate`, W2) asks the core for deps/compose only
// (`deferCreate`), then runs its layer one: the staged "created" answer is
// handed to layer one (mocked here), so the space is staged as before.
const shim = vi.hoisted(() => ({
  created: null as null | Record<string, unknown>,
}));
vi.mock("../../../services/template-apply/layer-one.js", () => ({
  applyLayerOne: async () => {
    const c = shim.created ?? {};
    return {
      action:
        c.outcome === "unchanged"
          ? { kind: "unchanged", checked: true }
          : { kind: "resync", reason: "stale", reopen: false },
      ...c,
    };
  },
}));
vi.mock("../../../services/workspace-materialization-service.js", () => ({
  materializeWorkspaceCore: async (...a: unknown[]) => {
    const r = (await h.materialize!(...a)) as {
      status?: string;
      created?: Record<string, unknown>;
    };
    if (r?.status !== "created") return r;
    shim.created = r.created ?? null;
    return { status: "resolved", dependencies: [] };
  },
  materializeReportStatus: () => "composed",
  ComposeBaseUnavailableError: class extends Error {},
  DependencyResolutionError: class extends Error {},
  ComposeBaseNotFoundError: class extends Error {},
  ComposeOverlayError: class extends Error {},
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
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock(
  "../../../services/playbooks/playbook-activators.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    convergePlaybookActivatorsSafely: async (i: {
      playbookId: string;
      atStart?: boolean;
    }) => {
      (i.atStart ? h.atStart : h.converged).push(i.playbookId);
    },
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { automationDefinitionHash, TEMPLATE_ITEMS_MAX } from "@synap/database";
import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerPackagesRoutes } from "./packages.js";
import type { HubHono, HubVariables } from "./_shared.js";
import {
  planPlaybookReconcile,
  projectPlaybookDefinition,
  stampPlaybookMarketSource,
} from "../../../services/playbooks/playbook-market-source.js";
import { withLivePlaybookNames } from "../../../services/playbooks/template-playbook-names.js";
import {
  applyItemChoices,
  archiveItemChoices,
  assertItemChoices,
  itemChoices,
  readTemplateItems,
} from "../../../services/template-apply/template-items.js";
import {
  playbookReportConverged,
  reconcileWorkspacePlaybooksToTemplate,
} from "../../../services/playbooks/reconcile-installed-playbooks.js";

const OWNER = randomUUID();
const WS = randomUUID();
const SLUG = "crm";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const STAGE = (key: string, category: string, subjectStatus?: string) => ({
  key,
  name: key[0]!.toUpperCase() + key.slice(1),
  category,
  ...(subjectStatus ? { subjectStatus } : {}),
});

/** What the space was installed from (template v1). */
const V1 = {
  qualify: {
    name: "Qualify a lead",
    goalTemplate: "Qualify {deal}",
    params: [{ name: "deal", type: "entity", label: "Deal" }],
    stages: [STAGE("research", "started")],
    subjectProfile: { profileSlug: "deal" },
  },
  weekly: {
    name: "Weekly pipeline",
    description: "Review the pipeline",
    goalTemplate: "Review the pipeline",
  },
  oldReview: {
    name: "Old review",
    goalTemplate: "Review",
  },
};

/** The catalog's current template (v2): reworked, edited, and one ADDED. */
const V2_PLAYBOOKS = [
  {
    ...V1.qualify,
    stages: [
      STAGE("research", "started", "qualifying"),
      STAGE("decide", "started", "proposal"),
    ],
    subjectProfile: { profileSlug: "deal", statusProperty: "dealStage" },
    activators: [{ on: "created", mode: "propose" }],
  },
  { ...V1.weekly, description: "Review the pipeline every Monday" },
  V1.oldReview,
  {
    name: "Win a deal",
    goalTemplate: "Win {deal}",
    params: [{ name: "deal", type: "entity", label: "Deal" }],
    stages: [
      STAGE("propose", "started", "proposal"),
      STAGE("close", "completed", "won"),
    ],
    subjectProfile: { profileSlug: "deal", statusProperty: "dealStage" },
    activators: [{ on: "enters_status", status: "proposal", mode: "propose" }],
  },
];

async function insertInstalled(
  def: Record<string, unknown>,
  live: Record<string, unknown> = {},
  status = "active",
  at: { workspaceId: string; packageSlug: string } = {
    workspaceId: WS,
    packageSlug: SLUG,
  }
): Promise<string> {
  const id = randomUUID();
  const projected = projectPlaybookDefinition(def) as Record<string, unknown>;
  const row = { ...projected, ...live };
  const metadata = stampPlaybookMarketSource({}, projected, {
    packageSlug: at.packageSlug,
    packageVersion: "h-v1",
    installedAt: "2026-09-01T00:00:00.000Z",
  });
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, description, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, subject_profile, metadata, version)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,$8::jsonb,'[]'::jsonb,$9,'is-agent',$10::jsonb,$11::jsonb,1)`,
    [
      id,
      at.workspaceId,
      OWNER,
      def.name,
      (row.description as string | undefined) ?? null,
      row.goalTemplate,
      JSON.stringify(row.params ?? []),
      JSON.stringify(row.stages ?? []),
      status,
      row.subjectProfile ? JSON.stringify(row.subjectProfile) : null,
      JSON.stringify(metadata),
    ]
  );
  return id;
}

async function fullRow(id: string): Promise<Record<string, unknown>> {
  const { db, eq, playbooks } = await import("@synap/database");
  const [row] = await db.select().from(playbooks).where(eq(playbooks.id, id));
  return row as unknown as Record<string, unknown>;
}

async function rowsByName(): Promise<
  Map<string, Array<Record<string, unknown>>>
> {
  const { rows } = await q(
    `select id, name, status, description, stages, subject_profile, metadata from playbooks where workspace_id = $1`,
    [WS]
  );
  const out = new Map<string, Array<Record<string, unknown>>>();
  for (const r of rows as Array<Record<string, unknown>>) {
    const list = out.get(r.name as string) ?? [];
    list.push(r);
    out.set(r.name as string, list);
  }
  return out;
}

function buildApp(): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    await next();
  });
  registerPackagesRoutes(app);
  return app;
}

const ids = { qualify: "", weekly: "", oldReview: "" };

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'CRM',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, is_active) values ($1,'deal','Deal','system',true)`,
    [randomUUID()]
  );
  // The space as v1 installed it — then the owner edited one playbook's
  // description and archived another.
  ids.qualify = await insertInstalled(V1.qualify);
  ids.weekly = await insertInstalled(V1.weekly, {
    description: "Our own Monday ritual",
  });
  ids.oldReview = await insertInstalled(V1.oldReview, {}, "archived");
  h.materialize = async () => ({
    status: "created",
    workspaceId: WS,
    created: { workspaceId: WS, created: false, outcome: "unchanged" },
  });
}, 120_000);

describe("a template update reaches an existing space's playbooks", () => {
  it("boot reports the added playbook missing and withholds the stamp; the owner's archive is not missing", async () => {
    const report = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: V2_PLAYBOOKS,
      packageSlug: SLUG,
      packageVersion: "h-v2",
      installedAt: new Date().toISOString(),
      dryRun: true,
    });
    expect(report.missing).toEqual(["Win a deal"]);
    expect(report.ownerArchived).toEqual(["Old review"]);
    expect(playbookReportConverged(report)).toBe(false);
  });

  it("a pod start leaves the playbook whose trigger the template added, compiles nothing, and keeps the update offered", async () => {
    h.converged = [];
    h.atStart = [];
    const before = (await rowsByName()).get("Qualify a lead");
    const report = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: V2_PLAYBOOKS,
      packageSlug: SLUG,
      packageVersion: "h-v2",
      installedAt: new Date().toISOString(),
    });
    expect(
      report.results.find((r) => r.name === "Qualify a lead")
    ).toMatchObject({
      kind: "held",
      applied: [],
      held: ["stages", "subjectProfile"],
    });
    expect(playbookReportConverged({ ...report, missing: [] })).toBe(false);
    expect((await rowsByName()).get("Qualify a lead")).toEqual(before);
    expect(h.converged).toEqual([]);
    // The update a person sees names it (`previewSpaceTemplateUpdate`).
    const plan = planPlaybookReconcile({
      row: await fullRow(ids.qualify),
      templateElement: V2_PLAYBOOKS[0],
      packageSlug: SLUG,
      packageVersion: "h-v2",
    });
    expect(plan.applied).toContain("subjectProfile");
  });

  it("POST /packages/apply on an UNCHANGED space creates the added playbook, converges the reworked one, keeps the owner's edit and archive", async () => {
    h.converged = [];
    const res = await buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v2" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks: V2_PLAYBOOKS,
      }),
    });
    const body = (await res.json()) as {
      playbooks?: Array<Record<string, unknown>>;
    };
    expect(res.status, JSON.stringify(body)).toBe(201);
    const outcome = new Map(
      (body.playbooks ?? []).map((p) => [p.name as string, p])
    );

    // (1) the added playbook is created, source-stamped, activators converged.
    expect(
      outcome.get("Win a deal"),
      JSON.stringify(body.playbooks)
    ).toMatchObject({ status: "created" });
    const rows = await rowsByName();
    const win = rows.get("Win a deal");
    expect(win).toHaveLength(1);
    expect(win![0]!.status).toBe("active");
    expect(
      (win![0]!.metadata as { marketSource?: { packageSlug?: string } })
        .marketSource?.packageSlug
    ).toBe(SLUG);
    expect(
      (win![0]!.subject_profile as { activators?: unknown }).activators
    ).toEqual([{ on: "enters_status", status: "proposal", mode: "propose" }]);
    expect(h.converged).toContain(win![0]!.id);

    // (2) the reworked playbook converges: new stages + activators, rule pass ran.
    expect(outcome.get("Qualify a lead")).toMatchObject({
      status: "reused",
      reconcile: { kind: "updated" },
    });
    const qualify = rows.get("Qualify a lead")![0]!;
    expect(
      (qualify.stages as Array<{ key: string }>).map((s) => s.key)
    ).toEqual(["research", "decide"]);
    expect(qualify.subject_profile).toMatchObject({
      profileSlug: "deal",
      statusProperty: "dealStage",
      activators: [{ on: "created", mode: "propose" }],
    });
    expect(h.converged).toContain(ids.qualify);

    // (3) the owner's edit is kept and reported; the archive stays archived.
    expect(rows.get("Weekly pipeline")![0]!.description).toBe(
      "Our own Monday ritual"
    );
    expect(
      (outcome.get("Weekly pipeline")!.reconcile as { ownerOwned: string[] })
        .ownerOwned
    ).toContain("description");
    expect(outcome.get("Old review")).toMatchObject({
      status: "owner-archived",
      playbookId: ids.oldReview,
    });
    expect(rows.get("Old review")).toHaveLength(1);
    expect(rows.get("Old review")![0]!.status).toBe("archived");
  });

  it("after the apply, boot's report converges (the stamp is earned) and a second apply creates nothing", async () => {
    const report = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: V2_PLAYBOOKS,
      packageSlug: SLUG,
      packageVersion: "h-v2",
      installedAt: new Date().toISOString(),
      dryRun: true,
    });
    expect(report.missing).toEqual([]);
    expect(playbookReportConverged(report)).toBe(true);

    await buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v2" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks: V2_PLAYBOOKS,
      }),
    });
    const rows = await rowsByName();
    expect(rows.get("Win a deal")).toHaveLength(1);
    expect(rows.get("Old review")).toHaveLength(1);
  });

  it("a pod start writes no text the template changed; one that is as the template says counts as reached", async () => {
    const def = { name: "No trigger", goalTemplate: "Work" };
    const id = await insertInstalled(def);
    const before = await fullRow(id);
    h.converged = [];
    const start = (goalTemplate: string) =>
      reconcileWorkspacePlaybooksToTemplate({
        workspaceId: WS,
        userId: OWNER,
        templatePlaybooks: [{ ...def, goalTemplate }],
        packageSlug: SLUG,
        packageVersion: "h-v2",
        installedAt: new Date().toISOString(),
      });
    const report = await start("Work harder");
    expect(report.failed).toEqual([]);
    expect(report.results[0]).toMatchObject({
      kind: "held",
      applied: [],
      held: ["goalTemplate"],
    });
    expect(playbookReportConverged(report)).toBe(false);
    expect(await fullRow(id)).toEqual(before);
    expect(h.converged).toEqual([]);
    expect(playbookReportConverged(await start("Work"))).toBe(true);
  });

  it("an update gives only the permissions it adds: one a person took away stays away", async () => {
    await h.client!.exec(
      `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
    );
    const skill = async (name: string) => {
      const id = randomUUID();
      await q(
        `insert into skills (id, user_id, name, category) values ($1,$2,$3,'x')`,
        [id, OWNER, name]
      );
      return id;
    };
    const [mail, calendar] = [
      await skill("send_mail_k"),
      await skill("calendar_k"),
    ];
    const def = (...tools: string[]) => ({
      name: "Plan the day",
      goalTemplate: "Plan",
      tools,
    });
    const id = await insertInstalled(def("send_mail_k"));
    const setTools = (tools: string[]) =>
      q(`update playbooks set tools = $2::jsonb where id = $1`, [
        id,
        JSON.stringify(tools),
      ]);
    await setTools(["send_mail_k"]);
    const granted = async () =>
      (
        (await q(`select to_id from links where from_id = $1`, [id]))
          .rows as Array<{ to_id: string }>
      )
        .map((r) => r.to_id)
        .sort();
    const apply = async (...tools: string[]) => {
      const res = await buildApp().request("/packages/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _meta: { slug: SLUG, version: "h-v3" },
          workspaceName: "CRM",
          profiles: [{ slug: "deal", displayName: "Deal" }],
          playbooks: [def(...tools)],
        }),
      });
      expect(res.status, await res.clone().text()).toBe(201);
    };
    // The person took the mail permission away: the page says what is added.
    const plan = planPlaybookReconcile({
      row: await fullRow(id),
      templateElement: def("send_mail_k", "calendar_k"),
      packageSlug: SLUG,
      packageVersion: "h-v3",
    });
    expect(plan.toolsAdded).toEqual(["calendar_k"]);
    await apply("send_mail_k", "calendar_k");
    expect(await granted()).toEqual([calendar]);

    // Their own list of tools is kept: nothing is given.
    await q(`delete from links where from_id = $1`, [id]);
    await setTools(["mine"]);
    await apply("send_mail_k", "calendar_k", "another_k");
    expect(await granted()).toEqual([]);

    // An install that stopped before giving any owes them all, once.
    await setTools(["send_mail_k", "calendar_k"]);
    await q(
      `update playbooks set metadata = jsonb_set(metadata, '{marketSource,grantsOwed}', 'true') where id = $1`,
      [id]
    );
    await apply("send_mail_k", "calendar_k");
    expect(await granted()).toEqual([mail, calendar].sort());
    expect(
      ((await fullRow(id)).metadata as { marketSource: object }).marketSource
    ).not.toHaveProperty("grantsOwed");
  });

  it("a person's own playbook with the template's name: no start and no update touches it, and none is made beside it", async () => {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata, version)
       values ($1,$2,$3,'Expert panel','My own way','active','is-agent','{}'::jsonb,1)`,
      [id, WS, OWNER]
    );
    const before = await fullRow(id);
    const panel = {
      name: "Expert panel",
      goalTemplate: "Ask the experts",
      description: "Ask several experts",
      grants: ["search"],
      activators: [{ on: "created", mode: "run" }],
    };
    h.converged = [];
    const report = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: [panel],
      packageSlug: SLUG,
      packageVersion: "h-v3",
      installedAt: new Date().toISOString(),
    });
    expect(report.results[0]).toMatchObject({ kind: "yours", applied: [] });
    // Nothing waits for it: the update can finish.
    expect(playbookReportConverged(report)).toBe(true);

    const res = await buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v3" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks: [panel],
      }),
    });
    const body = (await res.json()) as { playbooks?: unknown[] };
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(body.playbooks).toEqual([{ name: "Expert panel", status: "yours" }]);
    expect(await fullRow(id)).toEqual(before);
    expect((await rowsByName()).get("Expert panel")).toHaveLength(1);
    expect(
      (await q(`select * from links where from_id = $1`, [id])).rows
    ).toEqual([]);
    expect(h.converged).toEqual([]);
    await q(`delete from playbooks where id = $1`, [id]);
  });

  it("a link declared before the playbook it follows is compiled once that one is installed", async () => {
    h.converged = [];
    const res = await buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v3" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks: [
          {
            name: "After the call",
            goalTemplate: "Follow up",
            subjectProfile: { profileSlug: "deal" },
            activators: [
              { on: "run_ended", playbook: "The call", mode: "run" },
            ],
          },
          { name: "The call", goalTemplate: "Call" },
        ],
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const rows = await rowsByName();
    const after = rows.get("After the call")![0]!.id as string;
    const call = rows.get("The call")![0]!.id as string;
    expect(h.converged.lastIndexOf(after)).toBeGreaterThan(
      h.converged.indexOf(call)
    );
  });
});

describe("a template rename reaches an existing space's playbooks (after the updates above)", () => {
  it("a playbook the template renamed: no pass renames it or makes a second one, its new content and its key still land", async () => {
    // The person renames one the template named (its last pass recorded that).
    await q(`update playbooks set name = 'Mon tri' where id = $1`, [
      ids.qualify,
    ]);
    const V3 = V2_PLAYBOOKS.map((p) =>
      p.name === "Weekly pipeline"
        ? {
            ...p,
            name: "Monday pipeline",
            formerNames: ["Weekly pipeline"],
            goalTemplate: "Review the pipeline on Monday",
          }
        : p.name === "Qualify a lead"
          ? {
              ...p,
              name: "Sort a lead",
              formerNames: ["Qualify a lead"],
              key: "qualify-lead",
            }
          : p
    );
    const boot = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: V3,
      packageSlug: SLUG,
      packageVersion: "h-v3",
      installedAt: new Date().toISOString(),
    });
    expect(boot.missing).toEqual([]);
    expect(boot.names).toEqual([
      expect.objectContaining({ from: "Mon tri", outcome: "yours" }),
      expect.objectContaining({ from: "Weekly pipeline", outcome: "offered" }),
    ]);
    expect(playbookReportConverged(boot)).toBe(false);

    const res = await buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v3" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks: V3,
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const rows = await rowsByName();
    expect(rows.get("Weekly pipeline")!.map((r) => r.id)).toEqual([ids.weekly]);
    expect(rows.get("Mon tri")!.map((r) => r.id)).toEqual([ids.qualify]);
    expect(rows.has("Monday pipeline")).toBe(false);
    expect(rows.has("Sort a lead")).toBe(false);
    const [weekly] = (
      await q(`select goal_template from playbooks where id = $1`, [ids.weekly])
    ).rows as Array<{ goal_template: string }>;
    expect(weekly!.goal_template).toBe("Review the pipeline on Monday");
    // What an app finds it by, whatever it is called.
    expect(rows.get("Mon tri")![0]!.metadata).toMatchObject({
      marketSource: { packageSlug: SLUG, key: "qualify-lead" },
    });
  });

  it("a start records no name on a playbook, and its key only where nothing waits", async () => {
    const start = (element: object) =>
      reconcileWorkspacePlaybooksToTemplate({
        workspaceId: WS,
        userId: OWNER,
        templatePlaybooks: [element],
        packageSlug: SLUG,
        packageVersion: "h-v3",
        installedAt: new Date().toISOString(),
      });
    const row = async (id: string) =>
      (await q(`select * from playbooks where id = $1`, [id]))
        .rows[0] as Record<string, unknown>;
    const def = {
      name: "Close a file",
      goalTemplate: "Close",
      subjectProfile: { profileSlug: "deal" },
    };
    const id = await insertInstalled(def);
    const before = await row(id);
    // Held: the update brings a trigger. The row stays exactly as it was.
    const held = await start({
      ...def,
      key: "close-file",
      subjectProfile: {
        profileSlug: "deal",
        activators: [{ on: "created", mode: "run" }],
      },
    });
    expect(held.results[0]).toMatchObject({ kind: "held" });
    expect(await row(id)).toEqual(before);
    // Nothing waits: the key lands, the name is not recorded.
    await start({ ...def, key: "close-file" });
    const source = (
      (await row(id)).metadata as {
        marketSource: { key?: string; baseline: object };
      }
    ).marketSource;
    expect(source.key).toBe("close-file");
    expect(source.baseline).not.toHaveProperty("name");
    // Another key later never replaces it.
    const keyed = await row(id);
    await start({ ...def, key: "other-key" });
    expect((await row(id)).metadata).toEqual(keyed.metadata);
    await q(`delete from playbooks where id = $1`, [id]);
  });

  it("a start writes no key the template leaves unsure: a chain, or one key for two playbooks", async () => {
    const def = (name: string) => ({ name, goalTemplate: "g" });
    const ids = [
      await insertInstalled(def("Step two")),
      await insertInstalled(def("Step nine")),
    ];
    const start = (templatePlaybooks: object[]) =>
      reconcileWorkspacePlaybooksToTemplate({
        workspaceId: WS,
        userId: OWNER,
        templatePlaybooks,
        packageSlug: SLUG,
        packageVersion: "h-v3",
        installedAt: new Date().toISOString(),
      });
    const keys = async () =>
      (
        await q(
          `select metadata #>> '{marketSource,key}' as key from playbooks where id = any($1) order by name desc`,
          [ids]
        )
      ).rows.map((r) => (r as { key: string | null }).key);
    // The installed "Step two" is really the one now called "Step three".
    await start([
      { ...def("Step two"), key: "two", formerNames: ["Step one"] },
      { ...def("Step three"), key: "three", formerNames: ["Step two"] },
    ]);
    expect(await keys()).toEqual([null, null]);
    await start([
      { ...def("Step two"), key: "same" },
      { ...def("Step nine"), key: "same" },
    ]);
    expect(await keys()).toEqual([null, null]);
    // "Step nine" becomes "Step two", and the old "Step two" is dropped: the
    // playbook called so is the old one.
    await start([
      { ...def("Step two"), key: "two", formerNames: ["Step nine"] },
    ]);
    expect(await keys()).toEqual([null, null]);
    await start([{ ...def("Step two"), key: "two" }]);
    expect(await keys()).toEqual(["two", null]);
    await q(`delete from playbooks where id = any($1)`, [ids]);
  });

  it("start-up takes over nothing by a former name alone: the person's own playbook is not touched, the template's one is missing", async () => {
    const id = await insertInstalled(
      { name: "Old habit", goalTemplate: "Mine" },
      {},
      "active"
    );
    await q(`update playbooks set metadata = '{}'::jsonb where id = $1`, [id]);
    const row = async () =>
      (await q(`select * from playbooks where id = $1`, [id])).rows[0];
    const before = await row();
    const boot = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: [
        {
          name: "New habit",
          formerNames: ["Old habit"],
          goalTemplate: "The template's",
          description: "The template's",
        },
      ],
      packageSlug: SLUG,
      packageVersion: "h-v3",
      installedAt: new Date().toISOString(),
    });
    expect([boot.missing, boot.results]).toEqual([["New habit"], []]);
    expect(await row()).toEqual(before);
    await q(`delete from playbooks where id = $1`, [id]);
  });

  it("what the template says about a playbook by name follows the name it has here", async () => {
    const element = {
      name: "Sort a lead",
      formerNames: ["Qualify a lead"],
      key: "qualify-lead",
    };
    const flow = (playbookName: string) => ({
      nodes: [{ id: "n", type: "playbook_run", data: { playbookName } }],
      edges: [],
    });
    const placement = { kind: "playbook", ref: "Sort a lead" };
    expect(
      await withLivePlaybookNames(
        {
          automations: [{ flowDefinition: flow("Sort a lead") }],
          actionPlacements: [placement, { ...placement, ref: "Win a deal" }],
        },
        { workspaceId: WS, packageSlug: SLUG, playbooks: [element] }
      )
    ).toEqual({
      automations: [{ flowDefinition: flow("Mon tri") }],
      actionPlacements: [
        { ...placement, ref: "Mon tri" },
        { ...placement, ref: "Win a deal" },
      ],
    });
  });
});

describe("a playbook that changes template, or leaves one", () => {
  const MARKETING = randomUUID();
  const CAMPAIGN = {
    name: "Run a campaign",
    description: "Run it",
    goalTemplate: "The campaign ran",
  };
  const TAKEN = {
    ...CAMPAIGN,
    description: "Run it and measure it",
    movedFrom: "marketing-campaign",
  };
  const from = { workspaceId: MARKETING, packageSlug: "marketing-campaign" };
  let campaign = "";
  const apply = (playbooks: unknown[]) =>
    buildApp().request("/packages/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        _meta: { slug: SLUG, version: "h-v4" },
        workspaceName: "CRM",
        profiles: [{ slug: "deal", displayName: "Deal" }],
        playbooks,
      }),
    });
  const campaigns = async () =>
    (
      await q(
        `select id, workspace_id, description, goal_template, metadata from playbooks
          where lower(name) = 'run a campaign' and status <> 'archived'`
      )
    ).rows as Array<Record<string, any>>;

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Marketing',$2,'marketing-campaign','{}'::jsonb)`,
      [MARKETING, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), MARKETING, OWNER]
    );
    // Installed by Marketing; the person rewrote its goal.
    campaign = await insertInstalled(
      CAMPAIGN,
      { goalTemplate: "Our own goal" },
      "active",
      from
    );
  });

  const itemsOf = async (
    playbooks: unknown[],
    more: { userId?: string; removedItems?: unknown } = {}
  ) => ({
    workspaceId: WS,
    packageSlug: SLUG,
    items: await readTemplateItems({
      automations: undefined,
      capabilities: undefined,
      rules: undefined,
      workspaceId: WS,
      packageSlug: SLUG,
      definition: {},
      playbooks,
      userId: OWNER,
      ...more,
    }),
  });
  const take = (spaces: Array<Awaited<ReturnType<typeof itemsOf>>>) =>
    applyItemChoices({
      userId: OWNER,
      ids: spaces.flatMap(({ items }) => itemChoices(items).map((c) => c.id)),
      spaces,
    });

  it("no pass moves it, start-up or apply: it stays, no second one, and the stamp waits", async () => {
    const boot = await reconcileWorkspacePlaybooksToTemplate({
      workspaceId: WS,
      userId: OWNER,
      templatePlaybooks: [TAKEN],
      packageSlug: SLUG,
      packageVersion: "h-v4",
      installedAt: new Date().toISOString(),
    });
    expect([boot.moves, boot.missing]).toEqual([["Run a campaign"], []]);
    expect(playbookReportConverged(boot)).toBe(false);
    const res = await apply([TAKEN]);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await campaigns()).toMatchObject([
      { id: campaign, workspace_id: MARKETING, description: "Run it" },
    ]);
  });

  it("the box says what the update then does: the move, the new name, what changes, what is kept", async () => {
    const { items } = await itemsOf([
      { ...TAKEN, name: "Launch it", formerNames: ["Run a campaign"] },
    ]);
    expect(itemChoices(items)).toEqual([
      {
        id: `move:playbook:${campaign}`,
        label:
          'Playbook "Run a campaign" comes here from Marketing, and becomes "Launch it"',
        suggested: false,
        note: expect.stringMatching(
          /Its past runs stay in Marketing\. Also updated: .*Description.*Your changes kept: .*Goal/
        ),
      },
    ]);
  });

  it("a move the pod would refuse is said with its reason, never offered, and a tick for it writes nothing", async () => {
    const waits = await itemsOf([TAKEN], { userId: randomUUID() });
    expect(waits.items.moves[0]!.refused).toEqual(expect.any(String));
    expect(itemChoices(waits.items)).toEqual([]);
    expect(() =>
      assertItemChoices([`move:playbook:${campaign}`], [waits])
    ).toThrow(/Nothing was written/);
  });

  it("ticked twice at once, the same playbook comes over once, with the person's edit, and keeps updating", async () => {
    const waits = [await itemsOf([TAKEN])];
    await Promise.all([take(waits), take(waits)]);
    const res = await apply([TAKEN]);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await campaigns()).toMatchObject([
      {
        id: campaign, // the same row: its runs point at it
        workspace_id: WS,
        goal_template: "Our own goal",
        description: "Run it and measure it",
        metadata: { marketSource: { packageSlug: SLUG } },
      },
    ]);
    // Nothing left to move, and the same tick sent again passes.
    const after = await itemsOf([TAKEN]);
    expect(after.items.moves).toEqual([]);
    assertItemChoices([`move:playbook:${campaign}`], [after]);
  });

  it("a move names the automations it brings, which keep their owner's approval; the person's own stay and keep running it, unless ticked", async () => {
    const LAUNCH = { name: "Plan a launch", goalTemplate: "g" };
    const launch = await insertInstalled(LAUNCH, {}, "active", from);
    const agent = randomUUID();
    const automation = async (
      name: string,
      o: { role?: string; metadata?: object; approved?: boolean } = {}
    ) => {
      const id = randomUUID();
      const flow = {
        nodes: [
          { id: "n", type: "playbook_run", data: { playbookId: launch } },
        ],
        edges: [],
      };
      const config = { expression: "0 9 * * 1" };
      await q(
        `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, metadata, agent_user_id, approved_by_user_id, approved_definition_hash)
         values ($1,$2,$3,$4,'cron',$5::jsonb,$6::jsonb,'active',$7::jsonb,$8,$9,$10)`,
        [
          id,
          MARKETING,
          OWNER,
          name,
          JSON.stringify(config),
          JSON.stringify(flow),
          JSON.stringify(o.metadata ?? {}),
          o.approved ? agent : null,
          o.approved ? OWNER : null,
          o.approved
            ? automationDefinitionHash({
                flowDefinition: flow,
                triggerType: "cron",
                triggerConfig: config,
                workspaceId: MARKETING,
              })
            : null,
        ]
      );
      await q(
        `insert into playbook_automations (id, playbook_id, automation_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), launch, id, o.role ?? null]
      );
      return id;
    };
    const its = await automation("Every Monday", { role: "activator" });
    const shipped = await automation("From the template", {
      metadata: { installedByPackage: "marketing-campaign" },
      approved: true,
    });
    const kept = await automation("My reminder");
    const taken = await automation("My recap");

    const waits = await itemsOf([
      { ...LAUNCH, movedFrom: "marketing-campaign" },
    ]);
    const choices = itemChoices(waits.items);
    expect(choices.map((c) => [c.id, c.suggested]).sort()).toEqual(
      [
        [`move:playbook:${launch}`, false],
        [`carry:automation:${kept}`, false],
        [`carry:automation:${taken}`, false],
      ].sort()
    );
    const move = choices.find((c) => c.id.startsWith("move:"))!;
    expect(move.note).toContain("Every Monday");
    expect(move.note).toContain("From the template");
    expect(move.note).not.toContain("My reminder");
    // Only an automation's owner moves it (`owner-rule.ts`): the person's
    // own approved automation travels with its approval, nothing lapses.
    expect(move.note).not.toMatch(/runs under its agent's rules until/);
    expect(
      choices.find((c) => c.id === `carry:automation:${kept}`)!.note
    ).toContain("stays in Marketing and keeps running the playbook");

    const ids = [move.id, `carry:automation:${taken}`];
    const { warnings } = await applyItemChoices({
      userId: OWNER,
      ids,
      spaces: [waits],
    });
    expect(warnings.join(" ")).not.toContain("From the template");
    // The owner moving it carries its approval to the new space (B-D1).
    const [stamped] = (
      await q(
        `select approved_definition_hash as hash, flow_definition as flow, trigger_config as config from automations where id = $1`,
        [shipped]
      )
    ).rows as Array<{ hash: string; flow: unknown; config: unknown }>;
    expect(stamped!.hash).toBe(
      automationDefinitionHash({
        flowDefinition: stamped!.flow,
        triggerType: "cron",
        triggerConfig: stamped!.config,
        workspaceId: WS,
      })
    );
    const { rows } = await q(
      `select id, workspace_id from automations where id = any($1::uuid[])`,
      [[its, shipped, kept, taken]]
    );
    expect(
      Object.fromEntries(
        (rows as Array<{ id: string; workspace_id: string }>).map((r) => [
          r.id,
          r.workspace_id,
        ])
      )
    ).toEqual({ [its]: WS, [shipped]: WS, [taken]: WS, [kept]: MARKETING });
    // The one left behind still reaches its playbook.
    expect(
      (
        await q(
          `select workspace_id from space_access where object_type = 'playbook' and object_id = $1`,
          [launch]
        )
      ).rows
    ).toEqual([{ workspace_id: MARKETING }]);
    // The same ticks sent again pass.
    assertItemChoices(ids, [
      await itemsOf([{ ...LAUNCH, movedFrom: "marketing-campaign" }]),
    ]);
  });

  it("a view that does not say who made it stays, and the page says a second copy is added", async () => {
    await q(
      `insert into views (id, workspace_id, user_id, name, type, metadata) values ($1,$2,$3,'Campaign board','table','{}'::jsonb)`,
      [randomUUID(), MARKETING, OWNER]
    );
    const items = await readTemplateItems({
      automations: undefined,
      capabilities: undefined,
      rules: undefined,
      workspaceId: WS,
      packageSlug: SLUG,
      definition: {
        views: [{ name: "Campaign board", movedFrom: "marketing-campaign" }],
      },
      playbooks: [],
      userId: OWNER,
    });
    expect([items.moves, items.doubles]).toEqual([
      [],
      [
        {
          name: "Campaign board",
          fromSpaceId: MARKETING,
          spaceName: "Marketing",
        },
      ],
    ]);
  });

  it("a playbook that does not say who made it is the person's, even in the other template's space", async () => {
    const id = await insertInstalled(
      { ...CAMPAIGN, name: "Mine" },
      {},
      "active",
      from
    );
    await q(`update playbooks set metadata = '{}'::jsonb where id = $1`, [id]);
    expect((await itemsOf([{ ...TAKEN, name: "Mine" }])).items.moves).toEqual(
      []
    );
  });

  it("a removed playbook: unedited is offered, edited is kept, the person's own is not listed; only a ticked one is archived", async () => {
    const quiet = await insertInstalled({ name: "Quiet", goalTemplate: "g" });
    const edited = await insertInstalled(
      { name: "Edited", goalTemplate: "g" },
      { goalTemplate: "mine" }
    );
    const own = await insertInstalled({ name: "Own", goalTemplate: "g" });
    await q(`update playbooks set metadata = '{}'::jsonb where id = $1`, [own]);
    const read = () =>
      itemsOf([], {
        removedItems: { playbooks: ["Quiet", "Edited", "Own", "Never there"] },
      });
    const waits = await read();
    // A long list is read up to the limit: each name is its own look-up.
    const far = [...Array(TEMPLATE_ITEMS_MAX).fill(""), "Quiet"];
    const cut = await itemsOf([], { removedItems: { playbooks: far } });
    expect(cut.items.removed).toEqual([]);
    expect(waits.items.removed.map((i) => [i.rowId, i.state])).toEqual([
      [quiet, "offer"],
      [edited, "edited"],
    ]);
    const tick = `archive:playbook:${quiet}`;
    expect(itemChoices(waits.items).map((c) => c.id)).toEqual([tick]);
    expect(() =>
      assertItemChoices([tick, `archive:playbook:${edited}`], [waits])
    ).toThrow(/Nothing was written/);
    const statusOf = async (id: string) =>
      (
        (await q(`select status from playbooks where id = $1`, [id]))
          .rows[0] as { status: string }
      ).status;
    await archiveItemChoices({ userId: OWNER, ids: [], spaces: [waits] });
    expect(await statusOf(quiet)).toBe("active");
    await archiveItemChoices({ userId: OWNER, ids: [tick], spaces: [waits] });
    expect(await statusOf(quiet)).toBe("archived");
    expect(await statusOf(edited)).toBe("active");
    // A retry after it is archived passes.
    assertItemChoices([tick], [await read()]);
  });
});
