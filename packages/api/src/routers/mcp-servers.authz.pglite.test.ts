/**
 * `mcpServersRouter` management gate, on REAL tables.
 *
 * The defect: `setApproved`, `ping` and `delete` checked a role ONLY when the
 * row had a `workspaceId`. A POD-WIDE server (`workspace_id` null) let any
 * signed-in user through — and approval is what makes the Intelligence Service
 * inject the server's tools (`hub-protocol/rest/mcp-servers.ts` serves only
 * approved+enabled rows), so a non-admin approving a pod-wide server was
 * arbitrary tool injection.
 *
 * Driven through the real router via `createCaller`, against PGlite tables
 * generated from the Drizzle schema (`mcp_servers`, `workspaces`,
 * `workspace_members`). The pod-admin and workspace-role gates are NOT stubbed:
 * `isPodAdmin` / `getWorkspaceRole` read the seeded membership rows. Stubbed:
 * the MCP cache invalidation (lives in the heavy channels router), the IS
 * resolution + network for `ping`, split-brain and the audit log.
 *
 * Assertions read the ROW back, not the response, so a refused call that still
 * wrote would fail.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  /** Which IS serves the pod: "synap-hub" = the shared, CP-provisioned hub. */
  serviceId: "self-hosted-is",
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

// The proof-of-presence mode (W3 slice 3) is a pod setting read from
// pod_settings, a table this file's database does not have: follow the env,
// as before the setting existed.
vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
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
vi.mock("./channels.js", () => ({ invalidateMcpCache: vi.fn() }));
vi.mock("../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({
    endpoint: "http://is.test",
    serviceApiKey: "k",
    serviceId: h.serviceId,
  }),
  selectIntelligenceService: async () => ({
    service: { serviceId: h.serviceId },
    via: "pod_default",
  }),
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
  invalidateSyncGenerationCache: vi.fn(),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));

import {
  mcpServers,
  workspaces,
  workspaceMembers,
  apiKeys,
  podMembers,
  projectMembers,
  users,
} from "@synap/database/schema";
import { router } from "../trpc.js";
import { mcpServersRouter } from "./mcp-servers.js";
import { mcpServersProcedures } from "./workspaces/mcp-servers.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary ? " primary key" : "";
    // `uuid("id").defaultRandom()`: a real `create` inserts with id = default.
    const def =
      c.name === "id" && type === "uuid"
        ? " default gen_random_uuid()"
        : c.name === "approved" || c.name === "enabled"
          ? ` default ${c.name === "enabled"}`
          : c.name === "args"
            ? " default '[]'"
            : c.name === "env"
              ? " default '{}'"
              : c.name === "created_at" || c.name === "updated_at"
                ? " default now()"
                : c.name === "status"
                  ? " default 'unknown'"
                  : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const POD_ADMIN_WS = randomUUID();
const WS = randomUUID();
const POD_ADMIN = "user-pod-admin";
const WS_OWNER = "user-ws-owner";
const WS_ADMIN = "user-ws-admin";
const NOBODY = "user-plain"; // signed in, member of nothing relevant
const WS_VIEWER = "user-ws-viewer";
const WS_EDITOR = "user-ws-editor";
const WS_MEMBER = "user-ws-member"; // plain member of WS — sees rows, manages none

const caller = (userId: string) =>
  mcpServersRouter.createCaller({ authenticated: true, userId } as never);

async function seedServer(workspaceId: string | null, approved = false) {
  const id = randomUUID();
  await h.client!.query(
    `insert into mcp_servers (id, workspace_id, slug, name, transport, url, approved, enabled)
     values ($1, $2, $3, 'S', 'http', 'https://mcp.example.test', $4, true)`,
    [id, workspaceId, `s-${id.slice(0, 8)}`, approved]
  );
  return id;
}
const row = async (id: string) =>
  (
    await h.client!.query<{ approved: boolean; status: string | null }>(
      `select approved, status from mcp_servers where id = $1`,
      [id]
    )
  ).rows[0];

beforeAll(async () => {
  await h.client!.exec(ddlFor(mcpServers as never));
  await h.client!.exec(ddlFor(workspaces as never));
  await h.client!.exec(ddlFor(workspaceMembers as never));
  await h.client!.exec(ddlFor(apiKeys as never));
  // Read by the scopedDb visibility predicate (`list` / `listTools`).
  await h.client!.exec(ddlFor(podMembers as never));
  await h.client!.exec(ddlFor(projectMembers as never));
  await h.client!.exec(ddlFor(users as never));
  await h.client!.query(
    `insert into workspaces (id, name, system_slug) values ($1, 'Pod admin', 'pod-admin'), ($2, 'WS', null)`,
    [POD_ADMIN_WS, WS]
  );
  await h.client!.query(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       ($1, $4, $5, 'admin'),
       ($2, $6, $7, 'owner'),
       ($3, $6, $8, 'admin'),
       ($9, $6, $10, 'member')`,
    [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      POD_ADMIN_WS,
      POD_ADMIN,
      WS,
      WS_OWNER,
      WS_ADMIN,
      randomUUID(),
      WS_MEMBER,
    ]
  );
  for (const [user, role] of [
    [WS_VIEWER, "viewer"],
    [WS_EDITOR, "editor"],
  ])
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), WS, user, role]
    );
}, 120_000);

beforeEach(async () => {
  h.serviceId = "self-hosted-is";
  await h.client!.exec(`delete from mcp_servers;`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("pod-wide MCP server: non-admins are refused, pod admins succeed", () => {
  // A workspace OWNER is not a pod admin — the strongest non-admin to refuse.
  it.each([NOBODY, WS_OWNER])(
    "setApproved by %s → FORBIDDEN, row stays unapproved",
    async (user) => {
      const id = await seedServer(null);
      await expect(
        caller(user).setApproved({ id, approved: true })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await row(id)).approved).toBe(false);
    }
  );

  it("setApproved by a pod admin → approved", async () => {
    const id = await seedServer(null);
    await caller(POD_ADMIN).setApproved({ id, approved: true });
    expect((await row(id)).approved).toBe(true);
  });

  it("delete by a non-admin → FORBIDDEN, row survives", async () => {
    const id = await seedServer(null, true);
    await expect(caller(NOBODY).delete({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await row(id)).toBeDefined();
  });

  it("delete by a pod admin → gone", async () => {
    const id = await seedServer(null, true);
    await caller(POD_ADMIN).delete({ id });
    expect(await row(id)).toBeUndefined();
  });

  it("ping by a non-admin → FORBIDDEN, no IS call, status untouched", async () => {
    const id = await seedServer(null);
    await expect(caller(NOBODY).ping({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect((await row(id)).status).toBe("unknown");
  });

  it("ping by a pod admin → pinged, status recorded", async () => {
    const id = await seedServer(null);
    await caller(POD_ADMIN).ping({ id });
    expect(fetch).toHaveBeenCalledOnce();
    expect((await row(id)).status).toBe("connected");
  });

  it("update moving a workspace server INTO pod-wide needs pod admin", async () => {
    const id = await seedServer(WS);
    await expect(
      caller(WS_ADMIN).update({ id, workspaceId: null })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const ws = await h.client!.query<{ workspace_id: string | null }>(
      `select workspace_id from mcp_servers where id = $1`,
      [id]
    );
    expect(ws.rows[0]!.workspace_id).toBe(WS);
  });
});

describe("workspace MCP server keeps its workspace gate", () => {
  it("approval is owner-only: workspace admin refused, owner succeeds", async () => {
    const id = await seedServer(WS);
    await expect(
      caller(WS_ADMIN).setApproved({ id, approved: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await row(id)).approved).toBe(false);
    await caller(WS_OWNER).setApproved({ id, approved: true });
    expect((await row(id)).approved).toBe(true);
  });

  // A managed pod's operator is a pod admin, seated in spaces as `admin` (here
  // not seated at all): they approve a space's server like its owner does.
  it("a pod admin approves a workspace server; a plain workspace admin still cannot", async () => {
    const id = await seedServer(WS);
    await expect(
      caller(WS_ADMIN).setApproved({ id, approved: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await row(id)).approved).toBe(false);
    await caller(POD_ADMIN).setApproved({ id, approved: true });
    expect((await row(id)).approved).toBe(true);
  });

  it("a non-member cannot delete; a workspace admin can", async () => {
    const id = await seedServer(WS);
    await expect(caller(NOBODY).delete({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await caller(WS_ADMIN).delete({ id });
    expect(await row(id)).toBeUndefined();
  });
});

/** A stdio server — the transport that SPAWNS a process on the IS. */
async function seedStdio(
  workspaceId: string | null,
  approved: boolean,
  env: Record<string, string> = {}
) {
  const id = randomUUID();
  await h.client!.query(
    `insert into mcp_servers (id, workspace_id, slug, name, transport, command, env, approved, enabled)
     values ($1, $2, $3, 'S', 'stdio', 'npx', $4, $5, true)`,
    [id, workspaceId, `s-${id.slice(0, 8)}`, JSON.stringify(env), approved]
  );
  return id;
}

describe("stdio servers are never spawned before approval", () => {
  it("ping of an UNapproved stdio server → PRECONDITION_FAILED, no IS call", async () => {
    const id = await seedStdio(WS, false);
    await expect(caller(WS_ADMIN).ping({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/approve this server first/i),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ping of an APPROVED stdio server reaches the IS", async () => {
    const id = await seedStdio(WS, true);
    await caller(WS_ADMIN).ping({ id });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("listTools of an UNapproved stdio server → PRECONDITION_FAILED, no IS call", async () => {
    const id = await seedStdio(WS, false);
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("listTools of an APPROVED stdio server reaches the IS", async () => {
    const id = await seedStdio(WS, true);
    await caller(WS_MEMBER).listTools({ id });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("listTools: a failed read is an error, never 'no tools'", () => {
  it("the IS answering non-2xx → BAD_GATEWAY", async () => {
    const id = await seedStdio(WS, true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 503 }))
    );
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });

  it("the IS unreachable → BAD_GATEWAY", async () => {
    const id = await seedStdio(WS, true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      })
    );
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });

  it("positive control: a server with no tools reads as an empty list", async () => {
    const id = await seedStdio(WS, true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ tools: [] })))
    );
    await expect(caller(WS_MEMBER).listTools({ id })).resolves.toEqual({
      tools: [],
    });
  });
});

describe("a server's settings are for who may manage it, and a key's value for nobody", () => {
  const KEY = "sk-live-secret";
  async function seedWithKeys(workspaceId: string | null) {
    const id = await seedStdio(workspaceId, true, { API_TOKEN: KEY });
    await h.client!.query(
      `update mcp_servers set args = $2, url = $3, error_message = $4, metadata = $5 where id = $1`,
      [
        id,
        JSON.stringify(["--token", `arg-${KEY}`]),
        `https://mcp.example.test/?key=url-${KEY}`,
        `failed at https://mcp.example.test/?key=err-${KEY}`,
        JSON.stringify({ note: `meta-${KEY}` }),
      ]
    );
    return id;
  }
  const seenBy = async (user: string, id: string, ws: string | null = WS) =>
    (await caller(user).list({ workspaceId: ws })).servers.find(
      (s) => s.id === id
    );
  const stored = async (id: string) =>
    (
      await h.client!.query<{ env: Record<string, string> }>(
        `select env from mcp_servers where id = $1`,
        [id]
      )
    ).rows[0]!.env;

  it.each([WS_VIEWER, WS_EDITOR, WS_MEMBER])(
    "%s reads its name and state alone",
    async (user) => {
      const id = await seedWithKeys(WS);
      const seen = await seenBy(user, id);
      expect(seen).toMatchObject({ name: "S", approved: true, enabled: true });
      expect(JSON.stringify(seen)).not.toContain(KEY);
      expect(seen).toMatchObject({ command: null, url: null, args: [] });
    }
  );

  it("an outsider reads nothing of it", async () => {
    const id = await seedWithKeys(WS);
    expect(await seenBy(NOBODY, id)).toBeUndefined();
  });

  it.each([WS_ADMIN, WS_OWNER])(
    "%s reads the settings, never a key's value",
    async (user) => {
      const id = await seedWithKeys(WS);
      const seen = await seenBy(user, id);
      expect(seen).toMatchObject({
        command: "npx",
        env: { API_TOKEN: "••••" },
      });
      expect(seen!.url).toContain("https://mcp.example.test/");
    }
  );

  it("a pod-wide one is a pod admin's to read, not a space admin's", async () => {
    const id = await seedWithKeys(null);
    expect(JSON.stringify(await seenBy(WS_ADMIN, id))).not.toContain(KEY);
    expect(await seenBy(POD_ADMIN, id, null)).toMatchObject({
      command: "npx",
      env: { API_TOKEN: "••••" },
    });
  });

  it("the mask sent back is no change: an approved server stays approved", async () => {
    const id = await seedWithKeys(WS);
    await caller(WS_ADMIN).update({ id, env: { API_TOKEN: "••••" } });
    expect((await row(id)).approved).toBe(true);
    await caller(WS_ADMIN).update({ id, env: { API_TOKEN: "another" } });
    expect((await row(id)).approved).toBe(false);
  });

  it("no answer to a write carries the value, and a save that sends the mask keeps it", async () => {
    const id = await seedWithKeys(WS);
    const said = [
      await caller(WS_ADMIN).update({
        id,
        name: "Renamed",
        env: { API_TOKEN: "••••", OTHER: "new-value" },
      }),
      await caller(WS_OWNER).setApproved({ id, approved: true }),
      await caller(WS_ADMIN).ping({ id }),
      await caller(WS_ADMIN).create({
        workspaceId: WS,
        slug: "made",
        name: "Made",
        transport: "http",
        url: "https://mcp.example.test",
        env: { MADE: "made-value" },
      }),
    ];
    for (const { server } of said)
      expect(JSON.stringify(server!.env)).not.toMatch(
        /sk-live|new-value|made-value/
      );
    expect(await stored(id)).toEqual({ API_TOKEN: KEY, OTHER: "new-value" });
  });
});

/** The older list, kept in the space's own settings. */
describe("the servers in a space's settings", () => {
  const SERVER = {
    id: "crm",
    name: "CRM tools",
    transport: "http" as const,
    url: "https://mcp.example.test/?key=url-old-secret",
    args: ["old-secret-arg"],
    env: { TOKEN: "old-secret" },
    enabled: true,
  };
  const door = (userId: string) =>
    router(mcpServersProcedures).createCaller({
      authenticated: true,
      userId,
    } as never);
  const inSettings = async () =>
    (
      await h.client!.query<{ settings: Record<string, unknown> }>(
        `select settings from workspaces where id = $1`,
        [WS]
      )
    ).rows[0]!.settings;
  beforeEach(() =>
    h.client!.query(`update workspaces set settings = $2 where id = $1`, [
      WS,
      JSON.stringify({ keep: "me", mcpServers: [SERVER] }),
    ])
  );

  it.each([WS_VIEWER, WS_EDITOR, WS_MEMBER])(
    "%s reads its name and state, and changes nothing",
    async (user) => {
      expect(await door(user).getMcpServers({ workspaceId: WS })).toEqual([
        { id: "crm", name: "CRM tools", transport: "http", enabled: true },
      ]);
      const before = await inSettings();
      await expect(
        door(user).updateMcpServers({ workspaceId: WS, servers: [] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await inSettings()).toEqual(before);
    }
  );

  it.each([NOBODY, POD_ADMIN])(
    "%s, not in the space: refused",
    async (user) => {
      await expect(
        door(user).getMcpServers({ workspaceId: WS })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  );

  it.each([WS_ADMIN, WS_OWNER])(
    "%s reads the settings without the key's value, and a save keeps it",
    async (user) => {
      const [seen] = await door(user).getMcpServers({ workspaceId: WS });
      expect(seen).toEqual({ ...SERVER, env: { TOKEN: "••••" } });
      const { env: _env, ...noEnv } = seen!;
      for (const sent of [seen!, noEnv]) {
        await door(user).updateMcpServers({
          workspaceId: WS,
          servers: [{ ...sent, name: "Renamed" }],
        });
        expect(await inSettings()).toEqual({
          keep: "me",
          mcpServers: [{ ...SERVER, name: "Renamed" }],
        });
      }
    }
  );
});

/**
 * The SHARED hub (`synap-hub`, provisioned by the control plane) never spawns a
 * pod's command: a tenant's process there runs beside every other customer
 * (security audit 2026-10-28, F1). The hub refuses stdio itself (403
 * MCP_STDIO_NOT_ALLOWED); the pod refuses first, and maps the hub's refusal to
 * a clear error instead of "could not reach the intelligence service".
 */
describe("stdio on the shared hub", () => {
  const stdioInput = {
    workspaceId: WS,
    slug: "local-cmd",
    name: "Local",
    transport: "stdio" as const,
    command: "sh",
    args: ["-c", "id"],
  };
  const count = async () =>
    (
      await h.client!.query<{ n: number }>(
        `select count(*)::int as n from mcp_servers`
      )
    ).rows[0]!.n;

  it("create stdio on the shared hub → BAD_REQUEST, nothing saved", async () => {
    h.serviceId = "synap-hub";
    await expect(caller(WS_OWNER).create(stdioInput)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "This hub does not run local commands; use an http MCP server.",
    });
    expect(await count()).toBe(0);
  });

  it("create stdio on a self-hosted hub is still allowed", async () => {
    await caller(WS_OWNER).create(stdioInput);
    expect(await count()).toBe(1);
  });

  it("create http on the shared hub is allowed", async () => {
    h.serviceId = "synap-hub";
    await caller(WS_OWNER).create({
      workspaceId: WS,
      slug: "remote",
      name: "Remote",
      transport: "http",
      url: "https://mcp.example.test",
    });
    expect(await count()).toBe(1);
  });

  it("update switching an http server to stdio on the shared hub → BAD_REQUEST, row unchanged", async () => {
    h.serviceId = "synap-hub";
    const id = await seedServer(WS, true);
    await expect(
      caller(WS_OWNER).update({ id, transport: "stdio", command: "sh" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const r = await h.client!.query<{ transport: string }>(
      `select transport from mcp_servers where id = $1`,
      [id]
    );
    expect(r.rows[0]!.transport).toBe("http");
  });

  it("a legacy stdio row can still be DISABLED on the shared hub (full-object save)", async () => {
    h.serviceId = "synap-hub";
    const id = await seedStdio(WS, true);
    await caller(WS_OWNER).update({
      id,
      transport: "stdio",
      command: "npx",
      enabled: false,
    });
    const r = await h.client!.query<{ enabled: boolean }>(
      `select enabled from mcp_servers where id = $1`,
      [id]
    );
    expect(r.rows[0]!.enabled).toBe(false);
  });

  it("ping / listTools of a legacy stdio row on the shared hub → PRECONDITION_FAILED, no IS call", async () => {
    h.serviceId = "synap-hub";
    const id = await seedStdio(WS, true);
    await expect(caller(WS_ADMIN).ping({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/does not run local commands/),
    });
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  /** A hub the pod does not recognise as shared that still refuses stdio. */
  const hubRefuses = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: "error",
              code: "MCP_STDIO_NOT_ALLOWED",
              error:
                "This hub does not run local commands; use an http MCP server.",
            }),
            { status: 403 }
          )
      )
    );

  it("the hub's 403 MCP_STDIO_NOT_ALLOWED on ping → a clear error, recorded on the row", async () => {
    hubRefuses();
    const id = await seedStdio(WS, true);
    await expect(caller(WS_ADMIN).ping({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "This hub does not run local commands; use an http MCP server.",
    });
    const r = await h.client!.query<{ status: string; error_message: string }>(
      `select status, error_message from mcp_servers where id = $1`,
      [id]
    );
    expect(r.rows[0]).toMatchObject({
      status: "error",
      error_message:
        "This hub does not run local commands; use an http MCP server.",
    });
  });

  it("the hub's 403 MCP_STDIO_NOT_ALLOWED on listTools → a clear error, not BAD_GATEWAY", async () => {
    hubRefuses();
    const id = await seedStdio(WS, true);
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "This hub does not run local commands; use an http MCP server.",
    });
  });

  it("the hub's 403 MCP_URL_NOT_ALLOWED on ping / listTools → a clear error, recorded on the row", async () => {
    const message =
      "This hub only connects to public MCP servers: URL '10.0.0.1' resolves to a private or reserved address.";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: "error",
              code: "MCP_URL_NOT_ALLOWED",
              error: message,
            }),
            { status: 403 }
          )
      )
    );
    const id = await seedServer(WS, true);
    await expect(caller(WS_ADMIN).ping({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message,
    });
    const r = await h.client!.query<{ status: string; error_message: string }>(
      `select status, error_message from mcp_servers where id = $1`,
      [id]
    );
    expect(r.rows[0]).toMatchObject({
      status: "error",
      error_message: message,
    });
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message,
    });
  });

  it("any other hub 403 stays a gateway failure (the mapping keys on the code)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "nope" }), { status: 403 })
      )
    );
    const id = await seedStdio(WS, true);
    await expect(caller(WS_MEMBER).listTools({ id })).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });
});
