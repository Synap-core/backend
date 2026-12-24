/**
 * `workspaces.setHealthIgnore`: the governed door that records a space health
 * ignore (`settings.healthIgnores[key] = { reason }`), through the REAL
 * procedure, the REAL `WorkspaceRepository.setHealthIgnore` and the REAL
 * health reader on PGlite (every table). Stubbed: the permission gate (its own
 * tests), the event append and side-effect bus, `getEffectiveLifecycle`.
 *
 * Rows rule out:
 *  - an ignore that overwrites the settings or the other ignores (merge);
 *  - a lost update: concurrent ignores (and a rename racing them) dropping
 *    each other, which a read-modify-write would do;
 *  - a settings save (`workspaces.update`) that plants an ignore with no
 *    approval, or erases the stored ones (the key is server-owned);
 *  - an ignore with no reason, a padded reason stored untrimmed, a key the
 *    health check cannot produce (typo) accepted;
 *  - an agent's call applied instead of proposed;
 *  - a key bound to space A recording in space B, or a space the key or the
 *    person cannot see answered differently from an id that is nothing;
 *  - a written ignore not showing under `ignored` with its reason, and in
 *    `ignoredTiers`, on the reader the diagnosis uses.
 *
 * Cannot see: the Hub and MCP doors (call-site rows are in
 * `workspace-ops-doors.test.ts`), the approval replay (the executors suite).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const FINDING = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
  gate: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  const lifecycle = {
    propertySlug: "findingStatus",
    options: [
      { key: "open", category: "open" },
      { key: "verified", category: "done" },
    ],
    unclassified: [],
    initialStatus: "open",
  };
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    eventRepository: { append: async () => undefined },
    countWorkerPendingApprovals: async () => 0,
    countWorkerPendingApprovalsBulk: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, 0])),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle(profileId: string) {
        return profileId === FINDING ? lifecycle : null;
      }
      async getEffectiveLifecycles(ids: readonly string[]) {
        return new Map(
          ids.map((id) => [id, id === FINDING ? lifecycle : null])
        );
      }
    },
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/permission-check.js")>()),
  checkPermissionOrPropose: (...a: unknown[]) => h.gate(...a),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: () => undefined }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  emitSideEffects: () => undefined,
  // The door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { clearSpaceContractCache } from "./space-start-read.js";
import { readSpaceHealth } from "./space-health-sources.js";
import { workspacesRouter } from "../../routers/workspaces.js";

const ALICE = "user-alice";
const BOB = "user-bob";
const WS = "55555555-5555-4555-8555-555555555555";
const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // Alice's, a second space
const WS_HID = "77777777-7777-4777-8777-777777777777"; // Bob's: Alice cannot see it
const GHOST = "12121212-1212-4212-8212-121212121212";
const OWNER_KEY = "relation-as-property:finding.owner";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const SEED = {
  theme: "dark",
  layout: { primarySurface: { kind: "url", url: "https://x.example" } },
  intent: { label: "Product", produces: ["finding"], primary: "finding" },
};

const settingsOf = async (id = WS) =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [id]
    )
  ).rows[0]!.settings;
const ignoresOf = async (id = WS) =>
  (await settingsOf(id)).healthIgnores as Record<string, { reason: string }>;

const caller = () =>
  workspacesRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

const grantOn = (...spaces: string[]) =>
  ({
    scopes: [
      {
        permissions: ["workspace.update"],
        workspaceIds: spaces,
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  }) as KeyGrant;

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Alice',$2,'human'), ($3,'Bob',$4,'human')`,
    [ALICE, "a@x.io", BOB, "b@x.io"]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'finding','finding','kind','workspace')`,
    [FINDING]
  );
  for (const [id, name, owner] of [
    [WS, "Builder", ALICE],
    [WS_B, "Other", ALICE],
    [WS_HID, "Bob's", BOB],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at) values ($1,$2,$3,$4::jsonb,now(),now())`,
      [id, name, owner, JSON.stringify(id === WS ? SEED : {})]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'owner',now())`,
      [id, owner]
    );
  }
  // `finding.owner` holds an entity id and no relation: one relation-as-property
  // warning (the CRM `deal.owner` shape).
  const id = (
    await q<{ id: string }>(
      `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints, created_at, updated_at)
       values (gen_random_uuid(),'owner',$1,null,'entity_id','{"targetProfileSlug":"person"}','{}',now(),now()) returning id`,
      [FINDING]
    )
  ).rows[0]!.id;
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
    [FINDING, id]
  );
});

beforeEach(async () => {
  h.gate.mockReset();
  h.gate.mockResolvedValue({ granted: true });
  await q(`update workspaces set settings = $2::jsonb where id = $1`, [
    WS,
    JSON.stringify(SEED),
  ]);
  await q(`update workspaces set settings = '{}'::jsonb where id = $1`, [WS_B]);
});

describe("workspaces.setHealthIgnore records and removes one ignore", () => {
  it("writes ONLY healthIgnores[key]; every other setting and ignore is kept", async () => {
    await q(
      `update workspaces set settings = settings || '{"healthIgnores":{"always-on-skills":{"reason":"on purpose"}}}'::jsonb where id = $1`,
      [WS]
    );
    const res = await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      reason: "global property def",
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(await settingsOf()).toEqual({
      ...SEED,
      healthIgnores: {
        "always-on-skills": { reason: "on purpose" },
        [OWNER_KEY]: { reason: "global property def" },
      },
    });
  });

  it("works on a space whose settings are empty, and trims the reason and the key", async () => {
    await caller().setHealthIgnore({
      workspaceId: WS_B,
      key: `  ${OWNER_KEY} `,
      reason: "  padded  ",
    });
    expect(await ignoresOf(WS_B)).toEqual({
      [OWNER_KEY]: { reason: "padded" },
    });
  });

  it.each([
    ["an array", "[]"],
    ["a string", '"x"'],
    ["a number", "7"],
  ])(
    "a stored settings that is %s is replaced by an object holding the ignore",
    async (_label, raw) => {
      await q(`update workspaces set settings = $2::jsonb where id = $1`, [
        WS_B,
        raw,
      ]);
      await caller().setHealthIgnore({
        workspaceId: WS_B,
        key: OWNER_KEY,
        reason: "accepted",
      });
      expect(await ignoresOf(WS_B)).toEqual({
        [OWNER_KEY]: { reason: "accepted" },
      });
    }
  );

  it("clear removes that ignore and nothing else", async () => {
    await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      reason: "r",
    });
    await caller().setHealthIgnore({
      workspaceId: WS,
      key: "always-on-skills",
      reason: "keep",
    });
    const res = await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      clear: true,
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(await settingsOf()).toEqual({
      ...SEED,
      healthIgnores: { "always-on-skills": { reason: "keep" } },
    });
  });

  it("LOST UPDATE: concurrent ignores, and a rename racing them, all survive", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `items-stuck:k${i}:s`);
    await Promise.all([
      ...keys.map((key) =>
        caller().setHealthIgnore({ workspaceId: WS, key, reason: `r-${key}` })
      ),
      caller().update({ id: WS, name: "Builder 2" }),
    ]);
    const got = await ignoresOf();
    expect(Object.keys(got).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(got[k]).toEqual({ reason: `r-${k}` });
    expect((await settingsOf()).theme).toBe("dark");
  });
});

describe("what it refuses", () => {
  it.each([
    ["no reason", { key: OWNER_KEY }],
    ["a blank reason", { key: OWNER_KEY, reason: "   " }],
  ])(
    "%s: BAD_REQUEST, the gate is never reached, nothing is written",
    async (_n, body) => {
      await expect(
        caller().setHealthIgnore({ workspaceId: WS, ...body })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(h.gate).not.toHaveBeenCalled();
      expect((await settingsOf()).healthIgnores).toBeUndefined();
    }
  );

  it.each([
    ["a typo in the check id", "relation-as-propertyy:finding.owner"],
    ["an unknown key", "no-such:finding"],
    ["a check id with nothing after the colon", "items-stuck:"],
    ["a detail on a one-finding check", "playbook-budget:extra"],
    ["a relation key with no kind.property", "relation-as-property:owner"],
  ])("%s is refused with the valid forms listed", async (_n, key) => {
    const run = caller().setHealthIgnore({
      workspaceId: WS,
      key,
      reason: "x",
    });
    await expect(run).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(run).rejects.toThrow(
      /Valid forms: a check id \(playbook-overlap/
    );
    expect(h.gate).not.toHaveBeenCalled();
    expect((await settingsOf()).healthIgnores).toBeUndefined();
  });

  it("a check id alone is accepted", async () => {
    await caller().setHealthIgnore({
      workspaceId: WS,
      key: "relation-as-property",
      reason: "all of them",
    });
    expect(await ignoresOf()).toEqual({
      "relation-as-property": { reason: "all of them" },
    });
  });
});

describe("governance", () => {
  it("an agent's call is a proposal carrying the operation, the key and the reason; nothing is written", async () => {
    h.gate.mockResolvedValue({ granted: false, proposalId: "prop-1" });
    const res = await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      reason: "global property def",
      reasoning: "the founder decided",
    });
    expect(res).toMatchObject({ status: "proposed", proposalId: "prop-1" });
    expect(h.gate.mock.calls[0]![0]).toMatchObject({
      userId: ALICE,
      workspaceId: WS,
      subjectType: "workspace",
      action: "update",
      reasoning: "the founder decided",
      data: {
        id: WS,
        operation: "set_health_ignore",
        key: OWNER_KEY,
        reason: "global property def",
      },
    });
    expect((await settingsOf()).healthIgnores).toBeUndefined();
  });

  it("a denial is a FORBIDDEN, nothing is written", async () => {
    h.gate.mockResolvedValue({ denied: true, reason: "no" });
    await expect(
      caller().setHealthIgnore({ workspaceId: WS, key: OWNER_KEY, reason: "r" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await settingsOf()).healthIgnores).toBeUndefined();
  });

  it("a settings save can neither plant nor erase an ignore (server-owned key)", async () => {
    await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      reason: "approved",
    });
    // Planted through the generic door: stripped, the stored one kept.
    await caller().update({
      id: WS,
      settings: {
        theme: "light",
        healthIgnores: { "always-on-skills": { reason: "planted" } },
      },
    });
    expect(await ignoresOf()).toEqual({ [OWNER_KEY]: { reason: "approved" } });
    // A save that never read it (clients get a projection) does not erase it.
    await caller().update({ id: WS, settings: { theme: "dark" } });
    expect(await ignoresOf()).toEqual({ [OWNER_KEY]: { reason: "approved" } });
  });
});

describe("the grant fence and the absent-id answer", () => {
  const notFound = { code: "NOT_FOUND", message: "Workspace not found" };
  const input = { key: OWNER_KEY, reason: "r" };

  it("a key bound to space A records in A, not in B", async () => {
    await runWithGrant(grantOn(WS), () =>
      caller().setHealthIgnore({ workspaceId: WS, ...input })
    );
    expect(await ignoresOf()).toEqual({ [OWNER_KEY]: { reason: "r" } });
    await expect(
      runWithGrant(grantOn(WS), () =>
        caller().setHealthIgnore({ workspaceId: WS_B, ...input })
      )
    ).rejects.toMatchObject(notFound);
    expect((await settingsOf(WS_B)).healthIgnores).toBeUndefined();
    expect(h.gate).toHaveBeenCalledTimes(1);
  });

  it("a space the key cannot see, one the person cannot see and an id that is nothing give ONE answer", async () => {
    const answer = async (grant: KeyGrant | null, id: string) => {
      const run = () => caller().setHealthIgnore({ workspaceId: id, ...input });
      try {
        await (grant ? runWithGrant(grant, run) : run());
        return "resolved";
      } catch (e) {
        return JSON.stringify({
          code: (e as { code?: string }).code,
          message: (e as Error).message,
        });
      }
    };
    const ghost = await answer(grantOn(WS), GHOST);
    expect(ghost).toBe(JSON.stringify(notFound));
    expect(await answer(grantOn(WS), WS_B)).toBe(ghost); // the key's grant
    expect(await answer(null, WS_HID)).toBe(ghost); // the person's floor
    expect(await answer(grantOn(WS_HID), WS_HID)).toBe(ghost); // both
    expect(await answer(null, GHOST)).toBe(ghost);
    expect(h.gate).not.toHaveBeenCalled();
  });
});

describe("the read side shows what the door wrote", () => {
  it("an ignore lists under `ignored` with its reason and is counted in `ignoredTiers`", async () => {
    clearSpaceContractCache();
    const before = await readSpaceHealth({ userId: ALICE }, WS);
    const rel = before.checks.find((c) => c.id === "relation-as-property")!;
    expect(rel.findings.map((f) => f.key)).toContain(OWNER_KEY);
    expect(before.ignored).toEqual([]);

    await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      reason: "  global property def  ",
    });
    clearSpaceContractCache();
    const after = await readSpaceHealth({ userId: ALICE }, WS);
    const relAfter = after.checks.find((c) => c.id === "relation-as-property")!;
    expect(relAfter.findings.map((f) => f.key)).not.toContain(OWNER_KEY);
    expect(after.ignored).toEqual([
      expect.objectContaining({
        key: OWNER_KEY,
        check: "relation-as-property",
        tier: "warn",
        reason: "global property def",
      }),
    ]);
    expect(after.ignoredTiers).toEqual({ error: 0, warn: 1, info: 0 });
    expect(after.ignoreProblems.join("|")).not.toContain("no reason");

    // Removed: back to an open finding.
    await caller().setHealthIgnore({
      workspaceId: WS,
      key: OWNER_KEY,
      clear: true,
    });
    clearSpaceContractCache();
    const cleared = await readSpaceHealth({ userId: ALICE }, WS);
    expect(cleared.ignored).toEqual([]);
    expect(
      cleared.checks
        .find((c) => c.id === "relation-as-property")!
        .findings.map((f) => f.key)
    ).toContain(OWNER_KEY);
  });
});
