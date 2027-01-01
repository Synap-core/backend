/**
 * A request says where approving it files its records, and approving files
 * them exactly there.
 *
 * Driven through the REAL `proposals.get` and `proposals.approve` on PGlite:
 * each row reads the answer first, then approves the same request and reads
 * the `belongs_to_project` edges it wrote.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => holder.db,
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: randomUUID() }) }
    ),
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import * as schema from "@synap/database/schema";
import {
  countFilings,
  readRequestFiling,
  type RequestFiling,
} from "@synap-core/types/proposals";
import {
  projectOfApproval,
  requestFilingFor,
  requestFilingsOf,
} from "../../../services/proposals/request-filing.js";

const USER = randomUUID();
const AGENT = randomUUID();
const PERSON_PROFILE = randomUUID();
const EVENT_PROFILE = randomUUID();
let client: PGlite;

/**
 * The table's plain (non-partial, column-only) unique indexes. The approval's
 * upserts name them as ON CONFLICT targets (`entity_external_links`'
 * provider + external id + connection), and Postgres refuses an ON CONFLICT
 * with no matching unique index.
 */
function uniqueIndexesFor(table: PgTable): string[] {
  const cfg = getTableConfig(table);
  return cfg.indexes
    .map((i) => i.config)
    .filter(
      (c) =>
        c.unique && !c.where && c.columns.every((col) => !(col instanceof SQL))
    )
    .map((c) => {
      const cols = c.columns.map(
        (col) => `"${(col as { name: string }).name}"`
      );
      return `create unique index "${c.name}" on "${cfg.name}" (${cols.join(", ")});`;
    });
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params);

/** Loaded in `beforeAll`: its cold import is the whole approval graph. */
let proposalsRouter: (typeof import("../../proposals.js"))["proposalsRouter"];

const caller = () =>
  proposalsRouter.createCaller({
    db: holder.db,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  } as never);

const approve = (proposalId: string) =>
  caller().approve({ proposalId } as never) as Promise<{ success?: boolean }>;

/** What the review card reads. */
const read = (proposalId: string) =>
  caller().get({ proposalId }) as Promise<{ filing?: RequestFiling }>;

beforeAll(async () => {
  client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await client.exec(pgliteTableDdl(t));
  for (const t of byName.values()) {
    for (const ddl of uniqueIndexesFor(t)) await client.exec(ddl);
  }
  await q(
    `insert into users (id, email, user_type) values ($1,'owner@x.test','human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@x.test','agent',$2)`,
    [AGENT, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,'person','Person','kind','system','pod',null,true,'{}'::jsonb),
            ($2,'event','Event','kind','system','pod',null,true,'{}'::jsonb)`,
    [PERSON_PROFILE, EVENT_PROFILE]
  );
  holder.db = drizzle(client, { schema });
  // Import the router here, under the setup's budget: inside the first test
  // its cold module graph alone ran past the 30 s test timeout on a loaded box.
  ({ proposalsRouter } = await import("../../proposals.js"));
}, 120_000);

const OTHER = randomUUID();
const APOLLO = randomUUID();
const BOREAL = randomUUID();
const THEIRS = randomUUID();
const IN_APOLLO = randomUUID(); // a session of the project Apollo
const LOOSE = randomUUID(); // a session of no project

const apollo = { id: APOLLO, name: "Apollo" };
const boreal = { id: BOREAL, name: "Boreal" };

/** The projects the record of this title is in, once each. */
async function filedInto(title: string): Promise<string[]> {
  const { rows } = await q<{ target_entity_id: string }>(
    `select distinct r.target_entity_id from relations r join entities e on e.id = r.source_entity_id
      where e.title = $1 and r.type = 'belongs_to_project'`,
    [title]
  );
  return rows.map((r) => r.target_entity_id).sort();
}

async function pending(row: {
  type: string;
  data: Record<string, unknown>;
  sessionId?: string;
  projectId?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id, session_id, project_id)
     values ($1,'pending',$2,'entity',$3,$4::jsonb,$5,$5,$6,$7,$8)`,
    [
      id,
      row.type,
      randomUUID(),
      JSON.stringify(row.data),
      AGENT,
      USER,
      row.sessionId ?? null,
      row.projectId ?? null,
    ]
  );
  return id;
}

/** One record on its own. */
const single = (
  title: string,
  at: { sessionId?: string; projectId?: string }
) =>
  pending({
    type: "create",
    ...at,
    data: {
      requestId: randomUUID(),
      source: "intelligence",
      targetType: "entity",
      changeType: "create",
      data: {
        id: randomUUID(),
        profileSlug: "person",
        title,
        properties: {},
        resolvedWorkspaceId: null,
      },
    },
  });

/** Several records in one request. */
const graph = (
  records: Array<{ title: string; projectId?: string }>,
  at: { sessionId?: string; projectId?: string },
  data: Record<string, unknown> = {}
) =>
  pending({
    type: "capture.graph",
    ...at,
    data: {
      operations: records.map((r, i) => ({
        op: "create_entity",
        ref: `p${i}`,
        profileSlug: "person",
        properties: {},
        ...r,
      })),
      source: "intelligence",
      ...data,
    },
  });

describe("a request says where approving it files its records", () => {
  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type) values ($1,'other@x.test','human')`,
      [OTHER]
    );
    await q(
      `insert into projects (id, user_id, name) values ($1,$2,'Apollo'), ($3,$2,'Boreal'), ($4,$5,'Cassini')`,
      [APOLLO, USER, BOREAL, THEIRS, OTHER]
    );
    await q(
      `insert into focus_sessions (id, user_id, title, goal, project_id)
       values ($1,$2,'Launch','Launch',$3), ($4,$2,'Tidy','Tidy',null)`,
      [IN_APOLLO, USER, APOLLO, LOOSE]
    );
  });

  it("one record asked for in a session of a project: named, then filed exactly there", async () => {
    const id = await single("Single in Apollo", { sessionId: IN_APOLLO });
    expect((await read(id)).filing).toEqual({
      status: "read",
      into: [apollo],
      notThere: false,
    });
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Single in Apollo")).toEqual([APOLLO]);
  });

  it("several records, one naming a project of its own: both projects are named, and both are filed", async () => {
    const id = await graph(
      [{ title: "Graph loose" }, { title: "Graph named", projectId: BOREAL }],
      { sessionId: IN_APOLLO }
    );
    expect((await read(id)).filing).toEqual({
      status: "read",
      into: [apollo, boreal],
      notThere: false,
    });
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Graph loose")).toEqual([APOLLO]);
    expect(await filedInto("Graph named")).toContain(BOREAL);
  });

  it("the project the request names wins over its session's, in the answer and in the filing", async () => {
    const id = await graph([{ title: "Graph pinned" }], {
      sessionId: IN_APOLLO,
      projectId: BOREAL,
    });
    expect((await read(id)).filing).toMatchObject({ into: [boreal] });
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Graph pinned")).toEqual([BOREAL]);
  });

  it("no project: no answer, and nothing is filed", async () => {
    const id = await single("Single loose", { sessionId: LOOSE });
    expect(await read(id)).not.toHaveProperty("filing");
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Single loose")).toEqual([]);
  });

  it("a session the pod attached by itself files nothing, in the answer and in the filing", async () => {
    const id = await graph(
      [{ title: "Graph attached" }],
      { sessionId: IN_APOLLO },
      { sessionSource: "derived" }
    );
    expect(await read(id)).not.toHaveProperty("filing");
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Graph attached")).toEqual([]);
  });

  it("a project the person deciding cannot open is never named, and nothing is filed there", async () => {
    const id = await single("Single elsewhere", { projectId: THEIRS });
    const answer = await read(id);
    expect(answer.filing).toEqual({
      status: "read",
      into: [],
      notThere: true,
    });
    expect(JSON.stringify(answer)).not.toContain("Cassini");
    expect((await approve(id)).success).toBe(true);
    expect(await filedInto("Single elsewhere")).toEqual([]);
  });

  it("a page of requests carries the same answers, and counts them", async () => {
    const ids = [
      await single("Page one", { sessionId: IN_APOLLO }),
      await graph([{ title: "Page two" }], { projectId: APOLLO }),
      await single("Page loose", { sessionId: LOOSE }),
      await single("Page elsewhere", { projectId: THEIRS }),
    ];
    const { items } = await caller().list({
      proposalIds: ids,
      status: "pending",
      limit: 10,
      filing: true,
    });
    const answers = items.map(readRequestFiling);
    expect(items).toHaveLength(4);
    for (const [i, item] of items.entries())
      expect(answers[i]).toEqual((await read(item.id)).filing ?? null);
    expect(countFilings(answers)).toEqual({ n: 2, several: false, unread: 0 });

    const plain = await caller().list({
      proposalIds: ids,
      status: "pending",
      limit: 10,
    });
    expect(plain.items.some((item) => "filing" in item)).toBe(false);
  });

  it("somebody else's session files into its project only for who is on it, in the answer and in the filing", async () => {
    const shared = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, project_id) values ($1,$2,'Shared','Shared',$3)`,
      [shared, OTHER, BOREAL]
    );
    const asked = {
      id: randomUUID(),
      targetType: "entity",
      proposalType: "create",
      projectId: null,
      sessionId: shared,
      data: {},
    };
    const db = holder.db as never;
    const both = async () => ({
      answer: await requestFilingFor(db, asked, USER),
      filed: await projectOfApproval(db, asked, USER),
    });
    expect(await both()).toEqual({ answer: null, filed: null });
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), BOREAL, USER]
    );
    expect(await both()).toEqual({
      answer: { status: "read", into: [boreal], notThere: false },
      filed: BOREAL,
    });
  });

  it("a request the reader cannot see counts for nothing, and is not told apart", async () => {
    const theirs = await single("Not theirs to read", { projectId: APOLLO });
    await q(
      `update proposals set created_by = $2, agent_user_id = null, subject_user_id = $2 where id = $1`,
      [theirs, OTHER]
    );
    const seen = await single("Theirs to read", { projectId: APOLLO });
    const { items } = await caller().list({
      proposalIds: [seen, theirs, randomUUID()],
      status: "pending",
      limit: 10,
      filing: true,
    });
    expect(items.map((item) => item.id)).toEqual([seen]);
    expect(countFilings(items.map(readRequestFiling)).n).toBe(1);
  });

  it("one read takes at most a hundred ids", async () => {
    await expect(
      caller().list({
        proposalIds: Array.from({ length: 101 }, () => randomUUID()),
        filing: true,
      })
    ).rejects.toThrow();
  });

  it("requests known by id are counted from the same answers", async () => {
    const ids = [
      await single("Known one", { sessionId: IN_APOLLO }),
      await graph([{ title: "Known two", projectId: BOREAL }], {}),
      await graph(
        [{ title: "Known attached" }],
        { sessionId: IN_APOLLO },
        { sessionSource: "derived" }
      ),
    ];
    const known = await requestFilingsOf(holder.db as never, ids, USER);
    expect(countFilings(ids.map((id) => known.get(id)))).toEqual({
      n: 2,
      several: true,
      unread: 0,
    });
  });

  it("a read that fails says so", async () => {
    const failing = {
      select: () => {
        throw new Error("no answer");
      },
    };
    expect(
      await requestFilingFor(
        failing as never,
        {
          id: randomUUID(),
          targetType: "entity",
          proposalType: "create",
          projectId: null,
          sessionId: IN_APOLLO,
          data: {},
        },
        USER
      )
    ).toEqual({ status: "unknown" });
  });
});
