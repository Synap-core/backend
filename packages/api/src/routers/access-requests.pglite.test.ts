/**
 * Access P3 — a refusal becomes ONE request that widens the EXISTING key
 * (design 8a6437cb §5, founder decisions of 29 Nov 2026), through the REAL
 * services, procedures and MCP handler on PGlite (every @synap/database
 * table). Stubbed as in `access.pglite.test.ts`: the db handle, audit + side
 * effects, who is a pod admin, the agent-limits governance check.
 *
 * Pinned:
 *   - recording: one row per (key, permission set), counted; refusals inside
 *     the window are counted in memory and land on the next write; an app's
 *     key records but files nothing; a permission the key holds is never
 *     asked; the write gate's grant rung records what a key holds nowhere;
 *   - requests: one OPEN request per key, merged as refusals arrive; the
 *     agent files explicitly (`synap_request_access`, a narrow key reaches
 *     it) and a refused MCP read names the filed request;
 *   - Allow widens the SAME key id in place AND its agent's limit (the
 *     governance gate's rung 1: one approval, both gates, ticket 3b7d2b); a
 *     write the key holds but the limit refuses is still asked; a key its computer holds back
 *     needs `raiseComputer` (else PRECONDITION_FAILED, nothing written), and
 *     the preview says the limit rises first; Dismiss closes it and a
 *     refusal does not re-file it, while the agent still may;
 *   - who: the owner and a pod admin read and decide; another member learns
 *     nothing; a key or an agent caller is refused;
 *   - "Refused lately" lists what is still missing, with the open request;
 *     needs-you reads the open requests for their deciders: the person the
 *     key works for when they hold it, else the admins (founder, 17 Dec
 *     2026), and only an admin allows what only an admin holds;
 *   - the write gate's refusal carries the request it filed.
 */

import {
  describe,
  it,
  expect,
  afterAll,
  beforeAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  /** The agent-limit governance check's answer (granted by default). */
  limitVerdict: "granted" as "granted" | "propose" | "deny",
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

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (id: string) => h.admins.has(id),
  getPodAdminRole: async (id: string) => (h.admins.has(id) ? "admin" : null),
}));
const LIMIT_PROPOSAL = "00000000-0000-4000-8000-00000000aaaa";
const isLimitCheck = (o: { subjectType?: string; action?: string }) =>
  o.subjectType === "agent" && o.action === "updateCapabilities";
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (o: {
    subjectType?: string;
    action?: string;
  }) =>
    !isLimitCheck(o) || h.limitVerdict === "granted"
      ? { granted: true }
      : h.limitVerdict === "propose"
        ? { granted: false, proposalId: LIMIT_PROPOSAL }
        : { denied: true, reason: "Only a pod admin changes a limit." },
  previewPermissionDecision: async (o: {
    subjectType?: string;
    action?: string;
  }) =>
    !isLimitCheck(o) || h.limitVerdict === "granted"
      ? { decision: "execute" }
      : h.limitVerdict === "propose"
        ? { decision: "propose" }
        : { decision: "deny", reason: "Only a pod admin changes a limit." },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  foldAgentLimitsIntoGrants,
  GrantRepository,
  readAgentLimit,
  readAgentLimitFold,
  runWithCallingKey,
  runWithGrant,
  runWithNamedSession,
  type KeyGrant,
} from "@synap/database";
import { accessRouter } from "./access.js";
import {
  noteAccessRefusal,
  registerSessionRefusalBlocker,
  resetRefusalWindow,
  REFUSAL_WINDOW_MS,
} from "../services/access-requests/refusals.js";
import { raiseAccessBlock } from "../services/access-requests/access-block.js";
import { liftAccessBlockReactionEffect } from "../services/reactions/lift-access-block-effect.js";
import { readOpenBlocks } from "../services/focus-sessions/session-blocks.js";
import { listOpenAccessRequestRows } from "../services/access-requests/requests.js";
import { accessHandlers } from "./mcp/handlers/access.js";
import { refusalWithRequest } from "./mcp/refusal-request.js";
import { toolCallRefusal } from "./mcp/call-fence.js";
import { mcpToolAllowed } from "../access/grant-door-fence.js";
import { toolDefinition } from "./mcp/define-tool.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";
import { signalFromAccessWiden } from "../services/signals/needs-you-union.js";
import { decideAgentPolicy } from "@synap/governance-policy";
import { runRefusedPermissions } from "../services/runs/run-access-refusals.js";
import { widenAgentLimit } from "../services/access-change.js";
import { listHeldAgents } from "../services/signals/access-requests.js";
import { signalFromHeldAgent } from "../services/signals/needs-you-union.js";
import { readFileAskContext } from "../services/focus-sessions/file-ask-context.js";
import { rerunBlockedAutomations } from "../services/access-requests/rerun-blocked.js";
import { allowAccessRequest } from "../services/access-requests/requests.js";
import { fileAskList } from "../services/focus-sessions/file-ask-list.js";
import { projectOwedSlots } from "../services/focus-sessions/owed-outputs.js";
import { REFUSED_RUN_LEAD } from "../services/runs/run-access-refusals.js";

const OWNER = "owner-p3";
const ADMIN = "admin-p3";
const OTHER = "member-p3";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  accessRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { identity: { id: userId } },
    ...extra,
  } as never);

/** An Allow as a page sends it: `shown` = what the request reads now. */
const allowAs = async (
  userId: string,
  args: {
    id: string;
    levels?: Record<string, string>;
    raiseComputer?: boolean;
    shown?: {
      permissions: string[];
      computer: string[];
      areas?: Record<string, string>;
    };
  }
) =>
  as(userId).requests.allow({
    ...args,
    shown: args.shown ?? shownIn(await as(ADMIN).requests.get({ id: args.id })),
  } as never);

const repo = () =>
  new GrantRepository(h.db as ConstructorParameters<typeof GrantRepository>[0]);

async function addUser(
  id: string,
  fields: {
    userType?: string;
    agentType?: string | null;
    hostUserId?: string | null;
    createdBy?: string | null;
    name?: string;
  } = {}
) {
  await h.client!.query(
    `insert into users (id, email, name, user_type, agent_type, host_user_id,
       created_by_user_id, agent_metadata)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      `${id}@pod.test`,
      fields.name ?? id,
      fields.userType ?? "human",
      fields.agentType ?? null,
      fields.hostUserId ?? null,
      fields.createdBy ?? null,
      JSON.stringify({ capabilities: ["entity.create"] }),
    ]
  );
}

async function addKey(userId: string, name: string, linked = OWNER) {
  const id = randomUUID();
  await h.client!.query(
    `insert into api_keys
       (id, user_id, linked_user_id, key_name, key_prefix, key_hash, key_type,
        scope, is_active, usage_count, created_at)
     values ($1, $2, $3, $4, 'synap_user_', $5, 'user_pat',
        '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, userId, linked, name, `hash-${id}`]
  );
  return id;
}

async function grant(keyId: string, principal: string, permissions: string[]) {
  await repo().attach({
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

async function livePerms(keyId: string): Promise<string[]> {
  const reach = (await repo().reachForKeys([keyId])).get(keyId);
  return (reach?.grants ?? []).flatMap((g) => [...g.permissions]);
}

const narrow = (permissions: string[]): KeyGrant => ({
  scopes: [{ permissions }] as unknown as KeyGrant["scopes"],
  clientId: null,
});

async function refusals(keyId: string) {
  return (
    await h.client!.query<{
      permissions: string[];
      count: number;
      door: string;
    }>(
      `select permissions, count, door from access_refusals
       where api_key_id = $1 order by permissions_key`,
      [keyId]
    )
  ).rows;
}

async function openRequests(keyId: string) {
  return (
    await h.client!.query<{ id: string; permissions: string[] }>(
      `select id, permissions from access_requests
       where api_key_id = $1 and status = 'open'`,
      [keyId]
    )
  ).rows;
}

/** A fresh Mac (computer) hosting claude-code, both owned by OWNER. */
async function world() {
  const mac = `mac-${randomUUID()}`;
  const agent = `agent-${randomUUID()}`;
  await addUser(mac, {
    userType: "agent",
    agentType: "machine",
    createdBy: OWNER,
    name: "Mac",
  });
  await addUser(agent, {
    userType: "agent",
    agentType: "claude-code",
    hostUserId: mac,
    createdBy: OWNER,
    name: "claude-code",
  });
  const macKey = await addKey(mac, "Mac worker");
  const agentKey = await addKey(agent, "claude-code@Mac");
  await grant(macKey, mac, ["entity.read", "entity.create"]);
  await grant(agentKey, agent, ["entity.read", "entity.create"]);
  const device = randomUUID();
  await h.client!.query(
    `insert into devices (id, owner_user_id, belongs_to, kind, name,
       principal_user_id, connection, capability_reports, labels)
     values ($1, $2, 'person', 'computer', 'Mac', $3, '{"mode":"manual"}',
       '{}', '{}')`,
    [device, OWNER, mac]
  );
  return { mac, agent, macKey, agentKey, device };
}

/** What the request's page showed: sent back with Allow. */
const shownIn = (r: {
  lines: readonly { permission: string }[];
  preview: {
    ceilingRaise: { permissions: readonly string[] } | null;
  } | null;
}) => ({
  permissions: r.lines.map((l) => l.permission),
  computer: [...(r.preview?.ceilingRaise?.permissions ?? [])],
});

const T0 = Date.parse("2026-11-29T08:00:00Z");

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    // The outbox and the session blocks are their migrations': their ids,
    // order and open-row uniqueness are what an owe and a block rely on.
    if (value === schema.eventOutbox || value === schema.sessionBlocks)
      continue;
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  for (const file of ["0502_event_outbox.sql", "0572_session_blocks.sql"]) {
    await h.client!.exec(
      readFileSync(
        resolve(__dirname, "../../../database/migrations", file),
        "utf8"
      )
    );
  }
  // The one-open-request rule is the partial unique index, not the code.
  await h.client!.exec(
    `create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';
     create unique index if not exists access_refusals_key_set_uidx
       on access_refusals (api_key_id, permissions_key);`
  );
  await addUser(OWNER);
  await addUser(ADMIN);
  await addUser(OTHER);
  h.admins.add(ADMIN);
});

beforeEach(() => {
  resetRefusalWindow();
  h.limitVerdict = "granted";
});

/** A session row owned by this person (the refusal marks only its key's own). */
async function sessionOf(userId: string): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into focus_sessions (id, user_id) values ($1, $2)`,
    [id, userId]
  );
  return id;
}

async function lastSession(keyId: string): Promise<string | null> {
  const [row] = (
    await h.client!.query<{ last_session_id: string | null }>(
      `select last_session_id from access_refusals where api_key_id = $1`,
      [keyId]
    )
  ).rows;
  return row?.last_session_id ?? null;
}

describe("the refusal record", () => {
  it("one row per key and permission set, counted; the window counts in memory", async () => {
    const w = await world();
    const note = (permissions: string[], at: number) =>
      noteAccessRefusal({
        keyId: w.macKey,
        permissions,
        door: "synap_list_agents",
        now: at,
      });
    await note(["tool.read", "agent.read"], T0);
    await note(["agent.read", "tool.read"], T0 + 1_000);
    await note(["agent.read", "tool.read"], T0 + 2_000);
    await note(["agent.read", "tool.read"], T0 + REFUSAL_WINDOW_MS + 1);
    await note(["agent.read"], T0);
    expect(await refusals(w.macKey)).toEqual([
      { permissions: ["agent.read"], count: 1, door: "synap_list_agents" },
      {
        permissions: ["agent.read", "tool.read"],
        count: 4,
        door: "synap_list_agents",
      },
    ]);
    // ONE open request for the key, with every permission it lacks.
    const open = await openRequests(w.macKey);
    expect(open).toHaveLength(1);
    expect(open[0]!.permissions).toEqual(["agent.read", "tool.read"]);
  });

  it("records the session the refusal was made in, and a run reads its own (0484)", async () => {
    const w = await world();
    const sid = await sessionOf(OWNER);
    const before = new Date(Date.now() - 60_000);
    await runWithNamedSession(sid, () =>
      noteAccessRefusal({
        keyId: w.macKey,
        permissions: ["agent.read"],
        door: "synap_list_agents",
      })
    );
    const [row] = (
      await h.client!.query<{ last_session_id: string | null }>(
        `select last_session_id from access_refusals where api_key_id = $1`,
        [w.macKey]
      )
    ).rows;
    expect(row!.last_session_id).toBe(sid);
    expect(
      await runRefusedPermissions({ sessionId: sid, startedAt: before })
    ).toEqual(["agent.read"]);
    expect(
      await runRefusedPermissions({
        sessionId: randomUUID(),
        startedAt: before,
      })
    ).toEqual([]);
  });

  it("a second run refused inside the window still reads its own refusal; no session, or another person's, never erases the mark", async () => {
    const w = await world();
    const before = new Date(Date.now() - 60_000);
    const first = await sessionOf(OWNER);
    const second = await sessionOf(OWNER);
    const foreign = await sessionOf(OTHER);
    const now = Date.now();
    const note = (sid: string | null, at: number) => {
      const call = () =>
        noteAccessRefusal({
          keyId: w.macKey,
          permissions: ["agent.read"],
          door: "write",
          now: at,
        });
      return sid ? runWithNamedSession(sid, call) : call();
    };
    await note(first, now);
    // Inside the window: counted in memory, and the second run is marked.
    await note(second, now + 1_000);
    expect(await lastSession(w.macKey)).toBe(second);
    expect(
      await runRefusedPermissions({ sessionId: second, startedAt: before })
    ).toEqual(["agent.read"]);
    // A refusal outside any session, past the window: the mark stays.
    await note(null, now + REFUSAL_WINDOW_MS + 1);
    expect(await lastSession(w.macKey)).toBe(second);
    // A session of another person, named by the caller: never recorded.
    await note(foreign, now + 2 * REFUSAL_WINDOW_MS + 2);
    expect(await lastSession(w.macKey)).toBe(second);
    expect(
      await runRefusedPermissions({ sessionId: foreign, startedAt: before })
    ).toEqual([]);
  });

  it("merges a new permission into the key's one open request", async () => {
    const w = await world();
    const first = await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["agent.read"],
      door: "synap_list_agents",
      now: T0,
    });
    const second = await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["installation.read"],
      door: "synap_list_installations",
      now: T0,
    });
    expect(second).toBe(first);
    const open = await openRequests(w.macKey);
    expect(open).toHaveLength(1);
    expect(open[0]!.permissions).toEqual(["agent.read", "installation.read"]);
  });

  it("an app's key records the refusal but files nothing; a held permission is never asked", async () => {
    const w = await world();
    await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["tool.read"],
      door: "synap_list_tools",
      app: true,
      now: T0,
    });
    expect(await refusals(w.macKey)).toHaveLength(1);
    expect(await openRequests(w.macKey)).toEqual([]);
    const held = await noteAccessRefusal({
      keyId: w.agentKey,
      permissions: ["entity.read"],
      door: "write",
      now: T0,
    });
    expect(held).toBeNull();
    expect(await openRequests(w.agentKey)).toEqual([]);
  });

  it("the write gate's grant rung records what the key holds nowhere, never a place refusal", async () => {
    const w = await world();
    const denial = await runWithCallingKey(w.macKey, () =>
      runWithGrant(narrow(["entity.read"]), () =>
        grantWriteDenial({ subjectType: "workspace", action: "create" })
      )
    );
    expect(denial).toMatch(/does not allow "workspace\.create"/);
    await vi.waitFor(async () =>
      expect((await refusals(w.macKey)).map((r) => r.door)).toEqual(["write"])
    );
  });

  it("the write gate's refusal CARRIES the request it filed, on the FIRST refusal: awaited, no timer (Approvals v2 wave 1)", async () => {
    const w = await world();
    const refuse = () =>
      runWithCallingKey(w.macKey, () =>
        runWithGrant(narrow(["entity.read"]), () =>
          grantWriteDenial({ subjectType: "workspace", action: "create" })
        )
      );
    // The first refusal, with no waiting before it: the request it filed is
    // already in its words.
    const first = await refuse();
    const [open] = await openRequests(w.macKey);
    expect(open).toBeDefined();
    expect(first).toMatch(
      /^This key's grant does not allow "workspace\.create"\./
    );
    expect(first).toContain(
      `Filed a request: ${open!.id}. The person allows it with one approval`
    );
    expect(first).not.toMatch(/full access|Settings|Keys page/i);
    // Refusals made while the first filing is still in flight carry the
    // SAME request, never none (a timer or an unwaited window answered null).
    resetRefusalWindow();
    const w2 = await world();
    const refuse2 = () =>
      runWithCallingKey(w2.macKey, () =>
        runWithGrant(narrow(["entity.read"]), () =>
          grantWriteDenial({ subjectType: "workspace", action: "create" })
        )
      );
    const together = await Promise.all([refuse2(), refuse2(), refuse2()]);
    const [open2] = await openRequests(w2.macKey);
    for (const text of together)
      expect(text).toContain(`Filed a request: ${open2!.id}.`);
  });

  it("a filing that fails never fails the refusal: it names the permission with no link, and the failure is logged", async () => {
    const w = await world();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await h.client!.exec(`ALTER TABLE access_refusals RENAME TO ar_away`);
    try {
      const text = await runWithCallingKey(w.macKey, () =>
        runWithGrant(narrow(["entity.read"]), () =>
          grantWriteDenial({ subjectType: "workspace", action: "create" })
        )
      );
      expect(text).toBe(`This key's grant does not allow "workspace.create".`);
      expect(
        warn.mock.calls.some((c) =>
          String(c[0]).includes("could not file its request")
        )
      ).toBe(true);
    } finally {
      await h.client!.exec(`ALTER TABLE ar_away RENAME TO access_refusals`);
      warn.mockRestore();
    }
  });
});

describe("synap_request_access and the refused MCP read", () => {
  const ctx = (args: Record<string, unknown>) =>
    ({
      toolName: "synap_request_access",
      args,
      userId: OWNER,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    }) as never;
  const body = (r: unknown) =>
    JSON.parse(
      (r as { content: Array<{ text: string }> }).content[0]!.text
    ) as Record<string, unknown>;

  it("a narrow key reaches it, and it files ONE request for the caller's own key", async () => {
    const w = await world();
    expect(
      mcpToolAllowed(
        toolDefinition("synap_request_access")!.access,
        narrow(["entity.read"])
      )
    ).toBe(true);
    const handler = accessHandlers.synap_request_access!;
    const first = body(
      await runWithCallingKey(w.agentKey, () =>
        handler(ctx({ permissions: ["agent.read"], reason: "To list agents" }))
      )
    );
    expect(first).toMatchObject({
      status: "filed",
      permissions: ["agent.read"],
    });
    const again = body(
      await runWithCallingKey(w.agentKey, () =>
        handler(ctx({ permissions: ["agent.read", "tool.read"] }))
      )
    );
    expect(again).toMatchObject({
      status: "merged",
      requestId: first.requestId,
    });
    const held = body(
      await runWithCallingKey(w.agentKey, () =>
        handler(ctx({ permissions: ["entity.read"] }))
      )
    );
    expect(held.status).toBe("held");
    const open = await openRequests(w.agentKey);
    expect(open.map((r) => r.id)).toEqual([first.requestId]);
  });

  it("a refused MCP read records it and names the filed request", async () => {
    const w = await world();
    const toolDefs = [
      { name: "synap_list_installations", annotations: { readOnlyHint: true } },
    ];
    const principal = { grant: narrow(["entity.read"]) };
    const refusal = toolCallRefusal(
      "synap_list_installations",
      toolDefs,
      principal
    );
    expect(refusal).toContain("synap_request_access");
    // The refusal also names the request's review page, built like
    // `synap_request_access`'s `reviewUrl`, so the agent has a link to hand.
    const envKeys = ["PUBLIC_URL", "POD_ADMIN_URL", "POD_ADMIN_DOMAIN"];
    const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    for (const k of envKeys) delete process.env[k];
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    let said = "";
    try {
      said = await refusalWithRequest({
        refusal: refusal!,
        toolName: "synap_list_installations",
        principal,
        keyId: w.macKey,
      });
    } finally {
      for (const k of envKeys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
    const [open] = await openRequests(w.macKey);
    expect(open!.permissions).toEqual(["installation.read"]);
    expect(said).toContain(
      `Filed a request: ${open!.id}. The person allows it with one approval at https://admin.alice.pod.synap.live/access/requests/${open!.id}, and this same key gets it (no new key).`
    );
    expect(said).toContain("'installation.read'");
  });
});

describe("access.requests", () => {
  async function filed(keyId: string, permissions: string[]) {
    await noteAccessRefusal({
      keyId,
      permissions,
      door: "synap_list_agents",
      now: Date.now(),
    });
    const [open] = await openRequests(keyId);
    return open!.id;
  }

  it("Allow widens the SAME key in place: no new key", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read", "tool.read"]);
    const read = await as(OWNER).requests.get({ id });
    expect(read).toMatchObject({
      status: "open",
      key: { id: w.macKey, name: "Mac worker", ended: false },
      holder: { kind: "computer", id: w.mac, name: "Mac" },
      missing: ["agent.read", "tool.read"],
    });
    expect(read.lines.map((l) => [l.permission, l.area, l.level])).toEqual([
      ["agent.read", "agents", "see"],
      ["tool.read", "agents", "see"],
    ]);
    expect(read.refusals).toMatchObject({ count: 1 });
    expect(read.preview?.ceilingRaise).toBeNull();
    expect(read.preview?.described).toEqual(
      expect.arrayContaining([{ key: "addSee", areas: ["agents"] }])
    );
    const keysBefore = (
      await h.client!.query(`select id from api_keys where user_id = $1`, [
        w.mac,
      ])
    ).rows;

    const res = await allowAs(OWNER, { id });
    expect(res.status).toBe("applied");
    expect(res.request).toMatchObject({ status: "allowed", missing: [] });
    // The key keeps what it had (stored as `entity.*.read`) and gains these.
    const after = await livePerms(w.macKey);
    expect(after).toEqual(expect.arrayContaining(["agent.read", "tool.read"]));
    expect(after).toHaveLength(4);
    const keysAfter = (
      await h.client!.query(`select id from api_keys where user_id = $1`, [
        w.mac,
      ])
    ).rows;
    expect(keysAfter).toEqual(keysBefore);
    await expect(allowAs(OWNER, { id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("one approval widens BOTH gates: the key and its agent's limit, so the agent can do what it asked (ticket 3b7d2b)", async () => {
    const w = await world();
    const caps = async () =>
      (
        await h.client!.query<{ caps: string[] }>(
          `select agent_metadata->'capabilities' as caps from users where id = $1`,
          [w.mac]
        )
      ).rows[0]!.caps;
    // The governance gate's own decision (rung 1 reads the stored limit as
    // the resolver does): what this agent may do, asked of the real engine.
    const gate = async (subjectType: string, action: string, kind?: string) =>
      decideAgentPolicy({
        subjectType,
        action,
        agentCapabilities: await caps(),
        subjectKind: kind ?? null,
      });
    // The second gate refuses before: the limit is creating records only.
    expect(await gate("document", "update")).toMatchObject({
      verdict: "deny",
      // AGENT_CAPABILITY_DENIED, spelled out so the negative control loads.
      reasonCode: "AGENT_CAPABILITY_DENIED",
      missingPermission: "document.update",
    });
    expect((await gate("entity", "create", "task")).verdict).not.toBe("deny");
    const id = await filed(w.macKey, ["document.update"]);
    const read = await as(OWNER).requests.get({ id });
    expect(read.missing).toEqual(["document.update"]);

    const res = await allowAs(OWNER, { id });
    expect(res.status).toBe("applied");
    expect(res.request).toMatchObject({ status: "allowed", missing: [] });
    expect(await livePerms(w.macKey)).toContain("document.update");
    // The gate now lets through what it asked, and still lets through what
    // it could already do (whatever spelling the agent editor stores it in).
    expect((await gate("document", "update")).verdict).not.toBe("deny");
    expect((await gate("entity", "create", "task")).verdict).not.toBe("deny");
    expect((await gate("entity", "create")).verdict).not.toBe("deny");
    // ...and nothing it did not ask.
    expect((await gate("document", "delete")).verdict).toBe("deny");
  });

  it("a write the key holds but its agent's limit refuses is still asked, and Allow widens the limit alone", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, ["document.update"]);
    const id = await filed(w.macKey, ["document.update"]);
    const read = await as(OWNER).requests.get({ id });
    expect(read.missing).toEqual(["document.update"]);
    const keyBefore = await livePerms(w.macKey);

    const res = await allowAs(OWNER, { id });
    expect(res.status).toBe("applied");
    expect(res.change).toBeNull();
    expect(await livePerms(w.macKey)).toEqual(
      expect.arrayContaining(keyBefore)
    );
    const [{ caps }] = (
      await h.client!.query<{ caps: string[] }>(
        `select agent_metadata->'capabilities' as caps from users where id = $1`,
        [w.mac]
      )
    ).rows as [{ caps: string[] }];
    // The gate's own decision now lets the agent do what it asked.
    expect(
      decideAgentPolicy({
        subjectType: "document",
        action: "update",
        agentCapabilities: caps,
      }).verdict
    ).not.toBe("deny");
  });

  it("a key its computer holds back: the preview says the limit rises, and Allow needs raiseComputer", async () => {
    const w = await world();
    const id = await filed(w.agentKey, ["agent.read"]);
    const read = await as(ADMIN).requests.get({ id });
    expect(read.preview?.ceilingRaise).toMatchObject({
      computer: { kind: "computer", id: w.mac },
      permissions: ["agent.read"],
    });
    await expect(allowAs(ADMIN, { id })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await livePerms(w.agentKey)).not.toContain("agent.read");
    expect(await livePerms(w.macKey)).not.toContain("agent.read");

    const res = await allowAs(ADMIN, {
      id,
      raiseComputer: true,
      shown: shownIn(read),
    });
    expect(res.status).toBe("applied");
    expect(await livePerms(w.macKey)).toContain("agent.read");
    expect(await livePerms(w.agentKey)).toContain("agent.read");
  });

  it("a read its computer's keys lack is asked for as such, and Allow raises exactly it, so the key keeps it", async () => {
    // `perf.read`: no area names it. `tool.read`: its area is already at See
    // on the computer (it holds `agent.read`), so no area level says it.
    for (const permission of ["perf.read", "tool.read"]) {
      const w = await world();
      await grant(w.macKey, w.mac, [
        "entity.read",
        "entity.create",
        "agent.read",
      ]);
      const id = await filed(w.agentKey, [permission]);
      const read = await as(ADMIN).requests.get({ id });
      expect(read.preview?.ceilingRaise).toMatchObject({
        computer: { kind: "computer", id: w.mac },
        permissions: [permission],
      });
      const macBefore = await livePerms(w.macKey);
      await expect(allowAs(ADMIN, { id })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(await livePerms(w.macKey)).toEqual(macBefore);
      expect((await as(ADMIN).requests.get({ id })).status).toBe("open");

      const res = await allowAs(ADMIN, {
        id,
        raiseComputer: true,
        shown: shownIn(read),
      });
      expect(res.request).toMatchObject({ status: "allowed", missing: [] });
      expect(await livePerms(w.agentKey)).toContain(permission);
      // The computer gains that permission and nothing else.
      expect((await livePerms(w.macKey)).sort()).toEqual(
        [...macBefore, permission].sort()
      );
    }
  });

  it("Allow less asks the same consent for a read its computer's keys lack", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, [
      "entity.read",
      "entity.create",
      "agent.read",
    ]);
    const id = await filed(w.agentKey, ["tool.read", "document.update"]);
    const less = { id, levels: { agents: "see" as const } };
    await expect(allowAs(ADMIN, less)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    const res = await allowAs(ADMIN, {
      ...less,
      raiseComputer: true,
      shown: shownIn(await as(ADMIN).requests.get({ id })),
    });
    expect(res.request.status).toBe("allowed");
    expect(await livePerms(w.agentKey)).toContain("tool.read");
    expect(await livePerms(w.macKey)).not.toContain("document.update");
  });

  it("an Allow that did not reach the key is refused and stays open", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, [
      "entity.read",
      "entity.create",
      "agent.read",
    ]);
    const id = await filed(w.agentKey, ["agent.read"]);
    // The computer's key loses it after the Allow read it (its first write).
    const attachMany = GrantRepository.prototype.attachMany;
    const spy = vi
      .spyOn(GrantRepository.prototype, "attachMany")
      .mockImplementationOnce(async function (this: GrantRepository, rows) {
        spy.mockRestore();
        await attachMany.call(this, [
          {
            apiKeyId: w.macKey,
            principalUserId: w.mac,
            onBehalfOf: OWNER,
            permissions: ["entity.read"],
            expiresAt: null,
            createdBy: OWNER,
          },
        ]);
        return attachMany.call(this, rows);
      });
    await expect(allowAs(ADMIN, { id })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("did not reach its key"),
    });
    expect(await livePerms(w.agentKey)).not.toContain("agent.read");
    expect((await as(ADMIN).requests.get({ id })).status).toBe("open");
  });

  it("an agent held by its stored list keeps the read an Allow gives with a write", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["perf.read", "document.update"]);
    const res = await allowAs(ADMIN, { id });
    expect(res.request).toMatchObject({ status: "allowed", missing: [] });
    expect(await livePerms(w.macKey)).toEqual(
      expect.arrayContaining(["perf.read", "document.update"])
    );
  });

  it("what the computer lacks is read where the key works, and it gains it only there", async () => {
    const w = await world();
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const at = (
      keyId: string,
      principal: string,
      workspaceId: string,
      permissions: string[]
    ) => ({
      apiKeyId: keyId,
      principalUserId: principal,
      onBehalfOf: OWNER,
      permissions,
      workspaceIds: [workspaceId],
      expiresAt: null,
      createdBy: OWNER,
    });
    await repo().attachMany([
      at(w.macKey, w.mac, a!, ["entity.read", "perf.read"]),
      {
        ...at(w.macKey, w.mac, b!, ["entity.read"]),
        workspaceIds: [b!, c!],
      },
    ]);
    await repo().attachMany([at(w.agentKey, w.agent, b!, ["entity.read"])]);
    const id = await filed(w.agentKey, ["perf.read"]);
    const read = await as(ADMIN).requests.get({ id });
    expect(read.preview?.ceilingRaise?.permissions).toEqual(["perf.read"]);

    const res = await allowAs(ADMIN, {
      id,
      raiseComputer: true,
      shown: shownIn(read),
    });
    expect(res.request.status).toBe("allowed");
    const placesOf = async (keyId: string) =>
      ((await repo().reachForKeys([keyId])).get(keyId)?.grants ?? [])
        .filter((g) => g.permissions.includes("perf.read"))
        .flatMap((g) => [...(g.workspaceIds ?? ["anywhere"])])
        .sort();
    expect(await placesOf(w.agentKey)).toEqual([b]);
    expect(await placesOf(w.macKey)).toEqual([a!, b!].sort());
  });

  it("a plain Allow gives the computer exactly what was asked, never the area around it", async () => {
    const w = await world();
    const macBefore = await livePerms(w.macKey);
    const id = await filed(w.agentKey, ["agent.read"]);
    const read = await as(ADMIN).requests.get({ id });
    await allowAs(ADMIN, {
      id,
      raiseComputer: true,
      shown: shownIn(read),
    });
    expect((await livePerms(w.macKey)).sort()).toEqual(
      [...macBefore, "agent.read"].sort()
    );
  });

  it("a request that asks more than the person was shown is not allowed: nothing is written", async () => {
    const w = await world();
    const id = await filed(w.agentKey, ["agent.read"]);
    const shown = shownIn(await as(ADMIN).requests.get({ id }));
    await filed(w.agentKey, ["document.delete"]);
    const before = [await livePerms(w.macKey), await livePerms(w.agentKey)];
    await expect(
      allowAs(ADMIN, { id, raiseComputer: true, shown })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect([await livePerms(w.macKey), await livePerms(w.agentKey)]).toEqual(
      before
    );
    expect((await as(ADMIN).requests.get({ id })).status).toBe("open");
    // A consent names what it was given for.
    await expect(
      as(ADMIN).requests.allow({ id, raiseComputer: true } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("Allow without what was shown is refused, and a list read before a later ask is not allowed", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read"]);
    const before = await livePerms(w.macKey);
    await expect(
      as(OWNER).requests.allow({ id } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A row drawn now, then a later ask merges into the same open request.
    const [row] = await as(OWNER).refused({
      holder: { kind: "device", id: w.device },
    });
    expect(row!.requestPermissions).toEqual(["agent.read"]);
    await filed(w.macKey, ["document.delete"]);
    await expect(
      as(OWNER).requests.allow({
        id,
        shown: { permissions: [...row!.requestPermissions!], computer: [] },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await livePerms(w.macKey)).toEqual(before);
    const rows = await as(OWNER).refused({
      holder: { kind: "device", id: w.device },
    });
    for (const r of rows)
      expect([...r.requestPermissions!].sort()).toEqual([
        "agent.read",
        "document.delete",
      ]);
  });

  it("Allow less raises the computer's areas only as far as was shown", async () => {
    const w = await world();
    const id = await filed(w.agentKey, ["agent.read"]);
    const shown = shownIn(await as(ADMIN).requests.get({ id }));
    const before = [await livePerms(w.macKey), await livePerms(w.agentKey)];
    const allowLess = (areas: { agents?: "see" }) =>
      allowAs(ADMIN, {
        id,
        levels: { agents: "see" },
        raiseComputer: true,
        shown: { ...shown, areas },
      });
    await expect(allowLess({})).rejects.toMatchObject({ code: "CONFLICT" });
    expect([await livePerms(w.macKey), await livePerms(w.agentKey)]).toEqual(
      before
    );
    await allowLess({ agents: "see" });
    expect(await livePerms(w.agentKey)).toContain("agent.read");
  });

  it("Allow is all-or-nothing: where the limit check would propose, the person's Allow still widens the limit in the same act, so the retried write passes (report 0a74701a)", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["document.update"]);
    // The limit check proposes for anyone who is not deciding the request
    // (agent.updateCapabilities is an admin-floor act).
    h.limitVerdict = "propose";
    const res = await allowAs(OWNER, { id });
    expect(res).toMatchObject({
      status: "applied",
      keyChanged: true,
      pendingProposalId: null,
    });
    expect(res.request.status).toBe("allowed");
    expect(await livePerms(w.macKey)).toContain("document.update");
    const [{ caps }] = (
      await h.client!.query<{ caps: string[] }>(
        `select agent_metadata->'capabilities' as caps from users where id = $1`,
        [w.mac]
      )
    ).rows as [{ caps: string[] }];
    // The retry: rung 1 reads the stored limit and no longer refuses it...
    expect(
      decideAgentPolicy({
        subjectType: "document",
        action: "update",
        agentCapabilities: caps,
      }).verdict
    ).not.toBe("deny");
    // ...and nothing beyond what the request named.
    expect(
      decideAgentPolicy({
        subjectType: "document",
        action: "delete",
        agentCapabilities: caps,
      }).verdict
    ).toBe("deny");
    // No second request is left open for the key.
    expect(await openRequests(w.macKey)).toEqual([]);
  });

  it("a caller that is not approving a request still gets a proposal: the limit is not written", async () => {
    const w = await world();
    h.limitVerdict = "propose";
    const widened = await widenAgentLimit({
      agentUserId: w.mac,
      permissions: ["document.update"],
      actorId: OWNER,
      regrantKeys: false,
    });
    expect(widened).toEqual({ status: "proposed", proposalId: LIMIT_PROPOSAL });
    const [{ caps }] = (
      await h.client!.query<{ caps: string[] }>(
        `select agent_metadata->'capabilities' as caps from users where id = $1`,
        [w.mac]
      )
    ).rows as [{ caps: string[] }];
    expect(caps).toEqual(["entity.create"]);
  });

  it("a limit change the person may not make refuses the whole Allow: nothing written", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["document.update"]);
    h.limitVerdict = "deny";
    await expect(allowAs(OWNER, { id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await livePerms(w.macKey)).not.toContain("document.update");
    expect((await as(OWNER).requests.get({ id })).status).toBe("open");
  });

  it("Allow less that never reaches what the computer's limit refuses asks no raise", async () => {
    const w = await world();
    // The computer's key allows seeing agents: only its LIMIT refuses the write.
    await grant(w.macKey, w.mac, ["agent.read"]);
    const id = await filed(w.agentKey, ["agent.read", "document.update"]);
    const res = await allowAs(ADMIN, {
      id,
      levels: { agents: "see" },
    });
    expect(res.status).toBe("applied");
    const perms = await livePerms(w.agentKey);
    expect(perms).toContain("agent.read");
    expect(perms).not.toContain("document.update");
  });

  it("two limit widenings at once both land (no lost update)", async () => {
    const w = await world();
    const results = await Promise.all([
      widenAgentLimit({
        agentUserId: w.mac,
        permissions: ["document.update"],
        actorId: OWNER,
        regrantKeys: false,
      }),
      widenAgentLimit({
        agentUserId: w.mac,
        permissions: ["document.delete"],
        actorId: OWNER,
        regrantKeys: false,
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const [{ caps }] = (
      await h.client!.query<{ caps: string[] }>(
        `select agent_metadata->'capabilities' as caps from users where id = $1`,
        [w.mac]
      )
    ).rows as [{ caps: string[] }];
    for (const action of ["update", "delete"])
      expect(
        decideAgentPolicy({
          subjectType: "document",
          action,
          agentCapabilities: caps,
        }).verdict
      ).not.toBe("deny");
  });

  it("Allow less: the levels the person chose in the editor", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read", "document.update"]);
    const res = await allowAs(OWNER, {
      id,
      levels: { content: "see" },
    });
    expect(res.status).toBe("applied");
    const perms = await livePerms(w.macKey);
    expect(perms).toEqual(expect.arrayContaining(["document.read"]));
    expect(perms).not.toContain("document.update");
    expect(perms).not.toContain("agent.read");
    expect(res.request.status).toBe("allowed");
  });

  it("Dismiss closes it; a refusal does not re-file it, the agent still may", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read"]);
    const out = await as(OWNER).requests.dismiss({ id });
    expect(out.status).toBe("dismissed");
    resetRefusalWindow();
    await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["agent.read"],
      door: "synap_list_agents",
    });
    expect(await openRequests(w.macKey)).toEqual([]);
    const r = await runWithCallingKey(w.macKey, () =>
      accessHandlers.synap_request_access!({
        toolName: "synap_request_access",
        args: { permissions: ["agent.read"] },
        userId: OWNER,
        apiKeyScopes: ["mcp.write"],
      } as never)
    );
    const said = (r as unknown as { content: Array<{ text: string }> })
      .content[0]!.text;
    expect(JSON.parse(said)).toMatchObject({
      status: "filed",
    });
  });

  it("who: the owner and an admin decide; another member learns nothing; a key is refused", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read"]);
    expect((await as(OWNER).requests.list()).map((r) => r.id)).toContain(id);
    expect((await as(ADMIN).requests.list()).map((r) => r.id)).toContain(id);
    expect((await as(OTHER).requests.list()).map((r) => r.id)).not.toContain(
      id
    );
    await expect(as(OTHER).requests.get({ id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(allowAs(OTHER, { id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(as(OTHER).requests.dismiss({ id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      as(OWNER, { keyType: "user_pat", apiKeyId: w.macKey }).requests.get({
        id,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(OWNER, { agentUserId: w.agent }).requests.dismiss({ id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(OWNER, { agentUserId: w.agent }).requests.list()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await livePerms(w.macKey)).not.toContain("agent.read");
  });

  it("needs-you reads the open requests for their deciders", async () => {
    const w = await world();
    const id = await filed(w.macKey, ["agent.read"]);
    const read = (viewerId: string) =>
      listOpenAccessRequestRows({
        viewerId,
        isAdmin: async () => h.admins.has(viewerId),
        limit: 100,
      });
    expect((await read(OWNER)).map((r) => r.id)).toContain(id);
    // Who decides (founder, 17 Dec 2026): the person the key works for holds
    // `agent.read`, so the request is theirs alone, not every admin's.
    expect((await read(ADMIN)).map((r) => r.id)).not.toContain(id);
    expect((await read(OTHER)).map((r) => r.id)).not.toContain(id);
    const row = (await read(OWNER)).find((r) => r.id === id)!;
    expect(row).toMatchObject({ keyName: "Mac worker", holderName: "Mac" });
    const signal = signalFromAccessWiden(row);
    expect(signal).toMatchObject({
      kind: "access-request",
      class: "access",
      target: { kind: "access-request", id },
      access: { subject: "api_key", name: "Mac worker", from: "Mac" },
    });
  });
});

describe("who decides a request: the person if they hold it, else the admin (founder, 17 Dec 2026)", () => {
  const read = (viewerId: string) =>
    listOpenAccessRequestRows({
      viewerId,
      isAdmin: async () => h.admins.has(viewerId),
      limit: 100,
    });

  it("a member's key asking for what only an admin holds (health.read) goes to the admins, and the member cannot allow it", async () => {
    // The computer's own key (no computer above it to hold it back; an agent
    // it hosts is also bounded by the computer's limit, pinned elsewhere).
    const w = await world();
    await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["health.read"],
      door: "pod_health.read_section",
      now: Date.now(),
    });
    const [open] = await openRequests(w.macKey);
    expect(open!.permissions).toEqual(["health.read"]);
    expect((await read(ADMIN)).map((r) => r.id)).toContain(open!.id);
    expect((await read(OWNER)).map((r) => r.id)).not.toContain(open!.id);
    await expect(allowAs(OWNER, { id: open!.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await livePerms(w.macKey)).not.toContain("health.read");
    // The admin allows it: the same key gets it.
    await allowAs(ADMIN, { id: open!.id });
    expect(await livePerms(w.macKey)).toContain("health.read");
  });

  it("an admin's own agent asking for health.read is the admin's to decide (they hold it)", async () => {
    const agent = `agent-${randomUUID()}`;
    await addUser(agent, {
      userType: "agent",
      agentType: "claude-code",
      createdBy: ADMIN,
    });
    const key = await addKey(agent, "admin's agent", ADMIN);
    await grant(key, agent, ["entity.read"]);
    await noteAccessRefusal({
      keyId: key,
      permissions: ["health.read"],
      door: "pod_health.read_section",
      now: Date.now(),
    });
    const [open] = await openRequests(key);
    expect((await read(ADMIN)).map((r) => r.id)).toContain(open!.id);
    expect((await read(OWNER)).map((r) => r.id)).not.toContain(open!.id);
  });
});

describe("access.refused — Refused lately", () => {
  it("a device reads its computer's refusals, with the open request; an allowed one leaves", async () => {
    const w = await world();
    await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["agent.read", "tool.read"],
      door: "synap_list_agents",
    });
    const rows = await as(OWNER).refused({
      holder: { kind: "device", id: w.device },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: { id: w.macKey, name: "Mac worker" },
      missing: ["agent.read", "tool.read"],
      count: 1,
      door: "synap_list_agents",
    });
    expect(rows[0]!.requestId).toBeTruthy();
    await expect(
      as(OTHER).refused({ holder: { kind: "device", id: w.device } })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await allowAs(OWNER, { id: rows[0]!.requestId! });
    expect(
      await as(OWNER).refused({ holder: { kind: "device", id: w.device } })
    ).toEqual([]);
  });
});

describe("one limit per AI (founder decision 5): on a folded pod, Allow widens ONE thing", () => {
  const capsOf = async (id: string) =>
    (
      await h.client!.query<{ caps: string[] }>(
        `select agent_metadata->'capabilities' as caps from users where id = $1`,
        [id]
      )
    ).rows[0]!.caps;
  const fileFor = async (keyId: string, permissions: string[]) => {
    await noteAccessRefusal({
      keyId,
      permissions,
      door: "synap_list_agents",
      now: Date.now(),
    });
    const [open] = await openRequests(keyId);
    return open!.id;
  };
  // The gate's own decision, on the limit the resolver reads (`readAgentLimit`).
  const gate = async (agentId: string, subjectType: string, action: string) =>
    decideAgentPolicy({
      subjectType,
      action,
      agentCapabilities: (
        await readAgentLimit(
          h.db as Parameters<typeof readAgentLimit>[0],
          agentId,
          { capabilities: await capsOf(agentId) }
        )
      ).permissions,
    });

  let folded: Awaited<ReturnType<typeof world>>;
  let held: Awaited<ReturnType<typeof world>>;
  let chooser: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    folded = await world();
    held = await world();
    chooser = await world();
    // A key widened past its list before the fold (the Keys page): held.
    await grant(held.macKey, held.mac, ["document.update"]);
    // The same for an AI hosted on a computer (the chooser's case).
    await grant(chooser.agentKey, chooser.agent, ["document.update"]);
    const fold = await foldAgentLimitsIntoGrants(
      h.db as Parameters<typeof foldAgentLimitsIntoGrants>[0]
    );
    expect(fold.heldByCapabilities).toContain(held.mac);
    expect(fold.heldByCapabilities).toContain(chooser.agent);
    expect(fold.heldByCapabilities).not.toContain(folded.mac);
  });
  afterAll(async () => {
    await h.client!.exec(
      `update pod_settings set settings = settings - 'agentLimitFold'`
    );
  });

  it("the key's grant widens and the stored list does not: the gate lets it through", async () => {
    expect((await gate(folded.mac, "document", "update")).verdict).toBe("deny");
    const id = await fileFor(folded.macKey, ["document.update"]);
    const read = await as(OWNER).requests.get({ id });
    expect(read.missing).toEqual(["document.update"]);
    const capsBefore = await capsOf(folded.mac);

    const res = await allowAs(OWNER, { id });
    expect(res.status).toBe("applied");
    expect(res.request).toMatchObject({ status: "allowed", missing: [] });
    expect(await livePerms(folded.macKey)).toContain("document.update");
    // ONE store: the list is exactly what it was.
    expect(await capsOf(folded.mac)).toEqual(capsBefore);
    expect((await gate(folded.mac, "document", "update")).verdict).not.toBe(
      "deny"
    );
    expect((await gate(folded.mac, "document", "delete")).verdict).toBe("deny");
  });

  it("an agent the fold left on its list: Allow still widens that list, so the approval changes something", async () => {
    expect((await gate(held.mac, "document", "update")).verdict).toBe("deny");
    const id = await fileFor(held.macKey, ["document.update"]);
    expect((await as(OWNER).requests.get({ id })).missing).toEqual([
      "document.update",
    ]);
    const res = await allowAs(OWNER, { id });
    expect(res.status).toBe("applied");
    expect(await capsOf(held.mac)).toContain("document.update");
    expect((await gate(held.mac, "document", "update")).verdict).not.toBe(
      "deny"
    );
  });

  it("a held AI is a needs-you row for its owner (never for another member), with its door", async () => {
    const mine = await listHeldAgents({
      viewerId: OWNER,
      isAdmin: async () => false,
    });
    expect(mine.rows.map((r) => r.agentUserId)).toContain(chooser.agent);
    const row = mine.rows.find((r) => r.agentUserId === chooser.agent)!;
    expect(signalFromHeldAgent(row)).toMatchObject({
      id: `access:held-agent:${chooser.agent}`,
      kind: "access-request",
      target: { kind: "agent", id: chooser.agent },
      access: { subject: "agent", from: "" },
    });
    const theirs = await listHeldAgents({
      viewerId: OTHER,
      isAdmin: async () => false,
    });
    expect(theirs.rows.map((r) => r.agentUserId)).not.toContain(chooser.agent);
  });

  it("choosing a preset sets its key grant whole and releases the hold: from then on the grant is its one limit", async () => {
    // Held: its key holds document.update, its list refuses it, the gate
    // reads the list.
    expect((await gate(chooser.agent, "document", "update")).verdict).toBe(
      "deny"
    );
    const capsBefore = await capsOf(chooser.agent);
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: chooser.agent },
      change: {
        kind: "grants",
        grants: [{ permissions: ["entity.read", "entity.create"] }],
      },
    });
    expect(res.status).toBe("applied");
    // Exactly the preset: the `document.update` the old key held is gone
    // (a legacy widening is never read as consent).
    expect((await livePerms(chooser.agentKey)).sort()).toEqual([
      "entity.create",
      "entity.read",
    ]);
    expect(await capsOf(chooser.agent)).toEqual(capsBefore);
    expect(
      (
        await readAgentLimitFold(
          h.db as Parameters<typeof readAgentLimitFold>[0]
        )
      )?.heldByCapabilities
    ).not.toContain(chooser.agent);
    // …and is judged: a later key is not judged again against its old list.
    expect(
      (
        await readAgentLimitFold(
          h.db as Parameters<typeof readAgentLimitFold>[0]
        )
      )?.judged
    ).toContain(chooser.agent);
    // Its row leaves needs-you.
    expect(
      (
        await listHeldAgents({ viewerId: OWNER, isAdmin: async () => false })
      ).rows.map((r) => r.agentUserId)
    ).not.toContain(chooser.agent);
    // The gate now reads its key grant: what the preset holds passes, the
    // rest is refused.
    expect((await gate(chooser.agent, "entity", "create")).verdict).not.toBe(
      "deny"
    );
    expect((await gate(chooser.agent, "document", "update")).verdict).toBe(
      "deny"
    );
    // The other held AI is still held (one release names one AI).
    expect(
      (
        await readAgentLimitFold(
          h.db as Parameters<typeof readAgentLimitFold>[0]
        )
      )?.heldByCapabilities
    ).toContain(held.mac);
  });

  it("setting an AI's access writes its pending key too: approved later, it holds the preset, never more", async () => {
    // Not hosted on a computer: no computer clip narrows its keys for it, so
    // only the write itself can bring the pending key down to the preset.
    const agent = `agent-${randomUUID()}`;
    await addUser(agent, {
      userType: "agent",
      agentType: "claude-code",
      createdBy: OWNER,
      name: "claude-code",
    });
    const liveKey = await addKey(agent, "claude-code");
    await grant(liveKey, agent, ["entity.read", "entity.create"]);
    const w = { agent };
    // A second key waiting for an approval (switched off), granted wider.
    const pending = await addKey(w.agent, "claude-code@Mac (pending)");
    await grant(pending, w.agent, [
      "entity.read",
      "entity.create",
      "document.update",
    ]);
    await h.client!.query(
      `update api_keys set is_active = false where id = $1`,
      [pending]
    );
    const res = await as(OWNER).change({
      holder: { kind: "agent", id: w.agent },
      change: {
        kind: "grants",
        grants: [{ permissions: ["entity.read", "entity.create"] }],
      },
    });
    expect(res.status).toBe("applied");
    expect((await livePerms(pending)).sort()).toEqual([
      "entity.create",
      "entity.read",
    ]);
    // The approval comes: the key is live, and the AI (judged at the
    // release) reads what the person chose, not the key's old grant.
    await h.client!.query(
      `update api_keys set is_active = true where id = $1`,
      [pending]
    );
    expect((await gate(w.agent, "document", "update")).verdict).toBe("deny");
    expect((await gate(w.agent, "entity", "create")).verdict).not.toBe("deny");
  });

  it("an AI with no working key has no grant to set: refused, nothing written", async () => {
    const lone = `agent-${randomUUID()}`;
    await addUser(lone, {
      userType: "agent",
      agentType: "claude-code",
      createdBy: OWNER,
    });
    await expect(
      as(OWNER).change({
        holder: { kind: "agent", id: lone },
        change: { kind: "grants", grants: [{ permissions: ["entity.read"] }] },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("one card per missing permission (plan aad5dabc S1)", () => {
  const permissionSlot = {
    kind: "decision",
    label: "Grant capability.run to this run",
    owner: "human",
    blockedReason: "permission",
  } as never;
  const owedCards = (slots: unknown[]) =>
    projectOwedSlots({
      id: "s1",
      goal: "g",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: slots,
    } as never);

  it("folds only the ask of a session this key was refused in; any other permission ask stays a card (check 0)", async () => {
    const w = await world();
    const refused = await sessionOf(OWNER);
    await runWithNamedSession(refused, () =>
      noteAccessRefusal({
        keyId: w.macKey,
        permissions: ["agent.read"],
        door: "synap_list_agents",
      })
    );
    const [open] = await openRequests(w.macKey);
    const read = (sessionId: string, keyId?: string) => {
      const go = () =>
        readFileAskContext({
          userId: OWNER,
          sessionId,
          slots: [permissionSlot],
        });
      return keyId ? runWithCallingKey(keyId, go) : go();
    };
    // The session the key was refused in: folded into its request.
    const here = await read(refused, w.macKey);
    expect(here.openAccessRequestId).toBe(open!.id);
    expect(
      owedCards(
        fileAskList([], [permissionSlot], {
          door: "output_mutations",
          context: here,
        })
      )
    ).toEqual([]);
    // The same key asks a permission question in a session nothing refused
    // there (a governance rule, another need): it stays the person's card.
    const elsewhere = await read(await sessionOf(OWNER), w.macKey);
    expect(elsewhere.openAccessRequestId).toBeUndefined();
    expect(
      owedCards(
        fileAskList([], [permissionSlot], {
          door: "output_mutations",
          context: elsewhere,
        })
      )
    ).toHaveLength(1);
    // Another key, or no key at all (a person in the app): nothing read.
    expect(
      (await read(refused, w.agentKey)).openAccessRequestId
    ).toBeUndefined();
    expect((await read(refused)).openAccessRequestId).toBeUndefined();
  });

  it("the request's card names the run the refusal blocked and the permission", async () => {
    const w = await world();
    const sid = await sessionOf(OWNER);
    await h.client!.query(
      `update focus_sessions set title = $2 where id = $1`,
      [sid, "Soirées collectées pour le 2026-12-20"]
    );
    await runWithNamedSession(sid, () =>
      noteAccessRefusal({
        keyId: w.macKey,
        permissions: ["agent.read"],
        door: "synap_list_agents",
      })
    );
    const [open] = await openRequests(w.macKey);
    const row = (
      await listOpenAccessRequestRows({
        viewerId: OWNER,
        isAdmin: async () => false,
        limit: 100,
      })
    ).find((r) => r.id === open!.id)!;
    expect(row).toMatchObject({
      permissions: ["agent.read"],
      blocked: "Soirées collectées pour le 2026-12-20",
    });
    expect(signalFromAccessWiden(row).title).toMatch(
      /^For "Soirées collectées pour le 2026-12-20", API key "Mac worker" needs: /
    );
  });

  it("an admin deciding a member's request never reads the title of the member's private run", async () => {
    const w = await world();
    const sid = await sessionOf(OWNER);
    await h.client!.query(
      `update focus_sessions set title = $2 where id = $1`,
      [sid, "My private run"]
    );
    // health.read: only an admin decides it (founder, 17 Dec 2026).
    await runWithNamedSession(sid, () =>
      noteAccessRefusal({
        keyId: w.macKey,
        permissions: ["health.read"],
        door: "pod_health.read_section",
      })
    );
    const [open] = await openRequests(w.macKey);
    const row = (
      await listOpenAccessRequestRows({
        viewerId: ADMIN,
        isAdmin: async () => true,
        limit: 100,
      })
    ).find((r) => r.id === open!.id)!;
    expect(row.permissions).toEqual(["health.read"]);
    expect(row.blocked).toBeNull();
    expect(signalFromAccessWiden(row).title).not.toContain("My private run");
  });

  it("Allow runs its once-only step for the ONE Allow that closed the request", async () => {
    const w = await world();
    await noteAccessRefusal({
      keyId: w.macKey,
      permissions: ["agent.read"],
      door: "synap_list_agents",
    });
    const [open] = await openRequests(w.macKey);
    let ran = 0;
    const allow = () =>
      allowAccessRequest({
        id: open!.id,
        actorId: OWNER,
        shown: { permissions: ["agent.read"], computer: [] },
        onAllowed: async () => {
          ran += 1;
        },
      });
    await Promise.allSettled([allow(), allow()]);
    expect(ran).toBe(1);
  });

  describe("Allow's re-run", () => {
    const automation = async (
      fields: { status?: string; triggerType?: string } = {}
    ) => {
      const id = randomUUID();
      await h.client!.query(
        `insert into automations (id, name, created_by, trigger_type, status)
         values ($1, $2, $3, $4, $5)`,
        [
          id,
          `Nightly ${id}`,
          OWNER,
          fields.triggerType ?? "cron",
          fields.status ?? "active",
        ]
      );
      return id;
    };
    // One refusal row per key and permission set keeps the LAST session it
    // was made in: each run here is refused its own set, so all are read.
    const failedRun = async (
      keyId: string,
      automationId: string,
      startedAt: string,
      permissions: string[],
      error = `${REFUSED_RUN_LEAD} run tools (capability.run). Allow it from the access request waiting for you, then run it again.`
    ) => {
      const runId = randomUUID();
      await h.client!.query(
        `insert into automation_runs (id, automation_id, status, started_at)
         values ($1, $2, 'failed', $3)`,
        [runId, automationId, startedAt]
      );
      const sid = await sessionOf(OWNER);
      await h.client!.query(
        `update focus_sessions set metadata = $2::jsonb where id = $1`,
        [sid, JSON.stringify({ automationRunId: runId })]
      );
      await h.client!.query(
        `insert into playbook_runs (id, playbook_id, session_id, executor, status, error, created_by, started_at)
         values ($1, $2, $3, 'is-agent', 'failed', $4, $5, $6)`,
        [randomUUID(), randomUUID(), sid, error, OWNER, startedAt]
      );
      resetRefusalWindow();
      await runWithNamedSession(sid, () =>
        noteAccessRefusal({ keyId, permissions, door: "synap_list_agents" })
      );
      return runId;
    };
    const rerun = async (keyId: string) => {
      const [open] = await openRequests(keyId);
      const triggered: unknown[] = [];
      await rerunBlockedAutomations({
        requestId: open!.id,
        trigger: async (t) => {
          triggered.push(t);
          return { status: "triggered", runId: "r1" };
        },
      });
      return triggered;
    };

    it("runs the latest refused run per automation, never one a newer run followed", async () => {
      const w = await world();
      const blocked = await automation();
      // Two refused runs of it: only the newest runs again.
      await failedRun(w.macKey, blocked, "2026-12-19T02:00:00Z", ["tool.read"]);
      await failedRun(w.macKey, blocked, "2026-12-20T02:00:00Z", [
        "agent.read",
      ]);
      const followed = await automation();
      await failedRun(w.macKey, followed, "2026-12-19T02:00:00Z", [
        "agent.read",
        "tool.read",
      ]);
      await h.client!.query(
        `insert into automation_runs (id, automation_id, status, started_at)
         values ($1, $2, 'completed', '2026-12-20T03:00:00Z')`,
        [randomUUID(), followed]
      );
      expect(await rerun(w.macKey)).toEqual([{ id: blocked }]);
    });

    it("leaves failed a run that failed for another reason, a paused or draft automation, and an event-fired one", async () => {
      const w = await world();
      const otherReason = await automation();
      await failedRun(
        w.macKey,
        otherReason,
        "2026-12-20T02:00:00Z",
        ["agent.read"],
        "This run's turn broke before any AI model answered it."
      );
      const paused = await automation({ status: "paused" });
      await failedRun(w.macKey, paused, "2026-12-20T02:00:00Z", ["tool.read"]);
      const draft = await automation({ status: "draft" });
      await failedRun(w.macKey, draft, "2026-12-20T02:00:00Z", [
        "agent.read",
        "tool.read",
      ]);
      const onEvent = await automation({ triggerType: "event" });
      await failedRun(w.macKey, onEvent, "2026-12-20T02:00:00Z", [
        "entity.update",
      ]);
      expect(await rerun(w.macKey)).toEqual([]);
    });
  });
});

describe("a session refused access is blocked until the person decides", () => {
  const decidedFacts = async (requestId: string) =>
    (
      await h.client!.query<{ payload: { data: Record<string, unknown> } }>(
        `select payload from event_outbox
          where type = 'access_request.decided.completed'
            and payload -> 'data' ->> 'requestId' = $1`,
        [requestId]
      )
    ).rows.map((r) => r.payload.data);
  // The built-in rule's own effect (the job that runs it is proven by
  // `converted-notice-reactors.pglite.test.ts`).
  const hear = async (data: Record<string, unknown>) => {
    const writes = await liftAccessBlockReactionEffect.planFact!(
      { data, userId: OWNER } as never,
      {} as never
    );
    for (const w of writes) {
      await liftAccessBlockReactionEffect.apply(w, {} as never);
    }
  };
  const liftedCauses = async (sessionId: string) =>
    (
      await h.client!.query<{ lifted_cause: string | null }>(
        `select lifted_cause from session_blocks where session_id = $1`,
        [sessionId]
      )
    ).rows.map((r) => r.lifted_cause);

  beforeAll(() => registerSessionRefusalBlocker(raiseAccessBlock));
  afterAll(() => registerSessionRefusalBlocker(null));

  async function refused() {
    const w = await world();
    const sid = await sessionOf(OWNER);
    const note = () =>
      runWithNamedSession(sid, () =>
        noteAccessRefusal({
          keyId: w.agentKey,
          permissions: ["agent.read"],
          door: "synap_list_agents",
        })
      );
    const id = (await note())!;
    return { ...w, sid, id, note };
  }

  it("Allow lifts the block; a repeated refusal and a redelivered decision change nothing", async () => {
    const r = await refused();
    const [block] = await readOpenBlocks([r.sid]);
    expect(block).toMatchObject({
      what: "access_refused",
      agentUserId: r.agent,
      liftedBy: "person",
      fix: { door: "access-request:allow", ref: r.id },
    });
    expect("reason" in block!.why && block!.why.reason).toContain(
      "Access refused"
    );
    resetRefusalWindow();
    await r.note();
    expect(await readOpenBlocks([r.sid])).toHaveLength(1);

    // Its computer lacks the permission too: the Allow raises its limit.
    await allowAs(OWNER, {
      id: r.id,
      raiseComputer: true,
      shown: shownIn(await as(OWNER).requests.get({ id: r.id })),
    });
    const [fact] = await decidedFacts(r.id);
    expect(fact).toMatchObject({ status: "allowed", decidedByUserId: OWNER });
    await hear(fact!);
    await hear(fact!);
    expect(await readOpenBlocks([r.sid])).toEqual([]);
    expect(await liftedCauses(r.sid)).toEqual(["door_used"]);
  });

  it("Not now lifts it too: its door is gone", async () => {
    const r = await refused();
    await as(OWNER).requests.dismiss({ id: r.id });
    const [fact] = await decidedFacts(r.id);
    await hear(fact!);
    expect(await liftedCauses(r.sid)).toEqual(["cleared_by_fact"]);
  });
});
