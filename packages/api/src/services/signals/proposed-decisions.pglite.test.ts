/**
 * Needs-you from an agent's proposed decision (founder D1, 21 Dec 2026, plan
 * aad5dabc S5): the REAL `listProposedDecisionsPerson` on PGlite (every
 * table), then the row the union draws from it. The row is DERIVED from the
 * decision's status, never a stored card.
 *
 * Rows where a naive reading disagrees: a decision a choose card still asks
 * (that card's, not a second row), also when the card sits in a STALE session
 * (the owed read has no session-status filter, so the card still shows),
 * against one whose card was ANSWERED (nobody asks it any more: the row
 * shows); one whose status column is empty but whose property says
 * `proposed` (read like `decision-timeout.ts`); the person's own proposed
 * decision (their note, nobody asks); a decided one; another person's; a
 * deleted one.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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

import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import { listProposedDecisionsPerson } from "./proposed-decisions.js";
import {
  signalFromLandedNeed,
  signalsFromAccessRequests,
} from "./needs-you-union.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const AGENT = "agent-1";
const OPEN = randomUUID();
const ASKED = randomUUID();
const ASKED_IN_STALE = randomUUID();
const ANSWERED = randomUUID();
const NO_COLUMN = randomUUID();
const OWN_NOTE = randomUUID();
const DECIDED = randomUUID();
const THEIRS = randomUUID();
const DELETED = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function decision(p: {
  id: string;
  title: string;
  status: string;
  /** Leave the projected status column empty (the property still says it). */
  noColumn?: boolean;
  userId?: string;
  byAgent?: boolean;
  deleted?: boolean;
  at: string;
}) {
  await q(
    `insert into entities (id, user_id, type, title, properties, status, created_by_kind, agent_user_id, deleted_at, created_at, updated_at)
     values ($1, $2, 'decision', $3, $4::jsonb, $5, $6, $7, $8, $9, $9)`,
    [
      p.id,
      p.userId ?? VIEWER,
      p.title,
      JSON.stringify({ decisionStatus: p.status }),
      p.noColumn ? null : p.status,
      p.byAgent === false ? "human" : "ai_agent",
      p.byAgent === false ? null : AGENT,
      p.deleted ? new Date() : null,
      p.at,
    ]
  );
}

async function sessionAsking(
  decisionId: string,
  status: string,
  opts: { answered?: boolean } = {}
) {
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, created_at, updated_at)
     values ($1, $2, 'Decide', $3, $4::jsonb, now(), now())`,
    [
      randomUUID(),
      VIEWER,
      status,
      JSON.stringify([
        {
          kind: "decision",
          label: "Which tier?",
          status: "pending",
          owner: "human",
          blockedReason: "decision",
          decisionId,
          ...(opts.answered
            ? {
                answer: {
                  text: "A",
                  answeredBy: VIEWER,
                  answeredAt: "2026-12-20T12:30:00Z",
                },
              }
            : {}),
          ask: {
            mode: "choose",
            options: [{ label: "A", recommended: true }, { label: "B" }],
          },
        },
        { label: "Unrelated", status: "pending" },
      ]),
    ]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await decision({
    id: OPEN,
    title: "Pricing model",
    status: "proposed",
    at: "2026-12-20T10:00:00Z",
  });
  await decision({
    id: ASKED,
    title: "Which tier?",
    status: "proposed",
    at: "2026-12-20T11:00:00Z",
  });
  await sessionAsking(ASKED, "active");
  await decision({
    id: ASKED_IN_STALE,
    title: "Hosting region",
    status: "proposed",
    at: "2026-12-20T12:00:00Z",
  });
  await sessionAsking(ASKED_IN_STALE, "stale");
  await decision({
    id: ANSWERED,
    title: "Logo colour",
    status: "proposed",
    at: "2026-12-20T12:10:00Z",
  });
  await sessionAsking(ANSWERED, "active", { answered: true });
  await decision({
    id: NO_COLUMN,
    title: "Release cadence",
    status: "proposed",
    noColumn: true,
    at: "2026-12-20T12:20:00Z",
  });
  await decision({
    id: OWN_NOTE,
    title: "My own idea",
    status: "proposed",
    byAgent: false,
    at: "2026-12-20T13:00:00Z",
  });
  await decision({
    id: DECIDED,
    title: "Done already",
    status: "accepted",
    at: "2026-12-20T14:00:00Z",
  });
  await decision({
    id: THEIRS,
    title: "Not yours",
    status: "proposed",
    userId: OTHER,
    at: "2026-12-20T15:00:00Z",
  });
  await decision({
    id: DELETED,
    title: "Gone",
    status: "proposed",
    deleted: true,
    at: "2026-12-20T16:00:00Z",
  });
}, 120_000);

describe("an agent's proposed decision needs the person: a row derived from its status", () => {
  it("one row per proposed agent decision of the viewer that no unanswered card names, newest first", async () => {
    const { rows, truncated } = await listProposedDecisionsPerson({
      userId: VIEWER,
    });
    expect(truncated).toBe(false);
    expect(rows.map((r) => r.id)).toEqual([NO_COLUMN, ANSWERED, OPEN]);
    expect(rows[2]).toEqual({
      kind: "decision",
      id: OPEN,
      name: "Pricing model",
      action: "decide",
      landedAt: new Date("2026-12-20T10:00:00Z"),
    });
  });

  it("the row's door is the decision's own page, where Accept and Reject are", () => {
    const signal = signalFromLandedNeed({
      kind: "decision",
      id: OPEN,
      name: "Pricing model",
      action: "decide",
      landedAt: new Date("2026-12-20T10:00:00Z"),
    });
    expect(signal).toMatchObject({
      id: `access:landed:decision:${OPEN}`,
      kind: "access-request",
      target: { kind: "entity", id: OPEN },
      access: { subject: "decision", name: "Pricing model", from: "" },
      lifetimeHours: null,
    });
    expect(signal.title).toContain("Pricing model");
    expect(
      signalsFromAccessRequests({
        issuers: [],
        applications: [],
        landed: [
          {
            kind: "decision",
            id: OPEN,
            name: "Pricing model",
            action: "decide",
            landedAt: new Date(),
            holdsLiveWork: true,
          },
        ],
      }).map((s) => s.id)
    ).toEqual([`access:landed:decision:${OPEN}`]);
  });

  it("says when it is due, and whether an open session waits on it", async () => {
    await q(
      `update entities set properties = properties || '{"answerBy":"2026-12-20T09:00:00Z"}'::jsonb where id = $1`,
      [NO_COLUMN]
    );
    // An open session waits on OPEN; only a finished one waited on ANSWERED.
    for (const [decisionId, status] of [
      [OPEN, "active"],
      [ANSWERED, "closed"],
    ]) {
      const session = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, created_at, updated_at)
         values ($1, $2, 'Wait', $3, '[]'::jsonb, now(), now())`,
        [session, VIEWER, status]
      );
      await q(
        `insert into links (from_type, from_id, to_type, to_id, link_type, state, metadata)
         values ('session', $1, 'entity', $2, 'blocked_by', 'active', '{}'::jsonb)`,
        [session, decisionId]
      );
    }
    const { rows } = await listProposedDecisionsPerson({ userId: VIEWER });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(NO_COLUMN)?.dueAt).toEqual(
      new Date("2026-12-20T09:00:00Z")
    );
    expect(byId.get(OPEN)?.holdsLiveWork).toBe(true);
    expect(byId.get(ANSWERED)?.holdsLiveWork).toBeUndefined();
    expect(byId.get(OPEN)?.dueAt).toBeUndefined();
  });

  it("once the person accepts it, the row is gone", async () => {
    await q(
      `update entities set status = 'accepted', properties = '{"decisionStatus":"accepted"}'::jsonb where id = $1`,
      [OPEN]
    );
    const { rows } = await listProposedDecisionsPerson({ userId: VIEWER });
    expect(rows.map((r) => r.id)).toEqual([NO_COLUMN, ANSWERED]);
  });
});
