/**
 * A run's records are filed into its session's project: `POST /entities` with
 * the run's `sessionId` (what the intelligence service sends), for a create
 * that applies and for an agent's create the person approves. A session with no
 * project files nothing.
 *
 * Same harness as entities.app-create-with-role.pglite.test.ts (real hub auth
 * door, real route, real governed and approval doors on PGlite; the PROPOSE row
 * is written by the stub below).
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
  db: null as unknown,
  getApiKeyStatus: vi.fn(),
  /** A no-op event log (it appends over its own connection). Never thenable. */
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
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // Its default executor is the package's own pool, not the one above.
    deriveProposalProjectId: (input: never) =>
      (actual.deriveProposalProjectId as (i: never, e: unknown) => unknown)(
        input,
        db
      ),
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
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
// PGlite runs ONE connection, and the proposal writer nests transactions on it
// (deadlock: gate-on-target.decisions.pglite.test.ts). So a PROPOSE verdict
// files its row here, in the stored shape the approval door reads; the VERDICT
// is the real gate's (`previewPermissionDecision`: the same rungs, the grant
// rung included, without side effects). Every other verdict runs the real gate.
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../utils/permission-check.js")>();
  return {
    ...actual,
    checkPermissionOrPropose: async (
      opts: Parameters<typeof actual.checkPermissionOrPropose>[0]
    ) => {
      const preview = await actual.previewPermissionDecision(opts);
      if (preview.decision !== "propose")
        return actual.checkPermissionOrPropose(opts);
      const data = (opts.data ?? {}) as Record<string, unknown>;
      const uuid = () => globalThis.crypto.randomUUID();
      const id = uuid();
      const subject = opts.subjectType as string;
      const targetType = subject.endsWith("s") ? subject.slice(0, -1) : subject;
      const targetId = String(
        data.documentId ?? data.entityId ?? data.id ?? uuid()
      );
      const stored = {
        requestId: uuid(),
        source: opts.source ?? "intelligence",
        sourceId: opts.userId,
        workspaceId: opts.workspaceId ?? null,
        targetType,
        targetId,
        changeType: opts.action,
        data,
        summary: `${opts.action} ${targetType}`,
        correlationId: uuid(),
      };
      await h.client!.query(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, agent_user_id, session_id, project_id)
         values ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7,$7,$8,$9,$10)`,
        [
          id,
          opts.workspaceId ?? null,
          targetType,
          targetId,
          opts.action,
          JSON.stringify(stored),
          opts.userId,
          opts.agentUserId ?? null,
          opts.sessionId ?? null,
          opts.projectId ?? null,
        ]
      );
      return {
        granted: false as const,
        proposalId: id,
        proposalType: opts.action as string,
      };
    },
  };
});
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

import { eq } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { applyAgentPosture } from "@synap/database/agent-governance";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { applyProposalApproval } from "../../proposals/apply-approval.js";
import { registerEntitiesRoutes } from "./entities.js";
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

const OWNER = randomUUID();
const AGENT = randomUUID(); // asks first
const CRM = randomUUID();
const PERSON_KIND = randomUUID();
const PROJECT = randomUUID();
const SESSION_IN_PROJECT = randomUUID();
const SESSION_LOOSE = randomUUID();

const KEYS = {
  agent: { id: randomUUID(), principal: AGENT },
  person: { id: randomUUID(), principal: OWNER },
};
type KeyName = keyof typeof KEYS;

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
    [AGENT, "agent@example.test", OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'CRM',$2,'{}'::jsonb)`,
    [CRM, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), CRM, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null)`,
    [PERSON_KIND]
  );
  // In the space the key is limited to: a key never files outside its reach.
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Launch')`,
    [PROJECT, OWNER, CRM]
  );
  for (const [id, projectId] of [
    [SESSION_IN_PROJECT, PROJECT],
    [SESSION_LOOSE, null],
  ]) {
    await q(
      `insert into focus_sessions (id, user_id, goal, status, project_id) values ($1,$2,'A run','active',$3)`,
      [id, OWNER, projectId]
    );
  }
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, k.principal, OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        k.principal,
        OWNER,
        // Filing needs the project to be readable by the key.
        "{entity.*.read,entity.person.create,project.read}",
        `{${CRM}}`,
      ]
    );
  }
  await applyAgentPosture({
    db: h.db as never,
    agentUserId: AGENT,
    posture: "ask-first",
    createdBy: OWNER,
  });
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: key.principal,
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

async function create(key: KeyName, title: string, sessionId: string) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerEntitiesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  const json = JSON.stringify({
    workspaceId: CRM,
    profileSlug: "person",
    title,
    sessionId,
  });
  const res = await root.request("/api/hub/entities", {
    method: "POST",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
    },
    body: json,
  });
  return (await res.json()) as Record<string, unknown>;
}

/** The projects the record titled `title` is filed into. */
async function filedIn(title: string): Promise<string[]> {
  const made = await q<{ id: string }>(
    `select id from entities where title = $1`,
    [title]
  );
  expect(made.rows, title).toHaveLength(1);
  const edges = await q<{ target_entity_id: string }>(
    `select target_entity_id from relations where source_entity_id = $1 and type = 'belongs_to_project'`,
    [made.rows[0]!.id]
  );
  return edges.rows.map((r) => r.target_entity_id);
}

async function approve(proposalId: string) {
  const proposal = await (
    h.db as {
      query: { proposals: { findFirst: (a: unknown) => Promise<unknown> } };
    }
  ).query.proposals.findFirst({ where: eq(schema.proposals.id, proposalId) });
  const result = await applyProposalApproval({
    proposal: proposal as never,
    userId: OWNER,
    input: { proposalId },
    ctx: { authenticated: true, userId: OWNER } as never,
  });
  expect(result.success, JSON.stringify(result)).toBe(true);
}

describe("a run's records are filed into its session's project", () => {
  it("an applied create is filed there", async () => {
    const body = await create("person", "Grace Hopper", SESSION_IN_PROJECT);
    expect(body.status, JSON.stringify(body)).toBe("created");
    expect(await filedIn("Grace Hopper")).toEqual([PROJECT]);
  });

  it("an agent's create is filed there once the person approves it", async () => {
    const body = await create("agent", "Ada Lovelace", SESSION_IN_PROJECT);
    expect(body.status, JSON.stringify(body)).toBe("proposed");
    await approve(String(body.proposalId));
    expect(await filedIn("Ada Lovelace")).toEqual([PROJECT]);
  });

  it("a session with no project files nothing", async () => {
    const body = await create("person", "Alan Turing", SESSION_LOOSE);
    expect(body.status, JSON.stringify(body)).toBe("created");
    expect(await filedIn("Alan Turing")).toEqual([]);
  });
});
