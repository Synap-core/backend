/**
 * The durable event door (durable-events plan E2): what `oweEvent` stores,
 * and what `dispatchOwed` / the sweeper deliver.
 *  - a fact is owed with its derived type, its subject key and its delivery;
 *    an uncatalogued type is REFUSED before anything is written (P2b), with
 *    a message naming the type and how to catalogue it;
 *  - SHADOW: the fan-out reaches the automation matcher alone, carrying the
 *    fact's id as a durable `eventId`; FULL: every reactor;
 *  - the events row is the fact's (id, owed time); a row the door already
 *    logged under that id is adopted, never a second; a failed append fans
 *    out nothing and stays owed;
 *  - a retry skips what an earlier attempt delivered; a park is said loudly;
 *  - a fact naming its type outright (`message.sent`, W-b) is owed, judged and
 *    appended under it; the message writers' door owes through here;
 *  - an OBSERVATION (plan c9b5b7ac D5a) is one fact of a catalogued family
 *    (`dev.*`, `ci.*`): owed under its own type with its producer's context,
 *    appended with its correlation id, fanned out as an observation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

// The real core validates its config at import (a database URL); nothing
// here connects.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});

const h = vi.hoisted(() => ({
  inserted: [] as any[],
  rows: new Map<string, any>(),
  settled: [] as any[],
  appended: [] as any[],
  appendError: null as unknown,
  /** The door already logged the fact's row (owedEventLogged). */
  logged: false,
  fanned: [] as Array<{ payload: any; skip: string[] }>,
  contexts: [] as Array<Record<string, unknown>>,
  parkNext: false,
  /** The next settle finds its lease taken by a later claim. */
  staleNext: false,
  claims: [] as number[],
  warn: vi.fn(),
  error: vi.fn(),
  order: null as string[] | null,
  /** Dedupe keys already owed: an insert on one comes back `duplicate`. */
  owedKeys: new Set<string>(),
  folds: [] as Array<{ row: any; dueAt: Date }>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {},
    insertEventOutbox: async (_tx: unknown, rows: any[]) => {
      return rows.map((r) => {
        if (r.dedupeKey && h.owedKeys.has(r.dedupeKey)) {
          return {
            id: "first-of-key",
            createdAt: r.createdAt,
            duplicate: true,
          };
        }
        if (r.dedupeKey) h.owedKeys.add(r.dedupeKey);
        h.inserted.push(r);
        return { id: r.id, createdAt: r.createdAt, duplicate: false };
      });
    },
    foldEventOutboxSignal: async (_tx: unknown, row: any, dueAt: Date) => {
      const first = !h.folds.some((f) => f.row.dedupeKey === row.dedupeKey);
      h.folds.push({ row, dueAt });
      return {
        id: first ? row.id : "trailing-1",
        createdAt: row.createdAt,
        duplicate: !first,
      };
    },
    claimOwedEvent: async (_db: unknown, id: string) => h.rows.get(id) ?? null,
    settleOwedEvent: async (
      _db: unknown,
      id: string,
      r: any,
      claim: { attempts: number }
    ) => {
      h.claims.push(claim.attempts);
      if (h.staleNext) {
        h.staleNext = false;
        return { parked: false, settled: false };
      }
      h.settled.push({ id, ...r });
      const row = h.rows.get(id);
      if (row) {
        row.delivered = r.delivered;
        row.eventId = r.eventId;
      }
      const parked = h.parkNext;
      h.parkNext = false;
      return { parked, settled: true };
    },
    orderOwedEvents: async (_db: unknown, ids: string[]) => h.order ?? ids,
    owedEventLogged: async () => h.logged,
    listDueOwedEvents: async () => [...h.rows.keys()],
    pruneOwedEvents: async () => 0,
    eventRepository: {
      append: async (e: any) => {
        if (h.appendError) throw h.appendError;
        h.appended.push(e);
        return { id: e.id };
      },
    },
  })
);
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: h.warn, info: vi.fn(), error: h.error }),
}));
vi.mock("../reactors.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reactors.js")>()),
  getReactors: () => [
    { id: "search-index" },
    { id: "webhook-delivery" },
    { id: "automation-trigger-match" },
    { id: "stage-child-settle" },
  ],
}));
vi.mock("../side-effects.js", () => ({
  fanOutSideEffects: async (payload: any, skip: ReadonlySet<string>) => {
    // The context the reactors run in (the row's, never the request's).
    const ctx = await import("@synap/database");
    h.contexts.push({
      agent: ctx.getActingAgentUserId(),
      probe: ctx.isProbeWriteContext(),
      automationRun: ctx.isInsideAutomationRun(),
      grant: ctx.getRequestGrant() !== undefined,
    });
    h.fanned.push({ payload, skip: [...skip].sort() });
    const delivered = [
      "search-index",
      "webhook-delivery",
      "automation-trigger-match",
      "stage-child-settle",
    ].filter((id) => !skip.has(id));
    return { delivered, failed: [], queueDown: false };
  },
}));

import {
  AUTOMATION_MATCHER_REACTOR_ID,
  deliveryMismatch,
  dispatchDueOwedEvents,
  dispatchOwed,
  isObservationFactType,
  oweEvent,
  oweEvents,
  owedEventType,
  uncataloguedFactRefusal,
} from "../owed-events.js";
import { OperationalEventTypes } from "../event-types.js";
import { OBSERVATION_NAMESPACES } from "@synap-core/types/events";
import { oweMessageEvent } from "@synap/database";

const SESSION = "11111111-1111-4111-8111-111111111111";
const AT = new Date("2026-12-10T10:00:00.000Z");

function stored(over: Record<string, any> = {}) {
  const payload = {
    subjectType: "focus_session",
    subjectId: SESSION,
    action: "closed",
    data: { sessionId: SESSION, status: "closed" },
    agentUserId: null,
    sessionId: SESSION,
    source: "api",
    delivery: "shadow",
    ...(over.payload ?? {}),
  };
  return {
    id: "fact-1",
    seq: 1,
    type: "focus_session.closed.completed",
    subjectKey: `focus_session:${SESSION}`,
    userId: "person-1",
    workspaceId: "ws-1",
    cause: null,
    dedupeKey: null,
    eventId: null,
    delivered: [] as string[],
    attempts: 1,
    lastError: null,
    claimedUntil: null,
    emittedAt: null,
    parkedAt: null,
    createdAt: AT,
    ...over,
    payload,
  };
}

beforeEach(() => {
  h.inserted.length = 0;
  h.rows.clear();
  h.settled.length = 0;
  h.appended.length = 0;
  h.appendError = null;
  h.logged = false;
  h.fanned.length = 0;
  h.contexts.length = 0;
  h.parkNext = false;
  h.staleNext = false;
  h.claims.length = 0;
  h.order = null;
  h.owedKeys.clear();
  h.folds.length = 0;
  h.warn.mockClear();
  h.error.mockClear();
});

describe("oweEvent", () => {
  it("owes the fact with its derived type, subject key and delivery", async () => {
    const owed = await oweEvent({} as never, {
      subjectType: "focus_session",
      action: "closed",
      subjectId: SESSION,
      userId: "person-1",
      workspaceId: "ws-1",
      sessionId: SESSION,
      data: { status: "closed" },
      at: AT,
      delivery: "shadow",
    });
    expect(owed).toMatchObject({
      type: "focus_session.closed.completed",
      at: AT,
      duplicate: false,
    });
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]).toMatchObject({
      id: owed.id,
      type: "focus_session.closed.completed",
      subjectKey: `focus_session:${SESSION}`,
      userId: "person-1",
      workspaceId: "ws-1",
      cause: null,
      dedupeKey: null,
      createdAt: AT,
      payload: {
        subjectType: "focus_session",
        subjectId: SESSION,
        action: "closed",
        data: { status: "closed" },
        sessionId: SESSION,
        delivery: "shadow",
      },
    });
    // A catalogued type is not said.
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("P2b: an uncatalogued type is REFUSED before anything is written, naming the type and how to catalogue it", async () => {
    const fact = {
      subjectType: "focus_session",
      action: "no_such_fact_e2",
      subjectId: SESSION,
      userId: "person-1",
      data: {},
      delivery: "full" as const,
    };
    const type = "focus_session.no_such_fact_e2.completed";
    expect(owedEventType(fact)).toBe(type);
    await expect(oweEvent({} as never, fact)).rejects.toThrow(
      `oweEvent refused: "${type}" is not in the fact catalog`
    );
    await expect(oweEvent({} as never, fact)).rejects.toThrow(
      /OperationalEventTypes \(packages\/events\/src\/event-types\.ts/
    );
    expect(h.inserted).toEqual([]);
    // One uncatalogued fact refuses the whole batch: nothing is half-owed.
    await expect(
      oweEvents({} as never, [
        { ...fact, action: "closed", delivery: "shadow" as const },
        fact,
      ])
    ).rejects.toThrow(/not in the fact catalog/);
    expect(h.inserted).toEqual([]);
    // An explicit type is judged the same way.
    await expect(
      oweEvent({} as never, { ...fact, type: "message.nobody_knows" })
    ).rejects.toThrow(/"message\.nobody_knows" is not in the fact catalog/);
  });

  it("P2b: the refusal judges the catalog, not a list (non-vacuous)", () => {
    expect(
      uncataloguedFactRefusal("focus_session.closed.completed")
    ).toBeNull();
    expect(uncataloguedFactRefusal("message.sent")).toBeNull();
    expect(
      uncataloguedFactRefusal("focus_session.update.completed")
    ).toBeNull();
    expect(uncataloguedFactRefusal("nobody.knows.completed")).toMatch(
      /^"nobody\.knows\.completed" is not in the fact catalog/
    );
  });
});

describe("a pod-wide subject announced from a space", () => {
  // Negative control: drop `podWideSubject` from the stored payload or from
  // `owedSideEffect`, and the shared role fires in the lens's space only.
  it("is stored with the fact and rides its fan-out; absent otherwise", async () => {
    const fact = {
      subjectType: "entity_facet",
      action: "attach",
      subjectId: SESSION,
      userId: "person-1",
      workspaceId: "ws-1",
      data: { profileSlug: "client" },
      delivery: "full" as const,
    };
    await oweEvents({} as never, [{ ...fact, podWideSubject: true }, fact]);
    const [shared, bound] = h.inserted;
    expect(shared.payload.podWideSubject).toBe(true);
    expect("podWideSubject" in bound.payload).toBe(false);

    for (const [id, row] of [
      ["shared", shared],
      ["bound", bound],
    ] as const)
      h.rows.set(id, stored({ ...row, id }));
    await dispatchOwed(["shared", "bound"]);
    expect(h.fanned.map((f) => f.payload.podWideSubject)).toEqual([
      true,
      undefined,
    ]);
  });
});

describe("a refresh", () => {
  // Negative control: drop `refresh` from `logged`, and every role change logs
  // an `entity.update` nobody made.
  it("reaches the reactors and appends no log row", async () => {
    await oweEvent({} as never, {
      subjectType: "entity",
      action: "update",
      subjectId: SESSION,
      userId: "person-1",
      workspaceId: "ws-1",
      data: { facetChange: true },
      refresh: true,
      delivery: "full",
    });
    h.rows.set("refresh-1", stored({ ...h.inserted[0], id: "refresh-1" }));
    expect(await dispatchOwed("refresh-1")).toBe(1);
    expect(h.appended).toEqual([]);
    expect(h.fanned).toHaveLength(1);
    expect(h.fanned[0]!.skip).toEqual([]);
    expect(h.settled[0]).toMatchObject({ complete: true, eventId: null });
  });
});

describe("dispatchOwed", () => {
  it("SHADOW: the events row is the fact's, the fan-out reaches the matcher alone with the durable id", async () => {
    h.rows.set("fact-1", stored());
    expect(await dispatchOwed("fact-1")).toBe(1);

    expect(h.appended).toHaveLength(1);
    expect(h.appended[0]).toMatchObject({
      id: "fact-1",
      type: "focus_session.closed.completed",
      subjectId: SESSION,
      subjectType: "focus_session",
      userId: "person-1",
      workspaceId: "ws-1",
      sessionId: SESSION,
      source: "api",
      timestamp: AT,
    });
    expect(h.fanned).toHaveLength(1);
    const { payload, skip } = h.fanned[0];
    expect(skip).toEqual([
      "search-index",
      "stage-child-settle",
      "webhook-delivery",
    ]);
    expect(skip).not.toContain(AUTOMATION_MATCHER_REACTOR_ID);
    expect(payload).toMatchObject({
      subjectType: "focus_session",
      action: "closed",
      subjectId: SESSION,
      eventId: "fact-1",
      durable: true,
      data: { sessionId: SESSION, status: "closed" },
    });
    // The id is top-level, never in `data` (the fingerprint warning).
    expect(payload.data.eventId).toBeUndefined();
    expect(h.settled).toEqual([
      {
        id: "fact-1",
        eventId: "fact-1",
        delivered: ["automation-trigger-match"],
        complete: true,
      },
    ]);
  });

  it("FULL: every reactor", async () => {
    h.rows.set("fact-1", stored({ payload: { delivery: "full" } }));
    await dispatchOwed("fact-1");
    expect(h.fanned[0].skip).toEqual([]);
    expect(h.settled[0].delivered).toHaveLength(4);
  });

  it("an agent's fact names the agent, never `isAgent`: it spends no daily write budget", async () => {
    h.rows.set(
      "fact-1",
      stored({ payload: { delivery: "full", agentUserId: "agent-1" } })
    );
    await dispatchOwed("fact-1");
    expect(h.appended).toHaveLength(1);
    expect(h.appended[0].agentUserId).toBe("agent-1");
    // `is_agent AND proposal_id IS NULL` is what `countAgentWritesTodayUtc`
    // counts: a fact of an already-governed write must never set it.
    expect(h.appended[0].isAgent).toBeUndefined();
  });

  it("a row the door already logged under the fact's id is adopted: no second append", async () => {
    h.rows.set("fact-1", stored());
    h.logged = true;
    expect(await dispatchOwed("fact-1")).toBe(1);
    expect(h.appended).toHaveLength(0);
    expect(h.settled[0]).toMatchObject({ eventId: "fact-1", complete: true });
    expect(h.fanned).toHaveLength(1);
  });

  it("a race with the door's write: the repository's wrapped unique violation is adopted", async () => {
    h.rows.set("fact-1", stored());
    // The repository's own shape: its message, the driver error as `cause`.
    h.appendError = new Error("Failed to append event: duplicate key", {
      cause: Object.assign(new Error("duplicate key"), { code: "23505" }),
    });
    expect(await dispatchOwed("fact-1")).toBe(1);
    expect(h.settled[0]).toMatchObject({ eventId: "fact-1", complete: true });
    expect(h.fanned).toHaveLength(1);
  });

  it("a failed append fans out nothing and stays owed", async () => {
    h.rows.set("fact-1", stored());
    h.appendError = new Error("connection reset");
    expect(await dispatchOwed("fact-1")).toBe(0);
    expect(h.fanned).toHaveLength(0);
    expect(h.settled[0]).toMatchObject({
      eventId: null,
      complete: false,
      error: "log append: connection reset",
    });
  });

  it("a retry skips the log row and the reactors an earlier attempt delivered", async () => {
    h.rows.set(
      "fact-1",
      stored({
        eventId: "fact-1",
        delivered: ["webhook-delivery"],
        payload: { delivery: "full" },
      })
    );
    await dispatchOwed("fact-1");
    expect(h.appended).toHaveLength(0);
    expect(h.fanned[0].skip).toEqual(["webhook-delivery"]);
  });

  it("a row held by another (or not in its turn) is not delivered here", async () => {
    expect(
      await dispatchOwed({ id: "nope", at: AT, type: "x", duplicate: false })
    ).toBe(0);
    expect(h.fanned).toHaveLength(0);
  });

  it("several facts go out in owe order", async () => {
    h.rows.set("a", stored({ id: "a" }));
    h.rows.set("b", stored({ id: "b" }));
    h.order = ["b", "a"];
    await dispatchOwed(["a", "b"]);
    expect(h.settled.map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("THE LEASE: the settle names the claim it holds; a stale one counts nothing delivered", async () => {
    h.rows.set(
      "fact-1",
      stored({ attempts: 3, payload: { delivery: "full" } })
    );
    h.staleNext = true;
    expect(await dispatchOwed("fact-1")).toBe(0);
    expect(h.claims).toEqual([3]);
    expect(h.settled).toEqual([]);
    expect(h.warn).toHaveBeenCalledWith(
      expect.objectContaining({ eventOutboxId: "fact-1", attempts: 3 }),
      expect.stringMatching(/later dispatcher holds the row/)
    );
  });

  it("a park is said loudly", async () => {
    h.rows.set("fact-1", stored({ attempts: 12 }));
    h.appendError = new Error("still down");
    h.parkNext = true;
    await dispatchOwed("fact-1");
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0][1]).toMatch(/PARKED/);
  });
});

describe("dispatchDueOwedEvents", () => {
  it("delivers what is due and reports it", async () => {
    h.rows.set("fact-1", stored());
    h.rows.set("fact-2", stored({ id: "fact-2" }));
    expect(await dispatchDueOwedEvents()).toEqual({
      due: 2,
      delivered: 2,
      pruned: 0,
      parkedTypes: [],
    });
  });

  it("reports the type of a row that parked in the sweep", async () => {
    h.rows.set("fact-1", stored({ attempts: 12 }));
    h.appendError = new Error("still down");
    h.parkNext = true;
    const swept = await dispatchDueOwedEvents();
    expect(swept.delivered).toBe(0);
    expect(swept.parkedTypes).toEqual([stored().type]);
  });
});

describe("THE ACTING CONTEXT is the row's (inline and sweep act the same)", () => {
  const FACT = {
    subjectType: "focus_session",
    action: "closed",
    subjectId: SESSION,
    userId: "person-1",
    data: {},
    delivery: "full" as const,
  };

  it("owe records the request's acting agent, a probe key and an automation run", async () => {
    const db = await import("@synap/database");
    await db.runWithActingAgent("agent-key", () =>
      db.runWithProbeWrites(true, () =>
        db.runInsideAutomationRun(() => oweEvent({} as never, FACT))
      )
    );
    expect(h.inserted[0].payload).toMatchObject({
      agentUserId: "agent-key",
      probe: true,
      automationRun: true,
    });
    // A plain request records none of them; a door's own agent wins.
    await oweEvent({} as never, { ...FACT, agentUserId: "named-agent" });
    expect(h.inserted[1].payload.agentUserId).toBe("named-agent");
    expect("probe" in h.inserted[1].payload).toBe(false);
    expect("automationRun" in h.inserted[1].payload).toBe(false);
  });

  it("the inline dispatch inside a request and a sweep outside it run the reactors in the SAME context: the row's", async () => {
    const db = await import("@synap/database");
    const row = () =>
      stored({
        payload: {
          delivery: "full",
          agentUserId: "row-agent",
          probe: true,
        },
      });
    // Inline: inside the request that owed it, under ANOTHER agent, a
    // narrowed grant and no probe.
    h.rows.set("fact-1", row());
    await db.runWithActingAgent("request-agent", () =>
      db.runWithGrant({ scope: [], workspaces: [] } as never, () =>
        dispatchOwed("fact-1")
      )
    );
    // The sweep: no request at all.
    h.rows.set("fact-1", row());
    await dispatchDueOwedEvents();
    const expected = {
      agent: "row-agent",
      probe: true,
      automationRun: false,
      grant: false,
    };
    expect(h.contexts).toEqual([expected, expected]);
  });

  it("a row with no agent acts as none, even inside an agent's request", async () => {
    const db = await import("@synap/database");
    h.rows.set("fact-1", stored({ payload: { delivery: "full" } }));
    await db.runWithActingAgent("request-agent", () => dispatchOwed("fact-1"));
    expect(h.contexts).toEqual([
      { agent: undefined, probe: false, automationRun: false, grant: false },
    ]);
  });
});

// ── W-b: the catalog decides the delivery; LOG and SIGNAL ────────────────────
describe("the catalog decides the delivery (W-b)", () => {
  const LOGGED = "focus_session.update.completed"; // reach "log"
  const SIGNAL = "connection_sync.progress.completed"; // a projection signal
  const FACT = "focus_session.closed.completed"; // fan-out

  it("pairs each type with its one delivery", () => {
    expect(deliveryMismatch(LOGGED, "log")).toBeNull();
    expect(deliveryMismatch(SIGNAL, "signal")).toBeNull();
    expect(deliveryMismatch(FACT, "full")).toBeNull();
    expect(deliveryMismatch(FACT, "shadow")).toBeNull();
    // A logged type owed FULL would start firing automations and webhooks.
    expect(deliveryMismatch(LOGGED, "full")).toMatch(/reach "log"/);
    expect(deliveryMismatch(SIGNAL, "full")).toMatch(/projection signal/);
    expect(deliveryMismatch(FACT, "log")).toMatch(/fan-out fact/);
    expect(deliveryMismatch(FACT, "signal")).toMatch(/fan-out fact/);
    // Uncatalogued: not judged here (the door refuses it whole first, P2b).
    expect(deliveryMismatch("nobody.knows.completed", "log")).toBeNull();
  });

  it("refuses a mismatched owe before anything is written", async () => {
    await expect(
      oweEvent({} as never, {
        subjectType: "focus_session",
        action: "update",
        subjectId: SESSION,
        userId: "person-1",
        data: {},
        delivery: "full",
      })
    ).rejects.toThrow(/oweEvent refused/);
    expect(h.inserted).toEqual([]);
  });
});

describe("LOG delivery: the ONE events row, no reactor (a message fact's indexing aside)", () => {
  it("appends the row and fans out nothing", async () => {
    h.rows.set(
      "fact-1",
      stored({
        type: "focus_session.update.completed",
        payload: { action: "update", delivery: "log" },
      })
    );
    await dispatchOwed("fact-1");
    expect(h.appended.map((e) => e.id)).toEqual(["fact-1"]);
    expect(h.fanned).toEqual([]);
    expect(h.settled[0]).toMatchObject({
      id: "fact-1",
      eventId: "fact-1",
      complete: true,
    });
  });

  it("a failed append stays owed (retried), still with no fan-out", async () => {
    h.appendError = new Error("db down");
    h.rows.set(
      "fact-1",
      stored({
        type: "focus_session.update.completed",
        payload: { action: "update", delivery: "log" },
      })
    );
    await dispatchOwed("fact-1");
    expect(h.fanned).toEqual([]);
    expect(h.settled[0]).toMatchObject({ complete: false, eventId: null });
  });
});

// ── W-b: a catalogued type that predates the naming grammar ──────────────────
describe("an explicit type (message.sent: its subject is the channel)", () => {
  const CHANNEL = "22222222-2222-4222-8222-222222222222";
  const MESSAGE = "33333333-3333-4333-8333-333333333333";

  it("is owed under that type, never `<subjectType>.<action>.completed`", async () => {
    const fact = {
      type: "message.sent",
      subjectType: "channel",
      action: "sent",
      subjectId: CHANNEL,
      userId: "person-1",
      data: { channelId: CHANNEL, messageId: MESSAGE },
      delivery: "log" as const,
    };
    expect(owedEventType(fact)).toBe("message.sent");
    const owed = await oweEvent({} as never, fact);
    expect(owed.type).toBe("message.sent");
    expect(h.inserted[0]).toMatchObject({
      type: "message.sent",
      subjectKey: `channel:${CHANNEL}`,
      payload: { subjectType: "channel", action: "sent", delivery: "log" },
    });
    // Catalogued (reach "log"): not said.
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("is judged by its own catalog entry: reach log refuses full", async () => {
    await expect(
      oweEvent({} as never, {
        type: "message.received",
        subjectType: "channel",
        action: "received",
        subjectId: CHANNEL,
        userId: "person-1",
        data: {},
        delivery: "full",
      })
    ).rejects.toThrow(/message\.received is catalogued reach "log"/);
    expect(h.inserted).toEqual([]);
  });

  const messageRow = (
    type: "message.sent" | "message.received",
    data: Record<string, unknown> = { channelId: CHANNEL, messageId: MESSAGE },
    progress: { eventId?: string; delivered?: string[] } = {}
  ) =>
    stored({
      ...progress,
      type,
      subjectKey: `channel:${CHANNEL}`,
      payload: {
        subjectType: "channel",
        subjectId: CHANNEL,
        action: type === "message.sent" ? "sent" : "received",
        data,
        sessionId: null,
        delivery: "log",
      },
    });

  it("is appended under that type, and reaches the search-index reactor ALONE, as its message (finding ff0173a7)", async () => {
    h.rows.set("fact-1", messageRow("message.sent"));
    await dispatchOwed("fact-1");
    // A throw inside the delivery is swallowed into a warning: none here.
    expect(h.warn).not.toHaveBeenCalled();
    expect(h.appended).toHaveLength(1);
    expect(h.appended[0]).toMatchObject({
      id: "fact-1",
      type: "message.sent",
      subjectType: "channel",
      subjectId: CHANNEL,
      data: { channelId: CHANNEL, messageId: MESSAGE },
    });
    expect(h.fanned).toHaveLength(1);
    // The message's own subject: the search-index reactor maps
    // `channel_message` to the `messages` collection.
    expect(h.fanned[0].payload).toMatchObject({
      subjectType: "channel_message",
      action: "created",
      subjectId: MESSAGE,
      userId: "person-1",
      workspaceId: "ws-1",
      eventId: "fact-1",
      durable: true,
    });
    // Every other reactor is skipped: no automation, webhook or fan-out.
    expect(h.fanned[0].skip).toEqual([
      "automation-trigger-match",
      "stage-child-settle",
      "webhook-delivery",
    ]);
    expect(h.settled[0]).toMatchObject({
      complete: true,
      delivered: ["search-index"],
    });
  });

  it("a received message is indexed the same way", async () => {
    h.rows.set("fact-1", messageRow("message.received"));
    await dispatchOwed("fact-1");
    expect(h.fanned.map((f) => f.payload.subjectId)).toEqual([MESSAGE]);
  });

  it("a retry that already indexed it reaches nothing more", async () => {
    h.rows.set(
      "fact-1",
      messageRow("message.sent", undefined, {
        eventId: "fact-1",
        delivered: ["search-index"],
      })
    );
    await dispatchOwed("fact-1");
    expect(h.appended).toEqual([]);
    expect(h.fanned[0].skip).toContain("search-index");
    expect(h.settled[0]).toMatchObject({
      complete: true,
      delivered: ["search-index"],
    });
  });

  it("a message fact with no message id reaches nothing (as any log fact)", async () => {
    h.rows.set("fact-1", messageRow("message.sent", { channelId: CHANNEL }));
    await dispatchOwed("fact-1");
    expect(h.appended).toHaveLength(1);
    expect(h.fanned).toEqual([]);
  });

  it("the message writers' door (registered at load) owes message facts here, delivery log", async () => {
    const owed = await oweMessageEvent({} as never, {
      type: "message.received",
      userId: "person-1",
      channelId: CHANNEL,
      messageId: MESSAGE,
      workspaceId: "ws-1",
      entityId: "person-entity",
      data: { authorType: "external" },
      timestamp: AT,
    });
    expect(owed.door).toBe("outbox");
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]).toMatchObject({
      type: "message.received",
      subjectKey: `channel:${CHANNEL}`,
      userId: "person-1",
      workspaceId: "ws-1",
      createdAt: AT,
      payload: {
        subjectType: "channel",
        subjectId: CHANNEL,
        action: "received",
        source: "api",
        delivery: "log",
        data: {
          authorType: "external",
          channelId: CHANNEL,
          messageId: MESSAGE,
          entityId: "person-entity",
        },
      },
    });
  });
});

describe("SIGNAL delivery: merged per subject per minute, no events row", () => {
  const CONN = "conn-1";
  const signal = (at: Date, counts: number) =>
    oweEvent({} as never, {
      subjectType: "connection_sync",
      action: "progress",
      subjectId: CONN,
      userId: "person-1",
      workspaceId: "ws-1",
      data: { counts },
      at,
      origin: "sync",
      delivery: "signal",
    });

  it("the minute's first is its own row, in the signal lane, keyed on the minute", async () => {
    const owed = await signal(new Date("2026-12-15T10:00:05Z"), 1);
    expect(owed.held).toBeUndefined();
    const minute = Math.floor(Date.parse("2026-12-15T10:00:05Z") / 60_000);
    expect(h.inserted[0]).toMatchObject({
      type: "connection_sync.progress.completed",
      subjectKey: `signal:connection_sync:${CONN}`,
      dedupeKey: `signal:connection_sync.progress.completed:${CONN}:${minute}`,
      payload: { delivery: "signal", origin: "sync" },
    });
    expect(h.folds).toEqual([]);
  });

  it("every later one that minute folds into ONE trailing row, held to the minute's end, with the latest payload", async () => {
    await signal(new Date("2026-12-15T10:00:05Z"), 1);
    const second = await signal(new Date("2026-12-15T10:00:20Z"), 2);
    const third = await signal(new Date("2026-12-15T10:00:50Z"), 3);
    expect(second.held).toBe(true);
    expect(third.held).toBe(true);
    // Both folds target the same trailing key; the store keeps the latest.
    const keys = new Set(h.folds.map((f) => f.row.dedupeKey));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toMatch(/:trailing$/);
    expect(h.folds.map((f) => f.row.payload.data.counts)).toEqual([2, 3]);
    expect(h.folds[1]!.dueAt.toISOString()).toBe("2026-12-15T10:01:00.000Z");
    // The next minute starts a new first row.
    const next = await signal(new Date("2026-12-15T10:01:02Z"), 4);
    expect(next.held).toBeUndefined();
    expect(h.inserted).toHaveLength(2);
  });

  it("each part of the subject (a sync's kind) folds apart: one kind never overwrites another's minute (F7)", async () => {
    const part = (at: Date, kind: string, counts: number) =>
      oweEvent({} as never, {
        subjectType: "connection_sync",
        action: "progress",
        subjectId: CONN,
        userId: "person-1",
        data: { kind, counts },
        at,
        origin: "sync",
        signalPart: kind,
        delivery: "signal",
      });
    const mail = await part(new Date("2026-12-15T10:00:05Z"), "mail", 1);
    const calendar = await part(
      new Date("2026-12-15T10:00:10Z"),
      "calendar",
      7
    );
    // Same connection, same minute, two kinds: two first rows, no fold.
    expect(mail.held).toBeUndefined();
    expect(calendar.held).toBeUndefined();
    expect(h.folds).toEqual([]);
    const minute = Math.floor(Date.parse("2026-12-15T10:00:05Z") / 60_000);
    expect(h.inserted.map((r) => r.dedupeKey)).toEqual([
      `signal:connection_sync.progress.completed:${CONN}:mail:${minute}`,
      `signal:connection_sync.progress.completed:${CONN}:calendar:${minute}`,
    ]);
    // Both still ride the subject's one signal lane.
    expect(new Set(h.inserted.map((r) => r.subjectKey))).toEqual(
      new Set([`signal:connection_sync:${CONN}`])
    );
    // A second mail report that minute folds into mail's trailing row only.
    const mail2 = await part(new Date("2026-12-15T10:00:30Z"), "mail", 2);
    expect(mail2.held).toBe(true);
    expect(h.folds.map((f) => f.row.dedupeKey)).toEqual([
      `signal:connection_sync.progress.completed:${CONN}:mail:${minute}:trailing`,
    ]);
  });

  it("only a signal names a signalPart", async () => {
    await expect(
      oweEvent({} as never, {
        subjectType: "entity",
        action: "update",
        subjectId: "e-1",
        userId: "person-1",
        data: {},
        signalPart: "mail",
        delivery: "full",
      })
    ).rejects.toThrow(/signalPart/);
  });

  it("a held signal is never dispatched inline (the sweeper's, after the minute)", async () => {
    await signal(new Date("2026-12-15T10:00:05Z"), 1);
    const held = await signal(new Date("2026-12-15T10:00:20Z"), 2);
    h.rows.set(held.id, stored({ id: held.id }));
    await dispatchOwed(held);
    expect(h.claims).toEqual([]);
    expect(h.fanned).toEqual([]);
  });

  it("refuses a caller's dedupe key: a signal's key is its subject and minute", async () => {
    await expect(
      oweEvent({} as never, {
        subjectType: "connection_sync",
        action: "progress",
        subjectId: CONN,
        userId: "person-1",
        data: {},
        dedupeKey: "mine",
        delivery: "signal",
      })
    ).rejects.toThrow(/signal's key/);
  });

  it("delivers the fan-out only, with its origin, and writes no events row", async () => {
    h.rows.set(
      "sig-1",
      stored({
        id: "sig-1",
        type: "connection_sync.progress.completed",
        subjectKey: `signal:connection_sync:${CONN}`,
        payload: {
          subjectType: "connection_sync",
          subjectId: CONN,
          action: "progress",
          data: { counts: 3 },
          delivery: "signal",
          origin: "sync",
        },
      })
    );
    await dispatchOwed("sig-1");
    expect(h.appended).toEqual([]);
    expect(h.fanned).toHaveLength(1);
    expect(h.fanned[0]!.payload).toMatchObject({
      subjectType: "connection_sync",
      action: "progress",
      origin: "sync",
      eventId: "sig-1",
    });
    // Every reactor: a signal is not a shadow.
    expect(h.fanned[0]!.skip).toEqual([]);
    expect(h.settled[0]).toMatchObject({ complete: true, eventId: null });
  });
});

// ── plan c9b5b7ac D5a: an observation is one fact of a catalogued family ──────
describe("an observation (a catalogued family: dev.*, ci.*)", () => {
  const SUBJECT = "44444444-4444-4544-8444-444444444444";
  const GRANT = {
    scopes: [{ permissions: ["event.create"] }],
    clientId: "app-1",
  };
  const CORRELATION = "55555555-5555-4555-8555-555555555555";

  it("the families are the observation namespaces, derived from the catalog", () => {
    const families = Object.values(
      OperationalEventTypes as Record<string, { type: string; source: string }>
    )
      .filter((e) => e.type.endsWith(".*"))
      .map((e) => [e.type, e.source]);
    // Non-vacuous: one family per registered namespace, each the door's.
    expect(families.sort()).toEqual(
      [...OBSERVATION_NAMESPACES]
        .map((ns) => [`${ns}.*`, `observation:${ns}`])
        .sort()
    );
    for (const ns of OBSERVATION_NAMESPACES) {
      expect(isObservationFactType(`${ns}.anything_reported`), ns).toBe(true);
      expect(uncataloguedFactRefusal(`${ns}.anything_reported`), ns).toBeNull();
    }
    // A neighbouring word, a bare prefix, a first-party type: not a family's.
    for (const t of [
      "devious.commit",
      "dev.",
      "cix.run",
      "entity.create.completed",
    ])
      expect(isObservationFactType(t), t).toBe(false);
    expect(uncataloguedFactRefusal("devious.commit")).toMatch(
      /not in the fact catalog/
    );
    // A family fact fans out: owed full, never log.
    expect(deliveryMismatch("ci.finished", "full")).toBeNull();
    expect(deliveryMismatch("ci.finished", "log")).toMatch(/fan-out fact/);
  });

  it("is owed under its own type, with its producer's context on the row", async () => {
    const owed = await oweEvent({} as never, {
      type: "dev.pr_merged",
      subjectType: "observation",
      action: "observed",
      subjectId: SUBJECT,
      userId: "person-1",
      workspaceId: "ws-1",
      data: { repo: "Synap-core/backend", number: 12 },
      columns: { correlationId: CORRELATION },
      grant: GRANT,
      triggerProducerUserId: "owner-1",
      waitRef: "pr:synap-core/backend#12",
      at: AT,
      delivery: "full",
    });
    expect(owed.type).toBe("dev.pr_merged");
    expect(h.inserted[0]).toMatchObject({
      type: "dev.pr_merged",
      subjectKey: `observation:${SUBJECT}`,
      createdAt: AT,
      payload: {
        action: "observed",
        delivery: "full",
        columns: { correlationId: CORRELATION },
        grant: GRANT,
        triggerProducerUserId: "owner-1",
        waitRef: "pr:synap-core/backend#12",
      },
    });
    // A type under no family is refused whole, before anything is written.
    h.inserted.length = 0;
    await expect(
      oweEvent({} as never, {
        type: "devious.commit",
        subjectType: "observation",
        action: "observed",
        subjectId: SUBJECT,
        userId: "person-1",
        data: {},
        delivery: "full",
      })
    ).rejects.toThrow(/"devious\.commit" is not in the fact catalog/);
    expect(h.inserted).toEqual([]);
  });

  it("is appended with its correlation id and fanned out AS an observation; a first-party fact is not", async () => {
    h.rows.set(
      "fact-1",
      stored({
        type: "ci.finished",
        subjectKey: `observation:${SUBJECT}`,
        payload: {
          subjectType: "observation",
          subjectId: SUBJECT,
          action: "observed",
          data: { repo: "Synap-core/backend", status: "success" },
          sessionId: null,
          delivery: "full",
          agentUserId: "agent-1",
          columns: { correlationId: CORRELATION },
          grant: GRANT,
          triggerProducerUserId: "owner-1",
          waitRef: "job:devbox-1",
        },
      })
    );
    await dispatchOwed("fact-1");
    expect(h.appended[0]).toMatchObject({
      id: "fact-1",
      type: "ci.finished",
      correlationId: CORRELATION,
      agentUserId: "agent-1",
    });
    // When the pod HEARD of it: the delivery's own time, on the row only
    // (a late delivery is still news for a change-feed cursor). The
    // fan-out's data stays the owed data (the trigger's fingerprint).
    expect(Date.parse(h.appended[0].data.ingestedAt)).toBeGreaterThanOrEqual(
      Date.parse(AT.toISOString())
    );
    expect(h.fanned[0].payload.data).not.toHaveProperty("ingestedAt");
    expect(h.fanned[0].payload).toMatchObject({
      observationType: "ci.finished",
      observationContext: {
        agentUserId: "agent-1",
        triggerProducerUserId: "owner-1",
        grant: GRANT,
        waitRef: "job:devbox-1",
      },
      eventId: "fact-1",
      durable: true,
    });

    h.rows.clear();
    h.appended.length = 0;
    h.fanned.length = 0;
    h.rows.set(
      "fact-2",
      stored({ id: "fact-2", payload: { delivery: "full" } })
    );
    await dispatchOwed("fact-2");
    expect(h.appended[0]).not.toHaveProperty("correlationId");
    expect(h.appended[0].data).not.toHaveProperty("ingestedAt");
    expect(h.fanned[0].payload).not.toHaveProperty("observationType");
    expect(h.fanned[0].payload).not.toHaveProperty("observationContext");
  });
});
