/**
 * One install flow for every computer tool (founder decision 8023c577, design
 * a634cc30), the contract half: a tool's settings are checked when asked,
 * shown on the card, stored on the installation, changed by an update (the
 * person's applies, an agent's proposes) and leased to the computer with the
 * manifest they were checked against; the tool's own state ("stopped: only
 * 2.8 GB free") reaches the installation's health. The capability is the
 * screen recorder's computer blocks (`@synap-core/types` fixture), on the pod.
 *
 * On PGlite through the real doors: `requestInstallation` (the rule both the
 * Hub REST door and MCP use), MCP `synap_request_installation`, the
 * `installation/request` executor, the reconciler, and the runner's Hub REST
 * routes `POST /host-jobs/lease` and `/host-jobs/:id/report`. Stubbed: the
 * gate's outcome (an agent's ask is proposed, a person's granted, as the
 * ladder answers; pinned by install-approval.real-path.pglite.test.ts).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  gate: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
      h.gate.push(opts);
      return opts.agentUserId
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: "installation.request",
            reviewUrl: "https://pod.example/review",
          }
        : { granted: true };
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { registerHostJobsRoutes } from "../../routers/hub-protocol/rest/host-jobs.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { installationHandlers } from "../../routers/mcp/handlers/installations.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import type { ProposalExecutorArgs } from "../../routers/proposals/execution-registry.js";
import { registerInstallationExecutors } from "../../routers/proposals/executors/installations.js";
import type { McpToolHandler } from "../../routers/mcp/handlers/shared.js";
import type { LeasedHostJob } from "@synap-core/types/host-jobs";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  listComputerOwnInstallations,
  loadPersonsComputer,
} from "./installations.js";
import { requestInstallation } from "./request-installation.js";

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(
      here,
      "../../../../types/src/capability-manifest/__fixtures__/screen-recorder.computer.json"
    ),
    "utf8"
  )
) as Record<string, unknown>;
const KEY = "screen-recorder";

const PERSON = randomUUID();
const MAC = randomUUID();
const AGENT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_metadata) VALUES
      ($1, 'a@x', 'person', 'human', NULL, NULL, NULL, '{}'::jsonb),
      ($2, 'm@x', 'Mac', 'agent', 'machine', $1, NULL, $4::jsonb),
      ($3, 'c@x', 'Claude Code', 'agent', 'claude-code', $1, $2, '{}'::jsonb)`,
    [
      PERSON,
      MAC,
      AGENT,
      JSON.stringify({
        platform: "darwin",
        arch: "arm64",
        hostsServices: true,
      }),
    ]
  );
  // On the pod as the applier stores it: the computer blocks under
  // `metadata.computer` (create-from-definition.computer-blocks.test.ts).
  await q(
    `INSERT INTO capabilities (id, name, template_key, metadata) VALUES ($1, 'Screen recorder', $2, $3::jsonb)`,
    [
      randomUUID(),
      KEY,
      JSON.stringify({ computer: RECORDER, templateKey: KEY }),
    ]
  );
  registerInstallationExecutors();
}, 60_000);

const mac = async () => (await loadPersonsComputer(PERSON, MAC))!;

const personAsks = async (
  action: "install" | "update" | "verify" | "remove",
  settings?: Record<string, unknown>
) =>
  requestInstallation({
    userId: PERSON,
    agentUserId: null,
    computer: await mac(),
    capabilityKey: KEY,
    action,
    ...(settings ? { settings } : {}),
  });

async function agentAsks(args: Record<string, unknown>) {
  const res = await (installationHandlers as Record<string, McpToolHandler>)
    .synap_request_installation!({
    toolName: "synap_request_installation",
    args: { capabilityKey: KEY, computer: MAC, ...args },
    userId: PERSON,
    agentUserId: AGENT,
    apiKeyScopes: ["mcp.read", "mcp.write"],
  } as never);
  return JSON.parse((res.content[0] as { text: string }).text) as Record<
    string,
    unknown
  >;
}

/** Approve the last proposal the gate filed, through the real executor. */
async function approveLastAsk() {
  const filed = h.gate.at(-1)!;
  const data = {
    source: "intelligence",
    targetType: "installation",
    changeType: "request",
    data: filed.data,
  } as Record<string, unknown>;
  const proposalId = randomUUID();
  await q(
    `INSERT INTO proposals (id, target_type, target_id, proposal_type, data, status, revision_history, created_at, updated_at)
     VALUES ($1, 'installation', $2, 'request', $3::jsonb, 'pending', '[]'::jsonb, now(), now())`,
    [proposalId, MAC, JSON.stringify(data)]
  );
  await proposalExecRegistry
    .resolve("installation/request", "request")!
    .execute({
      proposal: {
        id: proposalId,
        targetType: "installation",
        targetId: MAC,
        proposalType: "request",
        workspaceId: null,
        sessionId: null,
        projectId: null,
        agentUserId: AGENT,
        sourceMessageId: null,
        data,
      },
      payload: data,
      userId: PERSON,
      input: { proposalId },
      ctx: {} as ProposalExecutorArgs["ctx"],
      deps: {
        db: null,
        emitProposalReviewed: () => {},
        reportProposalOutcome: () => {},
        stampProjectMembership: async () => {},
        resolveMessagingAccountForPlatform: async () => null,
      },
    } as unknown as ProposalExecutorArgs);
}

async function installation() {
  const rows = (
    await q<{
      id: string;
      status: string;
      settings: Record<string, unknown>;
    }>(
      `SELECT id, status, settings FROM installations WHERE machine_user_id = $1 AND capability_key = $2 AND status <> 'removed'`,
      [MAC, KEY]
    )
  ).rows;
  return rows[0] ?? null;
}

async function openJobs(installationId: string) {
  return (
    await q<{ id: string; kind: string }>(
      `SELECT id, kind FROM host_jobs WHERE installation_id = $1 AND status IN ('queued','leased','running') ORDER BY queued_at`,
      [installationId]
    )
  ).rows;
}

/** The job ran and the tool is installed (what a done finish leaves). */
async function settle(installationId: string) {
  await q(
    `UPDATE host_jobs SET status = 'done', finished_at = now(), lease_id = NULL WHERE installation_id = $1 AND status IN ('queued','leased','running')`,
    [installationId]
  );
  await q(
    `UPDATE installations SET status = 'installed', installed_at = now(), verified_at = now() WHERE id = $1`,
    [installationId]
  );
}

/** The Mac's own runner key, as `hubAuthMiddleware` sets it. */
function macRunner(): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write", "host.runner"]);
    c.set("userId", PERSON);
    c.set("agentUserId", MAC);
    await next();
  });
  registerHostJobsRoutes(app);
  return app;
}

const post = (path: string, body: unknown) =>
  macRunner().request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const STORAGE = "/Volumes/Rec";

describe("an agent's install: one card names the settings and the login item", () => {
  it("proposes, with the resolved settings on the ask and said on the card", async () => {
    const out = await agentAsks({
      settings: { storage: STORAGE, apps: ["Safari", "Notes"] },
    });
    expect(out.status, JSON.stringify(out)).toBe("proposed");
    const filed = h.gate.at(-1)!;
    expect((filed.data as Record<string, unknown>).settings).toEqual({
      apps: ["Safari", "Notes"],
      storage: STORAGE,
      mode: "all",
      spoolLimitMb: 5000,
    });
    expect(filed.reasoning).toMatch(
      /Settings: Apps to record: Safari, Notes; Storage folder: \/Volumes\/Rec; Mode: all; Local spool limit \(MB\): 5000\./
    );
    expect(filed.reasoning).toMatch(/login item, live\.synap\.recorder/);
    expect(await installation()).toBeNull();
  });

  it("a bad value is refused with each problem named, and nothing is filed", async () => {
    const before = h.gate.length;
    const out = await agentAsks({
      settings: { storage: "Movies", mode: "everything" },
    });
    expect(out).toMatchObject({ status: "refused", code: "INVALID_SETTINGS" });
    expect(
      (out.problems as Array<{ key: string }>).map((p) => p.key).sort()
    ).toEqual(["mode", "storage"]);
    expect(h.gate.length).toBe(before);
  });
});

describe("a person's install applies at once; the computer leases the settings", () => {
  it("a required setting missing is refused, nothing stored", async () => {
    const out = await personAsks("install", { apps: ["Safari"] });
    expect(out).toMatchObject({
      status: "refused",
      code: "INVALID_SETTINGS",
      httpStatus: 400,
    });
    expect(await installation()).toBeNull();
  });

  it("stores the resolved settings on the installation and queues the install", async () => {
    const out = await personAsks("install", { storage: STORAGE });
    expect(out.status, JSON.stringify(out)).toBe("approved");
    const row = (await installation())!;
    expect(row.settings).toEqual({
      storage: STORAGE,
      mode: "all",
      spoolLimitMb: 5000,
    });
    expect((await openJobs(row.id)).map((j) => j.kind)).toEqual(["install"]);
  });

  it("the lease hands the computer the settings, their version, and the approved login item and post-install steps", async () => {
    const res = await post("/host-jobs/lease", { os: "darwin", arch: "arm64" });
    expect(res.status).toBe(200);
    const { job } = (await res.json()) as { job: LeasedHostJob };
    expect(job.kind).toBe("install");
    expect(job.installation.settings).toEqual({
      storage: STORAGE,
      mode: "all",
      spoolLimitMb: 5000,
    });
    expect(job.installation.settingsVersion).toBe(2);
    expect(job.installation.manifest.loginItem).toEqual(RECORDER.loginItem);
    expect(job.installation.manifest.postInstall).toEqual(RECORDER.postInstall);
  });

  it("a check or a removal takes no settings", async () => {
    await settle((await installation())!.id);
    expect(await personAsks("verify", { mode: "buffer" })).toMatchObject({
      status: "refused",
      code: "INVALID_SETTINGS",
    });
    expect(await personAsks("remove", { mode: "buffer" })).toMatchObject({
      status: "refused",
      code: "INVALID_SETTINGS",
    });
  });

  it("the installation read returns its settings and this Mac's post-install steps", async () => {
    const [view] = await listComputerOwnInstallations(await mac());
    expect(view!.settings).toMatchObject({ storage: STORAGE });
    expect(view!.postInstall).toEqual(
      (RECORDER.postInstall as Record<string, unknown>).darwin
    );
  });
});

describe("a settings change is an update", () => {
  it("an agent's change is a proposal naming what changes; nothing moves until approved", async () => {
    const out = await agentAsks({
      action: "update",
      settings: { storage: "/Volumes/Big" },
    });
    expect(out.status, JSON.stringify(out)).toBe("proposed");
    const filed = h.gate.at(-1)!;
    expect(filed.reasoning).toMatch(
      /Settings change: Storage folder: \/Volumes\/Rec → \/Volumes\/Big\./
    );
    // The login item is already on the computer: not announced again.
    expect(filed.reasoning).not.toMatch(/login item/);
    expect((await installation())!.settings).toMatchObject({
      storage: STORAGE,
    });
  });

  it("approving it stores the new settings and queues an update", async () => {
    await approveLastAsk();
    const row = (await installation())!;
    expect(row.settings).toEqual({
      storage: "/Volumes/Big",
      mode: "all",
      spoolLimitMb: 5000,
    });
    expect((await openJobs(row.id)).map((j) => j.kind)).toEqual(["update"]);
  });

  it("the person's own change applies at once, as an update", async () => {
    const row = (await installation())!;
    await settle(row.id);
    const out = await personAsks("update", { mode: "buffer" });
    expect(out.status).toBe("approved");
    expect((await installation())!.settings).toMatchObject({
      storage: "/Volumes/Big",
      mode: "buffer",
    });
    expect((await openJobs(row.id)).map((j) => j.kind)).toEqual(["update"]);
  });

  it("asking again for the settings it has is a repair: no card", async () => {
    await settle((await installation())!.id);
    const before = h.gate.length;
    const out = await agentAsks({
      action: "update",
      settings: { mode: "buffer" },
    });
    expect(out.status, JSON.stringify(out)).toBe("approved");
    expect(h.gate.length).toBe(before);
  });
});

describe("the tool's own state reaches the installation's health", () => {
  it('a report "stopped: only 2.8 GB free" reads degraded with its reason; paused reads ok', async () => {
    await settle((await installation())!.id);
    expect(await personAsks("verify")).toMatchObject({ status: "approved" });
    const leased = await post("/host-jobs/lease", {});
    const { job } = (await leased.json()) as { job: LeasedHostJob };
    expect(job.kind).toBe("verify");

    const stopped = await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "stopped", reason: "only 2.8 GB free" },
    });
    expect(stopped.status, await stopped.clone().text()).toBe(200);
    let [view] = await listComputerOwnInstallations(await mac());
    expect(view).toMatchObject({
      health: "degraded",
      healthDetail: "It stopped: only 2.8 GB free",
    });

    await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "paused" },
    });
    [view] = await listComputerOwnInstallations(await mac());
    expect(view!.health).toBe("ok");
  });
});
