/**
 * `GET /agent-templates` and `GET /agent-templates/:slug` through the REAL hub
 * auth door (its W1 grant fence), the REAL route and the REAL read
 * (`loadServedAgentTemplates`), compiled and run as SQL on PGlite. Stubbed:
 * the key lookup (the rows it returns are the shapes `machine-connect.ts`
 * mints for a computer and a person's own key), the guest check.
 *
 * Rows rule out: the fence refusing the computer's own (scoped) key; the
 * door opening to an agent's key that holds the same grant; the list
 * dropping a field a computer runs with (run, mcp, accepts); `tried` read
 * from the catalog column alone (a run that proved this wake and run on this
 * pod counts, a mark of an older run does not); a source-qualified slug that
 * cannot be read alone.
 *
 * Cannot see: production Postgres, the CLI reading the door (round 2).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import { templateRunHash } from "@synap-core/types/agent-template";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  keys: new Map<string, Record<string, unknown>>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: async (bearer: string) => {
      const record = h.keys.get(bearer.replace(/^synap_/, ""));
      return record ? { status: "valid", record } : { status: "not_found" };
    },
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerAgentTemplatesRoutes } from "./agent-templates.js";
import type { HubHono, HubVariables } from "./_shared.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "is_active"
          ? " default true"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const PERSON = randomUUID();
const COMPUTER = randomUUID(); // agent_type machine
const AGENT = randomUUID(); // an agent of the same person, not a computer
const SCOPES = ["hub-protocol.read", "hub-protocol.write"];
const KEYS = {
  computer: { id: randomUUID(), userId: COMPUTER, linked: PERSON, full: false },
  agent: { id: randomUUID(), userId: AGENT, linked: PERSON, full: false },
  person: { id: randomUUID(), userId: PERSON, linked: null, full: true },
} as const;
type KeyName = keyof typeof KEYS;

const WAKE = {
  program: "claude",
  args: ["-p", "{prompt}"],
  params: { prompt: { type: "text", required: true } },
};
const RUN = {
  output: "stream-json",
  verdict: "worker-result-line",
  mcpArgs: ["--mcp-config", "{mcpConfig}"],
};
const MCP = {
  config: "~/.hermes/config.yaml",
  format: "yaml",
  key: "mcp_servers",
};
/** The agent's own program home (0512): served lean, a computer runs with it. */
const HOME = { env: "CLAUDE_CONFIG_DIR" };
const CONNECT = {
  needsComputer: true,
  address: "both",
  method: "command",
  command: "claude mcp add --transport http {name} {mcpUrl}",
  checked: "2026-12-20",
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function template(
  slug: string,
  over: {
    tried?: boolean;
    official?: boolean;
    triedHash?: string | null;
    mcp?: unknown;
    home?: unknown;
    mark?: string;
    connect?: unknown;
  } = {}
) {
  await q(
    `insert into agent_templates (id, slug, name, harness, aliases, worker, tried, wake, run, practices, tool_groups, mcp, accepts, timeout_seconds, tried_hash, tried_at, metadata, home, official, mark, connect)
     values ($1,$2,$3,$4,'[]'::jsonb,true,$5,$6::jsonb,$7::jsonb,'{"skills":["synap"]}'::jsonb,'[]'::jsonb,$8::jsonb,'["code"]'::jsonb,10800,$9,now(),$10::jsonb,$11::jsonb,$12,$13,$14::jsonb)`,
    [
      randomUUID(),
      slug,
      `Template ${slug}`,
      slug.split("/").pop(),
      over.tried ?? false,
      JSON.stringify(WAKE),
      JSON.stringify(RUN),
      over.mcp === undefined ? null : JSON.stringify(over.mcp),
      over.triedHash ?? null,
      JSON.stringify({
        marketSource: {
          packageSlug: slug,
          packageVersion: "h-1",
          // The catalog's wake, run and home, as installed: what its tried
          // speaks of (install writes the home into the baseline, 0512).
          baseline: { wake: WAKE, run: RUN, home: over.home ?? null },
        },
      }),
      over.home === undefined ? null : JSON.stringify(over.home),
      over.official ?? false,
      over.mark ?? null,
      over.connect === undefined ? null : JSON.stringify(over.connect),
    ]
  );
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    "person@example.test",
  ]);
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata)
     values ($1,$2,'devbox','agent','machine',$3,'{}'::jsonb)`,
    [COMPUTER, "computer@example.test", PERSON]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id)
     values ($1,$2,'Claude','agent','claude-code',$3)`,
    [AGENT, "agent@example.test", PERSON]
  );
  const ai = `{${aiDefaultCapabilities()
    .map((p) => `"${p}"`)
    .join(",")}}`;
  for (const [name, k] of Object.entries(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, created_at)
       values ($1,$2,'user_pat',$3,true,now())`,
      [k.id, k.userId, k.linked]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by)
       values ($1,$2,$3,$4,$5::text[],$4)`,
      [randomUUID(), k.id, k.userId, PERSON, k.full ? "{*}" : ai]
    );
    h.keys.set(name, {
      id: k.id,
      userId: k.userId,
      linkedUserId: k.linked,
      parentKeyId: null,
      scope: SCOPES,
      keyType: "user_pat",
      workspaceId: null,
      expiresAt: null,
    });
  }

  const proved = await templateRunHash({
    wake: WAKE as never,
    run: RUN as never,
  });
  // Catalog-tried (official), never run here.
  await template("claude-code", {
    tried: true,
    home: HOME,
    official: true,
    mark: "claude",
    connect: CONNECT,
  });
  // Not tried by the catalog, proved on this pod with THIS wake and run.
  await template("hermes", { triedHash: proved, mcp: MCP });
  // A third-party template proved by a run of an OLDER wake or run.
  await template("acme/codex", { triedHash: "0".repeat(64) });
}, 120_000);

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerAgentTemplatesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}
const get = (key: KeyName, path: string) =>
  app().request(`/api/hub${path}`, {
    headers: { authorization: `Bearer synap_${key}` },
  });

type Lean = Record<string, unknown> & { slug: string; tried: boolean };

describe("GET /agent-templates — the installed templates a computer runs", () => {
  it("answers the computer's own (scoped) key: every template, lean, with what it runs", async () => {
    const res = await get("computer", "/agent-templates");
    const body = (await res.json()) as { templates?: Lean[]; code?: string };
    expect(res.status, JSON.stringify(body)).toBe(200);
    const bySlug = new Map(body.templates!.map((t) => [t.slug, t]));
    expect([...bySlug.keys()]).toEqual(["acme/codex", "claude-code", "hermes"]);
    expect(Object.keys(bySlug.get("hermes")!).sort()).toEqual(
      [
        "slug",
        "name",
        "harness",
        "aliases",
        "worker",
        "tried",
        "detect",
        "installPackage",
        "mcp",
        "home",
        "accepts",
        "requires",
        "run",
        "wake",
        "timeoutSeconds",
        "mark",
        "connect",
        "official",
      ].sort()
    );
    expect(bySlug.get("hermes")).toMatchObject({
      wake: WAKE,
      run: RUN,
      mcp: MCP,
      home: null,
      accepts: ["code"],
      timeoutSeconds: 10800,
    });
    expect(bySlug.get("claude-code")).toMatchObject({ home: HOME });
  });

  it("serves each template's logo id and way to connect, null where it declares none (0575)", async () => {
    const body = (await (await get("computer", "/agent-templates")).json()) as {
      templates: Lean[];
    };
    expect(
      Object.fromEntries(
        body.templates.map((t) => [t.slug, [t.mark, t.connect]])
      )
    ).toEqual({
      "claude-code": ["claude", CONNECT],
      hermes: [null, null],
      "acme/codex": [null, null],
    });
    const one = (await (
      await get("computer", "/agent-templates/claude-code")
    ).json()) as { template: Lean };
    expect(one.template).toMatchObject({ mark: "claude", connect: CONNECT });
  });

  it("serves the EFFECTIVE tried: the catalog's, or a run that proved this wake and run here", async () => {
    const body = (await (await get("computer", "/agent-templates")).json()) as {
      templates: Lean[];
    };
    const tried = Object.fromEntries(
      body.templates.map((t) => [t.slug, t.tried])
    );
    expect(tried).toEqual({
      "claude-code": true,
      hermes: true,
      "acme/codex": false,
    });
  });

  it("serves whether each is Synap's own (0526): a worker re-pins only an official template's changed wake", async () => {
    const body = (await (await get("computer", "/agent-templates")).json()) as {
      templates: Lean[];
    };
    expect(
      Object.fromEntries(body.templates.map((t) => [t.slug, t.official]))
    ).toEqual({
      "claude-code": true,
      hermes: false,
      "acme/codex": false,
    });
    const one = (await (
      await get("computer", "/agent-templates/claude-code")
    ).json()) as { template: Lean };
    expect(one.template.official).toBe(true);
  });

  it("answers the person's own key too", async () => {
    const res = await get("person", "/agent-templates");
    expect(res.status).toBe(200);
  });

  it("refuses an agent's key holding the same grant, before a row is read", async () => {
    const res = await get("agent", "/agent-templates");
    const body = (await res.json()) as { code?: string };
    expect(res.status, JSON.stringify(body)).toBe(403);
    expect(body.code).toBe("NOT_ALLOWED");
    expect((await get("agent", "/agent-templates/hermes")).status).toBe(403);
  });
});

describe("GET /agent-templates/:slug — one template, full", () => {
  it("serves the full record, a source-qualified slug included; 404 for none", async () => {
    const res = await get("computer", "/agent-templates/hermes");
    const body = (await res.json()) as { template?: Record<string, unknown> };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.template).toMatchObject({
      slug: "hermes",
      tried: true,
      run: RUN,
      practices: { skills: ["synap"] },
      version: "h-1",
      launch: null,
      reopen: null,
      doors: null,
    });
    expect(body.template!.triedAt).toEqual(expect.any(String));

    const qualified = await get("computer", "/agent-templates/acme/codex");
    const q2 = (await qualified.json()) as { template?: Lean };
    expect(qualified.status).toBe(200);
    expect(q2.template).toMatchObject({
      slug: "acme/codex",
      tried: false,
      triedAt: null,
    });

    expect((await get("computer", "/agent-templates/nope")).status).toBe(404);
  });
});
