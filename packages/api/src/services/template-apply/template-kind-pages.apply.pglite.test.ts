/**
 * A template's pages for its kinds, through the real `applyTemplate` (the call
 * in `index.ts` is what is seen here; the rule itself is
 * `template-kind-pages.pglite.test.ts`): a small template ships two page cells
 * and declares one for its kind; the space is built, updated, and the person
 * picks another page. Stubbed as `existing-kinds-kept.pglite.test.ts`: the
 * catalog read, the dependency lookup, the data-change ledger, the job queue.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // PGlite is one connection: the lock door has nothing to pin.
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
  // The data-change ledger is read through postgres-js itself, which PGlite is
  // not: an unreadable ledger holds the version, whatever else happened.
  pendingTemplateDataChanges: async () => [],
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("../package-dependency-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { setProfileRenderer } from "../profiles/set-profile-renderer.js";
import { applyTemplate } from "./index.js";

const OWNER = randomUUID();
const SLUG = "music";
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const cell = (key: string) => ({
  key,
  name: key,
  // Names the read the page needs: install keeps the ops its code names.
  code: 'export default () => { window.synap.query("relations.members", { id: "x" }); return null; };',
  contentKind: "entity-detail",
  presentation: "page",
});
const body = (version: string, page: "page-a" | "page-b") => ({
  workspaceName: "Space music",
  _meta: { slug: SLUG, version },
  profiles: [{ slug: "playlist", displayName: "Playlist" }],
  cells: [cell("page-a"), cell("page-b")],
  layoutConfig: {
    kindPages: [{ kind: "playlist", cell: `cell:${SLUG}:${page}` }],
  },
});
const install = (version: string, page: "page-a" | "page-b") =>
  applyTemplate({
    definition: body(version, page) as never,
    actor: { userId: OWNER },
    source: "test",
    identity: {
      packageSlug: SLUG,
      packageVersion: version,
      proposalId: SLUG,
      workspaceName: "Space music",
    },
  });
const space = async () =>
  (
    await q<{ id: string }>(
      `select id from workspaces where package_slug = $1`,
      [SLUG]
    )
  )[0]!.id;
const pageOf = async (ws: string) =>
  (
    await q<{ k: string }>(
      `select ref->>'cellKey' as k from renderer_bindings
        where scope_kind = 'workspace' and workspace_id = $1
          and subject_kind = 'playlist' and content_kind = 'entity-detail'
          and revoked_at is null`,
      [ws]
    )
  )[0]?.k;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The real table's key: the cell upsert conflicts on it.
  await h.client!.exec(
    `create unique index if not exists widget_definitions_key on widget_definitions (type_key, workspace_id)`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);

describe("a template's page for its kind, through applyTemplate", () => {
  it("is set on install, replaced on update, and kept once the person picks another", async () => {
    const first = await install("v-1", "page-a");
    const ws = await space();
    // What a red run needs to read: what was installed and what the apply said.
    const seen = async () =>
      JSON.stringify({
        cells: await q(`select type_key from widget_definitions`),
        bindings: await q(`select subject_kind, ref from renderer_bindings`),
        result: first,
      }).slice(0, 3000);
    expect(await pageOf(ws), await seen()).toBe("cell:music:page-a");

    await install("v-2", "page-b");
    expect(await pageOf(ws)).toBe("cell:music:page-b");

    await setProfileRenderer({
      userId: OWNER,
      workspaceId: ws,
      profileSlug: "playlist",
      slot: "detail",
      ref: { kind: "cell", cellKey: "cell:elsewhere:theirs", props: {} },
      scope: "workspace",
    });
    await install("v-3", "page-a");
    expect(await pageOf(ws)).toBe("cell:elsewhere:theirs");
  });

  // Follows the test above: the space it built.
  it("the page cell keeps presentation page and the read relations.members its code names", async () => {
    const ws = await space();
    const [row] = await q<{
      default_config: { presentation?: string } | null;
      reads: Array<{ op: string }> | null;
    }>(
      `select default_config, reads from widget_definitions
        where workspace_id = $1 and type_key = 'cell:music:page-a'`,
      [ws]
    );
    expect(row?.default_config?.presentation).toBe("page");
    expect(row?.reads?.map((r) => r.op)).toContain("relations.members");
  });
});

// control: re-selected so the run reads it
