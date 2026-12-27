/**
 * An event's end moves the session bound to it, from the session's birth to the
 * fired Wait: on PGlite through the real session row writer, the real Waits door
 * and evaluator, this effect and its coverage pass. The stage move is a recorder
 * that writes the column (`updateFocusSession` has its own suites).
 *
 * Negative controls: drop `armSubjectEnd` from `insertFocusSessionRow` and the
 * first case goes red; drop the `endDate` comparison in `eventEndWaitEffect`
 * and "an end that moved later" does; drop the `fired` state in
 * `coverEventEndWaits` and "taken back out of post" does; drop its
 * `alreadyFired` check and "the previous release handled" does.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  moves: [] as Array<{ sessionId: string; userId: string }>,
  moveFails: false,
  sent: [] as Array<{ waitId?: string; why?: string }>,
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (_queue: string, data: { waitId?: string; why?: string }) => {
      h.sent.push(data);
      return "job";
    },
  }),
}));
vi.mock("../focus-sessions/update-session.js", () => ({
  updateFocusSession: async (p: {
    sessionId: string;
    userId: string;
    currentStage: string;
  }) => {
    if (h.moveFails) throw new Error("connection dropped");
    h.moves.push({ sessionId: p.sessionId, userId: p.userId });
    await h.client!.query(
      "update focus_sessions set current_stage = $2 where id = $1",
      [p.sessionId, p.currentStage]
    );
    return { status: "updated" };
  },
}));

import { db, insertFocusSessionRow } from "@synap/database";
import * as schema from "@synap/database/schema";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { coverEventEndWaits, eventEndWaitEffect } from "./run-event-end.js";

const OWNER = "event-owner";
const HOST = "session-owner";
const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms);

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

async function event(endsAt: Date | null, type = "event"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, properties) values ($1, $2, $3, 'Demo day', $4::jsonb)`,
    [
      id,
      OWNER,
      type,
      JSON.stringify(endsAt ? { endDate: endsAt.toISOString() } : {}),
    ]
  );
  return id;
}
const moveEnd = (id: string, endsAt: Date) =>
  q(
    `update entities set properties = jsonb_build_object('endDate', $2::text) where id = $1`,
    [id, endsAt.toISOString()]
  );
const session = async (subjectEntityId: string) =>
  (
    await insertFocusSessionRow(db, {
      userId: HOST,
      goal: "Meet people",
      origin: "human",
      subjectEntityId,
    })
  ).id;

interface W {
  id: string;
  state: string;
  outcome_code: string | null;
  until_at: Date;
}
const waitsOf = (eventId: string) =>
  q<W>(
    `select id, state, outcome_code, until_at from waits where subject_id = $1 and origin = 'event_end' order by created_at, until_at`,
    [eventId]
  );
const fire = (waitId: string, now: Date) =>
  evaluateWait({ waitId, eventId: null, why: "due" }, now);

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([schema.entities, schema.focusSessions, schema.users])
  );
  registerWaitEffect("advance_stage", eventEndWaitEffect);
}, 60_000);

beforeEach(async () => {
  h.moves.length = 0;
  h.sent.length = 0;
  h.moveFails = false;
  await h.client!.exec(
    "delete from waits; delete from focus_sessions; delete from entities;"
  );
});

describe("an event's end moves the session bound to it", () => {
  it("armed with the session's birth, fired at the end, as the session's owner", async () => {
    const e = await event(at(HOUR));
    const s = await session(e);
    const [w] = await waitsOf(e);
    expect(w).toMatchObject({ state: "waiting" });

    expect(await fire(w!.id, at(HOUR / 2))).toBe("waiting");
    expect(h.moves).toEqual([]);

    expect(await fire(w!.id, at(HOUR + 1000))).toBe("fired");
    expect(h.moves).toEqual([{ sessionId: s, userId: HOST }]);
    // Delivered twice: the Wait ended, nothing moves again.
    expect(await fire(w!.id, at(HOUR + 2000))).toBe("ended");
    expect(h.moves).toHaveLength(1);
  });

  it("arms nothing for a thing that is no event, has no end, or is already over", async () => {
    for (const id of [
      await event(at(HOUR), "task"),
      await event(null),
      await event(at(-HOUR)),
    ]) {
      await session(id);
      await coverEventEndWaits();
      expect(await waitsOf(id)).toEqual([]);
    }
  });

  it("an end that moved later: the old Wait moves nothing and arms the new end", async () => {
    const e = await event(at(HOUR));
    await session(e);
    const [old] = await waitsOf(e);
    await moveEnd(e, at(3 * HOUR));

    expect(await fire(old!.id, at(HOUR + 1000))).toBe("superseded");
    expect(h.moves).toEqual([]);
    const [, next] = await waitsOf(e);
    expect(next).toMatchObject({ state: "waiting" });
    expect(await fire(next!.id, at(3 * HOUR + 1000))).toBe("fired");
    expect(h.moves).toHaveLength(1);
  });

  it("an end that moved earlier is armed by the tick, and judged at once when it passed", async () => {
    const e = await event(at(5 * HOUR));
    await session(e);
    await moveEnd(e, at(HOUR));
    expect(await coverEventEndWaits(at(2 * HOUR))).toEqual({
      checked: 1,
      armed: 1,
    });
    const armed = (await waitsOf(e)).find(
      (w) => new Date(w.until_at).getTime() < at(2 * HOUR).getTime()
    )!;
    expect(h.sent).toEqual([
      expect.objectContaining({ waitId: armed.id, why: "birth" }),
    ]);
    // A second pass finds nothing to do.
    expect((await coverEventEndWaits(at(2 * HOUR))).armed).toBe(0);
  });

  it("a session taken back out of post is not moved a second time", async () => {
    const e = await event(at(HOUR));
    const s = await session(e);
    await fire((await waitsOf(e))[0]!.id, at(HOUR + 1000));
    await q("update focus_sessions set current_stage = 'live' where id = $1", [
      s,
    ]);
    expect((await coverEventEndWaits(at(2 * HOUR))).armed).toBe(0);
  });

  it("an end the previous release handled is not handled again; one moved to a later date is", async () => {
    const e = await event(at(HOUR));
    await session(e);
    // As an update finds it: the old stamp and no Wait.
    await q("delete from waits");
    await q(
      `update entities set system_data = '{"eventEndFired": true}'::jsonb where id = $1`,
      [e]
    );
    expect((await coverEventEndWaits(at(2 * HOUR))).armed).toBe(0);
    expect(await waitsOf(e)).toEqual([]);

    await moveEnd(e, at(3 * HOUR));
    expect((await coverEventEndWaits(at(2 * HOUR))).armed).toBe(1);
  });

  it("no active session: the end passes; a move that fails is tried again", async () => {
    const quiet = await event(at(HOUR));
    const s = await session(quiet);
    await q("update focus_sessions set status = 'closed' where id = $1", [s]);
    const [w] = await waitsOf(quiet);
    expect(await fire(w!.id, at(HOUR + 1000))).toBe("fired");
    expect((await waitsOf(quiet))[0]!.outcome_code).toBe("no_session");

    const e = await event(at(HOUR));
    await session(e);
    const [again] = await waitsOf(e);
    h.moveFails = true;
    await expect(fire(again!.id, at(HOUR + 1000))).rejects.toThrow(/dropped/);
    expect((await waitsOf(e))[0]!.state).toBe("waiting");
    h.moveFails = false;
    // Its claim ran out.
    expect(await fire(again!.id, at(2 * HOUR))).toBe("fired");
    expect(h.moves).toHaveLength(1);
  });
});
