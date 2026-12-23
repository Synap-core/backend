/**
 * WHAT MOVING A GOAL WOULD CHANGE (design 9aca6c10), through the REAL tRPC
 * door on PGlite, with the REAL visibility rules.
 *
 * Rows rule out:
 *   - a count that misses a sub-goal, a closed session or another person's;
 *   - a cut told as kept, or kept told as cut;
 *   - a name the reader cannot see: only its number is told;
 *   - a preview for someone who cannot edit both projects, or that says
 *     whether a project out of sight exists;
 *   - a preview that writes.
 *   - a request or a worker out of sight told as seen, or left out silently;
 *   - a space named to a key that does not reach it;
 *   - a goal too big to count.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => h.db,
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { tracksRouter } from "../../../routers/tracks.js";
import {
  workerEnablementKey,
  workerSeedTemplate,
} from "../../playbooks/playbook-activators.js";
import { RULE_CATEGORY } from "../../rules/index.js";
import {
  GOAL_MOVE_BLOCKS_LEFT_OUT,
  GOAL_MOVE_PROJECT_NOT_FOUND_ERROR,
  GOAL_MOVE_SAME_PROJECT_ERROR,
  GOAL_MOVE_VIEW_ONLY_ERROR,
} from "../goal-move.js";

/** Edits both spaces. */
const U = randomUUID();
/** Sees both, edits the old one only. */
const V = randomUUID();
/** Views the old space, edits the new one. */
const W = randomUUID();
/** U's agent, and V's. */
const MY_AGENT = randomUUID();
const THEIR_AGENT = randomUUID();
/** In the old space only. */
const OLD_ONLY = randomUUID();
/** In the new space only. */
const NEW_ONLY = randomUUID();
const OLD_SPACE = randomUUID();
const NEW_SPACE = randomUUID();
/** Used by both projects, by the old one only, and that one out of U's sight. */
const SHARED_SPACE = randomUUID();
const CUT_SPACE = randomUUID();
const HIDDEN_SPACE = randomUUID();
/** Advanced by a goal, no longer used by the old project. */
const DROPPED_SPACE = randomUUID();
const FROM = randomUUID();
const TO = randomUUID();
const HIDDEN_PROJECT = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

const preview = (id: string, toProjectId = TO, userId = U) =>
  tracksRouter
    .createCaller({ authenticated: true, userId } as never)
    .movePreview({ id, toProjectId });

async function goal(
  name: string,
  opts: { projectId?: string; status?: string; criteria?: unknown[] } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status, criteria) values ($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      id,
      opts.projectId ?? FROM,
      U,
      name,
      opts.status ?? "active",
      JSON.stringify(opts.criteria ?? []),
    ]
  );
  return id;
}

const link = (
  [fromType, fromId]: [string, string],
  linkType: string,
  [toType, toId]: [string, string]
) =>
  q(
    `insert into links (id, from_type, from_id, link_type, to_type, to_id, state) values ($1,$2,$3,$4,$5,$6,'active')`,
    [randomUUID(), fromType, fromId, linkType, toType, toId]
  );

async function session(
  trackId: string,
  status = "closed",
  userId = U
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, project_id, track_id, status, goal) values ($1,$2,$3,$4,$5,'g')`,
    [id, userId, FROM, trackId, status]
  );
  return id;
}

const seat = (trackId: string, principalId: string, role: string) =>
  q(
    `insert into track_participants (id, track_id, principal_kind, principal_id, role, decided_by) values ($1,$2,'person',$3,$4,$5)`,
    [randomUUID(), trackId, principalId, role, U]
  );

/** A worker of a playbook of `space`, enabled on the goal. */
async function worker(trackId: string, space: string) {
  const playbookId = randomUUID();
  await q(
    `insert into playbooks (id, name, status, workspace_id, subject_profile, created_by) values ($1,'Weekly','active',$2,'{}'::jsonb,$3)`,
    [playbookId, space, OLD_ONLY]
  );
  const seed = {
    template: workerSeedTemplate(playbookId),
    key: workerEnablementKey({
      activatorKey: "schedule:0 9 * * 1",
      projectId: FROM,
      trackId,
    }),
    hash: "h",
  };
  await q(
    `insert into skills (id, user_id, workspace_id, name, category, metadata) values ($1,$2,$3,'Weekly',$4,$5::jsonb)`,
    [
      randomUUID(),
      OLD_ONLY,
      space,
      RULE_CATEGORY,
      JSON.stringify({ rule: { intent: "Weekly", seed } }),
    ]
  );
}

/** A request, waiting unless said otherwise, filed for `asker`. */
const request = (
  targetType: string,
  targetId: string,
  opts: {
    status?: string;
    sessionId?: string;
    data?: Record<string, unknown>;
    asker?: string;
  } = {}
) =>
  q(
    `insert into proposals (id, target_type, target_id, proposal_type, status, session_id, data, created_by) values ($1,$2,$3,'x',$4,$5,$6::jsonb,$7)`,
    [
      randomUUID(),
      targetType,
      targetId,
      opts.status ?? "pending",
      opts.sessionId ?? null,
      JSON.stringify({ sourceId: opts.asker ?? U, data: opts.data ?? {} }),
      opts.asker ?? U,
    ]
  );

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  h.db = drizzle(client, { schema });
  for (const id of [U, V, W, OLD_ONLY, NEW_ONLY]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'n','human')`,
      [id, `${id}@example.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  for (const [id, person] of [
    [MY_AGENT, U],
    [THEIR_AGENT, V],
  ]) {
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,'a','agent',$3)`,
      [id, `${id}@example.test`, person]
    );
  }
  const spaces: Array<[string, string, Array<[string, string]>]> = [
    [
      OLD_SPACE,
      "Old space",
      [
        [U, "admin"],
        [W, "viewer"],
        [V, "admin"],
        [OLD_ONLY, "admin"],
      ],
    ],
    [
      NEW_SPACE,
      "New space",
      [
        [U, "admin"],
        [W, "admin"],
        [V, "viewer"],
        [NEW_ONLY, "admin"],
      ],
    ],
    [SHARED_SPACE, "Shared", [[U, "admin"]]],
    [DROPPED_SPACE, "Dropped", [[U, "admin"]]],
    [CUT_SPACE, "Cut", [[U, "admin"]]],
    [HIDDEN_SPACE, "Hidden", [[OLD_ONLY, "admin"]]],
  ];
  for (const [id, name, members] of spaces) {
    await q(
      `insert into workspaces (id, name, owner_id, workspace_type) values ($1,$2,$3,'team')`,
      [id, name, randomUUID()]
    );
    for (const [userId, role] of members) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), id, userId, role]
      );
    }
  }
  for (const [id, workspaceId, name, owner] of [
    [FROM, OLD_SPACE, "Old", U],
    [TO, NEW_SPACE, "New", U],
    [HIDDEN_PROJECT, null, "Secret", V],
  ]) {
    await q(
      `insert into projects (id, user_id, workspace_id, name, slug, status) values ($1,$2,$3,$4,$5,'active')`,
      [id, owner, workspaceId, name, id]
    );
  }
  for (const id of [SHARED_SPACE, CUT_SPACE, HIDDEN_SPACE]) {
    await link(["project", FROM], "uses", ["workspace", id]);
  }
  await link(["project", TO], "uses", ["workspace", SHARED_SPACE]);
});

describe("what a move would change", () => {
  it("counts the goal and its sub-goals at every depth, and writes nothing", async () => {
    const parent = await goal("Parent");
    const root = await goal("Whiteboard", {
      criteria: [
        {
          key: "ten",
          statement: "Ten notes",
          check: {
            kind: "capability",
            capability: "measure.check",
            params: { op: "count", params: { filter: { projectId: FROM } } },
          },
        },
        {
          key: "other",
          statement: "Counts nowhere near",
          check: {
            kind: "capability",
            capability: "measure.check",
            params: { op: "count", params: {} },
          },
        },
      ],
    });
    const child = await goal("Child", { status: "completed" });
    const leaf = await goal("Leaf");
    const aside = await goal("Aside");
    await link(["track", root], "serves", ["track", parent]);
    await link(["track", child], "serves", ["track", root]);
    await link(["track", leaf], "serves", ["track", child]);
    for (const id of [SHARED_SPACE, CUT_SPACE, HIDDEN_SPACE, DROPPED_SPACE]) {
      await link(["track", leaf], "advances", ["workspace", id]);
    }
    await link(["track", root], "attaches", ["view", randomUUID()]);
    await q(`update projects set main_goal_id = $1 where id = $2`, [
      root,
      FROM,
    ]);
    const mine = await session(root);
    await session(child, "active");
    await session(leaf, "closed", V);
    const theirs = await session(leaf, "paused", OLD_ONLY);
    await session(leaf, "closed", MY_AGENT);
    await session(leaf, "closed", THEIR_AGENT);
    await session(aside, "active");

    // What the sessions made, by its link alone, by its artifact alone, by
    // both; one filed nowhere, one the reader cannot open.
    const record = async (
      by: string,
      how: { link?: boolean; artifact?: boolean },
      opts: { filed?: boolean; workspaceId?: string; owner?: string } = {}
    ) => {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'note','Made')`,
        [id, opts.owner ?? U, opts.workspaceId ?? OLD_SPACE]
      );
      if (how.link) await link(["session", by], "produced", ["entity", id]);
      if (how.artifact) {
        await q(
          `insert into artifacts (id, user_id, kind, ref_id, session_id) values ($1,$2,'entity',$3,$4)`,
          [randomUUID(), U, id, by]
        );
      }
      if (opts.filed !== false) {
        await q(
          `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
          [randomUUID(), U, id, FROM]
        );
      }
      return id;
    };
    await record(mine, { link: true });
    await record(mine, { artifact: true });
    await record(mine, { link: true, artifact: true });
    await record(mine, { link: true }, { filed: false });
    // Made by mistake and released since, and a probe's row: neither counts.
    const released = await record(mine, { link: true });
    await q(
      `update links set state = 'released' where to_id = $1 and link_type = 'produced'`,
      [released]
    );
    const probe = await record(mine, { link: true });
    await q(
      `update entities set system_data = '{"probe":true}'::jsonb where id = $1`,
      [probe]
    );
    const unseen = await record(
      theirs,
      { link: true },
      { workspaceId: HIDDEN_SPACE, owner: OLD_ONLY }
    );
    await request("track", leaf);
    await request("entity", randomUUID(), { sessionId: mine });
    await request("focus_session", randomUUID(), { data: { trackId: child } });
    await request("track", root, { status: "approved" });
    await request("track", aside);
    await worker(child, OLD_SPACE);
    await worker(aside, OLD_SPACE);

    const everything = async () =>
      JSON.stringify(
        await Promise.all(
          [
            "project_tracks",
            "focus_sessions",
            "links",
            "projects",
            "proposals",
            "events",
            "event_outbox",
          ].map((t) => q(`select * from ${t} order by id`))
        )
      );
    const before = await everything();
    const seen = await preview(root);
    expect(await everything()).toBe(before);

    expect(seen).toMatchObject({
      goal: { id: root, name: "Whiteboard" },
      from: { id: FROM, name: "Old" },
      to: { id: TO, name: "New" },
      sessions: {
        total: 6,
        open: 2,
        // V's, OLD_ONLY's and both agents': a list never shows an agent's.
        notVisible: 4,
        others: 3,
        ownersWithoutAccess: 1,
      },
      subSessions: { total: 0, open: 0, notVisible: 0 },
      cut: { parentGoals: [{ id: parent, name: "Parent" }], mainGoal: true },
      checksOnOldProject: [
        { goalId: root, key: "ten", statement: "Ten notes" },
      ],
      workers: { total: 1, notVisible: 0 },
      pendingRequests: { total: 3, notVisible: 0 },
      recordsFiled: { total: 4, notVisible: 1 },
      homeSurfaces: 1,
      people: { lose: 1, gain: 1 },
      // One of those sessions is of someone who cannot see the new project.
      blockers: [{ kind: "session_owners_without_access", people: 1 }],
      leftOut: [GOAL_MOVE_BLOCKS_LEFT_OUT],
    });
    expect(seen.subGoals.map((g) => g.id).sort()).toEqual([child, leaf].sort());
    // Two spaces are cut; the one out of sight is a number, never a name.
    expect(seen.cut.spaces).toEqual({
      total: 2,
      named: [{ id: CUT_SPACE, name: "Cut" }],
    });
    for (const secret of [
      HIDDEN_SPACE,
      "Hidden",
      OLD_ONLY,
      V,
      NEW_ONLY,
      theirs,
      unseen,
    ]) {
      expect(JSON.stringify(seen)).not.toContain(secret);
    }
  });

  it("a goal with nothing around it cuts nothing", async () => {
    expect(await preview(await goal("Alone"))).toMatchObject({
      subGoals: [],
      sessions: {
        total: 0,
        open: 0,
        notVisible: 0,
        others: 0,
        ownersWithoutAccess: 0,
      },
      cut: {
        parentGoals: [],
        spaces: { total: 0, named: [] },
        mainGoal: false,
      },
      pendingRequests: { total: 0, notVisible: 0 },
      workers: { total: 0, notVisible: 0 },
      recordsFiled: { total: 0, notVisible: 0 },
      blockers: [],
    });
  });
});

describe("sub-sessions and internal rows", () => {
  it("sub-sessions filed in no goal are their own line; one placed elsewhere stays", async () => {
    const root = await goal("Subs");
    const parent = await session(root);
    const sub = async (of: string, trackId: string | null, userId = U) => {
      const id = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, project_id, track_id, status, goal) values ($1,$2,$3,$4,'active','g')`,
        [id, userId, FROM, trackId]
      );
      await link(["session", id], "spawned_from", ["session", of]);
      return id;
    };
    const first = await sub(parent, null);
    await sub(first, null, V);
    await sub(parent, await goal("Elsewhere"));
    const seen = await preview(root);
    expect(seen.sessions.total).toBe(1);
    expect(seen.subSessions).toEqual({ total: 2, open: 2, notVisible: 1 });
  });

  it("a probe's session is not counted, nor its request", async () => {
    const root = await goal("Probe");
    const internal = await session(root);
    await q(
      `update focus_sessions set metadata = '{"probe":true}'::jsonb where id = $1`,
      [internal]
    );
    await request("entity", randomUUID(), { sessionId: internal });
    const seen = await preview(root);
    expect(seen.sessions.total).toBe(0);
    expect(seen.pendingRequests.total).toBe(0);
  });

  it("a key bound to one space opens the workers and requests of that space only", async () => {
    const root = await goal("Bound");
    await worker(root, OLD_SPACE);
    await worker(root, CUT_SPACE);
    for (const space of [OLD_SPACE, CUT_SPACE]) {
      await request("track", root);
      await q(
        `update proposals set workspace_id = $1 where target_id = $2 and workspace_id is null`,
        [space, root]
      );
    }
    const counts = async (keyWorkspaceId?: string) => {
      const seen = await tracksRouter
        .createCaller({
          authenticated: true,
          userId: U,
          keyWorkspaceId,
        } as never)
        .movePreview({ id: root, toProjectId: TO });
      return [seen.workers.notVisible, seen.pendingRequests.notVisible];
    };
    expect(await counts()).toEqual([0, 0]);
    expect(await counts(OLD_SPACE)).toEqual([1, 1]);
  });
});

describe("what this reader cannot open", () => {
  it("waiting requests: in the total, and told in words", async () => {
    const root = await goal("Requests");
    await request("track", root);
    await request("track", root, { asker: OLD_ONLY });
    await request("entity", randomUUID(), {
      sessionId: await session(root, "closed", OLD_ONLY),
      asker: OLD_ONLY,
    });
    const seen = await preview(root);
    expect(seen.pendingRequests).toEqual({ total: 3, notVisible: 2 });
    expect(seen.leftOut).toEqual([
      GOAL_MOVE_BLOCKS_LEFT_OUT,
      "2 waiting requests move with the goal and you cannot open them.",
    ]);
  });

  it("workers: in the total, and told in words", async () => {
    const root = await goal("Workers");
    await worker(root, OLD_SPACE);
    await worker(root, HIDDEN_SPACE);
    await worker(await goal("Another"), HIDDEN_SPACE);
    const seen = await preview(root);
    expect(seen.workers).toEqual({ total: 2, notVisible: 1 });
    expect(seen.leftOut).toEqual([
      GOAL_MOVE_BLOCKS_LEFT_OUT,
      "1 worker moves with the goal and you cannot open it.",
    ]);
  });

  it("a space the key does not reach: counted, never named", async () => {
    const root = await goal("Key");
    await link(["track", root], "advances", ["workspace", CUT_SPACE]);
    // A goal has no space of its own: a key limited to spaces reads it only
    // when it also names the goal's project, as its own scope.
    const limitedTo = (workspaceIds: string[]) =>
      runWithGrant(
        {
          scopes: [
            { permissions: ["*"], workspaceIds },
            { permissions: ["*"], projectIds: [FROM, TO] },
          ],
          clientId: null,
        },
        () => preview(root)
      );
    const named = [{ id: CUT_SPACE, name: "Cut" }];
    expect(
      (await limitedTo([OLD_SPACE, NEW_SPACE, CUT_SPACE])).cut.spaces
    ).toEqual({ total: 1, named });
    expect((await limitedTo([OLD_SPACE, NEW_SPACE])).cut.spaces).toEqual({
      total: 1,
      named: [],
    });
    // A key bound to one space, with no grant.
    const bound = tracksRouter.createCaller({
      authenticated: true,
      userId: U,
      keyWorkspaceId: OLD_SPACE,
    } as never);
    expect(
      (await bound.movePreview({ id: root, toProjectId: TO })).cut.spaces
    ).toEqual({ total: 1, named: [] });
  });
});

describe("a big goal", () => {
  it("counts more records than one query can name", async () => {
    const MANY = 66_000;
    const root = await goal("Big");
    const by = await session(root);
    await q(
      `insert into entities (id, user_id, workspace_id, type, title) select gen_random_uuid(), $1, $2, 'note', 'bulk' from generate_series(1, ${MANY})`,
      [U, OLD_SPACE]
    );
    await q(
      `insert into links (id, from_type, from_id, link_type, to_type, to_id, state) select gen_random_uuid(), 'session', $1, 'produced', 'entity', id::text, 'active' from entities where title = 'bulk'`,
      [by]
    );
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) select gen_random_uuid(), $1, id, $2, 'belongs_to_project' from entities where title = 'bulk'`,
      [U, FROM]
    );
    expect((await preview(root)).recordsFiled).toEqual({
      total: MANY,
      notVisible: 0,
    });
  });
});

describe("what stands in the way", () => {
  it("a live goal of the new project with the same name, a sub-goal's included; an ended one frees it", async () => {
    const root = await goal("Site");
    const child = await goal("  landing PAGE ");
    await link(["track", child], "serves", ["track", root]);
    const twin = await goal("Landing page", { projectId: TO });
    expect((await preview(root)).blockers).toEqual([
      { kind: "name_taken", goal: { id: child, name: "  landing PAGE " } },
    ]);
    await q(`update project_tracks set status = 'completed' where id = $1`, [
      twin,
    ]);
    expect((await preview(root)).blockers).toEqual([]);
  });

  it("people with a seat who cannot see the new project: how many, not who", async () => {
    const root = await goal("Seats");
    await seat(root, U, "owner");
    await seat(root, V, "judge");
    expect((await preview(root)).blockers).toEqual([]);
    await seat(root, OLD_ONLY, "delegate");
    const seen = await preview(root);
    expect(seen.blockers).toEqual([
      { kind: "seats_without_access", people: 1 },
    ]);
    expect(JSON.stringify(seen)).not.toContain(OLD_ONLY);
  });
});

describe("who may ask", () => {
  it("only who edits both projects", async () => {
    const root = await goal("Mine");
    await expect(preview(root, TO, V)).rejects.toThrow(
      GOAL_MOVE_VIEW_ONLY_ERROR
    );
    // Edits the new project, only views the old one.
    await expect(preview(root, TO, W)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(preview(root)).resolves.toBeDefined();
    // Edits the new project, cannot see the goal.
    await expect(preview(root, TO, NEW_ONLY)).rejects.toThrow("Goal not found");
  });

  it("a project out of sight gets the words of one that does not exist", async () => {
    const root = await goal("Nowhere");
    for (const id of [HIDDEN_PROJECT, randomUUID()]) {
      await expect(preview(root, id)).rejects.toThrow(
        GOAL_MOVE_PROJECT_NOT_FOUND_ERROR
      );
    }
  });

  it("the project it is already in is refused", async () => {
    await expect(preview(await goal("Here"), FROM)).rejects.toThrow(
      GOAL_MOVE_SAME_PROJECT_ERROR
    );
  });
});
