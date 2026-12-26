/**
 * Founder decision (22 Dec 2026, root causes ed69d327): an agent key holding
 * `health.read` may run `pod_health.read_section` BY NAME at `POST
 * /capabilities/execute`, admitted the way the marketplace verbs are (a named
 * verb with its own permission, `FENCED_RAW_VERB_PERMISSIONS`). Before it,
 * the pod-health run could never succeed: the verb has no intent, so a
 * limited key was told the door was closed. Through the REAL hub auth door
 * (the W1 fence + `runWithGrant`), the REAL route, the real run core
 * (`executeCapability`) and the real capability gate, on PGlite.
 *
 * Rows, each ruling out a wrong implementation:
 *  - a key holding `health.read` and no tool run, no marketplace verb, runs
 *    it: 200, the verb's read reached (rules out the fence refusing a key
 *    holding no `capability … run`, and the route refusing a raw body);
 *  - the Standard AI key, which holds no `health.read`, is refused by the
 *    route BEFORE the read, `GRANT_PERMISSION_MISSING` with `missing:
 *    ['health.read']`, the permission, and the access request it filed
 *    (rules out admitting any fenced key once the fence lets it in, and the
 *    refusal reading as "closed to agents");
 *  - `health.read` opens no other verb: a marketplace search is refused
 *    naming `market.search`, and any other verb named stays intent-only
 *    (rules out a wildcard, or one permission opening every listed verb).
 *
 * Mocked: the key lookup, the guest check, the sub-token mapping, the audit
 * log, the event bus, the access-request FILING (`noteAccessRefusal`: its own
 * tests cover the row) and the health read itself (`readHealthSection`: its
 * own tests, `pod-health-read-verb.pglite.test.ts`, cover the sections, the
 * pod-admin floor and `withheld`; here it records that it was reached).
 * Cannot see: production Postgres.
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
  /** Each health read reached, one entry per call. */
  reads: [] as Array<{ userId: string; section: string }>,
  noteAccessRefusal: vi.fn(),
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
vi.mock("../../../services/access-requests/refusals.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  noteAccessRefusal: (...a: unknown[]) => h.noteAccessRefusal(...a),
}));
vi.mock(
  "../../../services/diagnose/health-section.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readHealthSection: async (userId: string, section: string) => {
      h.reads.push({ userId, section });
      return { status: "ok", section, report: { mode: "class" } };
    },
  })
);

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import {
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
} from "@synap-core/types/grants";
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerCapabilitiesExecuteRoutes } from "./capabilities-execute.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID(); // the person
const AI = randomUUID(); // their agent (an agent user)
const WS = randomUUID(); // the person's space

/** The Standard AI preset, as an agent's key grant is minted from it. */
const STANDARD = agentKeyGrantPermissions(aiDefaultCapabilities()).permissions;

const KEYS = {
  /** An agent key that may read pod health, and holds no tool run. */
  health: {
    id: randomUUID(),
    permissions: ["entity.*.read", "health.read"] as readonly string[],
  },
  /** The Standard AI key: limited, with the marketplace verbs, no health.read. */
  standard: { id: randomUUID(), permissions: STANDARD },
  /** The Standard AI key its owner also gave the perf report. */
  perf: {
    id: randomUUID(),
    permissions: [...STANDARD, "perf.read"] as readonly string[],
  },
  /** The same permission on a key limited to one space. */
  perfPinned: {
    id: randomUUID(),
    permissions: [...STANDARD, "perf.read"] as readonly string[],
    workspaceIds: [WS],
  },
};
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AI, "agent@example.test", OWNER]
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
  // The pod's owner, as the role read sees them: a seat in the Pod Admin space
  // (`podRoleOf`; `pod_members` is only its shadow). `perf.report` asks it.
  const adminSpace = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1,'Pod Admin',$2,$3)`,
    [adminSpace, OWNER, POD_ADMIN_SYSTEM_SLUG]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), adminSpace, OWNER]
  );
  // The verbs, as the pod's core seeds them (builtins).
  for (const name of [
    "pod_health.read_section",
    "market.search",
    "perf.report",
  ])
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved)
       values ($1,$2,$3,'builtin','pod','active',true)`,
      [randomUUID(), OWNER, name]
    );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, AI, OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by, workspace_ids)
       values ($1,$2,$3,$4,$5::text[],$4,$6::uuid[])`,
      [
        randomUUID(),
        k.id,
        AI,
        OWNER,
        `{${k.permissions.join(",")}}`,
        "workspaceIds" in k ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.reads = [];
  h.noteAccessRefusal.mockReset();
  h.noteAccessRefusal.mockResolvedValue("req-1");
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName]!;
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: AI,
        linkedUserId: OWNER,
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

const READ_WORK = {
  verbId: "pod_health.read_section",
  parameters: { section: "work" },
  workspaceId: WS,
};

describe("the fixture (non-vacuity)", () => {
  it("the health key holds no tool run and no marketplace verb; Standard holds no health.read", () => {
    const health = KEYS.health.permissions;
    expect(health.some((p) => /^capability\..*run$/.test(p))).toBe(false);
    expect(health.some((p) => p.startsWith("market."))).toBe(false);
    expect(STANDARD).not.toContain("*");
    expect(STANDARD.some((p) => p.startsWith("health"))).toBe(false);
    expect(STANDARD).toContain("market.search");
  });
});

describe("a limited agent key reads pod health on health.read", () => {
  it("a key holding health.read runs pod_health.read_section by name", async () => {
    const r = await run("health", READ_WORK);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("run");
    expect(r.body.result).toMatchObject({ status: "ok", section: "work" });
    expect(h.reads).toHaveLength(1);
    expect(h.reads[0]!.section).toBe("work");
    expect(h.noteAccessRefusal).not.toHaveBeenCalled();
  });

  it("without health.read it is refused before the read, naming the permission to ask for", async () => {
    const r = await run("standard", READ_WORK);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.code).toBe("GRANT_PERMISSION_MISSING");
    expect(r.body.code).not.toBe("GRANT_DOOR_UNSUPPORTED");
    expect(r.body.missing).toEqual(["health.read"]);
    expect(r.body.permission).toBe("health.read");
    expect(r.body.request).toMatchObject({
      kind: "access_request",
      id: "req-1",
      status: "open",
    });
    expect(String(r.body.error)).toContain("'health.read'");
    expect(String(r.body.error)).not.toMatch(/full access|no permission/i);
    expect(h.reads).toHaveLength(0);
    expect(h.noteAccessRefusal).toHaveBeenCalledWith(
      expect.objectContaining({
        permissions: ["health.read"],
        door: "pod_health.read_section",
        app: false,
      })
    );
  });

  it("a filing that fails still names the permission, never a 500", async () => {
    h.noteAccessRefusal.mockRejectedValue(new Error("db down"));
    const r = await run("standard", READ_WORK);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.code).toBe("GRANT_PERMISSION_MISSING");
    expect(r.body.missing).toEqual(["health.read"]);
    expect(r.body.request).toBeUndefined();
    expect(h.reads).toHaveLength(0);
  });
});

describe("a limited agent key reads the perf report on perf.read (25 Dec 2026)", () => {
  const PERF = { verbId: "perf.report", parameters: {}, workspaceId: WS };

  it("a key holding perf.read runs perf.report by name", async () => {
    const r = await run("perf", PERF);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("run");
    expect(r.body.result).toHaveProperty("statements.status");
    expect(h.noteAccessRefusal).not.toHaveBeenCalled();
  });

  it("without it, the refusal names perf.read and carries the request it filed", async () => {
    const r = await run("standard", PERF);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.code).toBe("GRANT_PERMISSION_MISSING");
    expect(r.body.missing).toEqual(["perf.read"]);
    expect(r.body.request).toMatchObject({ id: "req-1", status: "open" });
    expect(h.noteAccessRefusal).toHaveBeenCalledWith(
      expect.objectContaining({
        permissions: ["perf.read"],
        door: "perf.report",
      })
    );
  });

  it("a key limited to a space is refused though it lists perf.read, and asks for nothing", async () => {
    const r = await run("perfPinned", PERF);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.missing).toBeUndefined();
    expect(String(r.body.error)).toContain("limited to some spaces");
    expect(h.noteAccessRefusal).not.toHaveBeenCalled();
  });

  it("health.read does not open it", async () => {
    const r = await run("health", PERF);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.missing).toEqual(["perf.read"]);
  });
});

describe("health.read opens no other verb", () => {
  it("a marketplace search is refused to the health key, naming market.search", async () => {
    const r = await run("health", {
      verbId: "market.search",
      parameters: { query: "email" },
      workspaceId: WS,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(String(r.body.error)).toContain("market.search");
  });

  it.each(["measure.check", "gmail_send", "automation.recommend_health"])(
    "%s named by the health key stays intent-only",
    async (verbId) => {
      const r = await run("health", {
        verbId,
        parameters: {},
        workspaceId: WS,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.code).toBe("INVALID_REQUEST");
      expect(h.reads).toHaveLength(0);
    }
  );
});
