/**
 * The conversation change feed's two costliest reads, on a real Postgres
 * planner (PGlite), through the code that runs them.
 *
 * synap-bridge long-polls the conversation feed for every Claude Code
 * conversation: on every wake and every fallback poll it (1) lists the
 * sessions the conversation started or works now and (2) reads their dev
 * facts (merged PRs, finished checks). Measured on the founder's pod over
 * 7-10 Dec 2026 (pg_stat_statements): (1) 443k calls at 43 ms, 10.6% of all
 * database time, each walking all 54,625 of the founder's sessions; (2) 1.6M
 * reads at 5-15 ms, 9%, the same day of dev facts walked once PER SESSION.
 *
 * 1. THE SET READ through migration 0504's expression index: before it, the
 *    read walks every session of the person; after it, both arms are index
 *    probes (`clientKeyConversationSql` on the index, the live runners'
 *    session ids on the primary key) and no session of the person is read
 *    and thrown away. The SQL explained is the statement
 *    `listConversationSessions` sends, captured at the client.
 * 2. THE DEV FACTS of the whole set in ONE read, whatever its size; a fact
 *    about a PR two sessions declared is one event, never two with one id.
 * 3. The drizzle schema declares the index on the expression the migration
 *    creates and the read renders, with no bind parameter in it.
 *
 * Cannot see: production plans and timings (re-measured on the pod after
 * deploy, session 45e0cd11), the long-poll loop itself
 * (`conversation-change-feed.pglite.test.ts`).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(
      sql: string,
      params?: unknown[],
      opts?: unknown
    ) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  /** Every statement the code under test sent, with its parameters. */
  sent: [] as Array<{ sql: string; params: unknown[] }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const query = client.query.bind(client);
  (client as unknown as { query: unknown }).query = (
    sql: string,
    params?: unknown[],
    opts?: unknown
  ) => {
    h.sent.push({ sql, params: params ?? [] });
    return query(sql, params as never, opts as never);
  };
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        focusSessions: actual.focusSessions as never,
        users: actual.users as never,
        messages: actual.messages as never,
        proposals: actual.proposals as never,
        sessionRunners: actual.sessionRunners as never,
        events: actual.events as never,
        workspaces: actual.workspaces as never,
        workspaceMembers: actual.workspaceMembers as never,
      },
    }),
  };
});

import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  focusSessions,
  clientKeyConversationSql,
  CLIENT_KEY_CONVERSATION_INDEX,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  listConversationChanges,
  listConversationSessions,
} from "../conversation-changes.js";
import { listSessionChanges } from "../session-changes.js";

const MIGRATIONS = resolve(__dirname, "../../../../../database/migrations");
const M0504 = readFileSync(
  resolve(MIGRATIONS, "0504_focus_sessions_client_key_conversation_index.sql"),
  "utf8"
);

const OWNER = "11111111-1111-4111-8111-111111111111";
const KEY_ID = "55555555-5555-4555-8555-555555555555";
const CC = "0f1e2d3c-4b5a-4968-8776-655443322110";
const OTHER_CC = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const CONVERSATION = `claude-code:${CC}`;
const keyOf = (conversation: string) => `key:${KEY_ID}|conv:${conversation}`;

/** The person's other sessions: the rows a walk reads and throws away. */
const NOISE_ROWS = 20_000;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(p: {
  clientKey?: string | null;
  outputs?: unknown[];
  minutesAgo?: number;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, metadata, criteria, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'g', 't', 'active', $3::jsonb, $4::jsonb, '[]'::jsonb, $5,
             now(), now() - make_interval(mins => $6), now())`,
    [
      id,
      OWNER,
      JSON.stringify(p.outputs ?? []),
      JSON.stringify(p.clientKey ? { clientKey: p.clientKey } : {}),
      randomUUID(),
      p.minutesAgo ?? 0,
    ]
  );
  return id;
}

async function runner(p: {
  sessionId: string;
  conversationId: string;
  secondsAgo?: number;
  state?: string;
}) {
  await q(
    `insert into session_runners (session_id, client_key, process_key, harness, conversation_id, last_seen_at, state)
     values ($1, $2, 'p', 'claude-code', $3, now() - make_interval(secs => $4), $5)`,
    [
      p.sessionId,
      keyOf(`claude-code:${p.conversationId}`),
      p.conversationId,
      p.secondsAgo ?? 5,
      p.state ?? "idle",
    ]
  );
}

const started: string[] = [];
let lane = "";

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The indexes the pod has on these two tables, before 0504.
  await h.client!.exec(`
    CREATE INDEX idx_focus_sessions_user_id ON focus_sessions (user_id);
    CREATE UNIQUE INDEX session_runners_pk ON session_runners (session_id, client_key, process_key);
    CREATE INDEX idx_session_runners_session_seen ON session_runners (session_id, last_seen_at);
  `);
  // The person's other work: no key, another conversation's key, a key that
  // names no conversation, and a subagent of this conversation (its own).
  await h.client!.exec(`
    INSERT INTO focus_sessions (id, user_id, goal, status, metadata, expected_outputs, criteria, created_at, updated_at, started_at)
      SELECT gen_random_uuid(), '${OWNER}', 'g', 'active',
             CASE g % 4
               WHEN 0 THEN '{}'::jsonb
               WHEN 1 THEN jsonb_build_object('clientKey', '${keyOf(`claude-code:${OTHER_CC}`)}')
               WHEN 2 THEN jsonb_build_object('clientKey', 'key:${KEY_ID}')
               ELSE jsonb_build_object('clientKey', '${keyOf(`claude-code-subagent:${CC}/a1/general-purpose`)}')
             END,
             '[]'::jsonb, '[]'::jsonb, now(), now() - interval '2 hours', now()
        FROM generate_series(1, ${NOISE_ROWS}) g;
  `);
  // Started by this conversation (two keys of the same person: still ours).
  started.push(await session({ clientKey: keyOf(CONVERSATION) }));
  started.push(
    await session({
      clientKey: `key:77777777-7777-4777-8777-777777777777|conv:${CONVERSATION}`,
    })
  );
  // A lane it WORKS: started under no key, a live runner of it.
  lane = await session({ clientKey: null });
  await runner({ sessionId: lane, conversationId: CC });
  // Not in the set: a runner that ended, one gone quiet, another conversation's.
  await runner({
    sessionId: await session({}),
    conversationId: CC,
    state: "ended",
  });
  await runner({
    sessionId: await session({}),
    conversationId: CC,
    secondsAgo: 3600,
  });
  await runner({ sessionId: await session({}), conversationId: OTHER_CC });
  await h.client!.exec("ANALYZE;");
}, 180_000);

afterAll(async () => {
  await h.client?.close();
});

/** The set read exactly as `listConversationSessions` sent it, explained. */
async function setReadPlan(): Promise<{ plan: string; ids: string[] }> {
  h.sent.length = 0;
  const sessions = await listConversationSessions({
    userId: OWNER,
    conversation: CONVERSATION,
  });
  const read = h.sent.filter(
    (s) => /from "focus_sessions"/.test(s.sql) && /limit/i.test(s.sql)
  );
  expect(read).toHaveLength(1);
  const r = await q<{ "QUERY PLAN": string }>(
    `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${read[0]!.sql}`,
    read[0]!.params
  );
  return {
    plan: r.rows.map((row) => row["QUERY PLAN"]).join("\n"),
    ids: sessions.map((s) => s.id),
  };
}

const removedByFilter = (plan: string) =>
  [...plan.matchAll(/Rows Removed by Filter: (\d+)/g)].reduce(
    (n, m) => n + Number(m[1]),
    0
  );

describe("the conversation's session set", () => {
  it("is what the conversation started or works now, and nothing else", async () => {
    const { ids } = await setReadPlan();
    expect(new Set(ids)).toEqual(new Set([...started, lane]));
  });

  it("before 0504: every session of the person is read and thrown away", async () => {
    const { plan } = await setReadPlan();
    expect(plan).not.toMatch(new RegExp(CLIENT_KEY_CONVERSATION_INDEX));
    expect(removedByFilter(plan)).toBeGreaterThanOrEqual(NOISE_ROWS);
  });

  it("after 0504: two index probes, no session of the person walked; re-running it is a no-op", async () => {
    await h.client!.exec(M0504);
    await h.client!.exec(M0504); // idempotent
    await h.client!.exec("ANALYZE focus_sessions;");
    const { plan, ids } = await setReadPlan();
    expect(plan).toMatch(
      new RegExp(`Bitmap Index Scan on ${CLIENT_KEY_CONVERSATION_INDEX}`)
    );
    // The runner arm: computed once, probed on the primary key.
    expect(plan).toMatch(/InitPlan/);
    expect(plan).not.toMatch(/SubPlan/);
    expect(plan).not.toMatch(/Seq Scan on focus_sessions/);
    expect(plan).not.toMatch(/idx_focus_sessions_user_id/);
    expect(removedByFilter(plan)).toBeLessThan(10);
    expect(new Set(ids)).toEqual(new Set([...started, lane]));
  });

  it("the drizzle schema declares the index on the expression the migration creates and the read renders", () => {
    const dialect = new PgDialect();
    const rendered = dialect.sqlToQuery(
      clientKeyConversationSql(focusSessions.metadata) as SQL
    );
    // Literals only: a bind parameter would not match the index under a
    // generic plan.
    expect(rendered.params).toEqual([]);
    const created = M0504.match(/ON "focus_sessions" \(\((.+)\)\);/)?.[1];
    expect(created).toBeTruthy();
    const bare = rendered.sql
      .replaceAll('"focus_sessions".', "")
      .replaceAll('"metadata"', "metadata");
    expect(bare).toBe(created);
    const declared = getTableConfig(focusSessions).indexes.find(
      (i) => i.config.name === CLIENT_KEY_CONVERSATION_INDEX
    );
    expect(declared).toBeDefined();
  });
});

describe("the dev facts of the whole set", () => {
  it("are read once for the set, and a PR two sessions declared is one event", async () => {
    const pr = (n: number) => ({
      key: `pr-backend-${n}`,
      kind: "pull_request",
      label: `backend#${n}`,
      ref: { url: `https://github.com/Synap-core/backend/pull/${n}` },
    });
    const stampedFor = await session({ clientKey: keyOf(CONVERSATION) });
    const declares = [
      await session({ clientKey: keyOf(CONVERSATION), outputs: [pr(7701)] }),
      await session({ clientKey: keyOf(CONVERSATION), outputs: [pr(7701)] }),
    ];
    const cursor = new Date(Date.now() - 1000).toISOString();
    const fact = (data: Record<string, unknown>, type: string) =>
      q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), now(), $1, gen_random_uuid()::text, 'pull_request', $2::jsonb, $3)`,
        [
          type,
          JSON.stringify({
            repo: "Synap-core/backend",
            url: `https://github.com/Synap-core/backend/pull/${data.number}`,
            title: "t",
            ingestedAt: new Date(Date.now() + 1000).toISOString(),
            ...data,
          }),
          OWNER,
        ]
      );
    await fact({ number: 7701 }, "dev.pr_merged");
    await fact({ number: 7702, sessionId: stampedFor }, "dev.pr_closed");

    // The set: the two started in the first block, the lane, and these three.
    const setSize = (
      await listConversationSessions({
        userId: OWNER,
        conversation: CONVERSATION,
      })
    ).length;
    expect(setSize).toBeGreaterThanOrEqual(6);

    h.sent.length = 0;
    const page = await listConversationChanges({
      userId: OWNER,
      conversation: CONVERSATION,
      kinds: new Set(["pr_merged", "pr_closed", "checks_finished"]),
      since: new Date(cursor),
    });
    const factReads = h.sent.filter(
      (s) => /from "events"/.test(s.sql) && /'sessionId'/.test(s.sql)
    );
    // One pre-check and one checked read for the whole set.
    expect(factReads.map((s) => /"workspaces"/.test(s.sql))).toEqual([
      false,
      true,
    ]);

    const got = page.events.map((e) => [
      e.kind,
      (e as { pr?: { number: number } }).pr?.number,
      e.session.id,
    ]);
    expect(got).toHaveLength(2);
    expect(got).toContainEqual(["pr_closed", 7702, stampedFor]);
    const merged = got.find((g) => g[0] === "pr_merged")!;
    expect(merged[1]).toBe(7701);
    expect(declares).toContain(merged[2]);
    // THE wake rule stamped on the batched events too.
    for (const e of page.events) expect(typeof e.wake).toBe("boolean");
  });
});

/**
 * The first-settled-run rule's earlier run (`firstSettledRunWhere`, finding
 * aebc5c6b, decision 7d2c2899): looked for on the subject index with its
 * three columns and, given a cursor, a constant bound
 * `PRIOR_SETTLED_RUN_LOOKBACK_DAYS` before it.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a re-run of a key settled 3 days before the cursor wakes nobody (rules
 *    out "the bound cut the earlier run that the rule needs");
 *  - a re-run whose earlier settled run is 10 days before the cursor IS
 *    reported again (the decision's stated cost, pinned so it never moves
 *    silently);
 *  - the plan probes idx_events_subject on subject_type, subject_id AND
 *    timestamp (rules out the 3.7 s plan: the bound without subject_type
 *    walks the index without its leading column).
 */
describe("the earlier settled run of a key: bounded, on the whole subject index", () => {
  const BE = "Synap-core/backend";
  const DAY = 24 * 60 * 60 * 1000;

  it("a re-run 3 days on wakes nobody; 10 days on is reported again; the plan uses all three index columns", async () => {
    await h.client!.exec(
      "CREATE INDEX IF NOT EXISTS idx_events_subject ON events (subject_type, subject_id, timestamp);"
    );
    // Other runs on the pod: the rows a probe without the subject type walks.
    await h.client!.exec(`
      INSERT INTO events (id, timestamp, type, subject_id, subject_type, data, user_id)
        SELECT gen_random_uuid(), now() - make_interval(mins => g),
               'ci.finished', 'other/repo@' || md5(g::text), 'ci_run',
               jsonb_build_object('repo', 'other/repo', 'sha', md5(g::text), 'status', 'success', 'workflow', 'CI'),
               '${OWNER}'
          FROM generate_series(1, 20000) g;
    `);
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    const cursor = new Date(Date.now() - 1000);
    const run = (sha: string, at: Date, status: string) =>
      q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), $1, 'ci.finished', $2, 'ci_run', $3::jsonb, $4)`,
        [
          at.toISOString(),
          `${BE}@${sha}`,
          JSON.stringify({
            repo: BE,
            sha,
            status,
            workflow: "devbox time-lane",
            sessionId: owner,
            ingestedAt: at.toISOString(),
          }),
          OWNER,
        ]
      );
    const near = "d".repeat(40);
    const far = "e".repeat(40);
    await run(near, new Date(cursor.getTime() - 3 * DAY), "failure");
    await run(far, new Date(cursor.getTime() - 10 * DAY), "failure");
    const after = new Date(Date.now() + 1000);
    await run(near, after, "success");
    await run(far, after, "success");
    await h.client!.exec("ANALYZE events;");

    h.sent.length = 0;
    const page = await listConversationChanges({
      userId: OWNER,
      conversation: CONVERSATION,
      kinds: new Set(["checks_finished"]),
      since: cursor,
    });
    const shas = page.events
      .filter((e) => e.kind === "checks_finished")
      .map((e) => (e as { checks?: { sha?: string } }).checks?.sha);
    expect(shas.some((s) => s && far.startsWith(s))).toBe(true);
    expect(shas.some((s) => s && near.startsWith(s))).toBe(false);

    const read = h.sent.filter(
      (s) => /from "events"/.test(s.sql) && /events"? prior/.test(s.sql)
    );
    expect(read).toHaveLength(1);
    const r = await q<{ "QUERY PLAN": string }>(
      `EXPLAIN (COSTS OFF) ${read[0]!.sql}`,
      read[0]!.params
    );
    const plan = r.rows.map((row) => row["QUERY PLAN"]).join("\n");
    // The earlier run's probe: the index condition matched on the outer
    // row's subject (the floor's probe matches a session id, not this).
    const probe = plan
      .split("\n")
      .find((l) => /Index Cond:.*subject_id = events\.subject_id/.test(l));
    expect(probe, plan).toBeDefined();
    expect(probe).toMatch(/subject_type/);
    expect(probe).toMatch(/"?timestamp"? >/);
    // And the SQL says both, checked after the plan so a plan regression
    // is what a negative control shows first.
    expect(read[0]!.sql).toMatch(
      /prior\.subject_type = "events"\."subject_type"/
    );
    expect(read[0]!.sql).toMatch(
      /prior\.timestamp > \$\d+::timestamptz - interval '7 days'/
    );
  });
});

/**
 * The FIRST read (no cursor) is bounded by the sessions' own start, less
 * `SESSION_FACT_LEAD_DAYS`, and its earlier-run probe 7 days further back:
 * a constant bound, where it planned every events chunk (17-66 ms + 96-124
 * ms a call on the founder's pod). Exact by the measured lead: a PR's first
 * fact came at most 3.03 days before its session.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a fact 3 days before the session's start is still read (rules out "the
 *    bound cut a fact the lead allows");
 *  - a fact 10 days before it is not (rules out "the first read is still
 *    unbounded");
 *  - the SQL carries the constant bound, and the earlier-run probe its own.
 */
describe("the first read of a session's dev facts: bounded by the session's start", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("reads from the session's start less 7 days, never the whole history", async () => {
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    const fact = (number: number, daysAgo: number) =>
      q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), $1, 'dev.pr_merged', gen_random_uuid()::text, 'pull_request', $2::jsonb, $3)`,
        [
          new Date(Date.now() - daysAgo * DAY).toISOString(),
          JSON.stringify({
            repo: "Synap-core/backend",
            number,
            url: `https://github.com/Synap-core/backend/pull/${number}`,
            title: "t",
            sessionId: owner,
          }),
          OWNER,
        ]
      );
    await fact(7801, 3);
    await fact(7802, 10);

    h.sent.length = 0;
    const page = await listConversationChanges({
      userId: OWNER,
      conversation: CONVERSATION,
      kinds: new Set(["pr_merged", "checks_finished"]),
    });
    const numbers = page.events
      .filter((e) => e.session.id === owner)
      .map((e) => (e as { pr?: { number: number } }).pr?.number);
    expect(numbers).toContain(7801);
    expect(numbers).not.toContain(7802);

    const read = h.sent.filter(
      (s) => /from "events"/.test(s.sql) && /events"? prior/.test(s.sql)
    );
    expect(read).toHaveLength(1);
    expect(read[0]!.sql).toMatch(/"events"\."timestamp" > \$\d+::timestamptz/);
    expect(read[0]!.sql).toMatch(
      /prior\.timestamp > \$\d+::timestamptz - interval '7 days'/
    );
  });
});

/**
 * A session's SIGNALS (`signal_raised`) on a first read (no cursor) are
 * bounded like its dev facts: from the session's start less
 * `SESSION_FACT_LEAD_DAYS`, a constant, where the read planned every events
 * chunk. A signal is raised ON the session, so after it began.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a signal 3 days before the session's start is still read (rules out
 *    "the bound cut what the lead allows");
 *  - one 10 days before it is not (rules out "the first read is still
 *    unbounded");
 *  - the SQL carries the constant bound.
 */
describe("the first read of a session's signals: bounded by the session's start", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("reads from the session's start less 7 days, never the whole history", async () => {
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    const signal = (headline: string, daysAgo: number) =>
      q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), $1, 'focus_session.signal.completed', $2, 'focus_session', $3::jsonb, $4)`,
        [
          new Date(Date.now() - daysAgo * DAY).toISOString(),
          owner,
          JSON.stringify({ signal: "stuck", headline }),
          OWNER,
        ]
      );
    await signal("three days before", 3);
    await signal("ten days before", 10);

    h.sent.length = 0;
    const page = await listConversationChanges({
      userId: OWNER,
      conversation: CONVERSATION,
      kinds: new Set(["signal_raised"]),
    });
    const headlines = page.events
      .filter((e) => e.session.id === owner && e.kind === "signal_raised")
      .map((e) => (e as { signal?: { headline: string } }).signal?.headline);
    expect(headlines).toEqual(["three days before"]);

    const read = h.sent.filter(
      (s) =>
        /from "events"/.test(s.sql) &&
        s.params.includes("focus_session.signal.completed") &&
        s.params.includes(owner)
    );
    // The pre-check and the checked read, both bounded.
    expect(read).toHaveLength(2);
    for (const r of read) {
      expect(r.sql).toMatch(/"events"\."timestamp" > \$\d+::timestamptz/);
    }
  });
});

/**
 * Rows the feed reads and reports nothing for (a run that is not a check).
 * A page of only those must still move on: the cursor stood still with
 * `hasMore`, so every wait returned at once and the fact behind them was never
 * reached.
 */
describe("dev facts that report nothing: the cursor passes them", () => {
  const BE = "Synap-core/backend";
  const LIMIT = 2;
  const KINDS = new Set(["pr_merged", "checks_finished"] as const);

  const fact = (
    owner: string,
    type: string,
    at: Date,
    data: Record<string, unknown>
  ) =>
    q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
       values (gen_random_uuid(), $1, $2, gen_random_uuid()::text, 'ci_run', $3::jsonb, $4)`,
      [
        at.toISOString(),
        type,
        JSON.stringify({
          repo: BE,
          sessionId: owner,
          ingestedAt: at.toISOString(),
          ...data,
        }),
        OWNER,
      ]
    );

  /** LIMIT + 1 successful runs of a workflow that is not a check. */
  const dropped = async (owner: string, from: number) => {
    let last = new Date(from);
    for (let i = 0; i <= LIMIT; i++) {
      last = new Date(from + i * 10);
      await fact(owner, "ci.finished", last, {
        sha: randomUUID().replaceAll("-", ""),
        status: "success",
        workflow: "GitHub Actions",
      });
    }
    return last.toISOString();
  };

  const read = async (owner: string, since: Date) => [
    await listSessionChanges({
      sessionId: owner,
      userId: OWNER,
      kinds: KINDS,
      since,
      limit: LIMIT,
    }),
    await listConversationChanges({
      userId: OWNER,
      conversation: CONVERSATION,
      kinds: KINDS,
      since,
      limit: LIMIT,
    }),
  ];

  it("reaches the fact behind limit + 1 of them", async () => {
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    // Past every fact the tests above wrote.
    const from = Date.now() + 60_000;
    await dropped(owner, from);
    const at = new Date(from + 1000);
    await fact(owner, "dev.pr_merged", at, {
      number: 7901,
      url: `https://github.com/${BE}/pull/7901`,
      title: "t",
    });

    for (const page of await read(owner, new Date(from - 1))) {
      expect(page!.events.map((e) => e.kind)).toEqual(["pr_merged"]);
      expect(page!.nextSince).toBe(at.toISOString());
      expect(page!.hasMore).toBe(false);
    }
  });

  it("with nothing behind them: no hasMore, and the cursor moves past", async () => {
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    const from = Date.now() + 120_000;
    const last = await dropped(owner, from);

    for (const page of await read(owner, new Date(from - 1))) {
      expect(page!.events).toEqual([]);
      expect(page!.hasMore).toBe(false);
      expect(page!.nextSince).toBe(last);
    }
  });
});

/**
 * The first settled run of a key wins, among the runs the feed REPORTS: a run
 * that reports nothing must not hide the check that settles after it on the
 * same PR and commit. Results heard before the rule changed stay as they were,
 * so nothing old is announced at once.
 */
describe("a run that reports nothing never hides a check's result", () => {
  const BE = "Synap-core/backend";
  const AFTER = Date.parse("2027-01-03T12:00:00.000Z");
  const BEFORE = Date.parse("2026-12-30T12:00:00.000Z");

  /** Two runs of one PR and commit, 10 ms apart, then the session's feed. */
  async function twoRuns(
    at: number,
    first: Record<string, unknown>,
    second: Record<string, unknown>
  ) {
    const owner = await session({ clientKey: keyOf(CONVERSATION) });
    const sha = randomUUID().replaceAll("-", "").padEnd(40, "0");
    for (const [i, data] of [first, second].entries()) {
      const when = new Date(at + i * 10).toISOString();
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), $1, 'ci.finished', $2, 'ci_run', $3::jsonb, $4)`,
        [
          when,
          `${BE}@${sha}`,
          JSON.stringify({
            repo: BE,
            sha,
            pr: 42,
            sessionId: owner,
            ingestedAt: when,
            status: "success",
            ...data,
          }),
          OWNER,
        ]
      );
    }
    const page = await listSessionChanges({
      sessionId: owner,
      userId: OWNER,
      kinds: new Set(["checks_finished"]),
      since: new Date(at - 1),
    });
    return page!.events.map(
      (e) => (e as { checks: { workflow: string | null } }).checks.workflow
    );
  }

  it("another workflow first: the check is still reported", async () => {
    expect(
      await twoRuns(AFTER, { workflow: "GitHub Actions" }, { workflow: "CI" })
    ).toEqual(["CI"]);
  });

  it("a draft run that passed first: the draft failure is still reported", async () => {
    const failure = { steps: [{ job: "Early tripwires", step: "a.test.ts" }] };
    expect(
      await twoRuns(
        AFTER + 1000,
        { workflow: "Draft tests", draft: true },
        { workflow: "Draft tests", draft: true, status: "failure", failure }
      )
    ).toEqual(["Draft tests"]);
  });

  it("a re-run of a check is still reported once", async () => {
    expect(
      await twoRuns(AFTER + 2000, { workflow: "CI" }, { workflow: "CI" })
    ).toEqual(["CI"]);
  });

  it("heard before the change: stays unreported, nothing old is announced", async () => {
    expect(
      await twoRuns(BEFORE, { workflow: "GitHub Actions" }, { workflow: "CI" })
    ).toEqual([]);
  });
});
