/**
 * What is written when a personal request moves, and what is counted of it, is
 * its person's alone: Ana's request, in a space and a session Ben is in too.
 * An ordinary request reads as it always did.
 *
 * Real, on PGlite: the status door and its lines, the event floor, the
 * reaction log, the hold check, a room's frame check, a pod count, a source's
 * status. Not covered: production Postgres.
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
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

import * as database from "@synap/database";
import {
  and,
  assertHoldWaitRefOwned,
  db,
  eq,
  events,
  lifecycleTransitionOutbox,
  listReactionOutcomes,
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
import { judgeRoomRead } from "../services/surfaces/frame-room-grant.js";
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
    const line = async (
      requestId: string,
      subject: [string, string],
      data: object
    ) => {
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
      const reviewed = await line(id, ["proposal", id], {
        proposalStatus: "approved",
      });
      const rule = await line(id, ["reaction", "builtin:x"], {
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

  it("asks nothing of the goal its session works for", async () => {
    const [track, session] = [randomUUID(), randomUUID()];
    await q(
      `insert into project_tracks (id, name, status, criteria) values ($1,'Goal','active',$2::jsonb)`,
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
      ]
    );
    await q(
      `insert into focus_sessions (id, user_id, goal, status, track_id) values ($1,$2,'Work','active',$3)`,
      [session, BEN, track]
    );
    const planned = async (personal: boolean) => {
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
    expect(await planned(false)).toBe(1);
    expect(await planned(true)).toBe(0);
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
