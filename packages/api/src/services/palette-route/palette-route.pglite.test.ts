/**
 * `defaultPaletteRouteDeps` on PGlite: the REAL SQL of `palette.route`'s three
 * reads. Rows where naive rules disagree, each with its control (the caller's
 * live sessions and goals DO come back, so a narrower answer is the rule at
 * work):
 *  - another person's live session is never read (the owner floor, the same
 *    `sessionReadableWhere` the palette's session rows use);
 *  - a finished, failed, cancelled, stale or not-yet-started session is never
 *    read, whatever its words;
 *  - newest first, cut at the cap given;
 *  - a project lens reads the sessions of its spaces only;
 *  - a link to the anchor counts live and either way, never a released one,
 *    never another anchor's, and only among the sessions and goals asked about;
 *  - a goal is read only when its project is readable (the `project_tracks`
 *    rule): another person's project's goals are never read, so never learned
 *    of; a closed or dropped goal is never read; newest first, cut at the cap;
 *  - the lens narrows goals as sessions: a space lens reads the goals of the
 *    projects homed there, a project lens those of its spaces and its own.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client);
  return { ...actual, db: pg, getDb: async () => pg };
});

import {
  apiKeys,
  focusSessions,
  links,
  podMembers,
  projectMembers,
  projects,
  projectTracks,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { defaultPaletteRouteDeps } from "./palette-route.deps.js";
import type { Principal } from "../../access/door.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ME = "user-me";
const OTHER = "someone-else";
const W1 = randomUUID();
const W2 = randomUUID();
const P1 = randomUUID();
const ANCHOR = randomUUID();
const ELSEWHERE = randomUUID();
const S: Record<string, string> = {};
// Projects: homed nowhere (the caller's own, another person's), or in a space
// (the caller a member of the project, or not).
const PR = {
  mine: randomUUID(),
  inW2: randomUUID(),
  theirs: randomUUID(),
  theirsInW1: randomUUID(),
};
const G: Record<string, string> = {};
const me: Principal = { userId: ME, grant: null };

async function session(
  key: string,
  opts: {
    user?: string;
    status?: string;
    ageHours?: number;
    workspaceId?: string;
    projectId?: string;
  } = {}
) {
  S[key] = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, workspace_id, project_id, metadata, started_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, now(), now(), now() - ($8::text || ' hours')::interval)`,
    [
      S[key],
      opts.user ?? ME,
      `goal ${key}`,
      `title ${key}`,
      opts.status ?? "active",
      opts.workspaceId ?? W1,
      opts.projectId ?? null,
      String(opts.ageHours ?? 1),
    ]
  );
}

async function goal(
  key: string,
  projectId: string,
  opts: { status?: string; ageHours?: number; direction?: string } = {}
) {
  G[key] = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status, direction, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, now(), now() - ($7::text || ' hours')::interval)`,
    [
      G[key],
      projectId,
      ME,
      `goal name ${key}`,
      opts.status ?? "active",
      opts.direction ?? null,
      String(opts.ageHours ?? 1),
    ]
  );
}

async function link(
  from: [string, string],
  to: [string, string],
  state = "active"
) {
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values ($1, $2, $3, $4, $5, 'targets', '{}'::jsonb, $6, now())`,
    [randomUUID(), from[0], from[1], to[0], to[1], state]
  );
}

beforeAll(async () => {
  for (const t of [
    focusSessions,
    links,
    projects,
    projectTracks,
    projectMembers,
    workspaces,
    workspaceMembers,
    apiKeys,
    podMembers,
    users,
  ]) {
    await h.client!.exec(pgliteTableDdl(t));
  }
  for (const [id, owner, workspaceId, name] of [
    [PR.mine, ME, null, "Mine"],
    [PR.inW2, OTHER, W2, "Shared in W2"],
    [PR.theirs, OTHER, null, "Theirs, private"],
    [PR.theirsInW1, OTHER, W1, "Theirs in W1"],
  ]) {
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', now(), now())`,
      [id, owner, workspaceId, name]
    );
  }
  // The caller is a member of the project in W2 only.
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), PR.inW2, ME]
  );
  await goal("newest", PR.mine, { ageHours: 1, direction: "Get to ten" });
  await goal("proposed", PR.mine, { status: "proposed", ageHours: 2 });
  await goal("paused", PR.mine, { status: "paused", ageHours: 4 });
  await goal("inW2", PR.inW2, { ageHours: 3 });
  await goal("completed", PR.mine, { status: "completed" });
  await goal("archived", PR.mine, { status: "archived" });
  await goal("theirs", PR.theirs);
  await goal("theirsInW1", PR.theirsInW1);
  await session("newest", { ageHours: 1 });
  await session("paused", { status: "paused", ageHours: 2 });
  await session("oldest", { ageHours: 9 });
  await session("w2", { workspaceId: W2, ageHours: 3, projectId: P1 });
  await session("foreign", { user: OTHER, ageHours: 1 });
  for (const status of [
    "closed",
    "failed",
    "cancelled",
    "stale",
    "scheduled",
    "forming",
  ]) {
    await session(`ended-${status}`, { status, ageHours: 1 });
  }
  await link(["session", S.newest!], ["entity", ANCHOR]);
  await link(["entity", ANCHOR], ["session", S.paused!]);
  await link(["session", S.oldest!], ["entity", ANCHOR], "released");
  await link(["session", S.w2!], ["entity", ELSEWHERE]);
  await link(["session", S["foreign"]!], ["entity", ANCHOR]);
  await link(["track", G.newest!], ["entity", ANCHOR]);
  await link(["entity", ANCHOR], ["track", G.paused!]);
  await link(["track", G.proposed!], ["entity", ANCHOR], "released");
  await link(["track", G.inW2!], ["entity", ELSEWHERE]);
});

const pod = { kind: "pod" } as const;
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe("defaultPaletteRouteDeps.sessions", () => {
  it("returns the caller's live sessions, newest first; never another person's or an ended one", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(me, pod, 200);
    expect(ids(rows)).toEqual([S.newest, S.paused, S.w2, S.oldest]);
    // The row the choice reads, in full.
    expect(rows[0]).toMatchObject({
      title: "title newest",
      goal: "goal newest",
      status: "active",
      workspaceId: W1,
      projectId: null,
      subjectEntityId: null,
      trackId: null,
    });
    expect(rows[0]!.updatedAt).toBeInstanceOf(Date);
  });

  it("the other person reads their own session and none of the caller's", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(
      { userId: OTHER, grant: null },
      pod,
      200
    );
    expect(ids(rows)).toEqual([S["foreign"]]);
  });

  it("cuts at the cap, keeping the newest", async () => {
    const rows = await defaultPaletteRouteDeps.sessions(me, pod, 2);
    expect(ids(rows)).toEqual([S.newest, S.paused]);
  });

  it("a project lens reads the sessions of its spaces only", async () => {
    const lens = (spaceIds: string[]) =>
      ({
        kind: "project",
        projectId: P1,
        spaceIds,
        limited: false,
        lens: null,
      }) as const;
    expect(
      ids(await defaultPaletteRouteDeps.sessions(me, lens([W2]), 200))
    ).toEqual([S.w2]);
    expect(
      ids(await defaultPaletteRouteDeps.sessions(me, lens([W1]), 200))
    ).toEqual([S.newest, S.paused, S.oldest]);
    // A lens that reaches no space reads no session.
    expect(await defaultPaletteRouteDeps.sessions(me, lens([]), 200)).toEqual(
      []
    );
  });
});

describe("defaultPaletteRouteDeps.linked", () => {
  const asked = () => [S.newest!, S.paused!, S.oldest!, S.w2!];

  it("a live link to the anchor counts either way; a released one, another anchor's and an unasked session do not", async () => {
    const got = await defaultPaletteRouteDeps.linked(
      { sessionIds: asked(), trackIds: [] },
      { kind: "entity", id: ANCHOR }
    );
    // newest: session -> anchor. paused: anchor -> session. oldest: released.
    // w2: linked to another anchor. foreign: linked, but never asked about.
    expect([...got].sort()).toEqual([S.newest, S.paused].sort());
  });

  it("another anchor kind with the same id matches nothing", async () => {
    const got = await defaultPaletteRouteDeps.linked(
      { sessionIds: asked(), trackIds: [] },
      { kind: "document", id: ANCHOR }
    );
    expect(got.size).toBe(0);
  });

  it("no session asked about is an empty set", async () => {
    const got = await defaultPaletteRouteDeps.linked(
      { sessionIds: [], trackIds: [] },
      { kind: "entity", id: ANCHOR }
    );
    expect(got.size).toBe(0);
  });

  it("goals asked about come back in the SAME query, linked either way, never a released or another anchor's link", async () => {
    const got = await defaultPaletteRouteDeps.linked(
      {
        sessionIds: asked(),
        trackIds: [G.newest!, G.paused!, G.proposed!, G.inW2!],
      },
      { kind: "entity", id: ANCHOR }
    );
    // The goals: newest -> anchor, anchor -> paused; proposed is released and
    // inW2 is linked to another anchor.
    expect([...got].sort()).toEqual(
      [S.newest, S.paused, G.newest, G.paused].sort()
    );
  });

  it("a goal not asked about is never named, linked or not", async () => {
    const got = await defaultPaletteRouteDeps.linked(
      { sessionIds: [], trackIds: [G.inW2!] },
      { kind: "entity", id: ANCHOR }
    );
    expect(got.size).toBe(0);
  });
});

describe("defaultPaletteRouteDeps.tracks", () => {
  it("returns the live goals the caller may read, newest first, in full: never another person's, never a closed or dropped one", async () => {
    const rows = await defaultPaletteRouteDeps.tracks(me, pod, 200);
    // proposed, active and paused are live; the project the caller is a
    // member of counts; completed and archived do not; nor do the goals of a
    // project the caller cannot read (private to someone else, or homed in a
    // space they are not on).
    expect(ids(rows)).toEqual([G.newest, G.proposed, G.inW2, G.paused]);
    expect(rows[0]).toMatchObject({
      name: "goal name newest",
      direction: "Get to ten",
      status: "active",
      projectId: PR.mine,
      workspaceId: null,
    });
    expect(rows[0]!.updatedAt).toBeInstanceOf(Date);
    expect(rows.find((r) => r.id === G.inW2)).toMatchObject({
      projectId: PR.inW2,
      workspaceId: W2,
    });
  });

  it("the other person reads their own goals and none of the caller's", async () => {
    const rows = await defaultPaletteRouteDeps.tracks(
      { userId: OTHER, grant: null },
      pod,
      200
    );
    expect(ids(rows)).toContain(G.theirs);
    for (const k of ["newest", "proposed", "paused"]) {
      expect(ids(rows)).not.toContain(G[k]);
    }
  });

  it("cuts at the cap, keeping the newest", async () => {
    const rows = await defaultPaletteRouteDeps.tracks(me, pod, 2);
    expect(ids(rows)).toEqual([G.newest, G.proposed]);
  });

  it("a project lens reads the goals of the projects homed in its spaces, and its own project's wherever it is homed (a space lens is the same read, as the sessions' is; its space check is the sessions' too)", async () => {
    const lens = (projectId: string, spaceIds: string[]) =>
      ({
        kind: "project",
        projectId,
        spaceIds,
        limited: false,
        lens: null,
      }) as const;
    expect(
      ids(await defaultPaletteRouteDeps.tracks(me, lens(PR.inW2, [W2]), 200))
    ).toEqual([G.inW2]);
    // Its own project has no home space: its goals are still the lens'.
    expect(
      ids(await defaultPaletteRouteDeps.tracks(me, lens(PR.mine, []), 200))
    ).toEqual([G.newest, G.proposed, G.paused]);
    // A space with no readable project homed there reads nothing of its
    // own; only the lens' own project adds goals.
    expect(
      ids(await defaultPaletteRouteDeps.tracks(me, lens(PR.mine, [W1]), 200))
    ).toEqual([G.newest, G.proposed, G.paused]);
    expect(
      await defaultPaletteRouteDeps.tracks(me, lens(PR.theirs, [W1]), 200)
    ).toEqual([]);
    // Another project's lens never widens to a project the caller cannot read.
    expect(
      await defaultPaletteRouteDeps.tracks(me, lens(PR.theirs, []), 200)
    ).toEqual([]);
  });
});
