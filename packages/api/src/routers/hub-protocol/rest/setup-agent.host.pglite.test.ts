/**
 * D1 — `POST /setup/agent` takes the agent's computer from the CALLING key.
 *
 * 12b90604: the CLI calls `/setup/agent` with its computer's key, and the
 * door minted a computer-less agent: its grant was never clipped to the
 * computer's, revoking the computer left it working, and a second computer
 * reused the same principal.
 *
 * Driven on PGlite through the REAL route, the real device door (the
 * computer's key is collected, not hand-made) and the real revoke cascade.
 * Stubbed: audit, side effects, the governance verdict of the device
 * approval, and the `agent/connect` proposal filer.
 *
 * Pinned:
 *   - a computer's key → the agent's `host_user_id` is that computer;
 *     revoking the computer revokes the agent's key; a second computer gets
 *     a distinct agent;
 *   - Q-D1: an AI's own key cannot register another AI (403, nothing minted);
 *   - Q-D2: a computer-less agent is adopted onto its person's ONLY
 *     computer, once; with two computers a fresh agent is made instead;
 *   - `/users/me` names the key's holder and its computer;
 *   - 59c75aab: an INSTALLED agent template's type (a third party's) is an engine like
 *     codex: a computer's key connects it with no `asPerson`, one agent per
 *     computer, its grant clipped to the computer's even when `asPerson` was
 *     asked; without the template it is refused, and the device door the
 *     same;
 *   - d812debd: an agent's FIRST key lists its template's tool surface
 *     (`toolProfile` + `toolGroups`) when the connect asks for none; an
 *     explicit `toolProfile` wins; a type whose template names none starts
 *     on `entry`, nothing unlocked;
 *   - 0530 (`synap agents add --as`): one agent per program per computer,
 *     and a role is worn only on the person's decision. A computer's key
 *     asking for the engine with a role on the instance whose key already
 *     works mints nothing, revokes nothing and wears nothing: it files an
 *     `agent/wear_role` request (with or without `idempotent`, so an older
 *     CLI never swaps the working key), and the person's approval wears it
 *     (its default when it has none, else one it can also be). Asked with a
 *     new connection, the role rides on its `agent/connect` request.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  connects: [] as Array<Record<string, unknown>>,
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
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../services/agent-connect.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fileAgentConnectProposal: async (args: Record<string, unknown>) => {
    h.connects.push(args);
    return { proposalId: "prop-1" };
  },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import {
  collectDeviceToken,
  createDeviceRequest,
  decideDeviceRequest,
  getDeviceRequest,
  revokeMachine,
} from "../../../services/machine-connect.js";
import { provisionSurfaceAgentKey } from "../../../services/agent-identity-service.js";
import { approvePendingAgentKey } from "../../../services/agent-connect.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerDeviceRoutes } from "./device.js";
import { registerSetupRoutes } from "./setup.js";
import { registerUsersRoutes } from "./users.js";
import { officialAgentDutiesSeedSql } from "../../../__tests__/agent-duties-seed.js";
import { proposalExecRegistry } from "../../proposals/execution-registry.js";
import { registerAgentExecutors } from "../../proposals/executors/agent.js";

const ONE = "human-one-computer";
const TWO = "human-two-computers";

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
        : c.hasDefault &&
            c.default !== undefined &&
            typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : c.default}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

/** A computer of `person`, through the real device door: its key + agents. */
async function connectComputer(
  person: string,
  hostname: string,
  agents: string[] = []
) {
  const res = await createDeviceRequest({
    clientName: "synap-cli",
    hostname,
    platform: "linux",
    agents,
    requesterIp: "203.0.113.7",
    userAgent: "synap-cli/1",
    podAdminOrigin: "https://admin.pod.test",
  });
  const view = await getDeviceRequest({
    userCode: res.user_code,
    personId: person,
  });
  await decideDeviceRequest({
    requestId: view.requestId,
    userCode: res.user_code,
    personId: person,
    decision: "approve",
    agents,
    computerName: hostname,
  });
  const got = await collectDeviceToken({ deviceCode: res.device_code });
  if (!got.ok) throw new Error(got.error);
  return got.body;
}

function app() {
  const a = new OpenAPIHono();
  a.use("*", hubAuthMiddleware as never);
  registerSetupRoutes(a as never);
  registerUsersRoutes(a as never);
  registerDeviceRoutes(a as never);
  return a;
}

const setupAgent = (bearer: string, agentType: string) =>
  app().request("/setup/agent", {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ agentType, instanceId: `inst-${agentType}` }),
  });

const userRow = async (id: string) =>
  (
    await q<{ id: string; host_user_id: string | null }>(
      `select id, host_user_id from users where id = $1`,
      [id]
    )
  )[0];

const liveKeysOf = (userId: string) =>
  q<{ id: string }>(
    `select id from api_keys where user_id = $1 and revoked_at is null`,
    [userId]
  );

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  for (const id of [ONE, TWO]) {
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [id]
    );
    // Their keys work while they hold a place on the pod.
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [id]
    );
  }
}, 120_000);

describe("POST /setup/agent with a computer's key (D1)", () => {
  it("the agent runs on that computer; revoking the computer revokes it; another computer gets its own", async () => {
    const devbox = await connectComputer(TWO, "devbox");
    const res = await setupAgent(devbox.computer.apiKey, "codex");
    expect(res.status).toBe(200);
    const { agentUserId } = (await res.json()) as { agentUserId: string };
    expect((await userRow(agentUserId))!.host_user_id).toBe(devbox.computer.id);
    expect(await liveKeysOf(agentUserId)).toHaveLength(1);

    const laptop = await connectComputer(TWO, "laptop");
    const res2 = await setupAgent(laptop.computer.apiKey, "codex");
    expect(res2.status).toBe(200);
    const second = ((await res2.json()) as { agentUserId: string }).agentUserId;
    expect(second).not.toBe(agentUserId);
    expect((await userRow(second))!.host_user_id).toBe(laptop.computer.id);

    await revokeMachine({ machineUserId: devbox.computer.id, by: TWO });
    expect(await liveKeysOf(agentUserId)).toHaveLength(0);
    // The other computer's agent is untouched.
    expect(await liveKeysOf(second)).toHaveLength(1);
  });

  it("Q-D1: an AI's own key cannot connect another AI — 403, nothing minted", async () => {
    const box = await connectComputer(TWO, "ci-box", ["claude-code"]);
    const aiKey = box.agents[0]!.apiKey;
    const before = await q(`select id from users where agent_type = 'cursor'`);
    const res = await setupAgent(aiKey, "cursor");
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      "AGENT_KEY_CANNOT_REGISTER_AGENTS"
    );
    expect(await q(`select id from users where agent_type = 'cursor'`)).toEqual(
      before
    );
  });
});

describe("Q-D2: a computer-less agent is adopted once, when unambiguous", () => {
  it("one computer: the person's computer-less agent moves onto it, history kept", async () => {
    const old = await provisionSurfaceAgentKey({
      agentType: "raycast",
      createdByUserId: ONE,
      linkedUserId: ONE,
      hostUserId: null,
    });
    expect((await userRow(old.agentUserId))!.host_user_id).toBeNull();

    const only = await connectComputer(ONE, "only-box");
    const res = await setupAgent(only.computer.apiKey, "raycast");
    expect(res.status).toBe(200);
    const { agentUserId } = (await res.json()) as { agentUserId: string };
    expect(agentUserId).toBe(old.agentUserId);
    expect((await userRow(agentUserId))!.host_user_id).toBe(only.computer.id);
  });

  it("two computers: nothing is guessed — a fresh agent, the old one stays computer-less", async () => {
    // TWO already has several computers (the D1 tests above).
    expect(
      await q(
        `select id from users where agent_type = 'machine' and created_by_user_id = $1`,
        [TWO]
      )
    ).not.toHaveLength(1);
    const old = await provisionSurfaceAgentKey({
      agentType: "openwebui",
      createdByUserId: TWO,
      linkedUserId: TWO,
      hostUserId: null,
    });
    const box = await connectComputer(TWO, "another-box");
    const res = await setupAgent(box.computer.apiKey, "openwebui");
    expect(res.status).toBe(200);
    const { agentUserId } = (await res.json()) as { agentUserId: string };
    expect(agentUserId).not.toBe(old.agentUserId);
    expect((await userRow(agentUserId))!.host_user_id).toBe(box.computer.id);
    expect((await userRow(old.agentUserId))!.host_user_id).toBeNull();
  });
});

describe("GET /users/me names the key's holder (D1)", () => {
  it("a hosted agent reads its own id and its computer; a computer reads itself", async () => {
    const box = await connectComputer(ONE, "me-box", ["claude-code"]);
    const agent = box.agents[0]!;
    const me = await app().request("/users/me", {
      headers: { authorization: `Bearer ${agent.apiKey}` },
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      id: string;
      principal: Record<string, unknown> | null;
    };
    // `id` stays the human the agent acts for; the holder rides apart.
    expect(body.id).toBe(ONE);
    expect(body.principal).toMatchObject({
      id: agent.agentUserId,
      kind: "agent",
      hostUserId: box.computer.id,
      hostName: "me-box",
    });

    const asComputer = await app().request("/users/me", {
      headers: { authorization: `Bearer ${box.computer.apiKey}` },
    });
    expect(
      ((await asComputer.json()) as { principal: unknown }).principal
    ).toMatchObject({
      id: box.computer.id,
      kind: "machine",
      hostUserId: box.computer.id,
    });
  });
});

describe("59c75aab: an installed agent template's type is an engine, like codex", () => {
  const THREE = "human-hermes-computers";
  // A third party's program: no official template, so not on the harness
  // floor (Hermes is official since the floor follows the catalog's yaml).
  const TYPE = "acme-agent";
  const ask = (bearer: string, body: Record<string, unknown>) =>
    app().request("/setup/agent", {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const askDevice = (agents: string[]) =>
    app().request("/setup/device", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientName: "synap-cli",
        hostname: "ct112",
        agents,
      }),
    });
  const typeAgents = () =>
    q<{ id: string }>(
      `select id from users where agent_type = $2 and created_by_user_id = $1`,
      [THREE, TYPE]
    );

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [THREE]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [THREE]
    );
  });

  it("not installed: a computer's key is refused a third party's type (no asPerson), nothing made; the device door too", async () => {
    const box = await connectComputer(THREE, "ct112-before");
    const res = await ask(box.computer.apiKey, {
      agentType: TYPE,
      instanceId: "inst-ct112",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      code: string;
      allowedSurfaceTypes: string[];
    };
    expect(body.code).toBe("SURFACE_AGENT_TYPE_REQUIRED");
    expect(body.allowedSurfaceTypes).toContain("codex");
    expect(body.allowedSurfaceTypes).not.toContain(TYPE);
    // An official template's type is on the floor, installed or not.
    expect(body.allowedSurfaceTypes).toContain("hermes");
    expect(await typeAgents()).toEqual([]);

    const device = await askDevice([TYPE]);
    expect(device.status).toBe(400);
    expect(
      ((await device.json()) as { error_description: string }).error_description
    ).toMatch(/acme-agent is no AI program this pod knows/);
  });

  it("installed: each computer gets its OWN agent of that type on the plain connect path, asPerson ignored, neither key touches the other", async () => {
    await q(
      `insert into agent_templates (slug, name, harness, aliases, worker, tried, practices, metadata)
       values ('acme/acme-agent', 'Acme Agent', $1, '[]'::jsonb, true, false, '{"skills":[]}'::jsonb, '{}'::jsonb)`,
      [TYPE]
    );
    const mac = await connectComputer(THREE, "mac");
    const ct112 = await connectComputer(THREE, "ct112");

    h.connects.length = 0;
    const onMac = await ask(mac.computer.apiKey, {
      agentType: TYPE,
      instanceId: "inst-mac",
    });
    expect(onMac.status).toBe(200);
    const macAgent = ((await onMac.json()) as { agentUserId: string })
      .agentUserId;

    // What the CLI's custom path sends today (#98): asPerson. An engine type
    // takes the per-computer path anyway.
    const onServer = await ask(ct112.computer.apiKey, {
      agentType: TYPE,
      instanceId: "inst-ct112",
      asPerson: true,
    });
    expect(onServer.status).toBe(200);
    const serverAgent = ((await onServer.json()) as { agentUserId: string })
      .agentUserId;

    expect(serverAgent).not.toBe(macAgent);
    expect((await userRow(macAgent))!.host_user_id).toBe(mac.computer.id);
    expect((await userRow(serverAgent))!.host_user_id).toBe(ct112.computer.id);
    // The plain connect approval, never the presence-gated one.
    expect(h.connects.map((c) => c.asPerson)).toEqual([null, null]);
    expect(await liveKeysOf(macAgent)).toHaveLength(1);
    expect(await liveKeysOf(serverAgent)).toHaveLength(1);

    // The device door connects it with the computer, like codex.
    expect((await askDevice([TYPE, "codex"])).status).toBe(200);
  });

  it("a type no template names still needs asPerson from a computer's key", async () => {
    const box = await connectComputer(THREE, "custom-box");
    const plain = await ask(box.computer.apiKey, {
      agentType: "researcher",
      instanceId: "inst-r",
    });
    expect(plain.status).toBe(400);
    h.connects.length = 0;
    const asked = await ask(box.computer.apiKey, {
      agentType: "researcher",
      instanceId: "inst-r",
      asPerson: true,
    });
    expect(asked.status).toBe(200);
    expect(h.connects[0]?.asPerson).not.toBeNull();
  });
});

describe("d812debd: a template's tool surface is its agents' first key's", () => {
  const FOUR = "human-tool-surface";
  const ask = (bearer: string, body: Record<string, unknown>) =>
    app().request("/setup/agent", {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const keyOf = async (agentUserId: string) => {
    const rows = await q<{ tool_profile: string | null; tool_groups: unknown }>(
      `select tool_profile, tool_groups from api_keys
       where user_id = $1 and revoked_at is null`,
      [agentUserId]
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const connect = async (
    hostname: string,
    body: Record<string, unknown>
  ): Promise<string> => {
    const box = await connectComputer(FOUR, hostname);
    const res = await ask(box.computer.apiKey, body);
    expect(res.status).toBe(200);
    return ((await res.json()) as { agentUserId: string }).agentUserId;
  };
  // `api_keys.tool_groups` is a text[]: pglite returns an array.
  const groups = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v);

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [FOUR]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [FOUR]
    );
    await q(
      `insert into agent_templates (slug, name, harness, aliases, worker, tried, practices, tool_profile, tool_groups, metadata)
       values ('reader-agent', 'Reader Agent', 'reader-agent', '["reader"]'::jsonb, false, true, '{"skills":[]}'::jsonb, 'entry', '["read"]'::jsonb, '{}'::jsonb),
              ('plain-agent', 'Plain Agent', 'plain-agent', '[]'::jsonb, false, true, '{"skills":[]}'::jsonb, null, '[]'::jsonb, '{}'::jsonb)`
    );
  });

  it("none asked: the first key lists the template's profile and groups", async () => {
    const agent = await connect("ts-1", {
      agentType: "reader-agent",
      instanceId: "inst-ts-1",
    });
    const key = await keyOf(agent);
    expect(key.tool_profile).toBe("entry");
    expect(groups(key.tool_groups)).toEqual(["read"]);
  });

  it("the connect names the template: the same surface", async () => {
    const agent = await connect("ts-2", {
      agentType: "reader-agent",
      instanceId: "inst-ts-2",
      template: "reader-agent",
    });
    expect(groups((await keyOf(agent)).tool_groups)).toEqual(["read"]);
  });

  it("an explicit toolProfile wins over the template's", async () => {
    const agent = await connect("ts-3", {
      agentType: "reader-agent",
      instanceId: "inst-ts-3",
      toolProfile: "builder",
    });
    const key = await keyOf(agent);
    expect(key.tool_profile).toBe("builder");
    expect(groups(key.tool_groups) ?? []).toEqual([]);
  });

  it("a template that names no surface: entry, nothing unlocked, as before", async () => {
    const agent = await connect("ts-4", {
      agentType: "plain-agent",
      instanceId: "inst-ts-4",
    });
    const key = await keyOf(agent);
    expect(key.tool_profile).toBe("entry");
    expect(groups(key.tool_groups) ?? []).toEqual([]);
  });

  it("an agent that already holds a key keeps that key's surface when its template later names one (never widened by the template)", async () => {
    await q(
      `insert into agent_templates (slug, name, harness, aliases, worker, tried, practices, tool_profile, tool_groups, metadata)
       values ('grow-agent', 'Grow Agent', 'grow-agent', '[]'::jsonb, false, true, '{"skills":[]}'::jsonb, null, '[]'::jsonb, '{}'::jsonb)`
    );
    const box = await connectComputer(FOUR, "ts-5");
    const body = { agentType: "grow-agent", instanceId: "inst-ts-5" };
    const first = await ask(box.computer.apiKey, body);
    expect(first.status).toBe(200);
    const agent = ((await first.json()) as { agentUserId: string }).agentUserId;

    // The catalog update now gives this program entry + read.
    await q(
      `update agent_templates set tool_profile = 'entry', tool_groups = '["read"]'::jsonb where slug = 'grow-agent'`
    );
    const again = await ask(box.computer.apiKey, body);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { agentUserId: string }).agentUserId).toBe(
      agent
    );

    const keys = await q<{ tool_profile: string | null; tool_groups: unknown }>(
      `select tool_profile, tool_groups from api_keys where user_id = $1 order by created_at`,
      [agent]
    );
    // A second key WAS minted, and it lists what the first did.
    expect(keys).toHaveLength(2);
    for (const k of keys) {
      expect(k.tool_profile).toBe("entry");
      expect(groups(k.tool_groups) ?? []).toEqual([]);
    }
  });
});

describe("0530: `synap agents add --as` on a computer whose engine already works", () => {
  const FIVE = "human-one-agent-per-program";
  const ADMIN = "human-pod-admin";
  const ask = (bearer: string, body: Record<string, unknown>) =>
    app().request("/setup/agent", {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const roles = async (agentUserId: string) => {
    const [row] = await q<{ agent_role: string | null }>(
      `select agent_role from users where id = $1`,
      [agentUserId]
    );
    const also = await q<{ slug: string }>(
      `select p.slug from agent_personalities ap join personalities p on p.id = ap.personality_id
        where ap.agent_user_id = $1 order by p.slug`,
      [agentUserId]
    );
    return { default: row!.agent_role, also: also.map((a) => a.slug) };
  };
  /** The person approves an `agent/wear_role` request (its executor). */
  const approveWear = async (proposalId: string, userId = FIVE) => {
    const [row] = await q<{
      data: unknown;
      target_id: string;
      status: string;
    }>(`select data, target_id, status from proposals where id = $1`, [
      proposalId,
    ]);
    return proposalExecRegistry.resolveExact("agent/wear_role")!.execute({
      proposal: {
        id: proposalId,
        targetType: "agent",
        targetId: row!.target_id,
        proposalType: "wear_role",
        workspaceId: null,
        subjectUserId: FIVE,
        agentUserId: null,
        data: row!.data,
      },
      payload: row!.data,
      userId,
      input: { proposalId },
      ctx: {},
      deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
    } as never);
  };
  /** A computer with Codex on it, its key on instance `inst-codex`. */
  const boxWithCodex = async (name: string) => {
    const box = await connectComputer(FIVE, name, ["codex"]);
    const codex = box.agents[0]!;
    await q(`update api_keys set instance_id = 'inst-codex' where id = $1`, [
      codex.keyId,
    ]);
    return { box, codex };
  };

  beforeAll(async () => {
    await h.client!.exec(officialAgentDutiesSeedSql());
    for (const id of [FIVE, ADMIN]) {
      await q(
        `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
         values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
        [id]
      );
      await q(
        `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
        [id]
      );
    }
    // ADMIN runs the pod (an owner of the pod-admin space), not FIVE's agents.
    await q(
      `insert into workspaces (id, name, owner_id, system_slug)
       values ('00000000-0000-4000-8000-00000000ad01', 'Pod admin', $1, 'pod-admin')`,
      [ADMIN]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values ('00000000-0000-4000-8000-00000000ad02', '00000000-0000-4000-8000-00000000ad01', $1, 'owner')`,
      [ADMIN]
    );
    registerAgentExecutors();
  });

  it("wears nothing at the key's ask: it files a request, and the person's approval wears it", async () => {
    const { box, codex } = await boxWithCodex("one-agent-box");
    const before = await liveKeysOf(codex.agentUserId);
    expect(before).toHaveLength(1);

    const first = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "reviewer",
      idempotent: true,
    });
    expect(first.status).toBe(200);
    const body = (await first.json()) as {
      alreadyValid?: boolean;
      role?: { slug: string; state: string; proposalId?: string };
    };
    expect(body).toMatchObject({
      agentUserId: codex.agentUserId,
      alreadyValid: true,
      role: { slug: "reviewer", label: "Reviewer", state: "proposed" },
    });
    // Nothing worn at filing: the person decides.
    expect(await roles(codex.agentUserId)).toEqual({ default: null, also: [] });
    const [filed] = await q<{ target_id: string; status: string }>(
      `select target_id, status from proposals where id = $1 and target_type = 'agent' and proposal_type = 'wear_role'`,
      [body.role!.proposalId]
    );
    expect(filed).toEqual({ target_id: codex.agentUserId, status: "pending" });
    // It names the agent on its computer, as a connection request does.
    const [named] = await q<{ data: { reasoning: string } }>(
      `select data from proposals where id = $1`,
      [body.role!.proposalId]
    );
    expect(named!.data.reasoning).toMatch(
      /^Codex on one-agent-box asked from its computer to be Reviewer too\./
    );
    // Asked again before the person decides: the same request, not a second.
    const again = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "reviewer",
      idempotent: true,
    });
    expect(((await again.json()) as typeof body).role?.proposalId).toBe(
      body.role!.proposalId
    );

    await approveWear(body.role!.proposalId!);
    expect(await roles(codex.agentUserId)).toEqual({
      default: "reviewer",
      also: [],
    });
    // A second role, approved: one it can also be; the default is kept.
    const second = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "crm-worker",
      idempotent: true,
    });
    const secondBody = (await second.json()) as typeof body;
    expect(secondBody.role).toMatchObject({ state: "proposed" });
    await approveWear(secondBody.role!.proposalId!);
    expect(await roles(codex.agentUserId)).toEqual({
      default: "reviewer",
      also: ["crm-worker"],
    });
    // Worn already: nothing asked.
    const worn = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "reviewer",
      idempotent: true,
    });
    expect(((await worn.json()) as typeof body).role).toEqual({
      slug: "reviewer",
      label: "Reviewer",
      state: "already",
    });
    // Nothing minted, nothing revoked, no second agent of the engine here.
    expect(await liveKeysOf(codex.agentUserId)).toEqual(before);
    expect(
      await q(
        `select id from users where host_user_id = $1 and agent_type = 'codex'`,
        [box.computer.id]
      )
    ).toEqual([{ id: codex.agentUserId }]);
  });

  it("an older CLI's role ask (no `idempotent`) never swaps the working key: a typed refusal names the request", async () => {
    const { box, codex } = await boxWithCodex("older-cli-box");
    const before = await liveKeysOf(codex.agentUserId);
    const connects = h.connects.length;
    const res = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "reviewer",
    });
    // An older CLI reads `alreadyValid` without a key as a server error: it
    // is told to update, and where the role it asked for waits.
    expect(res.status).toBe(409);
    const refusal = (await res.json()) as {
      code: string;
      error: string;
      role: { state: string; reviewUrl: string };
    };
    expect(refusal).toMatchObject({
      code: "AGENT_ROLE_NEEDS_NEWER_CLI",
      agentUserId: codex.agentUserId,
      role: { slug: "reviewer", state: "proposed" },
    });
    expect(refusal.error).toMatch(/^Update the Synap CLI/);
    expect(refusal.error).toContain(
      `The role was asked of it: approve it at ${refusal.role.reviewUrl}.`
    );
    // No pending key filed: an approval of one would replace this instance's.
    expect(h.connects.length).toBe(connects);
    expect(await liveKeysOf(codex.agentUserId)).toEqual(before);
    const pending = await q(
      `select id from api_keys where user_id = $1 and is_active = false and revoked_at is null`,
      [codex.agentUserId]
    );
    expect(pending).toEqual([]);
    expect(await roles(codex.agentUserId)).toEqual({ default: null, also: [] });
  });

  it("asked with a new connection, the role rides on its approval, never worn at filing", async () => {
    const { box, codex } = await boxWithCodex("new-instance-box");
    const res = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex-other-seat-key",
      role: "reviewer",
      idempotent: true,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      requiresApproval: true,
      role: { slug: "reviewer", label: "Reviewer", state: "on_approval" },
    });
    expect(h.connects.at(-1)).toMatchObject({
      agentUserId: codex.agentUserId,
      role: { slug: "reviewer", label: "Reviewer" },
    });
    expect(await roles(codex.agentUserId)).toEqual({ default: null, also: [] });
  });

  it("only the agent's person approves the role: a pod admin, or anyone else, may not", async () => {
    const { box, codex } = await boxWithCodex("stranger-box");
    const res = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex",
      role: "reviewer",
      idempotent: true,
    });
    const { role } = (await res.json()) as { role: { proposalId: string } };
    for (const who of [ADMIN, ONE])
      await expect(approveWear(role.proposalId, who)).rejects.toThrow(
        /Only the person this agent belongs to can give it a role/
      );
    expect(await roles(codex.agentUserId)).toEqual({ default: null, also: [] });
  });

  it("a pod admin approving the connection connects it, and files the role for its person", async () => {
    const { box, codex } = await boxWithCodex("admin-approves-box");
    const res = await ask(box.computer.apiKey, {
      agentType: "codex",
      instanceId: "inst-codex-second-key",
      role: "reviewer",
      idempotent: true,
    });
    const { pendingToken } = (await res.json()) as { pendingToken: string };
    // The agent/connect request the door filed (filed by a stub here): it
    // carries the role, as `fileAgentConnectProposal` stores it.
    expect(h.connects.at(-1)).toMatchObject({
      keyId: pendingToken,
      role: { slug: "reviewer", label: "Reviewer" },
    });
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, data, created_by)
       values (gen_random_uuid(), 'agent', $1, 'connect', 'pending', $2::jsonb, $3)`,
      [
        codex.agentUserId,
        JSON.stringify({
          agentUserId: codex.agentUserId,
          keyId: pendingToken,
          requests: [],
          asked: [],
          role: { slug: "reviewer", label: "Reviewer" },
        }),
        FIVE,
      ]
    );
    expect(
      await approvePendingAgentKey({
        keyId: pendingToken,
        approverId: ADMIN,
        presenceChecked: "applyProposalApproval",
      })
    ).toBe("approved");
    // Connected, and nothing worn on the admin's say.
    expect(await roles(codex.agentUserId)).toEqual({ default: null, also: [] });
    const filed = await q<{
      created_by: string;
      status: string;
      data: { role: { slug: string }; reasoning: string };
    }>(
      `select created_by, status, data from proposals where target_type = 'agent' and proposal_type = 'wear_role' and target_id = $1`,
      [codex.agentUserId]
    );
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({
      created_by: FIVE,
      status: "pending",
      data: { role: { slug: "reviewer" } },
    });
    // It names the agent on its computer, and who approved the connection.
    expect(filed[0]!.data.reasoning).toMatch(
      /^A pod admin approved Codex on admin-approves-box's connection/
    );
    // Its person's own approval then wears it.
    const [wear] = await q<{ id: string }>(
      `select id from proposals where target_type = 'agent' and proposal_type = 'wear_role' and target_id = $1`,
      [codex.agentUserId]
    );
    await approveWear(wear!.id);
    expect(await roles(codex.agentUserId)).toEqual({
      default: "reviewer",
      also: [],
    });
  });
});
