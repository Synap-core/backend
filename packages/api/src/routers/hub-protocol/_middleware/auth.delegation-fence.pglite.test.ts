/**
 * A REFUSED RUN FILES A REAL REQUEST, for a hosted agent's turn too. The real
 * hub auth door, a real pod-signed delegation, the real Synap AI ceiling and
 * the real refusal recorder on PGlite.
 *
 *  - a turn refused `capabilities/execute` files on the Synap AI key, naming
 *    the verb's permission, linked to the turn's session;
 *  - its background reads are refused every turn and file nothing;
 *  - an outside AI's turn asks nothing of Synap AI when Synap AI holds it;
 *  - a refusal inside the turn reaches the same key; a dry run records none;
 *  - a limited API key is told the verb's permission, never `capability.run`.
 *
 * Negative control: drop `boundingKey` in `authenticateIsDelegation` and the
 * turn's rows go red; make `runNeed` answer null and the permission rows do.
 */
import crypto from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  getApiKeyStatus: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isIntelligenceServiceOrigin: async () => true,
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  _resetPodIdentityForTest,
  GrantRepository,
  mintIsDelegationToken,
  runWithBoundingKey,
  runWithGrant,
} from "@synap/database";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import {
  noteAccessRefusal,
  resetRefusalWindow,
} from "../../../services/access-requests/refusals.js";
import { previewPermissionDecision } from "../../../utils/permission-check.js";

const { hubAuthMiddleware } = await import("./auth.js");

const OWNER = "owner-df";
const AI = "synap-ai-agent";
const OUTSIDE = "outside-agent";
const AI_KEY = crypto.randomUUID();
const LIMITED_KEY = crypto.randomUUID();
const SESSION = crypto.randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const rowsOf = async (table: "access_requests" | "access_refusals") =>
  (
    await q<{
      api_key_id: string;
      permissions: string[];
      last_session_id?: string | null;
    }>(`select * from ${table}`)
  ).rows;

async function addKey(
  id: string,
  user: string,
  type: string,
  instance?: string
) {
  await q(
    `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix,
       key_hash, key_type, instance_id, scope, is_active, usage_count, created_at)
     values ($1, $2, $3, $4, 'synap_user_', $5, $6, $7,
       '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, user, OWNER, `key-${id}`, `hash-${id}`, type, instance ?? null]
  );
}

const scope = (permissions: string[]) => ({
  permissions,
  workspaceIds: null,
  projectIds: null,
  entityIds: null,
});

async function grant(keyId: string, principal: string, permissions: string[]) {
  await new GrantRepository(
    h.db as ConstructorParameters<typeof GrantRepository>[0]
  ).attach({
    apiKeyId: keyId,
    principalUserId: principal,
    onBehalfOf: OWNER,
    permissions,
    workspaceIds: null,
    expiresAt: null,
    createdBy: OWNER,
    clientId: null,
  });
}

const dir = mkdtempSync(path.join(tmpdir(), "hub-delegation-fence-"));
const saved = {
  file: process.env.SYNAP_POD_IDENTITY_KEY_FILE,
  url: process.env.PUBLIC_URL,
};

beforeAll(async () => {
  const { privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const file = path.join(dir, "k.pem");
  writeFileSync(
    file,
    privateKey.export({ format: "pem", type: "pkcs8" }) as string,
    { mode: 0o600 }
  );
  process.env.SYNAP_POD_IDENTITY_KEY_FILE = file;
  process.env.PUBLIC_URL = "https://pod.example.test";
  _resetPodIdentityForTest();

  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';
     create unique index if not exists access_refusals_key_set_uidx
       on access_refusals (api_key_id, permissions_key);`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@pod.test', 'o', 'human')`,
    [OWNER]
  );
  for (const id of [AI, OUTSIDE])
    await q(
      `insert into users (id, email, name, user_type, agent_type,
         created_by_user_id, is_personal_agent)
       values ($1, $2, $3, 'agent', 'synap', $4, $5)`,
      [id, `${id}@pod.test`, id, OWNER, id === AI]
    );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
    [crypto.randomUUID(), OWNER]
  );
  await addKey(AI_KEY, AI, "service", "synap-ai");
  await grant(AI_KEY, AI, ["entity.read"]);
  await addKey(LIMITED_KEY, OUTSIDE, "user_pat");
  await grant(LIMITED_KEY, OUTSIDE, ["entity.read"]);
  await q(
    `insert into focus_sessions (id, user_id, goal, status) values ($1, $2, 'g', 'active')`,
    [SESSION, OWNER]
  );
});
afterAll(() => {
  for (const [name, value] of [
    ["SYNAP_POD_IDENTITY_KEY_FILE", saved.file],
    ["PUBLIC_URL", saved.url],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  _resetPodIdentityForTest();
});
beforeEach(async () => {
  resetRefusalWindow();
  await q(`delete from access_requests`);
  await q(`delete from access_refusals`);
  await setSynapAi(["entity.read"]);
});

/** What the person's Synap AI holds for the next row. */
const setSynapAi = (permissions: string[]) =>
  q(`update grants set permissions = $1 where api_key_id = $2`, [
    permissions,
    AI_KEY,
  ]);

const turn = (over: Record<string, unknown> = {}) =>
  `Bearer ${mintIsDelegationToken({
    isUrl: "https://intelligence.synap.test",
    operatorUserId: OWNER,
    agentUserId: AI,
    channelId: "channel-1",
    ...over,
  })}`;

async function call(
  method: "GET" | "POST",
  route: string,
  authorization: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const app = new Hono();
  app.use("/api/hub/*", hubAuthMiddleware as never);
  app.all("/api/hub/*", (c) => c.json({ ok: true }));
  const res = await app.request(`/api/hub${route}`, {
    method,
    headers: { authorization, "content-type": "application/json", ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

describe("a hosted agent's turn", () => {
  it("a refused run files on the Synap AI key, for the verb's permission, in its session", async () => {
    const r = await call("POST", "/capabilities/execute", turn(), {
      verbId: "market.install",
      sessionId: SESSION,
    });
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual(["market.install"]);
    expect(r.body.request).toBeDefined();
    expect(await rowsOf("access_requests")).toMatchObject([
      { api_key_id: AI_KEY, permissions: ["market.install"] },
    ]);
    expect(await rowsOf("access_refusals")).toMatchObject([
      { api_key_id: AI_KEY, last_session_id: SESSION },
    ]);
  });

  it("a background read refused by the fence files nothing", async () => {
    const r = await call("GET", "/tools", turn());
    expect(r.status).toBe(403);
    expect(await rowsOf("access_refusals")).toEqual([]);
    expect(await rowsOf("access_requests")).toEqual([]);
  });

  it("an outside AI's turn: what Synap AI holds is never asked of Synap AI", async () => {
    await setSynapAi(["entity.read", "web.search"]);
    const r = await call(
      "POST",
      "/capabilities/execute",
      turn({
        ceilingRequired: true,
        callerAgentUserId: OUTSIDE,
        callerGrant: { clientId: null, scopes: [scope(["entity.read"])] },
      }),
      { verbId: "web.search" }
    );
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual(["web.search"]);
    expect(r.body.request).toBeUndefined();
    expect(await rowsOf("access_refusals")).toEqual([]);
  });

  it("a refusal inside the turn files on the same key, though its grant names a client", async () => {
    await runWithBoundingKey({ keyId: AI_KEY, permissions: [] }, () =>
      noteAccessRefusal({
        keyId: undefined,
        permissions: ["health.read"],
        door: "write",
        app: true,
      })
    );
    expect(await rowsOf("access_requests")).toMatchObject([
      { api_key_id: AI_KEY, permissions: ["health.read"] },
    ]);
  });

  it("an intent the registry does not know asks for nothing", async () => {
    const r = await call("POST", "/capabilities/execute", turn(), {
      intent: "junk_intent_zzz",
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("GRANT_DOOR_UNSUPPORTED");
    expect(await rowsOf("access_requests")).toEqual([]);
  });

  it("a refused READ check inside the turn files nothing; a write does", async () => {
    const check = (action: string) =>
      runWithBoundingKey({ keyId: AI_KEY, permissions: [] }, () =>
        grantWriteDenial(
          { subjectType: "document", action },
          { clientId: "synap-ai", scopes: [scope(["entity.read"])] }
        )
      );
    expect(await check("read")).toBeTruthy();
    expect(await rowsOf("access_refusals")).toEqual([]);
    expect(await check("create")).toBeTruthy();
    expect(await rowsOf("access_refusals")).toHaveLength(1);
  });

  it("a dry run of the write gate records nothing", async () => {
    await runWithBoundingKey({ keyId: AI_KEY, permissions: [] }, () =>
      runWithGrant(
        { clientId: "synap-ai", scopes: [scope(["entity.read"])] },
        () =>
          previewPermissionDecision({
            userId: OWNER,
            agentUserId: AI,
            subjectType: "entity",
            action: "create",
          } as never)
      )
    );
    expect(await rowsOf("access_refusals")).toEqual([]);
  });
});

describe("a limited API key", () => {
  beforeEach(() => {
    h.getApiKeyStatus.mockResolvedValue({
      status: "valid",
      record: {
        id: LIMITED_KEY,
        userId: OUTSIDE,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: "user_pat",
        workspaceId: null,
        expiresAt: null,
      },
    });
  });

  it("is told the verb's own permission, and X-Session-Id links the refusal", async () => {
    const r = await call(
      "POST",
      "/capabilities/execute",
      "Bearer synap_test",
      { verbId: "pod_health.read_section" },
      { "x-session-id": SESSION }
    );
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual(["health.read"]);
    expect(await rowsOf("access_refusals")).toMatchObject([
      {
        api_key_id: LIMITED_KEY,
        permissions: ["health.read"],
        last_session_id: SESSION,
      },
    ]);
  });

  it("a verb no permission opens asks for nothing", async () => {
    const r = await call("POST", "/capabilities/execute", "Bearer synap_test", {
      verbId: "gmail_send",
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("GRANT_DOOR_UNSUPPORTED");
    expect(await rowsOf("access_requests")).toEqual([]);
  });
});
