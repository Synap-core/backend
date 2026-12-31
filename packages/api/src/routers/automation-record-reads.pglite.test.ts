/**
 * WHAT AN AUTOMATION RUN READS IN A SPACE: a record everybody in that space
 * may read (`runReadWhere`, the record twin of decision eff3f76e). Its steps'
 * output, its history and what it writes are read there, by its owner and by
 * whoever started it. A record kept for one person, in no space, stays theirs.
 *
 * Real: the jobs steps (`query`, `entity_read`, `related_entities`) and the
 * entity read floor as the API process registers it, compiled and run as SQL
 * on PGlite. Two pod members, Ana and Ben; Ana owns the automation.
 *
 *   - in Team (both): Team's record and Ana's no-space record that wears a
 *     Team role, never Ana's private one, nor a link to it;
 *   - in Solo (Ana alone): her private record too, nothing to narrow;
 *   - in no space: as its owner, unchanged;
 *   - `readScope: "pod"`: what everyone on the pod reads, in any space,
 *     still never Ana's private record.
 *
 * Lives in @synap/api because @synap/jobs cannot register the floor.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import {
  countNotShared,
  executeQueryStep,
} from "@synap/jobs/workers/steps/query.js";
import { entityCreateDedupeSkip } from "@synap/jobs/workers/steps/output.js";
import { notSharedWords } from "../services/runs/run-content.js";
import { notSharedOf } from "@synap/jobs/utils/not-listed.js";
import {
  executeEntityReadStep,
  executeRelatedEntitiesStep,
} from "@synap/jobs/workers/steps/entity-lookup.js";
// Registers the entity read floor the steps ask, as the API process does.
import "../utils/object-room-floors.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const ANA = randomUUID(); // owns the automation
const BEN = randomUUID();
const TEAM = randomUUID(); // Ana and Ben
const SOLO = randomUUID(); // Ana alone
const BENS = randomUUID(); // Ben's, Ana a member too
const SEATS = randomUUID(); // Ana and Carl, who holds a seat there only
const CARL = randomUUID(); // a seat in Seats, no pod membership
const KIND = randomUUID();
const ROLE = randomUUID();
const POD_ROLE = randomUUID(); // a role worn pod-wide, shared with no space
const ALL_ROLE = randomUUID(); // a role worn pod-wide, shared with Team and Seats
const EVERYONE_NOTE = randomUUID(); // Ana's, no space, wears ALL_ROLE
const AUTO = randomUUID(); // the automation that made MADE_BEFORE
const MADE_BEFORE = randomUUID(); // Ana's, no space, made by AUTO's run

const TEAM_DEAL = randomUUID(); // kept in Team
const ANA_PRIVATE = randomUUID(); // Ana's, in no space
const ANA_SHARED = randomUUID(); // Ana's, in no space, wears a Team role
const BENS_DEAL = randomUUID(); // kept in Ben's space
const BEN_PRIVATE = randomUUID(); // Ben's, in no space
const ANA_DUP = randomUUID(); // Ana's, in no space, code "dup-1"

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ctx = () =>
  ({
    trigger: { payload: {}, subject: null },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as never;
const ids = (out: unknown) =>
  ((out as { entities: Array<{ id: string }> }).entities ?? [])
    .map((e) => e.id)
    .sort();
const listed = (
  space: string | null,
  readScope?: "space" | "pod",
  owner: string = ANA
) =>
  executeQueryStep(
    { profileSlug: "person", limit: 50 },
    ctx(),
    space,
    owner,
    null,
    readScope
  ).then(ids);
const read = (
  entityId: string,
  space: string | null,
  readScope?: "space" | "pod"
) => executeEntityReadStep({ entityId }, ctx(), space, ANA, readScope);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, role] of [
    [ANA, "owner"],
    [BEN, "member"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, role]
    );
  }
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    CARL,
    `${CARL}@example.test`,
  ]);
  for (const [id, owner, members] of [
    [TEAM, ANA, [ANA, BEN]],
    [SOLO, ANA, [ANA]],
    [BENS, BEN, [BEN, ANA]],
    [SEATS, ANA, [ANA, CARL]],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [id, owner]
    );
    for (const user of members) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), id, user]
      );
    }
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null),
       ($2,'lead','Lead','role','workspace','workspace',true,'{}'::jsonb,null)`,
    [KIND, ROLE]
  );
  for (const [id, user, space] of [
    [TEAM_DEAL, ANA, TEAM],
    [ANA_PRIVATE, ANA, null],
    [ANA_SHARED, ANA, null],
    [BENS_DEAL, BEN, BENS],
    [BEN_PRIVATE, BEN, null],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'person','e','{}'::jsonb,'{}'::jsonb)`,
      [id, user, space, KIND]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,null,$3,'person','e','{"code":"dup-1"}'::jsonb,'{}'::jsonb)`,
    [ANA_DUP, ANA, KIND]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,$5,'{}'::jsonb)`,
    [randomUUID(), ANA_SHARED, ROLE, ANA, TEAM]
  );
  for (const other of [ANA_PRIVATE, ANA_SHARED]) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,$4,$5,'related_to')`,
      [randomUUID(), ANA, TEAM, TEAM_DEAL, other]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'vip','Vip','role','system','pod',true,'{}'::jsonb,null)`,
    [POD_ROLE]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,null,'{}'::jsonb)`,
    [randomUUID(), TEAM_DEAL, POD_ROLE, ANA]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'everyone','Everyone','role','system','pod',true,'{}'::jsonb,null)`,
    [ALL_ROLE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,null,$3,'note','e','{}'::jsonb,'{}'::jsonb)`,
    [EVERYONE_NOTE, ANA, KIND]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties)
     values ($1,$2,$3,$4,null,'{}'::jsonb)`,
    [randomUUID(), EVERYONE_NOTE, ALL_ROLE, ANA]
  );
  for (const space of [TEAM, SEATS]) {
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [ALL_ROLE, space]
    );
  }
  await q(
    `insert into automations (id, name, workspace_id, status, trigger_type, created_by)
     values ($1,'a',$3,'active','manual',$2)`,
    [AUTO, ANA, TEAM]
  );
  const run = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, status, started_at) values ($1,$2,'completed',now())`,
    [run, AUTO]
  );
  for (const [id, user, code, correlation, home] of [
    [MADE_BEFORE, ANA, "made-1", run, null],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, correlation_id, home_workspace_id)
       values ($1,$2,null,$3,'note','e',$4::jsonb,'{}'::jsonb,$5,$6)`,
      [id, user, KIND, JSON.stringify({ code }), correlation, home]
    );
  }
});

describe("a run in a space reads what everybody there reads", () => {
  it("lists the space's records and the shared ones, never its owner's private one", async () => {
    expect(await listed(TEAM)).toEqual([ANA_SHARED, TEAM_DEAL].sort());
  });

  it("reads one record only when everybody there may", async () => {
    await expect(read(ANA_SHARED, TEAM)).resolves.toBeDefined();
    await expect(read(ANA_PRIVATE, TEAM)).rejects.toThrow(/not visible/);
  });

  it("follows a link only to a record everybody there reads", async () => {
    const out = (await executeRelatedEntitiesStep(
      { entityId: TEAM_DEAL },
      ctx(),
      TEAM,
      ANA
    )) as {
      entities: Array<{ id: string }>;
      relations: Array<{ targetEntityId: string }>;
    };
    expect(out.entities.map((e) => e.id)).toEqual([ANA_SHARED]);
    expect(out.relations.map((r) => r.targetEntityId)).toEqual([ANA_SHARED]);
    // Its owner is told how many, beside the output and never in it.
    expect(notSharedOf(out)).toBe(1); // ANA_PRIVATE
    expect(JSON.stringify(out)).not.toContain(ANA_PRIVATE);
  });

  it("CONTROL: alone in a space, or in no space, its owner reads their own", async () => {
    expect(await listed(SOLO)).toContain(ANA_PRIVATE);
    expect(await listed(null)).toContain(ANA_PRIVATE);
    await expect(read(ANA_PRIVATE, SOLO)).resolves.toBeDefined();
    await expect(read(ANA_PRIVATE, null)).resolves.toBeDefined();
  });
});

describe("readScope pod: what everyone on the pod reads", () => {
  it("reaches other spaces everyone reads, never a private record", async () => {
    expect(await listed(TEAM, "pod")).toEqual(
      [ANA_SHARED, BENS_DEAL, TEAM_DEAL].sort()
    );
  });
});

describe("readScope pod never reaches a record kept for one person", () => {
  it("lists and reads no one's no-space record, the owner's or another's", async () => {
    const pod = await listed(TEAM, "pod");
    for (const kept of [ANA_PRIVATE, ANA_DUP, BEN_PRIVATE]) {
      expect(pod).not.toContain(kept);
    }
    await expect(read(ANA_PRIVATE, TEAM, "pod")).rejects.toThrow(/not visible/);
    await expect(read(BEN_PRIVATE, TEAM, "pod")).rejects.toThrow(/not visible/);
  });
});

describe("readScope pod never reads past the space's people or its owner", () => {
  it("a seat-only owner's run reads nothing that only pod members read", async () => {
    // Carl holds a seat in Seats and is no pod member: Team's and Ben's
    // records, which every pod member reads, are not his to read.
    const pod = await listed(SEATS, "pod", CARL);
    for (const notHis of [TEAM_DEAL, ANA_SHARED, BENS_DEAL, ANA_PRIVATE]) {
      expect(pod).not.toContain(notHis);
    }
    // CONTROL: what the pod's members and Carl all read, his run reads.
    expect(
      ids(
        await executeQueryStep(
          { profileSlug: "everyone", limit: 50 },
          ctx(),
          SEATS,
          CARL,
          null,
          "pod"
        )
      )
    ).toEqual([EVERYONE_NOTE]);
  });
});

describe("a role a record wears in no space", () => {
  const slugs = async (space: string) =>
    (
      (await executeEntityReadStep(
        { entityId: TEAM_DEAL },
        ctx(),
        space,
        ANA
      )) as { entity: { facetSlugs: string[] } }
    ).entity.facetSlugs;

  it("shows in a space only once everybody there reads it", async () => {
    expect(await slugs(TEAM)).not.toContain("vip");
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [POD_ROLE, TEAM]
    );
    expect(await slugs(TEAM)).toContain("vip");
    await q(`delete from space_access where object_id = $1`, [POD_ROLE]);
  });
});

describe("the other reads of a run follow the same floor", () => {
  const dedupe = (space: string) =>
    entityCreateDedupeSkip({
      dedupeBy: "code",
      properties: { code: "dup-1" },
      profileSlug: "person",
      workspaceId: space,
      ownerId: ANA,
    });

  it("a create's duplicate check never names a record not everybody reads", async () => {
    expect(await dedupe(TEAM)).toBeNull();
    // CONTROL: alone in the space, the owner's own record is the duplicate.
    expect(await dedupe(SOLO)).toMatchObject({ entityId: ANA_DUP });
  });

  const made = (code: string, automationId?: string) =>
    entityCreateDedupeSkip({
      dedupeBy: "code",
      properties: { code },
      profileSlug: "note",
      workspaceId: TEAM,
      ownerId: ANA,
      automationId,
    });

  it("what the automation made before is made, unnamed: never made again", async () => {
    const out = await made("made-1", AUTO);
    expect(out).toMatchObject({ status: "skipped", reason: "duplicate" });
    expect(out).not.toHaveProperty("entityId");
    // CONTROL: another automation's run made nothing of it.
    expect(await made("made-1", randomUUID())).toBeNull();
  });
});

describe("a run that reads less says so, to its owner", () => {
  const notShared = (space: string | null) =>
    countNotShared(
      { profileSlug: "person", limit: 50 },
      ctx(),
      space,
      ANA,
      null
    );

  it("counts the records it left out because not everybody reads them", async () => {
    expect(await notShared(TEAM)).toBe(2); // ANA_PRIVATE, ANA_DUP
    expect(notSharedWords(2)).toBe(
      "2 records left out: not everybody in this space can read them."
    );
  });

  it("CONTROL: alone in a space, or in no space, nothing is left out", async () => {
    expect(await notShared(SOLO)).toBe(0);
    expect(await notShared(null)).toBe(0);
  });
});
