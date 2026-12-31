/**
 * THE BLOCKED FACT, driven through the real producers on PGlite: a run's end
 * report (`reportRunnerState`), the push grant (`setAgentCodePush`) and the
 * pass's refusal (`recordRunPassReason`), with `session_blocks` and the outbox
 * read back.
 *
 * Real: the session_runners migrations, 0502 (the outbox), 0572. Stubbed: the
 * database handle and the delivery after commit.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import {
  runWithCallingKey,
  runWithClientKey,
  runWithRunReport,
} from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  reportRunnerState,
  resetRunnerReportDebounce,
} from "../session-runners.js";
import { readOpenBlocks } from "../session-blocks.js";
import { setAgentCodePush } from "../../github/github-pass.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const KEY = randomUUID();
const CONV = randomUUID();

const MIGRATIONS = resolve(__dirname, "../../../../../database/migrations");
const migration = (f: string) => readFileSync(resolve(MIGRATIONS, f), "utf8");

let client: PGlite;
const q = <T>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params).then((r) => r.rows);

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, agent_ids, expected_outputs, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, OWNER, [AGENT]]
  );
  return id;
}

let pid = 1000;
const proc = () => `devbox:${++pid}:1765400000000`;

/** A worker's end report for one run of the session. */
function end(
  sessionId: string,
  o: { verdict: string; reason?: string; proc: string }
) {
  const headers: Record<string, string> = {
    "x-synap-runner": "synap-worker/1.13.3",
    "x-synap-session": sessionId,
    "x-synap-run-exit": "0",
    "x-synap-run-verdict": o.verdict,
    ...(o.reason ? { "x-synap-run-reason": encodeURIComponent(o.reason) } : {}),
  };
  return runWithCallingKey(KEY, () =>
    runWithClientKey(
      `key:${KEY}|conv:claude-code:${CONV}`,
      () =>
        runWithRunReport(
          (name) => headers[name.toLowerCase()],
          () => reportRunnerState({ personId: OWNER, agentUserId: AGENT })
        ),
      null,
      o.proc,
      "ended"
    )
  );
}

const facts = async (sessionId: string) =>
  (
    await q<{ type: string; payload: { data: Record<string, unknown> } }>(
      `select type, payload from event_outbox where subject_key = $1 order by seq`,
      [`focus_session:${sessionId}`]
    )
  ).map((r) => ({ type: r.type, data: r.payload.data }));
const types = async (sessionId: string) =>
  (await facts(sessionId)).map((f) => f.type).sort();

const RUN_ENDED = "focus_session.run_ended.completed";
const BLOCKED = "focus_session.blocked.completed";
const LIFTED = "focus_session.block_lifted.completed";
const NOT_GRANTED = "GITHUB_PUSH_NOT_GRANTED: not allowed";

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) {
    if (t === (schema.sessionRunners as unknown)) continue;
    if (t === (schema.eventOutbox as unknown)) continue;
    await client.exec(pgliteTableDdl(t));
  }
  for (const f of [
    "0342_session_runners.sql",
    "0373_session_runners_process.sql",
    "0384_session_runners_state.sql",
    "0389_session_runners_model.sql",
    "0497_session_runners_run_end.sql",
    "0510_session_runners_fence.sql",
    "0537_session_runners_verdict_reason.sql",
    "0538_session_runners_fence_actor.sql",
    "0557_session_runners_reason_code.sql",
    "0502_event_outbox.sql",
    "0572_session_blocks.sql",
  ])
    await client.exec(migration(f));
  holder.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, name, user_type, agent_type) values
      ($1, 'o@x.test', 'Owner', 'human', null),
      ($2, 'a@x.test', 'Claude', 'agent', 'claude-code')`,
    [OWNER, AGENT]
  );
});

beforeEach(() => resetRunnerReportDebounce());

describe("the blocked fact", () => {
  it("a held reason owes run_ended and blocked; repeating it owes nothing; the grant lifts it", async () => {
    const s = await session();
    const p = proc();
    await end(s, { verdict: "blocked", reason: NOT_GRANTED, proc: p });
    expect(await types(s)).toEqual([BLOCKED, RUN_ENDED]);
    const [block] = await readOpenBlocks([s]);
    expect(block).toMatchObject({
      what: "run_refused",
      why: { code: "GITHUB_PUSH_NOT_GRANTED" },
      liftedBy: "pod_admin",
      agentUserId: AGENT,
    });
    expect(block!.fix?.door).toBe("pod-admin:settings/review#github-push");

    await end(s, { verdict: "blocked", reason: NOT_GRANTED, proc: p });
    // Another run refused the same way: its end is news, the block is not.
    await end(s, { verdict: "blocked", reason: NOT_GRANTED, proc: proc() });
    expect(await types(s)).toEqual([BLOCKED, RUN_ENDED, RUN_ENDED]);
    expect(await readOpenBlocks([s])).toHaveLength(1);

    await setAgentCodePush({
      userId: OWNER,
      repos: [{ host: "github.com", repo: "Synap-core/backend" }],
    });
    // `types` sorts: "block_lifted" sorts before "blocked".
    expect(await types(s)).toEqual([LIFTED, BLOCKED, RUN_ENDED, RUN_ENDED]);
    expect(await readOpenBlocks([s])).toEqual([]);
    const lifted = (await facts(s)).find((f) => f.type === LIFTED)!;
    expect(lifted.data).toMatchObject({
      blockId: block!.id,
      cause: "door_used",
    });
  });

  it("a run that ends done lifts the session's blocks", async () => {
    const s = await session();
    await end(s, { verdict: "blocked", reason: NOT_GRANTED, proc: proc() });
    await end(s, { verdict: "done", proc: proc() });
    expect(await readOpenBlocks([s])).toEqual([]);
    expect((await facts(s)).find((f) => f.type === LIFTED)!.data).toMatchObject(
      { cause: "run_done" }
    );
  });

  it("a transient code opens nothing", async () => {
    const s = await session();
    await end(s, {
      verdict: "blocked",
      reason: "GITHUB_PASS_RATE_LIMITED: later",
      proc: proc(),
    });
    expect(await types(s)).toEqual([RUN_ENDED]);
    expect(await readOpenBlocks([s])).toEqual([]);
  });
});
