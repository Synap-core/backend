/**
 * A computer's (agent's) key whose grant leaves out `workspace.update` runs
 * `synap market update --yes`: the template update is filed as a PENDING
 * proposal the person approves, never refused (founder, 2026-11-02, "the CLI
 * files it for my approval") and never applied by the key itself.
 *
 * Driven through the REAL `proposeTemplateApply` → the REAL
 * `checkPermissionOrPropose` (rung 0 = the key's grant, entered with
 * `runWithGrant` + `runWithActingAgent` as the key-auth doors do) → the
 * pending proposal row, on PGlite with every @synap/database table; then the
 * REAL `workspace/update` approve executor as the person.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the AI preset key's template update is ONE pending `workspace/update`
 *    proposal of the space holding the slug, authored by the agent, carrying
 *    and nothing applied yet — rules out the old 403 ("denied") and
 *    "executed directly";
 *  - the same write with no agent on the request stays DENIED — rules out the
 *    exception reaching a person's limited key;
 *  - a fresh install (`workspace.create`) by a key whose grant leaves it out
 *    stays DENIED — rules out the exception reaching beyond template updates;
 *  - the AI preset key (which holds `workspace.create`: the inside class) on
 *    an OPTIMISTIC pod files a fresh install as ONE pending proposal — rules
 *    out a space-pack install applying with no one asked (founder, 17 Dec
 *    2026: "Space-pack installs keep approval");
 *  - the agent credential cannot approve it (`refuseAgentProposalApprover`);
 *    the person's approval runs the template update and marks it approved;
 *  - an APP's key holding the named permission `package.install` (pinned to
 *    a space, as every app grant is) is permitted the install at rung 0, then
 *    governed as its token acts (`podAppActsAs`), and ONLY a package the
 *    catalog fixes may apply directly:
 *    - as the app's AGENT: ONE pending `workspace/create` proposal and no
 *      space (rules out "Add to my pod" refused, or applied without the
 *      person);
 *    - as the PERSON (a Synap app, no agent), a CATALOG REFERENCE routes to
 *      the catalog's own definition and is granted (rules out the
 *      person-acting app getting nothing from it);
 *    - as the PERSON, content the app wrote, a slug no catalog holds or
 *      another version is ONE pending proposal, never applied (rules out the
 *      consent becoming a blank cheque for any payload, review finding 6);
 *    - a key whose grant reaches the install by itself is unchanged; the
 *      space pin still holds for an UPDATE of a space it does not name; a
 *      bare `*` pinned to a space is not the ask.
 *
 * Faked (their own suites pin them): layer-1 reconcile and preflight, layer 2
 * (`applyPackagePostWorkspace`), the catalog resolve, delivery side effects.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";

// The acting person owns the pod: a template install is a pod admin's
// (finding e5d12f7d). Under test here is the apply, not who may run it.
const podAdmins = vi.hoisted(() => new Set<string>());
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => podAdmins.has(userId),
}));
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    catalog: new Map<string, Record<string, unknown>>(),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    getCatalogSyncStamps: async () => ({}),
    withAdvisoryLock: async (_k1: string, _k2: string, fn: () => unknown) =>
      fn(),
    pendingTemplateDataChanges: async () => [],
    preflightWorkspaceFromDefinition: async () => ({
      dryRun: true,
      ok: true,
      validationErrors: [],
      profiles: {
        create: [],
        reused: [],
        conflicts: [],
        deferred: [],
        scopeConflicts: [],
      },
      entityLinks: { unresolved: [] },
      views: { wouldOrphan: [] },
    }),
    reconcileWorkspaceFromDefinition: async (input: {
      workspaceId: string;
    }) => ({
      workspaceId: input.workspaceId,
      dryRun: false,
      settings: { merged: [] },
      profiles: {
        added: [],
        reused: [],
        promoted: [],
        deferred: [],
        conflicts: [],
      },
      properties: { added: [], conflicts: [] },
      views: { added: [] },
      entityLinks: { added: [] },
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) => h.catalog.get(slug) ?? null,
}));
vi.mock("../preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: async () => undefined,
}));
vi.mock("../package-apply-post-workspace.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyPackagePostWorkspace: async () => ({}),
}));
vi.mock("../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../playbooks/playbook-activators.js", () => ({
  convergePlaybookActivatorsSafely: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  setPodGovernanceMode,
} from "@synap/database";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../routers/proposals/execution-registry.js";
import { registerWorkspaceExecutors } from "../../routers/proposals/executors/workspace.js";
import { refuseAgentProposalApprover } from "../../routers/proposals/review-authority.js";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import { isOutdatedCatalogCopy } from "./catalog-copy.js";
import {
  expandCatalogReference,
  PACKAGE_INSTALL_PERMISSION,
  proposeTemplateApply,
  resolveCatalogReference,
  routeNamedInstall,
  type PackageApplyBody,
} from "./propose.js";

const OWNER = randomUUID();
podAdmins.add(OWNER);
const AGENT = randomUUID();
const SPACE = randomUUID();
const SLUG = "brand-library";

/** The computer key's grant: the AI preset (it leaves out workspace.update). */
const AI_PRESET = grantOfScope({
  permissions: [
    ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
      .permissions,
  ],
});

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const body = (slug: string): PackageApplyBody =>
  ({
    _meta: { slug, version: `${slug}-2` },
    workspaceName: "Brand library",
    profiles: [],
  }) as unknown as PackageApplyBody;

/** As the key-auth doors run a request: the key's grant, then its agent. */
const asKey = <T>(agentUserId: string | undefined, fn: () => Promise<T>) =>
  runWithGrant(AI_PRESET, () => runWithActingAgent(agentUserId, fn));

async function proposalRow(id: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, status, agent_user_id, target_type, target_id, proposal_type, workspace_id, data from proposals where id = $1`,
    [id]
  );
  return rows[0];
}

async function spaceSettings() {
  const { rows } = await q<{ settings: Record<string, unknown> }>(
    `select settings from workspaces where id = $1`,
    [SPACE]
  );
  return rows[0]!.settings;
}

let PROPOSAL_ID = "";

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    OWNER,
    "owner@x.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [AGENT, "computer@x.test", OWNER]
  );
  // The installed space holding the template (no template state yet).
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, provisioning_status, settings) values ($1,'Brand library',$2,$3,'ready','{}'::jsonb)`,
    [SPACE, OWNER, SLUG]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  const def = body(SLUG);
  h.catalog.set(SLUG, {
    source: "cache",
    version: `${SLUG}-2`,
    dependencies: [],
    packageDefinition: def,
    workspaceDefinition: def,
  });
  proposalExecRegistry._reset();
  registerWorkspaceExecutors();
}, 120_000);

describe("a template update beyond the key's grant is filed for the person's approval", () => {
  it("the AI preset key's update is ONE pending workspace/update proposal of the space holding the slug", async () => {
    const filed = await asKey(AGENT, () =>
      proposeTemplateApply({
        userId: OWNER,
        agentUserId: AGENT,
        body: body(SLUG),
      })
    );
    expect(filed.kind).toBe("proposed");
    PROPOSAL_ID = (filed as { proposalId: string }).proposalId;

    const row = await proposalRow(PROPOSAL_ID);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "workspace",
      proposal_type: "update",
    });
    const inner = (row!.data as { data: Record<string, unknown> }).data;
    expect(inner).toMatchObject({
      id: SPACE,
      operation: "template_update",
      source: "packages.apply",
    });
    // Nothing applied yet: no template apply wrote the space's state.
    expect(await spaceSettings()).toEqual({});
  });

  it("with no agent on the request, the same key is still refused", async () => {
    const filed = await asKey(undefined, () =>
      proposeTemplateApply({ userId: OWNER, body: body(SLUG) })
    );
    expect(filed).toEqual({
      kind: "denied",
      reason: expect.stringContaining('"workspace.update"'),
    });
  });

  it("a fresh install (workspace.create) by a key that leaves it out is still refused", async () => {
    const narrowed = grantOfScope({
      permissions: AI_PRESET.scopes[0]!.permissions.filter(
        (p) => p !== "workspace.create"
      ),
    });
    const filed = await runWithGrant(narrowed, () =>
      runWithActingAgent(AGENT, () =>
        proposeTemplateApply({
          userId: OWNER,
          agentUserId: AGENT,
          body: body("not-installed-yet"),
        })
      )
    );
    expect(filed).toEqual({
      kind: "denied",
      reason: expect.stringContaining('"workspace.create"'),
    });
  });

  it("the agent credential cannot approve it; the person's approval applies it", async () => {
    expect(() =>
      runWithActingAgent(AGENT, () => refuseAgentProposalApprover({}))
    ).toThrow(/cannot approve proposals/);

    const r = (await proposalRow(PROPOSAL_ID))!;
    const ex = proposalExecRegistry.resolveExact("workspace/update")!;
    await ex.execute({
      proposal: {
        id: r.id,
        targetType: r.target_type,
        targetId: r.target_id,
        proposalType: r.proposal_type,
        workspaceId: r.workspace_id ?? null,
        agentUserId: r.agent_user_id,
        sessionId: null,
        projectId: null,
        sourceMessageId: null,
        data: r.data,
      },
      payload: null,
      userId: OWNER,
      input: { proposalId: PROPOSAL_ID },
      ctx: {},
      deps: {
        reportProposalOutcome: () => {},
        emitProposalReviewed: () => {},
      },
    } as unknown as ProposalExecutorArgs);

    expect((await proposalRow(PROPOSAL_ID))!.status).toBe("approved");
    // Still ONE space for the slug: the update re-synced it, minted nothing.
    const { rows } = await q<{ id: string }>(
      `select id from workspaces where package_slug = $1`,
      [SLUG]
    );
    expect(rows.map((s) => s.id)).toEqual([SPACE]);
    // The template apply ran on it (it wrote the space's template state).
    expect(await spaceSettings()).not.toEqual({});
  });
});

describe("an old page's copy of a template never replaces a newer one", () => {
  const SPACE_2 = randomUUID();
  const HELD = "garden";
  const copy = (text: string, over: Record<string, unknown> = {}) => {
    const definition = { workspaceName: "Garden", description: text, ...over };
    return {
      ...definition,
      _meta: { slug: HELD, version: appliedPackageVersion(definition) },
    } as Record<string, unknown>;
  };
  const versionOf = (raw: Record<string, unknown>) =>
    (raw._meta as { version: string }).version;
  const old = copy("one");
  const newest = copy("two");
  const outdated = (raw: Record<string, unknown>) =>
    isOutdatedCatalogCopy({ userId: OWNER, raw });
  const catalogSays = (answer: () => Response) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer())
    );
  const givesNow = (version: string) =>
    catalogSays(() => Response.json({ package: { slug: HELD, version } }));

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, package_slug, provisioning_status, settings) values ($1,'Garden',$2,$3,'ready',$4::jsonb)`,
      [
        SPACE_2,
        OWNER,
        HELD,
        JSON.stringify({
          packageSlug: HELD,
          packageVersion: versionOf(newest),
        }),
      ]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), SPACE_2, OWNER]
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is refused over the version the catalog gives now, and over one in between", async () => {
    givesNow(versionOf(newest));
    expect(await outdated(old)).toBe(true);
    givesNow("h-newer-still");
    expect(await outdated(old)).toBe(true);
  });

  it("what the catalog gives now installs: an update, or a pod kept on the former version", async () => {
    const update = copy("three");
    givesNow(versionOf(update));
    expect(await outdated(update)).toBe(false);
    givesNow(versionOf(old));
    expect(await outdated(old)).toBe(false);
    expect(await outdated(newest)).toBe(false);
  });

  it("what is not known is not refused", async () => {
    givesNow(versionOf(newest));
    // An edited template is not the version it says.
    expect(await outdated({ ...old, workspaceName: "Mine" })).toBe(false);
    // Onto a chosen space, and a template no space holds.
    expect(await outdated({ ...old, targetWorkspaceId: SPACE_2 })).toBe(false);
    expect(
      await outdated({
        ...old,
        _meta: { slug: "held-nowhere", version: versionOf(old) },
      })
    ).toBe(false);
    catalogSays(() => new Response("down", { status: 503 }));
    expect(await outdated(old)).toBe(false);
  });
});

describe("an app holding package.install may install a package (Add to my pod)", () => {
  const APP_AGENT = randomUUID();
  const PACK = "creator-pack";
  const PACK_VERSION = "creator-pack-2";
  /** An app's grant: pinned to the space the person gave, plus the ask. */
  const appGrant = (workspaceIds: string[]) =>
    grantOfScope({
      permissions: ["entity.read", PACKAGE_INSTALL_PERMISSION],
      workspaceIds,
    });
  const asApp = <T>(
    grant: ReturnType<typeof appGrant>,
    agentUserId: string | undefined,
    fn: () => Promise<T>
  ) => runWithGrant(grant, () => runWithActingAgent(agentUserId, fn));
  /** What a "Add to my pod" button sends: which package, no content. */
  const reference = (version?: string) =>
    ({
      _meta: { slug: PACK, ...(version ? { version } : {}) },
    }) as Record<string, unknown>;
  const route = (raw: Record<string, unknown>) =>
    routeNamedInstall({
      userId: OWNER,
      raw,
      body: raw as unknown as PackageApplyBody,
    });
  const spacesOf = async (slug: string) =>
    (
      await q<{ id: string }>(
        `select id from workspaces where package_slug = $1`,
        [slug]
      )
    ).rows;

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
      [APP_AGENT, "creator-site@x.test", OWNER]
    );
    const def = body(PACK);
    h.catalog.set(PACK, {
      source: "cache",
      version: PACK_VERSION,
      dependencies: [],
      packageDefinition: def,
      workspaceDefinition: def,
    });
  });

  it("as the app's agent: ONE pending workspace/create proposal, and no space yet", async () => {
    const filed = await asApp(appGrant([SPACE]), APP_AGENT, () =>
      proposeTemplateApply({
        userId: OWNER,
        agentUserId: APP_AGENT,
        body: body(PACK),
      })
    );
    expect(filed.kind).toBe("proposed");
    const row = await proposalRow((filed as { proposalId: string }).proposalId);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: APP_AGENT,
      target_type: "workspace",
      proposal_type: "create",
    });
    const inner = (row!.data as { data: Record<string, unknown> }).data;
    expect(inner).toMatchObject({
      packageSlug: PACK,
      source: "packages.apply",
    });
    expect(await spacesOf(PACK)).toEqual([]);
  });

  it("as the person, a catalog reference installs the catalog's own definition, directly", async () => {
    const r = await asApp(appGrant([SPACE]), undefined, () =>
      route(reference(PACK_VERSION))
    );
    expect(r).toEqual({
      kind: "catalog",
      definition: body(PACK),
      version: PACK_VERSION,
    });
    const expanded = expandCatalogReference(
      { ...reference(PACK_VERSION), projectId: "p-1" },
      r as Extract<typeof r, { kind: "catalog" }>
    );
    expect(expanded).toMatchObject({
      workspaceName: "Brand library",
      projectId: "p-1",
      _meta: { slug: PACK, version: PACK_VERSION },
    });
    const filed = await asApp(appGrant([SPACE]), undefined, () =>
      proposeTemplateApply({
        userId: OWNER,
        body: expanded as unknown as PackageApplyBody,
        catalogFixed: true,
      })
    );
    expect(filed).toEqual({ kind: "granted" });
  });

  it("as the person, content the app wrote is ONE pending proposal, never applied", async () => {
    const written = {
      ...body(PACK),
      profiles: [{ slug: "lead", displayName: "Lead", profileKind: "kind" }],
    } as unknown as Record<string, unknown>;
    expect(
      await asApp(appGrant([SPACE]), undefined, () => route(written))
    ).toEqual({ kind: "review" });
    const filed = await asApp(appGrant([SPACE]), undefined, () =>
      proposeTemplateApply({
        userId: OWNER,
        body: written as unknown as PackageApplyBody,
      })
    );
    expect(filed.kind).toBe("proposed");
    const row = await proposalRow((filed as { proposalId: string }).proposalId);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: null,
      target_type: "workspace",
      proposal_type: "create",
    });
    expect(await spacesOf(PACK)).toEqual([]);
  });

  it("as the person, a slug no catalog holds or another version is reviewed", async () => {
    const asPerson = (raw: Record<string, unknown>) =>
      asApp(appGrant([SPACE]), undefined, () => route(raw));
    expect(await asPerson({ _meta: { slug: "not-in-any-catalog" } })).toEqual({
      kind: "review",
    });
    expect(await asPerson(reference("creator-pack-1"))).toEqual({
      kind: "review",
    });
  });

  it("a key whose grant reaches the install by itself is unchanged", async () => {
    const r = await runWithGrant(
      grantOfScope({
        permissions: ["workspace.create", PACKAGE_INSTALL_PERMISSION],
      }),
      () => route(reference())
    );
    expect(r).toEqual({ kind: "unchanged" });
  });

  it("a person's own request by name reads the catalog's definition, never an empty space", async () => {
    const ask = (raw: Record<string, unknown>) =>
      resolveCatalogReference({
        raw,
        body: raw as unknown as PackageApplyBody,
      });
    expect(await ask(reference())).toEqual({
      kind: "catalog",
      definition: body(PACK),
      version: PACK_VERSION,
    });
    // Content is installed as sent.
    expect(await ask(body(PACK) as unknown as Record<string, unknown>)).toBe(
      null
    );
    // No row in the pod's copy proves nothing: the catalog itself is asked,
    // and only its own 404 says "no such template".
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 404 }))
    );
    expect(await ask({ _meta: { slug: "not-in-any-catalog" } })).toEqual({
      kind: "missing",
      slug: "not-in-any-catalog",
    });
    expect(await ask(reference("creator-pack-1"))).toMatchObject({
      kind: "missing",
    });
    // An empty copy and a catalog that is down or errs: never "not found".
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 }))
    );
    expect(await ask({ _meta: { slug: "not-in-any-catalog" } })).toEqual({
      kind: "unreadable",
      slug: "not-in-any-catalog",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      })
    );
    expect(await ask({ _meta: { slug: "not-in-any-catalog" } })).toEqual({
      kind: "unreadable",
      slug: "not-in-any-catalog",
    });
    // A template the catalog does give is not absent, whatever the copy says.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ package: { slug: "fresh" } }))
    );
    expect(await ask({ _meta: { slug: "fresh" } })).toEqual({
      kind: "unreadable",
      slug: "fresh",
    });
    // A retired row is absent without asking.
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version, retired_at) values ($1,'template','gone','x','h-1', now())`,
      [officialCatalogUrl()]
    );
    expect(await ask({ _meta: { slug: "gone" } })).toEqual({
      kind: "missing",
      slug: "gone",
    });
    // A template the catalog lists and that could not be fetched is not absent.
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version) values ($1,'template','listed-only','x','h-1')`,
      [officialCatalogUrl()]
    );
    expect(await ask({ _meta: { slug: "listed-only" } })).toEqual({
      kind: "unreadable",
      slug: "listed-only",
    });
    // The copy built into the image may be older than what the catalog gives.
    const listed = h.catalog.get(PACK)!;
    h.catalog.set(PACK, { ...listed, source: "bundle" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 404 }))
    );
    try {
      expect(await ask(reference())).toMatchObject({ kind: "missing" });
    } finally {
      h.catalog.set(PACK, listed);
      vi.unstubAllGlobals();
    }
  });

  it("the space pin still holds for an update of a space it does not name", async () => {
    const filed = await asApp(appGrant([randomUUID()]), undefined, () =>
      proposeTemplateApply({ userId: OWNER, body: body(SLUG) })
    );
    expect(filed).toEqual({
      kind: "denied",
      reason: expect.stringContaining('"workspace.update"'),
    });
  });

  it("a bare * pinned to a space is not the ask", async () => {
    const filed = await runWithGrant(
      grantOfScope({ permissions: ["*"], workspaceIds: [SPACE] }),
      () => proposeTemplateApply({ userId: OWNER, body: body(PACK) })
    );
    expect(filed).toEqual({
      kind: "denied",
      reason: expect.stringContaining('"workspace.create"'),
    });
  });
});

// The exception is decided door by door: the template-apply filing, the
// history import (founder, 2026-11-03), the installation request (an agent
// always proposes: reconciliation f75fbb48 §3.4.1, founder 2026-11-07) and
// the request to delete for good (founder decision 3, 19 Dec 2026) and an
// agent's personality write (decision 689e87e9, 22 Dec 2026). Derived from the source tree (never a
// hand list), so another door that starts turning grant denials into
// proposals goes red here until decided.
describe("only the decided doors ask to propose beyond the grant", () => {
  it("proposeBeyondGrant is set by the template apply, the history import, the installation request, the delete for good, the whiteboard place and the personality write, nowhere else", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join, relative } = await import("node:path");
    const root = join(__dirname, "../..");
    const setters: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== "node_modules" && name !== "__tests__") walk(p);
        } else if (
          /\.ts$/.test(name) &&
          !/\.test\.ts$/.test(name) &&
          /proposeBeyondGrant\s*:/.test(readFileSync(p, "utf8"))
        )
          setters.push(relative(root, p));
      }
    };
    walk(root);
    expect(setters.sort()).toEqual([
      "routers/hub-protocol/rest/messaging.ts",
      // The installation request's one rule (REST /installations/request
      // and MCP synap_request_installation ask through it).
      // A request to delete for good (founder decision 3, 19 Dec 2026: "a
      // key without entity.*.purge still asks, never 'I can't'"): ONE
      // pending entity/purge proposal, approved only by a pod admin.
      "services/entities/request-purge.ts",
      "services/installations/request-installation.ts",
      // An agent's personality write (decision 689e87e9, founder 22 Dec 2026):
      // always a proposal a person approves, never "I can't";
      // HUMAN_GATE_EVENT_KEYS holds the floor.
      "services/personalities/propose-personality.ts",
      "services/template-apply/propose.ts",
      // The whiteboard place door: an agent's update/remove beyond its grant
      // is a proposal, never a denial (founder rule; the real-gate test pins it).
      "services/whiteboards/place-on-board.ts",
    ]);
  });
});

describe("an agent's space-pack install asks on an optimistic pod", () => {
  afterAll(async () => {
    await setPodGovernanceMode((await h.init()) as never, {
      mode: "careful",
      userId: OWNER,
    });
  });

  it("the AI preset key's fresh install is ONE pending workspace/create proposal, never granted", async () => {
    // The key holds workspace.create (the inside class) and the optimistic
    // pod yields rung 2.09 and opens workspace.create at 2.8: without the
    // install's own force, this fresh install would come back `granted`.
    expect(AI_PRESET.scopes[0]!.permissions.includes("workspace.create")).toBe(
      true
    );
    const mode = await setPodGovernanceMode((await h.init()) as never, {
      mode: "optimistic",
      userId: OWNER,
    });
    expect(mode.mode).toBe("optimistic");
    const filed = await asKey(AGENT, () =>
      proposeTemplateApply({
        userId: OWNER,
        agentUserId: AGENT,
        body: body("fresh-pack-on-optimistic"),
      })
    );
    expect(filed.kind).toBe("proposed");
    const row = await proposalRow((filed as { proposalId: string }).proposalId);
    expect(row).toMatchObject({
      status: "pending",
      agent_user_id: AGENT,
      target_type: "workspace",
      proposal_type: "create",
    });
  });
});
