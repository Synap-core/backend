/**
 * `session.needs_you` in the needs-you union, driven through the REAL
 * `signals.count` and `signals.list` procedures on PGlite.
 *
 * Originally two bugs, both introduced by the room-first notifications
 * (2026-09-25):
 *  1. `session.room_update` (informational: low priority, in-app only) counted
 *     as needing you, like a real ask.
 *  2. `session.needs_you` announces the SAME need the owed-slot row shows, so
 *     one session counted twice, and it kept counting after the slot was met.
 *
 * `session.room_update` was later retired outright (founder decision F,
 * 2026-09-25): its producer (`notifyRoomPost`'s update branch) and its
 * registry row were both removed, so bug 1's fix is now moot in production —
 * a stray row of that type is kept below only to prove it fell back to an
 * ordinary, unsuppressed item, not that anything still writes it.
 *
 * Real: `signals.count` / `signals.list`, `notifCenter.list` (user floor +
 * unread filter), `focusSessions.owed` (`listOwedSlots`, the owed predicate),
 * the open-question read (`sessionsWithOpenQuestion`), the registry's
 * `needsYou` roles, the pure union. Tables come from the Drizzle definitions.
 *
 * Stubbed, and why:
 *  - `proposals.groups`: the proposal half is not under test and needs the
 *    whole proposal schema. It returns an empty queue.
 *  - `countProjectSessionsAwaitingReview`: project-scope only.
 *
 * NOT covered: the per-project badge (`countByProject`) takes no notification
 * half at all (a container scope is proposals + owed only), so neither bug can
 * reach it. That is asserted below, not assumed.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("../notifications/subject-access.js", () => ({
  // Who may open what it is about: `notices-follow-their-reader`.
  withholdUnreadable: async (_userId: string, rows: unknown[]) => rows,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        // The kind door of the derived decision rows (`profileSlugRows`).
        profiles: actual.profiles as never,
        focusSessions: actual.focusSessions as never,
        notifications: actual.notifications as never,
        messages: actual.messages as never,
      },
    }),
  };
});

vi.mock("./proposals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./proposals.js")>()),
  proposalsRouter: {
    createCaller: () => ({
      groups: async () => ({
        groups: [],
        distinct: 0,
        scanTruncated: false,
      }),
    }),
  },
}));

// The access-request halves (pod admins): pinned by their own PGlite suite
// (`access-requests.pglite.test.ts`); empty here, as for a member.
vi.mock("../services/signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async () => ({ rows: [], truncated: false }),
  listPendingAppRequests: async () => ({ rows: [], truncated: false }),
  listPendingKeyRequests: async () => ({ rows: [], truncated: false }),
}));
// The broken-connection half: pinned by its own PGlite suite
// (`broken-connections.pglite.test.ts`); none here.
// The sessions waiting on a permission (D-R1): pinned by their own suites
// (`needs-you-folds.tripwire.test.ts`, `permission-sessions.pglite.test.ts`);
// none here (this file creates no session_runners table).
vi.mock("../services/signals/permission-sessions.js", () => ({
  // 0497: the population read the router calls (terminal waits + nobody runs).
  listSessionsWaitingOnYouToRun: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsWaitingForPermission: async () => ({
    sessions: [],
    truncated: false,
  }),
}));
vi.mock("../services/signals/broken-connections.js", () => ({
  listBrokenConnections: async () => ({ rows: [], truncated: false }),
}));
// Guides an install left off: pinned by their own PGlite suite
// (`guides-left-off.pglite.test.ts`); none here.
vi.mock(
  "../services/capabilities/guides-left-off.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listGuidesOff: async () => [],
  })
);
// What recent approvals landed that needs the person: pinned by its own
// PGlite suite (`landed-needs.pglite.test.ts`); none here.
vi.mock("../services/signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
// The viewer's open space invites: pinned by their own PGlite suite
// (`space-invites.pglite.test.ts`); none here.
vi.mock("../services/signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
// The "Make them goals" card's read: pinned by its own PGlite suite
// (`signals.convertible-goals.pglite.test.ts`); none here.
vi.mock("../services/signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));
vi.mock("../services/projects/project-needs-you.js", () => ({
  countProjectSessionsAwaitingReview: async () => ({
    review: 0,
    truncated: false,
  }),
  listProjectSessionsAwaitingReview: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsAwaitingReview: async () => ({
    sessions: [],
    truncated: false,
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  db,
  focusSessions,
  notifications,
  messages,
  channels,
  channelMembers,
  users,
  workspaces,
  workspaceMembers,
  apiKeys,
  accessRequests,
  podMembers,
  projectMembers,
  chatTurns,
  events,
  playbookRuns,
  proposals,
  entities,
  profiles,
  entityFacets,
  projectTracks,
} from "@synap/database";
import { signalsRouter } from "./signals.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const USER = "user-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${c.name === "created_at" || c.name === "timestamp" ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWED_SLOT = {
  kind: "document",
  label: "Stripe key",
  status: "pending",
  owner: "human",
  // Fresh: an owed ask 7+ days old leaves the headline for Review later
  // (founder, 2026-10-26), which this test is not about.
  owedSince: new Date(Date.now() - 3_600_000).toISOString(),
  why: "the live restricted key",
};

async function seedSession(
  opts: { owed?: boolean; channelId?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3::jsonb, $4, '{}'::jsonb, '[]'::jsonb, $5, now(), now(), now())`,
    [
      id,
      USER,
      JSON.stringify(opts.owed ? [OWED_SLOT] : []),
      [],
      opts.channelId ?? null,
    ]
  );
  return id;
}

async function notify(
  type: string,
  sessionId: string,
  sourceType = "session"
): Promise<void> {
  await q(
    `insert into notifications (id, user_id, type, category, priority, title, body, source_type, source_id, actions, status, created_at)
     values ($1, $2, $3, 'ai', 'high', $4, '', $5, $6, '[]'::jsonb, 'unread', now())`,
    [
      randomUUID(),
      USER,
      type,
      `${type} for ${sessionId}`,
      sourceType,
      sessionId,
    ]
  );
}

async function question(
  channelId: string,
  opts: { answered?: boolean; kind?: string } = {}
): Promise<string> {
  const id = randomUUID();
  const roomPost: Record<string, unknown> = {
    kind: opts.kind ?? "question",
  };
  if (opts.answered) {
    roomPost.answer = {
      messageId: randomUUID(),
      answeredBy: USER,
      answeredAt: "2026-09-25T11:00:00.000Z",
      text: "here",
    };
  }
  await q(
    `insert into messages (id, channel_id, user_id, author_type, content, metadata, timestamp)
     values ($1, $2, $3, 'ai_agent', 'Which Stripe account?', $4::jsonb, now())`,
    [id, channelId, USER, JSON.stringify({ roomPost })]
  );
  return id;
}

const caller = () =>
  signalsRouter.createCaller({
    db,
    authenticated: true,
    userId: USER,
  } as never);
const count = () => caller().count({});
const list = () =>
  caller()
    .list({ lens: "needs-you" })
    .then((r) => r.signals);

describe("signals: session.needs_you in needs-you (session.room_update retired)", () => {
  beforeAll(async () => {
    // The session READ floor (`sessionReadableWhere`, roster branch) reads the
    // membership tables — the notification containers are resolved through it.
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
      accessRequests,
      podMembers,
      projectMembers,
      // The needs-you rule's facts (agent evidence, proposal waits).
      chatTurns,
      events,
      playbookRuns,
      proposals,
      // An agent's proposed decisions (derived needs-you rows, read
      // through the kind door: `proposed-decisions.ts`).
      entities,
      profiles,
      entityFacets,
      // The goal a row's session serves (`readSessionGoals`).
      projectTracks,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // The needs-you clock reads the agent clock's projection (0550): its
    // table and triggers, from the migrations, as on a pod.
    await installEventProjections((s) => h.client!.exec(s));
  });
  beforeEach(async () => {
    await h.client!.exec(
      "delete from focus_sessions; delete from notifications; delete from messages; delete from project_tracks;"
    );
  });

  it("session.room_update is retired (founder decision F, 2026-09-25): a stray legacy row neither counts nor lists (W2 calm)", async () => {
    const s = await seedSession();
    await notify("session.room_update", s);

    // Its producer is gone and `RETIRED_NOTIFICATION_TYPES` names it, so its
    // role is "informational": it stays in the bell's history, out of
    // needs-you (migration 0281 also marks legacy open rows read).
    expect((await count()).needsYou).toBe(0);
    expect(await list()).toHaveLength(0);
  });

  it("session.needs_you + the owed slot it announced = ONE entry, counted once", async () => {
    const s = await seedSession({ owed: true });
    await notify("session.needs_you", s);

    const c = await count();
    expect(c.needsYou).toBe(1);
    expect(c.blocked).toBe(1);
    expect(c.notifications).toBe(0);

    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "owed-slot",
      target: { kind: "session", id: s },
    });
  });

  it("an owed slot AND an open question about it: still ONE entry, counted once", async () => {
    // The case that separates the fold from the stale rule. With no question,
    // an unfolded pointer row is dropped as stale anyway, so the test above
    // cannot tell whether the fold ran (a negative control that removed the
    // fold stayed green there). Here the session has a live question too, so
    // only the fold keeps the count at 1.
    const channelId = randomUUID();
    const s = await seedSession({ owed: true, channelId });
    await question(channelId);
    await notify("session.needs_you", s);

    const c = await count();
    expect(c.needsYou).toBe(1);
    expect(c.blocked).toBe(1);
    expect(c.notifications).toBe(0);
    expect((await list()).map((r) => r.kind)).toEqual(["owed-slot"]);
  });

  it("session.needs_you after the slot was met = 0, though the row is still unread", async () => {
    const s = await seedSession({ owed: true });
    await notify("session.needs_you", s);
    expect((await count()).needsYou).toBe(1);

    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [s, JSON.stringify([{ ...OWED_SLOT, status: "done" }])]
    );
    const unread = await q<{ n: number }>(
      `select count(*)::int as n from notifications where status = 'unread'`
    );
    expect(unread.rows[0]!.n).toBe(1);
    expect((await count()).needsYou).toBe(0);
    expect(await list()).toEqual([]);
  });

  it("session.needs_you for an open room question (no slot) counts 1; answered = 0", async () => {
    const channelId = randomUUID();
    const s = await seedSession({ channelId });
    const qid = await question(channelId);
    await notify("session.needs_you", s);

    expect((await count()).needsYou).toBe(1);
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "notification",
      target: { kind: "session", id: s },
    });

    await q(
      `update messages set metadata = jsonb_set(metadata, '{roomPost,answer}', $2::jsonb) where id = $1`,
      [
        qid,
        JSON.stringify({
          messageId: "m",
          answeredBy: USER,
          answeredAt: "t",
          text: "x",
        }),
      ]
    );
    expect((await count()).needsYou).toBe(0);
  });

  it("the pointer row IS the question: its title is the open question's words, never 'Needs you: <session>' (plan 25a50ba4 L2)", async () => {
    const channelId = randomUUID();
    const s = await seedSession({ channelId });
    await question(channelId);
    await notify("session.needs_you", s);

    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "notification",
      title: "Which Stripe account?",
      // The session stays the row's door and its source.
      target: { kind: "session", id: s },
      source: { kind: "session", id: s },
    });
  });

  it("the row names the goal its session serves, read once for the page (plan 25a50ba4 L2)", async () => {
    const channelId = randomUUID();
    const s = await seedSession({ channelId });
    await question(channelId);
    await notify("session.needs_you", s);
    const track = randomUUID();
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Mascotte Minerve en 3D', 'active')`,
      [track, randomUUID(), USER]
    );
    await q(`update focus_sessions set track_id = $2 where id = $1`, [
      s,
      track,
    ]);

    const rows = await list();
    expect(rows.map((r) => r.goal)).toEqual([
      { id: track, name: "Mascotte Minerve en 3D" },
    ]);
    const nyRows = (await caller().needsYou({})).rows.needs_you;
    expect(nyRows.map((r) => r.goal)).toEqual([
      { id: track, name: "Mascotte Minerve en 3D" },
    ]);
  });

  it("a grade folded under its open question is ONE headline card, and the count says 1 (finding 70f4b9fd)", async () => {
    // Live: the fold (L6b) hid the grade from the count, not from the rows.
    const s = await seedSession();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const ask = (label: string, extra: object = {}) => ({
      label,
      kind: "decision",
      owner: "human",
      status: "pending",
      blockedReason: "decision",
      askedBy: "agent-1",
      owedSince: at,
      ask: { mode: "confirm" },
      ...extra,
    });
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        s,
        JSON.stringify([
          ask("États lisibles à 34 px", { key: "lisible-34px" }),
          ask("Check: États lisibles à 34 px", {
            kind: "criterion",
            criterionKey: "check-etats",
            foldedInto: { key: "lisible-34px", at },
          }),
        ]),
      ]
    );

    const read = await caller().needsYou({});
    expect(read.rows.needs_you.map((r) => r.title)).toEqual([
      "États lisibles à 34 px",
    ]);
    expect(read.count.folds.needsYou).toBe(1);
    expect(read.count.needsYou).toBe(read.rows.needs_you.length);
    expect((await list()).map((r) => r.title)).toEqual([
      "États lisibles à 34 px",
    ]);
  });

  it("an agent UPDATE post in the room is not an open question", async () => {
    const channelId = randomUUID();
    const s = await seedSession({ channelId });
    await question(channelId, { kind: "update" });
    await notify("session.needs_you", s);

    expect((await count()).needsYou).toBe(0);
  });

  it("the fold is keyed on the registry role, never on the session id: session.unblocked is From the system, not folded away", async () => {
    const s = await seedSession({ owed: true });
    await notify("session.unblocked", s, "system");
    await notify("session.needs_you", s);

    const c = await count();
    expect(c.blocked).toBe(1);
    expect(c.notifications).toBe(0);
    expect(c.needsYou).toBe(1);
    // No real asker: in the from_system fold, drawn and counted there.
    expect(c.folds.fromSystem).toBe(1);
    const rows = await list();
    expect(rows.map((r) => [r.kind, r.needsYouClass ?? null]).sort()).toEqual([
      ["notification", "from_system"],
      ["owed-slot", "needs_you"],
    ]);
  });

  it("the badge equals the list length across a mixed population", async () => {
    const owedS = await seedSession({ owed: true });
    const channelId = randomUUID();
    const askS = await seedSession({ channelId });
    await question(channelId);
    const metS = await seedSession();
    for (const s of [owedS, askS, metS]) {
      await notify("session.needs_you", s);
    }

    const c = await count();
    expect(c.needsYou).toBe(2);
    expect(await list()).toHaveLength(c.needsYou);
  });

  it("AI suggestions are their own bucket: never in needs-you, listed under lens suggestions", async () => {
    const s = await seedSession({ owed: true });
    await notify("ai.proactive.nudge", s, "ai_proactive");
    await notify("ai.proactive.suggestion", s, "ai_proactive");
    await notify("ai.proactive.health_check", s, "ai_proactive");

    const c = await count();
    expect(c.needsYou).toBe(1); // the owed slot only
    expect(c.notifications).toBe(0);
    expect(c.suggestions).toBe(3);

    expect((await list()).map((r) => r.kind)).toEqual(["owed-slot"]);
    const sugg = await caller()
      .list({ lens: "suggestions" })
      .then((r) => r.signals);
    expect(sugg).toHaveLength(3);
    expect(sugg.every((r) => r.kind === "notification")).toBe(true);
  });

  it("a project count carries the notifications whose SESSION is in the project (pointer still folds into the slot)", async () => {
    const P = "33333333-3333-4333-8333-333333333333";
    const s = await seedSession({ owed: true });
    await q(`update focus_sessions set project_id = $2 where id = $1`, [s, P]);
    await notify("session.needs_you", s);
    await notify("chat.mention", s);
    // A mention about a session in ANOTHER project must not reach this one.
    const other = await seedSession();
    await q(`update focus_sessions set project_id = $2 where id = $1`, [
      other,
      "44444444-4444-4444-8444-444444444444",
    ]);
    await notify("chat.mention", other);

    const [row] = await caller().countByProject({ projectIds: [P] });
    expect(row).toMatchObject({ status: "ok" });
    const c = (row as { count: { needsYou: number; notifications: number } })
      .count;
    expect(c.notifications).toBe(1);
    expect(c.needsYou).toBe(2);
    // The list says the same, and the mention joins its session's block.
    const rows = await caller()
      .list({ lens: "needs-you", projectId: P })
      .then((r) => r.signals);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.groupKey))).toEqual(
      new Set([`session:${s}`])
    );
  });

  it("a suggestion posted in a session's ROOM survives that session's project and session scopes", async () => {
    const P = "33333333-3333-4333-8333-333333333333";
    const room = randomUUID();
    const s = await seedSession({ channelId: room });
    await q(`update focus_sessions set project_id = $2 where id = $1`, [s, P]);
    const msg = await question(room, { kind: "update" });
    await q(
      `insert into notifications (id, user_id, type, category, priority, title, body, source_type, source_id, actions, status, created_at)
       values ($1, $2, 'ai.proactive.nudge', 'ai', 'normal', 'Try this', '', 'proactive_message', $3, '[]'::jsonb, 'unread', now())`,
      [randomUUID(), USER, msg]
    );
    for (const scope of [{ projectId: P }, { sessionId: s }]) {
      const sugg = await caller()
        .list({ lens: "suggestions", ...scope })
        .then((r) => r.signals);
      expect(sugg.map((x) => x.title)).toEqual(["Try this"]);
      expect(sugg[0]!.source).toMatchObject({ kind: "session", id: s });
    }
    const elsewhere = await caller()
      .list({
        lens: "suggestions",
        projectId: "44444444-4444-4444-8444-444444444444",
      })
      .then((r) => r.signals);
    expect(elsewhere).toEqual([]);
  });

  it("a container-scoped suggestions list is empty, never unnarrowed", async () => {
    const s = await seedSession();
    await notify("ai.proactive.nudge", s, "ai_proactive");
    const sugg = await caller()
      .list({
        lens: "suggestions",
        projectId: "33333333-3333-4333-8333-333333333333",
      })
      .then((r) => r.signals);
    expect(sugg).toEqual([]);
  });
});
