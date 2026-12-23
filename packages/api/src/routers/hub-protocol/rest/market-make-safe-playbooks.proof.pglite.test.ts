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

const TEXT = ["Build a change", "Fix a bug", "Investigate", "Review a change", "Maintain", "Fix main red"];
const ADDED = "Turn an outline into questions";
const all = async (slug = "builder-workspace"): Promise<any[]> =>
  ((await import("../../../../../../../synap-app/packages/workspace-templates/src/define.js" as string)) as any).toPackageDefinition(slug).playbooks;
const boot = async (templatePlaybooks: unknown[]) =>
  reconcileWorkspacePlaybooksToTemplate({ workspaceId: WS, userId: OWNER, templatePlaybooks, packageSlug: SLUG, packageVersion: "h-new", installedAt: new Date().toISOString() });
const applyDoor = async (playbooks: unknown[]) => {
  const res = await buildApp().request("/packages/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ _meta: { slug: SLUG, version: "h-new" }, workspaceName: "Dev", profiles: [{ slug: "devplane_app", displayName: "App" }], playbooks }) });
  const body = (await res.json()) as any;
  expect(res.status, JSON.stringify(body)).toBe(201);
  return new Map<string, any>((body.playbooks ?? []).map((p: any) => [p.name, p]));
};
const row = async (name: string) => (await rowsByName()).get(name) ?? [];

describe.each([["a restart", boot], ["an accepted update", applyDoor]] as Array<[string, (p: unknown[]) => Promise<any>]>)("text of the six dev playbooks, at %s", (_door, run) => {
  it("untouched: takes the new text and nothing else; edited: keeps the person's; unstamped: keeps what it holds", async () => {
    await q(`delete from playbooks`);
    const defs = (await all()).filter((p) => TEXT.includes(p.name));
    expect(defs).toHaveLength(6);
    const ids: string[] = [];
    for (const d of defs) ids.push(await insertInstalled({ ...d, description: "OLD TEXT" }, d.name === "Fix a bug" ? { description: "Mine" } : {}, d.status));
    await q(`update playbooks set description = 'Older', metadata = '{}'::jsonb where name = 'Maintain'`);
    const before = (await q(`select name, goal_template, stages, params, status, version from playbooks order by name`)).rows;
    await run(defs);
    for (const d of defs) {
      const r = await row(d.name);
      expect(r).toHaveLength(1);
      expect(r[0]!.description, d.name).toBe(d.name === "Fix a bug" ? "Mine" : d.name === "Maintain" ? "Older" : d.description);
    }
    const after = (await q(`select name, goal_template, stages, params, status, version from playbooks order by name`)).rows;
    console.log("PROOF versions", JSON.stringify(after.map((r: any, i: number) => [r.name, (before[i] as any).version, r.version])));
    expect(after.map(({ version: _v, ...r }: any) => r)).toEqual(before.map(({ version: _v, ...r }: any) => r));
  });
});

describe("a new playbook", () => {
  it("a restart does not create it; an accepted update does, once; archived it stays away; renamed, a second one appears", async () => {
    await q(`delete from playbooks`);
    const defs = (await all("research-base")).filter((p) => p.name === ADDED);
    expect((await boot(defs)).missing).toEqual([ADDED]);
    expect(await row(ADDED)).toHaveLength(0);
    expect((await applyDoor(defs)).get(ADDED).status).toBe("created");
    await applyDoor(defs);
    expect(await row(ADDED)).toHaveLength(1);
    await q(`update playbooks set status = 'archived' where name = $1`, [ADDED]);
    expect((await applyDoor(defs)).get(ADDED).status).toBe("owner-archived");
    expect((await row(ADDED)).map((r) => r.status)).toEqual(["archived"]);
    await q(`update playbooks set status = 'active', name = 'My test' where name = $1`, [ADDED]);
    const again = (await applyDoor(defs)).get(ADDED);
    console.log("PROOF renamed", again.status);
    expect(again.status).toBe("created");
  });
});
