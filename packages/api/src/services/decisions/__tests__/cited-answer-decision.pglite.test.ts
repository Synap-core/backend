/**
 * A decision recorded from the person's own answer (needs-you B5): the REAL
 * `fileDecisionFromAnswer` and the REAL needs-you read
 * (`listProposedDecisionsPerson`) on PGlite (every table). Stubbed: the
 * decision entity door (it inserts the row the write would; its own suite owns
 * the write).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("../decision-entity-door.js", () => ({
  createDecisionEntity: async (
    scope: { userId: string },
    input: { title: string; properties: Record<string, unknown> }
  ) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into entities (id, user_id, type, title, properties, status, created_by_kind, created_at, updated_at)
       values ($1, $2, 'decision', $3, $4::jsonb, $5, 'human', now(), now())`,
      [
        id,
        scope.userId,
        input.title,
        JSON.stringify(input.properties),
        input.properties.decisionStatus,
      ]
    );
    return id;
  },
}));

import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../../__tests__/pglite-ddl.js";
import { fileDecisionFromAnswer } from "../cited-answer-decision.js";
import { listProposedDecisionsPerson } from "../../signals/proposed-decisions.js";

const OWNER = "owner-1";
const OTHER = "other-1";
const AGENT = "agent-1";
const ROOM = randomUUID();
const ELSEWHERE = randomUUID();
const SESSION = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function message(p: {
  channelId?: string;
  userId?: string;
  authorType?: string;
  role?: string;
  content?: string;
  metadata?: Record<string, unknown> | null;
  ageDays?: number;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into messages (id, channel_id, role, author_type, content, user_id, metadata, timestamp, hash)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, '')`,
    [
      id,
      p.channelId ?? ROOM,
      p.role ?? "user",
      p.authorType ?? "human",
      p.content ?? "Go with the EU account",
      p.userId ?? OWNER,
      p.metadata === null
        ? null
        : JSON.stringify(p.metadata ?? { typedByPerson: true }),
      new Date(Date.now() - (p.ageDays ?? 0) * 86_400_000).toISOString(),
    ]
  );
  return id;
}

const file = (messageId: string) =>
  fileDecisionFromAnswer({
    userId: OWNER,
    agentUserId: AGENT,
    messageId,
    title: "Billing account",
    // The agent's own claims on the pod's fields are overwritten.
    properties: { summary: "EU account", relayQuote: "forged" },
  });

const decisions = async () =>
  (
    await q<{ properties: Record<string, unknown> }>(
      `select properties from entities`
    )
  ).rows;

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  for (const id of [ROOM, ELSEWHERE]) {
    await q(
      `insert into channels (id, user_id, context_object_type) values ($1, $2, 'focus_session')`,
      [id, OWNER]
    );
  }
  for (const [id, channel, agents] of [
    [SESSION, ROOM, `{${AGENT}}`],
    [randomUUID(), ELSEWHERE, "{agent-2}"],
  ]) {
    await q(
      `insert into focus_sessions (id, user_id, goal, status, channel_id, agent_ids, expected_outputs, created_at, updated_at)
       values ($1, $2, 'Billing', 'active', $3, $4, '[]'::jsonb, now(), now())`,
      [id, OWNER, channel, agents]
    );
  }
}, 120_000);

beforeEach(async () => {
  await q(`delete from entities`);
});

describe("a decision that cites the person's own answer", () => {
  it("is filed accepted as theirs, their words on it, and asks nothing", async () => {
    const id = await message({});
    const out = await file(id);
    expect(out.status).toBe("created");
    const rows = await decisions();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.properties).toMatchObject({
      decisionStatus: "accepted",
      summary: "EU account",
      relayQuote: "Go with the EU account",
      relayedBy: AGENT,
      answeredVia: "relayed",
      answerMessageId: id,
      sourceSessionId: SESSION,
    });
    const owed = await listProposedDecisionsPerson({ userId: OWNER });
    expect(owed.rows).toEqual([]);

    // One answer files ONE decision.
    expect(await file(id)).toMatchObject({
      reasonCode: "FROM_ANSWER_ALREADY_USED",
    });
    expect(await decisions()).toHaveLength(1);
  });

  it("takes the person's recorded answer on the agent's room question", async () => {
    const id = await message({
      role: "assistant",
      authorType: "ai_agent",
      content: "Which account?",
      metadata: {
        roomPost: {
          kind: "question",
          answer: {
            messageId: "m",
            answeredBy: OWNER,
            answeredAt: new Date().toISOString(),
            text: "EU",
            via: "relayed",
            relayedBy: AGENT,
            quote: "the EU one",
          },
        },
      },
    });
    expect((await file(id)).status).toBe("created");
    expect((await decisions())[0]!.properties.relayQuote).toBe("the EU one");
  });

  it.each([
    ["someone else's message", { userId: OTHER }, "NOT_THE_PERSONS"],
    [
      "an agent's post",
      { authorType: "ai_agent", metadata: null },
      "NOT_THE_PERSONS",
    ],
    ["a line the pod posted as them", { metadata: null }, "NOT_THE_PERSONS"],
    [
      "a room the agent does not work in",
      { channelId: ELSEWHERE },
      "ROOM_NOT_YOURS",
    ],
    ["an old answer", { ageDays: 8 }, "TOO_OLD"],
  ] as const)("refuses %s and writes nothing", async (_name, p, code) => {
    expect(await file(await message(p))).toMatchObject({
      status: "refused",
      reasonCode: `FROM_ANSWER_${code}`,
    });
    expect(await decisions()).toEqual([]);
  });

  it("citing nothing, a proposed agent decision still needs the person", async () => {
    await q(
      `insert into entities (id, user_id, type, title, properties, status, created_by_kind, agent_user_id, created_at, updated_at)
       values ($1, $2, 'decision', 'Pricing', '{"decisionStatus":"proposed"}'::jsonb, 'proposed', 'ai_agent', $3, now(), now())`,
      [randomUUID(), OWNER, AGENT]
    );
    const owed = await listProposedDecisionsPerson({ userId: OWNER });
    expect(owed.rows).toHaveLength(1);
    expect(owed.rows[0]).toMatchObject({ kind: "decision", action: "decide" });
  });
});
