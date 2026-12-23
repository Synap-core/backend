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
 * Stubbed: the gate (what is not forced to review is granted) and the worker
 * rebuild (`applyPlaybookActivators`, its suites prove it): what is asserted
 * is what it is given and what is done with its answer. So is the count of a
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
  rebuilds: [] as string[],
  outcome: "updated" as string,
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
vi.mock("../../playbooks/playbook-activators.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyPlaybookActivators: async (p: { playbookId: string }) => {
    h.rebuilds.push(p.playbookId);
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
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (fact) =>
      h.owed.push(fact as unknown as Record<string, unknown>)
    ),
    emitSideEffects: async () => undefined,
    dispatchOwed: async () => 0,
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { registerTrackExecutors } from "../../../routers/proposals/executors/track.js";
import { tracksRouter } from "../../../routers/tracks.js";
import {
  workerEnablementKey,
  workerSeedTemplate,
} from "../../playbooks/playbook-activators.js";
import { RULE_CATEGORY } from "../../rules/index.js";
import {
  GOAL_MOVE_CHANGED_ERROR,
  GOAL_MOVE_NOTHING_TO_UNDO_ERROR,
  GOAL_MOVE_UNDO_PERSON_ERROR,
} from "../goal-move-apply.js";

const U = randomUUID();
/** Edits the old space only, and sees the new one. */
const V = randomUUID();
const AGENT = randomUUID();
const OLD_SPACE = randomUUID();
const NEW_SPACE = randomUUID();
/** Used by the old project only. */
const CUT_SPACE = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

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
  opts: { projectId?: string; title?: string; userId?: string } = {}
): Promise<string> {
  const id = randomUUID();
  const room = randomUUID();
  const projectId = opts.projectId ?? FROM;
  const userId = opts.userId ?? U;
  await q(`insert into channels (id, user_id, project_id) values ($1,$2,$3)`, [
    room,
    userId,
    projectId,
  ]);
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

const move = async (id: string, as = caller()) => {
  const { fingerprint } = await as.movePreview({ id, toProjectId: TO });
  return as.move({ id, toProjectId: TO, fingerprint });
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
      JSON.stringify({ data: { trackId: root, projectId: FROM } }),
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
    `create unique index uniq_project_tracks_live_name on project_tracks (project_id, lower(btrim(name))) where status in ('proposed','agreed','ready','active','paused');`
  );
  h.db = drizzle(client, { schema });
  for (const id of [U, V]) {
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
  h.rebuilds.length = 0;
  h.outcome = "updated";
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
    ).toEqual({ status: "moved", goals: 2, sessions: 3, pausedWorkers: [] });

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
    // One fact, which does not name the project it left.
    const facts = h.owed.filter((f) => f.subjectType === "track");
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
  const approve = async (as = U) => {
    const { data } = h.filed.at(-1)!;
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by) values ($1,$2,'track',$3,'update','pending',$4::jsonb,$5)`,
      [proposalId, OLD_SPACE, data.id, JSON.stringify({ data }), AGENT]
    );
    return proposalExecRegistry.resolveExact("track/update")!.execute({
      proposal: {
        id: proposalId,
        workspaceId: OLD_SPACE,
        targetId: data.id,
        agentUserId: AGENT,
        data: JSON.parse(JSON.stringify({ data })),
      },
      userId: as,
      input: { proposalId },
      deps: {
        db: h.db,
        reportProposalOutcome: () => {},
        emitProposalReviewed: () => {},
      },
    } as never);
  };

  it("is a request that says what would move, and moves once approved", async () => {
    const w = await whole();
    const before = await state();
    expect(await move(w.root, caller(U, true))).toMatchObject({
      status: "proposed",
    });
    expect(await state()).toBe(before);
    expect(h.filed.at(-1)!.data.move).toMatchObject({
      toProjectId: TO,
      says: "Moves this goal to another project, with 2 sessions, 1 sub-session, 1 sub-goal. 1 record stays where it is. 2 links cut.",
    });
    // An approver who cannot edit the new project moves nothing.
    await expect(approve(V)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await projectOf("project_tracks", w.root)).toBe(FROM);
    await approve();
    expect(await projectOf("project_tracks", w.root)).toBe(TO);
    expect(await projectOf("focus_sessions", w.sub)).toBe(TO);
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
      'The session "Mine" was moved since.',
      "1 session you cannot open was moved since.",
      "1 session was removed since.",
      "1 goal it served was moved or removed since.",
    ]);
    const before = await state();
    await expect(undo(w.root)).rejects.toThrow("cannot be undone");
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
});
