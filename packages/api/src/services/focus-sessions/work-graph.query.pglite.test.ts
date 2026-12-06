/**
 * The resume read on PGlite (finding 94452a9c): the REAL `buildWorkGraph`
 * with a `query` (the list's ONE WHERE plus the topics clause), the REAL tRPC
 * door, and the REAL designs read (`readSessionDesigns` over the session
 * outputs' ledgers).
 *
 * Fixture rows sit where the candidate rules disagree:
 *   - a STALE session last touched 60 days ago whose goal holds every word of
 *     a topic: the default 72 h window drops it; a resume must not;
 *   - a session holding ONE word of that topic only: a rule matching ANY word
 *     keeps it;
 *   - a session whose words are in the TITLE, another whose words are in the
 *     GOAL: a rule reading one column drops the other;
 *   - an unrelated open session: a query that does not narrow keeps it;
 *   - another person's session holding every word: the floor drops it;
 *   - a session that made a ui-design entity, an html page and a markdown
 *     document: only the first two are designs.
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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    // The lineage read lives inside @synap/database and imports `db` from its
    // client module: route it onto the same PGlite (as work-graph.pglite.test).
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

import { getTableConfig } from "drizzle-orm/pg-core";
import { allSchemaTables, pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { buildWorkGraph } from "./work-graph.js";
import { focusSessionsRouter } from "../../routers/focus-sessions.js";
import { readSessionDesigns } from "./session-designs.js";
import { resumeTopics } from "./work-graph-resume.js";
import { parseSessionQuery } from "./session-topics.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const USER = "user-resume";
const OTHER = "user-other";
const S = {
  display: randomUUID(), // words in the TITLE, active, made the designs
  renderer: randomUUID(), // words in the GOAL, stale for 60 days
  oneWord: randomUUID(), // holds "channel" only
  unrelated: randomUUID(), // an open session no topic names
  othersRenderer: randomUUID(), // another person's, every word
};
const DESIGN = {
  canvas: randomUUID(), // a ui-design entity
  page: randomUUID(), // an html document
  notes: randomUUID(), // a markdown document: not a design
};

async function session(
  id: string,
  o: {
    userId?: string;
    title: string;
    goal: string;
    status?: string;
    daysAgo?: number;
  }
) {
  const days = o.daysAgo ?? 0;
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, origin, metadata, expected_outputs, criteria, stages, agent_ids, started_at, created_at, updated_at, closed_at)
     values ($1, $2, $3, $4, $5, 'human', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}',
             now() - ($6 || ' days')::interval - interval '1 hour',
             now() - ($6 || ' days')::interval - interval '1 hour',
             now() - ($6 || ' days')::interval, null)`,
    [id, o.userId ?? USER, o.title, o.goal, o.status ?? "active", String(days)]
  );
}

async function produced(sessionId: string, toType: string, toId: string) {
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
     values ($1, 'session', $2, $3, $4, 'produced', '{}'::jsonb, now())`,
    [randomUUID(), sessionId, toType, toId]
  );
}

const QUERY = "display page, channel renderer, timeline for docs";

const graph = (query?: string) =>
  buildWorkGraph({
    userId: USER,
    scope: { workspaceLens: undefined, projectLens: undefined },
    windowHours: 72,
    lens: "all",
    roster: false,
    ...(query !== undefined ? { query } : {}),
  });

const windowIds = (nodes: Array<{ id: string; inWindow: boolean }>) =>
  new Set(nodes.filter((n) => n.inWindow).map((n) => n.id));

beforeAll(async () => {
  const tables = allSchemaTables();
  // Non-vacuity: the schema walk saw the tables this read joins.
  expect(tables.map((t) => getTableConfig(t).name)).toEqual(
    expect.arrayContaining([
      "focus_sessions",
      "links",
      "artifacts",
      "entities",
      "documents",
    ])
  );
  for (const t of tables) await h.client!.exec(pgliteTableDdl(t));
  await session(S.display, {
    title: "W0: Display page shell",
    goal: "Sidebar and one search row for the founder.",
  });
  await session(S.renderer, {
    title: "Lane 3",
    goal: "Draw a room as a Channel cell: the channel renderer of the bundle.",
    status: "stale",
    daysAgo: 60,
  });
  await session(S.oneWord, {
    title: "Channel list",
    goal: "List the rooms.",
  });
  await session(S.unrelated, {
    title: "Billing export",
    goal: "Export invoices.",
  });
  await session(S.othersRenderer, {
    userId: OTHER,
    title: "Channel renderer",
    goal: "Someone else's.",
  });
  await q(
    `insert into entities (id, user_id, type, title, properties) values ($1, $2, 'ui-design', 'Display, variant C', '{}'::jsonb)`,
    [DESIGN.canvas, USER]
  );
  for (const [id, title, type] of [
    [DESIGN.page, "Prototype: the display page", "html"],
    [DESIGN.notes, "Notes on the display page", "markdown"],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, size, current_version, last_saved_version, content_revision)
       values ($1, $2, null, $3, $4, 0, 1, 0, 1)`,
      [id, USER, title, type]
    );
  }
  await produced(S.display, "entity", DESIGN.canvas);
  await produced(S.display, "document", DESIGN.page);
  await produced(S.display, "document", DESIGN.notes);
}, 60_000);

describe("buildWorkGraph — a query finds work by the words used for it", () => {
  it("keeps the sessions holding every word of a topic, any age, in the title or the goal", async () => {
    const g = await graph(QUERY);
    expect(windowIds(g.nodes)).toEqual(new Set([S.display, S.renderer]));
    // One word of a topic is not enough; another person's work is not read.
    expect(windowIds(g.nodes)).not.toContain(S.oneWord);
    expect(windowIds(g.nodes)).not.toContain(S.othersRenderer);
    // The settle window is lifted, as under a goal or a wave.
    expect(g.window.allSettled).toBe(true);
  });

  it("without a query the stale session is outside the window and the unrelated one in it", async () => {
    const g = await graph();
    expect(windowIds(g.nodes)).not.toContain(S.renderer);
    expect(windowIds(g.nodes)).toContain(S.unrelated);
  });

  it("says which topic found which session, and a topic that found none", async () => {
    const g = await graph(QUERY);
    const parsed = parseSessionQuery(QUERY);
    if (!parsed.ok) throw new Error(parsed.error);
    const topics = resumeTopics(parsed.topics, g.nodes);
    expect(topics).toEqual([
      expect.objectContaining({
        topic: "display page",
        matched: 1,
        sessionIds: [S.display],
      }),
      expect.objectContaining({
        topic: "channel renderer",
        matched: 1,
        sessionIds: [S.renderer],
      }),
      expect.objectContaining({
        topic: "timeline for docs",
        words: ["timeline", "docs"],
        matched: 0,
        sessionIds: [],
      }),
    ]);
  });

  it("refuses a query with no word to match, never reading it as nothing", async () => {
    await expect(graph("a, of, ui")).rejects.toThrow(/no word to match/);
  });

  it("the tRPC door forwards the query", async () => {
    const caller = focusSessionsRouter.createCaller({
      db: null,
      authenticated: true,
      userId: USER,
    } as never);
    const wire = await caller.graph({
      kind: "all",
      lens: "all",
      query: "channel renderer",
    });
    expect(
      new Set(wire.nodes.filter((n) => n.inWindow).map((n) => n.id))
    ).toEqual(new Set([S.renderer]));
  });
});

describe("readSessionDesigns — what a session made that is a design", () => {
  it("names the ui-design entity and the html page, not the markdown document", async () => {
    const { db } = await import("@synap/database");
    const designs = await readSessionDesigns(db as never, [
      { id: S.display, expectedOutputs: [] },
      { id: S.unrelated, expectedOutputs: [] },
    ]);
    expect(
      (designs.get(S.display) ?? []).map((d) => [d.kind, d.id]).sort()
    ).toEqual(
      [
        ["html", DESIGN.page],
        ["ui-design", DESIGN.canvas],
      ].sort()
    );
    expect(designs.get(S.unrelated)).toEqual([]);
  });
});
