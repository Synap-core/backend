/**
 * MOVING A GOAL, AND TAKING IT BACK (design 9aca6c10), through the REAL tRPC
 * doors and the REAL approval, on PGlite.
 *
 * Rows rule out:
 *   - a move that writes something else than the preview said, or half of it;
 *   - a move of what changed since the preview, or one that refuses because a
 *     session merely progressed;
 *   - a record that follows, or a sub-session that stays behind;
 *   - an agent that moves without a yes;
 *   - an undo that loses a link, the main goal or the work started since, or
 *     that runs over something moved or removed since;
 *   - a worker left running in the old project, or silently in none.
 *
 * Stubbed: the gate (what is not forced to review is granted) and, but for one
 * test that enables and rebuilds a worker for real, the worker rebuild
 * (`applyPlaybookActivators`, its suites prove it): what is asserted is what
 * it is given and what is done with its answer. So is the count of a
 * worker's pending approvals, which nothing here reads. Cannot see: two
 * connections racing on the move's lock.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  filed: [] as Array<{ data: Record<string, unknown> }>,
  owed: [] as Array<Record<string, unknown>>,
  /** The type whose owe fails now. */
  refuseOwe: null as string | null,
  /** Deliver what is owed, as the outbox does after the commit. */
  deliver: async (_owed: unknown): Promise<number> => 0,
  rebuilds: [] as string[],
  outcome: "updated" as string,
  /** Rebuild the workers for real. */
  real: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => h.db,
    // Reads through the package's own connection, which a test cannot swap.
    countWorkerPendingApprovalsBulk: async (ids: string[]) =>
      new Map(ids.map((id) => [id, 0])),
    EventRepository: class {
      async append() {}
    },
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (args: {
    forcePropose?: boolean;
    data: Record<string, unknown>;
  }) => {
    if (!args.forcePropose) return { granted: true };
    h.filed.push(args);
    return { proposalId: "p", proposalType: "update", reviewUrl: "" };
  },
}));
vi.mock("../../playbooks/playbook-activators.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../playbooks/playbook-activators.js")
    >();
  return {
    ...actual,
    applyPlaybookActivators: async (
      p: Parameters<typeof actual.applyPlaybookActivators>[0]
    ) => {
      h.rebuilds.push(p.playbookId);
      if (h.real) return actual.applyPlaybookActivators(p);
      const rows = await q<{ id: string; metadata: any }>(
        `select id, metadata from skills where metadata->'rule'->'seed'->>'template' = $1`,
        [`playbook-worker:${p.playbookId}`]
      );
      return {
        playbookId: p.playbookId,
        status: "applied",
        outcomes: rows.map((r) => ({
          key: r.metadata.rule.seed.key,
          ruleId: r.id,
          status: h.outcome,
        })),
      };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(
      actual,
      (fact) => h.owed.push(fact as unknown as Record<string, unknown>),
      { failType: () => h.refuseOwe }
    ),
    dispatchOwed: (owed: unknown) => h.deliver(owed),
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, type SQL } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { registerTrackExecutors } from "../../../routers/proposals/executors/track.js";
import { enrichProposalsForDisplay } from "../../../routers/proposals/display.js";
import { mergeProposalRevision } from "../../proposals/proposals-service.js";
import { enableWorker } from "../../playbooks/workers.js";
import { eventVisibleWhere } from "../../../access/event-visibility.js";
import { AccessContext } from "../../../access/index.js";
import { resolveAvailableTriggerEvents } from "../../../routers/automations.js";
import { projectsRouter } from "../../../routers/projects.js";
import { tracksRouter } from "../../../routers/tracks.js";
import {
  workerEnablementKey,
  workerSeedTemplate,
} from "../../playbooks/playbook-activators.js";
import { readReplayRows } from "../../rules/dry-run.js";
import { RULE_CATEGORY } from "../../rules/index.js";
import {
  GOAL_MOVE_CHANGED_ERROR,
  GOAL_MOVE_NOTHING_TO_UNDO_ERROR,
  GOAL_MOVE_UNDO_GONE_ERROR,
  GOAL_MOVE_UNDO_PERSON_ERROR,
} from "../goal-move-apply.js";

const U = randomUUID();
/** Edits the old space only, and sees the new one. */
const V = randomUUID();
const AGENT = randomUUID();
const OLD_SPACE = randomUUID();
const NEW_SPACE = randomUUID();
/** Sees the old space only. */
const OLD_ONLY = randomUUID();
/** Sees the new space only. */
const NEW_ONLY = randomUUID();
/** Used by the old project only. */
const CUT_SPACE = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

type Heard = { id: string; eventType: string };
let log: import("@synap/database").EventRepository;
/** What the log's hooks heard: realtime, SSE and pod sync are such hooks. */
const heard: Heard[] = [];
/** The delivery of an owed row: the real append, then the row settled. */
async function deliver(owed: unknown): Promise<number> {
  const all = [owed].flat() as Array<{ id: string }>;
  for (const { id } of all) {
    const [row] = await q<any>(`select * from event_outbox where id = $1`, [
      id,
    ]);
    await log.append({
      id,
      version: "v1",
      type: row.type,
      subjectId: row.payload.subjectId,
      subjectType: row.payload.subjectType,
      data: row.payload.data,
      metadata: {},
      userId: row.user_id,
      source: "system",
      timestamp: new Date(row.created_at),
    } as never);
    await q(`update event_outbox set emitted_at = now() where id = $1`, [id]);
  }
  return all.length;
}

let FROM: string;
let TO: string;

const caller = (userId = U, agent = false) =>
  tracksRouter.createCaller({
    authenticated: true,
    userId,
    ...(agent ? { agentUserId: AGENT, isHubProtocol: true } : {}),
  } as never);

async function project(name: string, workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, slug, status) values ($1,$2,$3,$4,$5,'active')`,
    [id, U, workspaceId, name, id]
  );
  return id;
}
async function goal(name: string, projectId = FROM): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status, metadata) values ($1,$2,$3,$4,'active','{}'::jsonb)`,
    [id, projectId, U, name]
  );
  return id;
}
const link = (
  [fromType, fromId]: [string, string],
  linkType: string,
  [toType, toId]: [string, string],
  metadata: Record<string, unknown> = {}
) =>
  q(
    `insert into links (id, from_type, from_id, link_type, to_type, to_id, metadata, state) values ($1,$2,$3,$4,$5,$6,$7::jsonb,'active')`,
    [
      randomUUID(),
      fromType,
      fromId,
      linkType,
      toType,
      toId,
      JSON.stringify(metadata),
    ]
  );
async function session(
  trackId: string | null,
  opts: {
    projectId?: string;
    title?: string;
    userId?: string;
    /** Works in this room, which is not its own. */
    borrows?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  const room = opts.borrows ?? randomUUID();
  const projectId = opts.projectId ?? FROM;
  const userId = opts.userId ?? U;
  if (!opts.borrows) {
    await q(
      `insert into channels (id, user_id, project_id, context_object_type, context_object_id) values ($1,$2,$3,'focus_session',$4)`,
      [room, userId, projectId, id]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, project_id, track_id, status, title, goal, channel_id, metadata) values ($1,$2,$3,$4,'active',$5,'g',$6,'{}'::jsonb)`,
    [id, userId, projectId, trackId, opts.title ?? "S", room]
  );
  return id;
}
async function worker(trackId: string) {
  const [playbookId, ruleId, automationId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await q(
    `insert into playbooks (id, name, status, workspace_id, subject_profile, created_by) values ($1,'Weekly','active',$2,'{}'::jsonb,$3)`,
    [playbookId, OLD_SPACE, U]
  );
  await q(
    `insert into skills (id, user_id, workspace_id, name, category, metadata) values ($1,$2,$3,'Weekly',$4,$5::jsonb)`,
    [
      ruleId,
      U,
      OLD_SPACE,
      RULE_CATEGORY,
      JSON.stringify({
        rule: {
          intent: "Weekly",
          scope: { kind: "workspace", projectId: FROM },
          seed: {
            template: workerSeedTemplate(playbookId),
            key: workerEnablementKey({
              activatorKey: "schedule:0 9 * * 1",
              projectId: FROM,
              trackId,
            }),
            hash: "h",
          },
        },
      }),
    ]
  );
  await q(
    `insert into automations (id, name, status, workspace_id, metadata) values ($1,'Weekly','active',$2,'{}'::jsonb)`,
    [automationId, OLD_SPACE]
  );
  await link(["skill", ruleId], "activates", ["automation", automationId]);
  return { playbookId, ruleId, automationId };
}

const projectOf = async (table: string, id: string) =>
  (
    await q<{ project_id: string }>(
      `select project_id from ${table} where id = $1`,
      [id]
    )
  )[0]?.project_id;
const automationStatus = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from automations where id = $1`,
      [id]
    )
  )[0]!.status;
const linksFrom = async (id: string) =>
  (
    await q<{ l: string }>(
      `select link_type || ' ' || to_id || ' ' || metadata::text as l from links where from_id = $1 and state = 'active' order by 1`,
      [id]
    )
  ).map((r) => r.l);

const move = async (id: string, as = caller(), toProjectId = TO) => {
  const { fingerprint } = await as.movePreview({ id, toProjectId });
  return as.move({ id, toProjectId, fingerprint });
};
const undo = async (id: string) => {
  const { fingerprint } = await caller().undoMovePreview({ id });
  return caller().undoMove({ id, fingerprint });
};

/** A goal with one of everything a move touches. */
async function whole() {
  const parent = await goal("Parent");
  const root = await goal("Whiteboard");
  const child = await goal("Child");
  await link(["track", root], "serves", ["track", parent], { primary: true });
  await link(["track", child], "serves", ["track", root], { primary: true });
  await link(["track", root], "advances", ["workspace", CUT_SPACE], {
    primary: true,
  });
  await q(`update projects set main_goal_id = $1 where id = $2`, [root, FROM]);
  const mine = await session(root);
  const theirs = await session(child, { userId: V });
  const sub = await session(null, { title: "Sub" });
  await link(["session", sub], "spawned_from", ["session", mine]);
  const record = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'note','Made')`,
    [record, U, OLD_SPACE]
  );
  await link(["session", mine], "produced", ["entity", record]);
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
    [randomUUID(), U, record, FROM]
  );
  const asked = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, status, project_id, data, created_by) values ($1,'focus_session',$2,'create','pending',$3,$4::jsonb,$5)`,
    [
      asked,
      randomUUID(),
      FROM,
      JSON.stringify({
        actsWithAccountOf: null,
        data: { trackId: root, projectId: FROM },
      }),
      U,
    ]
  );
  return { parent, root, child, mine, theirs, sub, record, asked };
}

/** Every row a move or its undo may write, as the pod holds it. */
const state = async () =>
  JSON.stringify([
    await q(`select id, project_id, name from project_tracks order by id`),
    await q(`select id, project_id, track_id from focus_sessions order by id`),
    await q(`select id, project_id from channels order by id`),
    await q(`select id, project_id, data from proposals order by id`),
    await q(`select id, main_goal_id from projects order by id`),
    await q(
      `select from_id, link_type, to_id, metadata from links where state = 'active' order by 1, 2, 3`
    ),
    await q(`select id, metadata from skills order by id`),
    await q(`select id, status from automations order by id`),
    await q(
      `select source_entity_id, target_entity_id from relations order by 1, 2`
    ),
  ]);

beforeAll(async () => {
  registerTrackExecutors();
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  await client.exec(linksUniqueEdgeDdl());
  await client.exec(
    `create unique index uniq_project_tracks_live_name on project_tracks (project_id, lower(btrim(name))) where status in ('proposed','agreed','ready','active','paused');
     create unique index on playbook_automations (playbook_id, automation_id);`
  );
  h.db = drizzle(client, { schema });
  const { EventRepository } =
    await vi.importActual<typeof import("@synap/database")>("@synap/database");
  log = new EventRepository({
    unsafe: (text: string, params: unknown[]) => q(text, params),
  } as never);
  log.addEventHook((e) => void heard.push(e));
  for (const id of [U, V, OLD_ONLY, NEW_ONLY]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'n','human')`,
      [id, `${id}@example.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,'a','agent',$3)`,
    [AGENT, `${AGENT}@example.test`, U]
  );
  for (const [id, name, vRole] of [
    [OLD_SPACE, "Old", "admin"],
    [NEW_SPACE, "New", "viewer"],
    [CUT_SPACE, "Cut", "viewer"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, workspace_type, settings) values ($1,$2,$3,'team','{}'::jsonb)`,
      [id, name, randomUUID()]
    );
    for (const [userId, role] of [
      [U, "admin"],
      [V, vRole],
      ...(id === OLD_SPACE ? [[OLD_ONLY, "admin"]] : []),
      ...(id === NEW_SPACE ? [[NEW_ONLY, "admin"]] : []),
    ]) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), id, userId, role]
      );
    }
  }
});

beforeEach(async () => {
  h.filed.length = 0;
  h.owed.length = 0;
  h.deliver = deliver;
  heard.length = 0;
  h.rebuilds.length = 0;
  h.outcome = "updated";
  h.real = false;
  FROM = await project("Synap", OLD_SPACE);
  TO = await project("Synap: whiteboard", NEW_SPACE);
  await link(["project", FROM], "uses", ["workspace", CUT_SPACE]);
});

describe("the move", () => {
  it("writes what the preview said, in one go: work moves, records stay", async () => {
    const w = await whole();
    const seen = await caller().movePreview({ id: w.root, toProjectId: TO });
    expect(seen).toMatchObject({
      sessions: { total: 2 },
      subSessions: { total: 1 },
      recordsFiled: { total: 1 },
      cut: { parentGoals: [{ id: w.parent }], spaces: { total: 1 } },
      blockers: [],
    });
    expect(
      await caller().move({
        id: w.root,
        toProjectId: TO,
        fingerprint: seen.fingerprint,
      })
    ).toEqual({
      status: "moved",
      goals: 2,
      sessions: 3,
      pausedWorkers: [],
      stayed: 0,
      leftEmpty: null,
    });

    for (const id of [w.root, w.child])
      expect(await projectOf("project_tracks", id)).toBe(TO);
    expect(await projectOf("project_tracks", w.parent)).toBe(FROM);
    for (const id of [w.mine, w.theirs, w.sub])
      expect(await projectOf("focus_sessions", id)).toBe(TO);
    expect(
      await q(`select id from channels where project_id = $1`, [FROM])
    ).toEqual([]);
    expect(
      await q(
        `select project_id, data->'data'->>'projectId' as said from proposals where id = $1`,
        [w.asked]
      )
    ).toEqual([{ project_id: TO, said: TO }]);
    expect(await linksFrom(w.root)).toEqual([]);
    expect((await linksFrom(w.child))[0]).toContain(`serves ${w.root}`);
    expect(
      await q(`select main_goal_id from projects where id = $1`, [FROM])
    ).toEqual([{ main_goal_id: null }]);
    expect(
      await q(
        `select target_entity_id from relations where source_entity_id = $1`,
        [w.record]
      )
    ).toEqual([{ target_entity_id: FROM }]);
    // One fact, which does not name the project it left, beside the undo's
    // record.
    const facts = h.owed.filter(
      (f) => f.subjectType === "track" && f.type !== "track.move.recorded"
    );
    expect(facts).toHaveLength(1);
    expect(JSON.stringify(facts)).not.toContain(FROM);
  });

  it("fails whole: nothing moves when one part cannot be written", async () => {
    const w = await whole();
    const before = await state();
    await client.exec(`
      create function refuse_session() returns trigger language plpgsql as $$
        begin
          if exists (select 1 from project_tracks where id = new.track_id and project_id = new.project_id)
            then raise exception 'refused after its goal'; end if;
          raise exception 'refused before its goal';
        end $$;
      create trigger refuse_session before update on focus_sessions
        for each row when (new.track_id is not null) execute function refuse_session();`);
    try {
      const said: string[] = [];
      let err: unknown = await move(w.root).then(
        () => new Error("it moved"),
        (e: unknown) => e
      );
      for (; err instanceof Error; err = err.cause) said.push(err.message);
      expect(said.join("\n")).toContain("refused after its goal");
    } finally {
      await client.exec(
        `drop trigger refuse_session on focus_sessions; drop function refuse_session();`
      );
    }
    expect(await state()).toBe(before);
  });

  it("what would move changed: refused, saying no more; a session that progressed is no change", async () => {
    const w = await whole();
    const { fingerprint } = await caller().movePreview({
      id: w.root,
      toProjectId: TO,
    });
    const go = () =>
      caller().move({ id: w.root, toProjectId: TO, fingerprint });
    const added = await session(w.child, { userId: V, title: "Secret work" });
    const before = await state();
    const err = await go().then(
      () => null,
      (e: Error) => e
    );
    expect(err!.message).toBe(GOAL_MOVE_CHANGED_ERROR);
    expect(await state()).toBe(before);

    await q(`delete from focus_sessions where id = $1`, [added]);
    await q(
      `update focus_sessions set status = 'closed', progress = 80, title = 'Further' where id = $1`,
      [w.mine]
    );
    await expect(go()).resolves.toMatchObject({ status: "moved" });
  });

  it("what an undo needs is in no row a read returns, nor in any general read of the log", async () => {
    const w = await whole();
    await move(w.root);
    const rows = await q<{ body: string | null }>(
      `select metadata::text as body from project_tracks where id = $1
       union all select metadata::text from projects where id in ($2, $3)`,
      [w.root, FROM, TO]
    );
    expect(rows).toHaveLength(3);
    for (const { body } of rows)
      for (const id of [FROM, w.parent, w.child, CUT_SPACE])
        expect(body ?? "").not.toContain(id);

    // It is in the log, and nobody is given it: not its own mover, by no
    // search, no visibility floor and no lookup by id.
    const [kept] = await q<{ id: string; body: string }>(
      `select id, data::text as body from events where type = 'track.move.recorded' and subject_id = $1`,
      [w.root]
    );
    expect(kept!.body).toContain(FROM);
    const seen = randomUUID();
    await q(
      `insert into events (id, type, subject_type, subject_id, user_id, data) values ($1,'track.update.completed','track',$2,$3,'{}'::jsonb)`,
      [seen, w.root, U]
    );
    const fact = h.owed.find((f) => f.type === "track.update.completed")!
      .eventId as string;
    // Realtime, the event stream and pod sync hear the fact, not the record.
    expect(heard.map((e) => e.id)).toContain(fact);
    expect(heard.map((e) => e.eventType)).not.toContain("track.move.recorded");
    const both = [fact, seen].sort();
    const ids = async (visibleWhere?: SQL) =>
      (
        await log.searchEvents({
          subjectId: w.root,
          fromDate: new Date(0),
          ...(visibleWhere ? { visibleWhere } : { userId: U }),
        })
      )
        .map((e) => e.id)
        .sort();
    expect(await ids()).toEqual(both);
    expect(await ids(eventVisibleWhere({ userId: U, roster: true }))).toEqual(
      both
    );
    const floored = await (h.db as ReturnType<typeof drizzle>)
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(eventVisibleWhere({ userId: U, roster: true }));
    expect(floored.map((e) => e.id)).not.toContain(kept!.id);
    const replayed = await readReplayRows({
      userId: U,
      eventPattern: "track.*",
      since: new Date(0),
    });
    expect(replayed.map((e) => e.id)).toContain(seen);
    expect(replayed.map((e) => e.id)).not.toContain(kept!.id);
    // Nor is it offered as a trigger, though the fact beside it is.
    const offered = (
      await resolveAvailableTriggerEvents(AccessContext.from({ userId: U }), {})
    ).filter((e) => e.source === "observed" || e.observedCount);
    expect(offered.map((e) => e.pattern)).toContain("track.update.completed");
    expect(offered.map((e) => e.pattern)).not.toContain("track.move.recorded");
    expect(await log.findById(kept!.id)).toBeNull();
    expect(await log.findById(seen)).not.toBeNull();
  });

  it("the undo's record is written with the move or not at all, and read before its delivery", async () => {
    const root = await goal("Owed");
    const owedRows = () =>
      q(
        `select id from event_outbox where type = 'track.move.recorded' and payload->>'subjectId' = $1`,
        [root]
      );
    const before = await state();
    for (const type of ["track.move.recorded", "track.update.completed"]) {
      h.refuseOwe = type;
      try {
        await expect(move(root)).rejects.toThrow(`owe failed (test): ${type}`);
      } finally {
        h.refuseOwe = null;
      }
      expect(await state()).toBe(before);
      expect(await owedRows()).toEqual([]);
    }

    // The delivery is late: the undo works all the same.
    h.deliver = async () => 0;
    await move(root);
    expect(await owedRows()).toHaveLength(1);
    expect(
      await q(`select id from events where subject_id = $1`, [root])
    ).toEqual([]);
    expect(await caller().moveState({ id: root })).toMatchObject({
      undo: "yes",
    });
    await undo(root);
    expect(await projectOf("project_tracks", root)).toBe(FROM);
  });

  it("the page is told whether it can be undone, until when, or that its record is gone", async () => {
    const root = await goal("Undone when");
    const state = (userId = U) => caller(userId).moveState({ id: root });
    expect((await caller().get({ id: root })).movedAt).toBeNull();
    await move(root);
    expect((await caller().get({ id: root })).movedAt).toEqual(
      expect.any(String)
    );
    expect(await state()).toEqual({
      undo: "yes",
      undoUntil: null,
      pausedWorkers: [],
    });
    expect(await state(NEW_ONLY)).toMatchObject({ undo: "no" });

    // A project update that rewrites its metadata whole changes nothing.
    await q(`update projects set metadata = '{}'::jsonb where id = $1`, [FROM]);
    expect(await state()).toMatchObject({ undo: "yes" });

    // An operator keeps events 30 days.
    await client.exec(`
      create schema timescaledb_information;
      create view timescaledb_information.jobs as
        select 'policy_retention' as proc_name, 'events' as hypertable_name, '{"drop_after":"30 days"}'::jsonb as config;`);
    try {
      const { undoUntil } = await state();
      const days = (Date.parse(undoUntil!) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
    } finally {
      await client.exec(`drop schema timescaledb_information cascade`);
    }

    // They passed.
    await q(
      `delete from events where type = 'track.move.recorded' and subject_id = $1`,
      [root]
    );
    expect(await state()).toMatchObject({ undo: "gone", undoUntil: null });
    await expect(undo(root)).rejects.toThrow(GOAL_MOVE_UNDO_GONE_ERROR);
  });

  it("after a second move, the undo goes back one step", async () => {
    const root = await goal("Twice");
    await move(root);
    await move(root, caller(), await project("Third place", OLD_SPACE));
    expect((await caller().undoMovePreview({ id: root })).to.id).toBe(TO);
    await undo(root);
    expect(await caller().moveState({ id: root })).toMatchObject({
      undo: "no",
    });
  });

  it("the projects to choose from are those the person can edit", async () => {
    const list = async (userId: string) =>
      (
        await projectsRouter
          .createCaller({ authenticated: true, userId } as never)
          .list({ editable: true, limit: 100 })
      ).items.map((p) => p.id);
    expect(await list(U)).toEqual(expect.arrayContaining([FROM, TO]));
    // V sees the new one and may not edit it.
    const theirs = await list(V);
    expect(theirs).toContain(FROM);
    expect(theirs).not.toContain(TO);

    // A page is full of them, and a search reaches past the newest ones.
    const mine = await project("Needle 100%", OLD_SPACE);
    for (const n of [1, 2, 3]) await project(`Not V's ${n}`, NEW_SPACE);
    const page = (input: object) =>
      projectsRouter
        .createCaller({ authenticated: true, userId: V } as never)
        .list({ editable: true, limit: 1, ...input });
    expect((await page({})).items.map((p) => p.id)).toEqual([mine]);
    await project("Newer", OLD_SPACE);
    expect(
      (await page({ search: "needle 100%" })).items.map((p) => p.id)
    ).toEqual([mine]);
    expect((await page({ search: "needle_100" })).items).toEqual([]);
  });

  it("a room it borrowed stays with whoever it is about", async () => {
    const root = await goal("Borrows");
    const host = await session(await goal("Host"));
    const [{ room }] = (await q<{ room: string }>(
      `select channel_id as room from focus_sessions where id = $1`,
      [host]
    )) as [{ room: string }];
    const guest = await session(root, { borrows: room });
    await move(root);
    expect(await projectOf("focus_sessions", guest)).toBe(TO);
    expect(await projectOf("channels", room)).toBe(FROM);
  });

  it("the owner of a sub-session who cannot see the new project stands in the way", async () => {
    const root = await goal("Has a helper");
    const parent = await session(root);
    const sub = await session(null, { userId: OLD_ONLY });
    await link(["session", sub], "spawned_from", ["session", parent]);
    const seen = await caller().movePreview({ id: root, toProjectId: TO });
    expect(seen.blockers).toEqual([
      { kind: "session_owners_without_access", people: 1 },
    ]);
    await expect(move(root)).rejects.toThrow(
      "1 person whose jobs would move cannot see"
    );
  });

  it("who loses sight of it is named only to who shares a space with them", async () => {
    // Ada works in the old space, as the reader does. The other person is in
    // that project only, and in no space of the reader's.
    await q(`update users set name = 'Ada' where id = $1`, [OLD_ONLY]);
    const guest = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'Secret Guest','human')`,
      [guest, `${guest}@example.test`]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'viewer')`,
      [randomUUID(), FROM, guest]
    );
    const root = await goal("Seen by Ada");
    const { people } = await caller().movePreview({
      id: root,
      toProjectId: TO,
    });
    expect(people).toMatchObject({
      lose: 2,
      loseNamed: ["Ada"],
    });
  });

  it("a template's sub-project left empty is said, with what to do", async () => {
    await q(
      `update projects set metadata = '{"goalHome":{"playbookId":"p","answers":{}}}'::jsonb where id = $1`,
      [FROM]
    );
    const root = await goal("Only goal");
    const other = await goal("Another");
    const seen = () => caller().movePreview({ id: root, toProjectId: TO });
    expect((await seen()).leftEmpty).toBeNull();
    await q(`delete from project_tracks where id = $1`, [other]);
    expect((await seen()).leftEmpty).toContain("archive it");
    expect(await move(root)).toMatchObject({
      leftEmpty: expect.stringContaining("archive it"),
    });
    expect(
      await q(`select status from projects where id = $1`, [FROM])
    ).toEqual([{ status: "active" }]);
  });

  it("what stands in the way is refused in words", async () => {
    const root = await goal("Twin");
    await goal("twin ", TO);
    await expect(move(root)).rejects.toThrow('already has a goal named "Twin"');
    // Sees the new project, does not edit it.
    await expect(move(await goal("V's try"), caller(V))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("an agent's move", () => {
  /** The request filed last, as the pod stores it. */
  const stored = async () => {
    const { data } = h.filed.at(-1)!;
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, agent_user_id, subject_user_id) values ($1,$2,'track',$3,'update','pending',$4::jsonb,$5,$5,$6)`,
      [
        proposalId,
        OLD_SPACE,
        data.id,
        JSON.stringify({ changeType: "update", data }),
        AGENT,
        U,
      ]
    );
    return proposalId;
  };
  const rowOf = async (id: string) =>
    (
      await (h.db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.proposals)
        .where(eq(schema.proposals.id, id))
    )[0]!;
  const approve = async (as = U, id?: string) => {
    const proposalId = id ?? (await stored());
    return proposalExecRegistry.resolveExact("track/update")!.execute({
      proposal: await rowOf(proposalId),
      userId: as,
      input: { proposalId },
      deps: {
        db: h.db,
        reportProposalOutcome: () => {},
        emitProposalReviewed: () => {},
      },
    } as never);
  };

  /** The request of `person` to move `root`, approved by U. */
  const movedFor = async (root: string, person: string | null) => {
    await move(root, caller(U, true));
    const id = await stored();
    await q(`update proposals set subject_user_id = $2 where id = $1`, [
      id,
      person,
    ]);
    return approve(U, id);
  };

  it("a rule its playbook was missing is made for the request's person, not the approver", async () => {
    h.real = true;
    const root = await goal("Asked for");
    const playbookId = randomUUID();
    const activatorKey = "schedule:0 9 * * 1";
    await q(
      `insert into playbooks (id, name, status, workspace_id, subject_profile, created_by, goal_template, stages, params) values ($1,'Weekly look','active',$2,$3::jsonb,$4,'Look at the week','[]'::jsonb,'[]'::jsonb)`,
      [
        playbookId,
        OLD_SPACE,
        JSON.stringify({
          activators: [{ on: "schedule", cron: "0 9 * * 1", mode: "run" }],
        }),
        U,
      ]
    );
    await enableWorker({ userId: U, playbookId, activatorKey, trackId: root });
    const own = `playbook-activator:${playbookId}`;
    const rules = () =>
      q<{ id: string; user_id: string }>(
        `select id, user_id from skills where metadata->'rule'->'seed'->>'template' = $1`,
        [own]
      );
    // The playbook's own rule is missing.
    await q(
      `delete from skills where metadata->'rule'->'seed'->>'template' = $1`,
      [own]
    );
    await q(`update playbooks set metadata = '{}'::jsonb where id = $1`, [
      playbookId,
    ]);
    await movedFor(root, V);
    expect(await projectOf("project_tracks", root)).toBe(TO);
    const made = await rules();
    expect(made.map((r) => r.user_id)).toEqual([V]);
    expect(
      await q(
        `select created_by from automations where metadata->>'ruleId' = $1`,
        [made[0]!.id]
      )
    ).toEqual([{ created_by: V }]);
  });

  it("with a worker, is refused for a request that records nobody, before it moves", async () => {
    const root = await goal("Nobody's");
    const w = await worker(root);
    await expect(movedFor(root, null)).rejects.toThrow(
      "does not say whose it is"
    );
    expect(await projectOf("project_tracks", root)).toBe(FROM);
    expect(h.rebuilds).toEqual([]);
    expect(await automationStatus(w.automationId)).toBe("active");
  });

  it("is a request that says what would move, and moves once approved", async () => {
    const w = await whole();
    const before = await state();
    expect(await move(w.root, caller(U, true))).toMatchObject({
      status: "proposed",
    });
    expect(await state()).toBe(before);
    expect(h.filed.at(-1)!.data.move).toMatchObject({
      toProjectId: TO,
      says: "With 2 jobs, 1 smaller job, 1 smaller goal. 1 record stays where it is. 2 links cut. 1 person will no longer see it.",
    });
    // An approver who cannot edit the new project moves nothing.
    await expect(approve(V)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await projectOf("project_tracks", w.root)).toBe(FROM);
    await approve();
    expect(await projectOf("project_tracks", w.root)).toBe(TO);
    expect(await projectOf("focus_sessions", w.sub)).toBe(TO);
  });

  it("its reader is told the new project's name, or that they cannot see it; never an id", async () => {
    const w = await whole();
    await move(w.root, caller(U, true));
    const id = await stored();
    const read = async (userId: string) =>
      (await enrichProposalsForDisplay([await rowOf(id)], userId))[0]!;
    const mine = await read(U);
    expect(mine.review.summary).toBe(
      'Move "Whiteboard" from Synap to Synap: whiteboard'
    );
    expect(JSON.stringify(mine)).toContain("1 smaller job");
    expect(JSON.stringify(mine)).not.toContain(TO);
    const theirs = await read(OLD_ONLY);
    expect(theirs.review.summary).toBe(
      'Move "Whiteboard" from Synap to a project you cannot see'
    );
    expect(JSON.stringify(theirs)).not.toContain(TO);
    expect(JSON.stringify(theirs)).not.toContain("Synap: whiteboard");
    // The full preview, for who may do it; the same as the move's own.
    expect(await caller().requestedMove({ proposalId: id })).toMatchObject({
      asAsked: true,
      preview: { to: { name: "Synap: whiteboard" }, sessions: { total: 2 } },
    });
    await expect(
      caller(OLD_ONLY).requestedMove({ proposalId: id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await session(w.root);
    expect(await caller().requestedMove({ proposalId: id })).toMatchObject({
      asAsked: false,
    });

    // An edit of what they read keeps the move as it was asked.
    await mergeProposalRevision({
      proposalId: id,
      actorId: U,
      actingAgentUserId: AGENT,
      patch: {
        kind: "envelope",
        fields: {
          data: (mine.request as { data: Record<string, unknown> }).data,
        },
      },
    } as never);
    const { data } = (await rowOf(id)).data as {
      data: Record<string, unknown>;
    };
    expect(data.move).toEqual(h.filed.at(-1)!.data.move);
    expect(data.movesTo).toBeUndefined();
  });

  it("moved, but the request could not be closed: the next try only closes it", async () => {
    const w = await whole();
    await move(w.root, caller(U, true));
    const id = await stored();
    await client.exec(`
      create function refuse_close() returns trigger language plpgsql as
        $$ begin raise exception 'close failed'; end $$;
      create trigger refuse_close before update on proposals
        for each row when (new.status is distinct from old.status) execute function refuse_close();`);
    try {
      await expect(approve(U, id)).rejects.toThrow();
    } finally {
      await client.exec(
        `drop trigger refuse_close on proposals; drop function refuse_close();`
      );
    }
    expect(await projectOf("project_tracks", w.root)).toBe(TO);
    expect((await rowOf(id)).status).toBe("pending");
    const before = await state();
    await approve(U, id);
    expect((await rowOf(id)).status).toBe("approved");
    expect(await state()).toBe(before);
  });

  it("approved after something changed: nothing moves", async () => {
    const w = await whole();
    await move(w.root, caller(U, true));
    await session(w.root);
    await expect(approve()).rejects.toThrow(GOAL_MOVE_CHANGED_ERROR);
    expect(await projectOf("project_tracks", w.root)).toBe(FROM);
  });
});

describe("the undo", () => {
  it("puts everything back as it was, with the links it cut", async () => {
    const w = await whole();
    const before = await state();
    await move(w.root);
    expect(await state()).not.toBe(before);
    expect(await caller().undoMovePreview({ id: w.root })).toMatchObject({
      to: { id: FROM, name: "Synap" },
      goals: 2,
      sessions: 3,
      newWork: { goals: 0, sessions: 0 },
      refusals: [],
      pausedWorkers: 0,
    });
    await undo(w.root);
    expect(await state()).toBe(before);
    // Once.
    await expect(caller().undoMovePreview({ id: w.root })).rejects.toThrow(
      GOAL_MOVE_NOTHING_TO_UNDO_ERROR
    );
  });

  it("work started since goes back too, and is said first", async () => {
    const w = await whole();
    await move(w.root);
    const fresh = await session(w.root, { projectId: TO });
    const newGoal = await goal("Started since", TO);
    await link(["track", newGoal], "serves", ["track", w.root]);
    expect(await caller().undoMovePreview({ id: w.root })).toMatchObject({
      newWork: { goals: 1, sessions: 1 },
      refusals: [],
    });
    await undo(w.root);
    expect(await projectOf("focus_sessions", fresh)).toBe(FROM);
    expect(await projectOf("project_tracks", newGoal)).toBe(FROM);
  });

  it("refused when something it touched was moved or removed since, naming only what the person may see", async () => {
    const w = await whole();
    await move(w.root);
    const OTHER = await project("Other", OLD_SPACE);
    for (const id of [w.mine, w.theirs]) {
      await q(
        `update focus_sessions set project_id = $1, track_id = null, title = $2 where id = $3`,
        [OTHER, id === w.mine ? "Mine" : "Theirs", id]
      );
    }
    await q(`delete from focus_sessions where id = $1`, [w.sub]);
    await q(`delete from project_tracks where id = $1`, [w.parent]);
    const { refusals } = await caller().undoMovePreview({ id: w.root });
    expect(refusals).toEqual([
      'The job "Mine" was moved since.',
      "1 job you cannot open was moved since.",
      "1 job was removed since.",
      "1 goal it served was moved or removed since.",
    ]);
    const before = await state();
    await expect(undo(w.root)).rejects.toThrow("cannot be undone");
    expect(await state()).toBe(before);
  });

  it("a session filed in another goal since stays there, with its sub-session, and is said", async () => {
    const w = await whole();
    await move(w.root);
    const other = await goal("Their other goal", TO);
    for (const id of [w.mine, w.theirs]) {
      await q(
        `update focus_sessions set track_id = $1, title = $2 where id = $3`,
        [other, id === w.mine ? "Mine" : "Theirs", id]
      );
    }
    const seen = await caller().undoMovePreview({ id: w.root });
    expect(seen).toMatchObject({
      sessions: 0,
      refusals: [],
      staying: { total: 3, notVisible: 1 },
    });
    expect(seen.staying.named.map((s) => s.name).sort()).toEqual([
      "Mine",
      "Sub",
    ]);
    expect(await undo(w.root)).toMatchObject({ sessions: 0, stayed: 3 });
    expect(await projectOf("project_tracks", w.root)).toBe(FROM);
    for (const id of [w.mine, w.theirs, w.sub])
      expect(await projectOf("focus_sessions", id)).toBe(TO);
  });

  it("says who loses sight of it and which newer links it cuts, and refuses to shut a seat out", async () => {
    const w = await whole();
    await move(w.root);
    const newer = await goal("Newer parent", TO);
    await link(["track", w.root], "serves", ["track", newer]);
    const seen = await caller().undoMovePreview({ id: w.root });
    expect(seen).toMatchObject({
      people: { lose: 1, gain: 1 },
      cut: { parentGoals: [{ id: newer }], spaces: { total: 0 } },
      refusals: [],
    });
    await q(
      `insert into track_participants (track_id, principal_kind, principal_id, role) values ($1,'person',$2,'member')`,
      [w.root, NEW_ONLY]
    );
    const { refusals } = await caller().undoMovePreview({ id: w.root });
    expect(refusals).toEqual([
      '1 person with a seat on the goal cannot see "Synap".',
    ]);
  });

  it("a sub-goal moved out and back does not stand in its way", async () => {
    const w = await whole();
    const before = await state();
    await move(w.root);
    const OTHER = await project("Aside", OLD_SPACE);
    await move(w.child, caller(), OTHER);
    expect(
      (await caller().undoMovePreview({ id: w.root })).refusals
    ).not.toEqual([]);
    await undo(w.child);
    expect((await caller().undoMovePreview({ id: w.root })).refusals).toEqual(
      []
    );
    await undo(w.root);
    await q(`delete from projects where id = $1`, [OTHER]);
    expect(await state()).toBe(before);
  });

  it("another main goal named since stands", async () => {
    const w = await whole();
    await move(w.root);
    await q(`update projects set main_goal_id = $1 where id = $2`, [
      w.parent,
      FROM,
    ]);
    await undo(w.root);
    expect(
      await q(`select main_goal_id from projects where id = $1`, [FROM])
    ).toEqual([{ main_goal_id: w.parent }]);
  });

  it("only a person takes it back", async () => {
    const w = await whole();
    await move(w.root);
    await expect(
      caller(U, true).undoMovePreview({ id: w.root })
    ).rejects.toThrow(GOAL_MOVE_UNDO_PERSON_ERROR);
  });
});

describe("the workers", () => {
  const keyOf = async (ruleId: string) =>
    (
      await q<{ key: string; scope: string }>(
        `select metadata->'rule'->'seed'->>'key' as key, metadata->'rule'->'scope'->>'projectId' as scope from skills where id = $1`,
        [ruleId]
      )
    )[0]!;

  it("are rebuilt for the new project, then run again", async () => {
    const root = await goal("Runs");
    const w = await worker(root);
    expect(await move(root)).toMatchObject({ pausedWorkers: [] });
    const { key, scope } = await keyOf(w.ruleId);
    expect(key).toContain(`@project:${TO}@track:${root}`);
    expect(scope).toBe(TO);
    expect(h.rebuilds).toEqual([w.playbookId]);
    expect(await automationStatus(w.automationId)).toBe("active");
  });

  it("one that cannot be rebuilt: the move stands, it is paused and named, and can be tried again", async () => {
    const root = await goal("Stuck");
    const w = await worker(root);
    h.outcome = "failed";
    const moved = await move(root);
    expect(moved).toMatchObject({
      status: "moved",
      pausedWorkers: [{ name: "Weekly" }],
    });
    expect(await projectOf("project_tracks", root)).toBe(TO);
    expect(await automationStatus(w.automationId)).toBe("paused");
    expect(await caller().undoMovePreview({ id: root })).toMatchObject({
      pausedWorkers: 1,
    });
    expect((await caller().moveState({ id: root })).pausedWorkers).toEqual([
      "Weekly",
    ]);

    expect(await caller().rebuildWorkers({ id: root })).toMatchObject({
      pausedWorkers: [{ name: "Weekly" }],
    });
    h.outcome = "updated";
    expect(await caller().rebuildWorkers({ id: root })).toEqual({
      pausedWorkers: [],
    });
    expect(await automationStatus(w.automationId)).toBe("active");
    h.rebuilds.length = 0;
    await caller().rebuildWorkers({ id: root });
    expect(h.rebuilds).toEqual([]);
  });

  it("one still paused is not forgotten by a second move or an undo", async () => {
    const root = await goal("Stuck twice");
    const child = await goal("Its sub-goal");
    await link(["track", child], "serves", ["track", root]);
    const [a, b] = [await worker(root), await worker(child)];
    h.outcome = "failed";
    await move(root);
    await move(child, caller(), await project("Third", OLD_SPACE));
    await expect(undo(root)).rejects.toThrow("cannot be undone");
    await undo(child);
    expect(await undo(root)).toMatchObject({
      pausedWorkers: [{ name: "Weekly" }, { name: "Weekly" }],
    });
    for (const w of [a, b])
      expect(await automationStatus(w.automationId)).toBe("paused");
    h.outcome = "updated";
    expect(await caller().rebuildWorkers({ id: root })).toEqual({
      pausedWorkers: [],
    });
    for (const w of [a, b])
      expect(await automationStatus(w.automationId)).toBe("active");
  });

  it("the real rebuild: it runs in the new project, and in the old one again after the undo", async () => {
    h.real = true;
    const root = await goal("For real");
    const playbookId = randomUUID();
    await q(
      `insert into playbooks (id, name, status, workspace_id, subject_profile, created_by, goal_template, stages, params) values ($1,'Weekly look','active',$2,$3::jsonb,$4,'Look at the week','[]'::jsonb,'[]'::jsonb)`,
      [
        playbookId,
        OLD_SPACE,
        JSON.stringify({
          activators: [{ on: "schedule", cron: "0 9 * * 1", mode: "run" }],
        }),
        U,
      ]
    );
    const enabled = await enableWorker({
      userId: U,
      playbookId,
      activatorKey: "schedule:0 9 * * 1",
      trackId: root,
    });
    expect(enabled, JSON.stringify(enabled)).toMatchObject({
      status: "enabled",
    });
    const runs = async () => {
      const rows = await q<{ status: string; body: string }>(
        `select a.status, a::text as body from automations a join links l on l.to_id = a.id::text
          where l.link_type = 'activates' and l.state = 'active' and l.from_id = $1`,
        [(enabled as { ruleId: string }).ruleId]
      );
      expect(rows).toHaveLength(1);
      return {
        status: rows[0]!.status,
        in: [FROM, TO].filter((id) => rows[0]!.body.includes(id)),
      };
    };
    expect(await runs()).toEqual({ status: "active", in: [FROM] });
    expect(await move(root)).toMatchObject({ pausedWorkers: [] });
    expect(await runs()).toEqual({ status: "active", in: [TO] });
    expect(await undo(root)).toMatchObject({ pausedWorkers: [] });
    expect(await runs()).toEqual({ status: "active", in: [FROM] });
  });
});
