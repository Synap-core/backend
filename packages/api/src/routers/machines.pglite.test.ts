/**
 * `machines.*` — Connected › Computers (MACHINE-IDENTITY-PLAN W5), through the
 * REAL router on PGlite (every @synap/database table). A computer is made the
 * only way one is made: the device flow (create → approve → collect).
 * Stubbed: audit, side effects, the governance verdict (granted).
 *
 * Pinned:
 *   - list: YOUR computers only, each with its key state, access name, and
 *     the agents it hosts named "<agent> on <computer>";
 *   - adminList: every computer with its owner, for a pod admin only;
 *   - rename / setKeyTtl / revoke: a stranger gets NOT_FOUND; a key (no
 *     session) is refused; revoke stops the computer's AND its agents' keys;
 *   - setKeyTtl drives the lifetime the next key gets (`resolveMachineKeyTtlDays`);
 *   - whose computer it is (0388): set at the device approval (default the
 *     person's own), changed by `setBelongsTo` (owner, signed in); leaving
 *     "an agent's" takes back every approval seeded on it;
 *   - plan d8d386c6: "Update automatically" (on for a computer set up through
 *     the device flow), the trusted folders, "Update now" (one open
 *     `cli_update`, leased only by a runner naming it) and where an update
 *     stands on the roster.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** Who `isPodAdmin` answers yes for. */
  admins: new Set<string>(),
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
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  collectDeviceToken,
  createDeviceRequest,
  decideDeviceRequest,
  getDeviceRequest,
  resolveMachineKeyTtlDays,
} from "../services/machine-connect.js";
import { machineKeyState } from "../services/machine-roster.js";
import { machinesRouter } from "./machines.js";
import {
  CLI_UPDATE_STOPPED_ANSWERING,
  finishHostJob,
  leaseHostJob,
} from "../services/host-jobs/host-jobs.js";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";

const HUMAN = "human-computers";
const STRANGER = "human-stranger";
const ADMIN = "human-pod-admin";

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

/** A signed-in person (session), or a key holder (no session). */
const caller = (userId: string, signedIn = true) =>
  machinesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    ...(signedIn ? { session: { id: "s" } } : { keyType: "user_pat" }),
  } as never);

/** Connect a computer for HUMAN through the real device flow. */
async function connectComputer(
  hostname: string,
  agents = ["claude-code"],
  belongsTo?: "person" | "agent" | "shared"
) {
  const res = await createDeviceRequest({
    clientName: "synap-cli",
    hostname,
    platform: "linux",
    agents,
    requesterIp: "203.0.113.9",
    userAgent: "synap-cli/1",
    podAdminOrigin: "https://admin.pod.test",
  });
  const view = await getDeviceRequest({
    userCode: res.user_code,
    personId: HUMAN,
  });
  await decideDeviceRequest({
    requestId: view.requestId,
    userCode: res.user_code,
    personId: HUMAN,
    decision: "approve",
    ...(belongsTo ? { belongsTo } : {}),
  });
  await q(`update device_auth_requests set last_polled_at = null`);
  const got = await collectDeviceToken({ deviceCode: res.device_code });
  if (!got.ok) throw new Error(`collect failed: ${JSON.stringify(got)}`);
  return got.body;
}

let computerId = "";

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  h.admins.add(ADMIN);
  for (const id of [HUMAN, STRANGER, ADMIN]) {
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
  computerId = (await connectComputer("devbox")).computer.id;
}, 120_000);

describe("machines.list", () => {
  it("lists your computer with its key, its access and its agents", async () => {
    const list = await caller(HUMAN).list();
    expect(list).toHaveLength(1);
    const [c] = list;
    expect(c).toMatchObject({
      id: computerId,
      name: "devbox",
      hostname: "devbox",
      platform: "linux",
      keyTtlDays: null,
      effectiveKeyTtlDays: 90,
      accessName: "Normal",
      // A new computer is the person's own unless the approver says so (0388).
      belongsTo: "person",
    });
    expect(c!.key?.state).toBe("active");
    expect(c!.agents.map((a) => a.displayName)).toEqual([
      "Claude Code on devbox",
    ]);
    expect(c!.agents[0]!.key?.state).toBe("active");
  });

  it("never lists a stranger's computer", async () => {
    expect(await caller(STRANGER).list()).toEqual([]);
  });
});

describe("machines.adminList", () => {
  it("a pod admin sees every member's computer, with its owner", async () => {
    const list = await caller(ADMIN).adminList();
    expect(list).toHaveLength(1);
    const [c] = list;
    // The same view the owner reads, plus who owns it.
    expect(c).toMatchObject({
      ...(await caller(HUMAN).list())[0],
      owner: { id: HUMAN, name: `${HUMAN}@x` },
    });
    // The admin's own floored list stays empty: they own no computer.
    expect(await caller(ADMIN).list()).toEqual([]);
  });

  it("is forbidden to anyone who is not a pod admin, the owner included", async () => {
    await expect(caller(HUMAN).adminList()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller(STRANGER).adminList()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("machines.rename", () => {
  it("renames your computer; its agents follow the new name", async () => {
    await caller(HUMAN).rename({ machineId: computerId, name: "Build box" });
    const [c] = await caller(HUMAN).list();
    expect(c!.name).toBe("Build box");
    expect(c!.agents[0]!.displayName).toBe("Claude Code on Build box");
  });

  it("a stranger gets NOT_FOUND; a key is refused", async () => {
    await expect(
      caller(STRANGER).rename({ machineId: computerId, name: "mine" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).rename({ machineId: computerId, name: "mine" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Manage a computer while signed in.",
    });
  });
});

describe("machines.setKeyTtl", () => {
  it("sets the computer's own lifetime, then clears it back to the pod default", async () => {
    await caller(HUMAN).setKeyTtl({ machineId: computerId, keyTtlDays: 30 });
    expect(await resolveMachineKeyTtlDays(computerId)).toBe(30);
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      keyTtlDays: 30,
      effectiveKeyTtlDays: 30,
    });
    await caller(HUMAN).setKeyTtl({ machineId: computerId, keyTtlDays: null });
    expect(await resolveMachineKeyTtlDays(computerId)).toBe(90);
  });

  it("refuses a lifetime outside the bounds, and a stranger", async () => {
    await expect(
      caller(HUMAN).setKeyTtl({ machineId: computerId, keyTtlDays: 1 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller(STRANGER).setKeyTtl({ machineId: computerId, keyTtlDays: 30 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("machines.setRunsScripts", () => {
  const liveScopes = async () =>
    (
      await q<{ scope: string[] }>(
        `select scope from api_keys where user_id = $1 and revoked_at is null`,
        [computerId]
      )
    ).map((r) => r.scope);

  it("puts box.runner on the computer's live key and records it; off takes it away", async () => {
    expect((await liveScopes()).length).toBeGreaterThan(0);
    expect((await liveScopes()).every((s) => !s.includes("box.runner"))).toBe(
      true
    );
    await expect(
      caller(HUMAN).setRunsScripts({ machineId: computerId, enabled: true })
    ).resolves.toMatchObject({ status: "updated", runsScripts: true });
    // Twice on is still one scope, never a duplicate.
    await caller(HUMAN).setRunsScripts({
      machineId: computerId,
      enabled: true,
    });
    for (const s of await liveScopes()) {
      expect(s.filter((x) => x === "box.runner")).toHaveLength(1);
      expect(s).toContain("hub-protocol.write");
    }
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      runsScripts: true,
    });
    await caller(HUMAN).setRunsScripts({
      machineId: computerId,
      enabled: false,
    });
    expect((await liveScopes()).every((s) => !s.includes("box.runner"))).toBe(
      true
    );
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      runsScripts: false,
    });
  });

  it("a stranger gets NOT_FOUND; a key is refused", async () => {
    await expect(
      caller(STRANGER).setRunsScripts({ machineId: computerId, enabled: true })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setRunsScripts({
        machineId: computerId,
        enabled: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("machines.setWakesAgents", () => {
  const meta = async () =>
    (
      await q<{ agent_metadata: Record<string, unknown> | null }>(
        `select agent_metadata from users where id = $1`,
        [computerId]
      )
    )[0]?.agent_metadata ?? {};

  it("records the switch on the computer and shows it; off removes it", async () => {
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      wakesAgents: false,
      waker: null,
    });
    await expect(
      caller(HUMAN).setWakesAgents({ machineId: computerId, enabled: true })
    ).resolves.toMatchObject({ status: "updated", wakesAgents: true });
    expect((await meta()).wakesAgents).toBe(true);
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      wakesAgents: true,
    });
    await caller(HUMAN).setWakesAgents({
      machineId: computerId,
      enabled: false,
    });
    expect("wakesAgents" in (await meta())).toBe(false);
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      wakesAgents: false,
    });
  });

  it("a stranger gets NOT_FOUND; a key is refused", async () => {
    await expect(
      caller(STRANGER).setWakesAgents({ machineId: computerId, enabled: true })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setWakesAgents({
        machineId: computerId,
        enabled: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("machines.setTakes", () => {
  const meta = async () =>
    (
      await q<{ agent_metadata: Record<string, unknown> | null }>(
        `select agent_metadata from users where id = $1`,
        [computerId]
      )
    )[0]?.agent_metadata ?? {};

  it("records what the computer takes and shows it; null takes every protocol again", async () => {
    expect((await caller(HUMAN).list())[0]).toMatchObject({ takes: null });
    await expect(
      caller(HUMAN).setTakes({ machineId: computerId, takes: ["work-folder"] })
    ).resolves.toMatchObject({ status: "updated", takes: ["work-folder"] });
    expect((await meta()).takes).toEqual(["work-folder"]);
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      takes: ["work-folder"],
    });
    await caller(HUMAN).setTakes({ machineId: computerId, takes: null });
    expect("takes" in (await meta())).toBe(false);
    expect((await caller(HUMAN).list())[0]).toMatchObject({ takes: null });
  });

  it("refuses an empty list and an unknown protocol; a stranger and a key are refused", async () => {
    await expect(
      caller(HUMAN).setTakes({ machineId: computerId, takes: [] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller(HUMAN).setTakes({
        machineId: computerId,
        takes: ["playbook" as "code"],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller(STRANGER).setTakes({ machineId: computerId, takes: ["code"] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setTakes({ machineId: computerId, takes: ["code"] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect("takes" in (await meta())).toBe(false);
  });
});

describe("machines.setHostsServices", () => {
  const liveScopes = async () =>
    (
      await q<{ scope: string[] }>(
        `select scope from api_keys where user_id = $1 and revoked_at is null`,
        [computerId]
      )
    ).map((r) => r.scope);

  it("puts host.runner on the computer's live key and records it; off takes it away", async () => {
    expect((await liveScopes()).length).toBeGreaterThan(0);
    expect((await liveScopes()).every((s) => !s.includes("host.runner"))).toBe(
      true
    );
    await expect(
      caller(HUMAN).setHostsServices({ machineId: computerId, enabled: true })
    ).resolves.toMatchObject({ status: "updated", hostsServices: true });
    await caller(HUMAN).setHostsServices({
      machineId: computerId,
      enabled: true,
    });
    for (const s of await liveScopes()) {
      expect(s.filter((x) => x === "host.runner")).toHaveLength(1);
      // Its own scope: "Installs from the pod" never turns "Runs scripts" on.
      expect(s).not.toContain("box.runner");
      expect(s).toContain("hub-protocol.write");
    }
    const meta = await q<{ m: Record<string, unknown> }>(
      `select agent_metadata as m from users where id = $1`,
      [computerId]
    );
    expect(meta[0]!.m).toMatchObject({ hostsServices: true });
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      hostsServices: true,
      runsScripts: false,
    });
    await caller(HUMAN).setHostsServices({
      machineId: computerId,
      enabled: false,
    });
    expect((await liveScopes()).every((s) => !s.includes("host.runner"))).toBe(
      true
    );
    expect((await caller(HUMAN).list())[0]).toMatchObject({
      hostsServices: false,
    });
  });

  it("a stranger gets NOT_FOUND; a key is refused", async () => {
    await expect(
      caller(STRANGER).setHostsServices({
        machineId: computerId,
        enabled: true,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setHostsServices({
        machineId: computerId,
        enabled: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("machines.revoke", () => {
  it("a stranger and a key cannot revoke", async () => {
    await expect(
      caller(STRANGER).revoke({ machineId: computerId })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).revoke({ machineId: computerId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("revokes the computer AND its agents' keys; both stay listed", async () => {
    const res = await caller(HUMAN).revoke({ machineId: computerId });
    expect(res).toMatchObject({ status: "revoked", revokedKeys: 2 });
    const [c] = await caller(HUMAN).list();
    expect(c!.key?.state).toBe("revoked");
    expect(c!.accessName).toBeNull();
    expect(c!.agents.map((a) => a.key?.state)).toEqual(["revoked"]);
  });
});

describe("machines.setBelongsTo", () => {
  const seedRow = async (machineId: string) =>
    q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
       values (gen_random_uuid(), 'agent', $1, 'pod', 'action', 'channel.create', 'auto', 'system:host-seed:' || gen_random_uuid())`,
      [machineId]
    );
  const liveSeeds = async (machineId: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int as n from governance_rules
         where agent_user_id = $1 and created_by like 'system:host-seed:%' and revoked_at is null`,
        [machineId]
      )
    )[0]!.n;

  it("the device approval sets it, and the owner changes it", async () => {
    const box = (await connectComputer("agent-box", ["claude-code"], "agent"))
      .computer.id;
    const read = async () =>
      (await caller(HUMAN).list()).find((c) => c.id === box)!.belongsTo;
    expect(await read()).toBe("agent");
    await expect(
      caller(HUMAN).setBelongsTo({ machineId: box, belongsTo: "shared" })
    ).resolves.toMatchObject({ status: "updated", belongsTo: "shared" });
    expect(await read()).toBe("shared");
  });

  it("leaving an agent's takes back every approval seeded on it; staying keeps them", async () => {
    const box = (await connectComputer("seeded-box", ["claude-code"], "agent"))
      .computer.id;
    await seedRow(box);
    await caller(HUMAN).setBelongsTo({ machineId: box, belongsTo: "agent" });
    expect(await liveSeeds(box)).toBe(1);
    const res = await caller(HUMAN).setBelongsTo({
      machineId: box,
      belongsTo: "person",
    });
    expect(res).toMatchObject({ seedsRevoked: 1 });
    expect(await liveSeeds(box)).toBe(0);
  });

  it("a stranger gets NOT_FOUND, a key is refused, an unknown value is refused", async () => {
    await expect(
      caller(STRANGER).setBelongsTo({
        machineId: computerId,
        belongsTo: "agent",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setBelongsTo({
        machineId: computerId,
        belongsTo: "agent",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(HUMAN).setBelongsTo({
        machineId: computerId,
        belongsTo: "own" as never,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("machineKeyState", () => {
  const now = Date.parse("2026-10-11T12:00:00Z");
  const day = 86_400_000;
  it("reads each state from the key's own stamps", () => {
    expect(machineKeyState(null, now)).toBe("none");
    expect(
      machineKeyState(
        {
          isActive: true,
          revokedAt: null,
          expiresAt: new Date(now + 30 * day),
        },
        now
      )
    ).toBe("active");
    expect(
      machineKeyState(
        { isActive: true, revokedAt: null, expiresAt: new Date(now + 3 * day) },
        now
      )
    ).toBe("expiring");
    expect(
      machineKeyState(
        { isActive: true, revokedAt: null, expiresAt: new Date(now - day) },
        now
      )
    ).toBe("expired");
    expect(
      machineKeyState(
        { isActive: false, revokedAt: new Date(now), expiresAt: null },
        now
      )
    ).toBe("revoked");
  });
});

describe("machines.revoke — the installations on the computer (0409)", () => {
  /** A key held by `userId`, live. */
  const keyFor = async (userId: string) =>
    (
      await q<{ id: string }>(
        `insert into api_keys (user_id, scope, is_active) values ($1, '{hub-protocol.read}', true) returning id`,
        [userId]
      )
    )[0]!.id;
  const revokedAt = async (keyId: string) =>
    (
      await q<{ r: Date | null }>(
        `select revoked_at as r from api_keys where id = $1`,
        [keyId]
      )
    )[0]!.r;

  it("revokes each installation's and each binding's own key; another computer's stay live", async () => {
    const box = (await connectComputer("host-box")).computer.id;
    const other = (await connectComputer("other-box")).computer.id;
    const instKey = await keyFor("installation-agent-1");
    const bindKey = await keyFor("binding-agent-1");
    const elsewhere = await keyFor("installation-agent-2");
    const [inst] = await q<{ id: string }>(
      `insert into installations (user_id, kind, capability_key, machine_user_id, agent_user_id, api_key_id, status)
       values ($1, 'service', 'hyperframes', $2, 'installation-agent-1', $3, 'installed') returning id`,
      [HUMAN, box, instKey]
    );
    await q(
      `insert into installation_bindings (installation_id, user_id, need_key, intent, agent_user_id, api_key_id)
       values ($1, $2, 'studio_url', 'expose_http', 'binding-agent-1', $3)`,
      [inst!.id, HUMAN, bindKey]
    );
    await q(
      `insert into installations (user_id, kind, capability_key, machine_user_id, agent_user_id, api_key_id, status)
       values ($1, 'service', 'hyperframes', $2, 'installation-agent-2', $3, 'installed')`,
      [HUMAN, other, elsewhere]
    );

    const res = await caller(HUMAN).revoke({ machineId: box });
    // The computer's key, its agent's, the installation's and the binding's.
    expect(res).toMatchObject({ status: "revoked", revokedKeys: 4 });
    expect(await revokedAt(instKey)).not.toBeNull();
    expect(await revokedAt(bindKey)).not.toBeNull();
    expect(await revokedAt(elsewhere)).toBeNull();
    // The installation stays as history.
    const left = await q<{ n: number }>(
      `select count(*)::int as n from installations where machine_user_id = $1`,
      [box]
    );
    expect(left[0]!.n).toBe(1);
  });
});

// Plan d8d386c6 §2, §3: "Update automatically", "Update now" and the trusted
// folders, each a person's act, signed in, on the computer they manage.
describe("machines.setAutoUpdate / setTrustedFolders / updateCli", () => {
  // Its own computer: the one made at the top is revoked by then.
  let pc = "";
  beforeAll(async () => {
    pc = (await connectComputer("cli-box")).computer.id;
    // What the plain DDL above leaves out, as the migrations declare it:
    // host_jobs' SQL defaults and its one-open-update index (0511).
    await h.client!.exec(
      `alter table host_jobs alter column queued_at set default now();
       alter table host_jobs alter column parameters set default '{}'::jsonb;
       create unique index if not exists uq_host_jobs_one_open_cli_update on host_jobs (machine_user_id)
         where kind = 'cli_update' and status in ('queued', 'leased', 'running');`
    );
  });
  const meta = async () =>
    (
      await q<{ agent_metadata: Record<string, unknown> | null }>(
        `select agent_metadata from users where id = $1`,
        [pc]
      )
    )[0]?.agent_metadata ?? {};
  /** This computer's row (the list holds every computer made above, newest first). */
  const mine = async () =>
    (await caller(HUMAN).list()).find((m) => m.id === pc)!;
  const updates = () =>
    q<{ id: string; status: string; user_id: string; spec: unknown }>(
      `select id, status, user_id, spec from host_jobs where machine_user_id = $1 and kind = 'cli_update' order by queued_at`,
      [pc]
    );

  it("a computer set up through the device flow starts with Update automatically on; off and on again", async () => {
    expect((await meta()).autoUpdate).toBe(true);
    expect(await mine()).toMatchObject({
      autoUpdate: true,
    });
    await expect(
      caller(HUMAN).setAutoUpdate({ machineId: pc, enabled: false })
    ).resolves.toMatchObject({ status: "updated", autoUpdate: false });
    expect((await meta()).autoUpdate).toBe(false);
    expect(await mine()).toMatchObject({
      autoUpdate: false,
    });
    await caller(HUMAN).setAutoUpdate({ machineId: pc, enabled: true });
    expect((await meta()).autoUpdate).toBe(true);
  });

  it("records the folders added to what it trusts and shows them; none goes back to the default", async () => {
    expect(await mine()).toMatchObject({
      trustedFolders: [],
    });
    await expect(
      caller(HUMAN).setTrustedFolders({
        machineId: pc,
        folders: ["~/code", "/srv/work", "~/code"],
      })
    ).resolves.toMatchObject({
      status: "updated",
      trustedFolders: ["~/code", "/srv/work"],
    });
    expect((await meta()).trustedFolders).toEqual(["~/code", "/srv/work"]);
    expect(await mine()).toMatchObject({
      trustedFolders: ["~/code", "/srv/work"],
    });
    await caller(HUMAN).setTrustedFolders({
      machineId: pc,
      folders: [],
    });
    expect("trustedFolders" in (await meta())).toBe(false);
    expect(await mine()).toMatchObject({ trustedFolders: [] });
  });

  it("refuses a folder that is not a full path or is too wide; a stranger and a key are refused", async () => {
    for (const bad of [
      "code",
      "/a/../etc",
      "",
      "/",
      "~",
      "/Users/me",
      "/.",
      "~/.",
      "/Users/me/.",
      "/Users//me",
    ])
      await expect(
        caller(HUMAN).setTrustedFolders({
          machineId: pc,
          folders: [bad],
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller(STRANGER).setTrustedFolders({ machineId: pc, folders: [] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN, false).setAutoUpdate({
        machineId: pc,
        enabled: false,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect("trustedFolders" in (await meta())).toBe(false);
  });

  it("its own person's only: a pod admin who is not its person is refused all three", async () => {
    // The same admin may still rename it (a pod admin manages any computer).
    await expect(
      caller(ADMIN).rename({ machineId: pc, name: "cli-box" })
    ).resolves.toBeTruthy();
    await expect(
      caller(ADMIN).setAutoUpdate({ machineId: pc, enabled: false })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(ADMIN).setTrustedFolders({ machineId: pc, folders: ["~/x"] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(ADMIN).updateCli({ machineId: pc })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await meta()).autoUpdate).toBe(true);
    expect("trustedFolders" in (await meta())).toBe(false);
    expect(await updates()).toEqual([]);
  });

  it("Update now: refused installs_off until a key may run installs; then ONE open cli_update for the computer's person", async () => {
    await caller(HUMAN).setHostsServices({
      machineId: pc,
      enabled: false,
    });
    await expect(
      caller(HUMAN).updateCli({ machineId: pc })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      cause: expect.objectContaining({ reasonCode: "installs_off" }),
    });
    expect(await updates()).toEqual([]);
    await caller(HUMAN).setHostsServices({
      machineId: pc,
      enabled: true,
    });
    const first = await caller(HUMAN).updateCli({ machineId: pc });
    expect(first).toMatchObject({ status: "queued" });
    const second = await caller(HUMAN).updateCli({ machineId: pc });
    expect(second).toEqual({ status: "already_queued", jobId: first.jobId });
    const rows = await updates();
    expect(rows).toEqual([
      { id: first.jobId, status: "queued", user_id: HUMAN, spec: {} },
    ]);
    // A queued update nobody took within the wait cap (30 min) and the time
    // to show (10 min) is ended, then sent again.
    await q(
      `update host_jobs set queued_at = now() - interval '41 minutes' where id = $1`,
      [first.jobId]
    );
    const third = await caller(HUMAN).updateCli({ machineId: pc });
    expect(third.status).toBe("queued");
    expect(third.jobId).not.toBe(first.jobId);
    expect((await updates()).map((r) => r.status)).toEqual([
      "failed",
      "queued",
    ]);
    await expect(
      caller(STRANGER).updateCli({ machineId: pc })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the roster says where the update stands, from the version its last poll said and the newest update", async () => {
    await q(
      `update api_keys set worker_served_at = now(), worker_served_version = '1.12.0' where user_id = $1 and revoked_at is null`,
      [pc]
    );
    const row = (await mine())!;
    expect(row.waker).toMatchObject({
      online: true,
      version: "1.12.0",
      outdated: true,
    });
    expect(row.cliUpdate).toMatchObject({
      state: "updating",
      current: "1.12.0",
      minimum: CLI_MIN_VERSION,
      lastJob: { status: "queued" },
    });
    await q(
      `update api_keys set worker_served_version = $2 where user_id = $1 and revoked_at is null`,
      [pc, CLI_MIN_VERSION]
    );
    expect((await mine())!.cliUpdate).toBeNull();
  });

  it("only a runner naming cli_update leases it: no installation, an empty spec; its finish closes it", async () => {
    const runner = {
      machineUserId: pc,
      ownerUserId: HUMAN,
      seat: null,
    };
    expect(await leaseHostJob(runner, {})).toBeNull();
    expect(await leaseHostJob(runner, { jobKinds: ["agent_add"] })).toBeNull();
    const leased = await leaseHostJob(runner, { jobKinds: ["cli_update"] });
    expect(leased).toMatchObject({
      kind: "cli_update",
      installation: null,
      spec: {},
    });
    const done = await finishHostJob({
      jobId: leased!.id,
      leaseId: leased!.leaseId,
      runner,
      verdict: "done",
      durationMs: 1200,
      steps: [
        { name: "install", ok: true, detail: "installed 1.13.0, restarting" },
      ],
    });
    expect(done).toMatchObject({ ok: true, installationStatus: null });
    expect((await updates()).map((r) => r.status)).toEqual(["failed", "done"]);
  });

  it("Try again never does nothing: an update its runner stopped answering on is ended, a new one is sent", async () => {
    const runner = { machineUserId: pc, ownerUserId: HUMAN, seat: null };
    const sent = await caller(HUMAN).updateCli({ machineId: pc });
    expect(sent.status).toBe("queued");
    const leased = await leaseHostJob(runner, { jobKinds: ["cli_update"] });
    expect(leased?.id).toBe(sent.jobId);
    // Its lease still running, or just past it: it is still the open one.
    await q(
      `update host_jobs set lease_expires_at = now() - interval '1 minute' where id = $1`,
      [sent.jobId]
    );
    expect(await caller(HUMAN).updateCli({ machineId: pc })).toEqual({
      status: "already_queued",
      jobId: sent.jobId,
    });
    // Silent past the stall grace: ended, and the click sends a new one.
    await q(
      `update host_jobs set lease_expires_at = now() - interval '10 minutes' where id = $1`,
      [sent.jobId]
    );
    const again = await caller(HUMAN).updateCli({ machineId: pc });
    expect(again.status).toBe("queued");
    expect(again.jobId).not.toBe(sent.jobId);
    const [dead] = await q<{ status: string; error: string }>(
      `select status, error from host_jobs where id = $1`,
      [sent.jobId]
    );
    expect(dead).toEqual({
      status: "failed",
      error: CLI_UPDATE_STOPPED_ANSWERING,
    });
  });
});
