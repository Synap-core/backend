/**
 * THE REVIEW BUNDLE of one output (`review-bundle.ts`): what changed, its
 * checks, how the run went and the decision left, composed from the readers
 * the session read uses.
 *
 * Fixture: one session of OWNER with a room of 7 lines, a runner that ended
 * `done`, and two declared outputs: a CODE output (a pull request the
 * session recorded) and a POD-DATA output (a client brief, checked by one
 * criterion the person grades). Proposals claim the brief by key, by label
 * (an older proposal with no key) and by label behind a STALE key (a key no
 * slot has: the approval's rule falls back to the label); decoys name another
 * output by key under the brief's label (the key wins), or sit on another
 * session. A held-writes pack checks the proposal-name projection.
 * Everything runs on PGlite through the real readers.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    failRoom: false,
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
// The room reader, made to fail on demand: a failed section must say so.
vi.mock("../room-messages.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../room-messages.js")>();
  return {
    ...actual,
    readSessionRoom: (...args: Parameters<typeof actual.readSessionRoom>) =>
      h.failRoom
        ? Promise.reject(new Error("room down"))
        : actual.readSessionRoom(...args),
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db, focusSessions, eq, proposals } from "@synap/database";
import { extractProposalName } from "../../proposals/fingerprint.js";
import { proposalNameDataSql } from "../../proposals/proposal-name-sql.js";
import { REVIEW_ROOM_LAST, readSessionReviewBundle } from "../review-bundle.js";

const OWNER = "user-owner";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const MINE = randomUUID();
const ELSEWHERE = randomUUID();
const CH = randomUUID();
const PR_URL = "https://github.com/Synap-core/backend/pull/42";
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

const P = {
  pendingByKey: randomUUID(),
  approvedByLabel: randomUUID(),
  otherOutput: randomUUID(),
  staleKeyByLabel: randomUUID(),
  heldPack: randomUUID(),
  otherSession: randomUUID(),
};

async function insertSession(id: string, channelId: string | null) {
  const mine = id === MINE;
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, title, goal, status, expected_outputs, criteria, metadata, origin, channel_id, created_at, updated_at, started_at)
     values ($1, $2, null, null, 'Pricing page', 'Ship the Team tier', 'active', $3::jsonb, $4::jsonb, '{}'::jsonb, 'human', $5, now() - interval '3 hours', now(), now() - interval '3 hours')`,
    [
      id,
      OWNER,
      JSON.stringify(
        mine
          ? [
              {
                key: "pr-backend-42",
                kind: "pull_request",
                label: "backend#42 Team tier",
                ref: { url: PR_URL },
              },
              { key: "brief", kind: "document", label: "Client brief" },
              {
                key: "check-brief",
                kind: "criterion",
                label: "Check: The brief names the price",
                criterionKey: "brief-names-price",
                outputKey: "brief",
                owner: "human",
                status: "pending",
                blockedReason: "decision",
                owedSince: minutesAgo(30).toISOString(),
              },
            ]
          : [{ key: "brief", kind: "document", label: "Client brief" }]
      ),
      JSON.stringify(
        mine
          ? [
              {
                key: "brief-names-price",
                statement: "The brief names the price",
                check: { kind: "human" },
                outputKey: "brief",
              },
            ]
          : []
      ),
      channelId,
    ]
  );
}

async function proposal(
  id: string,
  sessionId: string,
  status: "pending" | "approved",
  data: Record<string, unknown>,
  ago: number
) {
  const at = minutesAgo(ago).toISOString();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, created_by, created_at, updated_at)
     values ($1, 'document', $2, 'create', ('{"actsWithAccountOf":null}'::jsonb || $3::jsonb), $4, $5, $6, $7, $7)`,
    [id, randomUUID(), JSON.stringify(data), status, sessionId, OWNER, at]
  );
}

async function rowOf(id: string) {
  const [row] = await db
    .select()
    .from(focusSessions)
    .where(eq(focusSessions.id, id));
  return row!;
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, created_at, updated_at)
     values ($1, $2, null, 'ai_thread', now(), now())`,
    [CH, OWNER]
  );
  await insertSession(MINE, CH);
  await insertSession(ELSEWHERE, null);
  // 7 room lines, oldest first: "line 0" .. "line 6".
  for (let i = 0; i < 7; i++) {
    await q(
      `insert into messages (id, channel_id, role, author_type, user_id, content, timestamp, ephemeral, hash, previous_hash)
       values ($1, $2, 'user', 'human', $3, $4, $5, false, 'h', '')`,
      [randomUUID(), CH, OWNER, `line ${i}`, minutesAgo(60 - i).toISOString()]
    );
  }
  // The run that did the work: ended, verdict done.
  await q(
    `insert into session_runners (session_id, client_key, user_id, harness, conversation_id, process_key, state, state_since, state_reported_at, model, provider, exit_code, verdict, first_seen_at, last_seen_at)
     values ($1, 'key:k|conv:claude-code:c1', $2, 'claude-code', 'c1', '', 'ended', now() - interval '10 minutes', now() - interval '10 minutes', 'claude-opus', 'anthropic', '0', 'done', now() - interval '2 hours', now() - interval '10 minutes')`,
    [MINE, OWNER]
  );
  // Claims the brief by KEY (pending) and by LABEL (approved, no key).
  await proposal(
    P.pendingByKey,
    MINE,
    "pending",
    {
      expectedKey: "brief",
      expectedLabel: "Client brief",
      data: { title: "Client brief v2" },
    },
    5
  );
  await proposal(
    P.approvedByLabel,
    MINE,
    "approved",
    { expectedLabel: "  client BRIEF ", data: { title: "Client brief v1" } },
    50
  );
  // A stale key (no slot has it) with the brief's label: the label names it.
  await proposal(
    P.staleKeyByLabel,
    MINE,
    "pending",
    {
      expectedKey: "not-a-slot",
      expectedLabel: "Client brief",
      data: { title: "Client brief v3" },
    },
    3
  );
  // Decoys: the PR's key under the brief's label (the key wins), another session.
  await proposal(
    P.otherOutput,
    MINE,
    "pending",
    {
      expectedKey: "pr-backend-42",
      expectedLabel: "Client brief",
      data: { title: "Something else" },
    },
    4
  );
  await proposal(
    P.otherSession,
    ELSEWHERE,
    "pending",
    { expectedKey: "brief", data: { title: "Elsewhere" } },
    2
  );
  // An agent's held-writes pack: named from its own fields, not a payload.
  await proposal(
    P.heldPack,
    ELSEWHERE,
    "pending",
    {
      day: "2026-12-15",
      agentUserId: "agent-1",
      agentName: "Claude Code",
      deferredWrites: [
        {
          ref: "w1",
          action: "create",
          subjectType: "entity",
          data: { title: "A note" },
        },
      ],
    },
    1
  );
  // A flat payload (no nested `data`) and an envelope `targetName`.
  await proposal(
    randomUUID(),
    ELSEWHERE,
    "pending",
    { name: "Flat name", label: "ignored" },
    1
  );
  await proposal(
    randomUUID(),
    ELSEWHERE,
    "pending",
    { targetName: "The target", data: { title: "Not this" } },
    1
  );
});

describe("review bundle of one output", () => {
  it("a code output: its pull request, no proposals, the run and the room", async () => {
    const b = await readSessionReviewBundle(
      await rowOf(MINE),
      "pr-backend-42",
      { userId: OWNER, database: db }
    );
    if (!b) throw new Error("no bundle");
    expect(b.output).toMatchObject({
      key: "pr-backend-42",
      label: "backend#42 Team tier",
      reviewKind: "code",
    });
    if (b.changed.workUnits.status !== "ok") throw new Error("work units");
    expect(b.changed.workUnits.total).toBe(1);
    expect(b.changed.workUnits.items[0]).toMatchObject({
      key: "pr-backend-42",
      url: PR_URL,
    });
    // The proposal claiming the PR's key is its own; none claims it by label.
    if (b.changed.proposals.status !== "ok") throw new Error("proposals");
    expect(b.changed.proposals.items.map((p) => p.id)).toEqual([P.otherOutput]);
    expect(b.checks.criteria).toEqual({ status: "ok", items: [] });
    // The session-wide check jobs are the bundle's `gates` (a read, never absent).
    expect(["ok", "unavailable"]).toContain(b.checks.gates.status);
    if (b.decision.owed.status !== "ok") throw new Error("owed");
    expect(b.decision.owed.items).toEqual([]);
    // The run, as its runner said.
    if (b.run.latest.status !== "ok") throw new Error("run");
    expect(b.run.latest.run).toMatchObject({
      harness: "claude-code",
      verdict: "done",
      exitCode: "0",
      model: "claude-opus",
      provider: "anthropic",
    });
    // The room's newest lines, newest first, and that there is more.
    if (b.run.room.status !== "ok") throw new Error("room");
    expect(b.run.room.last).toHaveLength(REVIEW_ROOM_LAST);
    expect(b.run.room.last[0]!.text).toBe("line 6");
    expect(b.run.room.hasMore).toBe(true);
    expect(b.run.completion).toBeNull();
  });

  it("a pod-data output: the proposals that claim it, pending first, and its checks", async () => {
    const b = await readSessionReviewBundle(await rowOf(MINE), "brief", {
      userId: OWNER,
      database: db,
    });
    if (!b) throw new Error("no bundle");
    expect(b.output).toMatchObject({
      key: "brief",
      label: "Client brief",
      reviewKind: "pod_data",
    });
    expect(b.changed.workUnits).toEqual({ status: "ok", total: 0, items: [] });
    // By key, by label (no key), by label behind a stale key; never the PR's
    // key under the brief's label, nor another session. Pending first, newest
    // first within.
    if (b.changed.proposals.status !== "ok") throw new Error("proposals");
    expect(b.changed.proposals.total).toBe(3);
    expect(b.changed.proposals.truncated).toBe(false);
    expect(b.changed.proposals.items.map((p) => p.id)).toEqual([
      P.staleKeyByLabel,
      P.pendingByKey,
      P.approvedByLabel,
    ]);
    // What Approve does: the pending ones, titles imperative and named.
    if (b.decision.pending.status !== "ok") throw new Error("pending");
    expect(b.decision.pending.total).toBe(2);
    expect(b.decision.pending.items.map((p) => p.id)).toEqual([
      P.staleKeyByLabel,
      P.pendingByKey,
    ]);
    expect(b.decision.pending.items[1]!.title).toContain("Client brief v2");
    // The criterion that checks it, and the grade owed on it.
    if (b.checks.criteria.status !== "ok") throw new Error("criteria");
    expect(b.checks.criteria.items.map((c) => c.key)).toEqual([
      "brief-names-price",
    ]);
    if (b.decision.owed.status !== "ok") throw new Error("owed");
    expect(b.decision.owed.items.map((i) => i.key)).toEqual(["check-brief"]);
  });

  it("an output the session does not declare, or an input slot, has no bundle", async () => {
    for (const key of ["nope", "check-brief"]) {
      expect(
        await readSessionReviewBundle(await rowOf(MINE), key, {
          userId: OWNER,
          database: db,
        })
      ).toBeNull();
    }
  });

  it("the proposal-name projection reads the same name as the whole payload", async () => {
    const rows = await db
      .select({
        id: proposals.id,
        data: proposals.data,
        nameData: proposalNameDataSql(),
      })
      .from(proposals);
    expect(rows.length).toBeGreaterThanOrEqual(8);
    for (const r of rows) {
      expect({ id: r.id, name: extractProposalName(r.nameData) }).toEqual({
        id: r.id,
        name: extractProposalName(r.data),
      });
    }
    // Not vacuous: the pack is named from its own fields.
    const pack = rows.find((r) => r.id === P.heldPack)!;
    expect(extractProposalName(pack.nameData)).toContain("Claude Code");
  });

  it("a failed room read is said unavailable; the other sections still answer", async () => {
    h.failRoom = true;
    try {
      const b = await readSessionReviewBundle(await rowOf(MINE), "brief", {
        userId: OWNER,
        database: db,
      });
      if (!b) throw new Error("no bundle");
      expect(b.run.room.status).toBe("unavailable");
      expect(b.changed.proposals.status).toBe("ok");
      expect(b.run.latest.status).toBe("ok");
    } finally {
      h.failRoom = false;
    }
  });

  it("a failed proposals read is said unavailable, never an empty list", async () => {
    await q(`alter table proposals rename to proposals_gone`);
    try {
      const b = await readSessionReviewBundle(await rowOf(MINE), "brief", {
        userId: OWNER,
        database: db,
      });
      if (!b) throw new Error("no bundle");
      expect(b.changed.proposals.status).toBe("unavailable");
      expect(b.decision.pending.status).toBe("unavailable");
      // The room and the run do not read proposals: they still answer.
      expect(b.run.room.status).toBe("ok");
      expect(b.run.latest.status).toBe("ok");
    } finally {
      await q(`alter table proposals_gone rename to proposals`);
    }
  });
});
