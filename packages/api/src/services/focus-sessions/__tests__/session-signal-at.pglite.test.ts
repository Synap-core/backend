/**
 * `signalAt` on orient's `handedToYou` (plan 25a50ba4 L5, finding f426e7ef):
 * when the newest INPUT for the agent reached a session it was handed, read
 * back out of PGlite.
 *
 * Asserted, one session per source so each moves `signalAt` on its own
 * (read by `readSessionSignalAt`, the read orient makes; orient lists only
 * five, so one case checks it carries the same value on each item):
 *   - nothing new: `signalAt` is null, never a guessed time;
 *   - the owner's words in the room move it; the agent's own posts never;
 *   - an answer the owner gave on a slot, or relayed by ANOTHER agent of
 *     theirs, moves it; one relayed by this very agent does not (it has the
 *     words: the wake rule's actor rule);
 *   - a room question the owner answered moves it;
 *   - a hand-off post another session addressed to it, stamped `wake`, moves
 *     it; one delivered without waking does not;
 *   - a proposal filed under it that a person decided moves it; one this agent
 *     decided, or one still pending, does not;
 *   - a pod wake moves it: a `wake_session` Wait on it that FIRED (a pause
 *     that asked to wake, resumed by the pod); one that ended without waking
 *     (a resume by hand: `resumed_by_hand`) and a fired Wait of another
 *     effect (the resume itself, the run's machinery) do not;
 *   - the restart kinds are kinds THE wake rule wakes on, and never the run's
 *     own machinery (PR, checks, blocker, signal, status).
 *
 * Stubbed: nothing on the read path; every @synap/database table is created
 * from the schema (`allSchemaTables`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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
import { SESSION_CHANGE_WAKE } from "@synap-core/types/focus-sessions";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { readHandedToYou } from "../../discover/start-here.js";
import {
  RESTART_SIGNAL_KINDS,
  readSessionSignalAt,
} from "../session-signal-at.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
/** The program agent the sessions are handed to (Hermes). */
const AGENT = "22222222-2222-4222-8222-222222222222";
/** Another agent of the same person (the chat agent that relays). */
const CHAT = "33333333-3333-4333-8333-333333333333";

let client: PGlite;
const q = <T>(sql: string, params?: unknown[]) => client.query<T>(sql, params);

const T0 = Date.parse("2026-12-17T02:29:00.000Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

const ids = {
  quiet: randomUUID(),
  ownerWords: randomUUID(),
  slotAnswer: randomUUID(),
  relayedByOther: randomUUID(),
  relayedBySelf: randomUUID(),
  roomAnswer: randomUUID(),
  wakePost: randomUUID(),
  heldPost: randomUUID(),
  decided: randomUUID(),
  decidedBySelf: randomUUID(),
  podWake: randomUUID(),
  ownResume: randomUUID(),
  resumedOnly: randomUUID(),
};
const room = Object.fromEntries(
  Object.keys(ids).map((k) => [k, randomUUID()])
) as Record<keyof typeof ids, string>;

async function session(key: keyof typeof ids, expectedOutputs: unknown[] = []) {
  await q(
    `insert into focus_sessions (id, user_id, goal, status, agent_ids, metadata, started_at, channel_id, expected_outputs)
     values ($1, $2, $3, 'active', $4, '{}'::jsonb, $5, $6, $7::jsonb)`,
    [
      ids[key],
      OWNER,
      `goal ${key}`,
      [AGENT],
      at(-120),
      room[key],
      JSON.stringify(expectedOutputs),
    ]
  );
}

async function message(p: {
  key: keyof typeof ids;
  userId: string;
  role: "user" | "assistant";
  authorType: "human" | "ai_agent";
  at: string;
  metadata?: Record<string, unknown>;
  routedTeammateId?: string | null;
}) {
  await q(
    `insert into messages (id, channel_id, user_id, role, author_type, content, timestamp, metadata, routed_teammate_id)
     values ($1, $2, $3, $4, $5, 'text', $6, $7::jsonb, $8)`,
    [
      randomUUID(),
      room[p.key],
      p.userId,
      p.role,
      p.authorType,
      p.at,
      JSON.stringify(p.metadata ?? {}),
      p.routedTeammateId ?? null,
    ]
  );
}

const slot = (answer: Record<string, unknown>) => ({
  label: "Lisible a 34 px ?",
  kind: "decision",
  owner: "human",
  answer: { text: "oui", messageId: null, ...answer },
});

const coordinationPost = (key: keyof typeof ids, wake: boolean, when: string) =>
  message({
    key,
    userId: OWNER,
    role: "assistant",
    authorType: "ai_agent",
    at: when,
    routedTeammateId: CHAT,
    metadata: {
      sessionPost: {
        intent: "handoff",
        from: {
          sessionId: randomUUID(),
          agentUserId: CHAT,
          harness: "claude-code",
          conversationId: null,
        },
        to: { sessionId: ids[key] },
        hop: 0,
        wake,
        ...(wake ? {} : { wakeHeld: "rate_limited" }),
      },
    },
  });

async function proposal(
  key: keyof typeof ids,
  status: string,
  reviewedBy: string | null,
  reviewedAt: string | null
) {
  await q(
    `insert into proposals (id, session_id, status, reviewed_by, reviewed_at, updated_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $6)`,
    [
      randomUUID(),
      ids[key],
      status,
      reviewedBy,
      reviewedAt,
      reviewedAt ?? at(-60),
    ]
  );
}

/** A Wait on the session that ended (`state`) at `when`, its effect `kind`. */
async function endedWait(
  key: keyof typeof ids,
  kind: string,
  state: "fired" | "superseded",
  when: string,
  outcomeCode: string | null = null
) {
  await q(
    `insert into waits (id, user_id, subject_type, subject_id, until_ref, until_to, "then", since, state, settled_at, outcome_code, origin)
     values ($1, $2, 'focus_session', $3, $4, 'active', $5::jsonb, $6, $7, $8, $9, 'hold_wake')`,
    [
      randomUUID(),
      OWNER,
      ids[key],
      `focus_session:${ids[key]}`,
      JSON.stringify({ kind }),
      at(-60),
      state,
      when,
      outcomeCode,
    ]
  );
}

/** Every session's signal, read by the door orient uses (null when none). */
const signalAt = async () => {
  const rows = (
    await q<{ id: string; channelId: string; expectedOutputs: unknown }>(
      `select id, channel_id as "channelId", expected_outputs as "expectedOutputs" from focus_sessions`
    )
  ).rows;
  const got = await readSessionSignalAt({
    ownerId: OWNER,
    agentUserId: AGENT,
    sessions: rows,
  });
  return new Map(rows.map((r) => [r.id, got.get(r.id) ?? null]));
};

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  holder.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'p@x.test', 'Person', 'human'),
      ($2, 'h@x.test', 'Hermes', 'agent'),
      ($3, 'c@x.test', 'Chat', 'agent')`,
    [OWNER, AGENT, CHAT]
  );
  for (const k of Object.keys(ids) as Array<keyof typeof ids>) {
    if (k === "slotAnswer")
      await session(k, [slot({ answeredBy: OWNER, answeredAt: at(10) })]);
    else if (k === "relayedByOther")
      await session(k, [
        slot({
          answeredBy: OWNER,
          answeredAt: at(11),
          via: "relayed",
          relayedBy: CHAT,
        }),
      ]);
    else if (k === "relayedBySelf")
      await session(k, [
        slot({
          answeredBy: OWNER,
          answeredAt: at(12),
          via: "relayed",
          relayedBy: AGENT,
        }),
      ]);
    else await session(k);
    // Every room holds the agent's own last words: never a signal.
    await message({
      key: k,
      userId: AGENT,
      role: "assistant",
      authorType: "ai_agent",
      at: at(0),
      routedTeammateId: AGENT,
      metadata: { roomPost: { kind: "update" } },
    });
  }
  await message({
    key: "ownerWords",
    userId: OWNER,
    role: "user",
    authorType: "human",
    at: at(20),
  });
  await message({
    key: "roomAnswer",
    userId: AGENT,
    role: "assistant",
    authorType: "ai_agent",
    at: at(1),
    routedTeammateId: AGENT,
    metadata: {
      roomPost: {
        kind: "question",
        answer: {
          text: "oui",
          answeredBy: OWNER,
          answeredAt: at(30),
          messageId: randomUUID(),
        },
      },
    },
  });
  await coordinationPost("wakePost", true, at(40));
  await coordinationPost("heldPost", false, at(41));
  await proposal("decided", "approved", OWNER, at(50));
  await proposal("decided", "pending", null, null);
  await proposal("decidedBySelf", "approved", AGENT, at(51));
  await endedWait("podWake", "wake_session", "fired", at(60));
  await endedWait(
    "ownResume",
    "wake_session",
    "superseded",
    at(61),
    "resumed_by_hand"
  );
  await endedWait("resumedOnly", "resume", "fired", at(62));
});

afterAll(async () => {
  await client?.close();
});

describe("signalAt: the newest input for the agent on a handed session", () => {
  it("is null when nothing came in, and the agent's own posts never count", async () => {
    const s = await signalAt();
    expect(s.get(ids.quiet)).toBeNull();
  });

  it("the owner's words in the room", async () => {
    expect((await signalAt()).get(ids.ownerWords)).toBe(at(20));
  });

  it("an answer on a slot, given in Synap or relayed by another agent of the person; never one this agent relayed", async () => {
    const s = await signalAt();
    expect(s.get(ids.slotAnswer)).toBe(at(10));
    expect(s.get(ids.relayedByOther)).toBe(at(11));
    expect(s.get(ids.relayedBySelf)).toBeNull();
  });

  it("a room question the owner answered", async () => {
    expect((await signalAt()).get(ids.roomAnswer)).toBe(at(30));
  });

  it("a hand-off post stamped wake; never one delivered without waking", async () => {
    const s = await signalAt();
    expect(s.get(ids.wakePost)).toBe(at(40));
    expect(s.get(ids.heldPost)).toBeNull();
  });

  it("a proposal a person decided; never a pending one, nor one this agent decided", async () => {
    const s = await signalAt();
    expect(s.get(ids.decided)).toBe(at(50));
    expect(s.get(ids.decidedBySelf)).toBeNull();
  });

  it("a pod wake (a fired wake_session Wait); never one that woke nobody, nor the resume itself", async () => {
    const s = await signalAt();
    expect(s.get(ids.podWake)).toBe(at(60));
    // The agent (or a person) resumed it by hand: the wake ended unrun.
    expect(s.get(ids.ownResume)).toBeNull();
    // A resume alone is the run's own machinery.
    expect(s.get(ids.resumedOnly)).toBeNull();
  });

  it("orient's handedToYou carries it on each item it lists (null when none)", async () => {
    const r = await readHandedToYou(OWNER, AGENT);
    if (!("items" in r))
      throw new Error(`handedToYou unread: ${JSON.stringify(r)}`);
    expect(r.items.length).toBeGreaterThan(0);
    const all = await signalAt();
    for (const i of r.items) {
      expect(i).toHaveProperty("signalAt");
      expect(i.signalAt).toBe(all.get(i.id));
    }
  });

  it("the restart kinds are kinds the wake rule wakes on, never the run's own machinery", () => {
    for (const k of RESTART_SIGNAL_KINDS)
      expect(SESSION_CHANGE_WAKE[k]).not.toBe("never");
    for (const k of [
      "pr_merged",
      "pr_closed",
      "checks_finished",
      "blocker_ended",
      "signal_raised",
      "status_moved",
    ])
      expect(RESTART_SIGNAL_KINDS as readonly string[]).not.toContain(k);
  });
});
