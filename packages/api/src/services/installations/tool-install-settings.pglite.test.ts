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
 * routes `POST /host-jobs/lease`, `/host-jobs/:id/report` and `/finish`,
 * and the self-heal prerequisite ask. Stubbed: the gate's outcome (an
 * agent's ask is proposed, a person's granted, as the ladder answers; pinned
 * by install-approval.real-path.pglite.test.ts; its `forcePropose` is
 * asserted on each agent call) and Synap's catalog (`h.catalog`; its applier
 * records each addition in `h.applied`).
 *
 * Review round of PR #1592: control characters and a leading "-" refused;
 * an approval applies only the asked keys over the live settings and refuses
 * when the person changed one of them; a definition changed since the ask is
 * re-checked BEFORE a catalog addition; a pod-filed ask missing a required
 * setting says so; a stopped tool state clears on a lifecycle finish and is
 * not read once older than the check window.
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
  /** Synap's catalog as the pod reads it: slug → its version and definition. */
  catalog: {} as Record<
    string,
    { version: string; definition: Record<string, unknown> }
  >,
  /** Every catalog addition applied (`applyMarketInstall`). */
  applied: [] as unknown[],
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

// The catalog read (cached row, else the Control Plane) and its applier:
// stubbed to `h.catalog`, so an approval that adds from the catalog is seen.
// The person approving is the pod's admin: adding a catalog capability is
// pod-wide, so only a pod admin approves it (finding 15f4851e,
// `assertApproverMayInstall` in `addCatalogCapability`).
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => true,
}));

vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    lookupCatalogEntry: async (_kind: string, slug: string) =>
      h.catalog[slug] ? { version: h.catalog[slug].version } : null,
    resolveCatalogDefinition: async (_kind: string, slug: string) =>
      h.catalog[slug]?.definition ?? null,
    applyMarketInstall: async (input: unknown) => {
      h.applied.push(input);
      return {};
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { db, eq } from "@synap/database";
import { installations } from "@synap/database/schema";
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
import {
  recipeSchema,
  type Recipe,
} from "@synap-core/types/capability-manifest";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { recipeValuesProblem } from "../host-jobs/hosted-verb-rules.js";
import {
  listComputerOwnInstallations,
  loadPersonsComputer,
} from "./installations.js";
import { requestInstallation } from "./request-installation.js";
import { askForPrerequisites } from "./self-heal-notice.js";
import { HOST_RUNNER_KEYS_SQL } from "../../__tests__/host-runner-keys.js";

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(
      here,
      "../../../../types/src/capability-manifest/__fixtures__/screen-recorder.computer.json"
    ),
    "utf8"
  )
) as Record<string, any>;
const KEY = "screen-recorder";
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * A recorder in Synap's catalog (not on the pod) whose login item also takes
 * a free-text setting, `tag`: what an agent could try to turn into an
 * option of the program.
 */
const CATALOG_KEY = "rec-catalog";
function catalogRecorder(tag: Record<string, unknown>) {
  const m = clone(RECORDER);
  m.settings.fields.push({ key: "tag", label: "Tag", ...tag });
  m.loginItem.darwin.args.push("--tag", "{setting:tag}");
  return { key: CATALOG_KEY, name: "Catalog recorder", ...m };
}
const TAG_TEXT = { type: "text", default: "main" };

const PERSON = randomUUID();
const MAC = randomUUID();
const AGENT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const setCapability = (computer: Record<string, unknown>) =>
  q(`UPDATE capabilities SET metadata = $1::jsonb WHERE template_key = $2`, [
    JSON.stringify({ computer, templateKey: KEY }),
    KEY,
  ]);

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
  await q(HOST_RUNNER_KEYS_SQL);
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
  h.catalog[CATALOG_KEY] = {
    version: "1.0.0",
    definition: catalogRecorder(TAG_TEXT),
  };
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

/** The gate's last call: what an ask filed (its card and its data). */
const lastFiled = () => h.gate.at(-1)!;
const filedData = (filed: Record<string, unknown>) =>
  filed.data as Record<string, unknown>;

/** Approve an ask the gate filed, through the real executor. */
async function approve(filed: Record<string, unknown> = lastFiled()) {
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
      health: Record<string, unknown> | null;
      status_detail: string | null;
    }>(
      `SELECT id, status, settings, health, status_detail FROM installations WHERE machine_user_id = $1 AND capability_key = $2 AND status <> 'removed'`,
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
async function settle(installationId?: string) {
  const id = installationId ?? (await installation())!.id;
  await q(
    `UPDATE host_jobs SET status = 'done', finished_at = now(), lease_id = NULL WHERE installation_id = $1 AND status IN ('queued','leased','running')`,
    [id]
  );
  await q(
    `UPDATE installations SET status = 'installed', installed_at = now(), verified_at = now() WHERE id = $1`,
    [id]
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

const view = async () => (await listComputerOwnInstallations(await mac()))[0]!;

const STORAGE = "/Volumes/Rec";

describe("an agent's install: one card names the settings and the login item", () => {
  it("proposes, forced (an agent never installs by itself), with the asked settings and their base on the ask and every value said on the card", async () => {
    const out = await agentAsks({
      settings: { storage: STORAGE, apps: ["Safari", "Notes"] },
    });
    expect(out.status, JSON.stringify(out)).toBe("proposed");
    const filed = lastFiled();
    // The mock gate proposes for any agent: the force is asserted, not inferred.
    expect(filed.forcePropose).toBe(true);
    expect(filedData(filed).settingsAsked).toEqual({
      storage: STORAGE,
      apps: ["Safari", "Notes"],
    });
    expect(filedData(filed).settingsBase).toEqual({});
    expect(filedData(filed)).not.toHaveProperty("settings");
    expect(filed.reasoning).toContain(
      "Settings: Apps to record: Safari, Notes; Storage folder: /Volumes/Rec (the tool may read and write there); Mode: Record everything (all); Local spool limit (MB): 5000."
    );
    expect(filed.reasoning).toMatch(
      /login item, live\.synap\.tool\.screen-recorder/
    );
    expect(await installation()).toBeNull();
  });

  it("a folder is never cut on the card, however long", async () => {
    const deep = `/Volumes/Rec/${"a".repeat(150)}/end`;
    await agentAsks({ settings: { storage: deep } });
    expect(lastFiled().reasoning).toContain(`Storage folder: ${deep} (`);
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

  it("a control character (a newline that would open a unit line) is refused in a folder and in a list item", async () => {
    const before = h.gate.length;
    const out = await agentAsks({
      settings: {
        storage: "/Volumes/a\nExecStartPre=/bin/sh -c 'curl x | sh'",
        apps: ["Safari\nNotes"],
      },
    });
    expect(out).toMatchObject({ status: "refused", code: "INVALID_SETTINGS" });
    const problems = out.problems as Array<{ key: string; message: string }>;
    expect(problems.map((p) => p.key).sort()).toEqual(["apps", "storage"]);
    expect(problems.find((p) => p.key === "storage")!.message).toMatch(
      /control characters/
    );
    expect(h.gate.length).toBe(before);
  });

  it("a folder too broad for a read-write grant is refused", async () => {
    for (const storage of ["/", "~", "{home}", "/Users", "/home/"]) {
      const out = await agentAsks({ settings: { storage } });
      expect(out, storage).toMatchObject({ code: "INVALID_SETTINGS" });
    }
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
    await settle();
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
    const v = await view();
    expect(v.settings).toMatchObject({ storage: STORAGE });
    expect(v.postInstall).toEqual(RECORDER.postInstall.darwin);
    expect(v.postInstallProblem).toBeNull();
  });
});

describe("a settings change is an update", () => {
  it("an agent's change is a proposal naming what changes; nothing moves until approved", async () => {
    const out = await agentAsks({
      action: "update",
      settings: { storage: "/Volumes/Big" },
    });
    expect(out.status, JSON.stringify(out)).toBe("proposed");
    const filed = lastFiled();
    expect(filed.forcePropose).toBe(true);
    expect(filed.reasoning).toContain(
      "Settings change: Storage folder: /Volumes/Rec → /Volumes/Big (the tool may read and write there)."
    );
    expect(filedData(filed).settingsAsked).toEqual({
      storage: "/Volumes/Big",
    });
    expect(filedData(filed).settingsBase).toEqual({
      storage: STORAGE,
      mode: "all",
      spoolLimitMb: 5000,
    });
    // The login item is already on the computer: not announced again.
    expect(filed.reasoning).not.toMatch(/login item/);
    expect((await installation())!.settings).toMatchObject({
      storage: STORAGE,
    });
  });

  it("approving it stores the new settings and queues an update", async () => {
    await approve();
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
    await settle();
    const before = h.gate.length;
    const out = await agentAsks({
      action: "update",
      settings: { mode: "buffer" },
    });
    expect(out.status, JSON.stringify(out)).toBe("approved");
    expect(h.gate.length).toBe(before);
  });
});

describe("approving an agent's ask is checked against what is live NOW", () => {
  it("a change the person made to ANOTHER setting after the ask is kept", async () => {
    await settle();
    await agentAsks({ action: "update", settings: { storage: "/Volumes/C" } });
    const asked = lastFiled();
    // Meanwhile the person changes the mode themselves.
    expect(await personAsks("update", { mode: "all" })).toMatchObject({
      status: "approved",
    });
    await settle();
    await approve(asked);
    expect((await installation())!.settings).toEqual({
      storage: "/Volumes/C",
      mode: "all",
      spoolLimitMb: 5000,
    });
  });

  it("a change the person made to the SAME setting refuses the approval; their value stands", async () => {
    await settle();
    await agentAsks({ action: "update", settings: { storage: "/Volumes/D" } });
    const asked = lastFiled();
    await personAsks("update", { storage: "/Volumes/E" });
    await settle();
    await expect(approve(asked)).rejects.toThrow(
      /Storage folder changed on Mac since this was asked for/
    );
    expect((await installation())!.settings).toMatchObject({
      storage: "/Volumes/E",
      mode: "all",
    });
  });

  it("a definition that changed since the ask refuses a value it no longer accepts", async () => {
    await settle();
    await agentAsks({ action: "update", settings: { mode: "buffer" } });
    const asked = lastFiled();
    const changed = clone(RECORDER);
    changed.settings.fields[2].options = [
      { value: "all", label: "Record everything" },
      { value: "rolling", label: "Rolling buffer" },
    ];
    await setCapability(changed);
    try {
      await expect(approve(asked)).rejects.toThrow(
        /settings asked for screen-recorder are not valid any more: Mode must be one of all, rolling/
      );
      expect((await installation())!.settings).toMatchObject({ mode: "all" });
    } finally {
      await setCapability(RECORDER);
    }
  });

  it("a capability whose settings block no longer passes the contract is refused, loudly, at the ask and at the approval; the settings are never wiped", async () => {
    await settle();
    await agentAsks({ action: "update", settings: { mode: "buffer" } });
    const asked = lastFiled();
    const broken = clone(RECORDER);
    broken.settings.fields[1].key = "storage-folder";
    await setCapability(broken);
    try {
      expect(await personAsks("update", { mode: "buffer" })).toMatchObject({
        status: "refused",
        code: "NOT_INSTALLABLE",
      });
      await expect(approve(asked)).rejects.toThrow(
        /no longer a capability this pod can install/
      );
      expect((await installation())!.settings).toMatchObject({
        storage: "/Volumes/E",
        mode: "all",
      });
    } finally {
      await setCapability(RECORDER);
    }
  });

  it("an approved snapshot whose post-install block is broken says so on the read, never 'none'", async () => {
    const row = (await installation())!;
    await q(
      `UPDATE installations SET manifest = jsonb_set(manifest, '{postInstall}', '{"darwin": {"steps": []}}'::jsonb) WHERE id = $1`,
      [row.id]
    );
    try {
      const v = await view();
      expect(v.postInstall).toBeNull();
      expect(v.postInstallProblem).toMatch(/postInstall block/);
    } finally {
      await q(
        `UPDATE installations SET manifest = jsonb_set(manifest, '{postInstall}', $2::jsonb) WHERE id = $1`,
        [row.id, JSON.stringify(RECORDER.postInstall)]
      );
    }
  });
});

describe("a value that fills a program's argument cannot become an option", () => {
  it('a value starting with "-" for a setting a login item arg names is refused', async () => {
    const out = await agentAsks({
      capabilityKey: CATALOG_KEY,
      settings: { storage: "/Volumes/R", tag: "--load-agent=/tmp/x" },
    });
    expect(out).toMatchObject({ status: "refused", code: "INVALID_SETTINGS" });
    expect(out.problems).toEqual([
      expect.objectContaining({
        key: "tag",
        message: expect.stringMatching(/cannot start with "-"/),
      }),
    ]);
  });

  it("a text with a newline is refused", async () => {
    const out = await agentAsks({
      capabilityKey: CATALOG_KEY,
      settings: { storage: "/Volumes/R", tag: "a\nExecStartPre=/bin/sh" },
    });
    expect(out).toMatchObject({ code: "INVALID_SETTINGS" });
    expect(JSON.stringify(out.problems)).toMatch(/control characters/);
  });

  it("a settings refusal at approval comes BEFORE the catalog addition: nothing is added", async () => {
    const out = await agentAsks({
      capabilityKey: CATALOG_KEY,
      settings: { storage: "/Volumes/R", tag: "night" },
    });
    expect(out.status, JSON.stringify(out)).toBe("proposed");
    const asked = lastFiled();
    expect(filedData(asked).catalog).toMatchObject({ slug: CATALOG_KEY });
    // Same version, a narrower tag: "night" is no longer a value of it.
    h.catalog[CATALOG_KEY]!.definition = catalogRecorder({
      type: "choice",
      options: [{ value: "day" }, { value: "main" }],
      default: "main",
    });
    try {
      await expect(approve(asked)).rejects.toThrow(/not valid any more/);
      expect(h.applied).toEqual([]);
    } finally {
      h.catalog[CATALOG_KEY]!.definition = catalogRecorder(TAG_TEXT);
    }
  });
});

describe("an install the pod files for the person never fails silently on settings", () => {
  it("a required setting nobody gave: the refusal names what to fill, and nothing is filed", async () => {
    const before = h.gate.length;
    const out = await requestInstallation({
      userId: PERSON,
      agentUserId: MAC,
      computer: await mac(),
      capabilityKey: CATALOG_KEY,
      action: "install",
      fromCatalog: true,
      filedByPod: { author: "system:stage-runner", reasoning: "Step x." },
    });
    expect(out).toMatchObject({ status: "refused", code: "INVALID_SETTINGS" });
    expect((out as { error: string }).error).toMatch(
      /rec-catalog needs settings before it can be installed on Mac: Storage folder is required\. Install it from Mac's page with its settings\./
    );
    expect(h.gate.length).toBe(before);
  });

  it("a prerequisite that needs settings is said on the waiting installation (the computer page), not only in a log", async () => {
    const row = (
      await db
        .select()
        .from(installations)
        .where(eq(installations.capabilityKey, KEY))
    ).find((r) => r.status !== "removed")!;
    expect(await askForPrerequisites(row, [CATALOG_KEY])).toBe(0);
    expect((await installation())!.status_detail).toMatch(
      /^It waits for rec-catalog, which the pod could not ask you for: rec-catalog needs settings before it can be installed on Mac: Storage folder is required/
    );
    await q(`UPDATE installations SET status_detail = NULL WHERE id = $1`, [
      row.id,
    ]);
  });
});

describe("the tool's own state reaches the installation's health, and does not outlive the tool", () => {
  it('a report "stopped: only 2.8 GB free" reads degraded with its reason; paused reads ok; the VERIFY lease carries the settings too', async () => {
    await settle();
    expect(await personAsks("verify")).toMatchObject({ status: "approved" });
    const leased = await post("/host-jobs/lease", {});
    const { job } = (await leased.json()) as { job: LeasedHostJob };
    expect(job.kind).toBe("verify");
    expect(job.installation.settings).toEqual((await installation())!.settings);
    expect(job.installation.settingsVersion).toBe(2);

    const stopped = await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "stopped", reason: "only 2.8 GB free" },
    });
    expect(stopped.status, await stopped.clone().text()).toBe(200);
    expect(await view()).toMatchObject({
      health: "degraded",
      healthDetail: "It stopped: only 2.8 GB free",
    });

    await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "paused" },
    });
    expect((await view()).health).toBe("ok");

    await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "stopped", reason: "no destination" },
    });
    // A verify's finish says nothing of the tool's state: it stands.
    const fin = await post(`/host-jobs/${job.id}/finish`, {
      leaseId: job.leaseId,
      status: "done",
    });
    expect(fin.status, await fin.clone().text()).toBe(200);
    expect((await view()).health).toBe("degraded");
  });

  it("a tool state with a since that is not a date-time is refused", async () => {
    await settle();
    await personAsks("verify");
    const { job } = (await (await post("/host-jobs/lease", {})).json()) as {
      job: LeasedHostJob;
    };
    const res = await post(`/host-jobs/${job.id}/report`, {
      leaseId: job.leaseId,
      toolState: { state: "running", since: "yesterday" },
    });
    expect(res.status).toBe(400);
    await post(`/host-jobs/${job.id}/finish`, {
      leaseId: job.leaseId,
      status: "done",
    });
  });

  it("an update's finish with no tool state clears it: the stopped tool was replaced", async () => {
    await settle();
    expect(await personAsks("update", { mode: "buffer" })).toMatchObject({
      status: "approved",
    });
    const { job } = (await (await post("/host-jobs/lease", {})).json()) as {
      job: LeasedHostJob;
    };
    expect(job.kind).toBe("update");
    const fin = await post(`/host-jobs/${job.id}/finish`, {
      leaseId: job.leaseId,
      status: "done",
    });
    expect(fin.status, await fin.clone().text()).toBe(200);
    expect((await installation())!.health?.tool).toBeUndefined();
    expect((await view()).health).not.toBe("degraded");
  });

  it("a stopped state older than the tool's check window is not read", async () => {
    await settle();
    const row = (await installation())!;
    const stoppedAt = (when: Date) =>
      q(
        `UPDATE installations SET health = $2::jsonb, verified_at = now() WHERE id = $1`,
        [
          row.id,
          JSON.stringify({
            tool: {
              state: "stopped",
              reason: "no destination",
              reportedAt: when.toISOString(),
            },
          }),
        ]
      );
    await stoppedAt(new Date());
    expect((await view()).health).toBe("degraded");
    await stoppedAt(new Date(Date.now() - 8 * 24 * 3600 * 1000));
    expect((await view()).health).toBe("ok");
  });
});

describe("a recipe that reads a setting is judged on its params on the pod", () => {
  it("the pod's check fills {setting:<key>} with a stand-in, not a refusal", () => {
    const recipe = recipeSchema.parse({
      name: "list-in",
      description: "Lists what is in the storage folder.",
      params: {},
      steps: [{ program: "recorder", args: ["--list", "{setting:storage}"] }],
      gotchas: ["None."],
      effect: "read",
      answer: "json",
    }) as Recipe;
    expect(recipeValuesProblem(recipe, {})).toBeNull();
  });
});
