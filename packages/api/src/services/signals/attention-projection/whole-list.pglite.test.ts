/**
 * The stored needs-you list has no ceiling and places a request truthfully,
 * through the REAL reads and routers on PGlite: past the 100 requests, 100
 * notifications and 100 open sessions one page of the live read holds.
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
  const schema = await import("@synap/database/schema");
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { projectPerson } from "./person-projector.js";
import { projectSession } from "./project-subject.js";
import { checkPerson } from "./shadow.js";

const ME = "user-me";
const REQUESTS = 250;
const NOTICES = 150;
const REVIEWS = 130;
const OWN_PROJECT = randomUUID();
const SESSION_PROJECT = randomUUID();
const TRACK = randomUUID();
const FILED_IN = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const openRows = async (kind: string) =>
  (
    await q<{
      title: string;
      project_id: string | null;
      track_id: string | null;
      session_id: string | null;
    }>(
      `select title, project_id, track_id, session_id from needs_you_items
       where kind = $1 and user_id = $2 and settled_at is null`,
      [kind, ME]
    )
  ).rows;

const request = (
  name: string,
  at: {
    project?: string;
    session?: string;
    payload?: string;
    target?: { type: string; id: string };
  } = {}
) =>
  q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, project_id, session_id)
     values ($1, $7, $2, 'create', $3::jsonb, 'pending', $4, $5, $6)`,
    [
      randomUUID(),
      at.target?.id ?? randomUUID(),
      JSON.stringify({
        actsWithAccountOf: null,
        data: { title: name, ...(at.payload && { projectId: at.payload }) },
      }),
      ME,
      at.project ?? null,
      at.session ?? null,
      at.target?.type ?? "entity",
    ]
  );

const session = (id: string, status: string) =>
  q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, project_id, track_id, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
     values ($1, $2, 'Ship', 'Ship', 'active', 'playbook', $3, $4, $5::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [
      id,
      ME,
      SESSION_PROJECT,
      TRACK,
      JSON.stringify([{ kind: "code", label: "Build it", status }]),
    ]
  );

/** Statements sent to the database while `run` runs. */
async function statements(run: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(h.client!, "query");
  try {
    await run();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Me', 'me@x.io', 'human')`,
    [ME]
  );
  for (let i = 0; i < REQUESTS; i++) await request(`Request ${i}`);
  for (let i = 0; i < NOTICES; i++)
    await q(
      `insert into notifications (id, user_id, type, category, priority, title, source_type, source_id, status)
       values ($1, $2, 'inbox.priority_item', 'ai', 'normal', $3, 'entity', $4, 'unread')`,
      [randomUUID(), ME, `Look at ${i}`, randomUUID()]
    );
  await session(FILED_IN, "pending");
}, 120_000);

describe("the stored needs-you list", { timeout: 120_000 }, () => {
  it("holds all 250 requests and all 150 notifications", async () => {
    // One kind alone (an event), then the whole read (the tick).
    await projectPerson(ME, "proposal", null);
    expect(await openRows("proposal-cluster")).toHaveLength(REQUESTS);
    expect(await checkPerson(ME)).toMatchObject({
      capped: [],
      extra: 0,
      byKind: {
        "proposal-cluster": { live: REQUESTS, table: REQUESTS, missing: 0 },
        notification: { live: NOTICES, table: 0, missing: NOTICES },
      },
    });
    const titles = (await openRows("proposal-cluster")).map((r) => r.title);
    expect(new Set(titles).size).toBe(REQUESTS);
    expect(await openRows("notification")).toHaveLength(NOTICES);
  });

  it("a request has its own project, or none: never its session's", async () => {
    await request("Named", { project: OWN_PROJECT, session: FILED_IN });
    await request("Unnamed", { session: FILED_IN });
    await checkPerson(ME);
    const rows = await openRows("proposal-cluster");
    const row = (name: string) => rows.find((r) => r.title.includes(name));
    expect(row("Named")).toMatchObject({
      project_id: OWN_PROJECT,
      session_id: FILED_IN,
      track_id: TRACK,
    });
    // The session still says the goal and the way to its project.
    expect(row("Unnamed")).toMatchObject({
      project_id: null,
      session_id: FILED_IN,
      track_id: TRACK,
    });
  });

  it("else the project its payload names, or the ONE its target is in", async () => {
    const [one, two] = [randomUUID(), randomUUID()];
    for (const id of [one, two])
      await q(`insert into projects (id, user_id, name) values ($1, $2, 'P')`, [
        id,
        ME,
      ]);
    const [inOne, inTwo] = [randomUUID(), randomUUID()];
    for (const [thing, project] of [
      [inOne, one],
      [inTwo, one],
      [inTwo, two],
    ])
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
         values ($1, $2, $3, $4, 'belongs_to_project')`,
        [randomUUID(), ME, thing, project]
      );
    const about = (type: string, id: string) => ({ target: { type, id } });
    await request("Payload", { payload: two, ...about("entity", inOne) });
    await request("Alone", about("entity", inOne));
    await request("Shared", about("entity", inTwo));
    await request("Zeta", about("focus_session", FILED_IN));
    await request("Itself", about("project", one));
    await request("Elsewhere", about("document", randomUUID()));
    await checkPerson(ME);
    const rows = await openRows("proposal-cluster");
    const projectOf = (name: string) =>
      rows.find((r) => r.title.includes(name))?.project_id;
    expect(projectOf("Payload")).toBe(two);
    expect(projectOf("Alone")).toBe(one);
    expect(projectOf("Shared")).toBeNull();
    expect(projectOf("Zeta")).toBe(SESSION_PROJECT);
    expect(projectOf("Itself")).toBe(one);
    expect(projectOf("Elsewhere")).toBeNull();
  });

  it("holds every session to review, and an event writes the same row", async () => {
    const ids = Array.from({ length: REVIEWS }, () => randomUUID());
    for (const id of ids) await session(id, "done");
    await projectSession(ids[0]!, null);
    expect(await checkPerson(ME)).toMatchObject({
      extra: 0,
      moved: 0,
      byKind: {
        "session-review": { live: REVIEWS, table: 1, missing: REVIEWS - 1 },
      },
    });
    expect(await openRows("session-review")).toHaveLength(REVIEWS);
  });

  it("a quiet tick costs one read, whatever the number of sessions", async () => {
    await checkPerson(ME);
    const perSession = await statements(() => projectSession(FILED_IN, null));
    const tick = await statements(async () => {
      expect(await checkPerson(ME)).toMatchObject({
        missing: 0,
        extra: 0,
        moved: 0,
      });
    });
    console.info(`needs-you tick: ${tick} statements; ${perSession} a session`);
    // The old sweep recomputed each of these sessions alone.
    expect(tick).toBeLessThan(perSession * REVIEWS * 0.25);
  });
});
