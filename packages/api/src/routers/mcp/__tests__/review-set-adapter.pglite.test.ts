/**
 * ONE LINK FOR THE PENDING SET at the MCP door (`review-set.ts`): the REAL
 * `executeMCPToolViaHubProtocol` and the REAL insert door on PGlite. Only the
 * tool's own handler is a stand-in (it files a proposal for the agent and
 * session the case names, or applies at once), and the session / caller
 * plumbing the adapter reaches before it.
 *
 * Each case rules a wrong door rule out:
 *  - one pending proposal → no set (its `reviewUrl` is the one link);
 *  - a second proposed write → the set holds both, `reviewUrl` untouched
 *    (rules out "only `list_proposals` hands a set");
 *  - more pending than the cap → the link holds the cap, this call's id in
 *    it, and says how many are pending (rules out a silent cut, and a cut
 *    that drops the write just filed);
 *  - another agent's proposals, and this agent's of another session → never
 *    in the set (rules out a floor on the person or on the agent alone);
 *  - a write that files nothing → no set, whatever is pending.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
} from "vitest";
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
    /** What the stand-in handler does: file a proposal, or apply at once. */
    mode: "files" as "files" | "applies",
    /** The agent and session the stand-in files under. */
    agentUserId: "",
    sessionId: "",
    /** When set, the stand-in files an UPDATE of this object instead. */
    updateOf: null as null | { type: string; id: string },
    /** When set, the stand-in files this exact change (a board's). */
    filing: null as null | {
      proposalType: string;
      targetType: string;
      targetId: string;
      data: Record<string, unknown>;
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});
vi.mock("../handlers/shared.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSessionHandle: async () => null,
  createHubProtocolCaller: async () => ({}),
}));
vi.mock("../../../services/proposals/proposal-updates-digest.js", () => ({
  takeProposalUpdates: async () => [],
}));
// The stand-in for the tool's own door: the proposal it files is the real
// insert door's row (as the entity door's `checkPermissionOrPropose` does),
// and its reply carries its own `reviewUrl`, as every proposed write does.
vi.mock("../handlers/entity.js", async () => {
  const { insertPendingProposal } = await import("@synap/database");
  return {
    entityHandlers: {
      synap_create_entity: async (ctx: { userId: string }) => {
        if (h.mode === "applies") {
          return {
            content: [
              { type: "text", text: JSON.stringify({ status: "applied" }) },
            ],
          };
        }
        const { proposal } = await insertPendingProposal({
          workspaceId: null,
          targetType: h.filing?.targetType ?? h.updateOf?.type ?? "entity",
          targetId: h.filing?.targetId ?? h.updateOf?.id ?? randomUUID(),
          proposalType:
            h.filing?.proposalType ??
            (h.updateOf ? `${h.updateOf.type}.update` : "entity.create"),
          data: h.filing?.data ?? { title: `Note ${randomUUID()}` },
          createdBy: h.agentUserId,
          agentUserId: h.agentUserId,
          subjectUserId: ctx.userId,
          sessionId: h.sessionId,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: "proposed",
                proposalId: proposal.id,
                reviewUrl: `https://pod-admin.acme.synap.live/review/${proposal.id}`,
              }),
            },
          ],
        };
      },
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { executeMCPToolViaHubProtocol } from "../adapter.js";
import { WRITE_REVIEW_SET_CAP } from "../review-set.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${base === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
const SESSION = randomUUID();
const OTHER_SESSION = randomUUID();

interface Reply {
  status?: string;
  proposalId?: string;
  reviewUrl?: string;
  reviewSetUrl?: string;
  reviewSetPartial?: { included: number; pending: number };
}

/** One write by AGENT (in SESSION unless named), read back as its JSON reply. */
async function write(
  opts: { agent?: string; session?: string } = {}
): Promise<Reply> {
  h.agentUserId = opts.agent ?? AGENT;
  h.sessionId = opts.session ?? SESSION;
  const out = await executeMCPToolViaHubProtocol(
    "synap_create_entity",
    {},
    OWNER,
    ["mcp.read", "mcp.write"],
    undefined,
    h.agentUserId
  );
  expect(out.isError).not.toBe(true);
  return JSON.parse((out.content[0] as { text: string }).text) as Reply;
}

/** The ids a review-set link holds, in its order. */
const idsOf = (url: string | undefined): string[] => {
  expect(url).toBeDefined();
  const u = new URL(url!);
  expect(u.origin).toBe("https://pod-admin.acme.synap.live");
  expect(u.pathname).toBe("/review");
  return u.searchParams.get("ids")!.split(",");
};

/** `n` older pending proposals by `agent` in `session`, straight in the table. */
async function seedPending(
  n: number,
  agent: string,
  session: string
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = randomUUID();
    ids.push(id);
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, created_at)
       values ($1, 'pending', 'entity.create', 'entity', $2, '{"actsWithAccountOf":null}'::jsonb, $3, $3, $4, $5,
         now() - make_interval(mins => $6::int))`,
      [id, randomUUID(), agent, OWNER, session, 60 + i]
    );
  }
  return ids;
}

/**
 * Older pending changes by AGENT in SESSION: one per target, oldest first.
 * Filed as `<kind>.patch`, never the write's own `<kind>.update`: the insert
 * door SUPERSEDES an earlier pending change of the same agent, session, target
 * and type, so a seed of the write's type would be retired by the write.
 */
async function seedUpdates(
  targets: Array<{ type: string; id: string }>
): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, t] of targets.entries()) {
    const id = randomUUID();
    ids.push(id);
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, created_at)
       values ($1, 'pending', $2, $3, $4, '{"actsWithAccountOf":null}'::jsonb, $5, $5, $6, $7,
         now() - make_interval(mins => $8::int))`,
      [id, `${t.type}.patch`, t.type, t.id, AGENT, OWNER, SESSION, 60 - i]
    );
  }
  return ids;
}

/** One write whose proposal is an UPDATE of the document `id`. */
async function writeFilingUpdate(id: string): Promise<Reply> {
  h.updateOf = { type: "document", id };
  return write();
}

const env = { ...process.env };

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals; delete from notifications;`);
  h.mode = "files";
  h.updateOf = null;
  h.filing = null;
  process.env.PUBLIC_URL = "https://pod.acme.synap.live";
  delete process.env.POD_ADMIN_URL;
});

afterAll(() => {
  process.env = { ...env };
});

describe("a proposed write hands ONE link for the agent's pending set", () => {
  it("one pending proposal: no set, its own reviewUrl", async () => {
    const first = await write();
    expect(first.status).toBe("proposed");
    expect(first.reviewUrl).toContain(first.proposalId);
    expect(first).not.toHaveProperty("reviewSetUrl");
  });

  it("a second proposed write: the set holds both ids, reviewUrl untouched", async () => {
    const first = await write();
    const second = await write();
    expect(second.reviewUrl).toBe(
      `https://pod-admin.acme.synap.live/review/${second.proposalId}`
    );
    const ids = idsOf(second.reviewSetUrl);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(
      expect.arrayContaining([first.proposalId, second.proposalId])
    );
    // This call's own proposal leads.
    expect(ids[0]).toBe(second.proposalId);
    expect(second).not.toHaveProperty("reviewSetPartial");
  });

  it(`holds at most ${WRITE_REVIEW_SET_CAP} ids, this call's included, and says how many are pending`, async () => {
    const older = await seedPending(WRITE_REVIEW_SET_CAP + 10, AGENT, SESSION);
    const reply = await write();
    const ids = idsOf(reply.reviewSetUrl);
    expect(ids).toHaveLength(WRITE_REVIEW_SET_CAP);
    expect(new Set(ids).size).toBe(WRITE_REVIEW_SET_CAP);
    expect(ids[0]).toBe(reply.proposalId);
    // Then the newest of the older ones, in order.
    expect(ids.slice(1)).toEqual(older.slice(0, WRITE_REVIEW_SET_CAP - 1));
    expect(reply.reviewSetPartial).toEqual({
      included: WRITE_REVIEW_SET_CAP,
      pending: WRITE_REVIEW_SET_CAP + 11,
    });
  });

  it("never holds another agent's proposals, nor this agent's of another session", async () => {
    const theirs = await seedPending(3, OTHER_AGENT, SESSION);
    const elsewhere = await seedPending(3, AGENT, OTHER_SESSION);
    // The other agent's own write in the same session sees only its own.
    const other = await write({ agent: OTHER_AGENT });
    expect(idsOf(other.reviewSetUrl).sort()).toEqual(
      [...theirs, other.proposalId!].sort()
    );

    const first = await write();
    // Alone in its session for this agent: no set, even with 7 pending
    // around it.
    expect(first).not.toHaveProperty("reviewSetUrl");
    const second = await write();
    const ids = idsOf(second.reviewSetUrl);
    expect(ids.sort()).toEqual([first.proposalId!, second.proposalId!].sort());
    for (const id of [...theirs, ...elsewhere, other.proposalId!]) {
      expect(ids).not.toContain(id);
    }
  });

  it("a write that files nothing gets no set, whatever is pending", async () => {
    await seedPending(3, AGENT, SESSION);
    h.mode = "applies";
    const reply = await write();
    expect(reply.status).toBe("applied");
    expect(reply).not.toHaveProperty("reviewSetUrl");
  });

  it("a decided proposal leaves the set", async () => {
    const first = await write();
    await q(`update proposals set status = 'approved' where id = $1`, [
      first.proposalId,
    ]);
    const second = await write();
    expect(second).not.toHaveProperty("reviewSetUrl");
  });
});

describe("a set of changes to ONE object links to that object", () => {
  const DOC = randomUUID();

  it("only updates of one document: its page, the oldest change named", async () => {
    const [oldest] = await seedUpdates([
      { type: "document", id: DOC },
      { type: "document", id: DOC },
    ]);
    const reply = await writeFilingUpdate(DOC);
    const u = new URL(reply.reviewSetUrl!);
    expect(u.origin).toBe("https://pod-admin.acme.synap.live");
    expect(u.pathname).toBe(`/open/document/${DOC}`);
    expect(u.searchParams.get("change")).toBe(oldest);
  });

  it("negative control: updates of two objects keep the list link", async () => {
    await seedUpdates([
      { type: "document", id: DOC },
      { type: "document", id: randomUUID() },
    ]);
    const reply = await writeFilingUpdate(DOC);
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(3);
  });

  it("negative control: an update beside a create keeps the list link", async () => {
    await seedUpdates([{ type: "document", id: DOC }]);
    const reply = await write();
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(2);
  });

  // The read carries only the keys the open-target rule reads of `data`
  // (read-performance: never the whole JSONB). Each case proves one key
  // still reaches the rule: drop it from the projection and the case fails.
  async function seedWithData(type: string, data: unknown): Promise<void> {
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, created_at)
       values ($1, 'pending', $2, 'document', $3, ($4::jsonb || '{"actsWithAccountOf":null}'::jsonb), $5, $5, $6, $7,
         now() - make_interval(mins => 90))`,
      [randomUUID(), type, DOC, JSON.stringify(data), AGENT, OWNER, SESSION]
    );
  }

  it("a stored `changeType` removal keeps the list link (key reaches the rule)", async () => {
    await seedWithData("document", { changeType: "delete" });
    const reply = await writeFilingUpdate(DOC);
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(2);
  });

  it("an update pack nested under `data.data` keeps the list link", async () => {
    await seedWithData("document.patch", {
      data: { schema: 1, batchId: "b1", items: [{ big: "x".repeat(1000) }] },
    });
    const reply = await writeFilingUpdate(DOC);
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(2);
  });

  it("a graph (`operations` array) keeps the list link", async () => {
    await seedWithData("document.patch", { operations: [{ op: "x" }] });
    const reply = await writeFilingUpdate(DOC);
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(2);
  });
});

describe("a set of changes to ONE whiteboard links to its board", () => {
  const BOARD_DOC = randomUUID();
  const envelope = (viewId: string) => ({
    targetType: "whiteboard",
    changeType: "update_shapes",
    data: {
      viewId,
      documentId: BOARD_DOC,
      update: [{ shapeId: "shape:a", x: 10 }],
    },
  });

  /**
   * An older pending `update_shapes` of the board `viewId`. Filed as the bare
   * `update_shapes`, never the write's `whiteboard.update_shapes`: the insert
   * door supersedes an earlier pending change of the same type and target.
   */
  async function seedBoardChange(viewId: string, mins: number) {
    const id = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, created_at)
       values ($1, 'pending', 'update_shapes', 'whiteboard', $2, ($3::jsonb || '{"actsWithAccountOf":null}'::jsonb), $4, $4, $5, $6,
         now() - make_interval(mins => $7::int))`,
      [
        id,
        BOARD_DOC,
        JSON.stringify(envelope(viewId)),
        AGENT,
        OWNER,
        SESSION,
        mins,
      ]
    );
    return id;
  }

  function writeFilingBoardChange(viewId: string): Promise<Reply> {
    h.filing = {
      proposalType: "whiteboard.update_shapes",
      targetType: "whiteboard",
      targetId: BOARD_DOC,
      data: envelope(viewId),
    };
    return write();
  }

  it("two changes on one board: its view, the oldest change named", async () => {
    const view = randomUUID();
    const oldest = await seedBoardChange(view, 90);
    await seedBoardChange(view, 60);
    const reply = await writeFilingBoardChange(view);
    const u = new URL(reply.reviewSetUrl!);
    expect(u.origin).toBe("https://pod-admin.acme.synap.live");
    expect(u.pathname).toBe(`/open/view/${view}`);
    expect(u.searchParams.get("change")).toBe(oldest);
  });

  it("negative control: changes on two boards keep the list link", async () => {
    await seedBoardChange(randomUUID(), 90);
    const reply = await writeFilingBoardChange(randomUUID());
    expect(idsOf(reply.reviewSetUrl)).toHaveLength(2);
  });
});
