/**
 * `renderers.status` and `renderers.hostModules` through the real router and
 * podProcedure, on real rows (PGlite, the real 0436 + 0449 + 0503
 * migrations):
 *   - NOT_FOUND (`reasonCode: NO_RENDERER_BUNDLE`) with no bundle; an empty status;
 *   - status: the bundle, its defaults, the frame/iframe cells of the lens
 *     (pod-wide, plus the caller's space), never their source;
 *   - hostModules: the set, then `notModified` for the set the caller holds;
 *     a malformed `knownSetSha256` is refused;
 *   - SEVERAL PACKS (decision d69849d3): status keeps `bundle` / `defaults` /
 *     `installed` for a reader that predates packs and adds `packs` and
 *     `choices`; the host modules of a pack named by `bundleSlug`;
 *     `setChoices` (a person, pod admin: a patch over the current choices,
 *     a choice that cannot apply is refused with why, an agent is refused);
 *     `removePack` (a person, pod admin).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admin: true,
  /** What the pack doors wrote to the pod's log. */
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  },
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => h.admin,
}));

import {
  apiKeys,
  podMembers,
  projectMembers,
  resourceShares,
  users,
  widgetDefinitions,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { renderersRouter } from "./renderers.js";
import type { Context } from "../types/context.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (file: string) =>
  readFileSync(resolve(HERE, `../../../database/migrations/${file}`), "utf8");
const M0436 = migration("0436_renderer_bundles.sql");
const M0449 = migration("0449_renderer_bundle_updates.sql");
const M0524 = migration("0524_renderer_bundles_part.sql");
const M0503 = migration("0503_renderer_packs.sql");
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key DEFAULT gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const SET = "c".repeat(64);
const OTHER_WS = "22222222-2222-4222-8222-222222222222";
const caller = () =>
  renderersRouter.createCaller({
    authenticated: true,
    userId: "user-1",
  } as unknown as Context);
const agentCaller = () =>
  renderersRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    agentUserId: "agent-1",
  } as unknown as Context);
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(M0436);
  await h.client!.exec(M0449);
  await h.client!.exec(M0524);
  await h.client!.exec(M0503);
  // The cells, and what says which spaces a person sees.
  for (const table of [
    widgetDefinitions,
    workspaces,
    workspaceMembers,
    users,
    podMembers,
    projectMembers,
    resourceShares,
    apiKeys,
  ])
    await h.client!.exec(ddlFor(table as never));
}, 60_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from renderer_pack_choices; delete from renderer_host_modules; delete from renderer_bundles; delete from widget_definitions;`
  );
  h.admin = true;
  h.audits = [];
});

async function seedBundle() {
  await h.client!.exec(`BEGIN;
    INSERT INTO renderer_host_modules (bundle_slug, module, source, sha256, byte_length) VALUES
      ('synap-renderers', 'react', 'export default {}', '${"1".repeat(64)}', 17),
      ('synap-renderers', 'tokensCss', ':root{}', '${"2".repeat(64)}', 7);
    INSERT INTO renderer_bundles (slug, version, set_sha256, react_version, kit_exports, defaults, source, installed_by)
      VALUES ('synap-renderers', '1.0.0', '${SET}', '19.2.3', '["Card"]', '{"entity-card":"entity-card"}', 'synap', 'user-1');
    COMMIT;`);
  const cell = (
    typeKey: string,
    rendererType: string,
    workspaceId: string | null,
    isActive = true
  ) =>
    q(
      `insert into widget_definitions (type_key, name, renderer_type, renderer_source, content_kind, view_renderer_view_types, workspace_id, is_active)
       values ($1, $1, $2, 'SECRET-SOURCE', 'entity-card', null, $3, $4)`,
      [typeKey, rendererType, workspaceId, isActive]
    );
  await cell("cell:synap-renderers:entity-card", "frame", null);
  await cell("generated:page", "iframe", null);
  await cell("builtin:table", "builtin", null);
  await cell("cell:x:retired", "frame", null, false);
  await cell("cell:x:other-space", "frame", OTHER_WS);
}

describe("renderers router", () => {
  it("with no bundle: an empty status, and hostModules is NOT_FOUND", async () => {
    expect(await caller().status()).toEqual({
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    });
    const err = await caller()
      .hostModules()
      .catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("NOT_FOUND");
    expect((err as { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
      "NO_RENDERER_BUNDLE"
    );
    // The manifest says the same: no bundle is NOT_FOUND, never an empty set.
    const manifestErr = await caller()
      .hostModuleManifest()
      .catch((e: unknown) => e);
    expect((manifestErr as { code?: string }).code).toBe("NOT_FOUND");
    expect(
      (manifestErr as { cause?: { reasonCode?: string } }).cause?.reasonCode
    ).toBe("NO_RENDERER_BUNDLE");
  });

  it("hostModuleManifest: every module with its sha, no source (decision a2e3315c)", async () => {
    await seedBundle();
    await q(
      `insert into renderer_host_modules (bundle_slug, module, source, sha256, byte_length)
       values ('synap-renderers', 'kit:editor', 'export const E = 1;', '${"3".repeat(64)}', 19)`
    );
    const manifest = await caller().hostModuleManifest();
    expect(manifest).toEqual({
      setSha256: SET,
      kitExports: ["Card"],
      // Layers included: the host asks each one only when a cell needs it.
      modules: [
        { module: "kit:editor", sha256: "3".repeat(64) },
        { module: "react", sha256: "1".repeat(64) },
        { module: "tokensCss", sha256: "2".repeat(64) },
      ],
    });
    expect(JSON.stringify(manifest)).not.toContain("export");
    // podProcedure: a caller with no session is refused.
    const anonymous = renderersRouter.createCaller({
      authenticated: false,
    } as unknown as Context);
    await expect(anonymous.hostModuleManifest()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("status: the bundle, its defaults and the frame/iframe cells of the lens, without source", async () => {
    await seedBundle();
    const status = await caller().status();
    expect(status).toEqual({
      bundle: {
        slug: "synap-renderers",
        version: "1.0.0",
        setSha256: SET,
        reactVersion: "19.2.3",
        part: "full",
      },
      defaults: { "entity-card": "entity-card" },
      installed: [
        {
          key: "cell:synap-renderers:entity-card",
          runtime: "frame",
          contentKind: "entity-card",
          viewTypes: [],
        },
        {
          key: "generated:page",
          runtime: "direct",
          contentKind: "entity-card",
          viewTypes: [],
        },
      ],
      packs: [
        {
          slug: "synap-renderers",
          version: "1.0.0",
          setSha256: SET,
          reactVersion: "19.2.3",
          source: "synap",
          defaults: { "entity-card": "entity-card" },
          cells: ["cell:synap-renderers:entity-card"],
          versionInstalledAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        },
      ],
      choices: { default: null, types: {} },
    });
    expect(JSON.stringify(status)).not.toContain("SECRET-SOURCE");
  });

  it("status names a space's own cells to who may see that space, and to nobody else", async () => {
    await seedBundle();
    const keys = async () =>
      (await caller().status({ workspaceId: OTHER_WS })).installed.map(
        (c) => c.key
      );
    const POD_WIDE = ["cell:synap-renderers:entity-card", "generated:page"];
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Sales', 'user-2', '{}'::jsonb)`,
      [OTHER_WS]
    );
    expect(await keys()).toEqual(POD_WIDE);
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, 'user-1', 'viewer')`,
      [OTHER_WS]
    );
    expect(await keys()).toEqual([...POD_WIDE, "cell:x:other-space"].sort());
    // Not asked for: pod-wide only, as before.
    expect((await caller().status()).installed.map((c) => c.key)).toEqual(
      POD_WIDE
    );
  });

  it("hostModules: the set, then notModified for the set the caller holds", async () => {
    await seedBundle();
    expect(await caller().hostModules()).toEqual({
      notModified: false,
      setSha256: SET,
      modules: { react: "export default {}", tokensCss: ":root{}" },
      kitExports: ["Card"],
    });
    expect(await caller().hostModules({ knownSetSha256: SET })).toEqual({
      notModified: true,
      setSha256: SET,
    });
    await expect(
      caller().hostModules({ knownSetSha256: "not-a-sha" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

const ACME_SET = "d".repeat(64);
/** A second pack: a `grid` cell for tables, a kit of its own. */
async function seedAcme() {
  await h.client!.exec(`BEGIN;
    INSERT INTO renderer_host_modules (bundle_slug, module, source, sha256, byte_length) VALUES
      ('acme-pack', 'react', 'export default {acme:1}', '${"4".repeat(64)}', 23);
    INSERT INTO renderer_bundles (slug, version, set_sha256, react_version, kit_exports, defaults, source, installed_by)
      VALUES ('acme-pack', '2.0.0', '${ACME_SET}', '19.2.3', '["Grid"]', '{"views":{"table":"grid"}}', 'synap', 'user-1');
    INSERT INTO renderer_pack_choices (scope, user_id, content_type, bundle_slug)
      VALUES ('pod', NULL, '*', 'synap-renderers');
    COMMIT;`);
  await q(
    `insert into widget_definitions (type_key, name, renderer_type, renderer_source, content_kind, view_renderer_view_types, workspace_id, is_active)
     values ('cell:acme-pack:grid', 'Grid', 'frame', 'SECRET-SOURCE', 'collection', '["table"]', null, true)`
  );
}

describe("renderers router: several packs (decision d69849d3)", () => {
  it("status keeps the default pack as `bundle` and lists every pack with its cells", async () => {
    await seedBundle();
    await seedAcme();
    const status = await caller().status();
    expect(status.bundle?.slug).toBe("synap-renderers");
    expect(status.defaults).toEqual({ "entity-card": "entity-card" });
    expect(status.choices).toEqual({ default: "synap-renderers", types: {} });
    expect(status.packs.map((p) => [p.slug, p.cells])).toEqual([
      ["synap-renderers", ["cell:synap-renderers:entity-card"]],
      ["acme-pack", ["cell:acme-pack:grid"]],
    ]);
    expect(status.installed.map((c) => c.key)).toContain("cell:acme-pack:grid");
  });

  it("hostModules and the manifest read the pack named, else the default pack", async () => {
    await seedBundle();
    await seedAcme();
    expect((await caller().hostModules()).setSha256).toBe(SET);
    expect(await caller().hostModules({ bundleSlug: "acme-pack" })).toEqual({
      notModified: false,
      setSha256: ACME_SET,
      modules: { react: "export default {acme:1}" },
      kitExports: ["Grid"],
    });
    expect(
      (await caller().hostModuleManifest({ bundleSlug: "acme-pack" })).modules
    ).toEqual([{ module: "react", sha256: "4".repeat(64) }]);
    await expect(
      caller().hostModules({ bundleSlug: "Not A Slug" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("setChoices: a pod admin's change applies over the current choices", async () => {
    await seedBundle();
    await seedAcme();
    expect(
      await caller().setChoices({ types: { "views.table": "acme-pack" } })
    ).toEqual({
      default: "synap-renderers",
      types: { "views.table": "acme-pack" },
    });
    expect(await caller().choices()).toEqual({
      default: "synap-renderers",
      types: { "views.table": "acme-pack" },
    });
    // `null` sends the type back to the default pack.
    await caller().setChoices({ types: { "views.table": null } });
    expect(await caller().choices()).toEqual({
      default: "synap-renderers",
      types: {},
    });
  });

  it("setChoices: an agent is refused (a person's act), nothing written", async () => {
    await seedBundle();
    await seedAcme();
    await expect(
      agentCaller().setChoices({ types: { "views.table": "acme-pack" } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await caller().choices()).toEqual({
      default: "synap-renderers",
      types: {},
    });
  });

  it("setChoices: a pack that does not draw the type, or no default with two packs, is refused with why", async () => {
    await seedBundle();
    await seedAcme();
    const err = await caller()
      .setChoices({ types: { "views.kanban": "acme-pack" } })
      .catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("BAD_REQUEST");
    expect((err as Error).message).toContain("does not draw views.kanban");
    await expect(caller().setChoices({ default: null })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await caller().choices()).toEqual({
      default: "synap-renderers",
      types: {},
    });
  });

  it("setChoices and removePack are pod admins' doors", async () => {
    await seedBundle();
    h.admin = false;
    await expect(
      caller().setChoices({ default: "synap-renderers" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().removePack({ slug: "synap-renderers" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("removePack: a person removes a pack; an agent is refused", async () => {
    await seedBundle();
    await seedAcme();
    await expect(
      agentCaller().removePack({ slug: "acme-pack" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await caller().removePack({ slug: "acme-pack" })).toEqual({
      slug: "acme-pack",
      version: "2.0.0",
      retiredCells: 1,
      defaultPack: null,
    });
    const status = await caller().status();
    expect(status.packs.map((p) => p.slug)).toEqual(["synap-renderers"]);
    expect(status.installed.map((c) => c.key)).not.toContain(
      "cell:acme-pack:grid"
    );
  });
});

describe("renderers router: every pack change leaves a trace", () => {
  it("setChoices and removePack each write their catalogued event", async () => {
    await seedBundle();
    await seedAcme();
    await caller().setChoices({ types: { "views.table": "acme-pack" } });
    await caller().removePack({ slug: "acme-pack" });
    expect(
      h.audits.map((a) => `${a.subjectType}.${a.action}.${a.phase}`)
    ).toEqual([
      "renderer_pack.update.completed",
      "renderer_pack.delete.completed",
    ]);
    expect(h.audits[0]).toMatchObject({
      userId: "user-1",
      data: {
        choices: {
          default: "synap-renderers",
          types: { "views.table": "acme-pack" },
        },
      },
    });
    expect(h.audits[1]).toMatchObject({ subjectId: "acme-pack" });
  });

  it("a refused change writes nothing", async () => {
    await seedBundle();
    await seedAcme();
    await expect(
      caller().setChoices({ types: { "views.kanban": "acme-pack" } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      agentCaller().removePack({ slug: "acme-pack" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.audits).toEqual([]);
  });
});
