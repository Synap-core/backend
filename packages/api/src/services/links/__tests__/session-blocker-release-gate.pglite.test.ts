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
 * every rung reads it from there (the key's grant, checked where the session
 * update door checks it; the workspace role; the agent's capability limit and
 * its ladder). An agent applies it on its own only for ITS OWN blockers: it
 * is on the session, and an agent of the same person set the edge, not a
 * person and not armed on a pull request. Any other agent release asks.
 *
 * Real: `removeSessionBlockers` (the door `synap_update_session`
 * `removeBlockedBySessionIds` runs) → `governedRemoveDependencyLink` →
 * `checkPermissionOrPropose` (grant rung 0, the agent ladder through
 * `resolveAgentGovernanceDecision`, the receipt or the proposal) →
 * `dropDependencyEdge` → `releaseLinks`, inside the key's request scope as the
 * key-auth doors enter it (`runWithGrant` + the acting agent + the calling
 * key), on one PGlite built from every schema table.
 *
 * Each case rules a wrong gate out:
 *   - its own agent-set blocker: released with its reason and the agent as
 *     `releasedBy`, ONE `link.release.completed` owed, the receipt the
 *     release's (`link.delete`, auto-approved); likewise one set by another
 *     agent of the same person. Main: refused at the capability limit (the
 *     negative control reverts to it);
 *   - a blocker a PERSON set, one armed on a pull request, or one on a session
 *     the agent is not on: PROPOSED (`RELEASES_BLOCKER_NOT_ITS_OWN`), the link
 *     holds;
 *   - a person's `propose` rule on `focus_session.update` is honoured;
 *   - another person's session: refused, the link holds;
 *   - an agent whose limit cannot update sessions: refused at the capability
 *     limit, on the session's update;
 *   - the key's grant, as the session update door checks it: a key pinned to
 *     space A releases on a project-only session whose project counts in A,
 *     never on one whose project is elsewhere, nor on a session in space B;
 *   - no cover where there is no release: a `serves` removal (a hard delete)
 *     and an entity's `blocked_by` are refused as `link.delete`.
 *
 * Stubbed, and why (as status-move-grant.pglite.test.ts): post-commit
 * delivery only (the owed dispatch, the log writer, notifications), and
 * `getAgentFocusProjectId` (PGlite is one connection). The log writer being
 * stubbed, a blocker's `link.create.completed` row is copied from the fact
 * its door OWED (`event_outbox`) into `events`, as the log writer leaves it.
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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: a transaction whose body reads the module
        // `db` (the proposal filing does) waits on itself forever. Run the
        // body on the same handle; atomicity is not under test (as
        // status-move-grant.pglite.test.ts).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
import {
  governedRemoveDependencyLink,
  sessionBlockerRelease,
} from "../dependency-links.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { sessionGrantWorkspaceId } from "../../../access/session-counted-spaces.js";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const OTHER = randomUUID();
/** Its limit holds `session.update`, never `link.delete`. */
const AGENT = randomUUID();
/** Another agent of the same person. */
const SIBLING = randomUUID();
/** Its limit cannot update sessions. */
const NO_SESSION_WRITE = randomUUID();
/** Its person set "propose" on its session updates. */
const RULED = randomUUID();
const ROSTER = [AGENT, SIBLING, NO_SESSION_WRITE, RULED];
const KEY = randomUUID();
const SPACE_A = randomUUID();
const SPACE_B = randomUUID();
const PROJECT_A = randomUUID();
const PROJECT_B = randomUUID();

const AI_PERMISSIONS = ["session.read", "session.update", "link.create"];
/** The AI preset's link and session verbs: no `link.delete`. */
const KEY_SCOPE: GrantScope = { permissions: AI_PERMISSIONS };
/** The same verbs, pinned to space A. */
const PINNED_A: GrantScope = {
  permissions: AI_PERMISSIONS,
  workspaceIds: [SPACE_A],
};

/** Inside the key's request: its grant, its agent, the calling key. */
const asKey = <T>(
  agent: string,
  fn: () => Promise<T>,
  scope: GrantScope = KEY_SCOPE
) =>
  runWithGrant(grantOfScope(scope), () =>
    runWithActingAgent(agent, () => runWithCallingKey(KEY, fn))
  );

async function session(
  opts: {
    userId?: string;
    workspaceId?: string | null;
    projectId?: string | null;
    roster?: string[];
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, workspace_id, project_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, $3, $4, 'Work', 'Work', 'active', 'agent',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $5, now(), now(), now())`,
    [
      id,
      opts.userId ?? USER,
      opts.workspaceId ?? null,
      opts.projectId ?? null,
      `{${(opts.roster ?? ROSTER).join(",")}}`,
    ]
  );
  return id;
}

/**
 * The log row of a link's create fact, as the (stubbed) log writer leaves it:
 * copied from what the door OWED, so its agent is the door's.
 */
async function logCreateFact(linkId: string): Promise<void> {
  await q(
    `insert into events (id, timestamp, type, subject_type, subject_id, user_id, agent_user_id)
     select gen_random_uuid(), created_at, type, 'link', $1, user_id, payload->>'agentUserId'
       from event_outbox
      where subject_key = $2 and type = 'link.create.completed'`,
    [linkId, `link:${linkId}`]
  );
}

/**
 * `a` waits on `b`, linked by the real session blocker door: set by `setBy`
 * (an agent of USER) or by the person (`null`), optionally armed on a PR.
 */
async function blockedPair(
  opts: {
    setBy?: string | null;
    releaseOn?: string;
    waiting?: Parameters<typeof session>[0];
  } = {}
): Promise<{ a: string; b: string; linkId: string }> {
  const setBy = opts.setBy === undefined ? AGENT : opts.setBy;
  const [a, b] = [await session(opts.waiting), await session()];
  await expect(
    addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      ...(opts.releaseOn ? { releaseOn: opts.releaseOn } : {}),
      ...(setBy ? { attribution: { agentUserId: setBy } } : {}),
    })
  ).resolves.toMatchObject({ linked: true });
  const [row] = (
    await q<{ id: string }>(
      `select id from links where from_id = $1 and to_id = $2 and link_type = 'blocked_by'`,
      [a, b]
    )
  ).rows;
  await logCreateFact(row!.id);
  return { a, b, linkId: row!.id };
}

const release = (
  agent: string,
  a: string,
  b: string,
  scope: GrantScope = KEY_SCOPE
) =>
  asKey(
    agent,
    () =>
      removeSessionBlockers({
        sessionId: a,
        blockerSessionIds: [b],
        userId: USER,
        agentUserId: agent,
        reason: "Re-planned: the deploy moved",
      }),
    scope
  );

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

const proposalOf = async (id: string) =>
  (
    await q<{ status: string; governance_reason: string | null }>(
      `select status, governance_reason from proposals where id = $1`,
      [id]
    )
  ).rows[0];

/** Proposed, and the link still holds: nothing released, nothing owed. */
async function expectProposed(
  reports: Awaited<ReturnType<typeof removeSessionBlockers>>,
  b: string,
  linkId: string,
  reason: string | null = "RELEASES_BLOCKER_NOT_ITS_OWN"
): Promise<void> {
  expect(reports, JSON.stringify(reports)).toEqual([
    expect.objectContaining({ blockerSessionId: b, status: "proposed" }),
  ]);
  const report = reports[0] as { proposalId: string };
  const row = await proposalOf(report.proposalId);
  expect(row?.status).not.toBe("auto_approved");
  if (reason) expect(row?.governance_reason).toBe(reason);
  expect(await linkRow(linkId)).toMatchObject({ state: "active" });
  expect(await owedReleases(linkId)).toBe(0);
}

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0535): a released pair can be linked again.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  for (const [id, email] of [
    [USER, "f@x"],
    [OTHER, "o@x"],
  ]) {
    await q(
      `insert into users (id, name, email, user_type) values ($1, 'Person', $2, 'human')`,
      [id, email]
    );
  }
  for (const [id, email, caps] of [
    [AGENT, "a@x", AI_PERMISSIONS],
    [SIBLING, "s@x", AI_PERMISSIONS],
    [NO_SESSION_WRITE, "b@x", ["session.read", "link.create"]],
    [RULED, "r@x", AI_PERMISSIONS],
  ] as const) {
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Agent', $2, 'agent', 'claude-code', $3::jsonb, $4)`,
      [id, email, JSON.stringify({ capabilities: caps }), USER]
    );
  }
  for (const [ws, name] of [
    [SPACE_A, "A"],
    [SPACE_B, "B"],
  ]) {
    await q(`insert into workspaces (id, owner_id, name) values ($1, $2, $3)`, [
      ws,
      USER,
      name,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
      [ws, USER]
    );
  }
  for (const [id, ws] of [
    [PROJECT_A, SPACE_A],
    [PROJECT_B, SPACE_B],
  ]) {
    await q(
      `insert into projects (id, workspace_id, user_id, name) values ($1, $2, $3, 'Project')`,
      [id, ws, USER]
    );
  }
  // Its person asks first on this agent's session updates (a rule, rung 2.8).
  await q(
    `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'agent', $2, 'pod', 'action', 'focus_session.update', 'propose', $3)`,
    [randomUUID(), RULED, USER]
  );
}, 120_000);

describe("an agent releases its OWN blocker under session.update (real gate chain)", () => {
  it("its own agent-set blocker: released with its reason and the agent as releasedBy, one release fact owed", async () => {
    const { a, b, linkId } = await blockedPair();

    const reports = await release(AGENT, a, b);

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

  it("a blocker another agent of the same person set is the agent's own too", async () => {
    const { a, b, linkId } = await blockedPair({ setBy: SIBLING });
    const reports = await release(AGENT, a, b);
    expect(reports, JSON.stringify(reports)).toEqual([
      { blockerSessionId: b, status: "removed" },
    ]);
    expect(await linkRow(linkId)).toMatchObject({ state: "released" });
  });
});

describe("an agent's release of a blocker that is not its own asks", () => {
  it("a blocker a PERSON set is proposed; the link holds", async () => {
    const { a, b, linkId } = await blockedPair({ setBy: null });
    await expectProposed(await release(AGENT, a, b), b, linkId);
  });

  it("a blocker armed on a pull request is proposed; the link holds", async () => {
    const { a, b, linkId } = await blockedPair({
      releaseOn: "pr:synap-core/backend#12",
    });
    await expectProposed(await release(AGENT, a, b), b, linkId);
  });

  it("a session the agent is not on is proposed; the link holds", async () => {
    const { a, b, linkId } = await blockedPair({
      waiting: { roster: [SIBLING] },
    });
    await expectProposed(await release(AGENT, a, b), b, linkId);
  });

  it("a person's `propose` rule on focus_session.update is honoured for its own blocker", async () => {
    const { a, b, linkId } = await blockedPair({ setBy: RULED });
    await expectProposed(await release(RULED, a, b), b, linkId, null);
  });

  it("another person's session is refused; the link holds", async () => {
    const theirs = await session({ userId: OTHER });
    const blocker = await session({ userId: OTHER });
    const linkId = randomUUID();
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, state, created_at, updated_at)
       values ($1, null, 'session', $2, 'session', $3, 'blocked_by', '{}'::jsonb, $4, 'active', now(), now())`,
      [linkId, theirs, blocker, OTHER]
    );
    const reports = await release(AGENT, theirs, blocker);
    expect(reports, JSON.stringify(reports)).toEqual([
      expect.objectContaining({
        blockerSessionId: blocker,
        status: "failed",
        reason: "not_found",
      }),
    ]);
    expect(await linkRow(linkId)).toMatchObject({ state: "active" });
  });
});

describe("every rung reads the cover, and only a release has one", () => {
  it("an agent whose limit cannot update sessions is refused on the session's update; the link holds", async () => {
    const { a, b, linkId } = await blockedPair({ setBy: NO_SESSION_WRITE });

    const reports = await release(NO_SESSION_WRITE, a, b);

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

  it("a key pinned to space A releases on a project-only session whose project counts in A", async () => {
    // The non-vacuity half of the next case: same key, same door.
    const { a, b, linkId } = await blockedPair({
      waiting: { projectId: PROJECT_A },
    });
    const reports = await release(AGENT, a, b, PINNED_A);
    expect(reports, JSON.stringify(reports)).toEqual([
      { blockerSessionId: b, status: "removed" },
    ]);
    expect(await linkRow(linkId)).toMatchObject({ state: "released" });
  });

  it("but never on one whose project is elsewhere, nor on a session in space B", async () => {
    for (const waiting of [
      { projectId: PROJECT_B },
      { workspaceId: SPACE_B },
    ]) {
      const { a, b, linkId } = await blockedPair({ waiting });
      const reports = await release(AGENT, a, b, PINNED_A);
      // The door's read floor already hides a session outside the key's
      // spaces (not found); the gate below refuses it on its own too.
      expect(reports, JSON.stringify(reports)).toEqual([
        expect.objectContaining({ blockerSessionId: b, status: "failed" }),
      ]);
      expect(["not_found", "denied"]).toContain(
        (reports[0] as { reason: string }).reason
      );
      expect(await linkRow(linkId)).toMatchObject({ state: "active" });
    }
  });

  it("the gate on its own (rung 0): the release's space is the session update door's, and a pinned key never covers null or B", async () => {
    // The reviewed escape: a cover whose space was null ("makes a new space")
    // permitted ANY project-only session to a key pinned to A.
    const elsewhere = await session({ projectId: PROJECT_B });
    const inA = await session({ projectId: PROJECT_A });
    const place = async (id: string) =>
      (
        await q<{
          workspaceId: string | null;
          projectId: string | null;
          metadata: unknown;
        }>(
          `select workspace_id as "workspaceId", project_id as "projectId", metadata from focus_sessions where id = $1`,
          [id]
        )
      ).rows[0]!;
    const spaceOf = async (id: string) =>
      asKey(
        AGENT,
        async () =>
          sessionGrantWorkspaceId(await place(id), {
            subjectType: "focus_session",
            action: "update",
            data: { id },
          }),
        PINNED_A
      );
    expect(await spaceOf(inA)).toBe(SPACE_A);
    expect(await spaceOf(elsewhere)).toBeNull();

    const gate = (sessionId: string, grantWorkspaceId: string | null) =>
      asKey(
        AGENT,
        () =>
          checkPermissionOrPropose({
            userId: USER,
            agentUserId: AGENT,
            workspaceId: null,
            subjectType: "link",
            action: "delete",
            releasesSessionBlocker: { sessionId, grantWorkspaceId },
            data: {
              fromType: "session",
              fromId: sessionId,
              toType: "session",
              toId: randomUUID(),
              linkType: "blocked_by",
            },
          }),
        PINNED_A
      );
    for (const space of [null, SPACE_B]) {
      expect(await gate(elsewhere, space)).toMatchObject({
        denied: true,
        reason: expect.stringContaining('"session.update"'),
      });
    }
    // Non-vacuity: the same gate, in A, permits it.
    expect(await gate(inA, SPACE_A)).not.toHaveProperty("denied");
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

  it("an ENTITY's blocked_by is no session release: refused as link.delete, the row stays", async () => {
    const entity = randomUUID();
    const blocker = await session();
    await q(
      `insert into entities (id, user_id, type, title, workspace_id, properties, created_at, updated_at)
       values ($1, $2, 'task', 'A task', null, '{}'::jsonb, now(), now())`,
      [entity, USER]
    );
    const linkId = randomUUID();
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, state, created_at, updated_at)
       values ($1, null, 'entity', $2, 'session', $3, 'blocked_by', '{}'::jsonb, $4, 'active', now(), now())`,
      [linkId, entity, blocker, USER]
    );
    const edge = {
      fromType: "entity",
      fromId: entity,
      toType: "session",
      toId: blocker,
      linkType: "blocked_by" as const,
    };
    expect(sessionBlockerRelease(edge, "delete")).toBeNull();

    // The key may read the entity, so the door reaches its gate.
    const out = await asKey(
      AGENT,
      () =>
        governedRemoveDependencyLink({
          userId: USER,
          agentUserId: AGENT,
          edge,
          reason: "Re-planned",
          door: "test",
        }),
      { permissions: [...AI_PERMISSIONS, "entity.read"] }
    );

    expect(out, JSON.stringify(out)).toMatchObject({
      status: "denied",
      reason: expect.stringContaining('"link.delete"'),
    });
    expect(await linkRow(linkId)).toMatchObject({ state: "active" });
  });
});
