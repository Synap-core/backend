/**
 * A DROPPED BLOCKER IS RELEASED, NOT DELETED (links plan L5, decision
 * 0180ee35), through the REAL session blocker doors (`addSessionBlocker`,
 * `removeSessionBlocker`) and the REAL dependency read (`readDependencyState`)
 * on one PGlite built from every schema table, with the partial unique edge
 * (0535) the release needs. Only the log writer and the owed dispatch are
 * captured.
 *
 * Each case rules a wrong door out:
 *   - a drop keeps the row, released, with who, when and why, and the session
 *     no longer reads as blocked (a door that deletes again leaves no row:
 *     the negative control);
 *   - the pair links again as a NEW active row beside the released one;
 *   - a drop that names no reason (the older remove argument) is a release
 *     with the default words, never a delete;
 *   - a `replaces` edge dropped through the same door is released too.
 *
 * And its Wait (R3b, `release_link`), through the REAL Waits evaluator and
 * the REAL session status door (the move is on the transition log):
 *   - a blocker that DELIVERS releases the link with its reason, the row
 *     stays, and the pair links again with a Wait of its own (no Wait bound,
 *     or a release without the rule: the negative control);
 *   - a blocker that ends WITHOUT delivering leaves the link holding (the
 *     dependent re-plans) and its Wait WAITING (`not_yet`): reopened and
 *     delivered later, it still releases the link (a Wait ended `lost`
 *     here leaves the link active for good: the negative control);
 *   - a blocker that ends, is reopened before the Wait is judged, then
 *     delivers: the link is released exactly once;
 *   - a link the dependent dropped first cancels its Wait.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));

import {
  addSessionBlocker,
  removeSessionBlocker,
} from "../../focus-sessions/session-blocked-by.js";
import {
  dropDependencyEdge,
  DROPPED_WITHOUT_REASON,
  readDependencyState,
} from "../dependency-links.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { releaseLinkWaitEffect } from "../blocked-by-waits.js";
import { db as podDb, setSessionStatus } from "@synap/database";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";

const USER = "user-l5";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status) values ($1, $2, 'work', 'active')`,
    [id, USER]
  );
  return id;
}

type Row = {
  id: string;
  state: string;
  released_by: string | null;
  released_at: string | null;
  release_reason: string | null;
};
const rowsOf = (from: string, to: string, type = "blocked_by") =>
  q<Row>(
    `select id, state, released_by, released_at, release_reason from links
       where from_id = $1 and to_id = $2 and link_type = $3
       order by created_at`,
    [from, to, type]
  ).then((r) => r.rows);

const blocked = (sessionId: string) =>
  readDependencyState({ kind: "session", id: sessionId }, USER).then(
    (s) => s.blocked
  );

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0535, the contract step of 0495): a
  // released pair can be linked again. The DDL helper emits no index.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
}, 120_000);

describe("a dropped blocker is released, not deleted (L5)", () => {
  it("keeps the row with who, when and why; the session no longer waits on it", async () => {
    const [a, b] = [await session(), await session()];
    await expect(
      addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toMatchObject({ linked: true });
    expect(await blocked(a)).toBe(true);

    await expect(
      removeSessionBlocker({
        sessionId: a,
        blockerSessionId: b,
        userId: USER,
        reason: "Not needed after the re-plan",
      })
    ).resolves.toEqual({ removed: true });

    const rows = await rowsOf(a, b);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "released",
      released_by: USER,
      release_reason: "Not needed after the re-plan",
    });
    expect(rows[0]!.released_at).not.toBeNull();
    expect(await blocked(a)).toBe(false);
    // A second drop finds nothing holding: absent, never a second release.
    await expect(
      removeSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toEqual({ removed: false, reason: "no_edge" });
  });

  it("links the pair again as a new row; the released one stays", async () => {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "Paused for now",
    });
    await expect(
      addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toMatchObject({ linked: true, inserted: 1 });
    expect((await rowsOf(a, b)).map((r) => r.state)).toEqual([
      "released",
      "active",
    ]);
    expect(await blocked(a)).toBe(true);
  });

  it("a drop with no reason (the older remove argument) is a release in default words", async () => {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: DROPPED_WITHOUT_REASON,
      }),
    ]);
  });

  it("a replaces edge dropped through the same door is released too", async () => {
    const [retry, failed] = [await session(), await session()];
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
         values ($1, 'session', $2, 'session', $3, 'replaces', '{}'::jsonb, 'active', now())`,
      [randomUUID(), retry, failed]
    );
    await expect(
      dropDependencyEdge({
        edge: {
          fromType: "session",
          fromId: retry,
          toType: "session",
          toId: failed,
          linkType: "replaces",
        },
        userId: USER,
        reason: "The retry was abandoned",
      })
    ).resolves.toEqual({ removed: 1 });
    expect(await rowsOf(retry, failed, "replaces")).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: "The retry was abandoned",
      }),
    ]);
  });
});

describe("a blocked_by link releases itself when its blocker delivers (R3b)", () => {
  type WaitRow = { id: string; state: string; outcome_code: string | null };
  const waitsOf = (linkId: string) =>
    q<WaitRow & { until_ref: string; until_to: string | null }>(
      `select id, state, outcome_code, until_ref, until_to from waits
         where subject_type = 'link' and subject_id = $1 and origin = 'blocked_by'
         order by created_at`,
      [linkId]
    ).then((r) => r.rows);
  const evaluate = (waitId: string) =>
    evaluateWait({ waitId, eventId: null, why: "event" });
  const move = (sessionId: string, from: string, to: string) =>
    setSessionStatus(podDb, {
      sessionId,
      from: from as never,
      to: to as never,
      actor: { kind: "human", userId: USER },
    });
  async function linked(): Promise<{ a: string; b: string; linkId: string }> {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    const [row] = await rowsOf(a, b);
    return { a, b, linkId: row!.id };
  }

  beforeAll(() => {
    registerWaitEffect("release_link", releaseLinkWaitEffect);
  });
  afterAll(() => {
    registerWaitEffect("release_link", null);
  });

  it("binds one Wait with the link: until the blocker ends", async () => {
    const { b, linkId } = await linked();
    expect(await waitsOf(linkId)).toEqual([
      expect.objectContaining({
        state: "waiting",
        until_ref: `focus_session:${b}`,
        until_to: "ended",
      }),
    ]);
  });

  it("the blocker delivers: the link is released with its reason, the row stays, the pair links again", async () => {
    const { a, b, linkId } = await linked();
    const [wait] = await waitsOf(linkId);
    expect(await evaluate(wait!.id)).toBe("waiting");
    await move(b, "active", "closed");
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await evaluate(wait!.id)).toBe("ended");

    const rows = await rowsOf(a, b);
    expect(rows).toEqual([
      expect.objectContaining({
        id: linkId,
        state: "released",
        released_by: USER,
        release_reason: "The session it waited on delivered",
      }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "fired", outcome_code: "met" },
    ]);
    expect(await blocked(a)).toBe(false);

    await expect(
      addSessionBlocker({ sessionId: a, blockerSessionId: b, userId: USER })
    ).resolves.toMatchObject({ linked: true, inserted: 1 });
    const again = await rowsOf(a, b);
    expect(again.map((r) => r.state)).toEqual(["released", "active"]);
    expect(await waitsOf(again[1]!.id)).toMatchObject([{ state: "waiting" }]);
  });

  it("the blocker ends without delivering: the link keeps holding, its Wait waits on", async () => {
    const { a, b, linkId } = await linked();
    await move(b, "active", "cancelled");
    const [wait] = await waitsOf(linkId);
    expect(await evaluate(wait!.id)).toBe("waiting");
    // Judged again (the safety net): still nothing written.
    expect(await evaluate(wait!.id)).toBe("waiting");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "waiting", outcome_code: null },
    ]);
    expect(await blocked(a)).toBe(true);

    // Reopened and delivered later: the same Wait releases the link.
    await move(b, "cancelled", "active");
    await move(b, "active", "closed");
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "released" }),
    ]);
    expect(await blocked(a)).toBe(false);
  });

  it("done, reopened before the Wait is judged, done again: the link is released exactly once", async () => {
    const { a, b, linkId } = await linked();
    const [wait] = await waitsOf(linkId);
    await move(b, "active", "closed");
    await move(b, "closed", "active");
    // The Wait fires on the first end, but the blocker is open again.
    expect(await evaluate(wait!.id)).toBe("waiting");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([{ state: "waiting" }]);
    expect(await blocked(a)).toBe(true);

    await move(b, "active", "closed");
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await evaluate(wait!.id)).toBe("ended");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        id: linkId,
        state: "released",
        released_by: USER,
        release_reason: "The session it waited on delivered",
      }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "fired", outcome_code: "met" },
    ]);
    // One release: one owed fact (the owed dispatch is not run here).
    const released = await q<{ n: number }>(
      `select count(*)::int as n from event_outbox
         where subject_key = $1 and type = 'link.release.completed'`,
      [`link:${linkId}`]
    );
    expect(released.rows[0]!.n).toBe(1);
    expect(await blocked(a)).toBe(false);
  });

  it("a link the dependent dropped first cancels its Wait", async () => {
    const { a, b, linkId } = await linked();
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "Done another way",
    });
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "cancelled", outcome_code: "link_dropped" },
    ]);
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: "Done another way",
      }),
    ]);
  });
});

describe("a blocked_by link released by its PR's merge (releaseOn, D6a)", () => {
  const REPO = "Synap-core/backend";
  const prRef = (n: number) => `pr:synap-core/backend#${n}`;
  let lastPr = 700;
  type WaitRow = {
    id: string;
    state: string;
    outcome_code: string | null;
    until_ref: string;
    until_to: string | null;
  };
  const waitsOf = (linkId: string) =>
    q<WaitRow>(
      `select id, state, outcome_code, until_ref, until_to from waits
         where subject_type = 'link' and subject_id = $1 and origin = 'blocked_by'
         order by created_at`,
      [linkId]
    ).then((r) => r.rows);
  const evaluate = (waitId: string) =>
    evaluateWait({ waitId, eventId: null, why: "event" });
  const move = (sessionId: string, from: string, to: string) =>
    setSessionStatus(podDb, {
      sessionId,
      from: from as never,
      to: to as never,
      actor: { kind: "human", userId: USER },
    });
  /** A dev fact the link's owner recorded (what the bridge posts). */
  const devFact = (
    type: string,
    number: number,
    laterMs = 1_000,
    trust?: string
  ) =>
    q(
      `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
         values ($1, $2, $3, $4, 'observation', $5::jsonb, $6)`,
      [
        randomUUID(),
        type,
        USER,
        randomUUID(),
        JSON.stringify({
          repo: REPO,
          number,
          url: `https://github.com/${REPO}/pull/${number}`,
          intoDefault: true,
          ...(trust ? { trust } : {}),
        }),
        new Date(Date.now() + laterMs),
      ]
    );
  const openBlockersOf = (sessionId: string) =>
    readDependencyState({ kind: "session", id: sessionId }, USER).then(
      (s) => s.openBlockers
    );
  async function linkedOnPr(): Promise<{
    a: string;
    b: string;
    linkId: string;
    pr: number;
  }> {
    const [a, b] = [await session(), await session()];
    const pr = ++lastPr;
    await expect(
      addSessionBlocker({
        sessionId: a,
        blockerSessionId: b,
        userId: USER,
        releaseOn: prRef(pr),
      })
    ).resolves.toMatchObject({ linked: true, inserted: 1 });
    const [row] = await rowsOf(a, b);
    return { a, b, linkId: row!.id, pr };
  }

  beforeAll(() => {
    registerWaitEffect("release_link", releaseLinkWaitEffect);
  });
  afterAll(() => {
    registerWaitEffect("release_link", null);
  });

  it("binds its Wait on the PR settling, never on the blocker ending", async () => {
    const { linkId, pr } = await linkedOnPr();
    expect(await waitsOf(linkId)).toEqual([
      expect.objectContaining({
        state: "waiting",
        until_ref: prRef(pr),
        until_to: "settles",
      }),
    ]);
  });

  it("the blocker session closing alone holds; the PR's merge releases it as 'dependency merged'", async () => {
    const { a, b, linkId, pr } = await linkedOnPr();
    const [wait] = await waitsOf(linkId);
    await move(b, "active", "closed");
    // The session delivered, but the edge waits on its PR: still held, and
    // the reads say what it waits on.
    expect(await evaluate(wait!.id)).toBe("waiting");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await blocked(a)).toBe(true);
    expect(await openBlockersOf(a)).toEqual([
      expect.objectContaining({
        kind: "session",
        id: b,
        dropped: false,
        releaseOn: prRef(pr),
      }),
    ]);

    await devFact("dev.pr_merged", pr);
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        id: linkId,
        state: "released",
        released_by: USER,
        release_reason: "dependency merged",
      }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "fired", outcome_code: "met" },
    ]);
    expect(await blocked(a)).toBe(false);
  });

  it("a merge fact from a source with only a shared secret (trust asserted) releases nothing; the keyed copy releases it", async () => {
    const { a, b, linkId, pr } = await linkedOnPr();
    const [wait] = await waitsOf(linkId);
    await devFact("dev.pr_merged", pr, 1_000, "asserted");
    expect(await evaluate(wait!.id)).toBe("waiting");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await blocked(a)).toBe(true);

    await devFact("dev.pr_merged", pr, 2_000, "keyed");
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "released" }),
    ]);
  });

  it("merged while the blocker session is still open: released all the same", async () => {
    const { a, linkId, pr } = await linkedOnPr();
    const [wait] = await waitsOf(linkId);
    await devFact("dev.pr_merged", pr);
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await blocked(a)).toBe(false);
  });

  it("a PR closed without merging keeps the link held and says so: dropped, with its PR; never released", async () => {
    const { a, b, linkId, pr } = await linkedOnPr();
    const [wait] = await waitsOf(linkId);
    await devFact("dev.pr_closed", pr);
    expect(await evaluate(wait!.id)).toBe("superseded");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "superseded", outcome_code: "closed_unmerged" },
    ]);
    expect(await blocked(a)).toBe(true);
    expect(await openBlockersOf(a)).toEqual([
      expect.objectContaining({ id: b, dropped: true, releaseOn: prRef(pr) }),
    ]);
    // The dependent re-plans: dropping the link is what frees it.
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "The PR was abandoned",
    });
    expect(await blocked(a)).toBe(false);
  });

  it("closed is terminal: the PR reopened and merged later does NOT release the link; the re-plan does", async () => {
    const { a, b, linkId, pr } = await linkedOnPr();
    const [wait] = await waitsOf(linkId);
    await devFact("dev.pr_closed", pr);
    expect(await evaluate(wait!.id)).toBe("superseded");
    await devFact("dev.pr_opened", pr, 2_000);
    await devFact("dev.pr_merged", pr, 3_000);
    // The ended Wait is not judged again: nothing releases the link.
    expect(await evaluate(wait!.id)).not.toBe("fired");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({ id: linkId, state: "active" }),
    ]);
    expect(await waitsOf(linkId)).toMatchObject([
      { state: "superseded", outcome_code: "closed_unmerged" },
    ]);
    expect(await openBlockersOf(a)).toEqual([
      expect.objectContaining({ id: b, dropped: true, releaseOn: prRef(pr) }),
    ]);
    // The re-plan: drop it and link it again on the PR; the new link's own
    // Wait reads the merge and releases it.
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "Re-linked on the reopened PR",
    });
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      releaseOn: prRef(pr),
    });
    const again = (await rowsOf(a, b)).find((r) => r.state === "active")!;
    const [fresh] = await waitsOf(again.id);
    expect(await evaluate(fresh!.id)).toBe("fired");
    expect(await blocked(a)).toBe(false);
  });

  it("a PR already merged before the link is made: its first evaluation releases it", async () => {
    const [a, b] = [await session(), await session()];
    const pr = ++lastPr;
    await devFact("dev.pr_merged", pr, -60_000);
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      releaseOn: prRef(pr),
    });
    const [row] = await rowsOf(a, b);
    const [wait] = await waitsOf(row!.id);
    expect(await evaluate(wait!.id)).toBe("fired");
    expect(await rowsOf(a, b)).toEqual([
      expect.objectContaining({
        state: "released",
        release_reason: "dependency merged",
      }),
    ]);
    expect(await blocked(a)).toBe(false);
  });

  it("the producer refuses another PR on an existing link (the approval path's door), and takes the same PR again", async () => {
    const { a, b, pr } = await linkedOnPr();
    await expect(
      addSessionBlocker({
        sessionId: a,
        blockerSessionId: b,
        userId: USER,
        releaseOn: prRef(pr + 1000),
      })
    ).resolves.toEqual({ linked: false, reason: "release_differs" });
    await expect(
      addSessionBlocker({
        sessionId: a,
        blockerSessionId: b,
        userId: USER,
        releaseOn: prRef(pr),
      })
    ).resolves.toMatchObject({ linked: true, inserted: 0 });
    expect(await openBlockersOf(a)).toEqual([
      expect.objectContaining({ id: b, releaseOn: prRef(pr) }),
    ]);
  });

  it("a link without releaseOn reads as before: no PR named, released by its blocker delivering", async () => {
    const [a, b] = [await session(), await session()];
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
    });
    const [blocker] = await openBlockersOf(a);
    expect(blocker).toMatchObject({ id: b, dropped: false });
    expect(blocker).not.toHaveProperty("releaseOn");
  });
});
