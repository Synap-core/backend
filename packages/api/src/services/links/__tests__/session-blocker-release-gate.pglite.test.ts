/**
 * AN AGENT RE-PLANS ITS OWN BLOCKERS (founder, round 2, 18 Dec 2026), through
 * the REAL gate chain. Live on #2117 (build ac2bb4d4) an agent holding
 * `session.update` and no `link.delete` was refused a blocker release:
 * `Agent capability check failed for "link.delete"`. #2117 let the session
 * write cover the release at rung 0 (the key's grant) only; the agent's own
 * capability limit, the next rung, still asked for `link.delete`, and the
 * destructive floor behind it would have proposed it.
 *
 * A release is a write of the WAITING SESSION, never a delete: ONE predicate
 * (`sessionBlockerRelease`) hands `checkPermissionOrPropose` the cover, and
 * every rung reads it from there (the key's grant, the workspace role, the
 * agent's capability limit and its ladder).
 *
 * Real: `removeSessionBlockers` (the door `synap_update_session`
 * `removeBlockedBySessionIds` runs) → `governedRemoveDependencyLink` →
 * `checkPermissionOrPropose` (grant rung 0, the agent ladder through
 * `resolveAgentGovernanceDecision`, the auto-approve receipt) →
 * `dropDependencyEdge` → `releaseLinks`, inside the key's request scope as the
 * key-auth doors enter it (`runWithGrant` + the acting agent + the calling
 * key), on one PGlite built from every schema table.
 *
 * Each case rules a wrong gate out:
 *   - an agent whose key and limit hold `session.update` and no `link.delete`
 *     releases its blocker: the row stays, released, with its reason and the
 *     agent as `releasedBy`, ONE `link.release.completed` owed, and the
 *     receipt is the release's (`link.delete`, auto-approved). Main: refused
 *     at the capability limit (the negative control reverts to it);
 *   - the same agent's limit WITHOUT `session.update` is refused at the
 *     capability limit, on the session's update: the cover never widens it;
 *   - removing a `serves` edge (a hard delete) is no release: still refused
 *     as `link.delete` by the key's grant, and the row stays.
 *
 * Stubbed, and why (as status-move-grant.pglite.test.ts): post-commit
 * delivery only (the owed dispatch, the log writer, notifications), and
 * `getAgentFocusProjectId` (PGlite is one connection).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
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
  await h.init();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import {
  grantOfScope,
  runWithActingAgent,
  runWithCallingKey,
  runWithGrant,
} from "@synap/database";
import type { GrantScope } from "@synap/governance-policy/grants";
import {
  addSessionBlocker,
  removeSessionBlockers,
} from "../../focus-sessions/session-blocked-by.js";
import { governedRemoveDependencyLink } from "../dependency-links.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
/** Its limit holds `session.update`, never `link.delete`. */
const AGENT = randomUUID();
/** Its limit cannot update sessions. */
const NO_SESSION_WRITE = randomUUID();
const KEY = randomUUID();

/** The AI preset's link and session verbs: no `link.delete`. */
const KEY_SCOPE: GrantScope = {
  permissions: ["session.read", "session.update", "link.create"],
};

/** Inside the key's request: its grant, its agent, the calling key. */
const asKey = <T>(agent: string, fn: () => Promise<T>) =>
  runWithGrant(grantOfScope(KEY_SCOPE), () =>
    runWithActingAgent(agent, () => runWithCallingKey(KEY, fn))
  );

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Work', 'Work', 'active', 'agent',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
    [id, USER, `{${AGENT},${NO_SESSION_WRITE}}`]
  );
  return id;
}

/** `a` waits on `b`, linked by the real session blocker door. */
async function blockedPair(): Promise<{
  a: string;
  b: string;
  linkId: string;
}> {
  const [a, b] = [await session(), await session()];
  await expect(
    addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
  ).resolves.toMatchObject({ linked: true });
  const [row] = (
    await q<{ id: string }>(
      `select id from links where from_id = $1 and to_id = $2 and link_type = 'blocked_by'`,
      [a, b]
    )
  ).rows;
  return { a, b, linkId: row!.id };
}

type LinkRow = {
  state: string;
  release_reason: string | null;
  released_by: string | null;
};
const linkRow = async (id: string) =>
  (
    await q<LinkRow>(
      `select state, release_reason, released_by from links where id = $1`,
      [id]
    )
  ).rows[0];

const owedReleases = async (linkId: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from event_outbox
         where subject_key = $1 and type = 'link.release.completed'`,
      [`link:${linkId}`]
    )
  ).rows[0]!.n;

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0535): a released pair can be linked again.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  for (const [id, email, caps] of [
    [AGENT, "a@x", ["session.read", "session.update", "link.create"]],
    [NO_SESSION_WRITE, "b@x", ["session.read", "link.create"]],
  ] as const) {
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Agent', $2, 'agent', 'claude-code', $3::jsonb, $4)`,
      [id, email, JSON.stringify({ capabilities: caps }), USER]
    );
  }
}, 120_000);

describe("an agent releases its own blocker under session.update (real gate chain)", () => {
  it("released with its reason and the agent as releasedBy, one release fact owed", async () => {
    const { a, b, linkId } = await blockedPair();

    const reports = await asKey(AGENT, () =>
      removeSessionBlockers({
        sessionId: a,
        blockerSessionIds: [b],
        userId: USER,
        agentUserId: AGENT,
        reason: "Re-planned: the deploy moved",
      })
    );

    // Main: [{ status: "failed", reason: "denied", message:
    // 'Agent capability check failed for "link.delete" …' }].
    expect(reports, JSON.stringify(reports)).toEqual([
      { blockerSessionId: b, status: "removed" },
    ]);
    // Released, never deleted: the row stays with who and why.
    expect(await linkRow(linkId)).toEqual({
      state: "released",
      release_reason: "Re-planned: the deploy moved",
      released_by: AGENT,
    });
    expect(await owedReleases(linkId)).toBe(1);
    // Governed, not ungoverned: the auto-approved receipt is the release's.
    const receipts = (
      await q<{ proposal_type: string; status: string }>(
        `select proposal_type, status from proposals where session_id = $1`,
        [a]
      )
    ).rows;
    expect(receipts).toEqual([
      { proposal_type: "link.delete", status: "auto_approved" },
    ]);
  });

  it("an agent whose limit cannot update sessions is refused on the session's update; the link holds", async () => {
    const { a, b, linkId } = await blockedPair();

    const reports = await asKey(NO_SESSION_WRITE, () =>
      removeSessionBlockers({
        sessionId: a,
        blockerSessionIds: [b],
        userId: USER,
        agentUserId: NO_SESSION_WRITE,
        reason: "Re-planned",
      })
    );

    expect(reports, JSON.stringify(reports)).toEqual([
      expect.objectContaining({
        blockerSessionId: b,
        status: "failed",
        reason: "denied",
        message: expect.stringContaining(
          'Agent capability check failed for "focus_session.update"'
        ),
      }),
    ]);
    expect(await linkRow(linkId)).toMatchObject({ state: "active" });
    expect(await owedReleases(linkId)).toBe(0);
  });

  it("a `serves` removal (a hard delete) is no release: refused as link.delete, the row stays", async () => {
    const work = await session();
    const track = randomUUID();
    const servesId = randomUUID();
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, state, created_at, updated_at)
       values ($1, null, 'session', $2, 'track', $3, 'serves', '{}'::jsonb, $4, 'active', now(), now())`,
      [servesId, work, track, USER]
    );

    const out = await asKey(AGENT, () =>
      governedRemoveDependencyLink({
        userId: USER,
        agentUserId: AGENT,
        edge: {
          fromType: "session",
          fromId: work,
          toType: "track",
          toId: track,
          linkType: "serves",
        },
        reason: "Not this goal",
        door: "test",
      })
    );

    expect(out, JSON.stringify(out)).toMatchObject({
      status: "denied",
      reason: expect.stringContaining('"link.delete"'),
    });
    expect(await linkRow(servesId)).toMatchObject({ state: "active" });
  });
});
