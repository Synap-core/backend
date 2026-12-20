/**
 * F2 (permission wave, 19 Dec 2026): an AI whose key holds the Standard AI
 * preset grows the pod instead of answering "I can't". Through the REAL hub
 * auth door (the W1 fence + `runWithGrant`), the REAL `POST
 * /capabilities/execute` route, the real run core (`executeCapability`), the
 * real capability gate and the real `market.search` / `market.install`
 * builtin handlers, on PGlite.
 *
 * Rows, each ruling out a wrong implementation:
 *  - the Standard preset's search answers 200 with the catalog's answer (rules
 *    out the fence refusing the door to a key holding no `capability … run`,
 *    and the route refusing a body that is not an intent action);
 *  - its install answers `proposed`, and the installer was asked by the agent
 *    with `mustPropose` (rules out an agent's install running, or the door
 *    reaching the installer as the person);
 *  - a PERSON's limited key and an APP's limited key holding
 *    `market.install` answer `proposed` too, the installer asked to propose
 *    (review of #2225: rules out the owner bypass installing as the person
 *    when the key is not an agent's, the capability gate's
 *    LIMITED_KEY_INSTALL floor);
 *  - a key holding `market.search` only is refused the install by the write
 *    gate's grant rung, naming `market.install` (rules out the route
 *    admitting any fenced key once the fence lets it in);
 *  - any other verb named by a fenced key stays intent-only (rules out the
 *    raw body opening every verb);
 *  - a key holding neither is refused at the fence (rules out the fence
 *    opening the door to every fenced key).
 *
 * Mocked: the key lookup, the guest check, the sub-token mapping, the audit
 * log, the event bus, the proposal ROW write (PGlite nests no transactions)
 * and the marketplace INSTALLER's internals (`runMarketInstall`: its own
 * tests cover the source gate and the proposal it files; here it records how
 * it was asked). Cannot see: production Postgres, the Control Plane catalog.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
  /** How the installer was asked, one entry per call. */
  installs: [] as Array<Record<string, unknown>>,
  noopEvents: () =>
    new Proxy(
      {},
      {
        get: (_t, prop) =>
          prop === "then"
            ? undefined
            : async () => ({ id: globalThis.crypto.randomUUID() }),
      }
    ),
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
    eventRepository: h.noopEvents(),
    EventRepository: class {
      constructor() {
        return h.noopEvents();
      }
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
// An app's "Sign in with Synap" token acting as the person: its own tests
// (app-person-token) cover telling it apart; here it is one, with its grant.
vi.mock("../../../services/app-person-token.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  classifyAppPersonKey: async (args: { grant: unknown }) => ({
    kind: "person",
    grant: args.grant,
  }),
}));
vi.mock(
  "../../../services/capabilities/marketplace-install.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    // How the door asked: an agent's install must arrive with `mustPropose`
    // (the self-gated builtin's own proposal). Anything else "installs".
    runMarketInstall: async (input: Record<string, unknown>) => {
      h.installs.push(input);
      return input.mustPropose === true
        ? {
            status: "proposed",
            proposalId: globalThis.crypto.randomUUID(),
            reviewUrl: "/open/proposal",
          }
        : { status: "installed", result: {} };
    },
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
} from "@synap-core/types/grants";
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerCapabilitiesExecuteRoutes } from "./capabilities-execute.js";
import type { HubHono, HubVariables } from "./_shared.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = randomUUID(); // the person
const AI = randomUUID(); // their Synap AI (an agent user)
const WS = randomUUID(); // the person's space

/** The Standard AI preset, as an agent's key grant is minted from it. */
const STANDARD = agentKeyGrantPermissions(aiDefaultCapabilities()).permissions;

const KEYS: Record<
  string,
  {
    id: string;
    permissions: readonly string[];
    /** The key's holder: the AI unless said. */
    holder?: "person";
    /** The app the grant names (`grants.client_id`), for an app's key. */
    clientId?: string;
  }
> = {
  /** The Synap AI key on the Standard preset (fenced: a limited grant). */
  standard: { id: randomUUID(), permissions: STANDARD },
  /** A key that may search the marketplace and nothing more of it. */
  searchOnly: {
    id: randomUUID(),
    permissions: ["entity.*.read", "market.search"],
  },
  /** A limited key holding no marketplace verb and no tool run. */
  reader: { id: randomUUID(), permissions: ["entity.*.read"] },
  /** A person's OWN limited key that may install from the marketplace. */
  personInstall: {
    id: randomUUID(),
    permissions: ["entity.*.read", "market.search", "market.install"],
    holder: "person",
  },
  /** An app's person token ("Sign in with Synap": it acts as the person,
   *  within its grant) that may install. */
  appInstall: {
    id: randomUUID(),
    permissions: ["entity.*.read", "market.search", "market.install"],
    holder: "person",
    clientId: "app_" + randomUUID(),
  },
};
type KeyName = keyof typeof KEYS;
const holderOf = (k: (typeof KEYS)[string]) =>
  k.holder === "person" ? OWNER : AI;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AI, "synap-ai@example.test", OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Work',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  // The two marketplace verbs, as the pod's core seeds them (builtins).
  for (const name of ["market.search", "market.install"])
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved)
       values ($1,$2,$3,'builtin','pod','active',true)`,
      [randomUUID(), OWNER, name]
    );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, holderOf(k), k.holder === "person" ? null : OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, client_id, created_by)
       values ($1,$2,$3,$4,$5::text[],$6,$4)`,
      [
        randomUUID(),
        k.id,
        holderOf(k),
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.clientId ?? null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.installs = [];
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName]!;
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: holderOf(key),
        linkedUserId: key.holder === "person" ? null : OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function hubApp() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerCapabilitiesExecuteRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

async function run(key: KeyName, body: unknown) {
  const json = JSON.stringify(body);
  const res = await hubApp().request("/api/hub/capabilities/execute", {
    method: "POST",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
    },
    body: json,
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

describe("the fixture (non-vacuity)", () => {
  it("the Standard key is limited, holds both marketplace verbs and no tool run", () => {
    expect(STANDARD).not.toContain("*");
    expect(STANDARD).toContain("market.search");
    expect(STANDARD).toContain("market.install");
    expect(STANDARD.some((p) => /^capability\..*run$/.test(p))).toBe(false);
  });
});

describe("a Standard Synap AI key grows the pod through /capabilities/execute", () => {
  it("search answers 200 with the catalog's answer", async () => {
    const r = await run("standard", {
      verbId: "market.search",
      parameters: { query: "email", kind: "capability" },
      workspaceId: WS,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("run");
    expect(r.body.result).toMatchObject({ entries: [] });
  });

  it("install answers proposed: the installer was asked by the agent, to propose", async () => {
    const r = await run("standard", {
      verbId: "market.install",
      parameters: { slug: "gmail", kind: "capability" },
      workspaceId: WS,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body.status).toBe("proposed");
    expect(h.installs).toHaveLength(1);
    expect(h.installs[0]).toMatchObject({
      slug: "gmail",
      kind: "capability",
      agentUserId: AI,
      mustPropose: true,
    });
  });
});

describe("an install through ANY limited key is a proposal (review of #2225)", () => {
  for (const name of ["personInstall", "appInstall"] as const)
    it(`${name}: answers proposed, the installer asked to propose as the person`, async () => {
      const r = await run(name, {
        verbId: "market.install",
        parameters: { slug: "gmail", kind: "capability" },
        workspaceId: WS,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      expect(r.body.status).toBe("proposed");
      expect(h.installs).toHaveLength(1);
      expect(h.installs[0]).toMatchObject({
        slug: "gmail",
        kind: "capability",
        userId: OWNER,
        mustPropose: true,
      });
      expect(h.installs[0]!.agentUserId ?? null).toBeNull();
    });
});

describe("the door opens only what the key holds", () => {
  it("a key holding market.search only is refused the install, naming market.install", async () => {
    const r = await run("searchOnly", {
      verbId: "market.install",
      parameters: { slug: "gmail", kind: "capability" },
      workspaceId: WS,
    });
    expect(r.status).toBe(403);
    expect(String(r.body.error)).toContain("market.install");
    expect(h.installs).toHaveLength(0);
    // ...and may search.
    const search = await run("searchOnly", {
      verbId: "market.search",
      parameters: { query: "email" },
      workspaceId: WS,
    });
    expect(search.status, JSON.stringify(search.body)).toBe(200);
  });

  it("any other verb named by a fenced key stays intent-only", async () => {
    const r = await run("standard", {
      verbId: "gmail_send",
      parameters: { to: "x@example.test" },
      workspaceId: WS,
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_REQUEST");
  });

  it("a key holding no marketplace verb and no tool run is refused at the fence", async () => {
    const r = await run("reader", {
      verbId: "market.search",
      parameters: { query: "email" },
      workspaceId: WS,
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("GRANT_DOOR_UNSUPPORTED");
  });
});
