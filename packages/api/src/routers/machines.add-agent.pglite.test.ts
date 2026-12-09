/**
 * `machines.addAgent` — add an agent from a template to a computer from pod
 * admin (decision 6d3306dd), end to end on PGlite through the REAL router,
 * the REAL host-job lease and the REAL key collection. A computer is made the
 * only way one is made: the device flow. Stubbed: audit, side effects, the
 * governance verdict (granted).
 *
 * Pinned:
 *   - the click makes the agent on the computer and queues ONE `agent_add`
 *     job whose payload carries no key (no key exists yet);
 *   - a second click while it waits returns the same job and agent;
 *   - only a runner that names `agent_add` leases it (an older one never does);
 *   - the computer collects the key once, only while the job runs; a second
 *     collect is refused; the key works and belongs to the agent;
 *   - a key (an AI's) is refused with the agent/connect path named; a stranger
 *     and a pod admin find no such computer; a computer that does not install
 *     from the pod is refused before anything is made.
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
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
} from "../services/machine-connect.js";
import {
  finishHostJob,
  heartbeatHostJob,
  leaseHostJob,
} from "../services/host-jobs/host-jobs.js";
import { collectAgentAddKey } from "../services/agent-add.js";
import { apiKeyService } from "../services/api-keys.js";
import { machinesRouter } from "./machines.js";

const HUMAN = "human-adds-agent";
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

let computerId = "";
const runner = () => ({ machineUserId: computerId, ownerUserId: HUMAN });
const add = (who = HUMAN) =>
  caller(who).addAgent({ machineId: computerId, templateSlug: "claude-code" });

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The template's practices land ON CONFLICT of this partial unique (0390),
  // which the plain DDL above does not make.
  await h.client!.exec(
    `create unique index agent_configs_user_preset_unique on agent_configs (user_id, preset_key) where preset_key is not null`
  );
  // SQL defaults the plain DDL leaves out, as the migrations declare them.
  await h.client!.exec(
    `alter table host_jobs alter column queued_at set default now();
     alter table host_jobs alter column parameters set default '{}'::jsonb;`
  );
  h.admins.add(ADMIN);
  for (const id of [HUMAN, STRANGER, ADMIN])
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [id]
    );
  // The computer, through the device flow, with no agent yet.
  const res = await createDeviceRequest({
    clientName: "synap-cli",
    hostname: "devbox",
    platform: "linux",
    agents: [],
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
  });
  await q(`update device_auth_requests set last_polled_at = null`);
  const got = await collectDeviceToken({ deviceCode: res.device_code });
  if (!got.ok) throw new Error(`collect failed: ${JSON.stringify(got)}`);
  computerId = got.body.computer.id;
  await q(
    `insert into agent_templates (slug, name, harness, aliases, worker, tried)
     values ('claude-code', 'Claude Code', 'claude-code', '[]'::jsonb, true, false)`
  );
}, 120_000);

const agentsOnComputer = () =>
  q<{ id: string; agent_template_slug: string | null }>(
    `select id, agent_template_slug from users
     where host_user_id = $1 and agent_type = 'claude-code'`,
    [computerId]
  );
const addJobs = () =>
  q<Record<string, unknown>>(
    `select * from host_jobs where kind = 'agent_add' order by queued_at`
  );

describe("machines.addAgent — refusals before anything is made", () => {
  it("a computer that does not install from the pod is refused", async () => {
    await expect(add()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/Installs from the pod/),
    });
    expect(await agentsOnComputer()).toEqual([]);
    expect(await addJobs()).toEqual([]);
    await caller(HUMAN).setHostsServices({
      machineId: computerId,
      enabled: true,
    });
  });

  it("an AI's key is refused, and told to ask through agent/connect", async () => {
    await expect(
      caller(HUMAN, false).addAgent({
        machineId: computerId,
        templateSlug: "claude-code",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/agent\/connect/),
    });
    expect(await addJobs()).toEqual([]);
  });

  it("a stranger and a pod admin find no such computer; an unknown template is refused", async () => {
    await expect(add(STRANGER)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(add(ADMIN)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(HUMAN).addAgent({ machineId: computerId, templateSlug: "nope" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await addJobs()).toEqual([]);
  });
});

describe("machines.addAgent — the click, the lease, the collect", () => {
  let jobId = "";
  let agentUserId = "";
  let leaseId = "";

  it("the click makes the agent on the computer and queues one job with no key", async () => {
    const out = await add();
    expect(out).toMatchObject({
      status: "queued",
      agentType: "claude-code",
      alreadyQueued: false,
    });
    jobId = out.jobId;
    agentUserId = out.agentUserId;
    expect(await agentsOnComputer()).toEqual([
      { id: agentUserId, agent_template_slug: "claude-code" },
    ]);
    const [job] = await addJobs();
    expect(job).toMatchObject({
      id: jobId,
      status: "queued",
      installation_id: null,
      machine_user_id: computerId,
      user_id: HUMAN,
      spec: {
        op: "agent_add",
        templateSlug: "claude-code",
        agentType: "claude-code",
        agentUserId,
        role: null,
        seat: null,
      },
    });
    // No key exists before the computer collects it: nothing to leak.
    expect(
      await q(`select id from api_keys where user_id = $1`, [agentUserId])
    ).toEqual([]);
  });

  it("a second click while it waits returns the same job and agent", async () => {
    const again = await add();
    expect(again).toEqual({
      status: "queued",
      jobId,
      agentUserId,
      agentType: "claude-code",
      alreadyQueued: true,
    });
    expect(await agentsOnComputer()).toHaveLength(1);
    expect(await addJobs()).toHaveLength(1);
  });

  it("only a runner that names agent_add leases it", async () => {
    expect(await leaseHostJob(runner(), {})).toBeNull();
    const job = await leaseHostJob(runner(), { jobKinds: ["agent_add"] });
    expect(job).toMatchObject({
      id: jobId,
      kind: "agent_add",
      installation: null,
      spec: { templateSlug: "claude-code", agentUserId },
    });
    leaseId = job!.leaseId;
  });

  it("the key is handed out only while the job runs, once, and works", async () => {
    await expect(
      collectAgentAddKey({ jobId, leaseId, runner: runner() })
    ).resolves.toEqual({ ok: false, code: "NOT_STARTED" });
    await heartbeatHostJob({
      jobId,
      leaseId,
      phase: "running",
      runner: runner(),
    });
    const got = await collectAgentAddKey({ jobId, leaseId, runner: runner() });
    if (!got.ok) throw new Error(`collect refused: ${got.code}`);
    expect(got.body).toMatchObject({
      agentUserId,
      agentType: "claude-code",
      templateSlug: "claude-code",
      displayName: "Claude Code on devbox",
    });
    const status = await apiKeyService.getApiKeyStatus(got.body.apiKey);
    expect(status.status).toBe("valid");
    expect(status.status === "valid" && status.record.userId).toBe(agentUserId);
    // Once: a second collect gets nothing, and only one key was made.
    await expect(
      collectAgentAddKey({ jobId, leaseId, runner: runner() })
    ).resolves.toEqual({ ok: false, code: "ALREADY_COLLECTED" });
    expect(
      await q(`select id from api_keys where user_id = $1`, [agentUserId])
    ).toHaveLength(1);
    // The key never lands in the job.
    const [row] = await addJobs();
    expect(JSON.stringify(row)).not.toContain(got.body.apiKey);
    expect(row!.key_collected_at).not.toBeNull();

    const done = await finishHostJob({
      jobId,
      leaseId,
      runner: runner(),
      verdict: "done",
      durationMs: 1200,
      output: { detect: { found: true, version: "2.1.0" } },
    });
    expect(done).toMatchObject({ ok: true, installationStatus: null });
    expect((await addJobs())[0]).toMatchObject({ status: "done" });
  });

  it("once settled, a new click queues a new job for the same agent", async () => {
    const next = await add();
    expect(next).toMatchObject({ agentUserId, alreadyQueued: false });
    expect(next.jobId).not.toBe(jobId);
    expect(await agentsOnComputer()).toHaveLength(1);
  });
});
