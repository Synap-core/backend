/**
 * A bounded Synap AI turn reads ITS OWN conversation (founder's Synap Chat
 * test, 2 Dec 2026: every turn ran with no history, IS log "getThreadContext
 * failed: 404 Thread not found", then "This door does not support scoped keys
 * yet" on the conversation's session memory).
 *
 * #1500 let the door fence admit `GET /threads/<turn channel>/context`, but
 * the route then floors the channel row by the person's channel visibility
 * AND the turn's grant, and the grant (the person's Synap AI ceiling) names
 * what the AI may read OF THE POD, never the conversation it answers in: no
 * `channel.read`, so the row was filtered out. The fix: the
 * channel the pod signed the turn for reads beside the grant
 * (`runWithTurnChannel` → `grantReadPredicate`), and the fence admits the
 * conversation's own session memory (`/sessions/active`,
 * `/compacted-states/latest`) for that channel only.
 *
 * Through the REAL hub door: a real pod-signed delegation
 * (`mintIsDelegationToken`) as the pod mints an app's chat turn (the person's
 * Synap AI in `act.sub`, `ceilingRequired`, no app grant), the REAL ceiling
 * read, fence, `runWithGrant`, and the REAL thread-context and session routes
 * on PGlite.
 *
 * Pins:
 *   - the turn reads its own thread's messages, its active session and its
 *     latest compacted state;
 *   - another channel of the same person stays refused on all three doors;
 *   - a turn signed for a channel the PERSON cannot see reads nothing (the
 *     channel floor still applies: "Thread not found").
 *
 * Cannot see: production Postgres, the AI service's own handling.
 */
import crypto, { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  search: vi.fn(),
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
    getApiKeyStatus: vi.fn(async () => ({ status: "invalid" })),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("@synap/search", () => ({
  searchService: { search: (...a: unknown[]) => h.search(...a) },
}));
vi.mock("@synap/intelligence-client", () => ({
  isIntelligenceServiceOrigin: async (origin: string) => origin === IS_ORIGIN,
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  _resetPodIdentityForTest,
  mintIsDelegationToken,
} from "@synap/database";
// Registers the grant read provider the database floors call (as the API does
// at load); without it a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerThreadsRoutes } from "./threads.js";
import { registerSessionsRoutes } from "./sessions.js";
import type { HubHono, HubVariables } from "./_shared.js";

const IS_ORIGIN = "https://intelligence.synap.test";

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
          : c.name === "is_personal_agent"
            ? " default false"
            : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OPERATOR = randomUUID(); // the person
const STRANGER = randomUUID(); // another person of the pod
const AI = randomUUID(); // their Synap AI (personal agent)
const AI_KEY = randomUUID(); // its pod-held key: carries the ceiling grant
const CEILING = randomUUID(); // the grant row on that key
const WS_A = randomUUID();
const TURN_CHANNEL = randomUUID(); // the conversation the turn answers in
const OTHER_CHANNEL = randomUUID(); // another conversation of the person
const STRANGER_CHANNEL = randomUUID(); // a conversation the person cannot see
const SESSION = randomUUID();
const STATE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const savedEnv = {
  file: process.env.SYNAP_POD_IDENTITY_KEY_FILE,
  url: process.env.PUBLIC_URL,
};

beforeAll(async () => {
  const dir = mkdtempSync(
    path.join(tmpdir(), "synap-ai-turn-own-conversation-")
  );
  const { privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const keyFile = path.join(dir, "pod.pem");
  writeFileSync(
    keyFile,
    privateKey.export({ format: "pem", type: "pkcs8" }) as string,
    { mode: 0o600 }
  );
  process.env.SYNAP_POD_IDENTITY_KEY_FILE = keyFile;
  process.env.PUBLIC_URL = "https://pod.turn-conversation.synap.test";
  _resetPodIdentityForTest();

  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  for (const [id, email] of [
    [OPERATOR, "person@example.test"],
    [STRANGER, "stranger@example.test"],
  ] as const)
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      email,
    ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id, is_personal_agent)
     values ($1,$2,'agent',$3,true)`,
    [AI, "synap-ai@example.test", OPERATOR]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Sales',$2,'{}'::jsonb)`,
    [WS_A, OPERATOR]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS_A, OPERATOR]
  );
  for (const [id, owner] of [
    [TURN_CHANNEL, OPERATOR],
    [OTHER_CHANNEL, OPERATOR],
    [STRANGER_CHANNEL, STRANGER],
  ] as const) {
    await q(
      `insert into channels (id, user_id, channel_type, scope, status) values ($1,$2,'personal','pod','active')`,
      [id, owner]
    );
    for (const [role, content, at] of [
      ["user", `question in ${id}`, "2026-12-02T23:33:52Z"],
      ["assistant", `answer in ${id}`, "2026-12-02T23:34:00Z"],
    ] as const)
      await q(
        `insert into messages (id, channel_id, role, author_type, content, user_id, timestamp, hash, ephemeral)
         values ($1,$2,$3,$4,$5,$6,$7,$8,false)`,
        [
          randomUUID(),
          id,
          role,
          role === "user" ? "human" : "ai_agent",
          content,
          owner,
          at,
          randomUUID(),
        ]
      );
  }
  await q(
    `insert into sessions (id, channel_id, status, started_at) values ($1,$2,'active',now())`,
    [SESSION, TURN_CHANNEL]
  );
  await q(
    `insert into compacted_states (id, channel_id, session_id, version, identity_block, user_model_block, continuity_block, active_goals_block, entity_context_block)
     values ($1,$2,$3,1,'','','what we said so far','','')`,
    [STATE, TURN_CHANNEL, SESSION]
  );
  await q(
    `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, scope, is_active, linked_user_id, instance_id)
     values ($1,$2,'Synap AI','synap_user_','x','service','{}'::text[],true,$3,'synap-ai')`,
    [AI_KEY, AI, OPERATOR]
  );
  // The founder's Synap AI ceiling (2 Dec 2026): every kind, no channel.read.
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by)
     values ($1,$2,$3,$4,'{entity.*.read,entity.*.create,entity.*.update}'::text[],$4)`,
    [CEILING, AI_KEY, AI, OPERATOR]
  );
}, 120_000);

afterAll(() => {
  if (savedEnv.file === undefined)
    delete process.env.SYNAP_POD_IDENTITY_KEY_FILE;
  else process.env.SYNAP_POD_IDENTITY_KEY_FILE = savedEnv.file;
  if (savedEnv.url === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = savedEnv.url;
  _resetPodIdentityForTest();
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerThreadsRoutes(hub);
  registerSessionsRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

/** One hub call of an app chat turn signed for `channelId`. */
function turn(pathAndQuery: string, channelId = TURN_CHANNEL) {
  const token = mintIsDelegationToken({
    isUrl: IS_ORIGIN,
    operatorUserId: OPERATOR,
    agentUserId: AI,
    channelId,
    ceilingRequired: true,
  });
  return app().request(pathAndQuery, {
    headers: { authorization: `Bearer ${token}` },
  });
}

async function ok<T>(res: Response): Promise<T> {
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return JSON.parse(body) as T;
}

describe("a bounded Synap AI turn reads its own conversation", () => {
  it("its thread's messages (the history the turn answers with)", async () => {
    const ctx = await ok<{
      thread: { id: string };
      messages: Array<{ role: string; content: string }>;
    }>(await turn(`/api/hub/threads/${TURN_CHANNEL}/context`));
    expect(ctx.thread.id).toBe(TURN_CHANNEL);
    expect(ctx.messages.map((m) => [m.role, m.content]).sort()).toEqual(
      [
        ["assistant", `answer in ${TURN_CHANNEL}`],
        ["user", `question in ${TURN_CHANNEL}`],
      ].sort()
    );
  });

  it("without the recent entities when it asks so, and with them when it does not", async () => {
    const real = h.client!.query.bind(h.client);
    const asked: string[] = [];
    const spy = vi
      .spyOn(h.client!, "query")
      .mockImplementation(async (...args: Parameters<typeof real>) => {
        asked.push(args[0]);
        return (await real(...args)) as never;
      });
    // The table a statement reads, not one a permission check inside it names.
    const readsEntities = () =>
      asked.some((s) => /from "(\w+)"/i.exec(s)?.[1] === "entities");
    try {
      const url = `/api/hub/threads/${TURN_CHANNEL}/context`;
      const lean = await ok<Record<string, unknown>>(
        await turn(`${url}?recentEntities=false`)
      );
      expect(readsEntities()).toBe(false);
      const full = await ok<Record<string, unknown>>(await turn(url));
      expect(readsEntities()).toBe(true);
      expect(lean).toEqual({ ...full, recentEntities: [] });
    } finally {
      spy.mockRestore();
    }
  });

  it("its active session", async () => {
    const session = await ok<{ id: string } | null>(
      await turn(`/api/hub/sessions/active?channelId=${TURN_CHANNEL}`)
    );
    expect(session?.id).toBe(SESSION);
  });

  it("its latest compacted state", async () => {
    const state = await ok<{ id: string; continuityBlock: string } | null>(
      await turn(`/api/hub/compacted-states/latest?channelId=${TURN_CHANNEL}`)
    );
    expect(state?.id).toBe(STATE);
    expect(state?.continuityBlock).toBe("what we said so far");
  });
});

describe("another conversation stays outside the turn", () => {
  it.each([
    `/api/hub/threads/${OTHER_CHANNEL}/context`,
    `/api/hub/threads/${OTHER_CHANNEL}/context?recentEntities=false`,
    `/api/hub/sessions/active?channelId=${OTHER_CHANNEL}`,
    `/api/hub/compacted-states/latest?channelId=${OTHER_CHANNEL}`,
  ])("%s is refused (403), never read", async (url) => {
    const res = await turn(url);
    const body = await res.text();
    expect(res.status, body).toBe(403);
    expect(body).not.toContain(`answer in ${OTHER_CHANNEL}`);
  });

  it("a turn signed for a channel the person cannot see reads nothing", async () => {
    const res = await turn(
      `/api/hub/threads/${STRANGER_CHANNEL}/context`,
      STRANGER_CHANNEL
    );
    const body = await res.text();
    expect(res.status, body).toBe(404);
    expect(body).not.toContain(`answer in ${STRANGER_CHANNEL}`);
  });
});
