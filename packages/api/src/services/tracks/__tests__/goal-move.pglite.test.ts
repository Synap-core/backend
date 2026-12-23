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
 *
 * Stubbed: the worker list (its own suites prove it); what is asserted is the
 * goals it is asked about.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  workersAskedFor: [] as string[][],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => h.db,
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../playbooks/workers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listEnabledWorkers: async (input: { trackIds: string[] }) => {
    h.workersAskedFor.push(input.trackIds);
    return [{ ruleId: "worker" }];
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { tracksRouter } from "../../../routers/tracks.js";
import {
  GOAL_MOVE_PROJECT_NOT_FOUND_ERROR,
  GOAL_MOVE_SAME_PROJECT_ERROR,
  GOAL_MOVE_VIEW_ONLY_ERROR,
} from "../goal-move.js";

/** Edits both spaces. */
const U = randomUUID();
/** Sees both, edits the old one only. */
const V = randomUUID();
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

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  h.db = drizzle(client, { schema });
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
  const spaces: Array<[string, string, Array<[string, string]>]> = [
    [
      OLD_SPACE,
      "Old space",
      [
        [U, "admin"],
        [V, "admin"],
        [OLD_ONLY, "admin"],
      ],
    ],
    [
      NEW_SPACE,
      "New space",
      [
        [U, "admin"],
        [V, "viewer"],
        [NEW_ONLY, "admin"],
      ],
    ],
    [SHARED_SPACE, "Shared", [[U, "admin"]]],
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
    for (const id of [SHARED_SPACE, CUT_SPACE, HIDDEN_SPACE]) {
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
    await session(leaf, "paused", OLD_ONLY);
    await session(aside, "active");

    const [filed, elsewhere] = [randomUUID(), randomUUID()];
    for (const ref of [filed, elsewhere]) {
      await q(
        `insert into artifacts (id, user_id, kind, ref_id, session_id) values ($1,$2,'entity',$3,$4)`,
        [randomUUID(), U, ref, mine]
      );
    }
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,'belongs_to_project')`,
      [randomUUID(), U, filed, FROM]
    );
    const request = (
      status: string,
      targetType: string,
      targetId: string,
      sessionId: string | null,
      data: unknown = {}
    ) =>
      q(
        `insert into proposals (id, target_type, target_id, proposal_type, status, session_id, data, created_by) values ($1,$2,$3,'x',$4,$5,$6::jsonb,$7)`,
        [
          randomUUID(),
          targetType,
          targetId,
          status,
          sessionId,
          JSON.stringify(data),
          U,
        ]
      );
    await request("pending", "track", leaf, null);
    await request("pending", "entity", randomUUID(), mine);
    await request("pending", "focus_session", randomUUID(), null, {
      data: { trackId: child },
    });
    await request("approved", "track", root, null);
    await request("pending", "track", aside, null);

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
      sessions: { total: 4, open: 2, others: 2, ownersWithoutAccess: 1 },
      cut: { parentGoals: [{ id: parent, name: "Parent" }], mainGoal: true },
      checksOnOldProject: [
        { goalId: root, key: "ten", statement: "Ten notes" },
      ],
      workers: 1,
      pendingRequests: 3,
      recordsFiled: 1,
      homeSurfaces: 1,
      people: { lose: 1, gain: 1 },
      blockers: [],
    });
    expect(seen.subGoals.map((g) => g.id).sort()).toEqual([child, leaf].sort());
    expect([...h.workersAskedFor.at(-1)!].sort()).toEqual(
      [root, child, leaf].sort()
    );
    // Two spaces are cut; the one out of sight is a number, never a name.
    expect(seen.cut.spaces).toEqual({
      total: 2,
      named: [{ id: CUT_SPACE, name: "Cut" }],
    });
    for (const secret of [HIDDEN_SPACE, "Hidden", OLD_ONLY, V, NEW_ONLY]) {
      expect(JSON.stringify(seen)).not.toContain(secret);
    }
  });

  it("a goal with nothing around it cuts nothing", async () => {
    expect(await preview(await goal("Alone"))).toMatchObject({
      subGoals: [],
      sessions: { total: 0, open: 0, others: 0, ownersWithoutAccess: 0 },
      cut: {
        parentGoals: [],
        spaces: { total: 0, named: [] },
        mainGoal: false,
      },
      pendingRequests: 0,
      recordsFiled: 0,
      blockers: [],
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
