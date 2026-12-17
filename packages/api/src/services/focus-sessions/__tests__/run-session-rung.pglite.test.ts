/**
 * Rung 1b of `resolveWorkSession` (decision D4 a64f5801, finding 5913b741):
 * a write from a run a worker launched is filed in the session that run
 * works, read back out of PGlite with every schema table.
 *
 * The case: Hermes, a program engine, worked session 315206f2 and its files
 * landed in 972e0c2a, a receipt auto-opened for its MCP client (Hermes reaches
 * the pod through its own MCP setup, so its client key carries only the
 * session id the pod minted, never a conversation it named).
 *
 * Asserted:
 *   - such a client with ONE live worker-claimed run of its agent files there,
 *     over the receipt the pod auto-opened for it, and the MCP door reports
 *     it (`via: "run"`);
 *   - an explicit `sessionId` still wins;
 *   - a run whose MCP config names its session (`X-Synap-Session`, a Claude
 *     run) files there, even from a named conversation; a session that is not
 *     the caller's person's is ignored;
 *   - never guessed: a conversation the client named (interactive Claude
 *     Code) is not filed in the agent's run; nor with two live runs, an ended
 *     run, a run past the live window, or a row no worker claimed.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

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

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { runWithClientKey, runWithRunReport } from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { resolveWorkSession } from "../resolve-work-session.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER_PERSON = "99999999-9999-4999-8999-999999999999";
/** Hermes, the program agent. */
const HERMES = "22222222-2222-4222-8222-222222222222";
const KEY = "44444444-4444-4444-8444-444444444444";
/** What Hermes's MCP client is keyed as: the session id the pod minted. */
const HERMES_CLIENT = `key:${KEY}|conv:${randomUUID()}`;
/** An interactive conversation of the same agent identity. */
const NAMED_CLIENT = `key:${KEY}|conv:claude-code:${randomUUID()}`;

let client: PGlite;
const q = <T>(sql: string, params?: unknown[]) => client.query<T>(sql, params);

const HANDED = randomUUID();
const SECOND = randomUUID();
const RECEIPT = randomUUID();
const NAMED = randomUUID();
const FOREIGN = randomUUID();

async function session(
  id: string,
  opts: { user?: string; metadata?: Record<string, unknown> } = {}
) {
  await q(
    `insert into focus_sessions (id, user_id, goal, status, agent_ids, metadata, started_at, created_at, updated_at, expected_outputs)
     values ($1, $2, 'g', 'active', $3, $4::jsonb, now(), now(), now(), '[]'::jsonb)`,
    [id, opts.user ?? OWNER, [HERMES], JSON.stringify(opts.metadata ?? {})]
  );
}

/** A runner row of Hermes on `sessionId`, as a worker's claim writes it. */
async function run(
  sessionId: string,
  opts: { epoch?: number | null; state?: string; seenSecondsAgo?: number } = {}
) {
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, run_epoch, launched_by, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, 'hermes', $6, $7, $8, $9, 'worker', now(), now() - make_interval(secs => $10))`,
    [
      sessionId,
      `key:${KEY}|conv:hermes:${sessionId}`,
      OWNER,
      HERMES,
      KEY,
      sessionId,
      `hermes:${Math.floor(Math.random() * 1e6)}:1765900000000`,
      opts.state ?? "busy",
      opts.epoch === undefined ? 1 : opts.epoch,
      opts.seenSecondsAgo ?? 5,
    ]
  );
}

const resolveAs = (
  clientKey: string,
  extra: { explicitSessionId?: string; headers?: Record<string, string> } = {}
) =>
  runWithClientKey(clientKey, () =>
    runWithRunReport(
      (name) => extra.headers?.[name.toLowerCase()],
      () =>
        resolveWorkSession({
          userId: OWNER,
          agentUserId: HERMES,
          explicitSessionId: extra.explicitSessionId,
        })
    )
  );

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  holder.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'p@x.test', 'Person', 'human'),
      ($2, 'h@x.test', 'Hermes', 'agent'),
      ($3, 'o@x.test', 'Other', 'human')`,
    [OWNER, HERMES, OTHER_PERSON]
  );
  await session(HANDED);
  await session(SECOND);
  await session(NAMED);
  await session(FOREIGN, { user: OTHER_PERSON });
  // The receipt the pod auto-opened for Hermes's MCP client (972e0c2a).
  await session(RECEIPT, {
    metadata: { clientKey: HERMES_CLIENT, autoOpened: true },
  });
});

beforeEach(async () => {
  await q(`delete from session_runners`);
});

afterAll(async () => {
  await client?.close();
});

describe("a worker-launched run's writes land in the session it works", () => {
  it("a client with no conversation of its own and ONE live run of its agent: that run's session, over its receipt", async () => {
    // Without a run, the receipt answers (the bug's shape).
    expect(await resolveAs(HERMES_CLIENT)).toMatchObject({
      sessionId: RECEIPT,
      source: "client",
    });
    await run(HANDED);
    expect(await resolveAs(HERMES_CLIENT)).toMatchObject({
      sessionId: HANDED,
      source: "run",
    });
    // A per-call run (no conversation at all) too.
    expect(await resolveAs(`key:${KEY}|call:${randomUUID()}`)).toMatchObject({
      sessionId: HANDED,
      source: "run",
    });
  });

  it("an explicit sessionId still wins", async () => {
    await run(HANDED);
    expect(
      await resolveAs(HERMES_CLIENT, { explicitSessionId: SECOND })
    ).toMatchObject({ sessionId: SECOND, source: "explicit" });
  });

  it("a run that names its session (X-Synap-Session) files there, even from a named conversation; never another person's", async () => {
    expect(
      await resolveAs(NAMED_CLIENT, { headers: { "x-synap-session": NAMED } })
    ).toMatchObject({ sessionId: NAMED, source: "run" });
    const foreign = await resolveAs(NAMED_CLIENT, {
      headers: { "x-synap-session": FOREIGN },
    });
    expect(foreign.sessionId).not.toBe(FOREIGN);
    expect(foreign.source).not.toBe("run");
  });

  it("never guessed: a named conversation, two live runs, an ended run, a stale run, an unclaimed row", async () => {
    await run(HANDED);
    expect((await resolveAs(NAMED_CLIENT)).source).not.toBe("run");

    await run(SECOND);
    expect((await resolveAs(HERMES_CLIENT)).source).not.toBe("run");

    await q(`delete from session_runners`);
    await run(HANDED, { state: "ended" });
    expect((await resolveAs(HERMES_CLIENT)).source).not.toBe("run");

    await q(`delete from session_runners`);
    await run(HANDED, { seenSecondsAgo: 24 * 3600 });
    expect((await resolveAs(HERMES_CLIENT)).source).not.toBe("run");

    await q(`delete from session_runners`);
    await run(HANDED, { epoch: null });
    expect((await resolveAs(HERMES_CLIENT)).source).not.toBe("run");
  });
});
