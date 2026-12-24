/**
 * Tool data where you choose (wave d7da2a59, founder decision 0cdd4dff): a
 * tool declares a `location` setting, one of the person's computers and a
 * folder on it, and the pod makes it ready under the same governance as the
 * install. The recorder runs on the Mac and keeps its clips on the devbox.
 *
 * On PGlite through the real doors: `requestInstallation` (a person's own
 * ask, and the pod's own engine ask), the `installation/request` executor
 * (approval), the reconciler, the runner's Hub REST `POST /host-jobs/lease`
 * and `/finish` as the devbox and as the Mac, the real library creation
 * (`EntityRepository` + the facet door) and the tRPC `installations.forCapability`
 * read. Stubbed: the gate's outcome (an agent's or the pod's ask is proposed,
 * a person's granted, as in tool-install-settings.pglite.test.ts).
 *
 * Measured here:
 *   - a location on another person's computer is refused at the ask (404,
 *     nothing stored) AND at the approval (the computer left the person's
 *     roster after the ask); a computer whose system is unknown is refused;
 *   - a person's install with a location: the engine missing on the devbox
 *     files ONE engine ask there (the pod's, with the folder as its setting),
 *     the library at `devbox:/data/screen-library` is created (storage
 *     computer, engine = this capability), and the Mac's own folder is ensured;
 *   - approving the engine ask installs it there and queues the built-in
 *     `folder-ensure` on its installation; the devbox runner leases it with
 *     no manifest recipe and no input; a folder that is not writable is said
 *     on that installation; the form reads the devbox's free space;
 *   - the Mac's lease hands the runner its location with the library's id;
 *   - with the engine in place, a settings change queues the folder job on
 *     the devbox's installation, files no second ask, and links the same
 *     library (no second one).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    gate: [] as Array<Record<string, unknown>>,
    /** ONE PGlite for the barrel and for the seeders that read `client-pg` directly. */
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    /** postgres.js's `unsafe`, as the event store calls it, on the same PGlite. */
    unsafe: async (text: string, params: unknown[] = []) =>
      (await state.client!.query(text, params)).rows,
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: { unsafe: state.unsafe },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// The library role seeder and the entity door read `client-pg` itself.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  // The event store the entity and facet doors append to, on this PGlite.
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({ unsafe: h.unsafe }),
  };
});

vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
      h.gate.push(opts);
      // As the real gate: an agent's ask, and any ask the pod files
      // (forcePropose), is a proposal; only the person's own applies.
      return opts.agentUserId || opts.forcePropose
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

vi.mock("../capabilities/marketplace-install.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  lookupCatalogEntry: async () => null,
  resolveCatalogDefinition: async () => null,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { ensureLibraryRoleProfile } from "@synap/database";
import { registerHostJobsRoutes } from "../../routers/hub-protocol/rest/host-jobs.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import type { ProposalExecutorArgs } from "../../routers/proposals/execution-registry.js";
import { registerInstallationExecutors } from "../../routers/proposals/executors/installations.js";
import { router } from "../../trpc.js";
import { installationsRouter } from "../../routers/installations.js";
import type { LeasedHostJob } from "@synap-core/types/host-jobs";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { loadPersonsComputer } from "./installations.js";
import { requestInstallation } from "./request-installation.js";
import { HOST_RUNNER_KEYS_SQL } from "../../__tests__/host-runner-keys.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(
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

/** The recorder, on macOS and Linux, with where its clips live. */
const RECORDER = (() => {
  const m = clone(FIXTURE);
  m.placement.platforms = [{ os: "darwin" }, { os: "linux" }];
  m.install.linux = {
    steps: m.install.darwin.steps,
    bins: { recorder: "{tools}/recorder/recorder" },
  };
  m.verify.linux = {
    command: ["{tools}/recorder/recorder", "--version"],
    expect: { exitCode: 0 },
  };
  m.settings.fields.push({
    key: "storeOn",
    label: "Store recordings on",
    type: "location",
    engine: { setting: "storage", itemKind: "content-asset" },
  });
  return m;
})();

const PERSON = randomUUID();
const STRANGER = randomUUID();
const MAC = randomUUID();
const DEVBOX = randomUUID();
const NOOS = randomUUID();
const THEIRS = randomUUID();
const AGENT = randomUUID();
const THEIR_LIBRARY = randomUUID();
const OTHER_NOTE = "Its last check said something else.";
const PATH = "/data/screen-library";
const MAC_STORAGE = "/Volumes/Rec/spool";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const meta = (platform: string | null) =>
  JSON.stringify({
    ...(platform ? { platform, arch: "arm64" } : {}),
    hostsServices: true,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The shared DDL emits no composite primary key; the library role seeder
  // upserts `profile_properties` ON CONFLICT on one. Derived from the schema,
  // as libraries.pglite.test.ts declares it.
  for (const table of Object.values(schema)) {
    let cfg: ReturnType<typeof getTableConfig>;
    try {
      cfg = getTableConfig(table as PgTable);
    } catch {
      continue;
    }
    const composite = cfg.primaryKeys[0];
    if (composite)
      // A table the shared DDL already keyed refuses a second key: kept.
      await h
        .client!.exec(
          `alter table "${cfg.name}" add primary key (${composite.columns.map((c) => `"${c.name}"`).join(", ")})`
        )
        .catch(() => undefined);
  }
  await q(
    `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_metadata) VALUES
      ($1, 'a@x', 'person', 'human', NULL, NULL, NULL, '{}'::jsonb),
      ($2, 's@x', 'stranger', 'human', NULL, NULL, NULL, '{}'::jsonb),
      ($3, 'm@x', 'Mac', 'agent', 'machine', $1, NULL, $8::jsonb),
      ($4, 'd@x', 'devbox', 'agent', 'machine', $1, NULL, $9::jsonb),
      ($5, 'n@x', 'Unreported', 'agent', 'machine', $1, NULL, $10::jsonb),
      ($6, 't@x', 'Their NAS', 'agent', 'machine', $2, NULL, $9::jsonb),
      ($7, 'c@x', 'Claude Code', 'agent', 'claude-code', $1, $3, '{}'::jsonb)`,
    [
      PERSON,
      STRANGER,
      MAC,
      DEVBOX,
      NOOS,
      THEIRS,
      AGENT,
      meta("darwin"),
      meta("linux"),
      meta(null),
    ]
  );
  await q(HOST_RUNNER_KEYS_SQL);
  await q(
    `INSERT INTO capabilities (id, name, template_key, metadata) VALUES ($1, 'Screen recorder', $2, $3::jsonb)`,
    [
      randomUUID(),
      KEY,
      JSON.stringify({ computer: RECORDER, templateKey: KEY }),
    ]
  );
  // The `note` kind a new library is hosted on (as the entities pglite
  // tests seed it; the whole system seeder does not run on PGlite).
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb)`
  );
  const role = await ensureLibraryRoleProfile();
  expect(role.error, role.message).toBeUndefined();
  // Another person's library spelled exactly like the person's will be:
  // never linked (a library is matched among the person's OWN).
  const [libRole] = await q<{ id: string }>(
    `select id from profiles where slug = 'library' and profile_kind = 'role'`
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, null, 'note', 'Their screen library', '{}')`,
    [THEIR_LIBRARY, STRANGER]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, null, $5::jsonb)`,
    [
      randomUUID(),
      THEIR_LIBRARY,
      libRole!.id,
      STRANGER,
      JSON.stringify({
        storage: "computer",
        location: "devbox:/data/screen-library",
        engine: "screenlib",
      }),
    ]
  );
  registerInstallationExecutors();
}, 120_000);

const computer = async (id: string) => (await loadPersonsComputer(PERSON, id))!;

const personAsks = async (
  on: string,
  action: "install" | "update",
  settings: Record<string, unknown>
) =>
  requestInstallation({
    userId: PERSON,
    agentUserId: null,
    computer: await computer(on),
    capabilityKey: KEY,
    action,
    settings,
  });

const agentAsks = async (settings: Record<string, unknown>) =>
  requestInstallation({
    userId: PERSON,
    agentUserId: AGENT,
    computer: await computer(MAC),
    capabilityKey: KEY,
    action: "install",
    settings,
  });

/** Approve an ask the gate filed, through the real executor. */
async function approve(filed: Record<string, unknown>) {
  const inner = filed.data as Record<string, unknown>;
  const data = {
    source: "intelligence",
    targetType: "installation",
    changeType: "request",
    data: inner,
  } as Record<string, unknown>;
  const proposalId = randomUUID();
  const target = String(inner.computerId);
  await q(
    `INSERT INTO proposals (id, target_type, target_id, proposal_type, data, status, revision_history, created_at, updated_at)
     VALUES ($1, 'installation', $2, 'request', $3::jsonb, 'pending', '[]'::jsonb, now(), now())`,
    [proposalId, target, JSON.stringify(data)]
  );
  await proposalExecRegistry
    .resolve("installation/request", "request")!
    .execute({
      proposal: {
        id: proposalId,
        targetType: "installation",
        targetId: target,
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

interface Row {
  id: string;
  status: string;
  settings: Record<string, unknown>;
  status_detail: string | null;
}
const installationOn = async (machine: string) =>
  (
    await q<Row>(
      `SELECT id, status, settings, status_detail FROM installations WHERE machine_user_id = $1 AND capability_key = $2 AND status <> 'removed'`,
      [machine, KEY]
    )
  )[0] ?? null;

const folderJobs = (installationId: string) =>
  q<{
    id: string;
    spec: Record<string, unknown>;
    parameters: Record<string, unknown>;
  }>(
    `SELECT id, spec, parameters FROM host_jobs WHERE installation_id = $1 AND spec ->> 'builtin' = 'computer-files' AND status IN ('queued','leased','running')`,
    [installationId]
  );

/** The libraries `owner` owns (the person's by default). */
const libraries = (owner = PERSON) =>
  q<{ id: string; properties: Record<string, unknown> }>(
    `SELECT e.id, f.properties FROM entities e JOIN entity_facets f ON f.entity_id = e.id JOIN profiles p ON p.id = f.profile_id
     WHERE p.slug = 'library' AND e.deleted_at IS NULL AND f.deleted_at IS NULL AND e.user_id = $1`,
    [owner]
  );

/** The lifecycle job ran: the tool is installed there. */
async function settle(installationId: string) {
  await q(
    `UPDATE host_jobs SET status = 'done', finished_at = now(), lease_id = NULL WHERE installation_id = $1 AND kind <> 'verb' AND status IN ('queued','leased','running')`,
    [installationId]
  );
  await q(
    `UPDATE installations SET status = 'installed', installed_at = now(), verified_at = now() WHERE id = $1`,
    [installationId]
  );
}

function runner(machine: string): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write", "host.runner"]);
    c.set("userId", PERSON);
    c.set("agentUserId", machine);
    await next();
  });
  registerHostJobsRoutes(app);
  return app;
}
const post = (machine: string, path: string, body: unknown) =>
  runner(machine).request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const served = router({ installations: installationsRouter });
const signedIn = () =>
  served.createCaller({
    authenticated: true,
    userId: PERSON,
    session: { id: "s" },
  } as never).installations;

const located = (computerId: string, path = PATH) => ({
  storage: MAC_STORAGE,
  storeOn: { computerId, path },
});

describe("a location names one of the person's own computers", () => {
  it("another person's computer is refused at the ask: not found, nothing stored, nothing filed", async () => {
    const before = h.gate.length;
    const out = await personAsks(MAC, "install", located(THEIRS));
    expect(out).toMatchObject({
      status: "refused",
      code: "INVALID_SETTINGS",
      httpStatus: 404,
    });
    const problems = (
      out as { problems: Array<{ key: string; message: string }> }
    ).problems;
    expect(problems).toEqual([
      {
        key: "storeOn",
        // Never another person's computer's name.
        message: "Store recordings on: that computer is not one of yours",
      },
    ]);
    expect(await installationOn(MAC)).toBeNull();
    expect(h.gate.length).toBe(before);
  });

  it("a computer whose system is unknown cannot hold one yet", async () => {
    const out = await personAsks(MAC, "install", located(NOOS));
    expect(out).toMatchObject({ status: "refused", httpStatus: 400 });
    expect(JSON.stringify(out)).toMatch(/whose system is known/);
    expect(await installationOn(MAC)).toBeNull();
  });

  it("a computer that left the person's roster after the ask is refused at the approval", async () => {
    const out = await agentAsks(located(DEVBOX));
    expect(out.status).toBe("proposed");
    const filed = h.gate.at(-1)!;
    expect(filed.reasoning).toContain(`Store recordings on: devbox:${PATH}`);
    await q(`UPDATE users SET created_by_user_id = $1 WHERE id = $2`, [
      STRANGER,
      DEVBOX,
    ]);
    try {
      await expect(approve(filed)).rejects.toThrow(
        /that computer is not one of yours/
      );
    } finally {
      await q(`UPDATE users SET created_by_user_id = $1 WHERE id = $2`, [
        PERSON,
        DEVBOX,
      ]);
    }
    expect(await installationOn(MAC)).toBeNull();
  });
});

describe("installing with a location makes it ready, under the install's approval", () => {
  let libraryId = "";

  it("the engine missing there: ONE engine ask for the devbox with the folder, the library created, the Mac's own folder ensured", async () => {
    const before = h.gate.length;
    const out = await personAsks(MAC, "install", located(DEVBOX));
    expect(out.status, JSON.stringify(out)).toBe("approved");
    const mac = (await installationOn(MAC))!;
    expect(mac.settings.storeOn).toEqual({ computerId: DEVBOX, path: PATH });
    expect(mac.status_detail).toBeNull();

    // (b) one ask, the pod's, for the engine on the devbox with that folder.
    expect(h.gate.length).toBe(before + 2);
    const engineAsk = h.gate.at(-1)!;
    // Not as the Mac's agent: its action allow-list may lack
    // installation.request and refuses the ask before it is filed.
    expect(engineAsk.agentUserId).toBeUndefined();
    expect(engineAsk).toMatchObject({
      machineAuthor: "system:installation-location",
      forcePropose: true,
      data: {
        computerId: DEVBOX,
        capabilityKey: KEY,
        action: "install",
        settingsAsked: { storage: PATH },
      },
    });
    expect(String(engineAsk.reasoning)).toContain(
      `keeps its data on devbox in ${PATH}`
    );
    expect(await installationOn(DEVBOX)).toBeNull();

    // (c) the library at devbox:/data/screen-library, created.
    const libs = await libraries();
    expect(libs).toHaveLength(1);
    expect(libs[0]!.properties).toMatchObject({
      storage: "computer",
      location: `devbox:${PATH}`,
      engine: KEY,
      itemKind: "content-asset",
    });
    libraryId = libs[0]!.id;

    // (a) the Mac's own folder (its engine setting) is made and measured.
    const macFolder = await folderJobs(mac.id);
    expect(macFolder.map((j) => j.parameters)).toEqual([{ path: MAC_STORAGE }]);
  });

  it("approving the engine ask installs it there and queues folder-ensure on its installation; the devbox runs it built-in", async () => {
    await approve(h.gate.at(-1)!);
    const devbox = (await installationOn(DEVBOX))!;
    expect(devbox.settings.storage).toBe(PATH);
    const [job] = await folderJobs(devbox.id);
    expect(job).toMatchObject({
      spec: {
        op: "verb",
        builtin: "computer-files",
        recipe: "folder-ensure",
        answer: "json",
        capabilityKey: KEY,
      },
      parameters: { path: PATH },
    });
    expect(job!.spec.effect).toBeUndefined();

    // The folder job waits for the tool, then the devbox leases it.
    await settle(devbox.id);
    const res = await post(DEVBOX, "/host-jobs/lease", {});
    const leased = ((await res.json()) as { job: LeasedHostJob | null }).job!;
    expect(leased.id).toBe(job!.id);
    expect(leased.spec.builtin).toBe("computer-files");
    // No manifest recipe, no pod file: nothing to sign.
    expect(leased.inputs).toEqual({});

    // Something else already said on that installation stays said.
    await q(`UPDATE installations SET status_detail = $1 WHERE id = $2`, [
      OTHER_NOTE,
      devbox.id,
    ]);
    const fin = await post(DEVBOX, `/host-jobs/${leased.id}/finish`, {
      leaseId: leased.leaseId,
      status: "done",
      durationMs: 5,
      output: {
        stdout: JSON.stringify({
          path: PATH,
          exists: true,
          writable: false,
          freeBytes: 812_000_000_000,
          totalBytes: 1_000_000_000_000,
          error: "Permission denied",
        }),
      },
    });
    expect(fin.status).toBe(200);
    // Not ready: said on the installation that keeps the folder.
    expect((await installationOn(DEVBOX))!.status_detail).toBe(
      `${OTHER_NOTE} The folder devbox:${PATH} is not ready: Permission denied.`
    );

    // The form reads the devbox's free space where the folder is.
    const read = await signedIn().forCapability({ capabilityKey: KEY });
    const target = read!.locationTargets!.find((t) => t.id === DEVBOX)!;
    expect(target).toMatchObject({ name: "devbox", os: "linux" });
    expect(target.folders).toEqual([
      expect.objectContaining({
        path: PATH,
        ready: false,
        freeBytes: 812_000_000_000,
      }),
    ]);
  });

  it("the Mac's lease hands its runner the location with the library's id", async () => {
    const mac = (await installationOn(MAC))!;
    const res = await post(MAC, "/host-jobs/lease", {});
    const leased = ((await res.json()) as { job: LeasedHostJob | null }).job!;
    expect(leased.installation.id).toBe(mac.id);
    expect(leased.installation.locations).toEqual({
      storeOn: {
        computerId: DEVBOX,
        computerName: "devbox",
        path: PATH,
        location: `devbox:${PATH}`,
        libraryId,
      },
    });
    // Another person's library at the same spelling was never linked nor moved.
    const [theirs] = await libraries(STRANGER);
    expect(theirs!.id).toBe(THEIR_LIBRARY);
    expect(theirs!.properties.engine).toBe("screenlib");
  });

  it("a renamed computer keeps its library: the lease reads the id kept at the ensure, never the name", async () => {
    await q(`UPDATE users SET name = 'devbox-2' WHERE id = $1`, [DEVBOX]);
    const mac = (await installationOn(MAC))!;
    await q(
      `UPDATE host_jobs SET status = 'queued', lease_id = NULL, leased_by = NULL WHERE installation_id = $1 AND kind <> 'verb'`,
      [mac.id]
    );
    const res = await post(MAC, "/host-jobs/lease", {});
    const leased = ((await res.json()) as { job: LeasedHostJob | null }).job!;
    expect(leased.installation.locations!.storeOn).toMatchObject({
      computerName: "devbox-2",
      location: `devbox-2:${PATH}`,
      libraryId,
    });
  });

  it("with the engine in place, a settings change queues the folder job on the devbox, asks nothing, and links the same library", async () => {
    const devbox = (await installationOn(DEVBOX))!;
    const mac = (await installationOn(MAC))!;
    await settle(mac.id);
    const before = h.gate.length;
    const out = await personAsks(MAC, "update", { mode: "buffer" });
    expect(out.status, JSON.stringify(out)).toBe("approved");
    // The person's own update went through the gate once; no engine ask.
    expect(h.gate.length).toBe(before + 1);
    const jobs = await folderJobs(devbox.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.spec.folderFor).toEqual({
      installationId: mac.id,
      setting: "storeOn",
    });
    expect((await libraries()).map((l) => l.id)).toEqual([libraryId]);

    // The devbox runs it: the folder is ready now, and the note the earlier
    // check left on the devbox's installation is cleared.
    const res = await post(DEVBOX, "/host-jobs/lease", {});
    const leased = ((await res.json()) as { job: LeasedHostJob | null }).job!;
    expect(leased.id).toBe(jobs[0]!.id);
    const fin = await post(DEVBOX, `/host-jobs/${leased.id}/finish`, {
      leaseId: leased.leaseId,
      status: "done",
      durationMs: 5,
      output: {
        stdout: JSON.stringify({
          path: PATH,
          exists: true,
          writable: true,
          freeBytes: 700_000_000_000,
          totalBytes: 1_000_000_000_000,
        }),
      },
    });
    expect(fin.status).toBe(200);
    // Only its own sentence is taken back (written when it was "devbox").
    expect((await installationOn(DEVBOX))!.status_detail).toBe(OTHER_NOTE);
  });
});
