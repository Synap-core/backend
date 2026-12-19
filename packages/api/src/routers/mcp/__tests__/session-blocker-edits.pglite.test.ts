/**
 * `synap_update_session` `addBlockedBySessionIds` / `removeBlockedBySessionIds`
 * — an agent declares MID-FLIGHT "this session now waits on that one", and
 * undoes it (how it re-plans when a blocker was dropped). Reachability, not
 * shape: the REAL handler, the REAL dependency doors (owner floor, cycle walk,
 * governed delete) and the edges read back from PGlite.
 *
 * Real: `sessionHandlers.synap_update_session`, `addCreateTimeBlockers` →
 * `validateSessionBlocker` (owner floor + `closesDependencyCycle`) →
 * `addSessionBlocker`, `removeSessionBlockers` → `governedRemoveDependencyLink`
 * (session read floor + write floor). Tables are generated from the Drizzle
 * definitions.
 *
 * Stubbed, and why:
 *  - `checkPermissionOrPropose` — the governance membrane is its own suite;
 *    here it grants or proposes on demand so both paths are reachable, and
 *    every call is captured so the FILING is asserted (link/create|delete, in
 *    the blocked session's workspace, the agent attributed).
 *  - `updateFocusSession` — the field patch has its own suites; captured so a
 *    blocker-only call is proven NEVER to reach the update membrane.
 *  - `recordDomainMutation` — the event spine's own connection.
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

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  perm: (async () => ({ granted: true })) as (
    opts: Record<string, unknown>
  ) => Promise<unknown>,
  permCalls: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  serves: [] as Array<Record<string, unknown>>,
}));

// `addSessionServes` (THE dependency door for `session --serves--> track`)
// has its own PGlite test beside the goal reads (pillar-health.pglite.test.ts);
// here it is captured so the DOOR's wiring is what is proven.
vi.mock("../../../services/focus-sessions/session-serves.js", () => ({
  SERVES_TRACK_IDS_MAX: 5,
  addSessionServes: async (input: { trackIds: string[] }) => {
    h.serves.push(input);
    return input.trackIds.map((trackId) => ({ trackId, status: "linked" }));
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

vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: (opts: Record<string, unknown>) => {
      h.permCalls.push(opts);
      return h.perm(opts);
    },
  };
});

vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: async () => null,
}));

vi.mock("../../../services/focus-sessions/update-session.js", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../services/focus-sessions/update-session.js")
    >();
  return {
    ...actual,
    updateFocusSession: async (params: Record<string, unknown>) => {
      h.updates.push(params);
      return { status: "updated", session: { id: params.sessionId } };
    },
  };
});

// THE link door owes each edge's fact in its transaction (`event_outbox`,
// built below); the after-commit dispatch is captured, not run.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  eventOutbox,
  focusSessions,
  lifecycleTransitionOutbox,
  links,
  proposals,
} from "@synap/database";

const { sessionHandlers } = await import("../handlers/session.js");

const USER = "user-1";
const OTHER = "user-2";
const AGENT = "agent-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});${
    // A raw fixture insert is a LIVE link, as on a pod (state defaults to active).
    cfg.name === "links"
      ? ` alter table "links" alter column "state" set default 'active';`
      : ""
  }`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seedSession(
  user: string,
  projectId: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, project_id, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'work', 'active', $3, '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [id, user, projectId]
  );
  return id;
}

const blockersOf = (sessionId: string) =>
  q<{ to_id: string }>(
    `select to_id from links where link_type = 'blocked_by' and state = 'active' and from_type = 'session' and from_id = $1 order by to_id`,
    [sessionId]
  ).then((r) => r.rows.map((x) => x.to_id));

async function call(
  args: Record<string, unknown>,
  agentUserId?: string
): Promise<Record<string, unknown>> {
  const res = await sessionHandlers.synap_update_session!({
    toolName: "synap_update_session",
    args,
    userId: USER,
    agentUserId,
    apiKeyScopes: ["mcp.read", "mcp.write"],
  } as never);
  const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
  return JSON.parse(text) as Record<string, unknown>;
}

describe("synap_update_session — blockers on a running session", () => {
  beforeAll(async () => {
    for (const t of [
      eventOutbox,
      focusSessions,
      links,
      proposals,
      // A dropped blocker is RELEASED (L5): its state move is owed here.
      lifecycleTransitionOutbox,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // `insertDependencyEdge`'s ON CONFLICT target needs its unique index:
    // partial on ACTIVE links (0535), as on a pod, so a released edge can be
    // made again.
    await h.client!.exec(
      `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active';`
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(async () => {
    await h.client!.exec(
      "delete from focus_sessions; delete from links; delete from proposals;"
    );
    h.permCalls.length = 0;
    h.updates.length = 0;
    h.serves.length = 0;
    h.perm = async () => ({ granted: true });
  });

  it("adds a blocker mid-flight: the edge exists, reported `linked`, and nothing else is touched", async () => {
    const work = await seedSession(USER);
    const prereq = await seedSession(USER);
    const out = await call({
      sessionId: work,
      addBlockedBySessionIds: [prereq],
    });
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: prereq, status: "linked", inserted: 1 },
    ]);
    expect(await blockersOf(work)).toEqual([prereq]);
    // A blocker-only call never reaches the update membrane.
    expect(h.updates).toHaveLength(0);
  });

  it("refuses a blocker that is not the caller's, per id, while the owned one lands", async () => {
    const work = await seedSession(USER);
    const mine = await seedSession(USER);
    const theirs = await seedSession(OTHER);
    const out = await call({
      sessionId: work,
      addBlockedBySessionIds: [mine, theirs],
    });
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: mine, status: "linked", inserted: 1 },
      { blockerSessionId: theirs, status: "failed", reason: "not_found" },
    ]);
    expect(await blockersOf(work)).toEqual([mine]);
  });

  it("refuses an edge that would close a CYCLE — directly or through another session — and writes nothing", async () => {
    const a = await seedSession(USER);
    const b = await seedSession(USER);
    const c = await seedSession(USER);
    // b waits on c, c waits on a.
    await call({ sessionId: b, addBlockedBySessionIds: [c] });
    await call({ sessionId: c, addBlockedBySessionIds: [a] });
    const out = await call({ sessionId: a, addBlockedBySessionIds: [b] });
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: b, status: "failed", reason: "cycle" },
    ]);
    expect(await blockersOf(a)).toEqual([]);
  });

  it("removes a blocker (re-plan): `removed`, the edge is gone; again: `absent`, never a pretend removal", async () => {
    const work = await seedSession(USER);
    const dropped = await seedSession(USER);
    await call({ sessionId: work, addBlockedBySessionIds: [dropped] });
    const first = await call({
      sessionId: work,
      removeBlockedBySessionIds: [dropped],
    });
    expect(first.blockerRemovals).toEqual([
      // No reason on the MCP removal: released, and said so (D6).
      {
        blockerSessionId: dropped,
        status: "removed",
        warning: expect.stringContaining("no reason given"),
      },
    ]);
    expect(await blockersOf(work)).toEqual([]);
    const again = await call({
      sessionId: work,
      removeBlockedBySessionIds: [dropped],
    });
    expect(again.blockerRemovals).toEqual([
      { blockerSessionId: dropped, status: "absent" },
    ]);
  });

  it("round 2: an agent's removal says WHY — kept on the released row — and is gated as a write of its own session, not a link delete", async () => {
    const work = await seedSession(USER);
    const dropped = await seedSession(USER);
    await call({ sessionId: work, addBlockedBySessionIds: [dropped] });
    h.permCalls.length = 0;
    const out = await call(
      {
        sessionId: work,
        removeBlockedBySessionIds: [dropped],
        removeBlockedByReason: "  Re-planned: the deploy moved  ",
      },
      AGENT
    );
    // A reason given: no no-reason warning.
    expect(out.blockerRemovals).toEqual([
      { blockerSessionId: dropped, status: "removed" },
    ]);
    const rows = await q<{
      state: string;
      release_reason: string | null;
      released_by: string | null;
    }>(
      `select state, release_reason, released_by from links where link_type = 'blocked_by' and from_id = $1`,
      [work]
    );
    expect(rows.rows).toEqual([
      {
        state: "released",
        release_reason: "Re-planned: the deploy moved",
        released_by: AGENT,
      },
    ]);
    // Filed as link/delete, judged at every rung as a write of the WAITING
    // session (the release cover): an agent holding no delete can re-plan.
    // The real gate chain: services/links/__tests__/
    // session-blocker-release-gate.pglite.test.ts.
    expect(h.permCalls).toEqual([
      expect.objectContaining({
        subjectType: "link",
        action: "delete",
        agentUserId: AGENT,
        releasesSessionBlocker: { sessionId: work, grantWorkspaceId: null },
        // This agent is not on the session's roster: not its own, it asks.
        forcePropose: true,
        forcedForMemberReason: "RELEASES_BLOCKER_NOT_ITS_OWN",
        data: expect.objectContaining({
          reason: "Re-planned: the deploy moved",
        }),
      }),
    ]);
  });

  it("the session-write cover is a RELEASE only: removing a `serves` edge (a hard delete) gets none", async () => {
    const { governedRemoveDependencyLink } =
      await import("../../../services/links/dependency-links.js");
    const work = await seedSession(USER);
    h.permCalls.length = 0;
    await governedRemoveDependencyLink({
      userId: USER,
      agentUserId: AGENT,
      edge: {
        fromType: "session",
        fromId: work,
        toType: "track",
        toId: randomUUID(),
        linkType: "serves",
      },
      door: "test",
    });
    expect(h.permCalls).toHaveLength(1);
    expect(h.permCalls[0]).toMatchObject({
      subjectType: "link",
      action: "delete",
    });
    expect(h.permCalls[0]).not.toHaveProperty("releasesSessionBlocker");
    expect(h.permCalls[0]).not.toHaveProperty("grantNamedPermission");
  });

  it("removeBlockedByReason with nothing removed, or not text, is refused whole — NOTHING WAS CHANGED", async () => {
    const work = await seedSession(USER);
    const kept = await seedSession(USER);
    await call({ sessionId: work, addBlockedBySessionIds: [kept] });
    for (const args of [
      { addBlockedBySessionIds: [], removeBlockedByReason: "why" },
      { removeBlockedBySessionIds: [kept], removeBlockedByReason: 42 },
    ]) {
      const out = await call({ sessionId: work, ...args });
      expect(String(out.error)).toContain("NOTHING WAS CHANGED");
    }
    expect(await blockersOf(work)).toEqual([kept]);
    expect(h.updates).toHaveLength(0);
  });

  it("re-plans onto a retry in ONE call: removes the dropped blocker and adds the new one", async () => {
    const work = await seedSession(USER);
    const dropped = await seedSession(USER);
    const retry = await seedSession(USER);
    await call({ sessionId: work, addBlockedBySessionIds: [dropped] });
    const out = await call({
      sessionId: work,
      addBlockedBySessionIds: [retry],
      removeBlockedBySessionIds: [dropped],
    });
    expect(out.blockerLinks).toMatchObject([{ status: "linked" }]);
    expect(out.blockerRemovals).toEqual([
      {
        blockerSessionId: dropped,
        status: "removed",
        warning: expect.stringContaining("no reason given"),
      },
    ]);
    expect(await blockersOf(work)).toEqual([retry]);
  });

  it("an AGENT's add and remove go through governance: deferred ⇒ `proposed`, nothing written or removed", async () => {
    const work = await seedSession(USER);
    const kept = await seedSession(USER);
    const prereq = await seedSession(USER);
    await call({ sessionId: work, addBlockedBySessionIds: [kept] });
    h.permCalls.length = 0;
    h.perm = async () => ({ granted: false, proposalId: "prop-1" });
    const out = await call(
      {
        sessionId: work,
        addBlockedBySessionIds: [prereq],
        removeBlockedBySessionIds: [kept],
      },
      AGENT
    );
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: prereq, status: "proposed", proposalId: "prop-1" },
    ]);
    expect(out.blockerRemovals).toEqual([
      { blockerSessionId: kept, status: "proposed", proposalId: "prop-1" },
    ]);
    expect(await blockersOf(work)).toEqual([kept]);
    expect(
      h.permCalls.map((c) => [c.subjectType, c.action, c.agentUserId])
    ).toEqual([
      ["link", "create", AGENT],
      ["link", "delete", AGENT],
    ]);
    expect(h.permCalls[1]!.data).toMatchObject({
      fromType: "session",
      fromId: work,
      toType: "session",
      toId: kept,
      linkType: "blocked_by",
    });
  });

  it("the URL lens's `projectId` (equal to the session's own) is not a field update; a different one is", async () => {
    const project = randomUUID();
    const work = await seedSession(USER, project);
    const prereq = await seedSession(USER);
    await call({
      sessionId: work,
      projectId: project,
      workspaceId: randomUUID(),
      addBlockedBySessionIds: [prereq],
    });
    expect(h.updates).toHaveLength(0);
    const other = randomUUID();
    const out = await call({
      sessionId: work,
      projectId: other,
      removeBlockedBySessionIds: [prereq],
    });
    expect(h.updates).toEqual([
      expect.objectContaining({ sessionId: work, projectId: other }),
    ]);
    expect(out).toMatchObject({
      status: "updated",
      blockerRemovals: [{ blockerSessionId: prereq, status: "removed" }],
    });
  });

  it("refuses malformed or contradictory lists whole — NOTHING WAS CHANGED", async () => {
    const work = await seedSession(USER);
    const prereq = await seedSession(USER);
    expect(
      await call({ sessionId: work, addBlockedBySessionIds: ["not-a-uuid"] })
    ).toMatchObject({ error: expect.stringMatching(/NOTHING WAS CHANGED/) });
    expect(
      await call({
        sessionId: work,
        addBlockedBySessionIds: [prereq],
        removeBlockedBySessionIds: [prereq],
      })
    ).toMatchObject({ error: expect.stringMatching(/in both/) });
    expect(await blockersOf(work)).toEqual([]);
  });

  it("a PR release rides the session id (`<id>:pr:<owner/name>#<n>`): the edge stores it in its one spelling, reported under the bare id", async () => {
    const work = await seedSession(USER);
    const owner = await seedSession(USER);
    const out = await call({
      sessionId: work,
      addBlockedBySessionIds: [`${owner}:pr:Synap-core/Backend#12`],
    });
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: owner, status: "linked", inserted: 1 },
    ]);
    const rows = await q<{ to_id: string; metadata: unknown }>(
      `select to_id, metadata from links where link_type = 'blocked_by' and state = 'active' and from_id = $1`,
      [work]
    );
    expect(rows.rows).toEqual([
      { to_id: owner, metadata: { releaseOn: "pr:synap-core/backend#12" } },
    ]);
  });

  it("an existing link keeps its release: the same PR again is idempotent; another PR, or a PR on a plain link, is refused with its reason", async () => {
    const work = await seedSession(USER);
    const owner = await seedSession(USER);
    const plain = await seedSession(USER);
    const pr = (n: number) => `${owner}:pr:Synap-core/backend#${n}`;
    await call({ sessionId: work, addBlockedBySessionIds: [pr(12)] });
    await call({ sessionId: work, addBlockedBySessionIds: [plain] });

    const again = await call({
      sessionId: work,
      addBlockedBySessionIds: [pr(12), owner],
    });
    expect(again.blockerLinks).toEqual([
      { blockerSessionId: owner, status: "linked", inserted: 0 },
      { blockerSessionId: owner, status: "linked", inserted: 0 },
    ]);
    const other = await call({
      sessionId: work,
      addBlockedBySessionIds: [pr(13), `${plain}:pr:Synap-core/backend#14`],
    });
    expect(other.blockerLinks).toEqual([
      {
        blockerSessionId: owner,
        status: "failed",
        reason: "release_differs",
        message: expect.stringContaining("already waits on that session"),
      },
      {
        blockerSessionId: plain,
        status: "failed",
        reason: "release_differs",
        message: expect.stringContaining("already waits on that session"),
      },
    ]);
    // Nothing was rewritten: each link keeps the release it was made with.
    const rows = await q<{ to_id: string; metadata: unknown }>(
      `select to_id, metadata from links where link_type = 'blocked_by' and state = 'active' and from_id = $1`,
      [work]
    );
    expect(
      Object.fromEntries(rows.rows.map((r) => [r.to_id, r.metadata]))
    ).toEqual({
      [owner]: { releaseOn: "pr:synap-core/backend#12" },
      [plain]: {},
    });
  });

  it("refuses a malformed PR release at the door, whole — NOTHING WAS CHANGED", async () => {
    const work = await seedSession(USER);
    const owner = await seedSession(USER);
    for (const bad of [
      `${owner}:pr:backend#12`,
      `${owner}:pr:Synap-core/backend#0`,
      `${owner}:main:Synap-core/backend`,
      `${owner}:`,
    ]) {
      expect(
        await call({ sessionId: work, addBlockedBySessionIds: [bad] })
      ).toMatchObject({
        error: expect.stringMatching(
          /pr:<owner\/name>#<n>.*NOTHING WAS CHANGED/
        ),
      });
    }
    // A removal names the session alone.
    expect(
      await call({
        sessionId: work,
        removeBlockedBySessionIds: [`${owner}:pr:Synap-core/backend#12`],
      })
    ).toMatchObject({ error: expect.stringMatching(/NOTHING WAS CHANGED/) });
    expect(await blockersOf(work)).toEqual([]);
  });

  it("an AGENT's deferred PR release files the PR with the proposal (`metadata.releaseOn`)", async () => {
    const work = await seedSession(USER);
    const owner = await seedSession(USER);
    h.perm = async () => ({ granted: false, proposalId: "prop-pr" });
    const out = await call(
      {
        sessionId: work,
        addBlockedBySessionIds: [`${owner}:pr:Synap-core/backend#12`],
      },
      AGENT
    );
    expect(out.blockerLinks).toEqual([
      { blockerSessionId: owner, status: "proposed", proposalId: "prop-pr" },
    ]);
    expect(h.permCalls[0]!.data).toMatchObject({
      fromId: work,
      toId: owner,
      linkType: "blocked_by",
      metadata: { releaseOn: "pr:synap-core/backend#12" },
    });
    expect(await blockersOf(work)).toEqual([]);
  });

  it("a session that is not the caller's is not found, and nothing is written", async () => {
    const theirs = await seedSession(OTHER);
    const prereq = await seedSession(OTHER);
    expect(
      await call({ sessionId: theirs, addBlockedBySessionIds: [prereq] })
    ).toMatchObject({ error: expect.stringMatching(/not found/) });
    expect(await blockersOf(theirs)).toEqual([]);
  });

  it("alsoServesTrackIds files the session under more goals through the serves door, and touches nothing else", async () => {
    const work = await seedSession(USER);
    const g1 = randomUUID();
    const g2 = randomUUID();
    const out = await call(
      { sessionId: work, alsoServesTrackIds: [g1, g2] },
      AGENT
    );
    expect(h.serves).toEqual([
      {
        sessionId: work,
        trackIds: [g1, g2],
        userId: USER,
        agentUserId: AGENT,
        door: "mcp:synap_update_session",
      },
    ]);
    expect(out.servesLinks).toEqual([
      { trackId: g1, status: "linked" },
      { trackId: g2, status: "linked" },
    ]);
    // A links-only call never reaches the update membrane.
    expect(h.updates).toHaveLength(0);
  });

  it("refuses a malformed alsoServesTrackIds whole, and another user's session is not found", async () => {
    const work = await seedSession(USER);
    expect(
      await call({ sessionId: work, alsoServesTrackIds: ["not-a-uuid"] })
    ).toMatchObject({ error: expect.stringMatching(/NOTHING WAS CHANGED/) });
    expect(
      await call({
        sessionId: work,
        alsoServesTrackIds: Array.from({ length: 6 }, () => randomUUID()),
      })
    ).toMatchObject({ error: expect.stringMatching(/at most 5/) });
    const theirs = await seedSession(OTHER);
    expect(
      await call({ sessionId: theirs, alsoServesTrackIds: [randomUUID()] })
    ).toMatchObject({ error: expect.stringMatching(/not found/) });
    expect(h.serves).toHaveLength(0);
  });
});
