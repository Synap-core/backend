/**
 * Unanswered requests END (founder-validated plan W5, 7 Dec 2026; reports
 * b429e0 "the queue grows with no aging" and bf70fc). Before, an ordinary
 * pending request never aged: 209 were pending on 4 Dec, the oldest from
 * 2 Nov.
 *
 * SEAM: the REAL 6-hourly expiry pass (`expireLapsedProposals`, the one job
 * that already retires lapsed requests) and its REAL SQL on PGlite; only the
 * room post, the bell rows and the blob store are stubbed. Each row rules a
 * wrong rule out:
 *  - a record update filed 20 days ago, untouched: EXPIRED with the end
 *    reason `lapsed`, nobody named, and one line in its job's room (rules out
 *    "never ages" and "ends silently");
 *  - a message to send outside filed 20 days ago: EXPIRED too (it never
 *    goes to Review later, but it does end);
 *  - the same update filed 13 days ago: kept (rules out a shorter clock);
 *  - filed 20 days ago but set aside until 5 days ago, or until tomorrow:
 *    kept (rules out "from filing only": a Later restarts the clock);
 *  - filed 20 days ago but revised 2 days ago: kept (a revision is a touch);
 *  - a stage gate, an access request and a merge question filed 20 days
 *    ago: kept (rules out "every pending row": a gate waits for its answer,
 *    access and merge keep their own rules);
 *  - an approved row of 20 days: untouched (rules out "any status");
 *  - a guest's submission to a public form filed 20 days ago, its own
 *    retention not yet over: kept (rules out "a guest's answers end before
 *    the form's retention").
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  roomLines: [] as Array<{ sessionId: string; content: string; key: string }>,
  /** A row revised by someone between the sweep's read and its write. */
  raceId: null as string | null,
  /** How many pages the sweep asked about; past `maxPages` it is looping. */
  pages: 0,
  maxPages: null as number | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    // Its own scan, its own suite (#1081).
    expireOrphanedStageGates: async () => [],
  };
});
vi.mock("../../utils/store-entity-source-blob.js", () => ({
  discardProposalSourceBlob: vi.fn(async () => undefined),
}));
vi.mock(
  "../../notifications/mark-proposal-notifications-actioned.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    markProposalNotificationsActioned: vi.fn(),
  })
);
// The sweep's one call between its read and its write: a revision lands there.
vi.mock("./proposal-waits.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./proposal-waits.js")>();
  return {
    ...actual,
    resolveProposalWaits: async (
      ...args: Parameters<typeof actual.resolveProposalWaits>
    ) => {
      if (h.maxPages !== null && ++h.pages > h.maxPages)
        throw new Error("the sweep read the same page again");
      if (h.raceId)
        await h.client!.query(
          `update proposals set updated_at = updated_at + interval '1 second',
             revision_history = '[{"at":"2026-12-07T11:00:00.000Z"}]'::jsonb
           where id = $1`,
          [h.raceId]
        );
      return actual.resolveProposalWaits(...args);
    },
  };
});
vi.mock("../playbooks/stage-child.js", () => ({
  roomLine: vi.fn(
    async (session: { id: string }, content: string, key: string) => {
      h.roomLines.push({ sessionId: session.id, content, key });
      return "message-1";
    }
  ),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  expireLapsedProposals,
  expireUnansweredRequests,
  UNANSWERED_PAGE,
  unansweredRoomLine,
} from "./expire-lapsed-proposals.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary ? " primary key" : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "revision_history"
          ? " default '[]'"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const NOW = new Date("2026-12-07T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const OWNER = randomUUID();
const AGENT = randomUUID();
const SESSION = randomUUID();
const CHANNEL = randomUUID();
const FORM_ACTOR = randomUUID();
/** A job whose run is paused, waiting on the person. */
const PARKED_SESSION = randomUUID();

async function request(opts: {
  filedDaysAgo: number;
  proposalType?: string;
  targetType?: string;
  status?: string;
  revisedDaysAgo?: number;
  agentUserId?: string;
  sessionId?: string | null;
  expiresInDays?: number;
}): Promise<string> {
  const id = randomUUID();
  const revisions =
    opts.revisedDaysAgo === undefined
      ? []
      : [{ at: daysAgo(opts.revisedDaysAgo).toISOString(), by: OWNER }];
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data,
       created_by, agent_user_id, subject_user_id, session_id, revision_history, created_at, expires_at)
     values ($1, $2, $3, $4, 'target-1', '{"actsWithAccountOf":null}'::jsonb, $5, $5, $6, $7, $8::jsonb, $9, $10)`,
    [
      id,
      opts.status ?? "pending",
      opts.proposalType ?? "update",
      opts.targetType ?? "entity",
      opts.agentUserId ?? AGENT,
      OWNER,
      opts.sessionId === undefined ? SESSION : opts.sessionId,
      JSON.stringify(revisions),
      daysAgo(opts.filedDaysAgo),
      opts.expiresInDays === undefined ? null : daysAgo(-opts.expiresInDays),
    ]
  );
  return id;
}

async function setAside(id: string, until: Date): Promise<void> {
  await q(
    `insert into proposal_snoozes (proposal_id, user_id, snoozed_until) values ($1, $2, $3)`,
    [id, OWNER, until]
  );
}

const rowOf = async (id: string) =>
  (
    await q<{
      status: string;
      data: { ended?: { reason: string; by: string } };
    }>(`select status, data from proposals where id = $1`, [id])
  ).rows[0]!;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x.test', 'human')`,
    [OWNER]
  );
  // A public form's actor: the forms door writes `form:<id>` as its type.
  await q(
    `insert into users (id, email, user_type, agent_type) values ($1, 'f@x.test', 'agent', 'form:contact')`,
    [FORM_ACTOR]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, $2, 'Draft the follow-ups', 'active', $3)`,
    [SESSION, OWNER, CHANNEL]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, $2, 'Wait for the answer', 'active', $3)`,
    [PARKED_SESSION, OWNER, randomUUID()]
  );
  await q(
    `insert into playbook_runs (id, session_id, status) values ($1, $2, 'waiting_on_you')`,
    [randomUUID(), PARKED_SESSION]
  );
}, 120_000);

describe("unanswered requests end after 14 days (plan W5)", () => {
  it("the expiry pass ends the untouched ones, keeps every other, and tells the job's room", async () => {
    const old = await request({ filedDaysAgo: 20 });
    const send = await request({
      filedDaysAgo: 20,
      proposalType: "messaging.external.send",
      targetType: "channel",
    });
    const fresh = await request({ filedDaysAgo: 13 });
    const backFromLater = await request({ filedDaysAgo: 20 });
    await setAside(backFromLater, daysAgo(5));
    const stillLater = await request({ filedDaysAgo: 20 });
    await setAside(stillLater, new Date(NOW.getTime() + 86_400_000));
    const revised = await request({ filedDaysAgo: 20, revisedDaysAgo: 2 });
    const gate = await request({
      filedDaysAgo: 20,
      proposalType: "playbook.stage_gate",
      targetType: "focus_session",
    });
    const access = await request({
      filedDaysAgo: 20,
      proposalType: "join",
      targetType: "workspace",
    });
    const merge = await request({ filedDaysAgo: 20, proposalType: "merge" });
    const decided = await request({ filedDaysAgo: 20, status: "approved" });
    // The form keeps answers 30 days: 20 days in, its own clock still runs.
    const guest = await request({
      filedDaysAgo: 20,
      proposalType: "create",
      agentUserId: FORM_ACTOR,
      sessionId: null,
      expiresInDays: 10,
    });

    const result = await expireLapsedProposals(NOW);

    for (const id of [old, send]) {
      const row = await rowOf(id);
      expect(row.status, id).toBe("expired");
      expect(row.data.ended).toMatchObject({ reason: "lapsed", by: "system" });
    }
    for (const id of [
      fresh,
      backFromLater,
      stillLater,
      revised,
      gate,
      access,
      merge,
      guest,
    ]) {
      expect((await rowOf(id)).status, id).toBe("pending");
    }
    expect((await rowOf(decided)).status).toBe("approved");
    expect(result.expired).toBeGreaterThanOrEqual(2);

    // Never silently: ONE line in the room of the job it was filed in. The
    // send is its person's own: a room is read by more than them, so it is
    // not counted there.
    expect(h.roomLines).toEqual([
      {
        sessionId: SESSION,
        content: unansweredRoomLine(1),
        key: `unanswered-requests:${SESSION}:2026-12-07`,
      },
    ]);
    expect(unansweredRoomLine(2)).toBe(
      "2 requests filed here ended: nobody decided them in 14 days. File again if you still need them."
    );
    expect(unansweredRoomLine(1)).toBe(
      "1 request filed here ended: nobody decided it in 14 days. File again if you still need it."
    );
  });

  it("never ends a request a job waits on, nor one revised between the read and the write (decision 15d8816a)", async () => {
    const plain = await request({ filedDaysAgo: 21 });
    const waited = await request({
      filedDaysAgo: 21,
      sessionId: PARKED_SESSION,
    });
    const raced = await request({ filedDaysAgo: 21 });
    h.raceId = raced;
    try {
      await expireLapsedProposals(NOW);
    } finally {
      h.raceId = null;
    }
    expect((await rowOf(plain)).status).toBe("expired");
    expect((await rowOf(waited)).status).toBe("pending");
    expect((await rowOf(raced)).status).toBe("pending");
  });

  it("reads in pages: every ended request past one page still ends", async () => {
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, revision_history, created_at)
       select gen_random_uuid(), 'pending', 'update', 'entity', 'target-1', '{"actsWithAccountOf":null}'::jsonb,
         $1, $1, $2, null, '[]'::jsonb, $3
       from generate_series(1, $4::int)`,
      [AGENT, OWNER, daysAgo(30), UNANSWERED_PAGE + 1]
    );
    await expireLapsedProposals(NOW);
    const left = await q<{ n: number }>(
      `select count(*)::int as n from proposals
       where status = 'pending' and created_at = $1`,
      [daysAgo(30)]
    );
    expect(left.rows[0]!.n).toBe(0);
  });

  // Review 8a3cf0d7: the cursor was a JS Date (ms) on a µs column. Rows filed
  // in one transaction share one µs instant; when a whole page of them is KEPT
  // (a job waits on each), a ms cursor sorts below them all and the same page
  // comes back forever. Rules out any cursor coarser than the column.
  it("pages past a full page of kept requests sharing one microsecond, and ends", async () => {
    const SAME_INSTANT = "2026-11-01T12:00:00.123456Z";
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, revision_history, created_at)
       select gen_random_uuid(), 'pending', 'update', 'entity', 'target-1', '{"actsWithAccountOf":null}'::jsonb,
         $1, $1, $2, $3, '[]'::jsonb, $4::timestamptz
       from generate_series(1, $5::int)`,
      [AGENT, OWNER, PARKED_SESSION, SAME_INSTANT, UNANSWERED_PAGE + 1]
    );
    const after = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data,
         created_by, agent_user_id, subject_user_id, session_id, revision_history, created_at)
       values ($1, 'pending', 'update', 'entity', 'target-1', '{"actsWithAccountOf":null}'::jsonb,
         $2, $2, $3, null, '[]'::jsonb, '2026-11-01T12:00:00.123999Z')`,
      [after, AGENT, OWNER]
    );
    h.pages = 0;
    h.maxPages = 5;
    try {
      await expireUnansweredRequests(NOW);
    } finally {
      h.maxPages = null;
    }
    expect(h.pages).toBeLessThanOrEqual(3);
    expect((await rowOf(after)).status).toBe("expired");
    const kept = await q<{ n: number }>(
      `select count(*)::int as n from proposals
       where status = 'pending' and created_at = $1::timestamptz`,
      [SAME_INSTANT]
    );
    expect(kept.rows[0]!.n).toBe(UNANSWERED_PAGE + 1);
  });

  // Review 8a3cf0d7: the sweep and the end date every door stamps are one
  // clock (`unansweredEndsAt`): a Later counts for both.
  it("a request back from a Later ends on the date its fate says, not before", async () => {
    const { proposalFateFields, newestSetAsideUntil } =
      await import("./proposal-fate.js");
    const id = await request({ filedDaysAgo: 25, sessionId: null });
    await setAside(id, daysAgo(10));
    const later = await newestSetAsideUntil([id]);
    const row = (
      await q<{ created_at: Date; proposal_type: string; target_type: string }>(
        `select created_at, proposal_type, target_type from proposals where id = $1`,
        [id]
      )
    ).rows[0]!;
    const fateAt = (now: Date) =>
      proposalFateFields(
        {
          status: "pending",
          proposalType: row.proposal_type,
          targetType: row.target_type,
          createdAt: row.created_at,
          lastSetAsideUntil: later.get(id) ?? null,
        },
        now
      ).fate;
    const endsAt = (fateAt(NOW) as { endsAt?: string } | undefined)?.endsAt;
    expect(endsAt).toBe(
      new Date(daysAgo(10).getTime() + 14 * 86_400_000).toISOString()
    );
    // Day 24 after filing: back 4 days from Later, the fate's date is ahead.
    await expireUnansweredRequests(NOW);
    expect((await rowOf(id)).status).toBe("pending");
    // Just past the fate's date: the sweep ends it.
    await expireUnansweredRequests(new Date(Date.parse(endsAt!) + 1000));
    expect((await rowOf(id)).status).toBe("expired");
  });
});
