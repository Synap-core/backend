/**
 * Install honours several ways to connect (design 26e884d9, founder-approved
 * 8 Dec 2026, slice M1; migration 0491).
 *
 * The review of M0 (backend#1715) found the installer wrote a tool row from
 * `t.credentialRef` only: a tool that declares `methods[]` installed with NO
 * credential, and the precheck and the cards said "nothing to connect". This
 * drives the REAL installer on PGlite tables generated from the Drizzle schema
 * and asserts the ROWS: one anchor (name, grant, verb catalog, no credential)
 * plus one row per method carrying its credential; a proposed install stores
 * the method rows and its approval writes them; a plain tool installs exactly
 * as before; the precheck reads the methods.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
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
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// Every module that reads `db` from the client module (the visibility
// predicates the links service composes) sees the PGlite instance.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  // The approval executor's status write: not what this suite checks.
  return {
    ...actual,
    db,
    getDb: async () => db,
    transitionProposal: vi.fn(async () => undefined),
  };
});
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  createPendingProposal: vi.fn(),
}));
vi.mock("../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn(async () => undefined),
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
vi.mock("./catalog-cache-query.js", () => ({
  queryCatalogCache: vi.fn(async () => []),
}));
vi.mock("../../routers/capability-containers.js", () => ({
  capabilityContainersRouter: {
    createCaller: () => ({
      create: vi.fn(async () => ({
        capability: { id: "33333333-3333-3333-3333-333333333333" },
      })),
      addPart: vi.fn(async () => ({ ok: true })),
    }),
  },
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
  invalidateSyncGenerationCache: vi.fn(),
}));
// PARTIAL: a door owes its fact for real (`event_outbox`); the after-commit
// delivery is not run.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(),
  dispatchOwed: async () => 0,
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
// The install precheck's live connection read: nothing connected, the broker
// answered (so "not connected" is a fact, never "unverified").
vi.mock("./capability-catalog.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConnState: vi.fn(async () => ({
    providerConn: new Map(),
    providerAvailable: null,
    vaultExists: new Set(),
    vaultMeta: new Map(),
    reauthConnIds: new Set(),
  })),
}));

import { createCapabilityFromDefinition } from "./create-from-definition.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerToolExecutors } from "../../routers/proposals/executors/tool.js";
import { setToolApproved } from "./set-tool-approved.js";
import { runWithActingAgent } from "@synap/database";
import {
  toolNotMethodRowWhere,
  toolNotRetiredWhere,
} from "../tools/visibility.js";
import { and as andWhere, asc } from "drizzle-orm";
import { tools as toolsSchema } from "@synap/database/schema";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk =
      c.primary && type === "uuid"
        ? " primary key default gen_random_uuid()"
        : c.primary
          ? " primary key"
          : "";
    const def =
      c.name === "approved"
        ? " default false"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "status" && type === "text"
            ? " default 'active'"
            : c.name === "metadata" || c.name === "config"
              ? " default '{}'::jsonb"
              : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = "22222222-2222-4222-8222-222222222222";

/**
 * The design's github shape, two ways: Synap's App through the broker
 * (preferred) and a personal token, kept in the vault per person. One verb
 * every way serves, one only the token serves.
 */
function githubDefinition() {
  return {
    key: "github-methods",
    name: "GitHub (ways to connect)",
    params: [{ name: "token", label: "Token", type: "text" }],
    vault: [
      {
        ref: "githubToken",
        name: "{{name}} GitHub token",
        value: "{{token}}",
        type: "api_key",
      },
    ],
    tools: [
      {
        name: "github",
        kind: "provider",
        description: "The GitHub API.",
        executor: "is-agent",
        config: { baseUrl: "https://api.github.com" },
        methods: [
          {
            key: "synap_app",
            label: "Synap's GitHub App",
            credentialRef: "nango://github",
            acts: "bot",
            gives: ["events"],
            config: { providerConfigKey: "github" },
          },
          {
            key: "token",
            label: "A personal access token",
            credentialRef: "githubToken",
            authBinding: "per_user",
            acts: "person",
            config: {
              auth: { in: "header", name: "Authorization", prefix: "Bearer " },
            },
          },
        ],
        preference: ["synap_app", "token"],
      },
    ],
    skills: [
      {
        name: "github_pr_checks",
        kind: "code",
        scope: "pod",
        description: "Reads a pull request's checks.",
        requires: ["github"],
        parameters: { pr: "string" },
        code: "return { ok: true };",
      },
      {
        name: "github_list_org_hooks",
        kind: "code",
        scope: "pod",
        description: "Lists an organization's webhooks.",
        requires: ["github"],
        methods: ["token"],
        parameters: { org: "string" },
        code: "return { ok: true };",
      },
    ],
    playbooks: [],
  };
}

/** A plain tool (one credentialRef): the shape every manifest had before. */
function plainDefinition() {
  return {
    key: "plain-key",
    name: "Plain key API",
    vault: [
      {
        ref: "apiKey",
        name: "{{name}} key",
        value: "{{key}}",
        type: "api_key",
      },
    ],
    params: [{ name: "key", label: "Key", type: "text" }],
    tools: [
      {
        name: "plain_api",
        kind: "api",
        credentialRef: "apiKey",
        executor: "is-agent",
        config: { baseUrl: "https://plain.test" },
      },
    ],
    skills: [
      {
        name: "plain_call",
        kind: "code",
        scope: "pod",
        requires: ["plain_api"],
        code: "return { ok: true };",
      },
    ],
    playbooks: [],
  };
}

const ctx = { userId: OWNER, workspaceId: null, authenticated: true } as never;
const install = (def: unknown, params: Record<string, unknown> = {}) =>
  createCapabilityFromDefinition(def as never, params, ctx);

type ToolRow = {
  id: string;
  name: string;
  credential_ref: string | null;
  auth_binding: string | null;
  method_of: string | null;
  auth_method: string | null;
  approved: boolean | null;
  config: Record<string, unknown>;
  capabilities: Array<{ id: string }> | null;
};
const toolRows = async () =>
  (
    await h.client!.query<ToolRow>(
      `select id, name, credential_ref, auth_binding, method_of, auth_method, approved, config, capabilities from tools order by name`
    )
  ).rows;
const tokenSecret = async () =>
  (
    await h.client!.query<{ id: string; auth_method: string | null }>(
      `select id, auth_method from secrets where name like '%GitHub token'`
    )
  ).rows;
const grantedToolIds = async () =>
  (
    await h.client!.query<{ grantable_id: string }>(
      `select grantable_id from vault_grants where grantable_type = 'tool'`
    )
  ).rows.map((r) => r.grantable_id);
const requiresEdges = async () =>
  (
    await h.client!.query<{ to_id: string }>(
      `select distinct to_id from links where from_type = 'skill' and link_type = 'requires' and to_type = 'tool'`
    )
  ).rows.map((r) => r.to_id);

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableConfig(v).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(v));
  }
  expect(seen.has("skills")).toBe(true);
  expect(seen.has("links")).toBe(true);
  // The unique edge `createLinks` upserts on (its ON CONFLICT target).
  await h.client!.exec(
    `create unique index links_edge_uq on links (from_type, from_id, to_type, to_id, link_type);`
  );
  // The pod owner exists (a pod READER, so pod-wide rows are visible to them).
  await h.client!.query(
    `insert into users (id, email, name) values ($1, 'owner@example.com', 'Owner')`,
    [OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from tools; delete from links; delete from secrets; delete from vault_grants; delete from capabilities;`
  );
  vi.mocked(checkPermissionOrPropose).mockImplementation((async () => ({
    granted: true,
  })) as never);
});

describe("a tool with several ways to connect installs as one anchor plus one row per method", () => {
  it("the anchor holds the name, grant and verbs; each method row holds its credential", async () => {
    await install(githubDefinition(), { token: "ghp_test" });

    const rows = await toolRows();
    expect(rows.map((r) => r.name)).toEqual([
      "github",
      "github:synap_app",
      "github:token",
    ]);
    const [anchor, app, token] = rows as [ToolRow, ToolRow, ToolRow];
    const [secret] = await tokenSecret();

    // The anchor: no credential of its own, the verb catalog, the one grant,
    // what the skills require.
    expect(anchor.credential_ref).toBeNull();
    expect(anchor.method_of).toBeNull();
    expect(anchor.auth_method).toBeNull();
    expect((anchor.capabilities ?? []).map((v) => v.id).sort()).toEqual([
      "github_list_org_hooks",
      "github_pr_checks",
    ]);
    expect(await grantedToolIds()).toEqual([anchor.id]);
    expect(await requiresEdges()).toEqual([anchor.id]);

    // Each method row: its credential (a vault[] ref remapped to the created
    // secret), its binding, its config laid over the tool's; born off.
    expect(app).toMatchObject({
      credential_ref: "nango://github",
      method_of: anchor.id,
      auth_method: "synap_app",
      auth_binding: "static",
      approved: false,
      config: {
        baseUrl: "https://api.github.com",
        providerConfigKey: "github",
      },
    });
    expect(token).toMatchObject({
      credential_ref: `vault://${secret!.id}`,
      method_of: anchor.id,
      auth_method: "token",
      auth_binding: "per_user",
      approved: false,
      config: {
        baseUrl: "https://api.github.com",
        auth: { in: "header", name: "Authorization", prefix: "Bearer " },
      },
    });
    // The secret the token method names says which way it serves.
    expect(secret!.auth_method).toBe("token");
  });

  it("a re-apply converges on the same rows (no second anchor, method row or grant)", async () => {
    await install(githubDefinition(), { token: "ghp_test" });
    const before = await toolRows();

    await install(githubDefinition());

    const after = await toolRows();
    expect(after.map((r) => [r.id, r.name, r.method_of])).toEqual(
      before.map((r) => [r.id, r.name, r.method_of])
    );
    expect(await grantedToolIds()).toEqual([before[0]!.id]);
  });

  it("a proposed install stores the method rows, and its approval writes them under the anchor", async () => {
    let toolProposal: Record<string, unknown> | null = null;
    vi.mocked(checkPermissionOrPropose).mockImplementation((async (args: {
      subjectType: string;
      data?: Record<string, unknown>;
    }) => {
      if (args.subjectType !== "tool") return { granted: true };
      toolProposal = args.data ?? null;
      return { proposalId: "55555555-5555-4555-8555-555555555555" };
    }) as never);

    const result = await install(githubDefinition(), { token: "ghp_test" });

    expect(result.created.tools).toMatchObject([
      { name: "github", status: "proposed", toolId: null },
    ]);
    expect(await toolRows()).toEqual([]);
    const [secret] = await tokenSecret();
    const stored = toolProposal as { methods?: unknown } | null;
    expect(stored?.methods).toMatchObject([
      { key: "synap_app", credentialRef: "nango://github", rank: 0 },
      {
        key: "token",
        credentialRef: `vault://${secret!.id}`,
        authBinding: "per_user",
        rank: 1,
      },
    ]);
    expect(stored).not.toHaveProperty("credentialRef", expect.any(String));

    registerToolExecutors();
    const executor = proposalExecRegistry.resolve("tool/create");
    expect(executor).toBeDefined();
    await executor!.execute({
      proposal: {
        id: "55555555-5555-4555-8555-555555555555",
        workspaceId: null,
        agentUserId: null,
        subjectUserId: OWNER,
        data: { data: stored },
      },
      userId: OWNER,
      input: { proposalId: "55555555-5555-4555-8555-555555555555" },
      deps: {
        reportProposalOutcome: vi.fn(),
        emitProposalReviewed: vi.fn(),
      },
    } as never);

    const rows = await toolRows();
    expect(rows.map((r) => [r.name, r.auth_method])).toEqual([
      ["github", null],
      ["github:synap_app", "synap_app"],
      ["github:token", "token"],
    ]);
    expect(rows[1]!.method_of).toBe(rows[0]!.id);
    expect(rows[2]!.method_of).toBe(rows[0]!.id);
    expect(rows[2]!.credential_ref).toBe(`vault://${secret!.id}`);
  });

  it("a plain credentialRef tool installs exactly as before: one row, its own credential", async () => {
    await install(plainDefinition(), { key: "k-1" });

    const rows = await toolRows();
    expect(rows).toHaveLength(1);
    const secretId = (
      await h.client!.query<{ id: string; auth_method: string | null }>(
        `select id, auth_method from secrets`
      )
    ).rows;
    expect(rows[0]).toMatchObject({
      name: "plain_api",
      credential_ref: `vault://${secretId[0]!.id}`,
      method_of: null,
      auth_method: null,
    });
    expect(secretId[0]!.auth_method).toBeNull();
    expect(await grantedToolIds()).toEqual([rows[0]!.id]);
  });
});

describe("the install precheck reads every way to connect", () => {
  // Founder dogfood of B1 (10 Dec 2026): installing `github` from the
  // marketplace answered 412 no_connection, but Synap's GitHub App is
  // installed on GitHub THROUGH the connect, from the installed capability's
  // page. A tool that declares its ways installs first; a call before any way
  // is connected is refused by the dispatcher's way pick (M2), naming the ways.
  it("only OAuth ways, none connected: installs (install, then connect), the anchor and every way", async () => {
    const def = githubDefinition();
    def.vault = [];
    def.params = [];
    def.tools[0]!.methods = [
      def.tools[0]!.methods[0]!,
      {
        key: "app_user",
        label: "The App, as you",
        credentialRef: "nango://github-app-oauth",
        acts: "person",
      } as never,
    ];
    def.tools[0]!.preference = ["synap_app", "app_user"];
    def.skills[1]!.methods = ["app_user"];

    await install(def);
    expect((await toolRows()).map((r) => r.name).sort()).toEqual([
      "github",
      "github:app_user",
      "github:synap_app",
    ]);
  });

  it("a key way beside the OAuth one: installs without the provider (the params carry the key)", async () => {
    await install(githubDefinition(), { token: "ghp_test" });
    expect(await toolRows()).toHaveLength(3);
  });
});

/**
 * Review of backend#1720 (must-fix): a method row (`<tool>:<key>`) showed in
 * every read that enumerates tools (pod admin's Tools page, the capability
 * registry) as its own disabled tool, and turning one on made a credentialed
 * callable tool outside its anchor's governance. The enumerating reads AND in
 * `toolNotMethodRowWhere()` (source tripwire: `tools/visibility.test.ts`); here
 * the predicate runs on the rows a real install writes, and the one enable
 * door (`setToolApproved`, behind tools.setApproved, enableMany and the Hub
 * approve) refuses a method row.
 */
describe("a way to connect is never a tool of its own", () => {
  it("the enumerating reads' floor keeps the anchor and drops every method row", async () => {
    await install(githubDefinition(), { token: "ghp_test" });
    expect((await toolRows()).map((r) => r.name)).toEqual([
      "github",
      "github:synap_app",
      "github:token",
    ]);

    const db = h.db as {
      select: (f: unknown) => {
        from: (t: unknown) => {
          where: (w: unknown) => {
            orderBy: (o: unknown) => Promise<Array<{ name: string }>>;
          };
        };
      };
    };
    const listed = await db
      .select({ name: toolsSchema.name })
      .from(toolsSchema)
      .where(andWhere(toolNotRetiredWhere(), toolNotMethodRowWhere()))
      .orderBy(asc(toolsSchema.name));
    expect(listed.map((r) => r.name)).toEqual(["github"]);
  });

  it("a method row cannot be turned on by itself", async () => {
    await install(githubDefinition(), { token: "ghp_test" });
    const methodRows = (await toolRows()).filter((r) => r.method_of !== null);
    expect(methodRows).toHaveLength(2);

    for (const row of methodRows) {
      await expect(
        setToolApproved({ userId: OWNER, toolId: row.id, approved: true })
      ).rejects.toThrow(/is a way to connect of another tool/);
    }
    expect(
      (await toolRows())
        .filter((r) => r.method_of !== null)
        .map((r) => r.approved)
    ).toEqual([false, false]);
  });
});

/**
 * Finding f7f51e2e (16 Dec 2026): the founder approved the nango-google update
 * whose version is the first where its tool declares `methods[]`. The update
 * re-applies through this installer: the old plain tool (its credential
 * `nango://google`, turned ON) has a credential, so it is not the anchor; a
 * NEW anchor was created, born off, and the old row was adopted as a way to
 * connect. Every verb then refused "Connected, but its actions are off". The
 * approval belongs to the credential's tool: the anchor carries it.
 */
describe("an update that moves a plain tool to ways to connect keeps it on", () => {
  /** The earlier version's plain tool, already holding the App's credential. */
  const seedPlainTool = async (approved: boolean) =>
    (
      await h.client!.query<{ id: string }>(
        `insert into tools (workspace_id, created_by, name, kind, credential_ref, executor, approved, input_schema)
         values (null, $1, 'GitHub', 'provider', 'nango://github', 'is-agent', $2, '{}'::jsonb) returning id`,
        [OWNER, approved]
      )
    ).rows[0]!.id;

  it("a plain tool that was on: the new anchor is on, the old row is its way", async () => {
    const oldId = await seedPlainTool(true);

    await install(githubDefinition(), { token: "ghp_test" });

    const rows = await toolRows();
    const anchor = rows.find((r) => r.name === "github")!;
    expect(anchor.method_of).toBeNull();
    expect(anchor.id).not.toBe(oldId);
    // The way the old row became: adopted under the anchor, by its credential.
    expect(rows.find((r) => r.id === oldId)).toMatchObject({
      name: "github:synap_app",
      method_of: anchor.id,
      auth_method: "synap_app",
    });
    expect(anchor.approved).toBe(true);
    // The way that is new stays off (only the anchor is governed).
    expect(rows.find((r) => r.name === "github:token")!.approved).toBe(false);
  });

  it("a plain tool that was off: the anchor stays off (nothing is turned on)", async () => {
    await seedPlainTool(false);

    await install(githubDefinition(), { token: "ghp_test" });

    expect((await toolRows()).find((r) => r.name === "github")!.approved).toBe(
      false
    );
  });

  it("a re-apply onto an existing anchor that adopts a plain tool that was on carries it too", async () => {
    // The anchor exists already (installed with no App way yet).
    const first = githubDefinition();
    first.tools[0]!.methods = [first.tools[0]!.methods[1]!];
    first.tools[0]!.preference = ["token"];
    await install(first, { token: "ghp_test" });
    const anchorId = (await toolRows()).find((r) => r.name === "github")!.id;
    const oldId = await seedPlainTool(true);

    await install(githubDefinition());

    const rows = await toolRows();
    expect(rows.find((r) => r.id === oldId)!.method_of).toBe(anchorId);
    expect(rows.find((r) => r.id === anchorId)!.approved).toBe(true);
  });

  it("an acting agent's apply carries nothing: the anchor stays off", async () => {
    await seedPlainTool(true);

    await runWithActingAgent("99999999-9999-4999-8999-999999999999", () =>
      install(githubDefinition(), { token: "ghp_test" })
    );

    expect((await toolRows()).find((r) => r.name === "github")!.approved).toBe(
      false
    );
  });
});
