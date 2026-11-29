/**
 * The needs-you read runs its independent reads TOGETHER, through the REAL
 * router on PGlite (`signals.needsYou`):
 *
 *  (A) `proposals.groups` reads its provenance (the filing keys' computers)
 *      beside the needs-you classification, so the decisions half asks the
 *      open-PR fact without waiting for it;
 *  (B) the owed half reads its page's names beside the open-PR read (a
 *      shared one waits for the decisions half), not after it;
 *  (C) the answer is the same: one PR-state read, the fact on the owed row
 *      and the cluster row, the asker named; a failed open-PR read still
 *      fails the read, never "no open PR".
 *
 * Each seam waits (bounded) for the read it should overlap: run in sequence,
 * the wait times out and the overlap is recorded false.
 *
 * Negative control: with the reads back in sequence (proposals.ts,
 * owed-outputs.ts, proposal-needs-you.ts), (A) and (B) go red; (C) stays
 * green (the answer never changed).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** One entry per PR-state read: the sessions it was asked about. */
  reads: [] as string[][],
  fail: false,
  open: new Set<string>(),
  namesAsked: 0,
  /** Per key-computer read: had the PR-state read started meanwhile? */
  keyReadOverlapped: [] as boolean[],
  /** Per PR-state read: were the owed names asked meanwhile? */
  prReadOverlapped: [] as boolean[],
  until: async (pred: () => boolean, ms = 1500): Promise<boolean> => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 5));
    }
    return true;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

vi.mock("../services/status/status-facts.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readOpenWorkUnits: async (_reader: unknown, sessionIds: string[]) => {
    h.reads.push([...sessionIds]);
    h.prReadOverlapped.push(await h.until(() => h.namesAsked > 0));
    if (h.fail) throw new Error("PR state read timed out");
    return new Map(
      sessionIds
        .filter((id) => h.open.has(id))
        .map((id) => [
          id,
          [
            {
              url: "https://github.com/acme/app/pull/7",
              label: "acme/app#7",
              facts: { state: "open" },
            },
          ],
        ])
    );
  },
}));

vi.mock("../services/machine-roster.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadKeyComputerNames: async () => {
    h.keyReadOverlapped.push(await h.until(() => h.reads.length > 0));
    return new Map();
  },
}));

vi.mock("../services/tracks/track-participant-store.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  participantDisplayNames: async (ids: Iterable<string>) => {
    h.namesAsked += 1;
    return new Map([...ids].map((id) => [id, "Ada"]));
  },
}));

vi.mock("../services/signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async () => ({ rows: [], truncated: false }),
  listPendingAppRequests: async () => ({ rows: [], truncated: false }),
  listPendingKeyRequests: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/permission-sessions.js", () => ({
  listSessionsWaitingForPermission: async () => ({
    sessions: [],
    truncated: false,
  }),
}));
vi.mock("../services/signals/broken-connections.js", () => ({
  listBrokenConnections: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));
vi.mock("../services/projects/project-needs-you.js", () => ({
  listSessionsAwaitingReview: async () => ({ sessions: [], truncated: false }),
}));
vi.mock("../services/activity/list-activity.js", () => ({
  listActivity: async () => ({ items: [], nextCursor: null }),
}));
vi.mock("../services/outputs/landed-outputs.js", () => ({
  LANDED_OUTPUTS_MAX_LIMIT: 100,
  listLandedOutputs: async () => ({
    items: [],
    pending: { count: 0, samples: [] },
    nextCursor: null,
    truncated: false,
  }),
}));

import type { PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import {
  focusSessions,
  notifications,
  messages,
  channels,
  channelMembers,
  users,
  workspaces,
  workspaceMembers,
  apiKeys,
  podMembers,
  projectMembers,
  proposals,
  proposalSnoozes,
  projects,
  events,
  chatTurns,
  automationRuns,
  automationStepRuns,
  playbookRuns,
} from "@synap/database";
import { signalsRouter } from "./signals.js";

const USER = "user-1";
const PROJECT = randomUUID();
const ASKER = randomUUID();
const S = randomUUID(); // owes the person a slot AND files a plan gate

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = () =>
  signalsRouter.createCaller({
    db: null,
    authenticated: true,
    userId: USER,
  } as never);

/** The reads that asked about some session (an empty ask reads nothing). */
const realReads = () => h.reads.filter((ids) => ids.length > 0);

beforeAll(async () => {
  for (const t of [
    focusSessions,
    notifications,
    messages,
    channels,
    channelMembers,
    users,
    workspaces,
    workspaceMembers,
    apiKeys,
    podMembers,
    projectMembers,
    proposals,
    proposalSnoozes,
    projects,
    events,
    chatTurns,
    automationRuns,
    automationStepRuns,
    playbookRuns,
  ]) {
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  }
  await q(
    `insert into users (id, name, user_type) values ($1, 'Me', 'human')`,
    [USER]
  );
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, project_id, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship the fix', 'Ship the fix', 'active', 'human', $3, $4::jsonb, '{}', '{}'::jsonb, '[]'::jsonb, $5, $5, $5)`,
    [
      S,
      USER,
      PROJECT,
      JSON.stringify([
        {
          kind: "decision",
          label: "Which rollout",
          status: "pending",
          owner: "human",
          owedSince: at,
          askedBy: ASKER,
        },
      ]),
      at,
    ]
  );
  // A plan GATE: something waits on it, so it stays in the headline.
  await q(
    `insert into proposals (id, proposal_type, target_type, target_id, data, status, session_id, project_id, created_by, created_at, updated_at)
     values ($1, 'dev.plan_approval', 'entity', null, $2::jsonb, 'pending', $3, $4, $5, now() - interval '1 minute', now())`,
    [randomUUID(), JSON.stringify({ name: "Plan" }), S, PROJECT, USER]
  );
});

beforeEach(() => {
  h.reads = [];
  h.fail = false;
  h.open = new Set([S]);
  h.namesAsked = 0;
  h.keyReadOverlapped = [];
  h.prReadOverlapped = [];
});

const allRows = async () => {
  const { rows } = await caller().needsYou({});
  return Object.values(rows).flat();
};

describe("signals.needsYou runs its independent reads together", () => {
  it("(A) proposals.groups asks the open-PR fact while its provenance read is in flight", async () => {
    await allRows();
    expect(h.keyReadOverlapped[0]).toBe(true);
  });

  it("(B) the owed half reads its names while the open-PR read is in flight", async () => {
    await allRows();
    expect(h.prReadOverlapped).toEqual([true]);
  });

  it("(C) the answer is unchanged: one PR-state read, the fact on both rows, the asker named", async () => {
    const rows = await allRows();
    expect(realReads()).toEqual([[S]]);
    const owed = rows.find((s) => s.kind === "owed-slot");
    const cluster = rows.find((s) => s.kind === "proposal-cluster");
    expect(owed?.blocksOpenPr).toBe(true);
    expect(owed?.by).toEqual({ kind: "agent", id: ASKER, label: "Ada" });
    expect(owed?.needsYouClass).toBeDefined();
    expect(cluster?.blocksOpenPr).toBe(true);
  });

  it("(C) no open PR: no row claims one, and the asker is still named", async () => {
    h.open = new Set();
    const rows = await allRows();
    expect(realReads()).toEqual([[S]]);
    expect(rows.some((s) => s.blocksOpenPr)).toBe(false);
    const owed = rows.find((s) => s.kind === "owed-slot");
    expect(owed?.by).toEqual({ kind: "agent", id: ASKER, label: "Ada" });
  });

  it("(C) a failed open-PR read fails the read, never 'no open PR'", async () => {
    h.fail = true;
    await expect(caller().needsYou({})).rejects.toThrow(/PR state read/);
  });
});
