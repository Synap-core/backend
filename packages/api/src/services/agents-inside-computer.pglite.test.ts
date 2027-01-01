/**
 * Agents inside a computer (0395, plan "Computer once, agents inside" rev 3,
 * pod document 31470fd5 §10 tests 1-5) through the REAL device door on
 * PGlite, with 0530's unique index (0395's without the role) applied from
 * the migration file.
 *
 * The 2 Nov incident, pinned: OS user `agent` ran `synap init` on devbox; the
 * page pre-selected "Reconnect devbox" by hostname and approving it revoked
 * the CRM worker's live key and the other seat's computer key.
 *
 *   1. no-cross-rekey — a second seat asking for the same engine is offered
 *      "add", and approving it leaves the running agent's key AND the other
 *      seat's computer key live; the new agent has its own key;
 *   2. two jobs, one engine, one seat: ONE agent wears them (0530: one agent
 *      per program per computer); a concurrent find-or-create of two jobs
 *      resolves to one row, its default one job, the other one it can also be;
 *   3. two seats, same engine, no job coexist;
 *   4. reconnecting ONE agent leaves its siblings' keys and the other seats'
 *      computer keys untouched, and keeps its permission (D6);
 *   5. an older CLI (no seat, no held keys): "add" while the agent's key was
 *      used in the last 24 h, "reconnect" once it was not.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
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
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  approveDecision,
  defaultAgentActions,
  type DeviceRequest,
} from "@synap-core/types/device";
import {
  collectDeviceToken,
  createDeviceRequest,
  decideDeviceRequest,
  getDeviceRequest,
  resetDeviceCodeMissesForTests,
} from "./machine-connect.js";
import {
  findOrCreateServiceAgentUser,
  wearDecidedRole,
} from "./agent-identity-service.js";
import {
  officialAgentDutiesSeedSql,
  podDutySql,
} from "../__tests__/agent-duties-seed.js";

const HUMAN = "human-seats";
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = join(
  here,
  "../../../database/migrations/0530_one_agent_per_program_per_computer.sql"
);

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

type Start = Partial<Parameters<typeof createDeviceRequest>[0]>;
const start = (hostname: string, over: Start = {}) =>
  createDeviceRequest({
    clientName: "synap-cli",
    hostname,
    platform: "linux",
    agents: ["claude-code"],
    requesterIp: "203.0.113.7",
    userAgent: "synap-cli/2",
    podAdminOrigin: "https://admin.pod.test",
    ...over,
  });

/** The read as a surface gets it (JSON: dates are ISO strings). */
const read = async (userCode: string): Promise<DeviceRequest> =>
  JSON.parse(
    JSON.stringify(await getDeviceRequest({ userCode, personId: HUMAN }))
  );

/** Approve exactly what the page sends with its defaults untouched. */
async function approvePageDefaults(
  res: { user_code: string },
  reuseComputerId: string | null
) {
  const req = await read(res.user_code);
  const decision = approveDecision(req, res.user_code, {
    agents: [],
    actions: defaultAgentActions(req, reuseComputerId),
    reuseComputerId,
    computerName: req.hostname,
  });
  await decideDeviceRequest({ ...decision, personId: HUMAN });
  return req;
}

async function collect(deviceCode: string) {
  await q(`update device_auth_requests set last_polled_at = null`);
  const got = await collectDeviceToken({ deviceCode });
  if (!got.ok) throw new Error(`collect: ${got.error}`);
  return got.body;
}

const keyRow = async (id: string) =>
  (
    await q<{ revoked_at: Date | null; is_active: boolean }>(
      `select revoked_at, is_active from api_keys where id = $1`,
      [id]
    )
  )[0]!;

const liveKeysOf = async (userId: string) =>
  q<{ id: string; instance_id: string | null }>(
    `select id, instance_id from api_keys
      where user_id = $1 and revoked_at is null and is_active = true`,
    [userId]
  );

/**
 * A computer paired before seats, like devbox on 2 Nov: one agent with no
 * seat (the CRM worker, 7455fd94) whose key is in use NOW, and the computer
 * key held by seat `antoine`.
 */
async function devboxBeforeSeats(hostname: string) {
  const res = await start(hostname);
  await decideDeviceRequest({
    requestId: (await read(res.user_code)).requestId,
    userCode: res.user_code,
    personId: HUMAN,
    decision: "approve",
  });
  const body = await collect(res.device_code);
  const machineId = body.computer.id;
  const crm = body.agents[0]!;
  await q(
    `update api_keys set instance_id = $2, instance_label = 'antoine', last_used_at = now()
      where id = $1`,
    [body.computer.keyId, `seat-antoine-${hostname}`.padEnd(24, "0")]
  );
  await q(`update api_keys set last_used_at = now() where id = $1`, [
    crm.keyId,
  ]);
  return {
    machineId,
    crmAgentId: crm.agentUserId,
    crmKeyId: crm.keyId,
    antoineComputerKeyId: body.computer.keyId,
  };
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The agent place index (0530: person, engine, computer, seat; 0395's
  // identity index without the role), as the migration writes it (absent on
  // a branch without the migration: the identity tests then fail).
  if (existsSync(MIGRATION))
    await h.client!.exec(readFileSync(MIGRATION, "utf8"));
  // What the plain DDL above leaves out: agent_personalities' primary key
  // (0506), the target a concurrent wear's ON CONFLICT DO NOTHING meets.
  await h.client!.exec(
    `create unique index if not exists agent_personalities_pk on agent_personalities (agent_user_id, personality_id);`
  );
  // The duty catalog (0469): the official duties, and the dev worker's
  // value as 0469 backfills it (a pod-local duty, same slug).
  await h.client!.exec(officialAgentDutiesSeedSql());
  await h.client!.exec(podDutySql("dev-worker", "Dev worker"));
  await q(
    `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
     values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
    [HUMAN]
  );
  // Their keys work while they hold a place on the pod.
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [HUMAN]
  );
}, 120_000);

beforeEach(() => {
  resetDeviceCodeMissesForTests();
});

describe("1. no-cross-rekey: a second OS user adds its own agent", () => {
  it("is offered 'add', and approving it re-keys nobody else", async () => {
    const devbox = await devboxBeforeSeats("devbox-1");

    // OS user `agent` runs `synap init` on devbox.
    const res = await start("devbox-1", {
      seat: "agent",
      seatId: "seat-agent-devbox-1-000000",
    });
    const req = await read(res.user_code);
    const computer = req.reusableComputers.find(
      (c) => c.id === devbox.machineId
    );
    // The hostname still finds the computer — but the agent row is "add".
    expect(computer?.recommended).toEqual([
      {
        rowKey: "claude-code:",
        action: "add",
        agentId: null,
        reason: "in-use",
      },
    ]);
    await approvePageDefaults(res, devbox.machineId);
    const body = await collect(res.device_code);

    // The running CRM worker's key and seat antoine's computer key: live.
    expect(await keyRow(devbox.crmKeyId)).toMatchObject({
      revoked_at: null,
      is_active: true,
    });
    expect(await keyRow(devbox.antoineComputerKeyId)).toMatchObject({
      revoked_at: null,
      is_active: true,
    });
    // A NEW agent for seat `agent`, with its own key; the computer reused.
    expect(body.computer.id).toBe(devbox.machineId);
    const added = body.agents[0]!;
    expect(added.agentUserId).not.toBe(devbox.crmAgentId);
    expect(added).toMatchObject({ action: "added", seat: "agent" });
    const [row] = await q<{ host_user_id: string; host_seat: string }>(
      `select host_user_id, host_seat from users where id = $1`,
      [added.agentUserId]
    );
    expect(row).toEqual({ host_user_id: devbox.machineId, host_seat: "agent" });
    expect((await keyRow(added.keyId)).revoked_at).toBeNull();
    // This seat's computer key is its own instance.
    const [ck] = await q<{ instance_id: string; instance_label: string }>(
      `select instance_id, instance_label from api_keys where id = $1`,
      [body.computer.keyId]
    );
    expect(ck).toEqual({
      instance_id: "seat-agent-devbox-1-000000",
      instance_label: "agent",
    });
  });
});

describe("2. two jobs, one engine, one seat", () => {
  it("one agent per program per computer: a second job of the engine names the same agent (0530)", async () => {
    const res = await start("devbox-2", {
      seat: "antoine",
      seatId: "seat-antoine-devbox-2-0000",
      agents: [],
      rows: [
        {
          agentType: "claude-code",
          role: "crm-worker",
          roleLabel: "CRM worker",
        },
        {
          agentType: "claude-code",
          role: "dev-worker",
          roleLabel: "Dev worker",
        },
      ],
    });
    const req = await read(res.user_code);
    // One row per engine: the first row's job is kept.
    expect(req.rows?.map((r) => r.key)).toEqual(["claude-code:crm-worker"]);
    await approvePageDefaults(res, null);
    const body = await collect(res.device_code);
    // A duty never names the agent (30 Nov 2026): it shows beside it, in
    // the catalog's words (the official `crm-worker` is "CRM keeper").
    expect(body.agents.map((a) => [a.role, a.name])).toEqual([
      ["crm-worker", "Claude Code"],
    ]);
    expect(body.agents.map((a) => a.displayName)).toEqual([
      "CRM keeper · Claude Code on devbox-2",
    ]);
    // The second row's duty was not given, and the computer is told so
    // (never dropped in silence): the person gives it on the agent's page.
    expect(body.agents.map((a) => a.notWorn)).toEqual([
      [{ role: "dev-worker", roleLabel: "Dev worker" }],
    ]);
    const [crm] = body.agents;
    expect(await liveKeysOf(crm!.agentUserId)).toHaveLength(1);
    const [row] = await q<{ agent_role: string | null }>(
      `select agent_role from users where id = $1`,
      [crm!.agentUserId]
    );
    expect(row!.agent_role).toBe("crm-worker");
  });

  it("the same seat asking for another job reconnects the SAME agent, which wears it", async () => {
    const [machine] = await q<{ id: string }>(
      `select id from users where agent_type = 'machine' and agent_metadata->>'hostname' = 'devbox-2'`
    );
    const [cc] = await q<{ id: string }>(
      `select id from users where host_user_id = $1 and agent_type = 'claude-code'`,
      [machine!.id]
    );
    const res = await start("devbox-2", {
      seat: "antoine",
      seatId: "seat-antoine-devbox-2-0000",
      agents: [],
      rows: [
        {
          agentType: "claude-code",
          role: "dev-worker",
          roleLabel: "Dev worker",
        },
      ],
    });
    const req = await read(res.user_code);
    expect(req.reusableComputers[0]!.recommended).toEqual([
      {
        rowKey: "claude-code:dev-worker",
        action: "reconnect",
        agentId: cc!.id,
        reason: "this-seat",
      },
    ]);
    await approvePageDefaults(res, machine!.id);
    const body = await collect(res.device_code);
    // The CLI saves it under the job it asked for; its key and name follow
    // its DEFAULT role, never a duty it can only also be.
    expect(body.agents).toEqual([
      expect.objectContaining({
        agentUserId: cc!.id,
        role: "dev-worker",
        action: "reconnected",
        displayName: "CRM keeper · Claude Code on devbox-2",
      }),
    ]);
    expect(body.agents[0]!.notWorn).toBeUndefined();
    const [key] = await q<{ name: string }>(
      `select key_name as name from api_keys where id = $1`,
      [body.agents[0]!.keyId]
    );
    expect(key!.name).toBe("CRM keeper · Claude Code on devbox-2 Hub Key");
    const [row] = await q<{ agent_role: string | null }>(
      `select agent_role from users where id = $1`,
      [cc!.id]
    );
    expect(row!.agent_role).toBe("crm-worker");
    expect(
      await q<{ slug: string }>(
        `select p.slug from agent_personalities ap join personalities p on p.id = ap.personality_id
          where ap.agent_user_id = $1`,
        [cc!.id]
      )
    ).toEqual([{ slug: "dev-worker" }]);
    expect(
      await q(
        `select id from users where host_user_id = $1 and agent_type = 'claude-code'`,
        [machine!.id]
      )
    ).toHaveLength(1);
  });

  it("a concurrent find-or-create of two jobs resolves to ONE agent wearing both", async () => {
    const [machine] = await q<{ id: string }>(
      `select id from users where agent_type = 'machine' and agent_metadata->>'hostname' = 'devbox-2'`
    );
    // The identity door takes no role (0530); each caller then wears the
    // one its person decided (`wearDecidedRole`), compare-and-set.
    const one = async (role: string) => {
      const found = await findOrCreateServiceAgentUser({
        creatorId: HUMAN,
        agentType: "codex",
        label: role,
        hostUserId: machine!.id,
        hostSeat: "antoine",
      });
      await wearDecidedRole({ agentUserId: found.agentUserId, role });
      return found;
    };
    const got = await Promise.all([
      one("crm-worker"),
      one("crm-worker"),
      one("dev-worker"),
      one("dev-worker"),
    ]);
    expect(new Set(got.map((g) => g.agentUserId)).size).toBe(1);
    const rows = await q<{ id: string; agent_role: string | null }>(
      `select id, agent_role from users where host_user_id = $1 and agent_type = 'codex'`,
      [machine!.id]
    );
    expect(rows).toHaveLength(1);
    const also = await q<{ slug: string }>(
      `select p.slug from agent_personalities ap join personalities p on p.id = ap.personality_id
        where ap.agent_user_id = $1`,
      [rows[0]!.id]
    );
    // Its default is one job, the other one it can also be (never listed twice).
    expect([rows[0]!.agent_role, ...also.map((a) => a.slug)].sort()).toEqual([
      "crm-worker",
      "dev-worker",
    ]);
  });
});

describe("3. two seats, same engine, no job", () => {
  it("each OS user gets its own Claude Code on the computer; both keys stay live", async () => {
    const first = await start("devbox-3", {
      seat: "antoine",
      seatId: "seat-antoine-devbox-3-0000",
    });
    await approvePageDefaults(first, null);
    const a = await collect(first.device_code);

    const second = await start("devbox-3", {
      seat: "agent",
      seatId: "seat-agent-devbox-3-000000",
    });
    const req = await read(second.user_code);
    expect(req.reusableComputers[0]!.recommended).toEqual([
      expect.objectContaining({ action: "add", reason: "other-seat" }),
    ]);
    await approvePageDefaults(second, a.computer.id);
    const b = await collect(second.device_code);

    expect(b.agents[0]!.agentUserId).not.toBe(a.agents[0]!.agentUserId);
    expect(await liveKeysOf(a.agents[0]!.agentUserId)).toHaveLength(1);
    expect(await liveKeysOf(b.agents[0]!.agentUserId)).toHaveLength(1);
    // One live computer key per seat.
    expect(
      (await liveKeysOf(a.computer.id)).map((k) => k.instance_id).sort()
    ).toEqual(["seat-agent-devbox-3-000000", "seat-antoine-devbox-3-0000"]);
    // Names carry the seat once the computer has two.
    expect(b.agents[0]!.displayName).toBe("Claude Code on devbox-3 · agent");
  });
});

describe("4. reconnect one agent", () => {
  it("re-keys only the agent ticked; its sibling, the other seat and its permission are kept", async () => {
    // Seat antoine: Claude Code as CRM worker X and Codex as dev worker Y
    // (one agent per program per computer, 0530). Seat agent: its own key.
    const first = await start("devbox-4", {
      seat: "antoine",
      seatId: "seat-antoine-devbox-4-0000",
      agents: [],
      rows: [
        {
          agentType: "claude-code",
          role: "crm-worker",
          roleLabel: "CRM worker",
        },
        {
          agentType: "codex",
          role: "dev-worker",
          roleLabel: "Dev worker",
        },
      ],
    });
    {
      const req = await read(first.user_code);
      await decideDeviceRequest({
        ...approveDecision(req, first.user_code, {
          agents: [],
          actions: defaultAgentActions(req, null),
          reuseComputerId: null,
          computerName: "devbox-4",
          agentWriteMode: "pod-default",
        }),
        personId: HUMAN,
      });
    }
    const one = await collect(first.device_code);
    const machineId = one.computer.id;
    const [x, y] = one.agents;
    const other = await start("devbox-4", {
      seat: "agent",
      seatId: "seat-agent-devbox-4-000000",
    });
    await approvePageDefaults(other, machineId);
    const agentSeat = await collect(other.device_code);
    // Y works right now; the person later made X "Creates only".
    await q(`update api_keys set last_used_at = now() where id = $1`, [
      y!.keyId,
    ]);
    await q(
      `update users set agent_metadata = agent_metadata || '{"governancePosture":"create-with-undo"}'::jsonb where id = $1`,
      [x!.agentUserId]
    );

    // Seat antoine reconnects the CRM worker only, holding its key.
    const again = await start("devbox-4", {
      seat: "antoine",
      seatId: "seat-antoine-devbox-4-0000",
      agents: [],
      rows: [{ agentType: "claude-code", role: "crm-worker" }],
      held: [{ keyId: x!.keyId, agentUserId: x!.agentUserId }],
    });
    const req = await read(again.user_code);
    const rec = req.reusableComputers.find((c) => c.id === machineId)!;
    expect(rec.recommended).toEqual([
      {
        rowKey: "claude-code:crm-worker",
        action: "reconnect",
        agentId: x!.agentUserId,
        reason: "this-seat",
      },
    ]);
    // The page shows X's current permission, kept unless changed.
    expect(rec.agents?.find((a) => a.id === x!.agentUserId)?.writeMode).toBe(
      "create-with-undo"
    );
    await decideDeviceRequest({
      ...approveDecision(req, again.user_code, {
        agents: [],
        actions: defaultAgentActions(req, machineId),
        reuseComputerId: machineId,
        computerName: "devbox-4",
        // The page's write-mode choice is about ADDED agents: not X's.
        agentWriteMode: "pod-default",
      }),
      personId: HUMAN,
    });
    const back = await collect(again.device_code);

    expect(back.agents).toHaveLength(1);
    expect(back.agents[0]).toMatchObject({
      agentUserId: x!.agentUserId,
      action: "reconnected",
    });
    expect((await keyRow(x!.keyId)).revoked_at).not.toBeNull();
    expect((await keyRow(y!.keyId)).revoked_at).toBeNull();
    expect((await keyRow(agentSeat.computer.keyId)).revoked_at).toBeNull();
    expect((await keyRow(agentSeat.agents[0]!.keyId)).revoked_at).toBeNull();
    // Only antoine's own computer key was replaced.
    expect((await keyRow(one.computer.keyId)).revoked_at).not.toBeNull();
    // D6: the reconnect kept X's permission.
    const [meta] = await q<{ p: string | null }>(
      `select agent_metadata->>'governancePosture' p from users where id = $1`,
      [x!.agentUserId]
    );
    expect(meta!.p).toBe("create-with-undo");
  });
});

describe("5. an older CLI (no seat, no held keys)", () => {
  it("never defaults to reconnect for an agent whose key was used in the last 24 h", async () => {
    const devbox = await devboxBeforeSeats("devbox-5");
    const res = await start("devbox-5"); // today's CLI: hostname + agents only
    const req = await read(res.user_code);
    expect(req.seat ?? null).toBeNull();
    expect(req.reusableComputers[0]!.recommended).toEqual([
      {
        rowKey: "claude-code:",
        action: "add",
        agentId: null,
        reason: "in-use",
      },
    ]);
    // An older page sends no per-row decision: the pod applies the same rule.
    await decideDeviceRequest({
      requestId: req.requestId,
      userCode: res.user_code,
      personId: HUMAN,
      decision: "approve",
      reuseComputerId: devbox.machineId,
    });
    const body = await collect(res.device_code);
    expect((await keyRow(devbox.crmKeyId)).revoked_at).toBeNull();
    expect((await keyRow(devbox.antoineComputerKeyId)).revoked_at).toBeNull();
    expect(body.agents[0]!.agentUserId).not.toBe(devbox.crmAgentId);
    expect(body.agents[0]!.seat).toMatch(/^unnamed:/);
  });

  it("reconnects the agent once its key has not been used for 24 h", async () => {
    const devbox = await devboxBeforeSeats("devbox-5b");
    await q(
      `update api_keys set last_used_at = now() - interval '25 hours' where id = $1`,
      [devbox.crmKeyId]
    );
    const res = await start("devbox-5b");
    const req = await read(res.user_code);
    expect(req.reusableComputers[0]!.recommended).toEqual([
      {
        rowKey: "claude-code:",
        action: "reconnect",
        agentId: devbox.crmAgentId,
        reason: "idle",
      },
    ]);
    await decideDeviceRequest({
      requestId: req.requestId,
      userCode: res.user_code,
      personId: HUMAN,
      decision: "approve",
      reuseComputerId: devbox.machineId,
    });
    const body = await collect(res.device_code);
    expect(body.agents[0]!.agentUserId).toBe(devbox.crmAgentId);
    expect((await keyRow(devbox.crmKeyId)).revoked_at).not.toBeNull();
    // The other seat's computer key, used now, is still not replaced.
    expect((await keyRow(devbox.antoineComputerKeyId)).revoked_at).toBeNull();
  });
});

// 29 Nov 2026 (no more duplicate agents): the person, by now with several
// computers, has an agent made with their own key, on NO computer. Connecting
// a computer moves THAT agent there instead of adding a second one.
describe("6. move your agent here", () => {
  const computerless = async (agentType: string) => {
    const made = await findOrCreateServiceAgentUser({
      creatorId: HUMAN,
      agentType,
      label: agentType,
    });
    const [row] = await q<{ host_user_id: string | null }>(
      `select host_user_id from users where id = $1`,
      [made.agentUserId]
    );
    expect(row!.host_user_id).toBeNull();
    return made.agentUserId;
  };
  /** This engine's agents of the person on `computer`, and on none. */
  const ofType = async (agentType: string, computer: string) => {
    const rows = await q<{ id: string; host_user_id: string | null }>(
      `select id, host_user_id from users
        where created_by_user_id = $1 and agent_type = $2`,
      [HUMAN, agentType]
    );
    return {
      onIt: rows.filter((r) => r.host_user_id === computer).map((r) => r.id),
      onNone: rows.filter((r) => r.host_user_id === null).map((r) => r.id),
    };
  };

  it("a new computer recommends moving it, and the page's default moves the SAME agent", async () => {
    const codex = await computerless("codex");
    const res = await start("laptop-6", { agents: ["codex"] });
    const req = await read(res.user_code);
    expect(req.movable).toEqual([
      expect.objectContaining({ rowKey: "codex:", agentId: codex }),
    ]);
    expect(defaultAgentActions(req, null)).toEqual([
      expect.objectContaining({ action: "move", agentId: codex }),
    ]);
    await approvePageDefaults(res, null);
    const body = await collect(res.device_code);
    // The same agent, keyed on the new computer: no second Codex.
    expect(body.agents[0]).toMatchObject({
      agentUserId: codex,
      action: "reconnected",
    });
    expect(await ofType("codex", body.computer.id)).toEqual({
      onIt: [codex],
      onNone: [],
    });
  });

  it("an older page (no per-row decision) gets the same move from the pod", async () => {
    const cursor = await computerless("cursor");
    const res = await start("laptop-6b", { agents: ["cursor"] });
    const req = await read(res.user_code);
    await decideDeviceRequest({
      requestId: req.requestId,
      userCode: res.user_code,
      personId: HUMAN,
      decision: "approve",
    });
    const body = await collect(res.device_code);
    expect(body.agents[0]!.agentUserId).toBe(cursor);
    expect(await ofType("cursor", body.computer.id)).toEqual({
      onIt: [cursor],
      onNone: [],
    });
  });

  it("a move naming an agent that is not the person's, on no computer, is refused", async () => {
    const res = await start("laptop-6c", { agents: ["codex"] });
    const req = await read(res.user_code);
    // The Codex above already runs on laptop-6: nothing is movable now.
    expect(req.movable).toEqual([]);
    await expect(
      decideDeviceRequest({
        requestId: req.requestId,
        userCode: res.user_code,
        personId: HUMAN,
        decision: "approve",
        agentActions: [
          { agentType: "codex", action: "move", agentId: "not-an-agent" },
        ],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
