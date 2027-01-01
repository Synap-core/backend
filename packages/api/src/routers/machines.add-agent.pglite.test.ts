/**
 * `machines.addAgent` — add an agent from a template to a computer from pod
 * admin (decision 6d3306dd), end to end on PGlite through the REAL router,
 * the REAL host-job lease and the REAL key collection. A computer is made the
 * only way one is made: the device flow. Stubbed: audit, side effects, the
 * governance verdict (granted).
 *
 * Every test makes its OWN computer (and, where it needs one, its own
 * person), so none depends on another's state or order.
 *
 * Pinned:
 *   - the click makes the agent and queues ONE `agent_add` job, no key in it;
 *     a second click while it waits returns it (with its template); another
 *     template for the same program is refused; an agent already working on
 *     the computer is refused; a computer-less agent is never pulled in;
 *   - only a runner naming `agent_add`, of THIS computer, person and seat,
 *     leases it and collects its key; a stale lease, a finished job, another
 *     computer's or person's runner are refused;
 *   - the key is collected once, while the job runs; it works, carries the
 *     agent's grant and no `host.runner`; an agent removed since the click
 *     mints nothing (`AGENT_CHANGED`);
 *   - an add that fails or stalls after the collect revokes its key; a
 *     revoked computer, a removed agent and a day unserved end an open add;
 *   - a key (an AI's) is refused with the agent/connect path named; a
 *     stranger and a pod admin find no such computer;
 *   - one agent per program per computer (0530): a click with a duty finds
 *     the agent already here and it WEARS the duty (its default when it has
 *     none, else one it can also be), never a second agent; an agent already
 *     working here is refused with its page named, and wears nothing.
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
import { randomUUID } from "node:crypto";
import * as schema from "@synap/database/schema";
import {
  collectDeviceToken,
  createDeviceRequest,
  decideDeviceRequest,
  getDeviceRequest,
} from "../services/machine-connect.js";
import {
  AGENT_ADD_EXPIRED,
  agentAddsOf,
  closeOpenAgentAdds,
  finishHostJob,
  heartbeatHostJob,
  leaseHostJob,
  type HostRunner,
} from "../services/host-jobs/host-jobs.js";
import { collectAgentAddKey } from "../services/agent-add.js";
import { agentKeyGrant } from "../services/agent-identity-service.js";
import { liveGrantsOfKey } from "../services/key-grant.js";
import { apiKeyService } from "../services/api-keys.js";
import { machinesRouter } from "./machines.js";
import { officialAgentDutiesSeedSql } from "../__tests__/agent-duties-seed.js";

const HUMAN = "human-adds-agent";
const OTHER = "human-other-person";
const LOOSE = "human-with-loose-agent";
const STRANGER = "human-stranger";
const ADMIN = "human-pod-admin";
const AGENT_ADD = ["agent_add"];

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

/** A signed-in person (session), or an AI's key (no session). */
const caller = (userId: string, signedIn = true) =>
  machinesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    ...(signedIn
      ? { session: { id: "s" } }
      : { keyType: "hub_inbound", agentUserId: "agent-of-human" }),
  } as never);

/** A new computer of `owner` (the device flow), installing from the pod. */
async function connect(
  owner = HUMAN,
  opts: { hosts?: boolean } = {}
): Promise<string> {
  const hostname = `box-${randomUUID().slice(0, 8)}`;
  const res = await createDeviceRequest({
    clientName: "synap-cli",
    hostname,
    platform: "linux",
    agents: [],
    requesterIp: "203.0.113.9",
    userAgent: "synap-cli/1",
    podAdminOrigin: "https://admin.pod.test",
  });
  const view = await getDeviceRequest({
    userCode: res.user_code,
    personId: owner,
  });
  await decideDeviceRequest({
    requestId: view.requestId,
    userCode: res.user_code,
    personId: owner,
    decision: "approve",
  });
  await q(`update device_auth_requests set last_polled_at = null`);
  const got = await collectDeviceToken({ deviceCode: res.device_code });
  if (!got.ok) throw new Error(`collect failed: ${JSON.stringify(got)}`);
  const computerId = got.body.computer.id;
  if (opts.hosts !== false)
    await caller(owner).setHostsServices({
      machineId: computerId,
      enabled: true,
    });
  return computerId;
}

const runnerOf = (
  computerId: string,
  owner = HUMAN,
  seat: string | null = null
): HostRunner => ({ machineUserId: computerId, ownerUserId: owner, seat });
const add = (
  computerId: string,
  who = HUMAN,
  templateSlug = "claude-code",
  role: string | null = null
) =>
  caller(who).addAgent({
    machineId: computerId,
    templateSlug,
    ...(role ? { role } : {}),
  });
const job = async (id: string) =>
  (
    await q<Record<string, unknown>>(`select * from host_jobs where id = $1`, [
      id,
    ])
  )[0]!;
const agentKeys = (agentUserId: string) =>
  q<{ id: string; revoked_at: Date | null; scope: string[] }>(
    `select id, revoked_at, scope from api_keys where user_id = $1`,
    [agentUserId]
  );

/** Click, lease with a runner that runs adds, heartbeat "running". */
async function running(computerId: string, owner = HUMAN) {
  const click = await add(computerId, owner);
  const runner = runnerOf(computerId, owner);
  const leased = await leaseHostJob(runner, { jobKinds: AGENT_ADD });
  if (!leased || leased.id !== click.jobId) throw new Error("not leased");
  await heartbeatHostJob({
    jobId: click.jobId,
    leaseId: leased.leaseId,
    phase: "running",
    runner,
  });
  return { ...click, leaseId: leased.leaseId, runner };
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // What the plain DDL above leaves out, as the migrations declare it: the
  // template practices' ON CONFLICT target (0390), host_jobs' SQL defaults
  // and its one-open-add index (0498).
  await h.client!.exec(
    `create unique index agent_configs_user_preset_unique on agent_configs (user_id, preset_key) where preset_key is not null;
     alter table host_jobs alter column queued_at set default now();
     alter table host_jobs alter column parameters set default '{}'::jsonb;
     create unique index uq_host_jobs_one_open_agent_add on host_jobs ((spec ->> 'agentUserId'))
       where kind = 'agent_add' and status in ('queued', 'leased', 'running');`
  );
  h.admins.add(ADMIN);
  for (const id of [HUMAN, OTHER, LOOSE, STRANGER, ADMIN])
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [id]
    );
  // Their agents' keys work while they hold access to the pod.
  for (const id of [HUMAN, OTHER, LOOSE, STRANGER, ADMIN])
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  for (const [slug, name] of [
    ["claude-code", "Claude Code"],
    ["claude-code-team", "Claude Code (team)"],
  ])
    await q(
      `insert into agent_templates (slug, name, harness, aliases, worker, tried)
       values ($1, $2, 'claude-code', '[]'::jsonb, true, false)`,
      [slug, name]
    );
}, 120_000);

describe("machines.addAgent — the click", () => {
  it("makes the agent on the computer and queues one job that carries no key", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    expect(out).toMatchObject({
      status: "queued",
      agentType: "claude-code",
      templateSlug: "claude-code",
      alreadyQueued: false,
    });
    const row = await job(out.jobId);
    expect(row).toMatchObject({
      status: "queued",
      kind: "agent_add",
      installation_id: null,
      machine_user_id: computerId,
      user_id: HUMAN,
      spec: {
        op: "agent_add",
        templateSlug: "claude-code",
        agentType: "claude-code",
        agentUserId: out.agentUserId,
        role: null,
        seat: null,
      },
    });
    const [agent] = await q<{
      host_user_id: string;
      agent_template_slug: string;
    }>(`select host_user_id, agent_template_slug from users where id = $1`, [
      out.agentUserId,
    ]);
    expect(agent).toEqual({
      host_user_id: computerId,
      agent_template_slug: "claude-code",
    });
    // No key exists before the computer collects it: nothing to leak.
    expect(await agentKeys(out.agentUserId)).toEqual([]);
  });

  // Lane U2: pod admin draws the added agent "Waiting for <computer>…"
  // until its job ends; it reads that off the computers read.
  it("the computers read says where each agent's add stands, with its template", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    const mine = (await caller(HUMAN).list()).find((c) => c.id === computerId);
    expect(mine?.agents.find((a) => a.id === out.agentUserId)).toMatchObject({
      lastAdd: { status: "queued", templateSlug: "claude-code" },
    });
  });

  it("offers the installed agent templates by name", async () => {
    const card = {
      description: null,
      tags: [],
      worker: true,
      mark: null,
      installPackage: null,
    };
    expect(await caller(HUMAN).agentTemplates()).toEqual([
      {
        slug: "claude-code",
        name: "Claude Code",
        harness: "claude-code",
        ...card,
        connect: null,
      },
      {
        slug: "claude-code-team",
        name: "Claude Code (team)",
        harness: "claude-code",
        ...card,
        connect: null,
      },
    ]);
  });

  it("a second click while it waits returns the same job, with its template", async () => {
    const computerId = await connect();
    const first = await add(computerId);
    await expect(add(computerId)).resolves.toEqual({
      ...first,
      alreadyQueued: true,
    });
    const jobs = await q(
      `select id from host_jobs where kind = 'agent_add' and machine_user_id = $1`,
      [computerId]
    );
    expect(jobs).toHaveLength(1);
  });

  it("refuses another template for the same program", async () => {
    const computerId = await connect();
    await add(computerId);
    await expect(
      add(computerId, HUMAN, "claude-code-team")
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/claude-code template/),
      // Typed, so pod admin words it (`data.reasonCode`, init-trpc.ts).
      cause: expect.objectContaining({ reasonCode: "other_template" }),
    });
  });

  it("refuses an agent already working on this computer (no key rotation here)", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    const got = await collectAgentAddKey(run);
    expect(got.ok).toBe(true);
    await finishHostJob({
      jobId: run.jobId,
      leaseId: run.leaseId,
      runner: run.runner,
      verdict: "done",
      durationMs: 10,
    });
    await expect(add(computerId)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already on this computer/),
      cause: expect.objectContaining({ reasonCode: "already_here" }),
    });
  });

  it("never pulls in the person's agent on no computer: it names the move door", async () => {
    await q(
      `insert into users (id, email, user_type, agent_type, created_by_user_id, is_personal_agent, email_verified, timezone, locale)
       values ($1, $1 || '@agents', 'agent', 'claude-code', $2, false, true, 'UTC', 'en')`,
      [`loose-${randomUUID()}`, LOOSE]
    );
    const computerId = await connect(LOOSE);
    await expect(add(computerId, LOOSE)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/Move it onto/),
      cause: expect.objectContaining({ reasonCode: "on_no_computer" }),
    });
    expect(
      await q(`select id from users where host_user_id = $1`, [computerId])
    ).toEqual([]);
  });

  it("an AI's key is refused, and told to ask through agent/connect", async () => {
    const computerId = await connect();
    await expect(
      caller(HUMAN, false).addAgent({
        machineId: computerId,
        templateSlug: "claude-code",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/agent\/connect/),
      cause: expect.objectContaining({ reasonCode: "not_signed_in" }),
    });
    expect(
      await q(`select id from host_jobs where machine_user_id = $1`, [
        computerId,
      ])
    ).toEqual([]);
  });

  it("a stranger and a pod admin find no such computer; an unknown template and a computer that does not install are refused", async () => {
    const computerId = await connect();
    await expect(add(computerId, STRANGER)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(add(computerId, ADMIN)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(add(computerId, HUMAN, "nope")).rejects.toMatchObject({
      code: "NOT_FOUND",
      cause: expect.objectContaining({ reasonCode: "no_template" }),
    });
    const idle = await connect(HUMAN, { hosts: false });
    await expect(add(idle)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/Installs from the pod/),
      cause: expect.objectContaining({ reasonCode: "installs_off" }),
    });
  });
});

describe("machines.addAgent — who leases and collects", () => {
  it("only a runner that names agent_add leases it", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    expect(await leaseHostJob(runnerOf(computerId), {})).toBeNull();
    await expect(
      leaseHostJob(runnerOf(computerId), { jobKinds: AGENT_ADD })
    ).resolves.toMatchObject({
      id: out.jobId,
      kind: "agent_add",
      installation: null,
      spec: { templateSlug: "claude-code", agentUserId: out.agentUserId },
    });
  });

  it("another computer's runner, and another person's, are refused at lease and at collect", async () => {
    const computerId = await connect();
    const otherBox = await connect();
    const theirBox = await connect(OTHER);
    const out = await add(computerId);
    for (const r of [
      runnerOf(otherBox),
      runnerOf(theirBox, OTHER),
      runnerOf(computerId, OTHER),
    ])
      expect(await leaseHostJob(r, { jobKinds: AGENT_ADD })).toBeNull();
    const leased = await leaseHostJob(runnerOf(computerId), {
      jobKinds: AGENT_ADD,
    });
    await heartbeatHostJob({
      jobId: out.jobId,
      leaseId: leased!.leaseId,
      phase: "running",
      runner: runnerOf(computerId),
    });
    for (const r of [
      runnerOf(otherBox),
      runnerOf(theirBox, OTHER),
      runnerOf(computerId, OTHER),
    ])
      await expect(
        collectAgentAddKey({
          jobId: out.jobId,
          leaseId: leased!.leaseId,
          runner: r,
        })
      ).resolves.toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await agentKeys(out.agentUserId)).toEqual([]);
  });

  it("only the runner of the seat the add was queued for leases and collects it", async () => {
    const computerId = await connect();
    // The computer's key is the OS user "ana"'s (0395: one key per seat).
    await q(
      `update api_keys set instance_id = 'seat-ana', instance_label = 'ana' where user_id = $1`,
      [computerId]
    );
    const out = await add(computerId);
    expect((await job(out.jobId)).spec).toMatchObject({ seat: "ana" });
    for (const seat of [null, "bob"])
      expect(
        await leaseHostJob(runnerOf(computerId, HUMAN, seat), {
          jobKinds: AGENT_ADD,
        })
      ).toBeNull();
    const ana = runnerOf(computerId, HUMAN, "ana");
    const leased = await leaseHostJob(ana, { jobKinds: AGENT_ADD });
    expect(leased?.id).toBe(out.jobId);
    await heartbeatHostJob({
      jobId: out.jobId,
      leaseId: leased!.leaseId,
      phase: "running",
      runner: ana,
    });
    await expect(
      collectAgentAddKey({
        jobId: out.jobId,
        leaseId: leased!.leaseId,
        runner: runnerOf(computerId, HUMAN, "bob"),
      })
    ).resolves.toEqual({ ok: false, code: "NOT_FOUND" });
    const got = await collectAgentAddKey({
      jobId: out.jobId,
      leaseId: leased!.leaseId,
      runner: ana,
    });
    expect(got).toMatchObject({ ok: true, body: { seat: "ana" } });
  });

  it("a stale lease id after a re-lease, and a finished job, are refused", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    const runner = runnerOf(computerId);
    const first = await leaseHostJob(runner, { jobKinds: AGENT_ADD });
    await q(
      `update host_jobs set lease_expires_at = now() - interval '1 minute' where id = $1`,
      [out.jobId]
    );
    const second = await leaseHostJob(runner, { jobKinds: AGENT_ADD });
    expect(second?.id).toBe(out.jobId);
    expect(second!.leaseId).not.toBe(first!.leaseId);
    await heartbeatHostJob({
      jobId: out.jobId,
      leaseId: second!.leaseId,
      phase: "running",
      runner,
    });
    await expect(
      collectAgentAddKey({ jobId: out.jobId, leaseId: first!.leaseId, runner })
    ).resolves.toEqual({ ok: false, code: "LEASE_LOST" });
    await finishHostJob({
      jobId: out.jobId,
      leaseId: second!.leaseId,
      runner,
      verdict: "failed",
      durationMs: 10,
    });
    await expect(
      collectAgentAddKey({ jobId: out.jobId, leaseId: second!.leaseId, runner })
    ).resolves.toEqual({ ok: false, code: "LEASE_LOST" });
    expect(await agentKeys(out.agentUserId)).toEqual([]);
  });
});

describe("machines.addAgent — the key", () => {
  it("is handed out only while the job runs, once; it works, carries the agent's grant and no host.runner", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    const runner = runnerOf(computerId);
    const leased = await leaseHostJob(runner, { jobKinds: AGENT_ADD });
    const ask = { jobId: out.jobId, leaseId: leased!.leaseId, runner };
    await expect(collectAgentAddKey(ask)).resolves.toEqual({
      ok: false,
      code: "NOT_STARTED",
    });
    await heartbeatHostJob({ ...ask, phase: "running" });
    const got = await collectAgentAddKey(ask);
    if (!got.ok) throw new Error(`collect refused: ${got.code}`);
    expect(got.body).toMatchObject({
      agentUserId: out.agentUserId,
      agentType: "claude-code",
      templateSlug: "claude-code",
    });
    expect(got.body.displayName).toMatch(/^Claude Code on box-/);
    const status = await apiKeyService.getApiKeyStatus(got.body.apiKey);
    expect(status.status).toBe("valid");
    expect(status.status === "valid" && status.record.userId).toBe(
      out.agentUserId
    );
    await expect(collectAgentAddKey(ask)).resolves.toEqual({
      ok: false,
      code: "ALREADY_COLLECTED",
    });
    const keys = await agentKeys(out.agentUserId);
    expect(keys.map((k) => k.id)).toEqual([got.body.keyId]);
    expect(keys[0]!.scope).not.toContain("host.runner");
    const granted = (await liveGrantsOfKey(got.body.keyId))
      .flatMap((g) => g.permissions)
      .sort();
    expect(granted).toEqual(
      [...(await agentKeyGrant(out.agentUserId)).permissions].sort()
    );
    // The job keeps the key's id, never the key.
    const row = await job(out.jobId);
    expect(row.collected_key_id).toBe(got.body.keyId);
    expect(row.key_collected_at).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(got.body.apiKey);
  });

  it("an agent removed since the click mints nothing and never comes back", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    await q(`delete from users where id = $1`, [run.agentUserId]);
    await expect(collectAgentAddKey(run)).resolves.toEqual({
      ok: false,
      code: "AGENT_CHANGED",
    });
    expect(
      await q(`select id from users where host_user_id = $1`, [computerId])
    ).toEqual([]);
    expect(await agentKeys(run.agentUserId)).toEqual([]);
  });

  it("an add that fails after the collect revokes the key it collected", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    const got = await collectAgentAddKey(run);
    if (!got.ok) throw new Error(got.code);
    await finishHostJob({
      jobId: run.jobId,
      leaseId: run.leaseId,
      runner: run.runner,
      verdict: "failed",
      durationMs: 10,
    });
    const [key] = await agentKeys(run.agentUserId);
    expect(key!.revoked_at).not.toBeNull();
    expect(
      (await apiKeyService.getApiKeyStatus(got.body.apiKey)).status
    ).not.toBe("valid");
  });

  it("an add that stalls after the collect revokes the key it collected", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    const got = await collectAgentAddKey(run);
    if (!got.ok) throw new Error(got.code);
    await q(
      `update host_jobs set lease_expires_at = now() - interval '1 hour' where id = $1`,
      [run.jobId]
    );
    await leaseHostJob(run.runner, { jobKinds: AGENT_ADD });
    expect((await job(run.jobId)).status).toBe("failed");
    const [key] = await agentKeys(run.agentUserId);
    expect(key!.revoked_at).not.toBeNull();
  });
});

describe("machines.addAgent — an open add always ends", () => {
  it("revoking the computer ends it", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    await caller(HUMAN).revoke({ machineId: computerId });
    expect(await job(out.jobId)).toMatchObject({
      status: "failed",
      error: "The computer was revoked.",
      lease_id: null,
    });
  });

  it("removing the agent ends it (the agent delete doors' closer)", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    const got = await collectAgentAddKey(run);
    if (!got.ok) throw new Error(got.code);
    await expect(
      closeOpenAgentAdds(
        agentAddsOf([run.agentUserId]),
        "The agent was removed."
      )
    ).resolves.toBe(1);
    expect(await job(run.jobId)).toMatchObject({
      status: "failed",
      error: "The agent was removed.",
    });
    // Its runner is told the lease is gone, and the key it collected is revoked.
    await expect(
      heartbeatHostJob({
        jobId: run.jobId,
        leaseId: run.leaseId,
        phase: "running",
        runner: run.runner,
      })
    ).resolves.toMatchObject({ ok: false, code: "LEASE_LOST" });
    expect((await agentKeys(run.agentUserId))[0]!.revoked_at).not.toBeNull();
  });

  it("a click no runner took within a day ends: at the next click, and at the next lease", async () => {
    const computerId = await connect();
    const out = await add(computerId);
    const dayAgo = `update host_jobs set queued_at = now() - interval '25 hours' where id = $1`;
    await q(dayAgo, [out.jobId]);
    const again = await add(computerId);
    expect(again.alreadyQueued).toBe(false);
    expect(await job(out.jobId)).toMatchObject({
      status: "failed",
      error: AGENT_ADD_EXPIRED,
    });
    await q(dayAgo, [again.jobId]);
    expect(
      await leaseHostJob(runnerOf(computerId), { jobKinds: AGENT_ADD })
    ).toBeNull();
    expect(await job(again.jobId)).toMatchObject({
      status: "failed",
      error: AGENT_ADD_EXPIRED,
    });
  });
});

describe("machines.addAgent — one agent per program per computer (0530)", () => {
  beforeAll(async () => {
    await h.client!.exec(officialAgentDutiesSeedSql());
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
  const onComputer = (computerId: string) =>
    q<{ id: string }>(
      `select id from users where host_user_id = $1 and agent_type = 'claude-code'`,
      [computerId]
    );

  it("a click with a duty finds the agent waiting here; it wears the duty, never a second agent", async () => {
    const computerId = await connect();
    const first = await add(computerId);
    expect(await roles(first.agentUserId)).toEqual({ default: null, also: [] });
    // No default yet: the duty becomes its default.
    const second = await add(computerId, HUMAN, "claude-code", "reviewer");
    expect(second).toMatchObject({
      agentUserId: first.agentUserId,
      jobId: first.jobId,
      alreadyQueued: true,
    });
    expect(await roles(first.agentUserId)).toEqual({
      default: "reviewer",
      also: [],
    });
    // Another duty: one it can also be; the default stays.
    await add(computerId, HUMAN, "claude-code", "crm-worker");
    expect(await roles(first.agentUserId)).toEqual({
      default: "reviewer",
      also: ["crm-worker"],
    });
    expect(await onComputer(computerId)).toEqual([{ id: first.agentUserId }]);
  });

  it("an agent already working here is refused with its page named, and wears nothing", async () => {
    const computerId = await connect();
    const run = await running(computerId);
    expect((await collectAgentAddKey(run)).ok).toBe(true);
    await finishHostJob({
      jobId: run.jobId,
      leaseId: run.leaseId,
      runner: run.runner,
      verdict: "done",
      durationMs: 10,
    });
    await expect(
      add(computerId, HUMAN, "claude-code", "reviewer")
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(
        /^Claude Code is already on .+\. Give it the Reviewer duty on its page instead of adding a second one\.$/
      ),
      cause: expect.objectContaining({ reasonCode: "already_here" }),
    });
    expect(await roles(run.agentUserId)).toEqual({ default: null, also: [] });
    expect(await onComputer(computerId)).toEqual([{ id: run.agentUserId }]);
  });
});
