/**
 * GET / POST `/api/hub/media/transcribe`: dictation for a Hub API key.
 *
 * The REAL served hub app (auth door, grant fence, route, shared core) and the
 * REAL `IntelligenceHubClient`, grants on PGlite. Stubbed: the key lookup, the
 * guest check, the Synap AI gate (its own logic is `synap-ai-ceiling`'s
 * tests), the engines' DB reads and the network to the IS.
 *
 * Cannot see: a real IS or provider, the edge rate class and the body ceiling
 * (both `apps/api` tests).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
  gate: vi.fn(),
  sources: vi.fn(),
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
vi.mock("@synap/intelligence-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@synap/intelligence-client")>();
  return {
    ...actual,
    resolveIntelligenceService: vi.fn(async () => ({
      serviceId: "default",
      endpoint: "http://is.test",
      serviceApiKey: "is-key",
      client: new actual.IntelligenceHubClient("http://is.test", "is-key"),
    })),
  };
});
vi.mock("../../../services/dictation/engines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDictationSources: h.sources,
}));
vi.mock("../../../services/synap-ai-ceiling.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  synapAiGate: h.gate,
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
// Registers the grant read provider (as the API does at load).
import "../../../access/grant-read.js";
import { hubProtocolRestApp } from "../../hub-protocol-rest.js";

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

const OWNER = randomUUID();
const AGENT = randomUUID(); // the key principal, linked to OWNER
const WS = randomUUID();

const KEYS = {
  chat: {
    id: randomUUID(),
    permissions: ["chat.stream"],
    workspaceIds: [WS] as string[] | null,
  },
  nochat: {
    id: randomUUID(),
    permissions: ["entity.*.read"],
    workspaceIds: [WS] as string[] | null,
  },
} as const;
type KeyName = keyof typeof KEYS;

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const fetchMock = vi.fn();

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
    [AGENT, "agent@example.test", OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'ws',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
    const body =
      (init?.method ?? "GET") === "GET" && String(url).includes("transcri")
        ? { available: true, model: "whisper-large-v3", provider: "groq" }
        : {
            text: "buy milk",
            language: "en",
            model: "whisper-large-v3",
            provider: "groq",
          };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  h.sources.mockResolvedValue({
    providers: [],
    transcribingTools: [],
    installs: [],
    settings: { order: [], allowCloud: true },
  });
  h.gate.mockResolvedValue({ open: true });
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const name = bearer.replace(/^synap_/, "") as KeyName;
    return {
      status: "valid",
      record: {
        id: KEYS[name].id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});
afterEach(() => {
  fetchMock.mockReset();
  h.gate.mockReset();
  vi.unstubAllGlobals();
});

function app() {
  const root = new Hono();
  root.route("/api/hub", hubProtocolRestApp as unknown as OpenAPIHono);
  return root;
}

const get = (key: KeyName) =>
  app().request("/api/hub/media/transcribe", {
    headers: { authorization: `Bearer synap_${key}` },
  });

function post(key: KeyName, type = "audio/webm") {
  const form = new FormData();
  form.append("file", new File(["sound"], "clip.webm", { type }));
  return app().request("/api/hub/media/transcribe", {
    method: "POST",
    headers: { authorization: `Bearer synap_${key}` },
    body: form,
  });
}

type Body = Record<string, unknown>;

describe("/api/hub/media/transcribe", () => {
  it("GET answers the dictation status to a key holding chat.stream", async () => {
    const res = await get("chat");
    const body = (await res.json()) as Body;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ available: true, provider: "groq" });
    // Asked as the key's person, not as the key's principal.
    expect(h.sources).toHaveBeenLastCalledWith(OWNER);
  });

  it("GET never names the person's engines or computers to an app", async () => {
    h.sources.mockResolvedValue({
      providers: [],
      transcribingTools: [{ slug: "whisper-local", name: "Whisper" }],
      installs: [],
      settings: { order: [], allowCloud: true },
    });
    const body = (await (await get("chat")).json()) as Body;
    expect(Object.keys(body).sort()).toEqual([
      "available",
      "model",
      "provider",
    ]);
  });

  it("POST returns the transcript", async () => {
    const res = await post("chat");
    const body = (await res.json()) as Body;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ text: "buy milk", provider: "groq" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("POST refuses like the person's door: not audio ⇒ 415", async () => {
    const res = await post("chat", "text/plain");
    expect(res.status).toBe(415);
    expect(((await res.json()) as Body).code).toBe("unsupported_audio_type");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a key without chat.stream is refused on both, nothing spent", async () => {
    for (const res of [await get("nochat"), await post("nochat")]) {
      const body = (await res.json()) as Body;
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect(body.code).toBe("GRANT_PERMISSION_MISSING");
      expect(body.missing).toEqual(["chat.stream"]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Synap AI paused ⇒ 409 on both, nothing spent", async () => {
    h.gate.mockResolvedValue({
      open: false,
      status: 409,
      body: { error: "paused", code: "SYNAP_AI_PAUSED", connectUrl: null },
    });
    for (const res of [await get("chat"), await post("chat")]) {
      expect(res.status).toBe(409);
      expect(((await res.json()) as Body).code).toBe("SYNAP_AI_PAUSED");
    }
    expect(h.gate).toHaveBeenLastCalledWith(OWNER, expect.any(String));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // LAST: it spends the person's whole window (a process-wide counter).
  it("past the person's AI limit ⇒ 429, no further provider call", async () => {
    let limited: Response | null = null;
    for (let i = 0; i < 25 && !limited; i++) {
      const res = await post("chat");
      if (res.status === 429) limited = res;
      else expect(res.status).toBe(200);
    }
    expect(limited).not.toBeNull();
    const spent = fetchMock.mock.calls.length;
    expect((await post("chat")).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(spent);
    // The status read is not charged.
    expect((await get("chat")).status).toBe(200);
  });
});
