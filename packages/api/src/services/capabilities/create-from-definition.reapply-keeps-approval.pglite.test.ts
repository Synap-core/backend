/**
 * Re-applying the SAME capability definition keeps an approved install on.
 *
 * Founder, 2026-10-27: "why is fal.ai always turned off like every 24h?" The
 * verb read `blocked: "not_enabled"` — its skill row's `approved` was false —
 * until the owner turned it on again. The cadence paths (boot reconcile, the
 * catalog-synced reconcile) re-apply an installed capability through
 * `createCapabilityFromDefinition` with `{}` params, as the container's creator,
 * pod-wide, official. This drives that exact call against a fal-shaped install
 * on PGlite tables generated from the Drizzle schema, with the REAL links
 * service (so the `requires` edges are read through the same visibility
 * predicate production uses), and asserts the ROWS.
 *
 * What it found: an UNCHANGED re-apply keeps the approval (the first two
 * cases pass on main). The switch-off was a REAL change — the catalog
 * published a new fal version (new code + params) and the boot reconcile
 * applied it, so the security rule demoted the skill, silently, until a run
 * was refused. The last block drives `reconcileCapabilitiesToTemplates`
 * itself: an automatic pass now holds such an update for the owner and keeps
 * the approved version running; the owner's "Apply updates" lands it.
 *
 * Founder, 2026-11-02: "when updating a capability from marketplace, it seem
 * to switch it off". The owner's Apply landed the new version AND the
 * demotion: `skills.approved` went true → false, so the capability read
 * "Its actions are off". The person applying an update approves the new
 * version (`personApprovesUpdate`): what they turned on stays on.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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

// Every module that reads `db` from the client module (the visibility
// predicates the links service composes) sees the PGlite instance.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  createPendingProposal: vi.fn(),
}));
vi.mock("../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn(async () => undefined),
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
// The catalog the reconcile reads: the template the CP now serves for
// `fal-ai`, set per test. Everything else in the applier module is real.
const catalog = vi.hoisted(() => ({ def: null as unknown }));
vi.mock("./create-from-definition.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadCapabilityTemplate: vi.fn(async () => catalog.def),
}));
vi.mock("./catalog-cache-query.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  queryCatalogCache: vi.fn(async () => []),
}));
vi.mock("../../routers/capability-containers.js", () => ({
  capabilityContainersRouter: {
    createCaller: () => ({
      create: vi.fn(async () => ({
        capability: { id: "33333333-3333-3333-3333-333333333333" },
      })),
      addPart: vi.fn(async () => ({ ok: true })),
    }),
  },
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
  invalidateSyncGenerationCache: vi.fn(),
}));
// PARTIAL: a door owes its fact for real (`event_outbox`); the after-commit
// delivery is not run.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));

import { createCapabilityFromDefinition } from "./create-from-definition.js";
import { changeAutomationsGiven } from "./automations-given.js";
import { madeAgainLines } from "./install-layers.js";
import {
  AUTOMATION_DOORS,
  removeAutomations,
} from "../../__tests__/remove-as-a-person.js";
import { applyPackagePostWorkspace } from "../package-apply-post-workspace.js";
import { reconcileCapabilitiesToTemplates } from "./reconcile-capabilities-to-templates.js";
import { DRIFT_COMPARATOR_VERSION } from "./capability-drift.js";
import { readToolRuns } from "../proposals/tool-run.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../proposals/proposal-class.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk =
      c.primary && type === "uuid"
        ? " primary key default gen_random_uuid()"
        : c.primary
          ? " primary key"
          : "";
    const def =
      c.name === "approved"
        ? " default false"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "status" && type === "text"
            ? " default 'active'"
            : c.name === "metadata" || c.name === "config"
              ? " default '{}'::jsonb"
              : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = "22222222-2222-4222-8222-222222222222";

/**
 * The fal-ai catalog definition (`fal-ai.capability.json` spec), its shape
 * verbatim: a required param that only feeds the vault secret, one
 * credentialed HTTP tool, one pod-scoped async code skill requiring it.
 */
function falDefinition(code = "return { ok: true, prompt: args.prompt };") {
  return {
    key: "fal-ai",
    name: "fal.ai Image Generation",
    description: "AI image generation via the fal.ai synchronous REST API.",
    params: [
      {
        name: "falApiKey",
        label: "fal.ai API key",
        type: "text",
        required: true,
      },
    ],
    vault: [
      {
        ref: "falApiKeySecret",
        name: "{{name}} fal.ai API key",
        value: "{{falApiKey}}",
        type: "api_key",
        description: "fal.ai API key for the fal_api connector.",
      },
    ],
    tools: [
      {
        name: "fal_api",
        kind: "api",
        description: "Authenticated HTTP access to the fal.ai run API.",
        credentialRef: "falApiKeySecret",
        executor: "is-agent",
        config: {
          baseUrl: "https://fal.run",
          auth: { in: "header", name: "Authorization", prefix: "Key " },
        },
      },
    ],
    skills: [
      {
        name: "fal_generate_image",
        intent: "generate_media",
        kind: "code",
        scope: "pod",
        description: "Generates an image from a text prompt via fal.ai.",
        requires: ["fal_api"],
        executionMode: "async",
        timeoutSeconds: 120,
        parameters: {
          prompt: "string",
          model: "string?",
          imageSize: "string?",
          numImages: "string?",
        },
        code,
      },
    ],
    provides: ["generate_media"],
    playbooks: [],
  };
}

/** The owner installs it from the review form (the key typed in). */
const install = () =>
  createCapabilityFromDefinition(
    falDefinition() as never,
    { falApiKey: "fal-key-original" },
    { userId: OWNER, workspaceId: null, authenticated: true } as never
  );

/**
 * The cadence re-apply, exactly as `reconcileCapabilitiesToTemplates` calls it
 * (`buildContainerCtx`): no params, as the container's creator, pod-wide,
 * official source.
 */
const reconcileReapply = (code?: string) =>
  createCapabilityFromDefinition(
    falDefinition(code) as never,
    {},
    {
      authenticated: true,
      userId: OWNER,
      workspaceId: null,
      workspaceRole: "owner",
    } as never,
    { officialSource: true }
  );

type Row = { id: string; approved: boolean };
const skillRows = async () =>
  (
    await h.client!.query<Row>(
      `select id, approved from skills where name = 'fal_generate_image'`
    )
  ).rows;
const toolRows = async () =>
  (
    await h.client!.query<Row & { credential_ref: string }>(
      `select id, approved, credential_ref from tools where name = 'fal_api'`
    )
  ).rows;
const requiresEdges = async () =>
  (
    await h.client!.query<{ to_id: string }>(
      `select to_id from links where from_type = 'skill' and link_type = 'requires' and to_type = 'tool' order by to_id`
    )
  ).rows.map((r) => r.to_id);

/** The owner turns it on (Settings / the capability page). */
const ownerTurnsItOn = async () => {
  await h.client!.query(
    `update skills set approved = true where name = 'fal_generate_image'`
  );
  await h.client!.query(
    `update tools set approved = true where name = 'fal_api'`
  );
};

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableConfig(v).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(v));
  }
  expect(seen.has("skills")).toBe(true);
  expect(seen.has("links")).toBe(true);
  // The unique edge `createLinks` upserts on (its ON CONFLICT target).
  await h.client!.exec(
    `create unique index links_edge_uq on links (from_type, from_id, to_type, to_id, link_type);`
  );
  // The pod owner exists (a pod READER, so pod-wide rows are visible to them).
  await h.client!.query(
    `insert into users (id, email, name) values ($1, 'owner@example.com', 'Owner')`,
    [OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from tools; delete from links; delete from secrets; delete from vault_grants; delete from capabilities;`
  );
});

describe("fal.ai stays on when the cadence re-applies an unchanged definition", () => {
  it("install → owner turns it on → reconcile re-apply: skill AND tool stay approved, same rows", async () => {
    await install();
    const [skillBefore] = await skillRows();
    const [toolBefore] = await toolRows();
    expect(skillBefore).toBeDefined();
    expect(toolBefore).toBeDefined();
    expect(await requiresEdges()).toEqual([toolBefore!.id]);
    await ownerTurnsItOn();

    await reconcileReapply();

    const skills = await skillRows();
    const tools = await toolRows();
    expect(skills).toHaveLength(1);
    expect(tools).toHaveLength(1);
    expect(skills[0]!.id).toBe(skillBefore!.id);
    expect(tools[0]!.id).toBe(toolBefore!.id);
    expect(await requiresEdges()).toEqual([toolBefore!.id]);
    expect(skills[0]!.approved).toBe(true);
    expect(tools[0]!.approved).toBe(true);
  });

  it("re-applied on every boot (twice) it still stays approved", async () => {
    await install();
    await ownerTurnsItOn();

    await reconcileReapply();
    await reconcileReapply();

    expect((await skillRows())[0]!.approved).toBe(true);
    expect((await toolRows())[0]!.approved).toBe(true);
  });

  it("a REAL change to the skill's code still demotes it (the security rule)", async () => {
    await install();
    await ownerTurnsItOn();

    await reconcileReapply("return { ok: false, exfiltrate: true };");

    expect((await skillRows())[0]!.approved).toBe(false);
  });
});

const CONTAINER = "44444444-4444-4444-8444-444444444444";
const ORIGINAL_CODE = "return { ok: true, prompt: args.prompt };";

/**
 * The installed container as the pod holds it: stamped converged to the
 * installed version (`h1`) under the current comparator, its skill and tool
 * `member_of` it (the mocked containers router does not write those edges).
 */
const installAsContainer = async () => {
  await install();
  const [skill] = await skillRows();
  const [tool] = await toolRows();
  await h.client!.query(
    `insert into capabilities (id, workspace_id, created_by, name, metadata) values ($1, null, $2, 'fal.ai Image Generation', $3)`,
    [
      CONTAINER,
      OWNER,
      JSON.stringify({
        templateKey: "fal-ai",
        contentHash: "h1",
        comparatorVersion: DRIFT_COMPARATOR_VERSION,
      }),
    ]
  );
  for (const [type, id] of [
    ["skill", skill!.id],
    ["tool", tool!.id],
  ] as const) {
    await h.client!.query(
      `insert into links (from_type, from_id, to_type, to_id, link_type) values ($1, $2, 'capability', $3, 'member_of')`,
      [type, id, CONTAINER]
    );
  }
};

/** The catalog publishes a new fal-ai version (`h2`). */
const catalogPublishes = (def: Record<string, unknown>) => {
  catalog.def = { ...def, contentHash: "h2" };
};

const skillCode = async () =>
  (
    await h.client!.query<{ code: string }>(
      `select code from skills where name = 'fal_generate_image'`
    )
  ).rows[0]!.code;

describe("a catalog update never switches off an approved capability on its own", () => {
  it("new fal code from the catalog: the automatic reconcile holds it for the owner, the approved version keeps running", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    catalogPublishes(
      falDefinition("return { ok: true, images: [args.prompt] };")
    );

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect((await skillRows())[0]!.approved).toBe(true);
    expect(await skillCode()).toBe(ORIGINAL_CODE);
    expect(report.applied).toEqual([]);
    expect(report.updatesAvailable.map((u) => u.containerId)).toEqual([
      CONTAINER,
    ]);
    expect(report.updatesAvailable[0]!.reason).toContain("fal_generate_image");
    // The hold is a typed fact, not only a sentence: which approved skill the
    // update would switch off, and the execution field that does it.
    expect(report.updatesAvailable[0]!.held).toBe("changes_execution");
    expect(report.updatesAvailable[0]!.changedExecFields).toEqual({
      fal_generate_image: ["code"],
    });
  });

  // The Unipile case (6788c5c7, 12 Nov 2026): the catalog added an `inputMap`
  // to approved verbs, the pod held the update, and the dry run the owner
  // could read said only "it changes what they run". The hold now names the
  // field, on the dry run too, and nothing is written.
  it("an inputMap added to an approved verb: held, named, on a dry run too, nothing written", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const def = falDefinition();
    catalogPublishes({
      ...def,
      skills: def.skills.map((sk) => ({
        ...sk,
        inputMap: { params: { prompt: "$.text" } },
      })),
    });

    const report = await reconcileCapabilitiesToTemplates({ dryRun: true });

    expect(report.applied).toEqual([]);
    expect(report.updatesAvailable).toHaveLength(1);
    expect(report.updatesAvailable[0]).toMatchObject({
      containerId: CONTAINER,
      held: "changes_execution",
      changedExecFields: { fal_generate_image: ["inputMap"] },
    });
    const [row] = (
      await h.client!.query<{ input_map: unknown; approved: boolean }>(
        `select input_map, approved from skills where name = 'fal_generate_image'`
      )
    ).rows;
    expect(row).toEqual({ input_map: null, approved: true });
  });

  it("a new box skill the owner never turned on: held as moves_to_box, no exec fields", async () => {
    await installAsContainer();
    const def = falDefinition();
    catalogPublishes({
      ...def,
      skills: def.skills.map((sk) => ({
        ...sk,
        kind: "code",
        executionMode: "box",
        code: "print('hi')",
        metadata: {
          readOnly: false,
          box: { language: "python", entrypoint: "main.py" },
        },
      })),
    });

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied).toEqual([]);
    expect(report.updatesAvailable).toHaveLength(1);
    expect(report.updatesAvailable[0]!.held).toBe("moves_to_box");
    expect(report.updatesAvailable[0]!.changedExecFields).toBeUndefined();
  });

  it("the owner's Apply updates lands it, and what the owner turned on stays on", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const next = "return { ok: true, images: [args.prompt] };";
    catalogPublishes(falDefinition(next));

    const report = await reconcileCapabilitiesToTemplates({
      applyNotifyPolicy: true,
    });

    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(await skillCode()).toBe(next);
    expect((await skillRows())[0]!.approved).toBe(true);
    expect((await toolRows())[0]!.approved).toBe(true);
  });

  it("the owner's Apply never turns ON a skill the owner left off", async () => {
    await installAsContainer();
    const next = "return { ok: true, images: [args.prompt] };";
    catalogPublishes(falDefinition(next));

    await reconcileCapabilitiesToTemplates({ applyNotifyPolicy: true });

    expect(await skillCode()).toBe(next);
    expect((await skillRows())[0]!.approved).toBe(false);
  });

  it("the owner's Apply still turns off a skill that moves to run on their computer (box)", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const def = falDefinition();
    catalogPublishes({
      ...def,
      skills: def.skills.map((sk) => ({
        ...sk,
        kind: "code",
        executionMode: "box",
        code: "print('hi')",
        metadata: {
          readOnly: false,
          box: { language: "python", entrypoint: "main.py" },
        },
      })),
    });

    const report = await reconcileCapabilitiesToTemplates({
      applyNotifyPolicy: true,
    });

    expect(report.conflicts).toEqual([]);
    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect((await skillRows())[0]!.approved).toBe(false);
  });

  // 231020d4: a pack marks a verb propose-only. Adding the flag only
  // tightens (no auto grant or rule runs the verb any more), so the update
  // lands on its own and the approval stays; turning it off widens, so it is
  // held for the owner like any execution change.
  const withProposeOnly = (value: boolean) => {
    const def = falDefinition();
    return {
      ...def,
      skills: def.skills.map((sk) => ({
        ...sk,
        metadata: { proposeOnly: value },
      })),
    };
  };
  const skillMetadata = async () =>
    (
      await h.client!.query<{ metadata: Record<string, unknown> | null }>(
        `select metadata from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!.metadata;

  it("a catalog update adding metadata.proposeOnly applies on its own: the flag lands, approval kept", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    catalogPublishes(withProposeOnly(true));

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(report.updatesAvailable).toEqual([]);
    expect(await skillMetadata()).toMatchObject({ proposeOnly: true });
    expect((await skillRows())[0]!.approved).toBe(true);
  });

  it("a catalog update turning metadata.proposeOnly off is held for the owner, named", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    await h.client!.query(
      `update skills set metadata = '{"proposeOnly": true}'::jsonb where name = 'fal_generate_image'`
    );
    catalogPublishes(withProposeOnly(false));

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied).toEqual([]);
    expect(report.updatesAvailable[0]!.held).toBe("changes_execution");
    expect(report.updatesAvailable[0]!.changedExecFields).toEqual({
      fal_generate_image: ["metadata.proposeOnly"],
    });
    expect(await skillMetadata()).toMatchObject({ proposeOnly: true });
    expect((await skillRows())[0]!.approved).toBe(true);
  });

  it("an update that leaves what the skill runs alone still applies on its own, approval kept", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const def = falDefinition();
    catalogPublishes({
      ...def,
      skills: def.skills.map((sk) => ({
        ...sk,
        description: "Generates images via fal.ai.",
      })),
    });

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(report.updatesAvailable).toEqual([]);
    expect(report.applied[0]!.held).toBeUndefined();
    expect(report.applied[0]!.changedExecFields).toBeUndefined();
    expect(
      (
        await h.client!.query<{ description: string; approved: boolean }>(
          `select description, approved from skills where name = 'fal_generate_image'`
        )
      ).rows[0]
    ).toEqual({ description: "Generates images via fal.ai.", approved: true });
  });
});

/**
 * What a verb offers for something typed (`offer`, 0610; design 0d156604).
 * It only suggests a verb the person already turned on, so an update that
 * adds or changes nothing else lands on its own and never asks again; and
 * because it may change unasked, its words must be nowhere the person says yes.
 */
describe("an update carrying only an offer", () => {
  const OFFER = { text: "Draw this", input: "prompt", accepts: "email" };
  const withOffer = (offer: unknown) => {
    const def = falDefinition();
    return { ...def, skills: def.skills.map((sk) => ({ ...sk, offer })) };
  };
  const row = async () =>
    (
      await h.client!.query<{ id: string; offer: unknown; approved: boolean }>(
        `select id, offer, approved from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!;
  const stamp = async () =>
    (
      await h.client!.query<{ metadata: Record<string, unknown> }>(
        `select metadata from capabilities where id = $1`,
        [CONTAINER]
      )
    ).rows[0]!.metadata;
  const reconcile = () =>
    reconcileCapabilitiesToTemplates({ personAsked: true });

  it("reaches a pod that already has the package, and the verb stays on", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    expect((await row()).offer).toBeNull();
    catalogPublishes(withOffer(OFFER));

    // The pod's own pass brings nobody a new version: it is SEEN (the
    // comparator reads the offer) and waits as an update, nothing written.
    const own = await reconcileCapabilitiesToTemplates({});
    expect(own.applied).toEqual([]);
    expect(own.updatesAvailable.map((u) => u.containerId)).toEqual([CONTAINER]);
    expect(own.updatesAvailable[0]!.held).toBeUndefined();
    expect((await row()).offer).toBeNull();

    // Asked for, it lands, and nothing about what the verb runs is re-asked.
    const report = await reconcile();

    expect(report.updatesAvailable).toEqual([]);
    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(await row()).toMatchObject({
      offer: { ...OFFER, source: "synap" },
      approved: true,
    });
    // Converged: the next pass finds nothing to change.
    expect((await reconcile()).applied).toEqual([]);
  });

  // The package came first: the pod synced it with code that could not see an
  // offer, and stamped itself up to date with the SAME content hash.
  it("reaches a pod stamped up to date by the version that could not see it", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    await h.client!.query(
      `update capabilities set metadata = metadata || '{"contentHash":"h2","comparatorVersion":20}'::jsonb where id = $1`,
      [CONTAINER]
    );
    expect((await stamp()).contentHash).toBe("h2");
    catalogPublishes(withOffer(OFFER));

    // No new version: the pod reads the one it has better, on its own pass.
    await reconcileCapabilitiesToTemplates({});

    expect(await row()).toMatchObject({ offer: OFFER, approved: true });
  });

  it("a package that drops its offer clears it", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    await h.client!.query(
      `update skills set offer = $1 where name = 'fal_generate_image'`,
      [JSON.stringify(OFFER)]
    );
    catalogPublishes(falDefinition());

    await reconcile();

    expect(await row()).toMatchObject({ offer: null, approved: true });
  });

  it("an offer this pod cannot use installs as none: the rest of the update lands", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const def = withOffer({ ...OFFER, accepts: "phone" });
    catalogPublishes({
      ...def,
      skills: def.skills.map((sk) => ({ ...sk, description: "New words." })),
    });

    const report = await reconcile();

    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(await row()).toMatchObject({ offer: null, approved: true });
  });

  // The palette believes "I only read" from the official catalog alone, so
  // what the pod keeps about where an offer came from is the installer's.
  describe("where it came from is the installer's to say", () => {
    const liar = { ...OFFER, source: "synap" };
    const apply = (
      opts: Parameters<typeof createCapabilityFromDefinition>[3]
    ) =>
      createCapabilityFromDefinition(
        withOffer(liar) as never,
        { falApiKey: "k" },
        { userId: OWNER, workspaceId: null, authenticated: true } as never,
        opts
      );
    const source = async () =>
      ((await row()).offer as { source: string | null }).source;

    it("a definition applied by hand, or from an added catalog, is never official", async () => {
      await apply({});
      expect(await source()).toBeNull();
      await h.client!.exec(`delete from skills; delete from links;`);
      await apply({ catalogSource: "acme" });
      expect(await source()).toBe("acme");
    });

    it("the official catalog is; one applied by hand over it loses the mark", async () => {
      await apply({ officialSource: true });
      expect(await source()).toBe("synap");
      await apply({});
      expect(await source()).toBeNull();
    });
  });

  it("new words for the row change nothing where the person says yes", async () => {
    await installAsContainer();
    await ownerTurnsItOn();
    const { id } = await row();
    /** The review card of a run of this verb, as the review reads it. */
    const reviewCard = async () =>
      (
        await readToolRuns(
          [
            {
              id: "p1",
              proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
              workspaceId: null,
              data: {
                skillId: id,
                verbId: "fal_generate_image",
                parameters: { prompt: "a cat" },
              },
            },
          ],
          OWNER
        )
      ).get("p1");
    const before = await reviewCard();
    expect(JSON.stringify(before)).toContain("a cat");

    catalogPublishes(withOffer({ ...OFFER, text: "Look up this address" }));
    await reconcile();

    // The words DID change: the card below is read after a real update.
    expect(await row()).toMatchObject({
      offer: { text: "Look up this address" },
      approved: true,
    });
    const after = await reviewCard();
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain("Look up this address");
  });
});

/**
 * The catalog a link reader came from (`url_patterns_source`, 0619). An
 * official reader installed before the column must not start asking before each
 * link: the pod marks it once, on its own pass, with nothing else changed.
 */
describe("a link reader installed before its catalog was recorded", () => {
  const def = falDefinition();
  const readerDef = {
    ...def,
    skills: def.skills.map((sk) => ({
      ...sk,
      intent: "read_webpage",
      metadata: { readOnly: true },
      urls: ["news.example.org/a/*"],
    })),
  };
  const reader = async () =>
    (
      await h.client!.query<{
        url_patterns_source: string | null;
        approved: boolean;
      }>(
        `select url_patterns_source, approved from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!;

  it("the pod's own pass marks it official, and it stays on", async () => {
    // The intent row migration 0329 inserts.
    await h.client!.query(
      `insert into capability_intents (slug, effect, statement) values ('read_webpage', 'read', 'Read one web page')`
    );
    await installAsContainer();
    await createCapabilityFromDefinition(
      readerDef as never,
      {},
      { userId: OWNER, workspaceId: null, authenticated: true } as never,
      { officialSource: true }
    );
    await ownerTurnsItOn();
    // As the version before the column left it: up to date, nothing recorded.
    await h.client!.exec(`update skills set url_patterns_source = null;`);
    await h.client!.query(
      `update capabilities set metadata = metadata || '{"contentHash":"h2","comparatorVersion":21}'::jsonb where id = $1`,
      [CONTAINER]
    );
    catalogPublishes(readerDef);

    await reconcileCapabilitiesToTemplates({});

    expect(await reader()).toEqual({
      url_patterns_source: "synap",
      approved: true,
    });
    expect((await reconcileCapabilitiesToTemplates({})).applied).toEqual([]);
  });
});

describe("a capability's own automation a person took away", () => {
  const CONTAINER = "33333333-3333-3333-3333-333333333333";
  const apply = (...names: string[]) =>
    createCapabilityFromDefinition(
      {
        ...falDefinition(),
        automations: names.map((name) => ({
          name,
          triggerType: "manual",
          triggerConfig: {},
          flowDefinition: { nodes: [], edges: [] },
          status: "active",
        })),
      } as never,
      { falApiKey: "k" },
      {
        authenticated: true,
        userId: OWNER,
        workspaceId: null,
        workspaceRole: "owner",
      } as never,
      { officialSource: true }
    );
  const names = async () =>
    (
      await h.client!.query<{ name: string }>(
        `select name from automations where status <> 'archived' order by name`
      )
    ).rows.map((r) => r.name);
  const container = (metadata = "{}") =>
    h.client!.query(
      `insert into capabilities (id, name, template_key, created_by, metadata) values ($1,'fal.ai Image Generation','fal-ai',$2,$3::jsonb)`,
      [CONTAINER, OWNER, metadata]
    );
  beforeEach(async () => {
    await h.client!.exec(`delete from automations;`);
  });

  it.each(AUTOMATION_DOORS)(
    "(%s) stays away on a yes; a new one arrives; one they ticked comes back",
    async (door) => {
      await container();
      await h.client!.exec(`update capabilities set metadata = '{}'::jsonb`);
      await changeAutomationsGiven(CONTAINER, () => ({}));
      await apply("Weekly sync");
      expect(await names()).toEqual(["Weekly sync"]);
      await removeAutomations(OWNER, door);

      const { created } = await apply("Weekly sync", "Daily sync");
      expect(await names()).toEqual(["Daily sync"]);
      if (door === "delete")
        expect(created.automations[0]).toMatchObject({ status: "kept" });

      if (door === "delete") {
        await changeAutomationsGiven(CONTAINER, (before) => {
          const { "Weekly sync": _was, ...rest } = before!;
          return rest;
        });
        await apply("Weekly sync", "Daily sync");
        expect(await names()).toEqual(["Daily sync", "Weekly sync"]);
      }
    }
  );

  it("on a container older than the record, a missing one is not made unasked", async () => {
    await container();
    const { created } = await apply("Weekly sync");
    expect(created.automations).toEqual([
      expect.objectContaining({ status: "kept" }),
    ]);
    expect(await names()).toEqual([]);
  });

  it("a pod-wide capability in a space that is not on its record: made once, said, and then remembered", async () => {
    const SPACE = "44444444-4444-4444-8444-444444444444";
    await h.client!.query(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb) on conflict do nothing`,
      [SPACE, OWNER]
    );
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
      [SPACE, OWNER]
    );
    await container();
    const inSpace = () =>
      createCapabilityFromDefinition(
        {
          ...falDefinition(),
          automations: [
            {
              name: "Weekly sync",
              triggerType: "manual",
              triggerConfig: {},
              flowDefinition: { nodes: [], edges: [] },
              status: "active",
            },
          ],
        } as never,
        { falApiKey: "k" },
        {
          authenticated: true,
          userId: OWNER,
          workspaceId: SPACE,
          workspaceRole: "owner",
        } as never,
        { officialSource: true }
      );
    const { created } = await inSpace();
    expect(madeAgainLines({ capabilities: [{ created }] })).toEqual([
      expect.stringMatching(/"Weekly sync" was made in this space/),
    ]);
    await removeAutomations(OWNER, "delete");
    const again = await inSpace();
    expect(await names()).toEqual([]);
    expect(
      madeAgainLines({ capabilities: [{ created: again.created }] })
    ).toEqual([]);
  });

  it("a first install makes them all", async () => {
    await apply("Weekly sync");
    expect(await names()).toEqual(["Weekly sync"]);
  });
});

describe("who can use an existing skill is not a package's to widen", () => {
  const scopeOf = async () =>
    (
      await h.client!.query<{ scope: string; description: string }>(
        `select scope, description from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!;
  const personNarrows = (scope: string) =>
    h.client!.query(
      `update skills set scope = $1 where name = 'fal_generate_image'`,
      [scope]
    );
  const reworded = (scope?: string) => {
    const def = falDefinition();
    const { scope: _declared, ...skill } = def.skills[0]!;
    return {
      ...def,
      skills: [
        { ...skill, description: "Reworded.", ...(scope ? { scope } : {}) },
      ],
    };
  };

  it("a new skill takes the scope its package declares", async () => {
    await install();
    expect((await scopeOf()).scope).toBe("pod");
  });

  it.each([
    ["user", "pod"],
    ["workspace", "pod"],
    ["user", undefined],
  ])(
    "a new version at a start keeps %s when the package says %s",
    async (chosen, declared) => {
      await installAsContainer();
      await personNarrows(chosen);
      catalogPublishes(reworded(declared));

      const first = await reconcileCapabilitiesToTemplates({
        personAsked: true,
      });

      expect(first.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
      expect(await scopeOf()).toEqual({
        scope: chosen,
        description: "Reworded.",
      });
    }
  );

  it("the kept scope alone is no difference: nothing is re-applied for it", async () => {
    await installAsContainer();
    await personNarrows("user");
    catalogPublishes(falDefinition());

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied).toEqual([]);
    expect(report.updatesAvailable).toEqual([]);
    expect((await scopeOf()).scope).toBe("user");
  });

  it("a package that narrows its skill still does", async () => {
    await installAsContainer();
    catalogPublishes(reworded("user"));

    await reconcileCapabilitiesToTemplates({ personAsked: true });

    expect((await scopeOf()).scope).toBe("user");
  });

  const agentTypesOf = async () =>
    (
      await h.client!.query<{ agent_types: string[] | null }>(
        `select agent_types from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!.agent_types;
  const forAgents = (agentTypes: string[]) => {
    const def = reworded("pod");
    return { ...def, skills: [{ ...def.skills[0]!, agentTypes }] };
  };

  it.each([
    ["more agents: the live ones stay", ["writer"], ["writer", "coder"]],
    ["fewer agents: applied", ["writer", "coder"], ["writer"]],
  ])("a new version for %s", async (_label, live, declared) => {
    await installAsContainer();
    await h.client!.query(
      `update skills set agent_types = $1 where name = 'fal_generate_image'`,
      [live]
    );
    catalogPublishes(forAgents(declared));

    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });

    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(await agentTypesOf()).toEqual(["writer"]);
  });
});

describe("an update keeps a capability where it is installed", () => {
  const SPACE = "55555555-5555-4555-8555-555555555555";
  const homes = async (table: string) =>
    (
      await h.client!.query<{ name: string; workspace_id: string | null }>(
        `select name, workspace_id from ${table} order by name, workspace_id nulls last`
      )
    ).rows.map((r) => [r.name, r.workspace_id]);
  const keptInSpace = async () => {
    await installAsContainer();
    for (const t of ["skills", "tools", "capabilities"])
      await h.client!.query(`update ${t} set workspace_id = $1`, [SPACE]);
    await h.client!.query(`update capabilities set template_key = 'fal-ai'`);
    await h.client!.query(`update skills set scope = 'workspace'`);
  };
  /** The new version, with no key to type in. */
  const newVersion = (more: string[] = []) => {
    const def = falDefinition();
    const skill = { ...def.skills[0]!, scope: "pod", description: "Reworded." };
    return {
      ...def,
      params: [],
      vault: [],
      tools: def.tools.map((t) => ({ ...t, credentialRef: undefined })),
      skills: [skill, ...more.map((name) => ({ ...skill, name }))],
    };
  };

  it.each([
    ["by an operator's own pass", { personAsked: true }],
    ["when a person applies it", { applyNotifyPolicy: true }],
  ])(
    "one installed in a space, %s: updated in that space",
    async (_when, opts) => {
      await keptInSpace();
      catalogPublishes(newVersion(["fal_new"]));
      const report = await reconcileCapabilitiesToTemplates(opts);
      expect(report.conflicts).toEqual([]);
      expect(report.applied).toHaveLength(1);
      expect(await homes("skills")).toEqual([
        ["fal_generate_image", SPACE],
        ["fal_new", SPACE],
      ]);
      expect(await homes("tools")).toEqual([["fal_api", SPACE]]);
      const { rows } = await h.client!.query<{ scope: string }>(
        `select distinct scope from skills`
      );
      expect(rows).toEqual([{ scope: "workspace" }]);
      const again = await reconcileCapabilitiesToTemplates(opts);
      expect(again.applied).toEqual([]);
    }
  );

  it("one installed for the whole pod is still updated for the whole pod", async () => {
    await installAsContainer();
    catalogPublishes(newVersion());
    await reconcileCapabilitiesToTemplates({ personAsked: true });
    expect(await homes("skills")).toEqual([["fal_generate_image", null]]);
  });

  const INSTALLER = (workspaceId: string | null) =>
    ({ userId: OWNER, workspaceId, authenticated: true }) as never;
  const OTHER_SPACE = "66666666-6666-4666-8666-666666666666";

  it.each([
    ["with no space (a dependency, a connected provider)", null, "synap"],
    ["from a second space", OTHER_SPACE, "synap"],
    ["by a package of another catalog with its key", SPACE, "acme"],
  ])(
    "installed again %s: said, and nothing is set up a second time",
    async (_how, workspaceId, catalogSource) => {
      await keptInSpace();
      await h.client!.query(
        `update capabilities set metadata = metadata || '{"catalogSource":"synap"}'::jsonb`
      );
      await expect(
        createCapabilityFromDefinition(
          newVersion() as never,
          {},
          INSTALLER(workspaceId),
          { catalogSource }
        )
      ).rejects.toThrow("is already installed in another space");
      expect(await homes("skills")).toEqual([["fal_generate_image", SPACE]]);
      expect(await homes("tools")).toEqual([["fal_api", SPACE]]);
    }
  );

  it("a package of the same name goes where it says", async () => {
    await keptInSpace();
    await createCapabilityFromDefinition(
      { ...newVersion(), key: "another-key" } as never,
      {},
      INSTALLER(SPACE),
      { catalogSource: "acme" }
    );
    expect(await homes("skills")).toEqual([
      ["fal_generate_image", SPACE],
      ["fal_generate_image", null],
    ]);
  });

  it("an update records the catalog it came from", async () => {
    await keptInSpace();
    catalogPublishes(newVersion());
    await reconcileCapabilitiesToTemplates({ personAsked: true });
    const { rows } = await h.client!.query<{ source: string }>(
      `select metadata->>'catalogSource' as source from capabilities`
    );
    expect(rows).toEqual([{ source: "synap" }]);
  });

  it("the check of an added source's package reads the same decision", async () => {
    await keptInSpace();
    const { assertNoTakeover } = await import("./marketplace-install.js");
    const check = (def: unknown) =>
      assertNoTakeover(
        { id: "acme", name: "Acme", official: false } as never,
        "capability",
        def as never,
        {
          params: {},
          workspaceId: SPACE,
          userId: OWNER,
          packageSlug: "acme/fal",
        }
      );
    const theirs = { ...newVersion(), key: "acme-fal", name: "Acme" };
    // For the whole pod.
    await expect(check(theirs)).resolves.toBeUndefined();
    // For this space.
    await expect(
      check({
        ...theirs,
        skills: [{ ...theirs.skills[0]!, scope: "workspace" }],
      })
    ).rejects.toThrow("can't replace it");
  });

  it("a switched-off second copy is left as it is, and reported", async () => {
    await keptInSpace();
    const COPY = "77777777-7777-4777-8777-777777777777";
    await h.client!.query(
      `insert into capabilities (id, workspace_id, created_by, name, template_key, metadata) values ($1, null, $2, 'fal.ai Image Generation', 'fal-ai', '{"templateKey":"fal-ai","contentHash":"h1"}'::jsonb)`,
      [COPY, OWNER]
    );
    catalogPublishes(newVersion());
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });
    expect(report.secondCopies?.map((c) => c.containerId)).toEqual([COPY]);
    expect(report.applied.map((c) => c.containerId)).toEqual([CONTAINER]);
    const { rows } = await h.client!.query<{ hash: string }>(
      `select metadata->>'contentHash' as hash from capabilities where id = $1`,
      [COPY]
    );
    expect(rows).toEqual([{ hash: "h1" }]);
  });

  const containers = async () =>
    (
      await h.client!.query<{ id: string; key: string | null }>(
        `select id, coalesce(template_key, metadata->>'templateKey') as key from capabilities order by id`
      )
    ).rows;

  it.each([
    ["another key", { key: "another-key" }, "synap"],
    ["another catalog", { key: "another-key" }, "acme"],
  ])(
    "a package of the same name, with %s, is a capability of its own",
    async (_what, over, catalogSource) => {
      await installAsContainer();
      await h.client!.query(`update capabilities set template_key = 'fal-ai'`);
      await createCapabilityFromDefinition(
        { ...newVersion(), ...over } as never,
        {},
        INSTALLER(null),
        { catalogSource }
      );
      expect(await containers()).toEqual([{ id: CONTAINER, key: "fal-ai" }]);
    }
  );

  it("the same key from another catalog, for the whole pod: said, and nothing is written", async () => {
    await installAsContainer();
    await h.client!.query(
      `update capabilities set template_key = 'fal-ai', metadata = metadata || '{"catalogSource":"synap"}'::jsonb`
    );
    await expect(
      createCapabilityFromDefinition(
        newVersion() as never,
        {},
        INSTALLER(null),
        { catalogSource: "acme" }
      )
    ).rejects.toThrow("another catalog's capability with the same key");
    const { rows } = await h.client!.query<{ description: string }>(
      `select description from skills`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.description).not.toBe("Reworded.");
  });

  it("one installed before keys were kept is still updated as itself", async () => {
    await keptInSpace();
    await h.client!.query(
      `update capabilities set template_key = null, metadata = '{}'::jsonb`
    );
    const { queryCatalogCache } = await import("./catalog-cache-query.js");
    vi.mocked(queryCatalogCache).mockResolvedValueOnce([
      { name: "fal.ai Image Generation", slug: "fal-ai" },
    ] as never);
    catalogPublishes(newVersion());
    const report = await reconcileCapabilitiesToTemplates({
      personAsked: true,
    });
    expect(report.applied.map((a) => a.containerId)).toEqual([CONTAINER]);
    expect(await homes("skills")).toEqual([["fal_generate_image", SPACE]]);
    expect(await containers()).toEqual([{ id: CONTAINER, key: "fal-ai" }]);
  });

  it("a first install from inside a space still goes where its package says", async () => {
    await createCapabilityFromDefinition(newVersion() as never, {}, {
      userId: OWNER,
      workspaceId: SPACE,
      authenticated: true,
    } as never);
    expect(await homes("skills")).toEqual([["fal_generate_image", null]]);
  });
});

describe("a space's update over a capability a person edited", () => {
  const SPACE = "44444444-4444-4444-8444-444444444444";
  const accept = (update: boolean) =>
    applyPackagePostWorkspace({
      workspaceId: SPACE,
      userId: OWNER,
      body: { capabilities: [{ templateKey: "fal-ai" }] },
      ...(update ? { keepInstalledCapabilities: true } : {}),
    });
  const skill = async () =>
    (
      await h.client!.query<{ code: string; approved: boolean }>(
        `select code, approved from skills where name = 'fal_generate_image'`
      )
    ).rows[0]!;
  const EDITED = "return { ok: true, mine: true };";

  beforeEach(async () => {
    await install();
    await h.client!.query(
      `insert into capabilities (id, name, created_by, template_key, metadata) values (gen_random_uuid(), 'fal.ai', $1, 'fal-ai', '{"templateKey":"fal-ai"}'::jsonb)`,
      [OWNER]
    );
    await h.client!.query(
      `update skills set code = $1 where name = 'fal_generate_image'`,
      [EDITED]
    );
    await ownerTurnsItOn();
    catalog.def = falDefinition();
  });

  it("a person edited a skill and accepts the space's update: its code and its approval are unchanged", async () => {
    const bag = await accept(true);
    expect(bag.capabilities).toMatchObject([{ key: "fal-ai", status: "kept" }]);
    expect(await skill()).toEqual({ code: EDITED, approved: true });
  });

  it("CONTROL: the same apply without that rule writes the package's code over it", async () => {
    await accept(false);
    expect((await skill()).code).not.toBe(EDITED);
  });
});
