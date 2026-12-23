/** THROWAWAY PROOF (lane M1): the new playbooks reach an installed pod through POST /packages/apply on v1.2.13. */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  converged: [] as string[],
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
vi.mock("@synap/events", () => ({ emitSideEffects: async () => {} }));
vi.mock("../../../services/playbooks/playbook-activators.js", () => ({
  convergePlaybookActivatorsSafely: async (i: { playbookId: string }) => {
    h.converged.push(i.playbookId);
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerPackagesRoutes } from "./packages.js";
import type { HubHono, HubVariables } from "./_shared.js";
import {
  projectPlaybookDefinition,
  stampPlaybookMarketSource,
} from "../../../services/playbooks/playbook-market-source.js";
import {
  playbookReportConverged,
  reconcileWorkspacePlaybooksToTemplate,
} from "../../../services/playbooks/reconcile-installed-playbooks.js";

const OWNER = randomUUID();
const WS = randomUUID();
const SLUG = "builder-workspace";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const STAGE = (key: string, category: string, subjectStatus?: string) => ({
  key,
  name: key[0]!.toUpperCase() + key.slice(1),
  category,
  ...(subjectStatus ? { subjectStatus } : {}),
});

async function insertInstalled(
  def: Record<string, unknown>,
  live: Record<string, unknown> = {},
  status = "active"
): Promise<string> {
  const id = randomUUID();
  const projected = projectPlaybookDefinition(def) as Record<string, unknown>;
  const row = { ...projected, ...live };
  const metadata = stampPlaybookMarketSource({}, projected, {
    packageSlug: SLUG,
    packageVersion: "h-v1",
    installedAt: "2026-09-01T00:00:00.000Z",
  });
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, description, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, subject_profile, metadata, version)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,$8::jsonb,'[]'::jsonb,$9,'is-agent',$10::jsonb,$11::jsonb,1)`,
    [
      id,
      WS,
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
  for (const slug of ["devplane_app", "devplane_feature", "issue", "change", "finding", "task", "ui-design", "ui-component", "user-flow", "question", "research-finding"])
    await q(`insert into profiles (id, slug, display_name, scope, is_active) values ($1,$2,$2,'system',true)`, [randomUUID(), slug]);
  h.materialize = async () => ({
    status: "created",
    workspaceId: WS,
    created: { workspaceId: WS, created: false, outcome: "unchanged" },
  });
}, 120_000);

const NEW: Record<string, string[]> = {
  "builder-workspace": ["Landing page", "Build a website"],
  "research-base": ["Expert panel"],
  "design-system": ["Explore and draw a screen's UX"],
};
const definitionOf = async (slug: string) =>
  ((await import("../../../../../../../synap-app/packages/workspace-templates/src/define.js" as string)) as any).toPackageDefinition(slug);
const post = async (slug: string, playbooks: unknown[], version: string) => {
  const res = await buildApp().request("/packages/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ _meta: { slug, version }, workspaceName: "Dev", profiles: [{ slug: "devplane_app", displayName: "App" }], playbooks }),
  });
  const body = (await res.json()) as any;
  expect(res.status, JSON.stringify(body)).toBe(201);
  return new Map<string, any>((body.playbooks ?? []).map((p: any) => [p.name, p]));
};

describe("the new playbooks reach an installed pod", () => {
  it.each(Object.keys(NEW))("%s: created whole, once", async (slug) => {
    const all = (await definitionOf(slug)).playbooks as any[];
    const added = all.filter((p) => NEW[slug]!.includes(p.name));
    expect(added).toHaveLength(NEW[slug]!.length);
    const out = await post(slug, added, "h-new");
    for (const p of added) {
      expect(out.get(p.name), JSON.stringify(out.get(p.name))).toMatchObject({ status: "created" });
      const row = (await rowsByName()).get(p.name)!;
      expect(row).toHaveLength(1);
      expect(row[0]!.status).toBe("active");
      const stored = (row[0]!.stages as any[]) ?? [];
      const pick = (s: any) => [s.key, s.subjectStatus ?? null, s.onApproved ?? null, s.gate?.kind ?? null, (s.criteria ?? []).length, (s.expectedOutputs ?? []).length];
      expect(stored.map(pick)).toEqual((p.stages ?? []).map(pick));
      expect((row[0]!.subject_profile as any)?.profileSlug ?? null).toBe(p.subjectProfile?.profileSlug ?? null);
    }
    await post(slug, added, "h-new");
    for (const p of added) expect((await rowsByName()).get(p.name)).toHaveLength(1);
  });

  it("a pod's own playbook of the same name: what is kept, what is filled", async () => {
    await q(`delete from playbooks`);
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, description, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, scope, metadata, version)
       values ($1,$2,$3,'Landing page','Ours','Our goal {site}','[{"name":"site","type":"text","label":"Site"}]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,'[{"key":"ours","name":"Ours","category":"planned"}]'::jsonb,'[]'::jsonb,'active','is-agent','project','{}'::jsonb,1)`,
      [id, WS, OWNER]
    );
    const lp = ((await definitionOf("builder-workspace")).playbooks as any[]).find((p) => p.name === "Landing page");
    const out = await post("builder-workspace", [lp], "h-new");
    console.log("PROOF same name", JSON.stringify(out.get("Landing page")));
    const row = (await q(`select * from playbooks where id = $1`, [id])).rows[0] as any;
    console.log("PROOF same name row", JSON.stringify({ description: row.description, goal: row.goal_template, scope: row.scope, work: row.work, subject: row.subject_profile, stages: row.stages.map((s: any) => s.key), criteria: row.criteria.length }));
    expect(row.description).toBe("Ours");
    expect(row.stages.map((s: any) => s.key)).toEqual(["ours"]);
  });

  it("HAZARD: at a restart, with nobody accepting, a same-name Expert panel is filled", async () => {
    await q(`delete from playbooks`);
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, description, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, metadata, version)
       values ($1,$2,$3,'Expert panel','Ours','Our goal','[]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,'[{"key":"ours","name":"Ours","category":"planned"}]'::jsonb,'[]'::jsonb,'active','is-agent','{}'::jsonb,1)`,
      [id, WS, OWNER]
    );
    const report = await reconcileWorkspacePlaybooksToTemplate({ workspaceId: WS, userId: OWNER, templatePlaybooks: (await definitionOf("research-base")).playbooks.filter((p: any) => p.name === "Expert panel"), packageSlug: "research-base", packageVersion: "h", installedAt: new Date().toISOString() });
    console.log("PROOF boot adopts", JSON.stringify(report.results));
    expect(report.results[0]!.kind).toBe("adopted");
    expect(report.results[0]!.ownerOwned).toEqual(expect.arrayContaining(["description", "goalTemplate", "stages"]));
    expect(report.results[0]!.applied).toContain("subjectProfile");
  });
});
