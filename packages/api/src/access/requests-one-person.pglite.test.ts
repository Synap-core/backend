/**
 * What is written when a personal request moves, and what is counted of it, is
 * its person's alone: Ana's request, in a space and a session Ben is in too.
 * An ordinary request reads as it always did.
 *
 * Real, on PGlite: the status door and its lines, the event floor, the
 * reaction log, the hold check, a room's frame check, a pod count, a source's
 * status, a conversation's proposed messages, a session's room, what an agent
 * is shown of a request, the revision, refusal and reopening doors, the
 * settling of a request's person with the bell rows it moves. Captured: the
 * queue. Not delivered: the facts a decision owes, and the live refresh.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  // PGlite is one connection: a revision reads who may decide through the
  // global handle while its transaction is open, which would wait for itself.
  Object.assign(db, {
    transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
  });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

const queued = vi.hoisted(() => [] as Array<{ queue: string; job: object }>);
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, job: object) => {
      queued.push({ queue, job });
      return "job";
    },
  }),
  dispatchOwed: async () => 0,
}));
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import * as database from "@synap/database";
import {
  and,
  assertHoldWaitRefOwned,
  db,
  eq,
  events,
  lifecycleTransitionOutbox,
  listReactionOutcomes,
  personalRequestOwner,
  proposals,
  recordReactionOutcomes,
  transitionProposal,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { requestsNotShown } from "../services/event-sync/sync-phase.js";
import { MEASURE_CHECK_VERB } from "../services/capabilities/measure-check.js";
import { readOpenWithoutWait } from "../services/health/metrics/work/open-without-wait.js";
import { countGoalReactionEffect } from "../services/reactions/count-goal-effect.js";
import { proposalsRouter } from "../routers/proposals.js";
import { listProposedMessages } from "../services/channels/person-channels.js";
import { findDraftOnChannel } from "../services/channels/person-send.js";
import { nameOfAwaited } from "../services/focus-sessions/close-ask.js";
import { readSessionRoom } from "../services/focus-sessions/session-room-read.js";
import { reviseProposal } from "../services/proposals/proposals-service.js";
import { writePodSettingsKey } from "../services/media-copy/backfill-media-copy.js";
import { settlePersonalRequests } from "../services/proposals/settle-personal-requests.js";
import { renderProposalForPrompt } from "../routers/proposals/render-for-prompt.js";
import { judgeRoomRead } from "../services/surfaces/frame-room-grant.js";
import { visibleProposalIds } from "../utils/proposal-visibility.js";
import { eventVisibleWhere } from "./event-visibility.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const [ANA, BEN] = [randomUUID(), randomUUID()];
const [SPACE, SESSION, ROOM] = [randomUUID(), randomUUID(), randomUUID()];
const WORDS = "do not write to Zed";

/** A person at the app's own proposal doors. */
const as = (userId: string) =>
  proposalsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const statusOf = async (id: string) =>
  (
    await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, id))
  )[0]!.status;
/** The payload of a request to create a note, `person`'s own (or nobody's). */
const newNote = (title: string, person: string | null) =>
  JSON.stringify({
    changeType: "create",
    data: { title, profileSlug: "note" },
    actsWithAccountOf: person,
  });
/** The two ways a row names its person: whom it is for, or who filed it. */
const NAMED_BY = [
  ["whom it is for", "created_by"],
  ["who filed it", "subject_user_id"],
] as const;

/** Ana's, filed in a session Ben owns. */
async function request(personal: boolean): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id, thread_id)
     values ($1,$2,$3,$4,$5,'{}'::jsonb,'pending',$6,$6,$7,$8)`,
    [
      id,
      SPACE,
      personal ? "messaging" : "entity",
      randomUUID(),
      personal ? "messaging.external.send" : "update",
      ANA,
      SESSION,
      ROOM,
    ]
  );
  return id;
}

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$2,'Shared')`,
    [SPACE, ANA]
  );
  for (const id of [ANA, BEN]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@test.test`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), SPACE, id]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id) values ($1,$2,$3,'Work','active',$4)`,
    [SESSION, BEN, SPACE, ROOM]
  );
});

describe("a request that is decided", () => {
  const refuse = async (personal: boolean) => {
    const id = await request(personal);
    await transitionProposal(db, {
      to: ProposalStatus.REJECTED,
      set: { reviewedBy: ANA, rejectionReason: WORDS },
      where: eq(proposals.id, id),
    });
    const rows = await db.select().from(lifecycleTransitionOutbox);
    const line = rows
      .map((r) => r.transition as { subjectId?: string; reason?: string })
      .find((t) => t.subjectId === id);
    const [row] = await db
      .select({ reason: proposals.rejectionReason })
      .from(proposals)
      .where(eq(proposals.id, id));
    return { line, kept: row!.reason };
  };

  it("personal: the line of its move holds no words; the request keeps them", async () => {
    const { line, kept } = await refuse(true);
    expect(line).toBeDefined();
    expect(line!.reason ?? null).toBeNull();
    expect(kept).toBe(WORDS);
    expect((await refuse(false)).line!.reason).toBe(WORDS);
  });

  /** Does this person read the log line `id`? */
  const reads = async (userId: string, id: string) =>
    (
      await db
        .select({ id: events.id })
        .from(events)
        .where(
          and(eq(events.id, id), eventVisibleWhere({ userId, roster: true }))
        )
    ).length === 1;

  it("a line about it is read by its person alone, named or not", async () => {
    const line = async (subject: [string, string], data: object) => {
      const id = randomUUID();
      await q(
        `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp)
         values ($1,'x.completed',$2,$3,$4::jsonb,$5,$6,'api',now())`,
        [id, subject[1], subject[0], JSON.stringify(data), ANA, SPACE]
      );
      return id;
    };
    for (const personal of [true, false]) {
      const id = await request(personal);
      const reviewed = await line(["proposal", id], {
        proposalStatus: "approved",
      });
      const rule = await line(["reaction", "builtin:x"], {
        source: `proposal:${id}`,
      });
      for (const event of [reviewed, rule]) {
        expect(await reads(ANA, event)).toBe(true);
        expect(await reads(BEN, event)).toBe(!personal);
      }
    }
  });

  it("what a rule did about it is listed to its person alone", async () => {
    const reactionId = `rule-${randomUUID()}`;
    const [own, plain] = [await request(true), await request(false)];
    for (const userId of [ANA, BEN])
      await recordReactionOutcomes(
        db,
        [own, plain].map((id) => ({
          reactionId,
          outcome: "applied" as const,
          code: "applied",
          reason: "Done.",
          userId,
          sourceTransitionId: null,
          source: `proposal:${id}`,
          target: null,
          to: null,
          chainId: null,
          depth: 1,
        }))
      );
    const listed = async (userId: string) =>
      (
        await listReactionOutcomes(db as never, {
          userId,
          reactionIds: [reactionId],
        })
      )
        .map((r) => r.source)
        .sort();
    expect(await listed(ANA)).toEqual(
      [`proposal:${own}`, `proposal:${plain}`].sort()
    );
    expect(await listed(BEN)).toEqual([`proposal:${plain}`]);
  });

  it("a line that names its subject otherwise than the request is still its person's", async () => {
    for (const personal of [true, false]) {
      const [event, correlation] = [randomUUID(), randomUUID()];
      const id = await request(personal);
      await q(
        `update proposals set requested_event_id = $2, correlation_id = $3 where id = $1`,
        [id, event, correlation]
      );
      await q(
        `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp, correlation_id)
         values ($1,'entity_facet.create.requested',$2,'entity_facet','{}'::jsonb,$3,$4,'api',now(),$5)`,
        [event, randomUUID(), ANA, SPACE, correlation]
      );
      expect(await reads(ANA, event)).toBe(true);
      expect(await reads(BEN, event)).toBe(!personal);
    }
  });

  it("asks nothing of the goal its session works for when others read it", async () => {
    const goal = async (space: string | null) => {
      const [track, session, project] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await q(
        `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'Project','active')`,
        [project, ANA, space]
      );
      await q(
        `insert into project_tracks (id, name, status, project_id, criteria) values ($1,'Goal','active',$3,$2::jsonb)`,
        [
          track,
          JSON.stringify([
            {
              key: "sent",
              statement: "Sent",
              check: {
                kind: "capability",
                capability: MEASURE_CHECK_VERB,
                params: {
                  op: "x",
                  params: { trackId: track, profileSlug: "note" },
                },
              },
            },
          ]),
          project,
        ]
      );
      await q(
        `insert into focus_sessions (id, user_id, goal, status, track_id) values ($1,$2,'Work','active',$3)`,
        [session, BEN, track]
      );
      return session;
    };
    const planned = async (personal: boolean, session: string) => {
      const id = await request(personal);
      await q(`update proposals set session_id = $2 where id = $1`, [
        id,
        session,
      ]);
      return (
        await countGoalReactionEffect.planFact!(
          { subjectId: id, transitionId: "t" } as never,
          { id: "r" } as never
        )
      ).length;
    };
    const [shared, hers] = [await goal(SPACE), await goal(null)];
    expect(await planned(false, shared)).toBe(1);
    expect(await planned(true, shared)).toBe(0);
    // A goal only Ana reads moves on her own request too.
    expect(await planned(true, hers)).toBe(1);
  });
});

describe("a request on Ana's own account", () => {
  /** In no session, its row naming her in one column only. */
  const hers = async (empty: (typeof NAMED_BY)[number][1]) => {
    const id = await request(true);
    await q(
      `update proposals set session_id = null, ${empty} = null where id = $1`,
      [id]
    );
    return id;
  };

  it.each(NAMED_BY)(
    "named by %s: she alone refuses it, and she alone reopens it",
    async (_how, empty) => {
      const id = await hers(empty);
      // Ben is an owner of the space it is filed in.
      await expect(as(BEN).reject({ proposalId: id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await statusOf(id)).toBe("pending");
      await expect(as(ANA).reject({ proposalId: id })).resolves.toMatchObject({
        success: true,
      });
      expect(await statusOf(id)).toBe("rejected");

      await expect(as(BEN).reopen({ proposalId: id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await statusOf(id)).toBe("rejected");
      await expect(as(ANA).reopen({ proposalId: id })).resolves.toEqual({
        success: true,
      });
      expect(await statusOf(id)).toBe("pending");
    }
  );

  it.each(NAMED_BY)(
    "named by %s: she alone leaves one of its items out",
    async (_how, empty) => {
      const id = await hers(empty);
      // In Ben's session, which Ana does not read: refusing is still hers.
      await q(
        `update proposals set session_id = $3, proposal_type = 'held_writes', data = $2::jsonb where id = $1`,
        [
          id,
          // As a held-writes pack stores its writes (`DeferredWrite`).
          JSON.stringify({
            deferredWrites: ["a", "b"].map((ref) => ({
              ref,
              subjectType: "entity",
              action: "create",
              data: { profileSlug: "note", title: `Note ${ref}` },
              sessionId: null,
              agentUserId: randomUUID(),
              userId: ANA,
              at: "2026-12-31T09:00:00.000Z",
              fingerprint: ref,
            })),
          }),
          SESSION,
        ]
      );
      const leftOut = async () => {
        const [row] = await db
          .select({ data: proposals.data })
          .from(proposals)
          .where(eq(proposals.id, id));
        return (row!.data as Record<string, unknown>).dispositions ?? {};
      };
      const refusal = (proposalId: string) =>
        as(BEN)
          .rejectItem({ proposalId, itemRef: "a" })
          .then(
            () => "left out",
            (e: { code: string; message: string }) => [e.code, e.message]
          );
      expect((await refusal(id))[0]).toBe("NOT_FOUND");
      expect(await refusal(id)).toEqual(await refusal(randomUUID()));
      expect(await leftOut()).toEqual({});
      await as(ANA).rejectItem({ proposalId: id, itemRef: "a" });
      expect(await leftOut()).toEqual({ a: { status: "reject" } });
      expect(await statusOf(id)).toBe("pending");
    }
  );

  it.each(NAMED_BY)(
    "named by %s: refused among others, it is answered as no request",
    async (_how, empty) => {
      const mine = await hers(empty);
      const plain = await request(false);
      await q(
        `update proposals set session_id = null, proposal_type = 'create', data = $2::jsonb where id = $1`,
        [plain, newNote("Shared", null)]
      );
      const bens = await request(true);
      await q(
        `update proposals set session_id = null, subject_user_id = $2, created_by = $2 where id = $1`,
        [bens, BEN]
      );
      const none = randomUUID();
      const answer = await as(BEN).batchReject({
        proposalIds: [bens, mine, plain, none],
      });
      expect([...answer.rejectedIds].sort()).toEqual([bens, plain].sort());
      const said = (id: string) => {
        const { proposalId, ...rest } = answer.results.find(
          (r) => r.proposalId === id
        )!;
        expect(proposalId).toBe(id);
        return rest;
      };
      expect(said(none)).toMatchObject({
        success: false,
        errorCode: "NOT_FOUND",
      });
      expect(said(mine)).toEqual(said(none));
      expect(await Promise.all([bens, mine, plain].map(statusOf))).toEqual([
        "rejected",
        "pending",
        "rejected",
      ]);
      // Ana's own no among others, in a session of Ben's she does not read.
      await q(`update proposals set session_id = $2 where id = $1`, [
        mine,
        SESSION,
      ]);
      const hersOnly = await as(ANA).batchReject({ proposalIds: [mine, none] });
      expect(hersOnly.rejectedIds).toEqual([mine]);
      expect(await statusOf(mine)).toBe("rejected");
    }
  );

  it("what a question waits on is named to her alone", async () => {
    const titled = async (person: string | null) => {
      const id = await request(false);
      await q(
        `update proposals set session_id = null, proposal_type = 'create', data = $2::jsonb where id = $1`,
        [id, newNote(WORDS, person)]
      );
      return `proposal:${id}`;
    };
    const own = await titled(ANA);
    expect(await nameOfAwaited(own, ANA)).toContain(WORDS);
    expect(await nameOfAwaited(own, BEN)).toBeNull();
    expect(await nameOfAwaited(await titled(null), BEN)).toContain(WORDS);
  });
});

describe("moving a request on somebody's own account to another space", () => {
  /** A space both own, one that is Ben's alone, and Ana's private record. */
  const [BOTH, BENS, RECORD] = [randomUUID(), randomUUID(), randomUUID()];
  beforeAll(async () => {
    for (const [space, people] of [
      [BOTH, [ANA, BEN]],
      [BENS, [BEN]],
    ] as const) {
      await q(`insert into workspaces (id, owner_id, name) values ($1,$2,$3)`, [
        space,
        BEN,
        `Space ${space}`,
      ]);
      for (const person of people)
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
          [randomUUID(), space, person]
        );
    }
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Ana alone','{}'::jsonb)`,
      [RECORD, ANA]
    );
  });
  const move = (userId: string, proposalId: string, workspaceId: string) =>
    as(userId).revise({ proposalId, data: {}, workspaceId });
  const spaceOf = async (id: string) =>
    (
      await db
        .select({ space: proposals.workspaceId })
        .from(proposals)
        .where(eq(proposals.id, id))
    )[0]!.space;
  const sees = async (userId: string, id: string) =>
    (await visibleProposalIds([id], userId)).has(id);

  /** Hers in no session: a message to send, or a change to her record. */
  const filed = {
    message: () => request(true),
    record: async () => {
      const id = await request(false);
      await q(
        `update proposals set workspace_id = null, target_id = $2, data = $3::jsonb where id = $1`,
        [
          id,
          RECORD,
          JSON.stringify({
            changeType: "update",
            data: { id: RECORD, title: "Renamed" },
            actsWithAccountOf: ANA,
          }),
        ]
      );
      return id;
    },
  };

  it.each(
    NAMED_BY.flatMap(([how, empty]) =>
      (["message", "record"] as const).map((what) => [how, what, empty])
    ) as Array<[string, keyof typeof filed, (typeof NAMED_BY)[number][1]]>
  )(
    "named by %s, a %s: she alone moves it; a message stays hers alone there, a record's change is the space's record gate's",
    async (_how, what, empty) => {
      const id = await filed[what]();
      await q(
        `update proposals set session_id = null, ${empty} = null where id = $1`,
        [id]
      );
      const before = await spaceOf(id);
      await expect(move(BEN, id, BOTH)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await spaceOf(id)).toBe(before);

      await expect(move(ANA, id, BOTH)).resolves.toEqual({ success: true });
      expect(await spaceOf(id)).toBe(BOTH);
      const [row] = await db
        .select()
        .from(proposals)
        .where(eq(proposals.id, id));
      expect(await sees(ANA, id)).toBe(true);
      if (what === "message") {
        // As the row says now, before anything reads it again.
        expect(personalRequestOwner(row!)).toBe(ANA);
        expect(await sees(BEN, id)).toBe(false);
        await expect(as(BEN).reject({ proposalId: id })).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
      } else {
        // In a space, her record is judged by the space's record gate: no
        // reading; the other member sees that it waits and cannot decide it.
        expect(personalRequestOwner(row!)).toBeUndefined();
        expect(await sees(BEN, id)).toBe(true);
        await expect(as(BEN).reject({ proposalId: id })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      }
    }
  );

  it("she moves it only to a space she may file in", async () => {
    // An ordinary request she made, too.
    const ordinary = async () => {
      const id = await request(false);
      await q(
        `update proposals set proposal_type = 'create', data = $2::jsonb where id = $1`,
        [
          id,
          JSON.stringify({
            ...JSON.parse(newNote("Plan", null)),
            sourceId: ANA,
          }),
        ]
      );
      return id;
    };
    for (const file of [filed.message, filed.record, ordinary]) {
      const id = await file();
      await q(`update proposals set session_id = null where id = $1`, [id]);
      const before = await spaceOf(id);
      await expect(move(ANA, id, BENS)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await spaceOf(id)).toBe(before);
    }
  });
});

describe("naming a request that is somebody else's own", () => {
  it("a hold on it is refused as one on no request; whoever asked may wait", async () => {
    const hold = (id: string, owner: string) =>
      assertHoldWaitRefOwned(
        db as never,
        { until: { moves: `proposal:${id}` } } as never,
        owner
      ).then(
        () => "held",
        (e: Error) => e.message
      );
    const own = await request(true);
    const refused = await hold(randomUUID(), BEN);
    expect(refused).not.toBe("held");
    expect(await hold(own, BEN)).toBe(refused);
    expect(await hold(await request(false), BEN)).toBe("held");
    // Ben asked, on Ana's account: he may wait for her answer.
    await q(
      `update proposals set subject_user_id = $2, data = $3::jsonb where id = $1`,
      [own, BEN, JSON.stringify({ actsWithAccountOf: ANA })]
    );
    expect(await hold(own, BEN)).toBe("held");
  });

  it("a room answers for it as for no request, and to its person", async () => {
    const ask = (id: string, userId: string) =>
      judgeRoomRead({
        op: "proposals.get",
        params: { id },
        channelId: ROOM,
        userId,
        grant: null,
      });
    const own = await request(true);
    expect(await ask(own, BEN)).toEqual(await ask(randomUUID(), BEN));
    expect((await ask(own, BEN)).ok).toBe(false);
    expect((await ask(own, ANA)).ok).toBe(true);
    expect((await ask(await request(false), BEN)).ok).toBe(true);
  });
});

describe("what is counted and shown to others", () => {
  it("a pod count leaves it out and names none", async () => {
    const count = async () => (await readOpenWithoutWait({} as never)).value;
    const before = await count();
    await request(true);
    expect(await count()).toBe(before);
    await request(false);
    expect(await count()).toBe(Number(before) + 1);
    expect(JSON.stringify(await readOpenWithoutWait({} as never))).not.toMatch(
      /messaging/
    );
  });

  it("a source's waiting import is shown to its person alone", async () => {
    const [own, plain] = [await request(true), await request(false)];
    const hidden = async (viewer: string | null) => [
      ...(await requestsNotShown([own, plain], viewer)),
    ];
    expect(await hidden(ANA)).toEqual([]);
    expect(await hidden(BEN)).toEqual([own]);
    expect(await hidden(null)).toEqual([own]);
  });
});

describe("a request nobody is left to decide", () => {
  const [ADMIN, LONE_AGENT, CHAT] = [randomUUID(), randomUUID(), randomUUID()];
  const SECRET = "The flat in Bacalan";

  beforeAll(async () => {
    const podAdmin = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1,$2,'human'), ($3,$4,'agent')`,
      [ADMIN, `${ADMIN}@test.test`, LONE_AGENT, `${LONE_AGENT}@test.test`]
    );
    await q(
      `insert into workspaces (id, owner_id, name, system_slug) values ($1,$2,'Pod admin','pod-admin')`,
      [podAdmin, ADMIN]
    );
    for (const space of [podAdmin, SPACE])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
        [randomUUID(), space, ADMIN]
      );
    await q(
      `insert into channels (id, user_id, workspace_id, title) values ($1,$2,$3,'Chat')`,
      [CHAT, ADMIN, SPACE]
    );
  });

  /** A session of the admin's whose room is a channel of theirs. */
  const sessionWithRoom = async () => {
    const [session, room] = [randomUUID(), randomUUID()];
    await q(
      `insert into channels (id, user_id, workspace_id, title, context_object_type, context_object_id) values ($1,$2,$3,'Room','focus_session',$4)`,
      [room, ADMIN, SPACE, session]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id) values ($1,$2,$3,'Work','active',$4)`,
      [session, ADMIN, SPACE, room]
    );
    return { session, room };
  };

  /** A message to send, or a plan, of `person`'s own, or nobody's (null). */
  const file = async (
    type: "messaging.external.send" | "capture.graph",
    person: string | null,
    session: string
  ) => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
       values ($1,$2,'entity',$3,$4,$5::jsonb,'pending',$6,$6,$7)`,
      [
        id,
        SPACE,
        randomUUID(),
        type,
        JSON.stringify({
          channelId: CHAT,
          body: SECRET,
          title: SECRET,
          summary: SECRET,
          reasoning: SECRET,
          operations:
            type === "capture.graph"
              ? [
                  {
                    op: "create_entity",
                    ref: "a",
                    title: SECRET,
                    profileSlug: "note",
                    targetWorkspaceId: SPACE,
                  },
                ]
              : undefined,
          actsWithAccountOf: person,
        }),
        person ?? LONE_AGENT,
        session,
      ]
    );
    return id;
  };

  it("a pod admin finds that it exists and none of its words, in a conversation, a room or an agent's reading", async () => {
    const { session, room } = await sessionWithRoom();
    const shown = async (id: string) => ({
      conversation: JSON.stringify(
        await listProposedMessages({ userId: ADMIN, channelId: CHAT })
      ),
      room: JSON.stringify(
        await readSessionRoom({ userId: ADMIN, roster: true }, room)
      ),
      agent: JSON.stringify(
        await renderProposalForPrompt(id, { readerUserId: ADMIN })
      ),
    });
    const nobodys = {
      message: await file("messaging.external.send", LONE_AGENT, session),
      plan: await file("capture.graph", LONE_AGENT, session),
    };
    for (const id of Object.values(nobodys)) {
      const seen = await shown(id);
      for (const [door, text] of Object.entries(seen))
        expect(text, door).not.toContain(SECRET);
      expect(seen.room).toContain(id);
    }
    expect((await shown(nobodys.message)).conversation).toContain(
      nobodys.message
    );
    // The admin's own message, and a plan that is the space's, read in full.
    const own = await shown(
      await file("messaging.external.send", ADMIN, session)
    );
    expect(own.conversation).toContain(SECRET);
    expect(own.room).toContain(SECRET);
    expect(own.agent).toContain(SECRET);
    const plan = await shown(await file("capture.graph", null, session));
    expect(plan.room).toContain(SECRET);
    expect(plan.agent).toContain(SECRET);
  });

  it("a pod admin refuses it, never reopens it, and nobody else finds it", async () => {
    const { session } = await sessionWithRoom();
    const id = await file("messaging.external.send", LONE_AGENT, session);
    await expect(as(BEN).reject({ proposalId: id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(as(ADMIN).reject({ proposalId: id })).resolves.toMatchObject({
      success: true,
    });
    expect(await statusOf(id)).toBe("rejected");
    await expect(as(ADMIN).reopen({ proposalId: id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await statusOf(id)).toBe("rejected");
  });

  it("its draft and its name are not a pod admin's to read", async () => {
    const { session } = await sessionWithRoom();
    const draft = async (person: string) => {
      const id = await file("messaging.external.send", person, session);
      await q(`update proposals set target_id = $2 where id = $1`, [id, CHAT]);
      return findDraftOnChannel({
        userId: ADMIN,
        draftId: id,
        channelId: CHAT,
      });
    };
    expect(await draft(LONE_AGENT)).toBeNull();
    expect(JSON.stringify(await draft(ADMIN))).toContain(SECRET);

    // A new thing, named by its title.
    const name = async (person: string | null) => {
      const id = await file("capture.graph", person, session);
      await q(
        `update proposals set proposal_type = 'create', data = $2::jsonb where id = $1`,
        [id, newNote(SECRET, person)]
      );
      return nameOfAwaited(`proposal:${id}`, ADMIN);
    };
    expect(await name(LONE_AGENT)).toBeNull();
    expect(await name(null)).toContain(SECRET);
  });

  it("a line that tells of it is not the pod admin's to read", async () => {
    const { session } = await sessionWithRoom();
    const line = async (person: string | null) => {
      const event = randomUUID();
      await q(
        `insert into events (id, type, subject_id, subject_type, data, user_id, workspace_id, source, timestamp)
         values ($1,'x.completed',$2,'proposal','{}'::jsonb,$3,$4,'api',now())`,
        [event, await file("capture.graph", person, session), ANA, SPACE]
      );
      return (
        await db
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.id, event),
              eventVisibleWhere({ userId: ADMIN, roster: true })
            )
          )
      ).length;
    };
    expect(await line(LONE_AGENT)).toBe(0);
    expect(await line(ADMIN)).toBe(1);
    expect(await line(null)).toBe(1);
  });
});

describe("a request whose reading is not written yet", () => {
  const RECORD = randomUUID();
  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Ana alone','{}'::jsonb)`,
      [RECORD, ANA]
    );
  });
  /** An ask about Ana's private record, with no person stamped. */
  const unread = async (
    space: string | null,
    { person = ANA, session = SESSION as string | null } = {}
  ) => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
       values ($1,$2,'entity',$3,'update',$4::jsonb,'pending',$5,$5,$6)`,
      [
        id,
        space,
        RECORD,
        JSON.stringify({
          changeType: "update",
          data: { id: RECORD, title: "Renamed" },
        }),
        person,
        session,
      ]
    );
    return id;
  };

  it.each(NAMED_BY)(
    "named by %s, is revised by its own person, and is not there for anybody else",
    async (_how, empty) => {
      const id = await unread(null, { session: null });
      await q(`update proposals set ${empty} = null where id = $1`, [id]);
      const revise = (actorId: string) =>
        reviseProposal({ proposalId: id, summary: "In short", actorId });
      await expect(revise(BEN)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(revise(ANA)).resolves.toBeNull();
      const [row] = await db
        .select({ data: proposals.data })
        .from(proposals)
        .where(eq(proposals.id, id));
      expect(row!.data).toMatchObject({ _summary: "In short" });
    }
  );

  it("once written, its bell rows leave everybody else, and the cards of all of them are drawn again", async () => {
    await writePodSettingsKey("needsYouProjection", true);
    const id = await unread(null);
    for (const person of [ANA, BEN])
      await q(
        `insert into notifications (id, user_id, workspace_id, type, title, body, source_type, source_id, status) values ($1,$2,$3,'proposal.created','To decide','','proposal',$4,'unread')`,
        [randomUUID(), person, SPACE, id]
      );
    queued.length = 0;
    await settlePersonalRequests();
    const { rows } = (await q(
      `select user_id, status from notifications where source_id = $1`,
      [id]
    )) as { rows: Array<{ user_id: string; status: string }> };
    expect(Object.fromEntries(rows.map((r) => [r.user_id, r.status]))).toEqual({
      [ANA]: "unread",
      [BEN]: "actioned",
    });
    const cards = JSON.stringify(
      queued.filter((s) => s.queue.includes("needs-you")).map((s) => s.job)
    );
    for (const who of [ANA, BEN, SESSION]) expect(cards).toContain(who);
  });

  it("filed for somebody else, tells its person once, and leaves the other's bell", async () => {
    const id = await unread(null, { person: BEN });
    await q(
      `insert into notifications (id, user_id, workspace_id, type, title, body, source_type, source_id, status) values ($1,$2,$3,'proposal.created','To decide','','proposal',$4,'unread')`,
      [randomUUID(), BEN, SPACE, id]
    );
    const bell = async () =>
      (
        (await q(
          `select user_id, status from notifications where source_id = $1 and type = 'proposal.created' order by user_id = $2`,
          [id, ANA]
        )) as { rows: Array<{ user_id: string; status: string }> }
      ).rows;
    await settlePersonalRequests();
    const told = [
      { user_id: BEN, status: "actioned" },
      { user_id: ANA, status: "unread" },
    ];
    expect(await bell()).toEqual(told);
    await settlePersonalRequests();
    expect(await bell()).toEqual(told);
  });
});

describe("a pod whose only admin is the person", () => {
  it("counts their own requests, and nobody else's", async () => {
    const count = async () =>
      Number((await readOpenWithoutWait({} as never)).value);
    await q(`update workspaces set system_slug = null`);
    await q(
      `delete from workspace_members where workspace_id in (select id from workspaces where name = 'Pod admin')`
    );
    const home = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name, system_slug) values ($1,$2,'Pod admin','pod-admin')`,
      [home, ANA]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), home, ANA]
    );
    const before = await count();
    const own = await request(true);
    expect(await count()).toBe(before + 1);
    await q(
      `update proposals set subject_user_id = $2, created_by = $2 where id = $1`,
      [own, BEN]
    );
    expect(await count()).toBe(before);
  });
});
