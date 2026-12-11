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
 *  - a space the reader cannot see answered with a health report;
 *  - produced-vs-declared reading outside its window (a 6th run, a run older
 *    than 14 days), past the session floor (another person's run), a deleted
 *    record, or missing a kind declared only on a stage;
 *  - outputs-undeclared counting an archived automation as work, or missing
 *    a live one;
 *  - surface-over-budget judging something other than the p90 reads per
 *    LOAD of THIS space's frames in the last 7 days: a surface past 20
 *    calls or depth 4 is named, a light one is not, even when its heavy
 *    loads are older than the window (rules out "no time bound"); reads
 *    with no load id are never a load (rules out "the null group is a
 *    load"); another space's heavy frame is not named; a space with no
 *    load is cannot_tell, never ok; a depth always 1 (the negative
 *    control's mutation) misses the deep surface.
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
import { runFrameReadOp } from "../surfaces/frame-read-ops.js";
import type { Context } from "../../types/context.js";

const ALICE = "user-alice";
const BOB = "user-bob";
const WS = "55555555-5555-4555-8555-555555555555";
const WS_HID = "77777777-7777-4777-8777-777777777777"; // Bob's: Alice cannot see it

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
  expectedOutputs?: unknown[];
}): Promise<string> {
  return (
    await q<{ id: string }>(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, tools, version, executor, status, subject_profile, guidance, metadata, created_at, updated_at)
     values (gen_random_uuid(),$1,$2,$3,'g','[]','{"kind":"none"}','{}',$7::jsonb,$4::jsonb,'[]','[]',3,'is-agent','active',$5::jsonb,$6::jsonb,'{}',now(),now()) returning id`,
      [
        WS,
        ALICE,
        o.name,
        JSON.stringify(o.stages),
        JSON.stringify(o.profileSlug ? { profileSlug: o.profileSlug } : {}),
        JSON.stringify(o.guidance ?? []),
        JSON.stringify(o.expectedOutputs ?? []),
      ]
    )
  ).rows[0]!.id;
}

/** A run of a playbook, closed `daysAgo`, and the records it made. */
async function runOf(o: {
  playbookId: string;
  daysAgo: number;
  user?: string;
  status?: string;
  /** A failed run may stamp no `closed_at`: when it ended is its last write. */
  noClosedAt?: boolean;
  made?: Array<{
    profileId: string;
    deleted?: boolean;
    /** Written by a declared probe key (`systemData.probe`). */
    probe?: boolean;
    /** Filed into this (sample) project. */
    project?: string;
  }>;
}) {
  const closedAt = new Date(Date.now() - o.daysAgo * 86_400_000);
  const sid = (
    await q<{ id: string }>(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, playbook_id, closed_at, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,'g',$3,$4,$5,now(),now()) returning id`,
      [
        o.user ?? ALICE,
        WS,
        o.status ?? "closed",
        o.playbookId,
        o.status === "active" || o.noClosedAt ? null : closedAt.toISOString(),
      ]
    )
  ).rows[0]!.id;
  for (const m of o.made ?? []) {
    const eid = (
      await q<{ id: string }>(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, deleted_at, system_data, created_at, updated_at)
         values (gen_random_uuid(),$1,$2,$3,'x','t',$4,$5::jsonb,now(),now()) returning id`,
        [
          o.user ?? ALICE,
          WS,
          m.profileId,
          m.deleted ? new Date().toISOString() : null,
          JSON.stringify(m.probe ? { probe: true } : {}),
        ]
      )
    ).rows[0]!.id;
    if (m.project)
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
         values (gen_random_uuid(),$1,$2,$3,$4,'belongs_to_project')`,
        [o.user ?? ALICE, WS, eid, m.project]
      );
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
       values (gen_random_uuid(),$1,'session',$2,'entity',$3,'produced','{}',now())`,
      [WS, sid, eid]
    );
  }
}

const reader = { userId: ALICE };
const REL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILE_KIND = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const IDEA_KIND = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const DEMO = "99999999-9999-4999-8999-999999999999";
const OTHER_KIND = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function prop(o: {
  slug: string;
  profile: string;
  type?: string;
  relationDefId?: string | null;
  workspaceId?: string | null;
  constraints?: Record<string, unknown>;
  uiHints?: Record<string, unknown>;
  targetProfileId?: string | null;
}) {
  const id = (
    await q<{ id: string }>(
      `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints, relation_def_id, target_profile_id, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,$3,$4,$6::jsonb,$7::jsonb,$5,$8,now(),now()) returning id`,
      [
        o.slug,
        o.profile,
        o.workspaceId ?? null,
        o.type ?? "entity_id",
        o.relationDefId ?? null,
        JSON.stringify(o.constraints ?? {}),
        JSON.stringify(o.uiHints ?? {}),
        o.targetProfileId ?? null,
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
let COLLECT = "";
let BROKEN = "";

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
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'finding','finding','kind','workspace'), ($2,'other','other','kind','workspace'), ($3,'file','file','kind','workspace'), ($4,'idea','idea','kind','workspace')`,
    [FINDING, OTHER_KIND, FILE_KIND, IDEA_KIND]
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
          "always-on-skills": {
            reason: "voice is the brand's second always-on skill, on purpose",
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
  await playbook({
    name: "Fix a finding",
    profileSlug: "finding",
    guidance: [{ ref: "skill:triage" }],
    stages: [
      { key: "fix", name: "Fix", subjectStatus: " fixing " },
      {
        key: "v",
        name: "Verify",
        subjectStatus: "fixed",
        onApproved: " verified ",
      },
    ],
  });
  await playbook({
    name: "Weekly triage",
    profileSlug: "finding",
    stages: [{ key: "t", name: "Triage", subjectStatus: "shipped" }],
  });
  await playbook({
    name: "Paused daily",
    profileSlug: "finding",
    stages: [],
  });
  DUP_ID = await prop({ slug: "duplicateOf", profile: FINDING });
  await prop({ slug: "parent", profile: FINDING, relationDefId: REL });
  // A property that points at a FILE is an attachment, not a relation: exempt
  // (the target kind is `constraints.targetProfileSlug`, or the older
  // `uiHints.linkedProfileSlug`). One that points at a person is not.
  await prop({
    slug: "attachment",
    profile: FINDING,
    constraints: { targetProfileSlug: "file" },
  });
  await prop({
    slug: "attachmentOld",
    profile: FINDING,
    uiHints: { linkedProfileSlug: "file" },
  });
  await prop({
    slug: "owner",
    profile: FINDING,
    constraints: { targetProfileSlug: "person" },
  });
  // The canonical FK alone names the target; the constraint, then the hint,
  // win when present (a constraint that says person beats a hint that says file).
  await prop({
    slug: "attachmentFk",
    profile: FINDING,
    targetProfileId: FILE_KIND,
  });
  await prop({
    slug: "ownerBoth",
    profile: FINDING,
    constraints: { targetProfileSlug: "person" },
    uiHints: { linkedProfileSlug: "file" },
  });
  await prop({ slug: "title2", profile: FINDING, type: "string" });
  await prop({ slug: "elsewhere", profile: FINDING, workspaceId: WS_OTHER });
  await prop({ slug: "link", profile: OTHER_KIND });
  // What a playbook declares it makes against what its runs made. `other` is
  // declared on a STAGE only; `pull_request` names no record kind.
  COLLECT = await playbook({
    name: "Collect",
    profileSlug: null,
    expectedOutputs: [{ kind: "finding", label: "Findings" }],
    stages: [
      {
        key: "s",
        name: "S",
        expectedOutputs: [
          { kind: "other", label: "Others" },
          { kind: "pull_request", label: "The PR" },
        ],
      },
    ],
  });
  await runOf({
    playbookId: COLLECT,
    daysAgo: 1,
    made: [{ profileId: FINDING }, { profileId: OTHER_KIND, deleted: true }],
  });
  await runOf({
    playbookId: COLLECT,
    daysAgo: 2,
    made: [{ profileId: IDEA_KIND }],
  });
  // A sample (demo) project: what a run filed into it is not "produced".
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, sample, settings, metadata)
     values ($1,$2,$3,'Demo','active',true,'{}','{}')`,
    [DEMO, ALICE, WS]
  );
  await runOf({
    playbookId: COLLECT,
    daysAgo: 3,
    made: [{ profileId: OTHER_KIND, project: DEMO }],
  });
  // A probe key's record is not "produced" either.
  await runOf({
    playbookId: COLLECT,
    daysAgo: 4,
    made: [{ profileId: OTHER_KIND, probe: true }],
  });
  await runOf({ playbookId: COLLECT, daysAgo: 5 });
  // Past the window of 5 (with the failed run below): what it made is not read.
  await runOf({
    playbookId: COLLECT,
    daysAgo: 6,
    made: [{ profileId: OTHER_KIND }],
  });
  // Another person's run (Bob is no member here): past the session floor.
  await runOf({
    playbookId: COLLECT,
    daysAgo: 0.5,
    user: BOB,
    made: [{ profileId: OTHER_KIND }],
  });
  // A failed run is a run (it made nothing): the window holds 5 runs, 1 failed.
  await runOf({ playbookId: COLLECT, daysAgo: 0.2, status: "failed" });
  // A cancelled run is not counted, nor what it made.
  await runOf({
    playbookId: COLLECT,
    daysAgo: 0.1,
    status: "cancelled",
    made: [{ profileId: OTHER_KIND }],
  });
  // A run still open has not ended.
  await runOf({
    playbookId: COLLECT,
    daysAgo: 0,
    status: "active",
    made: [{ profileId: OTHER_KIND }],
  });
  const old = await playbook({
    name: "Old",
    profileSlug: null,
    expectedOutputs: [{ kind: "finding", label: "Findings" }],
    stages: [],
  });
  // Older than the 14-day bound: "Old" has no run in the window.
  await runOf({ playbookId: old, daysAgo: 20, made: [{ profileId: FINDING }] });
  // A playbook whose recent runs only FAILED (no closed_at stamped): a
  // finding that names them, never "cannot tell".
  BROKEN = await playbook({
    name: "Broken",
    profileSlug: null,
    expectedOutputs: [{ kind: "finding", label: "Findings" }],
    stages: [],
  });
  for (const d of [1, 2])
    await runOf({
      playbookId: BROKEN,
      daysAgo: d,
      status: "failed",
      noClosedAt: true,
    });
});

describe("readSpaceHealth on a seeded space", () => {
  it("reads stage statuses off the real rows and says whether schedules were read", async () => {
    clearSpaceContractCache();
    const hl = await readSpaceHealth(reader, WS);
    const by = (id: string) => hl.checks.find((c) => c.id === id)!;
    // "shipped" is not in the finding lifecycle. " fixing " and " verified "
    // are PADDED in the stored stages: flow.of trims them, so they are declared.
    const bad = by("playbook-undeclared-status").findings;
    expect(bad.map((f) => [f.tier, f.what.includes('"shipped"')])).toEqual([
      ["error", true],
    ]);
    // No schedule worker is seeded: overlap is "ok" only because schedules WERE read.
    expect(by("playbook-overlap").status).not.toBe("unavailable");
    expect(by("playbook-overlap").notes.join()).not.toContain("not read");
  });

  it("lists exactly the entity-id properties that hold no relation, of the contract's kinds, in this space", async () => {
    const hl = await readSpaceHealth(reader, WS);
    const f = hl.checks.find((c) => c.id === "relation-as-property")!.findings;
    // `duplicateOf` (no target), `owner` (person) and `ownerBoth` (constraint
    // person beats a file hint) are gaps; `attachment` (constraint file),
    // `attachmentOld` (hint file) and `attachmentFk` (FK to the file kind only)
    // are exempt; `parent` holds a relation.
    expect(f.map((x) => x.key).sort()).toEqual([
      "relation-as-property:finding.duplicateOf",
      "relation-as-property:finding.owner",
      "relation-as-property:finding.ownerBoth",
    ]);
    expect(f[0]!.evidence[0]!.id).toBe(DUP_ID);
  });

  it("reads the ignore store: the ignored finding is listed with its reason, the stale one is said", async () => {
    const hl = await readSpaceHealth(reader, WS);
    const skills = hl.checks.find((c) => c.id === "always-on-skills")!;
    expect(skills.findings).toEqual([]);
    expect(hl.ignored).toEqual([
      expect.objectContaining({
        key: "always-on-skills",
        reason: "voice is the brand's second always-on skill, on purpose",
      }),
    ]);
    expect(hl.ignoreProblems.join("|")).toContain("match no current finding");
    expect(hl.contractDerivedAt).toBeTruthy();
  });

  it("produced-vs-declared reads the last 5 ended runs (closed or failed) within 14 days, floored, through their produced links", async () => {
    clearSpaceContractCache();
    const hl = await readSpaceHealth(reader, WS);
    const c = hl.checks.find((x) => x.id === "produced-vs-declared")!;
    // `other` (declared on a stage) was made only by a 6th run, a deleted
    // record, a sample (demo) record, a probe record, another person's run, a
    // cancelled run and an open run: none counts. `idea` was made and is declared by neither the playbook nor the
    // space (`finding`). "Broken" only failed: a finding that says so.
    const byKey = new Map(c.findings.map((f) => [f.key, f]));
    expect(c.findings.map((f) => [f.key, f.tier]).sort()).toEqual(
      [
        [`produced-vs-declared:${BROKEN}:finding`, "warn"],
        [`produced-vs-declared:${COLLECT}:other`, "warn"],
        [`produced-vs-declared:${COLLECT}:idea`, "info"],
      ].sort()
    );
    expect(byKey.get(`produced-vs-declared:${COLLECT}:other`)!.what).toContain(
      '5 run(s) within 14 days, 1 failed; none produced "other"'
    );
    expect(byKey.get(`produced-vs-declared:${COLLECT}:idea`)!.what).toContain(
      'made "idea" in 1 of its 5 run(s) within 14 days, 1 failed'
    );
    expect(byKey.get(`produced-vs-declared:${BROKEN}:finding`)!.what).toContain(
      '2 run(s) within 14 days, 2 failed; none produced "finding"'
    );
    expect(c.notes.join("|")).toContain("name no record kind (pull_request)");
    expect(c.notes.join("|")).toMatch(/no run .*\(Old\): not judged/);
    expect(hl.unjudged).toEqual({
      missing: hl.checks.filter((x) => x.status === "missing").length,
      cannot_tell: hl.checks.filter((x) => x.status === "cannot_tell").length,
    });
  });

  it("outputs-undeclared: a space declaring nothing is a library until a live automation of its own works in it", async () => {
    // "Other" declares no output kind and owns no playbook. An ARCHIVED
    // automation is not work, and another space's automation is not its own.
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, status, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,'Retired','manual','archived',now(),now()),
              (gen_random_uuid(),$3,$2,'Elsewhere','manual','active',now(),now())`,
      [WS_OTHER, ALICE, WS]
    );
    clearSpaceContractCache();
    const before = (await readSpaceHealth(reader, WS_OTHER)).checks.find(
      (x) => x.id === "outputs-undeclared"
    )!;
    expect(before).toMatchObject({ status: "ok", findings: [] });
    expect(before.notes.join()).toContain("library");
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, status, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,'Daily digest','manual','active',now(),now())`,
      [WS_OTHER, ALICE]
    );
    clearSpaceContractCache();
    const after = (await readSpaceHealth(reader, WS_OTHER)).checks.find(
      (x) => x.id === "outputs-undeclared"
    )!;
    expect(after.findings.map((f) => [f.key, f.tier])).toEqual([
      ["outputs-undeclared", "warn"],
    ]);
    expect(after.findings[0]!.evidence.map((e) => e.name)).toEqual([
      "Daily digest",
    ]);
    // The space that declares `finding` in intent.produces never fires.
    const builder = (await readSpaceHealth(reader, WS)).checks.find(
      (x) => x.id === "outputs-undeclared"
    )!;
    expect(builder).toMatchObject({ status: "ok", findings: [] });
  });

  it("a space the reader cannot see is not found, never a health report", async () => {
    await expect(readSpaceHealth(reader, WS_HID)).rejects.toThrow(
      /No space .* that you can see/
    );
  });

  it("surface-over-budget: the p90 reads per load of this space's frames, the last 7 days; no load is cannot_tell", async () => {
    /** `loads` loads of `perLoad` reads each, read r at depth min(r, maxDepth). */
    const seed = (o: {
      ws: string;
      key: string;
      loads: number;
      perLoad: number;
      maxDepth: number;
      daysAgo?: number;
      withLoad?: boolean;
    }) =>
      q(
        `insert into frame_read_log (user_id, workspace_id, surface_kind, surface_key, op, params_hash, allowed, declared, at, load_id, depth)
         select $1, $2::uuid, 'cell', $3, 'entities.list', 'h', true, false,
                now() - make_interval(days => $4::int),
                case when $5::boolean then $6 || '-' || l::text else null end,
                case when $5::boolean then least(r, $7::int) else null end
         from generate_series(1, $8::int) l, generate_series(1, $9::int) r`,
        [
          ALICE,
          o.ws,
          o.key,
          o.daysAgo ?? 1,
          o.withLoad ?? true,
          `${o.key.replace(/[^A-Za-z0-9]/g, "_")}_${o.daysAgo ?? 1}`,
          o.maxDepth,
          o.loads,
          o.perLoad,
        ]
      );
    const SOB = "surface-over-budget";
    const before = (await readSpaceHealth(reader, WS_OTHER)).checks.find(
      (x) => x.id === SOB
    )!;
    expect(before).toMatchObject({ status: "cannot_tell", findings: [] });

    // Past the calls budget: 25 reads a load.
    await seed({
      ws: WS,
      key: "cell:x:heavy",
      loads: 10,
      perLoad: 25,
      maxDepth: 1,
    });
    // Past the depth budget: a waterfall 6 deep.
    await seed({
      ws: WS,
      key: "cell:x:deep",
      loads: 10,
      perLoad: 6,
      maxDepth: 6,
    });
    // Light now; heavy loads only outside the window.
    await seed({
      ws: WS,
      key: "cell:x:light",
      loads: 10,
      perLoad: 2,
      maxDepth: 2,
    });
    await seed({
      ws: WS,
      key: "cell:x:light",
      loads: 30,
      perLoad: 50,
      maxDepth: 9,
      daysAgo: 10,
    });
    // Many reads with no load id: not a load.
    await seed({
      ws: WS,
      key: "cell:x:noload",
      loads: 1,
      perLoad: 100,
      maxDepth: 1,
      withLoad: false,
    });
    // Heavy, but another space's.
    await seed({
      ws: WS_HID,
      key: "cell:x:elsewhere",
      loads: 5,
      perLoad: 40,
      maxDepth: 1,
    });
    // Reads with no load id in the space with no load: still no load.
    await seed({
      ws: WS_OTHER,
      key: "cell:x:quiet",
      loads: 1,
      perLoad: 30,
      maxDepth: 1,
      withLoad: false,
    });

    const c = (await readSpaceHealth(reader, WS)).checks.find(
      (x) => x.id === SOB
    )!;
    expect(c.status).toBe("findings");
    expect(c.findings.map((f) => [f.key, f.tier]).sort()).toEqual([
      [`${SOB}:cell:cell:x:deep`, "info"],
      [`${SOB}:cell:cell:x:heavy`, "info"],
    ]);
    const byKey = new Map(c.findings.map((f) => [f.key, f]));
    expect(byKey.get(`${SOB}:cell:cell:x:heavy`)!.what).toContain(
      "p90 25 reads, depth 1 per load over 10 load(s)"
    );
    expect(byKey.get(`${SOB}:cell:cell:x:deep`)!.what).toContain(
      "p90 6 reads, depth 6"
    );
    expect(c.notes.join("|")).toContain("3 surface(s) measured");

    const after = (await readSpaceHealth(reader, WS_OTHER)).checks.find(
      (x) => x.id === SOB
    )!;
    expect(after).toMatchObject({ status: "cannot_tell", findings: [] });
    expect(after.reason).toContain("no frame load");
  });
});

/**
 * The frame op `space.health` (frame contract 10) is THIS read, lean: the map
 * draws the findings `synap_diagnose` lists, never a second judgement. Rules
 * out an op that re-derives findings (different keys or tiers), one that
 * drops a check, and one that answers "no issues" for a space the viewer
 * cannot see.
 */
describe("the frame op space.health", () => {
  const viewer = { userId: ALICE } as Context;

  it("answers the same checks and finding keys, tiers, sentences and fixes as readSpaceHealth", async () => {
    clearSpaceContractCache();
    const hl = await readSpaceHealth(reader, WS);
    const answer = (await runFrameReadOp(viewer, "space.health", {}, WS)) as {
      workspaceId: string;
      tiers: unknown;
      checks: Array<{
        id: string;
        status: string;
        findings: Array<{
          key: string;
          tier: string;
          what: string;
          fix: string;
          evidence: Array<{ id: string | null; name: string }>;
        }>;
      }>;
      ignored: Array<{ key: string; reason: string }>;
    };
    expect(answer.workspaceId).toBe(WS);
    expect(answer.tiers).toEqual(hl.tiers);
    expect(answer.checks.map((c) => [c.id, c.status])).toEqual(
      hl.checks.map((c) => [c.id, c.status])
    );
    const findings = (
      checks: Array<{
        findings: Array<{
          key: string;
          tier: string;
          what: string;
          fix: string;
          evidence: Array<{ id?: string | null; name: string }>;
        }>;
      }>
    ) =>
      checks.flatMap((c) =>
        c.findings.map((f) => ({
          key: f.key,
          tier: f.tier,
          what: f.what,
          fix: f.fix,
          evidence: f.evidence.map((e) => [e.id ?? null, e.name]),
        }))
      );
    expect(findings(answer.checks)).toEqual(findings(hl.checks));
    // The seed holds real findings: the comparison is not of two empty lists.
    expect(findings(answer.checks).map((f) => f.key)).toContain(
      "relation-as-property:finding.duplicateOf"
    );
    expect(answer.ignored.map((i) => [i.key, i.reason])).toEqual(
      hl.ignored.map((i) => [i.key, i.reason])
    );
  });

  it("a space the viewer cannot see is NOT_FOUND, never a report with no issues", async () => {
    await expect(
      runFrameReadOp(viewer, "space.health", {}, WS_HID)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("with no space to stamp, it is refused as the frame's error", async () => {
    await expect(
      runFrameReadOp(viewer, "space.health", {}, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
