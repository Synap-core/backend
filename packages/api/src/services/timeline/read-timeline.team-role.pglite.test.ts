/**
 * TEAM ROLES, step 3 — a session's timeline follows the reader's team role
 * (design: pod document 0c7c93e2). The records written in a session are
 * entity facts (`entity_written`): a Field worker (a role that reads
 * `engagement` only) sees the engagement written in their session, never the
 * deal; the control (the same seat, a system row) sees both in theirs.
 *
 * The REAL `readTimeline` on PGlite (the raw event reader mocked onto the
 * same PGlite, as `read-timeline.pglite.test.ts` does), under the person
 * grant its Hub door enters (`runWithPersonGrantOf`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        // With the schema: a team role is read through relational queries.
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { readTimeline } from "./read-timeline.js";
import { runWithPersonGrantOf } from "../../access/person-grant.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "tl-owner";
const FW = "tl-field-worker";
const ED = "tl-editor";
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const FIELD_ROLE = randomUUID();
const SECRET = "Big deal secret";
const NOW = Date.now();
const at = (min: number) => new Date(NOW + min * 60_000);

/** Per reader: their session, the engagement and the deal written in it. */
const OF: Record<string, { session: string; eng: string; deal: string }> = {
  [FW]: { session: randomUUID(), eng: randomUUID(), deal: randomUUID() },
  [ED]: { session: randomUUID(), eng: randomUUID(), deal: randomUUID() },
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
    [
      FIELD_ROLE,
      [
        "entity.engagement.read",
        "entity.engagement.update",
        "event.read",
        "session.read",
      ],
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active) values
       ($1,'engagement','Engagement','kind','system','workspace',true),
       ($2,'deal','Deal','kind','system','workspace',true)`,
    [ENGAGEMENT, DEAL]
  );
  for (const [reader, o] of Object.entries(OF)) {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, expected_outputs, metadata, started_at, created_at, updated_at)
       values ($1,$2,$3,'Visit the site','g','active','user','[]'::jsonb,'{}'::jsonb,$4,$4,$4)`,
      [o.session, reader, W, at(-60)]
    );
    for (const [id, profile, type, title] of [
      [o.eng, ENGAGEMENT, "engagement", "Site visit"],
      [o.deal, DEAL, "deal", SECRET],
    ] as const) {
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$7)`,
        [id, reader, W, profile, type, title, at(-30)]
      );
      await q(
        `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp, session_id, workspace_id)
         values ($1,'entity.create.completed',$2,$3,'entity',$4::jsonb,$5,$6,$7)`,
        [
          randomUUID(),
          reader,
          id,
          JSON.stringify({ title }),
          at(-20),
          o.session,
          W,
        ]
      );
    }
  }
}, 120_000);

const timelineOf = (reader: string) =>
  runWithPersonGrantOf(reader, () =>
    readTimeline(
      { kind: "session", id: OF[reader]!.session },
      { userId: reader, isHubProtocol: true }
    )
  );

describe("a session's timeline follows the reader's team role", () => {
  it("the control sees the deal written in their session", async () => {
    const t = JSON.stringify(await timelineOf(ED));
    expect(t).toContain(OF[ED]!.eng);
    expect(t).toContain(OF[ED]!.deal);
  });

  it("the Field worker sees the engagement, never the deal", async () => {
    const t = JSON.stringify(await timelineOf(FW));
    expect(t).toContain(OF[FW]!.eng);
    expect(t).not.toContain(OF[FW]!.deal);
    expect(t).not.toContain(SECRET);
  });

  it("a record's own timeline is read only where the role reads that record", async () => {
    const of = (reader: string) =>
      runWithPersonGrantOf(reader, () =>
        readTimeline(
          { kind: "entity", id: OF[reader]!.deal },
          { userId: reader, isHubProtocol: true }
        )
      );
    // The control reads its deal's timeline, with the title.
    expect(await of(ED)).toMatchObject({
      subject: { kind: "entity", id: OF[ED]!.deal, title: SECRET },
    });
    // The Field worker's role does not read deals: not found, no title.
    const hidden = await of(FW);
    expect(hidden).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain(SECRET);
    // CONTROL: the same reader's engagement is found.
    const own = await runWithPersonGrantOf(FW, () =>
      readTimeline(
        { kind: "entity", id: OF[FW]!.eng },
        { userId: FW, isHubProtocol: true }
      )
    );
    expect(own).toMatchObject({ subject: { id: OF[FW]!.eng } });
  });
});

describe("a session's timeline names nothing of a record the reader's role does not read", () => {
  const WHY = "released because of the Zed account";
  const ASK = "Approve the Zed discount";
  const wrapped = (reader: string) =>
    runWithPersonGrantOf(reader, () =>
      readTimeline(
        { kind: "session", id: OF[reader]!.session },
        { userId: reader, isHubProtocol: true }
      )
    );

  beforeAll(async () => {
    for (const reader of [FW, ED]) {
      const o = OF[reader]!;
      // A released link from the session to the deal, with its reason.
      await q(
        `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, state, released_at, released_by, release_reason)
         values ($1,$2,'session',$3,'entity',$4,'relates_to','released',$5,$6,$7)`,
        [randomUUID(), W, o.session, o.deal, at(-10), reader, WHY]
      );
      // A request about the deal, filed in the session.
      await q(
        `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, session_id, data, revision_history, created_at, updated_at)
         values ($1,'pending','update','entity',$2,$3,$4,$5,$6::jsonb,'[]'::jsonb,$7,$7)`,
        [
          randomUUID(),
          o.deal,
          W,
          reader,
          o.session,
          JSON.stringify({
            targetType: "entity",
            targetId: o.deal,
            changeType: "update",
            targetName: SECRET,
            summary: ASK,
            data: { title: SECRET },
          }),
          at(-5),
        ]
      );
      // A later event on the deal, in the session.
      await q(
        `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp, session_id, workspace_id)
         values ($1,'entity.update.completed',$2,$3,'entity',$4::jsonb,$5,$6,$7)`,
        [
          randomUUID(),
          reader,
          o.deal,
          JSON.stringify({ title: SECRET, properties: { value: 987654 } }),
          at(-4),
          o.session,
          W,
        ]
      );
    }
  }, 60_000);

  it("the control reads the deal's link, request and events", async () => {
    const t = JSON.stringify(await wrapped(ED));
    expect(t).toContain(OF[ED]!.deal);
    expect(t).toContain(WHY);
    expect(t).toContain(ASK);
  });

  it("the Field worker reads none of it", async () => {
    const t = JSON.stringify(await wrapped(FW));
    expect(t).not.toContain(OF[FW]!.deal);
    expect(t).not.toContain(WHY);
    expect(t).not.toContain(ASK);
    expect(t).not.toContain(SECRET);
    expect(t).not.toContain("987654");
    // CONTROL: the session itself is still read.
    expect(t).toContain(OF[FW]!.session);
  });
});
