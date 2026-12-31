/**
 * `installRendererBundle` on REAL rows (PGlite, the real 0436 migration and
 * the real cell door `defineCell`):
 *   - happy path: the host modules, the cells (`cell:<slug>:<key>`, mechanism
 *     frame, slot, view types, the bundle's version) and the bundle row with
 *     its defaults; the defaults never become a renderer binding; each cell
 *     is announced after the commit;
 *   - a declared hash that does not match its source is refused, nothing
 *     written;
 *   - SEVERAL PACKS (0503, decision d69849d3): a second slug installs beside
 *     the first, with its own host-module set, and the first becomes the
 *     pod's default pack; an update of one replaces only its own set; the
 *     reads answer the default pack unless a pack is named; removing a pack
 *     retires its cells and takes its set and choices with it; choices are
 *     checked against what each pack covers;
 *   - a failure inside the act rolls the whole act back (no module, no cell,
 *     no bundle row, no announcement);
 *   - a reinstall of the same slug updates in place;
 *   - the stored version is the catalog row's (`options.version`), never the
 *     definition's `_meta.version`;
 *   - another install of the same slug committing its host modules while
 *     this one runs is refused CONFLICT RENDERER_BUNDLE_INSTALL_RACED (retry
 *     safe, nothing written), never a raw key violation; two installs of one
 *     slug started together both land;
 *   - the reads: status and host modules (notModified, NOT_FOUND);
 *   - KEPT VERSIONS (0449, plan ad703ccd D7): the definition and its digest
 *     are kept with the bundle row's `content_hash`, the answer names the
 *     version replaced, only the current version and N-1 stay (a reinstall
 *     of the same version keeps the one before it);
 *   - a bundle whose `requires` this pod does not meet is refused
 *     RENDERER_BUNDLE_REQUIRES_UNMET before anything is written;
 *   - FRAME CONTRACT v6: a bundle with a kit layer (`kit:editor`) and a
 *     document cell that declares the live room installs from source `synap`
 *     (its writes and editor schema on the cell row, `defaults.document` on
 *     the bundle row); from another source it is refused FORBIDDEN
 *     RENDERER_BUNDLE_ROOM_NOT_SYNAP, nothing written; a write op outside the
 *     ceilings is RENDERER_BUNDLE_INVALID; today's bundle stores no writes
 *     and no config; the host-module read leaves layers out unless asked.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  emitted: [] as Array<Record<string, unknown>>,
  failOnKey: null as string | null,
  /** Runs inside the install's transaction, before the first cell. */
  inTx: null as null | ((tx: unknown) => Promise<unknown>),
  /** Digest passes (one `canonicalDefinitionJson` per `officialContentHash`). */
  hashPasses: 0,
  /** What the install timing logger was told. */
  logs: [] as Array<{ obj: Record<string, unknown>; msg: string }>,
}));
// Counts every digest pass across modules (a spy on `officialContentHash`
// itself would miss a call inside its own module).
vi.mock("@synap-core/types/marketplace-source", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@synap-core/types/marketplace-source")
    >();
  return {
    ...actual,
    canonicalDefinitionJson: (
      ...args: Parameters<typeof actual.canonicalDefinitionJson>
    ) => {
      h.hashPasses += 1;
      return actual.canonicalDefinitionJson(...args);
    },
  };
});
// The install's timing line, captured (the real logger still runs).
vi.mock("@synap-core/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap-core/core")>();
  return {
    ...actual,
    createLogger: (bindings: Parameters<typeof actual.createLogger>[0]) => {
      const real = actual.createLogger(bindings);
      if (
        (bindings as { module?: string }).module !== "renderer-bundle-install"
      )
        return real;
      return new Proxy(real, {
        get(target, key, receiver) {
          if (key !== "info") return Reflect.get(target, key, receiver);
          return (obj: Record<string, unknown>, msg: string) => {
            h.logs.push({ obj, msg });
          };
        },
      });
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: (e: Record<string, unknown>) => h.emitted.push(e),
}));
// The real cell door, with a switch that fails one cell mid-act.
vi.mock("../cells/install-cell-from-definition.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../cells/install-cell-from-definition.js")
    >();
  return {
    ...actual,
    installCellFromDefinition: async (
      input: Parameters<typeof actual.installCellFromDefinition>[0]
    ) => {
      if (input.cellKey === h.failOnKey) throw new Error("cell write failed");
      if (h.inTx) {
        const run = h.inTx;
        h.inTx = null;
        await run(input.tx);
      }
      return actual.installCellFromDefinition(input);
    },
  };
});

import { sql } from "drizzle-orm";
import { runWithActingAgent } from "@synap/database";
import {
  apiKeys,
  podMembers,
  projectMembers,
  rendererBindings,
  resourceShares,
  users,
  widgetDefinitions,
  widgetDefinitionVersions,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { officialContentHash } from "@synap/jobs/workers/marketplace-source-verify.js";
import {
  CELL_BRIDGE_DECLARED_MAX,
  CELL_BRIDGE_READ_OPS,
  RENDERER_BUNDLE_DECLARED_READS_MAX,
  cellDeclaresInput,
  cellPresentation,
  storedDeclaredReads,
} from "@synap-core/types/cell-bridge";
import {
  installRendererBundle,
  rendererSetSha256,
  RENDERER_BUNDLE_HASH_MISMATCH,
  RENDERER_BUNDLE_INSTALL_RACED,
  RENDERER_BUNDLE_INVALID,
  RENDERER_BUNDLE_LAB_ONLY,
  RENDERER_BUNDLE_REQUIRES_UNMET,
  RENDERER_BUNDLE_ROOM_NOT_SYNAP,
  installedRendererBundlePart,
} from "./install-renderer-bundle.js";
import {
  readRendererPackChoices,
  removeRendererPack,
  setRendererPackChoices,
  RENDERER_PACK_CHOICES_INVALID,
  RENDERER_PACK_NOT_INSTALLED,
} from "./renderer-pack-choices.js";
import {
  NO_RENDERER_BUNDLE,
  readRendererHostModuleBySha256,
  readRendererHostModuleManifest,
  readRendererHostModules,
  readRendererStatus,
} from "./read-renderer-bundle.js";
import { installCellFromDefinition } from "../cells/install-cell-from-definition.js";
import {
  resolvePackFallback,
  subjectContentType,
} from "@synap-core/types/renderables";
import { resolveObjectRenderer } from "@synap-core/types/renderer-resolution";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0436 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0436_renderer_bundles.sql"),
  "utf8"
);
const M0449 = readFileSync(
  resolve(
    HERE,
    "../../../../database/migrations/0449_renderer_bundle_updates.sql"
  ),
  "utf8"
);
const M0524 = readFileSync(
  resolve(
    HERE,
    "../../../../database/migrations/0524_renderer_bundles_part.sql"
  ),
  "utf8"
);
const M0503 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0503_renderer_packs.sql"),
  "utf8"
);

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary ? " primary key" : "";
    const def =
      type === "uuid" && c.primary ? " DEFAULT gen_random_uuid()" : "";
    const notNullDefault =
      c.name === "is_active"
        ? " DEFAULT true"
        : c.name === "content_kind"
          ? " DEFAULT 'widget'"
          : "";
    return `"${c.name}" ${type}${pk}${def}${notNullDefault}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const mod = (source: string) => ({ source, sha256: sha(source) });

function bundle(slug = "synap-renderers", version = "1.0.0") {
  const hostModules = {
    react: mod("export default {};"),
    reactDom: mod("export default { dom: true };"),
    reactDomClient: mod("export const createRoot = () => null;"),
    jsxRuntime: mod("export const jsx = () => null;"),
    kit: mod(
      "export const Card = () => null; export const Board = () => null;"
    ),
    tokensCss: mod(":root{}"),
  };
  const card =
    'import { Card } from "@synap/kit";\nexport default function C() { return null; }';
  const board =
    'import { Board } from "@synap/kit";\nexport default function B() { return null; }';
  return {
    _meta: { slug, version, kind: "renderer-bundle" as const },
    bundleApi: 1 as const,
    reactVersion: "19.2.3",
    setSha256: rendererSetSha256(
      Object.fromEntries(
        Object.entries(hostModules).map(([k, v]) => [k, v.sha256])
      )
    ),
    kitExports: ["Card", "Board"],
    hostModules,
    cells: [
      {
        key: "entity-card",
        name: "Entity card",
        code: card,
        sha256: sha(card),
        contentKind: "entity-card",
        kitImports: ["Card"],
      },
      {
        key: "board",
        name: "Board",
        code: board,
        sha256: sha(board),
        contentKind: "collection",
        viewTypes: ["board", "kanban"],
        defaultSize: { w: 12, h: 8 },
        kitImports: ["Board"],
      },
    ],
    defaults: { "entity-card": "entity-card", views: { board: "board" } },
  };
}

/** A second pack: its own kit and tokens, a `grid` cell for tables. */
function acmeBundle() {
  const def = bundle("acme-renderers", "2.0.0");
  def.hostModules.tokensCss = mod(":root{--acme:1}");
  def.setSha256 = rendererSetSha256(
    Object.fromEntries(
      Object.entries(def.hostModules).map(([k, v]) => [k, v.sha256])
    )
  );
  const grid =
    'import { Board } from "@synap/kit";\nexport default function G() { return null; }';
  return {
    ...def,
    cells: [
      def.cells[0]!,
      {
        ...def.cells[1]!,
        key: "grid",
        name: "Grid",
        code: grid,
        sha256: sha(grid),
        viewTypes: ["table"],
      },
    ],
    defaults: { "entity-card": "entity-card", views: { table: "grid" } },
  };
}

const count = async (sql: string) =>
  (await h.client!.query<{ n: number }>(sql)).rows[0]!.n;

const reasonOf = (err: unknown) =>
  (err as { cause?: { reasonCode?: string } }).cause?.reasonCode;

beforeAll(async () => {
  await h.client!.exec(M0436);
  await h.client!.exec(M0449);
  await h.client!.exec(M0524);
  await h.client!.exec(M0503);
  await h.client!.exec(ddlFor(widgetDefinitions as never));
  // Every write keeps a version (0480).
  await h.client!.exec(ddlFor(widgetDefinitionVersions as never));
  await h.client!.exec(
    `CREATE UNIQUE INDEX widget_def_type_key_workspace_uniq ON widget_definitions (type_key, workspace_id);`
  );
  await h.client!.exec(ddlFor(rendererBindings as never));
  // What says which spaces a person sees (a space's own cells are theirs).
  for (const table of [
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
    `delete from renderer_pack_choices; delete from renderer_host_modules; delete from renderer_bundles; delete from renderer_bundle_versions; delete from renderer_bundle_updates; delete from widget_definitions; delete from renderer_bindings;`
  );
  h.emitted.length = 0;
  h.failOnKey = null;
  h.inTx = null;
  h.hashPasses = 0;
  h.logs.length = 0;
});

describe("installRendererBundle", () => {
  it("installs the modules, the cells and the bundle row with its defaults", async () => {
    const def = bundle();
    const out = await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    expect(out).toMatchObject({
      slug: "synap-renderers",
      version: "1.0.0",
      setSha256: def.setSha256,
    });
    expect(out.cells.map((c) => c.typeKey).sort()).toEqual([
      "cell:synap-renderers:board",
      "cell:synap-renderers:entity-card",
    ]);

    const modules = await h.client!.query<{
      module: string;
      sha256: string;
      byte_length: number;
    }>(
      `select module, sha256, byte_length from renderer_host_modules order by module`
    );
    expect(modules.rows.map((r) => r.module)).toEqual([
      "jsxRuntime",
      "kit",
      "react",
      "reactDom",
      "reactDomClient",
      "tokensCss",
    ]);
    expect(modules.rows.find((r) => r.module === "react")).toMatchObject({
      sha256: def.hostModules.react.sha256,
      byte_length: Buffer.byteLength(def.hostModules.react.source),
    });

    const cells = await h.client!.query<{
      type_key: string;
      renderer_type: string;
      content_kind: string;
      view_renderer_view_types: string[] | null;
      version: string;
      workspace_id: string | null;
    }>(
      `select type_key, renderer_type, content_kind, view_renderer_view_types, version, workspace_id
         from widget_definitions order by type_key`
    );
    expect(cells.rows).toEqual([
      {
        type_key: "cell:synap-renderers:board",
        renderer_type: "frame",
        content_kind: "collection",
        view_renderer_view_types: ["board", "kanban"],
        version: "1.0.0",
        workspace_id: null,
      },
      {
        type_key: "cell:synap-renderers:entity-card",
        renderer_type: "frame",
        content_kind: "entity-card",
        view_renderer_view_types: null,
        version: "1.0.0",
        workspace_id: null,
      },
    ]);

    const row = await h.client!.query<{
      defaults: unknown;
      kit_exports: unknown;
      installed_by: string;
      source: string;
    }>(
      `select defaults, kit_exports, installed_by, source from renderer_bundles where slug = 'synap-renderers'`
    );
    expect(row.rows[0]).toEqual({
      defaults: def.defaults,
      kit_exports: ["Card", "Board"],
      installed_by: "user-1",
      source: "synap",
    });

    // Defaults are the host fallback, never a binding.
    expect(
      await count(`select count(*)::int as n from renderer_bindings`)
    ).toBe(0);
    // Each cell announced once, after the commit.
    expect(h.emitted.map((e) => e.subjectId).sort()).toEqual([
      "cell:synap-renderers:board",
      "cell:synap-renderers:entity-card",
    ]);
  });

  it("refuses a source whose declared sha256 does not match, and writes nothing", async () => {
    const def = bundle();
    def.hostModules.kit = {
      source: def.hostModules.kit.source + "\n// changed",
      sha256: def.hostModules.kit.sha256,
    };
    const err = await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_HASH_MISMATCH);
    expect(
      (err as { cause?: { mismatches?: string[] } }).cause?.mismatches
    ).toContain("hostModules.kit.sha256");

    const tamperedCell = bundle();
    tamperedCell.cells[0]!.code += "\n// changed";
    const err2 = await installRendererBundle(tamperedCell, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect(
      (err2 as { cause?: { mismatches?: string[] } }).cause?.mismatches
    ).toEqual(["cells[0].sha256"]);

    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(0);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
  });

  it("installs a second pack beside the first; the first becomes the default pack", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    // One pack and no choice: no default row (the walk's "only pack" rung).
    expect(await readRendererPackChoices()).toEqual({
      default: null,
      types: {},
    });
    await installRendererBundle(acmeBundle(), {
      userId: "user-1",
      source: "synap",
      version: "2.0.0",
    });
    expect(
      await count(
        `select count(*)::int as n from widget_definitions where type_key like 'cell:acme-renderers:%'`
      )
    ).toBe(2);
    expect(
      await count(
        `select count(*)::int as n from renderer_host_modules where module = 'react'`
      )
    ).toBe(2);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      2
    );
    // What drew everything until now keeps drawing it.
    expect(await readRendererPackChoices()).toEqual({
      default: "synap-renderers",
      types: {},
    });
  });

  it("an update of one pack replaces only its own set", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const acme = acmeBundle();
    await installRendererBundle(acme, {
      userId: "user-1",
      source: "synap",
      version: "2.0.0",
    });
    const next = bundle("synap-renderers", "1.1.0");
    next.hostModules.tokensCss = mod(":root{--x:1}");
    next.setSha256 = rendererSetSha256(
      Object.fromEntries(
        Object.entries(next.hostModules).map(([k, v]) => [k, v.sha256])
      )
    );
    await installRendererBundle(next, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    const sets = await h.client!.query<{ slug: string; set_sha256: string }>(
      `select slug, set_sha256 from renderer_bundles order by slug`
    );
    expect(sets.rows).toEqual([
      { slug: "acme-renderers", set_sha256: acme.setSha256 },
      { slug: "synap-renderers", set_sha256: next.setSha256 },
    ]);
    const acmeTokens = await h.client!.query<{ source: string }>(
      `select source from renderer_host_modules where bundle_slug = 'acme-renderers' and module = 'tokensCss'`
    );
    expect(acmeTokens.rows).toEqual([{ source: ":root{--acme:1}" }]);
    // The default stays the first pack.
    expect((await readRendererPackChoices()).default).toBe("synap-renderers");
  });

  it("a pack's versionInstalledAt is when its current version landed: an update moves it", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    await h.client!.exec(
      `update renderer_bundles set updated_at = '2026-01-02T03:04:05Z'`
    );
    const before = (await readRendererStatus({ workspaceId: null })).packs[0]!;
    expect(before.versionInstalledAt).toBe("2026-01-02T03:04:05.000Z");
    const next = bundle("synap-renderers", "1.1.0");
    next.hostModules.tokensCss = mod(":root{--y:1}");
    next.setSha256 = rendererSetSha256(
      Object.fromEntries(
        Object.entries(next.hostModules).map(([k, v]) => [k, v.sha256])
      )
    );
    await installRendererBundle(next, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    const after = (await readRendererStatus({ workspaceId: null })).packs[0]!;
    expect(Date.parse(after.versionInstalledAt)).toBeGreaterThan(
      Date.parse(before.versionInstalledAt)
    );
  });

  it("rolls the whole act back when a step fails inside it", async () => {
    h.failOnKey = "board";
    await expect(
      installRendererBundle(bundle(), {
        userId: "user-1",
        source: "synap",
        version: "1.0.0",
      })
    ).rejects.toThrow("cell write failed");
    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(0);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    expect(h.emitted).toEqual([]);
  });

  it("a reinstall of the same slug updates it in place", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const next = bundle("synap-renderers", "1.1.0");
    next.hostModules.tokensCss = mod(":root{--x:1}");
    next.setSha256 = rendererSetSha256(
      Object.fromEntries(
        Object.entries(next.hostModules).map(([k, v]) => [k, v.sha256])
      )
    );
    const out = await installRendererBundle(next, {
      userId: "user-2",
      source: "synap",
      version: "1.1.0",
    });
    expect(out.cells.every((c) => c.changeType === "updated")).toBe(true);
    const row = await h.client!.query<{ version: string; set_sha256: string }>(
      `select version, set_sha256 from renderer_bundles`
    );
    expect(row.rows).toEqual([
      { version: "1.1.0", set_sha256: next.setSha256 },
    ]);
    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(6);
  });
});

describe("the version and racing installs", () => {
  it("stores the catalog row's version, never _meta.version", async () => {
    const def = bundle("synap-renderers", "9.9.9-not-the-row");
    const out = await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "h-0123456789ab",
    });
    expect(out.version).toBe("h-0123456789ab");
    const row = await h.client!.query<{ version: string }>(
      `select version from renderer_bundles`
    );
    expect(row.rows).toEqual([{ version: "h-0123456789ab" }]);
    const cells = await h.client!.query<{ version: string }>(
      `select distinct version from widget_definitions`
    );
    expect(cells.rows).toEqual([{ version: "h-0123456789ab" }]);
    expect(
      (await readRendererStatus({ workspaceId: null })).bundle
    ).toMatchObject({ version: "h-0123456789ab" });
  });

  it("records the part it runs (0524): public for a public part, null for a full bundle, and the read says which", async () => {
    const statusPart = async () =>
      (await readRendererStatus({ workspaceId: null })).bundle?.part;
    expect(await installedRendererBundlePart("synap-renderers")).toBeNull();
    await installRendererBundle(
      { ...bundle(), part: "public", partOf: "synap-renderers" },
      { userId: "user-1", source: "synap", version: "h-00000000000a" }
    );
    const part = async () =>
      (
        await h.client!.query<{ part: string | null }>(
          `select part from renderer_bundles where slug = 'synap-renderers'`
        )
      ).rows;
    expect(await part()).toEqual([{ part: "public" }]);
    expect(await installedRendererBundlePart("synap-renderers")).toBe("public");
    expect(await statusPart()).toBe("public");
    // The pod gained a plan: the full bundle replaces it, and says so.
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "h-00000000000b",
    });
    expect(await part()).toEqual([{ part: null }]);
    expect(await installedRendererBundlePart("synap-renderers")).toBe("full");
    expect(await statusPart()).toBe("full");
  });

  it("another install of the slug committing meanwhile: a retry-safe CONFLICT, nothing written", async () => {
    // What a concurrent install's committed rows look like to this one.
    h.inTx = (tx) =>
      (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
        sql`insert into renderer_host_modules (bundle_slug, module, source, sha256, byte_length)
            values ('synap-renderers', 'react', 'x', 'y', 1)`
      );
    const err = await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("CONFLICT");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_INSTALL_RACED);
    expect((err as Error).message).toContain("retry");
    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(0);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    expect(h.emitted).toEqual([]);
  });

  it("two installs of one slug started together both land", async () => {
    const opts = { userId: "user-1", source: "synap", version: "1.0.0" };
    const [a, b] = await Promise.all([
      installRendererBundle(bundle(), opts),
      installRendererBundle(bundle(), opts),
    ]);
    expect(a.slug).toBe("synap-renderers");
    expect(b.slug).toBe("synap-renderers");
    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(6);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      1
    );
  });
});

describe("kept versions (D7) and requirements", () => {
  /** A build that differs from `bundle()` by its tokens. */
  function build(tokens: string) {
    const def = bundle();
    def.hostModules.tokensCss = mod(tokens);
    def.setSha256 = rendererSetSha256(
      Object.fromEntries(
        Object.entries(def.hostModules).map(([k, v]) => [k, v.sha256])
      )
    );
    return def;
  }
  const opts = (version: string) => ({
    userId: "user-1",
    source: "synap",
    version,
  });
  const kept = async () =>
    (
      await h.client!.query<{ version: string; content_hash: string }>(
        `select version, content_hash from renderer_bundle_versions order by installed_at`
      )
    ).rows;

  it("keeps the definition with its digest, and names the version it replaced", async () => {
    const a = build(":root{--a:1}");
    const first = await installRendererBundle(a, opts("v-a"));
    expect(first.previousVersion).toBeNull();
    expect(first.contentHash).toBe(officialContentHash("renderer-bundle", a));
    const row = await h.client!.query<{ content_hash: string }>(
      `select content_hash from renderer_bundles`
    );
    expect(row.rows[0]!.content_hash).toBe(first.contentHash);

    const second = await installRendererBundle(
      build(":root{--b:1}"),
      opts("v-b")
    );
    expect(second.previousVersion).toBe("v-a");
    expect((await kept()).map((r) => r.version)).toEqual(["v-a", "v-b"]);
    expect((await kept())[0]!.content_hash).toBe(first.contentHash);
  });

  it("keeps only the current version and N-1; a reinstall of the same version keeps N-1", async () => {
    await installRendererBundle(build(":root{--a:1}"), opts("v-a"));
    await installRendererBundle(build(":root{--b:1}"), opts("v-b"));
    await installRendererBundle(build(":root{--c:1}"), opts("v-c"));
    expect((await kept()).map((r) => r.version).sort()).toEqual(["v-b", "v-c"]);
    const again = await installRendererBundle(
      build(":root{--c:1}"),
      opts("v-c")
    );
    expect(again.previousVersion).toBe("v-c");
    expect((await kept()).map((r) => r.version).sort()).toEqual(["v-b", "v-c"]);
  });

  // Catches: a bundle built for a newer pod installed into frames that
  // would call bridge ops this pod does not answer.
  it("refuses a bundle whose requirements this pod does not meet, and writes nothing", async () => {
    const def = { ...bundle(), requires: { bridgeOps: ["pods.teleport"] } };
    const err = await installRendererBundle(def, opts("v-x")).catch(
      (e: unknown) => e
    );
    expect((err as { code?: string }).code).toBe("PRECONDITION_FAILED");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_REQUIRES_UNMET);
    expect((err as Error).message).toContain("pods.teleport");
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    expect(await kept()).toEqual([]);

    // A newer bundle API is "not yet" too, never "invalid".
    const newer = { ...bundle(), bundleApi: 2 };
    expect(
      reasonOf(await installRendererBundle(newer, opts("v-y")).catch((e) => e))
    ).toBe(RENDERER_BUNDLE_REQUIRES_UNMET);

    // A newer frame contract, and a requirement this pod does not know yet.
    for (const requires of [{ bridgeContract: 99 }, { podFeature: "x" }]) {
      expect(
        reasonOf(
          await installRendererBundle(
            { ...bundle(), requires },
            opts("v-c")
          ).catch((e) => e)
        )
      ).toBe(RENDERER_BUNDLE_REQUIRES_UNMET);
    }

    // Ops this pod answers install as before.
    const met = { ...bundle(), requires: { bridgeOps: ["entities.get"] } };
    await expect(
      installRendererBundle(met, opts("v-z"))
    ).resolves.toMatchObject({ version: "v-z" });
  });

  it("a bundle whose read ops are over a hand-written declaration's 50 and within the read ceiling installs, every cell declaring them all (finding cc552a04)", async () => {
    // Synap's own bundle reached 62 read ops; every pod refused it with
    // "`reads` holds at most 50 entries." A bundle's declaration is the set
    // of read ops it calls: it is held to the read ceiling's size instead.
    const readOps = Object.keys(CELL_BRIDGE_READ_OPS);
    expect(RENDERER_BUNDLE_DECLARED_READS_MAX).toBe(readOps.length);
    expect(readOps.length).toBeGreaterThan(CELL_BRIDGE_DECLARED_MAX + 5);
    const many = readOps.slice(0, CELL_BRIDGE_DECLARED_MAX + 5);
    const def = { ...bundle(), requires: { bridgeOps: many } };
    await expect(
      installRendererBundle(def, opts("v-many"))
    ).resolves.toMatchObject({ version: "v-many" });
    const rows = (
      await h.client!.query<{ reads: unknown }>(
        `select reads from widget_definitions`
      )
    ).rows;
    expect(rows.length).toBe(def.cells.length);
    for (const row of rows) {
      // Stored whole, and the frame read door reads every one of them back
      // (a list it could not parse would refuse every read).
      const declared = storedDeclaredReads(row.reads) ?? [];
      expect(declared.map((r) => r.op).sort()).toEqual([...many].sort());
    }

    // The whole ceiling installs too; an op outside it is still refused.
    await expect(
      installRendererBundle(
        { ...bundle(), requires: { bridgeOps: readOps } },
        opts("v-all")
      )
    ).resolves.toMatchObject({ version: "v-all" });
    expect(
      reasonOf(
        await installRendererBundle(
          { ...bundle(), requires: { bridgeOps: [...many, "pods.teleport"] } },
          opts("v-out")
        ).catch((e) => e)
      )
    ).toBe(RENDERER_BUNDLE_REQUIRES_UNMET);
  });
});

describe("the reads", () => {
  it("with no bundle: status is empty and the host modules are NOT_FOUND", async () => {
    expect(await readRendererStatus({ workspaceId: null })).toEqual({
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    });
    const err = await readRendererHostModules({}).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("NOT_FOUND");
    expect(reasonOf(err)).toBe(NO_RENDERER_BUNDLE);
  });

  it("status names the bundle, its defaults and the installed cells without source", async () => {
    const def = bundle();
    await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const status = await readRendererStatus({ workspaceId: null });
    expect(status).toEqual({
      bundle: {
        slug: "synap-renderers",
        version: "1.0.0",
        setSha256: def.setSha256,
        reactVersion: "19.2.3",
        part: "full",
      },
      defaults: def.defaults,
      packs: [
        {
          slug: "synap-renderers",
          version: "1.0.0",
          setSha256: def.setSha256,
          reactVersion: "19.2.3",
          source: "synap",
          defaults: def.defaults,
          cells: [
            "cell:synap-renderers:board",
            "cell:synap-renderers:entity-card",
          ],
          versionInstalledAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        },
      ],
      choices: { default: null, types: {} },
      installed: [
        {
          key: "cell:synap-renderers:board",
          runtime: "frame",
          contentKind: "collection",
          viewTypes: ["board", "kanban"],
        },
        {
          key: "cell:synap-renderers:entity-card",
          runtime: "frame",
          contentKind: "entity-card",
          viewTypes: [],
        },
      ],
    });
    expect(JSON.stringify(status)).not.toContain("@synap/kit");
  });

  it("host modules: the set, then notModified for the set the caller holds", async () => {
    const def = bundle();
    await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const full = await readRendererHostModules({});
    expect(full).toEqual({
      notModified: false,
      setSha256: def.setSha256,
      modules: Object.fromEntries(
        Object.entries(def.hostModules).map(([k, v]) => [k, v.source])
      ),
      kitExports: ["Card", "Board"],
    });
    expect(
      await readRendererHostModules({ knownSetSha256: def.setSha256 })
    ).toEqual({ notModified: true, setSha256: def.setSha256 });
    expect(
      await readRendererHostModules({ knownSetSha256: "0".repeat(64) })
    ).toMatchObject({ notModified: false });
  });
});

describe("kit layers and the live room (frame contract v6)", () => {
  const EDITOR = "export const DocumentEditorFrame = () => null;";
  const DOCUMENT_CELL =
    'import { DocumentEditorFrame } from "@synap/kit/editor";\nexport default function D() { return null; }';
  /** Today's bundle plus `kit:editor` and a document cell joining the room. */
  function layered(writes: Array<{ op: string }> = [{ op: "document.room" }]) {
    const def = bundle();
    const hostModules = { ...def.hostModules, "kit:editor": mod(EDITOR) };
    return {
      ...def,
      setSha256: rendererSetSha256(
        Object.fromEntries(
          Object.entries(hostModules).map(([k, v]) => [k, v.sha256])
        )
      ),
      hostModules,
      kitLayerExports: { editor: ["DocumentEditorFrame"] },
      cells: [
        ...def.cells,
        {
          key: "document",
          name: "Document",
          code: DOCUMENT_CELL,
          sha256: sha(DOCUMENT_CELL),
          contentKind: "document",
          kitImports: [],
          kitLayerImports: { editor: ["DocumentEditorFrame"] },
          writes,
          editorSchema: 3,
        },
      ],
      defaults: { ...def.defaults, document: "document" },
      requires: { bridgeContract: 6, bridgeOps: ["document.room"] },
    };
  }
  const cellRows = async () =>
    (
      await h.client!.query<{
        type_key: string;
        writes: unknown;
        default_config: unknown;
      }>(
        `select type_key, writes, default_config from widget_definitions order by type_key`
      )
    ).rows;

  it("today's bundle installs as before: no writes, no config on its cells", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    expect(await cellRows()).toEqual([
      {
        type_key: "cell:synap-renderers:board",
        writes: null,
        default_config: {},
      },
      {
        type_key: "cell:synap-renderers:entity-card",
        writes: null,
        default_config: {},
      },
    ]);
    // Its host modules read exactly as they did: the whole base set.
    const read = await readRendererHostModules({});
    expect(Object.keys((read as { modules: object }).modules).sort()).toEqual(
      Object.keys(bundle().hostModules).sort()
    );
  });

  it("a bundle from Synap installs its layer, its room cell (writes + editor schema) and the document default", async () => {
    const def = layered();
    const out = await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    expect(out.setSha256).toBe(def.setSha256);
    const modules = await h.client!.query<{ module: string }>(
      `select module from renderer_host_modules order by module`
    );
    expect(modules.rows.map((r) => r.module)).toContain("kit:editor");
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )
    ).toEqual({
      type_key: "cell:synap-renderers:document",
      writes: [{ op: "document.room" }],
      default_config: { editorSchema: 3 },
    });
    const row = await h.client!.query<{ defaults: unknown }>(
      `select defaults from renderer_bundles`
    );
    expect(row.rows[0]!.defaults).toEqual(def.defaults);
  });

  it("from any other source, a cell that declares the room is refused and nothing is written", async () => {
    const err = await installRendererBundle(layered(), {
      userId: "user-1",
      source: "acme",
      version: "1.1.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { cells?: string[] } }).cause?.cells).toEqual([
      "document",
    ]);
    expect(
      await count(`select count(*)::int as n from renderer_host_modules`)
    ).toBe(0);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    // The same layer without the room installs from that source.
    await installRendererBundle(layered([]), {
      userId: "user-1",
      source: "acme",
      version: "1.1.0",
    });
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )?.writes
    ).toEqual([]);
  });

  it("a block's action (act, frame contract 23) is stored from Synap and refused from any other source, nothing written", async () => {
    const err = await installRendererBundle(layered([{ op: "act" }]), {
      userId: "user-1",
      source: "acme",
      version: "1.1.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { cells?: string[] } }).cause?.cells).toEqual([
      "document",
    ]);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    // From Synap: stored on the cell, where the host reads it
    // (`cellMayAct`) before it lets the frame act.
    await installRendererBundle(
      layered([{ op: "document.room" }, { op: "act" }]),
      { userId: "user-1", source: "synap", version: "1.1.0" }
    );
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )?.writes
    ).toEqual([{ op: "document.room" }, { op: "act" }]);
  });

  it("off a lab a preview declaring a room or person-acting cell is refused as a lab preview, nothing written", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    for (const op of ["document.room", "chat.send", "act"]) {
      const err = await installRendererBundle(layered([{ op }]), {
        userId: "user-1",
        source: "lab-preview",
        version: "lab-preview-abc123",
        labPreview: true,
      }).catch((e) => e);
      expect((err as { code?: string }).code).toBe("FORBIDDEN");
      expect(reasonOf(err)).toBe(RENDERER_BUNDLE_LAB_ONLY);
    }
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    vi.unstubAllEnvs();
  });

  it("a forged lab-preview source without the lab flag cannot join a room, even on a lab", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const err = await installRendererBundle(layered([{ op: "chat.send" }]), {
      userId: "user-1",
      source: "lab-preview",
      version: "lab-preview-abc123",
    }).catch((e: unknown) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    vi.unstubAllEnvs();
  });

  it("a channel's send (chat.send, frame contract 34) is stored from Synap and refused from any other source, nothing written", async () => {
    const err = await installRendererBundle(layered([{ op: "chat.send" }]), {
      userId: "user-1",
      source: "acme",
      version: "1.1.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { cells?: string[] } }).cause?.cells).toEqual([
      "document",
    ]);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    // From Synap: stored on the cell, where the host reads it
    // (`cellMaySendChat`) before it relays the frame's turns.
    await installRendererBundle(layered([{ op: "chat.send" }]), {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )?.writes
    ).toEqual([{ op: "chat.send" }]);
  });

  it("a channel's read mark (chat.markRead, frame contract 37) is stored from Synap and refused from any other source, nothing written", async () => {
    const err = await installRendererBundle(
      layered([{ op: "chat.markRead" }]),
      { userId: "user-1", source: "acme", version: "1.1.0" }
    ).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { cells?: string[] } }).cause?.cells).toEqual([
      "document",
    ]);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    // From Synap: stored on the cell, where the host reads it
    // (`cellMayMarkRead`) before it marks the page's channel read.
    await installRendererBundle(
      layered([{ op: "chat.send" }, { op: "chat.markRead" }]),
      { userId: "user-1", source: "synap", version: "1.1.0" }
    );
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )?.writes
    ).toEqual([{ op: "chat.send" }, { op: "chat.markRead" }]);
  });

  it("a frame's dictation (dictate, frame contract 57) is stored from Synap and refused from any other source, nothing written", async () => {
    const err = await installRendererBundle(layered([{ op: "dictate" }]), {
      userId: "user-1",
      source: "acme",
      version: "1.1.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    await installRendererBundle(
      layered([{ op: "chat.send" }, { op: "dictate" }]),
      { userId: "user-1", source: "synap", version: "1.1.0" }
    );
    expect(
      (await cellRows()).find(
        (r) => r.type_key === "cell:synap-renderers:document"
      )?.writes
    ).toEqual([{ op: "chat.send" }, { op: "dictate" }]);
  });

  it("a declared write outside the ceilings is refused as invalid, nothing written", async () => {
    const err = await installRendererBundle(
      layered([{ op: "document.room" }, { op: "drop_pod" }]),
      { userId: "user-1", source: "synap", version: "1.1.0" }
    ).catch((e: unknown) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_INVALID);
    expect(
      (err as { cause?: { problems?: Array<{ path: string }> } }).cause
        ?.problems?.[0]?.path
    ).toBe("cells[2].writes");
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
  });

  it("the host-module read leaves the layers out unless asked, then answers exactly what was asked", async () => {
    const def = layered();
    await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    const base = await readRendererHostModules({});
    expect(base).toMatchObject({
      notModified: false,
      setSha256: def.setSha256,
    });
    const baseModules = (base as { modules: Record<string, string> }).modules;
    expect(Object.keys(baseModules).sort()).toEqual(
      Object.keys(bundle().hostModules).sort()
    );
    expect(baseModules["kit:editor"]).toBeUndefined();

    expect(await readRendererHostModules({ modules: ["kit:editor"] })).toEqual({
      notModified: false,
      setSha256: def.setSha256,
      modules: { "kit:editor": EDITOR },
      kitExports: ["Card", "Board"],
    });
    // A module the set lacks is absent, never an error; the set still answers.
    expect(await readRendererHostModules({ modules: ["kit:charts"] })).toEqual({
      notModified: false,
      setSha256: def.setSha256,
      modules: {},
      kitExports: ["Card", "Board"],
    });
    expect(
      await readRendererHostModules({
        modules: ["kit:editor"],
        knownSetSha256: def.setSha256,
      })
    ).toEqual({ notModified: true, setSha256: def.setSha256 });
  });

  it("the manifest lists every module, layers included, with the sha256 install recorded (decision a2e3315c)", async () => {
    const def = layered();
    await installRendererBundle(def, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    const recorded = (
      await h.client!.query<{ module: string; sha256: string }>(
        `select module, sha256 from renderer_host_modules order by module`
      )
    ).rows;
    const manifest = await readRendererHostModuleManifest();
    expect(manifest.setSha256).toBe(def.setSha256);
    expect(manifest.kitExports).toEqual(["Card", "Board"]);
    const byModule = (a: { module: string }, b: { module: string }) =>
      a.module < b.module ? -1 : a.module > b.module ? 1 : 0;
    // The sha the definition declared, which install recomputed and stored.
    expect([...manifest.modules].sort(byModule)).toEqual(
      Object.entries(def.hostModules)
        .map(([module, m]) => ({ module, sha256: m.sha256 }))
        .sort(byModule)
    );
    expect([...manifest.modules].sort(byModule)).toEqual(
      [...recorded].sort(byModule)
    );
    expect(manifest.modules.map((m) => m.module)).toContain("kit:editor");
    expect(JSON.stringify(manifest)).not.toContain(EDITOR);
  });
});

describe("several packs: the reads, the choices and the removal (decision d69849d3)", () => {
  async function twoPacks() {
    const synap = bundle();
    const acme = acmeBundle();
    await installRendererBundle(synap, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    await installRendererBundle(acme, {
      userId: "user-1",
      source: "synap",
      version: "2.0.0",
    });
    return { synap, acme };
  }

  it("status lists both packs with their own cells, and keeps the default pack as `bundle`", async () => {
    const { synap, acme } = await twoPacks();
    const status = await readRendererStatus({ workspaceId: null });
    expect(status.bundle).toMatchObject({
      slug: "synap-renderers",
      setSha256: synap.setSha256,
    });
    expect(status.defaults).toEqual(synap.defaults);
    expect(status.choices).toEqual({ default: "synap-renderers", types: {} });
    expect(
      status.packs.map((p) => ({
        slug: p.slug,
        cells: p.cells,
        set: p.setSha256,
      }))
    ).toEqual([
      {
        slug: "synap-renderers",
        cells: [
          "cell:synap-renderers:board",
          "cell:synap-renderers:entity-card",
        ],
        set: synap.setSha256,
      },
      {
        slug: "acme-renderers",
        cells: ["cell:acme-renderers:entity-card", "cell:acme-renderers:grid"],
        set: acme.setSha256,
      },
    ]);
    // The legacy list still holds every pack's cells.
    expect(status.installed.map((c) => c.key)).toHaveLength(4);
  });

  it("host modules answer the default pack, or the pack named", async () => {
    const { synap, acme } = await twoPacks();
    expect(await readRendererHostModules({})).toMatchObject({
      setSha256: synap.setSha256,
    });
    expect(
      await readRendererHostModules({ bundleSlug: "acme-renderers" })
    ).toMatchObject({
      setSha256: acme.setSha256,
      modules: expect.objectContaining({ tokensCss: ":root{--acme:1}" }),
    });
    expect(
      (await readRendererHostModuleManifest({ bundleSlug: "acme-renderers" }))
        .setSha256
    ).toBe(acme.setSha256);
    const err = await readRendererHostModules({ bundleSlug: "gone" }).catch(
      (e: unknown) => e
    );
    expect((err as { code?: string }).code).toBe("NOT_FOUND");
    expect(reasonOf(err)).toBe(NO_RENDERER_BUNDLE);
    // Choosing acme as the default moves the unnamed read with it.
    await setRendererPackChoices({ default: "acme-renderers", types: {} });
    expect(await readRendererHostModules({})).toMatchObject({
      setSha256: acme.setSha256,
    });
    expect((await readRendererStatus({ workspaceId: null })).bundle?.slug).toBe(
      "acme-renderers"
    );
  });

  it("a choice names an installed pack that covers the type, else it is refused with why", async () => {
    await twoPacks();
    expect(
      await setRendererPackChoices({
        default: "synap-renderers",
        types: { "views.table": "acme-renderers" },
      })
    ).toEqual({
      default: "synap-renderers",
      types: { "views.table": "acme-renderers" },
    });
    for (const [choices, path] of [
      [
        {
          default: "synap-renderers",
          types: { "views.kanban": "acme-renderers" },
        },
        "views.kanban",
      ],
      [{ default: "synap-renderers", types: { document: "gone" } }, "document"],
      [{ default: "gone", types: {} }, "default"],
      [{ default: null, types: {} }, "default"],
    ] as const) {
      const err = await setRendererPackChoices(
        choices as Parameters<typeof setRendererPackChoices>[0]
      ).catch((e: unknown) => e);
      expect((err as { code?: string }).code).toBe("BAD_REQUEST");
      expect(reasonOf(err)).toBe(RENDERER_PACK_CHOICES_INVALID);
      expect(
        (
          err as { cause?: { problems?: Array<{ path: string }> } }
        ).cause?.problems?.map((p) => p.path)
      ).toContain(path);
    }
    // Nothing a refusal saw was written.
    expect(await readRendererPackChoices()).toEqual({
      default: "synap-renderers",
      types: { "views.table": "acme-renderers" },
    });
  });

  it("removing a pack retires its cells, takes its set and choices, and the rest falls back", async () => {
    await twoPacks();
    await setRendererPackChoices({
      default: "synap-renderers",
      types: { "views.table": "acme-renderers" },
    });
    const out = await removeRendererPack("acme-renderers");
    expect(out).toEqual({
      slug: "acme-renderers",
      version: "2.0.0",
      retiredCells: 2,
      defaultPack: null,
    });
    expect(
      await count(
        `select count(*)::int as n from renderer_host_modules where bundle_slug = 'acme-renderers'`
      )
    ).toBe(0);
    expect(
      await count(
        `select count(*)::int as n from renderer_bundle_versions where slug = 'acme-renderers'`
      )
    ).toBe(0);
    expect(
      await count(
        `select count(*)::int as n from widget_definitions where type_key like 'cell:acme-renderers:%' and is_active`
      )
    ).toBe(0);
    // Its choice went with it; Synap's default and cells stay.
    expect(await readRendererPackChoices()).toEqual({
      default: "synap-renderers",
      types: {},
    });
    const status = await readRendererStatus({ workspaceId: null });
    expect(status.packs.map((p) => p.slug)).toEqual(["synap-renderers"]);
    expect(status.installed.map((c) => c.key)).toEqual([
      "cell:synap-renderers:board",
      "cell:synap-renderers:entity-card",
    ]);
    // A reinstall brings its cells back.
    await installRendererBundle(acmeBundle(), {
      userId: "user-1",
      source: "synap",
      version: "2.0.0",
    });
    expect(
      await count(
        `select count(*)::int as n from widget_definitions where type_key like 'cell:acme-renderers:%' and is_active`
      )
    ).toBe(2);
  });

  it("removing the default pack with two left hands the default to the oldest install", async () => {
    await twoPacks();
    const third = bundle("third-pack", "3.0.0");
    await installRendererBundle(third, {
      userId: "user-1",
      source: "synap",
      version: "3.0.0",
    });
    expect((await readRendererPackChoices()).default).toBe("synap-renderers");
    const out = await removeRendererPack("synap-renderers");
    expect(out.defaultPack).toBe("acme-renderers");
    expect((await readRendererPackChoices()).default).toBe("acme-renderers");
  });

  it("removing a pack that is not installed is NOT_FOUND, nothing changed", async () => {
    await twoPacks();
    const err = await removeRendererPack("gone").catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("NOT_FOUND");
    expect(reasonOf(err)).toBe(RENDERER_PACK_NOT_INSTALLED);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      2
    );
  });
});

describe("one module by its sha256 (decision a2e3315c)", () => {
  it("with no bundle: the manifest is NOT_FOUND and no sha answers", async () => {
    const err = await readRendererHostModuleManifest().catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("NOT_FOUND");
    expect(reasonOf(err)).toBe(NO_RENDERER_BUNDLE);
    expect(
      await readRendererHostModuleBySha256(bundle().hostModules.react.sha256)
    ).toBeNull();
  });

  it("answers a module of the active set; null for an unknown sha and for a replaced set's", async () => {
    const first = bundle();
    await installRendererBundle(first, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const react = await readRendererHostModuleBySha256(
      first.hostModules.react.sha256
    );
    expect(react).toEqual({
      module: "react",
      source: first.hostModules.react.source,
    });
    expect(
      await readRendererHostModuleBySha256(first.hostModules.tokensCss.sha256)
    ).toEqual({ module: "tokensCss", source: ":root{}" });
    expect(await readRendererHostModuleBySha256("0".repeat(64))).toBeNull();

    // An update replaces the set: its new tokens answer, the old ones no longer.
    const next = bundle("synap-renderers", "1.1.0");
    next.hostModules.tokensCss = mod(":root{--x:1}");
    next.setSha256 = rendererSetSha256(
      Object.fromEntries(
        Object.entries(next.hostModules).map(([k, v]) => [k, v.sha256])
      )
    );
    await installRendererBundle(next, {
      userId: "user-1",
      source: "synap",
      version: "1.1.0",
    });
    expect(
      await readRendererHostModuleBySha256(first.hostModules.tokensCss.sha256)
    ).toBeNull();
    expect(
      await readRendererHostModuleBySha256(next.hostModules.tokensCss.sha256)
    ).toEqual({ module: "tokensCss", source: ":root{--x:1}" });
    // A module the update did not change keeps its sha, and its URL.
    expect(
      await readRendererHostModuleBySha256(first.hostModules.react.sha256)
    ).toEqual(react);
  });
});

describe("declared reads: the bundle's read ops", () => {
  const readsOf = async () =>
    (
      await h.client!.query<{ type_key: string; reads: unknown }>(
        `select type_key, reads from widget_definitions order by type_key`
      )
    ).rows;

  it("each cell declares the read ops of requires.bridgeOps (not its write or live ops), once", async () => {
    await installRendererBundle(
      {
        ...bundle(),
        requires: {
          bridgeOps: [
            "entities.list",
            "create_entity",
            "entities.get",
            "entities.list",
          ],
        },
      },
      { userId: "user-1", source: "synap", version: "1.0.0" }
    );
    const reads = [{ op: "entities.get" }, { op: "entities.list" }];
    expect(await readsOf()).toEqual([
      { type_key: "cell:synap-renderers:board", reads },
      { type_key: "cell:synap-renderers:entity-card", reads },
    ]);
  });

  // Review of the renderers wave (oversights #2, founder default): a
  // conversation is read only by Synap's own renderers, as chat.send.
  it("a conversation's reads (chat.channel / messages / members) install from Synap and are refused from any other source, nothing written", async () => {
    const chatting = {
      ...bundle(),
      requires: {
        bridgeOps: ["entities.get", "chat.messages", "chat.members"],
      },
    };
    const err = await installRendererBundle(chatting, {
      userId: "user-1",
      source: "acme",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { reads?: string[] } }).cause?.reads).toEqual([
      "chat.members",
      "chat.messages",
    ]);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    // The same bundle without them installs from that source.
    await installRendererBundle(
      { ...bundle(), requires: { bridgeOps: ["entities.get"] } },
      { userId: "user-1", source: "acme", version: "1.0.0" }
    );
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(2);
    // From Synap: stored as the cells' declared reads.
    await installRendererBundle(chatting, {
      userId: "user-1",
      source: "synap",
      version: "1.0.1",
    });
    const reads = [
      { op: "chat.members" },
      { op: "chat.messages" },
      { op: "entities.get" },
    ];
    expect(await readsOf()).toEqual([
      { type_key: "cell:synap-renderers:board", reads },
      { type_key: "cell:synap-renderers:entity-card", reads },
    ]);
  });

  it("the room's @ / # and its search (chat.mentionables, chat.search, frame contract 37) install only from Synap", async () => {
    const roomReads = {
      ...bundle(),
      requires: {
        bridgeOps: ["chat.mentionables", "chat.search", "entities.get"],
      },
    };
    const err = await installRendererBundle(roomReads, {
      userId: "user-1",
      source: "acme",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_ROOM_NOT_SYNAP);
    expect((err as { cause?: { reads?: string[] } }).cause?.reads).toEqual([
      "chat.mentionables",
      "chat.search",
    ]);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    await installRendererBundle(roomReads, {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    const reads = [
      { op: "chat.mentionables" },
      { op: "chat.search" },
      { op: "entities.get" },
    ];
    expect(await readsOf()).toEqual([
      { type_key: "cell:synap-renderers:board", reads },
      { type_key: "cell:synap-renderers:entity-card", reads },
    ]);
  });

  it("a bundle that declares no bridge ops: its cells read nothing (never undeclared)", async () => {
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    expect(await readsOf()).toEqual([
      { type_key: "cell:synap-renderers:board", reads: [] },
      { type_key: "cell:synap-renderers:entity-card", reads: [] },
    ]);
  });
});

describe("declared inputs: the proposed state (frame contract v9)", () => {
  /** Today's bundle, its entity card declaring `inputs`. */
  function declaring(inputs: unknown) {
    const def = bundle();
    return {
      ...def,
      cells: def.cells.map((cell) =>
        cell.key === "entity-card" ? { ...cell, inputs } : cell
      ),
    };
  }
  const configOf = async (typeKey: string) =>
    (
      await h.client!.query<{ default_config: unknown }>(
        `select default_config from widget_definitions where type_key = $1`,
        [typeKey]
      )
    ).rows[0]?.default_config;
  const CARD = "cell:synap-renderers:entity-card";

  it("stores a cell's declared inputs in its config, where every host reads them", async () => {
    await installRendererBundle(declaring(["proposed"]), {
      userId: "user-1",
      source: "acme",
      version: "1.0.0",
    });
    const config = await configOf(CARD);
    expect(config).toEqual({ inputs: ["proposed"] });
    expect(cellDeclaresInput({ defaultConfig: config }, "proposed")).toBe(true);
    // The cell that declared nothing carries nothing.
    expect(await configOf("cell:synap-renderers:board")).toEqual({});
  });

  it("an update that drops the declaration drops it from the cell", async () => {
    await installRendererBundle(declaring(["proposed"]), {
      userId: "user-1",
      source: "acme",
      version: "1.0.0",
    });
    await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "acme",
      version: "1.0.1",
    });
    expect(
      cellDeclaresInput({ defaultConfig: await configOf(CARD) }, "proposed")
    ).toBe(false);
  });

  it("a malformed declaration is refused as invalid, nothing written", async () => {
    const err = await installRendererBundle(declaring(["proposed", "draft"]), {
      userId: "user-1",
      source: "acme",
      version: "1.0.0",
    }).catch((e: unknown) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_INVALID);
    expect(
      (err as { cause?: { problems?: Array<{ path: string }> } }).cause
        ?.problems?.[0]?.path
    ).toBe("cells[0].inputs");
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
  });
});

describe("declared presentation: a control cell is shown directly", () => {
  function declaring(presentation: unknown) {
    const def = bundle();
    return {
      ...def,
      cells: def.cells.map((cell) =>
        cell.key === "entity-card" ? { ...cell, presentation } : cell
      ),
    };
  }
  const configOf = async (typeKey: string) =>
    (
      await h.client!.query<{ default_config: unknown }>(
        `select default_config from widget_definitions where type_key = $1`,
        [typeKey]
      )
    ).rows[0]?.default_config;
  const CARD = "cell:synap-renderers:entity-card";
  const opts = { userId: "user-1", source: "acme", version: "1.0.0" };

  it("stores a control cell's presentation in its config, where every host reads it", async () => {
    await installRendererBundle(declaring("control"), opts);
    const config = await configOf(CARD);
    expect(config).toEqual({ presentation: "control" });
    expect(cellPresentation({ defaultConfig: config })).toBe("control");
    expect(
      cellPresentation({
        defaultConfig: await configOf("cell:synap-renderers:board"),
      })
    ).toBe("content");
  });

  it("stores a page cell's presentation too (frame contract 37: the cell IS the object's page)", async () => {
    await installRendererBundle(declaring("page"), opts);
    const config = await configOf(CARD);
    expect(config).toEqual({ presentation: "page" });
    expect(cellPresentation({ defaultConfig: config })).toBe("page");
  });

  it("content is the default: never stored", async () => {
    await installRendererBundle(declaring("content"), opts);
    expect(await configOf(CARD)).toEqual({});
  });

  it("an update that drops the declaration drops it from the cell", async () => {
    await installRendererBundle(declaring("control"), opts);
    await installRendererBundle(bundle(), { ...opts, version: "1.0.1" });
    expect(cellPresentation({ defaultConfig: await configOf(CARD) })).toBe(
      "content"
    );
  });

  it("an unknown presentation is refused as invalid, nothing written", async () => {
    const err = await installRendererBundle(declaring("card"), opts).catch(
      (e: unknown) => e
    );
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_INVALID);
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
  });
});

describe("installRendererBundle: one hash, and where the time goes", () => {
  const opts = { userId: "user-1", source: "synap", version: "1.0.0" };

  it("hashes the definition once when the caller has not", async () => {
    await installRendererBundle(bundle(), opts);
    expect(h.hashPasses).toBe(1);
  });

  it("reuses the hash the caller passes: no second pass, and it is what is stored", async () => {
    const def = bundle();
    const contentHash = officialContentHash(
      "renderer-bundle",
      def as unknown as Record<string, unknown>
    );
    h.hashPasses = 0;
    const out = await installRendererBundle(def, { ...opts, contentHash });
    expect(h.hashPasses).toBe(0);
    expect(out.contentHash).toBe(contentHash);
  });

  it("a tampered source is still refused when the caller passes a hash", async () => {
    const def = bundle();
    const contentHash = officialContentHash(
      "renderer-bundle",
      def as unknown as Record<string, unknown>
    );
    def.cells[0]!.code += "\n// changed";
    const err = await installRendererBundle(def, {
      ...opts,
      contentHash,
    }).catch((e: unknown) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_HASH_MISMATCH);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
  });

  it("logs ONE timing line carrying every phase and the event loop delay", async () => {
    await installRendererBundle(bundle(), opts);
    expect(h.logs).toHaveLength(1);
    const { obj, msg } = h.logs[0]!;
    expect(msg).toBe("renderer bundle install timing");
    expect(obj).toMatchObject({
      slug: "synap-renderers",
      outcome: "installed",
    });
    expect(Object.keys(obj.phasesMs as object).sort()).toEqual(
      [
        "contentHash",
        "emit",
        "hashCheck",
        "requirements",
        "validate",
        "writes",
      ].sort()
    );
    expect(typeof obj.totalMs).toBe("number");
    expect(typeof obj.eventLoopMaxDelayMs).toBe("number");
  });

  it("logs the line for a refused install too, with the phases it reached", async () => {
    const def = bundle();
    def.cells[0]!.code += "\n// changed";
    await installRendererBundle(def, opts).catch(() => undefined);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]!.obj).toMatchObject({ outcome: "failed" });
    expect(Object.keys(h.logs[0]!.obj.phasesMs as object)).toContain(
      "hashCheck"
    );
    expect(Object.keys(h.logs[0]!.obj.phasesMs as object)).not.toContain(
      "writes"
    );
  });
});

// ─── A cell made for the command bar (founder, 16 Dec 2026, finding eb0ffc6e) ─
// The pod keeps a cell's contentKind `command-bar` (and `document`) instead of
// folding it into `widget`, so the bar a person binds can win over the
// bundle's: the one resolution draws a bound bar only when the INSTALLED cell's
// contentKind is `command-bar`. Everything below reads the installed list the
// way every host does, through `readRendererStatus` over the real rows.
describe("a cell made for the command bar keeps its kind", () => {
  const BAR =
    'import { Card } from "@synap/kit";\nexport default function Bar() { return null; }';
  /** Today's bundle plus its command bar, named in `defaults["command-bar"]`. */
  function withBar() {
    const def = bundle();
    return {
      ...def,
      cells: [
        ...def.cells,
        {
          key: "command-bar",
          name: "Command bar",
          code: BAR,
          sha256: sha(BAR),
          contentKind: "command-bar",
          kitImports: ["Card"],
        },
      ],
      defaults: { ...def.defaults, "command-bar": "command-bar" },
    };
  }
  const BUNDLE_BAR = "cell:synap-renderers:command-bar";
  const SPACE = "11111111-1111-4111-8111-111111111111";
  const PERSON_BAR = "cell:acme:palette";
  const kindOf = async (typeKey: string) =>
    (
      await h.client!.query<{ content_kind: string }>(
        `select content_kind from widget_definitions where type_key = $1`,
        [typeKey]
      )
    ).rows[0]?.content_kind;
  const opts = { userId: "user-1", source: "synap", version: "1.0.0" };

  it("the install keeps `command-bar` on the row and in renderers.status", async () => {
    await installRendererBundle(withBar(), opts);
    expect(await kindOf(BUNDLE_BAR)).toBe("command-bar");
    const status = await readRendererStatus({ workspaceId: null });
    expect(status.installed.find((c) => c.key === BUNDLE_BAR)).toEqual({
      key: BUNDLE_BAR,
      runtime: "frame",
      contentKind: "command-bar",
      viewTypes: [],
    });
  });

  it("the next install corrects a bar a pod stored as `widget` before the kind existed", async () => {
    await installRendererBundle(withBar(), opts);
    // The live state of every pod that installed its bundle before 16 Dec 2026.
    await h.client!.exec(
      `update widget_definitions set content_kind = 'widget' where type_key = '${BUNDLE_BAR}'`
    );
    expect(await kindOf(BUNDLE_BAR)).toBe("widget");
    await installRendererBundle(withBar(), { ...opts, version: "1.0.1" });
    expect(await kindOf(BUNDLE_BAR)).toBe("command-bar");
  });

  it("a bar a person binds wins over the bundle's, on the stored shape", async () => {
    await installRendererBundle(withBar(), opts);
    // A person installs their own palette cell for the bar in their space,
    // through the cell install door (Hub /cells/install, packages/apply):
    // the kind it declares is stored only when the pod knows it.
    await installCellFromDefinition({
      definition: {
        key: "palette",
        code: BAR,
        contentKind: "command-bar",
        rendererType: "frame",
      },
      name: "Palette",
      packageSlug: "acme",
      cellKey: "palette",
      workspaceId: SPACE,
      userId: "person-1",
    });
    expect(await kindOf(PERSON_BAR)).toBe("command-bar");

    await h.client!.exec(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), '${SPACE}', 'person-1', 'editor')`
    );
    const reader = { workspaceId: SPACE, userId: "person-1" };
    const status = await readRendererStatus(reader);
    const subject = { kind: "host-slot", slot: "command-bar" } as const;
    const installed = (key: string) =>
      status.installed.find((c) => c.key === key);
    const fallback =
      resolvePackFallback({
        contentType: subjectContentType(subject),
        packs: status.packs,
        choices: status.choices,
        installed,
      })?.ref ?? "builtin";
    expect(fallback).toEqual({ kind: "cell", cellKey: BUNDLE_BAR, props: {} });
    const resolve = (bound: string | null) =>
      resolveObjectRenderer({
        subject,
        // The bindings read's answer for a host slot: its `detail` slot is
        // stored under `entity-detail` (SLOT_TO_CONTENT_KIND), `default` when
        // nothing is bound.
        effective: {
          state: "ok",
          result: bound
            ? {
                "entity-detail": { kind: "cell", cellKey: bound, props: {} },
                sources: { "entity-detail": "workspace" },
              }
            : {
                "entity-detail": { kind: "builtin" },
                sources: { "entity-detail": "default" },
              },
        },
        installed,
        host: { localFallback: () => fallback },
      });

    expect(resolve(PERSON_BAR)).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: PERSON_BAR, props: {} },
      via: "binding",
      readFailed: false,
    });
    // Nothing bound: the bundle's bar.
    expect(resolve(null)).toMatchObject({
      kind: "cell",
      ref: { cellKey: BUNDLE_BAR },
      via: "host-fallback",
    });
    // The same palette stored as `widget` (the fold) never wins: the bundle's.
    await h.client!.exec(
      `update widget_definitions set content_kind = 'widget' where type_key = '${PERSON_BAR}'`
    );
    const folded = await readRendererStatus(reader);
    expect(
      resolveObjectRenderer({
        subject,
        effective: {
          state: "ok",
          result: {
            "entity-detail": { kind: "cell", cellKey: PERSON_BAR, props: {} },
            sources: { "entity-detail": "workspace" },
          },
        },
        installed: (key) => folded.installed.find((c) => c.key === key),
        host: { localFallback: () => fallback },
      })
    ).toMatchObject({ ref: { cellKey: BUNDLE_BAR }, via: "host-fallback" });
  });
});

describe("installRendererBundle as a lab preview (UI loop D1)", () => {
  const preview = (def: unknown) =>
    installRendererBundle(def, {
      userId: "user-1",
      source: "lab-preview",
      version: "lab-preview-abc123",
      labPreview: true,
    });

  it("is refused on a pod that is not a lab, nothing written", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    const err = await preview(bundle()).catch((e) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_LAB_ONLY);
    expect((err as { code?: string }).code).toBe("FORBIDDEN");
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    expect(
      await count(`select count(*)::int as n from widget_definitions`)
    ).toBe(0);
    vi.unstubAllEnvs();
  });

  it("on a lab installs the bundle, marked lab-preview", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const out = await preview(bundle());
    expect(out.version).toBe("lab-preview-abc123");
    const row = await h.client!.query<{ source: string; version: string }>(
      `select source, version from renderer_bundles where slug = 'synap-renderers'`
    );
    expect(row.rows[0]).toEqual({
      source: "lab-preview",
      version: "lab-preview-abc123",
    });
    vi.unstubAllEnvs();
  });

  it("on a lab an agent may preview; an install that is not a preview still refuses it", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const refused = await runWithActingAgent("agent-1", () =>
      installRendererBundle(bundle(), {
        userId: "user-1",
        source: "synap",
        version: "1.0.0",
      })
    ).catch((e) => e);
    expect((refused as { code?: string }).code).toBe("FORBIDDEN");
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    const out = await runWithActingAgent("agent-1", () => preview(bundle()));
    expect(out.version).toBe("lab-preview-abc123");
    vi.unstubAllEnvs();
  });

  it("on a lab still refuses a source that does not match its sha256", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const def = bundle();
    def.hostModules.kit = {
      ...def.hostModules.kit,
      source: "export const Card = () => 1; export const Board = () => null;",
    };
    const err = await preview(def).catch((e) => e);
    expect(reasonOf(err)).toBe(RENDERER_BUNDLE_HASH_MISMATCH);
    expect(await count(`select count(*)::int as n from renderer_bundles`)).toBe(
      0
    );
    const cellDef = bundle();
    cellDef.cells[0] = {
      ...cellDef.cells[0]!,
      code: cellDef.cells[0]!.code + "\n// x",
    };
    const err2 = await preview(cellDef).catch((e) => e);
    expect(reasonOf(err2)).toBe(RENDERER_BUNDLE_HASH_MISMATCH);
    vi.unstubAllEnvs();
  });

  it("a later official install replaces the preview (the normal sync's path)", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    await preview(bundle());
    const out = await installRendererBundle(bundle(), {
      userId: "user-1",
      source: "synap",
      version: "1.0.0",
    });
    expect(out.previousVersion).toBe("lab-preview-abc123");
    const row = await h.client!.query<{ source: string; version: string }>(
      `select source, version from renderer_bundles where slug = 'synap-renderers'`
    );
    expect(row.rows[0]).toEqual({ source: "synap", version: "1.0.0" });
    vi.unstubAllEnvs();
  });
});
