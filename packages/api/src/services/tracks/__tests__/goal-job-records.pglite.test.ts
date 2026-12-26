/**
 * What belongs to a goal's job and is not filed in its project: the one list
 * the filing and the check read.
 *
 * Real, on PGlite with every table: the subject's read, the kind check, the
 * access floor. Fixture of findings fe896431 and 676bb28c: a project, the
 * goal's own project in it, an engagement and its deliverables.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { jobRecords } from "../goal-job-records.js";

const OWNER = randomUUID();
const STRANGER = randomUUID();
const SPACE = randomUUID();
const THEIRS = randomUUID();
const JOB = { kind: "engagement", along: ["deliverable", "contract"] };

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params);

const entity = async (
  type: string,
  over: {
    status?: string;
    names?: string;
    space?: string;
    by?: string;
    /** Made by a test key: no list ever shows it. */
    probe?: boolean;
  } = {}
) => {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, system_data, created_at) values ($1, $2, $3, $4, (select id from profiles where slug = $4), 'R', $5, $6::jsonb, $7::jsonb, now())`,
    [
      id,
      over.by ?? OWNER,
      over.space ?? SPACE,
      type,
      over.status ?? "in-progress",
      JSON.stringify(over.names ? { "its-engagement": over.names } : {}),
      JSON.stringify(over.probe ? { probe: true } : {}),
    ]
  );
  return id;
};
const relate = (from: string, type: string, to: string) =>
  q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at) values ($1, $2, $3, $4, $5, $6, now())`,
    [randomUUID(), OWNER, SPACE, from, to, type]
  );
const file = (id: string, projectId: string) =>
  relate(id, "belongs_to_project", projectId);
const link = (fromId: string, linkType: string, toType: string, toId: string) =>
  q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at) values ($1, 'project', $2, $3, $4, $5, now())`,
    [randomUUID(), fromId, toType, toId, linkType]
  );
const project = async (inside?: string) => {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'P', 'active', now(), now())`,
    [id, OWNER, SPACE]
  );
  if (inside) await link(id, "serves", "project", inside);
  return id;
};

let top: string;
let own: string;
let engagement: string;

const read = async (
  over: { metadata?: object; definitionSnapshot?: object } = {},
  profileSlug = "deliverable"
) => {
  const goalId = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, $6, $4::jsonb, '1', 'active', '{}'::jsonb, '[]'::jsonb, $5::jsonb, now(), now())`,
    [
      goalId,
      own,
      OWNER,
      JSON.stringify(over.definitionSnapshot ?? {}),
      JSON.stringify(over.metadata ?? { job: JOB }),
      `Goal ${goalId}`,
    ]
  );
  return jobRecords({ goalId, profileSlug, readerUserId: OWNER });
};
const NOTHING = {
  job: null,
  filed: [],
  filedUnseen: 0,
  outside: [],
  unseen: [],
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Stranger', 'human')`,
    [OWNER, STRANGER]
  );
  for (const [space, owner] of [
    [SPACE, OWNER],
    [THEIRS, STRANGER],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`,
      [space, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, owner]
    );
  }
  for (const slug of ["engagement", "deliverable", "contract", "client"])
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active, profile_kind) values ($1, $2, $2, $3, $4, true, 'kind')`,
      [randomUUID(), slug, SPACE, OWNER]
    );
}, 120_000);

beforeEach(async () => {
  top = await project();
  own = await project(top);
  engagement = await entity("engagement");
  await link(own, "targets", "entity", engagement);
});

describe("what belongs to a goal's job", () => {
  it("one job, two deliverables: the one left in the project above is named, with its status", async () => {
    const filed = await entity("deliverable", {
      names: engagement,
      status: "accepted",
    });
    await file(filed, top);
    await file(filed, own);
    const above = await entity("deliverable", { names: engagement });
    await file(above, top);
    const nowhere = await entity("deliverable");
    await relate(nowhere, "relates_to", engagement);
    const other = await entity("deliverable", {
      names: await entity("engagement"),
    });
    await file(other, top);

    const r = await read();
    expect(r).toMatchObject({ job: engagement, filed: [filed], unseen: [] });
    expect(r.outside).toHaveLength(2);
    expect(r.outside).toEqual(
      expect.arrayContaining([
        { id: above, status: "in-progress" },
        { id: nowhere, status: "in-progress" },
      ])
    );
  });

  it("a probe row of the job is never missing, as no list shows it", async () => {
    await file(
      await entity("deliverable", { names: engagement, probe: true }),
      top
    );
    expect((await read()).outside).toEqual([]);
  });

  it("filed in a sister project on purpose: not missing; a project further up still is above", async () => {
    const sister = await project(top);
    const later = await entity("deliverable", { names: engagement });
    await file(later, top);
    await file(later, sister);
    expect((await read()).outside).toEqual([]);

    const highest = await project();
    await link(top, "serves", "project", highest);
    const high = await entity("deliverable", { names: engagement });
    await file(high, highest);
    expect((await read()).outside).toEqual([
      { id: high, status: "in-progress" },
    ]);
  });

  it("one the reader may not read is counted by its status alone", async () => {
    await entity("deliverable", {
      names: engagement,
      space: THEIRS,
      by: STRANGER,
      status: "delivered",
    });
    expect(await read()).toEqual({
      ...NOTHING,
      job: engagement,
      unseen: [{ status: "delivered" }],
    });
  });

  it("a job the reader may not see is said to be there, never read as nothing missing", async () => {
    await q(
      `update entities set workspace_id = $2, user_id = $3 where id = $1`,
      [engagement, THEIRS, STRANGER]
    );
    await file(await entity("deliverable", { names: engagement }), top);
    expect(await read()).toEqual({ ...NOTHING, jobUnseen: true });
    // A kind that does not go along asks nothing of the job.
    expect(await read({}, "client")).toEqual(NOTHING);
    // One the project let go of, its link kept for the history, is no job.
    const state = (to: string) =>
      q(
        `update links set state = $2 where from_id = $1 and link_type = 'targets'`,
        [own, to]
      );
    await state("released");
    expect(await read()).toEqual(NOTHING);
    await state("active");
    expect(await read()).toEqual({ ...NOTHING, jobUnseen: true });
    // One that is deleted is no job.
    await q(`update entities set deleted_at = now() where id = $1`, [
      engagement,
    ]);
    expect(await read()).toEqual(NOTHING);
  });

  it("filed here, and the reader may not read it: counted, its id not given", async () => {
    const theirs = await entity("deliverable", {
      names: engagement,
      space: THEIRS,
      by: STRANGER,
    });
    await file(theirs, own);
    expect(await read()).toEqual({
      ...NOTHING,
      job: engagement,
      filedUnseen: 1,
    });
  });

  it("one step only: a link the other way, or to a deliverable of the job, does not count", async () => {
    const other = await entity("deliverable");
    await relate(engagement, "relates_to", other);
    const deliverable = await entity("deliverable", { names: engagement });
    await file(deliverable, own);
    await entity("contract", { names: deliverable });
    expect((await read()).outside).toEqual([]);
    expect((await read({}, "contract")).outside).toEqual([]);
  });

  it("doubts nothing: a kind that does not go along, no list, no subject, a subject of another kind", async () => {
    await entity("deliverable", { names: engagement });
    expect(await read({}, "client")).toEqual(NOTHING);
    expect(await read({ metadata: {} })).toEqual(NOTHING);

    const client = await entity("client");
    await q(`delete from links where from_id = $1 and link_type = 'targets'`, [
      own,
    ]);
    expect(await read()).toEqual(NOTHING);
    await link(own, "targets", "entity", client);
    await entity("deliverable", { names: client });
    expect(await read()).toEqual(NOTHING);
  });

  it("a filing that waits for a yes is missing, before the job is known, until it is decided", async () => {
    await q(`delete from links where from_id = $1 and link_type = 'targets'`, [
      own,
    ]);
    const left = await entity("deliverable");
    await file(left, top);
    await file(left, await project(top));
    const contract = await entity("contract");
    const theirs = await entity("deliverable", {
      space: THEIRS,
      by: STRANGER,
      status: "delivered",
    });
    const ask = async (into: string, ids: string[], space = SPACE) => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, created_by, target_type, target_id, proposal_type, status, data, workspace_id) values ($1, $2, 'project', $3, 'file_entities', 'pending', $4::jsonb, $5)`,
        [
          id,
          OWNER,
          into,
          JSON.stringify({ data: { projectId: into, entityIds: ids } }),
          space,
        ]
      );
      return id;
    };
    // Asked into another project: nothing to do with this goal.
    await ask(top, [await entity("deliverable")]);
    expect(await read()).toEqual(NOTHING);

    const waits = await ask(own, [left, contract, theirs]);
    const missing = {
      ...NOTHING,
      outside: [{ id: left, status: "in-progress", asked: true }],
      unseen: [{ status: "delivered" }],
    };
    expect(await read()).toEqual(missing);
    // Nor does it need a list on the goal.
    expect(await read({ metadata: {} })).toEqual(missing);

    await q(`update proposals set status = 'rejected' where id = $1`, [waits]);
    expect(await read()).toEqual(NOTHING);

    // As the approval reads its payload: a nested one speaks alone, even
    // without ids, and the outer ids are never filed.
    await q(
      `insert into proposals (id, created_by, target_type, target_id, proposal_type, status, data, workspace_id) values ($1, $2, 'project', $3, 'file_entities', 'pending', $4::jsonb, $5)`,
      [
        randomUUID(),
        OWNER,
        own,
        JSON.stringify({ entityIds: [left], data: { projectId: own } }),
        SPACE,
      ]
    );
    expect(await read()).toEqual(NOTHING);

    // A request in a space the reader is not in: they cannot answer it.
    await ask(own, [left], THEIRS);
    const unnamed = { ...NOTHING, unseen: [{ status: "in-progress" }] };
    expect(await read()).toEqual(unnamed);
    await ask(own, [left]);
    expect((await read()).outside).toEqual(missing.outside);
  });

  it("a goal that is not there is a failure, never nothing missing", async () => {
    await expect(
      jobRecords({
        goalId: randomUUID(),
        profileSlug: "deliverable",
        readerUserId: OWNER,
      })
    ).rejects.toThrow(/is not there/);
  });

  it("a goal that kept no list reads its template's as it stands now", async () => {
    const left = await entity("deliverable", { names: engagement });
    const template = randomUUID();
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, metadata, created_at, updated_at)
       values ($1, 'Deliver', $2, $3, 'active', 'project', 'is-agent', 'Done', 1, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, now(), now())`,
      [template, OWNER, SPACE, JSON.stringify({ goal: { job: JOB } })]
    );
    const r = await read({
      metadata: {},
      definitionSnapshot: { playbookId: template },
    });
    expect(r.outside).toEqual([{ id: left, status: "in-progress" }]);

    // What the goal kept wins, an empty list too.
    expect(
      await read({
        metadata: { job: { kind: "engagement", along: [] } },
        definitionSnapshot: { playbookId: template },
      })
    ).toEqual(NOTHING);
    // One this person may not read, or that is gone, says nothing.
    await q(
      `update playbooks set workspace_id = $2, created_by = $3 where id = $1`,
      [template, THEIRS, STRANGER]
    );
    for (const playbookId of [template, randomUUID()])
      expect(
        await read({ metadata: {}, definitionSnapshot: { playbookId } })
      ).toEqual(NOTHING);
    // A kept list that cannot be read is a failure, not "nothing".
    await expect(read({ metadata: { job: "engagement" } })).rejects.toThrow();
  });
});
