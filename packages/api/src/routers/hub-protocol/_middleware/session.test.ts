import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `X-Session-Id` is CLIENT-SUPPLIED. The whole point of this middleware is that
 * it is NOT trusted as-is: a header naming somebody else's focus session must
 * never become `ctx.sessionId`, or any caller could forge session attribution
 * onto another user's session.
 *
 * The DB is mocked at the `@synap/database` boundary so the ownership predicate
 * is exercised directly (`focus_sessions.id = ? AND userId = ?` → row or none).
 */

const rows: { id: string; userId: string }[] = [
  { id: "11111111-1111-4111-8111-111111111111", userId: "user-A" },
];

/** Captured `eq(column, value)` pairs so the WHERE can be evaluated in-memory. */
const eqCalls: { col: string; val: unknown }[] = [];
let shouldThrow = false;
/** Fail only the "does any session have this id" read, not the ownership read. */
let existenceThrows = false;

vi.mock("@synap/database", async (importOriginal) => {
  // The real request write context underneath (`runWithNamedSession`,
  // `getNamedSessionId`); only the ownership read is stubbed.
  const actual = await importOriginal<typeof import("@synap/database")>();
  const col = (name: string) => ({ __col: name });
  return {
    ...actual,
    focusSessions: { id: col("id"), userId: col("userId") },
    eq: (c: { __col: string }, v: unknown) => {
      eqCalls.push({ col: c.__col, val: v });
      return { c, v };
    },
    and: (...parts: unknown[]) => parts,
    db: {
      select: () => ({
        from: () => ({
          // The room read joins the session's channel; no row here has one.
          innerJoin: () => ({ where: () => ({ limit: async () => [] }) }),
          // `and(id, userId)` is the ownership read; a bare `eq(id)` asks
          // whether any session has the id.
          where: (cond: unknown) => ({
            limit: async () => {
              if (shouldThrow) throw new Error("db down");
              if (!Array.isArray(cond)) {
                if (existenceThrows) throw new Error("db down");
                const { v } = cond as { v: unknown };
                return rows.filter((r) => r.id === v);
              }
              const id = eqCalls.find((e) => e.col === "id")?.val;
              const userId = eqCalls.find((e) => e.col === "userId")?.val;
              return rows.filter((r) => r.id === id && r.userId === userId);
            },
          }),
        }),
      }),
    },
  };
});

const {
  resolveHubSessionHeader,
  sessionMiddleware,
  requireOwnedSessionHandle,
} = await import("./session.js");
const { getNamedSessionId } = await import("@synap/database");

const OWNED = "11111111-1111-4111-8111-111111111111";
const OTHERS = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  eqCalls.length = 0;
  shouldThrow = false;
  existenceThrows = false;
});

describe("hub X-Session-Id validation", () => {
  it("accepts a session the authenticated principal owns", async () => {
    expect(await resolveHubSessionHeader(OWNED, "user-A")).toBe(OWNED);
  });

  it("🔒 DROPS a session owned by someone else (forged attribution)", async () => {
    expect(await resolveHubSessionHeader(OWNED, "user-B")).toBeUndefined();
  });

  it("🔒 DROPS a session id that does not exist", async () => {
    expect(await resolveHubSessionHeader(OTHERS, "user-A")).toBeUndefined();
  });

  it("DROPS a non-uuid header without touching the DB", async () => {
    expect(
      await resolveHubSessionHeader("not-a-uuid", "user-A")
    ).toBeUndefined();
    expect(eqCalls).toEqual([]);
  });

  it("DROPS an empty / whitespace header without touching the DB", async () => {
    expect(await resolveHubSessionHeader("   ", "user-A")).toBeUndefined();
    expect(await resolveHubSessionHeader(undefined, "user-A")).toBeUndefined();
    expect(eqCalls).toEqual([]);
  });

  it("DROPS when there is no authenticated principal (skip-auth paths)", async () => {
    expect(await resolveHubSessionHeader(OWNED, undefined)).toBeUndefined();
    expect(eqCalls).toEqual([]);
  });

  it("fails CLOSED on a lookup error — an unverifiable handle is never promoted", async () => {
    shouldThrow = true;
    expect(await resolveHubSessionHeader(OWNED, "user-A")).toBeUndefined();
  });

  it("NEVER throws — a stale header must not break an unrelated write", async () => {
    // Every rejection path above returns rather than throwing; assert it
    // explicitly, since throwing would turn a lost grouping hint into an outage.
    shouldThrow = true;
    await expect(
      resolveHubSessionHeader(OWNED, "user-B")
    ).resolves.toBeUndefined();
    await expect(
      resolveHubSessionHeader("garbage", "user-A")
    ).resolves.toBeUndefined();
  });

  it("scopes the lookup by BOTH id and userId (no id-only match)", async () => {
    await resolveHubSessionHeader(OWNED, "user-A");
    expect(eqCalls.map((e) => e.col).sort()).toEqual(["id", "userId"]);
  });
});

// A2 (plan a640c5bb, 4bc6b9f4): the verified header is also the request's
// NAMED session, which the governance gate reads when a route passes none.
describe("hub X-Session-Id reaches the governance gate", () => {
  /** Runs the middleware; `next` reports the named session it runs under. */
  async function namedSessionSeenByRoute(
    header: string | undefined,
    userId: string | undefined,
    request: { method: string; path: string } = {
      method: "POST",
      path: "/api/hub/entities",
    }
  ) {
    let seen: string | undefined | null = null;
    let routeRan = false;
    const set = vi.fn();
    const json = vi.fn((body: unknown, status: number) => ({ body, status }));
    const c = {
      req: { header: () => header, ...request },
      get: () => userId,
      set,
      json,
    } as unknown as Parameters<typeof sessionMiddleware>[0];
    const answer = await sessionMiddleware(c, async () => {
      routeRan = true;
      seen = getNamedSessionId();
    });
    return { seen, set, routeRan, answer, json };
  }

  it("an owned header is the named session for the whole route", async () => {
    const { seen, set, routeRan } = await namedSessionSeenByRoute(
      OWNED,
      "user-A"
    );
    expect(routeRan).toBe(true);
    expect(seen).toBe(OWNED);
    expect(set).toHaveBeenCalledWith("sessionId", OWNED);
  });

  // The session's rule (a session whose writes are proposals) rides the
  // header: a header the pod cannot honour is refused, never dropped, or the
  // write would go through as if no session were named.
  it("🔒 a header naming someone else's session is REFUSED: the route never runs", async () => {
    const { routeRan, set, answer } = await namedSessionSeenByRoute(
      OWNED,
      "user-B"
    );
    expect(routeRan).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(answer).toMatchObject({
      status: 403,
      body: { code: "SESSION_NOT_YOURS" },
    });
  });

  // A header the caller cannot name (a deleted session, a room they left) is
  // refused where it binds a WRITE, and only there: a read binds nothing and a
  // call that starts a session names none, so a client holding a dead id can
  // still read and still begin again.
  it("a read with a dead session id in the header goes on, naming no session", async () => {
    const { routeRan, seen, set, answer } = await namedSessionSeenByRoute(
      OWNED,
      "user-B",
      { method: "GET", path: "/api/hub/entities" }
    );
    expect(routeRan).toBe(true);
    expect(answer).toBeUndefined();
    expect(seen).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
  });

  it("starting a session with a dead id in the header goes on", async () => {
    for (const path of [
      "/api/hub/focus-sessions",
      "/api/hub/focus-sessions/orchestrate",
    ]) {
      const { routeRan, seen, answer } = await namedSessionSeenByRoute(
        OWNED,
        "user-B",
        { method: "POST", path }
      );
      expect(routeRan, path).toBe(true);
      expect(answer, path).toBeUndefined();
      expect(seen, path).toBeUndefined();
    }
  });

  it("control: a write to another door, or a change to an existing session, is still refused", async () => {
    for (const [method, path] of [
      ["POST", "/api/hub/entities"],
      ["PATCH", "/api/hub/focus-sessions/abc"],
      ["POST", "/api/hub/focus-sessions/abc/complete"],
    ] as const) {
      const { routeRan, answer } = await namedSessionSeenByRoute(
        OWNED,
        "user-B",
        { method, path }
      );
      expect(routeRan, path).toBe(false);
      expect(answer, path).toMatchObject({ status: 403 });
    }
  });

  // An id that names NO session on this pod binds no rule: leaving the header
  // out does the same, so the request goes on with no session. (A client may
  // hold an id from another pod, or from a session since deleted.)
  it("a header naming no session on this pod goes on with no session, on every kind of call", async () => {
    for (const request of [
      { method: "POST", path: "/api/hub/entities" },
      { method: "PATCH", path: "/api/hub/entities/abc" },
      { method: "POST", path: "/api/hub/focus-sessions" },
      { method: "GET", path: "/api/hub/entities" },
    ]) {
      eqCalls.length = 0;
      const { routeRan, seen, set, answer } = await namedSessionSeenByRoute(
        OTHERS,
        "user-A",
        request
      );
      expect(routeRan, request.path).toBe(true);
      expect(answer, request.path).toBeUndefined();
      expect(seen, request.path).toBeUndefined();
      expect(set, request.path).not.toHaveBeenCalled();
    }
  });

  it("🔒 control: a session that EXISTS and is not the caller's is still refused, on a write", async () => {
    const { routeRan, answer } = await namedSessionSeenByRoute(OWNED, "user-B");
    expect(routeRan).toBe(false);
    expect(answer).toMatchObject({
      status: 403,
      body: { code: "SESSION_NOT_YOURS" },
    });
  });

  it("🔒 an unreadable existence check refuses the write (never 'none'), and lets a read go on", async () => {
    existenceThrows = true;
    const write = await namedSessionSeenByRoute(OTHERS, "user-A");
    expect(write.routeRan).toBe(false);
    expect(write.answer).toMatchObject({
      status: 503,
      body: { code: "SESSION_UNREAD" },
    });
    const read = await namedSessionSeenByRoute(OTHERS, "user-A", {
      method: "GET",
      path: "/api/hub/entities",
    });
    expect(read.routeRan).toBe(true);
  });

  it("a header that is not a session id is refused without touching the DB", async () => {
    const { routeRan, answer } = await namedSessionSeenByRoute(
      "not-a-uuid",
      "user-A"
    );
    expect(routeRan).toBe(false);
    expect(answer).toMatchObject({
      status: 400,
      body: { code: "SESSION_ID_INVALID" },
    });
    expect(eqCalls).toHaveLength(0);
  });

  it("an unreadable session is refused (nothing written), never dropped", async () => {
    shouldThrow = true;
    const { routeRan, answer } = await namedSessionSeenByRoute(OWNED, "user-A");
    expect(routeRan).toBe(false);
    expect(answer).toMatchObject({
      status: 503,
      body: { code: "SESSION_UNREAD" },
    });
  });

  it("an unreadable session is refused on every write, a session start included", async () => {
    shouldThrow = true;
    for (const [method, path] of [
      ["POST", "/api/hub/focus-sessions"],
      ["POST", "/api/hub/focus-sessions/orchestrate"],
      ["POST", "/api/hub/entities"],
    ] as const) {
      const { routeRan, answer } = await namedSessionSeenByRoute(
        OWNED,
        "user-A",
        { method, path }
      );
      expect(routeRan, path).toBe(false);
      expect(answer, path).toMatchObject({
        status: 503,
        body: { code: "SESSION_UNREAD" },
      });
    }
  });

  it("control: an unreadable session does not stop a read", async () => {
    shouldThrow = true;
    const { routeRan, answer } = await namedSessionSeenByRoute(
      OWNED,
      "user-A",
      { method: "GET", path: "/api/hub/entities" }
    );
    expect(routeRan).toBe(true);
    expect(answer).toBeUndefined();
  });

  it("no header names nothing, and the route runs", async () => {
    const { seen, routeRan } = await namedSessionSeenByRoute(
      undefined,
      "user-A"
    );
    expect(routeRan).toBe(true);
    expect(seen).toBeUndefined();
  });

  it("no authenticated principal (skip-auth path): nothing to judge, the route runs", async () => {
    const { seen, routeRan } = await namedSessionSeenByRoute(OWNED, undefined);
    expect(routeRan).toBe(true);
    expect(seen).toBeUndefined();
  });

  it("the named session ends with the request", async () => {
    await namedSessionSeenByRoute(OWNED, "user-A");
    expect(getNamedSessionId()).toBeUndefined();
  });
});

// A session named on the request BODY follows the header's rule at the Hub
// door (`getCaller`, the capture graph door).
describe("a body-named session at the Hub door", () => {
  it("the caller's own session is the session", async () => {
    expect(await requireOwnedSessionHandle("user-A", null, OWNED)).toBe(OWNED);
  });

  it("a body handle that is the header's needs no second read", async () => {
    expect(await requireOwnedSessionHandle("user-A", OWNED, OWNED)).toBe(OWNED);
    expect(eqCalls).toHaveLength(0);
  });

  it("the body's own session is the more exact of the two", async () => {
    expect(await requireOwnedSessionHandle("user-A", OTHERS, OWNED)).toBe(
      OWNED
    );
  });

  it("🔒 a body handle that is not the caller's is refused even with a header", async () => {
    await expect(
      requireOwnedSessionHandle("user-A", OWNED, OTHERS)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the header is the session when the body names none", async () => {
    expect(await requireOwnedSessionHandle("user-A", OWNED, null)).toBe(OWNED);
  });

  it("none named is none", async () => {
    expect(await requireOwnedSessionHandle("user-A", null, null)).toBe(
      undefined
    );
  });

  it("🔒 someone else's session is refused (FORBIDDEN)", async () => {
    await expect(
      requireOwnedSessionHandle("user-B", null, OWNED)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an unreadable session is refused, never taken as none", async () => {
    shouldThrow = true;
    await expect(
      requireOwnedSessionHandle("user-A", null, OWNED)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("somebody else's session and a missing one are refused alike", () => {
  const MISSING = "33333333-3333-4333-8333-333333333333";
  const refusal = async (handle: string) => {
    try {
      await requireOwnedSessionHandle("user-B", null, handle);
      return null;
    } catch (err) {
      const e = err as { code: string; message: string };
      return JSON.stringify({ code: e.code, message: e.message });
    }
  };

  it("the same code and the same words, so a refusal tells nothing about whose it is", async () => {
    const foreign = await refusal(OWNED); // exists, belongs to user-A
    const missing = await refusal(MISSING); // exists for nobody
    expect(foreign).not.toBeNull();
    expect(foreign).toBe(missing);
  });

  it("control: a handle that is not a session id is told apart (it is not a session id)", async () => {
    expect(await refusal("not-a-uuid")).not.toBe(await refusal(MISSING));
  });
});
