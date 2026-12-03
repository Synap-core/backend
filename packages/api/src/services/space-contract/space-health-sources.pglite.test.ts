/**
 * `readSpaceHealth` on a seeded space: the REAL adapters (the contract read, the
 * playbook read with its schedule and stage statuses, the entity-id property
 * read, the ignore store) against real SQL (PGlite, every table). Only
 * `getEffectiveLifecycle` is stubbed, as in the contract's own suite.
 *
 * Rows rule out:
 *  - a schedule or stage status not read off the playbook row (overlap and
 *    undeclared-status would then never fire on a real pod);
 *  - a property WITH a relation def reported, or one WITHOUT it missed;
 *  - another space's properties or a kind the contract does not name read in;
 *  - the ignore store not read, or an ignore shown without its reason;
 *  - a space the reader cannot see answered with a health report.
 *
 * Cannot see: a real pod's data, the Hub and MCP doors.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const FINDING = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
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
      { key: "fixing", category: "active" },
      { key: "fixed", category: "active" },
      { key: "verified", category: "done" },
      { key: "wont_fix", category: "lost", humanOnly: true },
    ],
    unclassified: [],
    initialStatus: "open",
  };
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { clearSpaceContractCache } from "./space-start-read.js";
import { readSpaceHealth } from "./space-health-sources.js";

const ALICE = "user-alice";
const BOB = "user-bob";
const WS = "55555555-5555-4555-8555-555555555555";
const WS_SRC = "66666666-6666-4666-8666-666666666666"; // Alice's: visible
const WS_HID = "77777777-7777-4777-8777-777777777777"; // Bob's: Alice cannot see it
const P_SEEN = "88888888-8888-4888-8888-888888888888";
const P_HIDDEN = "99999999-9999-4999-8999-999999999999";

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

async function playbook(o: {
  name: string;
  profileSlug: string | null;
  stages: unknown[];
  guidance?: unknown[];
  schedule?: unknown;
}) {
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, tools, version, executor, status, subject_profile, guidance, schedule, metadata, created_at, updated_at)
     values (gen_random_uuid(),$1,$2,$3,'g','[]','{"kind":"none"}','{}','[]',$4::jsonb,'[]','[]',3,'is-agent','active',$5::jsonb,$6::jsonb,$7::jsonb,'{}',now(),now())`,
    [
      WS,
      ALICE,
      o.name,
      JSON.stringify(o.stages),
      JSON.stringify(o.profileSlug ? { profileSlug: o.profileSlug } : {}),
      JSON.stringify(o.guidance ?? []),
      o.schedule ? JSON.stringify(o.schedule) : null,
    ]
  );
}

const reader = { userId: ALICE };
const REL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_KIND = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function prop(o: {
  slug: string;
  profile: string;
  type?: string;
  relationDefId?: string | null;
  workspaceId?: string | null;
}) {
  const id = (
    await q<{ id: string }>(
      `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints, relation_def_id, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,$3,$4,'{}','{}',$5,now(),now()) returning id`,
      [
        o.slug,
        o.profile,
        o.workspaceId ?? null,
        o.type ?? "entity_id",
        o.relationDefId ?? null,
      ]
    )
  ).rows[0]!.id;
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle) values ($1,$2,false,0,false)`,
    [o.profile, id]
  );
  return id;
}

let DUP_ID = "";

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
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'finding','finding','kind','workspace'), ($2,'other','other','kind','workspace')`,
    [FINDING, OTHER_KIND]
  );
  await q(
    `insert into relation_defs (id, slug, created_at, updated_at) values ($1,'part_of',now(),now())`,
    [REL]
  );
  const spaces: Array<[string, string, string, unknown]> = [
    [
      WS,
      "Builder",
      ALICE,
      {
        intent: { label: "Product", produces: ["finding"], primary: "finding" },
        onboarding: {
          purpose: "Keep findings moving",
          skills: [
            { slug: "triage", mode: "always" },
            { slug: "voice", mode: "always" },
          ],
          rules: [{ key: "triage-voice" }],
        },
        healthIgnores: {
          "playbook-overlap:finding:weekly": {
            reason: "Monday news and Tuesday analysis are two jobs",
          },
          "no-such:finding": { reason: "stale" },
        },
      },
    ],
    [WS_OTHER, "Other", ALICE, {}],
    [WS_HID, "Bob's", BOB, {}],
  ];
  for (const [id, name, owner, settings] of spaces) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at) values ($1,$2,$3,$4::jsonb,now(),now())`,
      [id, name, owner, JSON.stringify(settings)]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'owner',now())`,
      [id, owner]
    );
  }
  const weekly = { cron: "0 9 * * 1", enabled: true };
  await playbook({
    name: "Fix a finding",
    profileSlug: "finding",
    schedule: weekly,
    guidance: [{ ref: "skill:triage" }],
    stages: [
      { key: "fix", name: "Fix", subjectStatus: "fixing" },
      {
        key: "v",
        name: "Verify",
        subjectStatus: "fixed",
        onApproved: "verified",
      },
    ],
  });
  await playbook({
    name: "Weekly triage",
    profileSlug: "finding",
    schedule: { cron: "0 18 * * 5", enabled: true },
    stages: [{ key: "t", name: "Triage", subjectStatus: "shipped" }],
  });
  await playbook({
    name: "Paused daily",
    profileSlug: "finding",
    schedule: { cron: "0 8 * * *", enabled: false },
    stages: [],
  });
  DUP_ID = await prop({ slug: "duplicateOf", profile: FINDING });
  await prop({ slug: "parent", profile: FINDING, relationDefId: REL });
  await prop({ slug: "title2", profile: FINDING, type: "string" });
  await prop({ slug: "elsewhere", profile: FINDING, workspaceId: WS_OTHER });
  await prop({ slug: "link", profile: OTHER_KIND });
});

describe("readSpaceHealth on a seeded space", () => {
  it("reads schedules and stage statuses off the real rows", async () => {
    clearSpaceContractCache();
    const hl = await readSpaceHealth(reader, WS);
    const by = (id: string) => hl.checks.find((c) => c.id === id)!;
    // Both enabled schedules are weekly; the disabled daily one is not read as a schedule.
    expect(hl.ignored.map((i) => i.key)).toEqual([
      "playbook-overlap:finding:weekly",
    ]);
    expect(hl.ignored[0]!.reason).toBe(
      "Monday news and Tuesday analysis are two jobs"
    );
    expect(by("playbook-overlap").findings).toEqual([]);
    // "shipped" is not in the finding lifecycle; "fixing", "fixed", "verified" are.
    const bad = by("playbook-undeclared-status").findings;
    expect(bad.map((f) => [f.tier, f.what.includes('"shipped"')])).toEqual([
      ["error", true],
    ]);
  });

  it("lists exactly the entity-id properties that hold no relation, of the contract's kinds, in this space", async () => {
    const hl = await readSpaceHealth(reader, WS);
    const f = hl.checks.find((c) => c.id === "relation-as-property")!.findings;
    expect(f.map((x) => x.key)).toEqual([
      "relation-as-property:finding.duplicateOf",
    ]);
    expect(f[0]!.evidence[0]!.id).toBe(DUP_ID);
  });

  it("reads the ignore store, flags two always-on skills, and says the stale ignore", async () => {
    const hl = await readSpaceHealth(reader, WS);
    expect(
      hl.checks.find((c) => c.id === "always-on-skills")!.findings[0]!
        .evidenceTotal
    ).toBe(2);
    expect(hl.ignoreProblems.join("|")).toContain("match no current finding");
    expect(hl.contractDerivedAt).toBeTruthy();
  });

  it("a space the reader cannot see is not found, never a health report", async () => {
    await expect(readSpaceHealth(reader, WS_HID)).rejects.toThrow(
      /No space .* that you can see/
    );
  });
});
