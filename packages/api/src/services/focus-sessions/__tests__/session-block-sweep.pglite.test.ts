/**
 * THE BLOCKS A CLOCK RAISES OR LIFTS, on PGlite with every @synap/database
 * table: never started (raised past the bound, on the card with its why and
 * door, lifted by a run), AI unavailable (lifted when the session leaves its
 * AI hold), and the access block's card. A second tick changes nothing.
 *
 * Real: the nobody-running rule, the block door, the outbox (0502) and the
 * blocks (0572). Stubbed: the database handle and the delivery after commit.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    getDb: async () => holder.db,
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle() {
        return null;
      }
    },
  };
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
  setSessionStatus,
} from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
  waitsUniqueIndexDdl,
} from "../../../__tests__/pglite-ddl.js";
import { PULL_LIVE_WINDOW_MS } from "../../agent-presence.js";
import { NOBODY_RUNNING_AFTER_MS } from "../../agent-dispatch/nobody-running.js";
import { raiseAccessBlock } from "../../access-requests/access-block.js";
import { listSessionsWaitingOnYouToRun } from "../../signals/permission-sessions.js";
import { signalFromPermissionSession } from "../../signals/needs-you-union.js";
import { sweepSessionBlocks } from "../session-block-sweep.js";
import { openSessionBlock, readOpenBlocks } from "../session-blocks.js";
import { stampSessionRunner } from "../session-runners.js";

const OWNER = randomUUID();
const W = randomUUID();
const DEVBOX = randomUUID();
/** On DEVBOX; its worker last served it two hours ago: nothing runs it. */
const AGENT = randomUUID();
const KEY = randomUUID();

const MIGRATIONS = resolve(__dirname, "../../../../../database/migrations");

let client: PGlite;
const q = <T>(sql: string, params: unknown[] = []) =>
  client.query<T>(sql, params).then((r) => r.rows);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A session handed to the agent `handedAgoMs` ago, with its room. */
async function handed(
  handedAgoMs: number,
  agentIds: string[] = [AGENT]
): Promise<{ id: string; channelId: string }> {
  const id = randomUUID();
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at) values ($1, $2, 'group', 'Room', now(), now())`,
    [channelId, OWNER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, agent_ids, expected_outputs, metadata, channel_id, started_at, created_at, updated_at)
     values ($1, $2, $3, 'Ship billing', 'Ship billing', 'active', 'user', $4::text[], '[]'::jsonb, '{}'::jsonb, $5, $6, $6, now())`,
    [id, OWNER, W, agentIds, channelId, ago(handedAgoMs)]
  );
  return { id, channelId };
}

const LONG_AGO = NOBODY_RUNNING_AFTER_MS + 60_000;

const factsOf = async (sessionId: string) =>
  (
    await q<{ type: string }>(
      `select type from event_outbox
        where subject_key = $1 and type like 'focus_session.block%'
        order by seq`,
      [`focus_session:${sessionId}`]
    )
  ).map((r) => r.type);

const causeOf = async (sessionId: string) =>
  (
    await q<{ lifted_cause: string | null }>(
      `select lifted_cause from session_blocks where session_id = $1`,
      [sessionId]
    )
  ).map((r) => r.lifted_cause);

const cardOf = async (sessionId: string) => {
  const { sessions } = await listSessionsWaitingOnYouToRun({ userId: OWNER });
  const row = sessions.find((s) => s.id === sessionId);
  return row ? signalFromPermissionSession(row) : null;
};

const BLOCKED = "focus_session.blocked.completed";
const LIFTED = "focus_session.block_lifted.completed";

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) {
    if (t === (schema.eventOutbox as unknown)) continue;
    if (t === (schema.sessionBlocks as unknown)) continue;
    await client.exec(pgliteTableDdl(t));
  }
  for (const f of ["0502_event_outbox.sql", "0572_session_blocks.sql"])
    await client.exec(readFileSync(resolve(MIGRATIONS, f), "utf8"));
  await client.exec(waitsUniqueIndexDdl());
  holder.db = drizzle(client, { schema });

  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, owner_id, name, workspace_type) values ($1, $2, 'Content OS', 'personal')`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), W, OWNER]
  );
  const agent = (
    id: string,
    name: string,
    agentType: string,
    host: string | null
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id) values ($1, $2, $3, 'agent', $4, $5, $6)`,
      [id, `${id}@x.test`, name, agentType, OWNER, host]
    );
  await agent(DEVBOX, "devbox", "machine", null);
  await agent(AGENT, "Codex", "codex", DEVBOX);
  const served = ago(PULL_LIVE_WINDOW_MS + 3_600_000);
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, worker_served_at, created_at)
     values ($1, $2, 'hub_inbound', $3, true, $4, 'devbox', $4, now())`,
    [KEY, AGENT, OWNER, served]
  );
});

describe("never started", () => {
  it("raised only past the bound, shown on the card with why and door, once", async () => {
    const fresh = await handed(1_000);
    const due = await handed(LONG_AGO);
    await q(
      `insert into messages (id, channel_id, user_id, role, author_type, content, hash, routed_teammate_id, timestamp)
       values ($1, $2, $3, 'assistant', 'ai_agent', 'Waiting for the repo', 'h', $4, now())`,
      [randomUUID(), due.channelId, OWNER, AGENT]
    );

    await sweepSessionBlocks();
    expect(await readOpenBlocks([fresh.id])).toEqual([]);
    const [block] = await readOpenBlocks([due.id]);
    expect(block).toMatchObject({
      what: "never_started",
      fix: { door: "session:hand-off", label: "Hand to another agent" },
      liftedBy: "person",
      agentUserId: AGENT,
    });
    const why = "reason" in block!.why ? block!.why.reason : "";
    expect(why).toMatch(/^Last from .*: Waiting for the repo$/);

    const card = await cardOf(due.id);
    expect(card?.why).toBe(why);
    expect(card?.action).toMatchObject({
      kind: "door",
      door: "session:hand-off",
      secondary: ["session:cancel"],
    });

    // A newer room line does not open a second block.
    await q(`update messages set content = 'Still waiting'`);
    await sweepSessionBlocks();
    expect(await factsOf(due.id)).toEqual([BLOCKED]);
  });

  it("lifted at once when a run starts, and a later tick changes nothing", async () => {
    const s = await handed(LONG_AGO);
    await sweepSessionBlocks();
    expect(await readOpenBlocks([s.id])).toHaveLength(1);

    await runWithCallingKey(KEY, () =>
      runWithClientKey(`key:${KEY}|conv:claude-code:${randomUUID()}`, () =>
        stampSessionRunner({
          sessionId: s.id,
          ownerId: OWNER,
          agentUserId: AGENT,
          claim: false,
        })
      )
    );
    expect(await causeOf(s.id)).toEqual(["run_started"]);
    await sweepSessionBlocks();
    expect(await factsOf(s.id)).toEqual([BLOCKED, LIFTED]);
  });

  it("a run that started since the hand and died is not 'never started'", async () => {
    const s = await handed(LONG_AGO);
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, 'claude-code', 'c', '', 'ended', $6, $6)`,
      [
        s.id,
        `key:${KEY}|conv:claude-code:c`,
        OWNER,
        AGENT,
        KEY,
        ago(NOBODY_RUNNING_AFTER_MS),
      ]
    );
    await sweepSessionBlocks();
    expect(await readOpenBlocks([s.id])).toEqual([]);
  });

  it("lifted when the session ends", async () => {
    const s = await handed(LONG_AGO);
    await sweepSessionBlocks();
    await q(`update focus_sessions set status = 'cancelled' where id = $1`, [
      s.id,
    ]);
    await sweepSessionBlocks();
    expect(await causeOf(s.id)).toEqual(["session_ended"]);
  });
});

describe("AI unavailable", () => {
  it("holds while the session is held on AI, and lifts once it resumes", async () => {
    const s = await handed(1_000, []);
    const move = (from: "active" | "paused", to: "active" | "paused") =>
      setSessionStatus(holder.db as never, {
        sessionId: s.id,
        from,
        to,
        actor: { kind: "system", userId: OWNER },
        reason: "AI",
        ...(to === "paused"
          ? {
              hold: {
                on: "external" as const,
                ref: "ai",
                reason: "Out of AI credits",
                until: { moves: "ai:available" },
                wake: true,
              },
            }
          : {}),
      });
    await move("active", "paused");
    await (holder.db as ReturnType<typeof drizzle>).transaction((tx) =>
      openSessionBlock(tx as never, {
        sessionId: s.id,
        agentUserId: null,
        onePerWhat: true,
        block: {
          what: "ai_unavailable",
          why: { reason: "Out of AI credits" },
          fix: { door: "target:open", label: "Top up", ref: "credits" },
          liftedBy: "payer",
        },
      })
    );
    await sweepSessionBlocks();
    expect(await readOpenBlocks([s.id])).toHaveLength(1);

    await move("paused", "active");
    await sweepSessionBlocks();
    await sweepSessionBlocks();
    expect(await causeOf(s.id)).toEqual(["cleared_by_fact"]);
    expect(await factsOf(s.id)).toEqual([BLOCKED, LIFTED]);
  });
});

describe("access refused on the card", () => {
  it("says why, with the access request's door", async () => {
    const s = await handed(LONG_AGO);
    const requestId = randomUUID();
    await raiseAccessBlock({
      sessionId: s.id,
      requestId,
      permissions: ["agent.read"],
      agentUserId: AGENT,
    });
    await raiseAccessBlock({
      sessionId: s.id,
      requestId,
      permissions: ["agent.read"],
      agentUserId: AGENT,
    });
    expect(await factsOf(s.id)).toEqual([BLOCKED]);
    const card = await cardOf(s.id);
    expect(card?.why).toContain("Access refused");
    expect(card?.action).toMatchObject({
      kind: "door",
      door: "access-request:allow",
      ref: requestId,
      secondary: ["session:hand-off"],
    });
  });
});
