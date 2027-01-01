import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * A1 BEYOND CAPTURE: an MCP write through a NON-capture hub door must not take
 * its project from a GUESSED session.
 *
 * The derived session reaches ~356 `checkPermissionOrPropose` call sites and
 * `entities/create.ts:915` as a plain `ctx.sessionId`, with no source attached.
 * The carrier is the request write context: the MCP adapter enters
 * `runWithDerivedSession` ONLY when attribution is `derived`, and the one project
 * ladder treats `sessionId === derivedSessionId` as derived.
 *
 * Driven through the REAL `executeMCPToolViaHubProtocol` → REAL
 * `resolveSessionHandle` (ownership check + open-session read, db mocked at
 * `@synap/database`). The `synap_create_entity` handler is stubbed to do what
 * `entities/create.ts:915` does — call the REAL `resolveProjectPlacement` with
 * `ctx.sessionId` and no source — over a fake executor whose session row IS
 * project-scoped, so every row discriminates on `projectId`.
 *
 * DISCRIMINATING ROW (orchestrator): an EXPLICIT `sessionId` equal to the id that
 * is ALSO the newest open session. The caller named it, so it must place — a
 * carrier keyed on "is this the newest session" instead of "was it guessed"
 * would wrongly strip it.
 *
 * COVERAGE BOUNDARY: the stub stands in for the create door's ladder call; it
 * does not run `entities.create` itself (DB-backed). Needs the @synap/database
 * dist with the request-write-context accessors + ladder read.
 */

const S_NEWEST = "11111111-1111-4111-8111-111111111111";
const S_OLDER = "22222222-2222-4222-8222-222222222222";
const S_EXPLICIT = "33333333-3333-4333-8333-333333333333";
const P_SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const h = vi.hoisted(() => ({
  owned: false,
  openRows: [] as Array<{ id: string }>,
  /** The call named a session ⇒ its one select is the ownership check. */
  explicit: false,
  /**
   * When set, the work-session resolver answers this (the client rungs need
   * a conversation key and several reads); unset = the REAL resolver.
   */
  work: undefined as
    | undefined
    | {
        source: "client" | "none";
        sessionId?: string;
        autoOpened?: boolean;
        receiptProjectId?: string | null;
        unclaimedOpenCount: null;
        clientSessions?: {
          count: number;
          sessions: Array<{ id: string; title: string; startedAt: null }>;
        };
      },
  /** The project of the session row the ladder reads (rung 2). */
  sessionProjectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" as string | null,
}));

vi.mock(
  "../../../services/focus-sessions/resolve-work-session.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/focus-sessions/resolve-work-session.js")
      >();
    return {
      ...actual,
      resolveWorkSession: vi.fn(
        async (input: Parameters<typeof actual.resolveWorkSession>[0]) =>
          h.work ?? actual.resolveWorkSession(input)
      ),
    };
  }
);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: vi.fn(async () => ({})),
    db: {
      select: vi.fn((columns: Record<string, unknown>) => {
        // The resolver reads EITHER the ownership of a named session OR the
        // open unclaimed list — never both in one call.
        void columns;
        const isOpenList = !h.explicit;
        const chain: Record<string, unknown> = {};
        chain.from = () => chain;
        chain.where = () => chain;
        chain.orderBy = () => chain;
        chain.limit = async () =>
          isOpenList
            ? h.openRows.map((r) => ({ ...r, goal: null, startedAt: null }))
            : h.owned
              ? [{ id: "owned" }]
              : [];
        return chain;
      }),
    },
  };
});

vi.mock("../handlers/shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../handlers/shared.js")>();
  return { ...actual, createHubProtocolCaller: vi.fn(async () => ({})) };
});

vi.mock("../handlers/entity.js", async () => {
  const database = await import("@synap/database");
  const fakeExecutor = {
    query: {
      focusSessions: {
        findFirst: async () => ({ projectId: h.sessionProjectId }),
      },
      channels: { findFirst: async () => undefined },
      relations: { findMany: async () => [] },
    },
  };
  return {
    entityHandlers: {
      synap_create_entity: async (ctx: {
        userId: string;
        sessionId?: string;
      }) => {
        // What `entities/create.ts:915` passes: the ctx session, NO source.
        const placement = await database.resolveProjectPlacement(
          fakeExecutor as never,
          { userId: ctx.userId, sessionId: ctx.sessionId }
        );
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                sessionId: ctx.sessionId ?? null,
                projectId: placement.projectId,
                derivedSessionId: database.getDerivedSessionId() ?? null,
                namedSessionId: database.getNamedSessionId() ?? null,
              }),
            },
          ],
        };
      },
    },
  };
});

const { executeMCPToolViaHubProtocol } = await import("../adapter.js");

async function createEntity(args: Record<string, unknown>) {
  h.explicit = typeof args.sessionId === "string";
  const result = await executeMCPToolViaHubProtocol(
    "synap_create_entity",
    { profileSlug: "note", title: "x", ...args },
    "user-1",
    ["mcp.write"]
  );
  const blocks = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(blocks[0].text) as {
    sessionId: string | null;
    projectId: string | null;
    derivedSessionId: string | null;
    namedSessionId: string | null;
    /** Absent on an explicit call that filed nothing new (`attributionCarriesNews`). */
    attribution?: { session: string };
  };
}

beforeEach(() => {
  h.owned = false;
  h.openRows = [];
  h.work = undefined;
  h.sessionProjectId = P_SESSION;
});

describe("A1 — a non-capture MCP hub door never takes a project from a guessed session", () => {
  it("DERIVED session (the one unclaimed open one): the write is grouped under it but gets NO project", async () => {
    h.openRows = [{ id: S_NEWEST }];

    const out = await createEntity({});

    expect(out.attribution?.session).toBe("derived");
    expect(out.sessionId).toBe(S_NEWEST);
    expect(out.derivedSessionId).toBe(S_NEWEST);
    // A guess is never the NAMED session the gate files into (A2).
    expect(out.namedSessionId).toBeNull();
    expect(out.projectId).toBeNull();
  });

  it("A2: an explicit owned sessionId is the request's NAMED session, for the gate at every door", async () => {
    h.owned = true;
    h.openRows = [{ id: S_NEWEST }, { id: S_OLDER }];

    const out = await createEntity({ sessionId: S_EXPLICIT });

    expect(out.namedSessionId).toBe(S_EXPLICIT);
    expect(out.derivedSessionId).toBeNull();
  });

  it("A2: an explicit sessionId that is not the caller's is REFUSED, never dropped to none", async () => {
    h.owned = false;

    // A session that asks first holds the writes that name it: dropping the
    // handle would let the write go through as if it named none.
    await expect(createEntity({ sessionId: S_EXPLICIT })).rejects.toMatchObject(
      { message: expect.stringMatching(/Nothing was written/) }
    );
  });

  it("a DIFFERENT explicit owned session still places the write", async () => {
    h.owned = true;
    h.openRows = [{ id: S_NEWEST }, { id: S_OLDER }];

    const out = await createEntity({ sessionId: S_EXPLICIT });

    // Explicit and nothing filed elsewhere: the reply carries no attribution
    // block (it would only repeat the caller's own sessionId).
    expect(out.attribution).toBeUndefined();
    expect(out.derivedSessionId).toBeNull();
    expect(out.projectId).toBe(P_SESSION);
  });

  it("DISCRIMINATING: an explicit sessionId that is ALSO the newest open session still places", async () => {
    h.owned = true;
    h.openRows = [{ id: S_NEWEST }, { id: S_OLDER }];

    const out = await createEntity({ sessionId: S_NEWEST });

    // Explicit and nothing filed elsewhere: the reply carries no attribution
    // block (it would only repeat the caller's own sessionId).
    expect(out.attribution).toBeUndefined();
    expect(out.derivedSessionId).toBeNull();
    expect(out.projectId).toBe(P_SESSION);
  });
});

/**
 * Founder decision (2026-12-18): the ONE open session this conversation
 * STARTED (`synap_start_session`) counts as NAMED, so a write that names no
 * `sessionId` is filed into its project, as passing that `sessionId` would.
 * The resolver's own guarantees (several started ⇒ `none`, a receipt is
 * `autoOpened`) are pinned on PGlite in `session-first.pglite.test.ts`; this
 * pins what the MCP door does with each answer.
 */
describe("A1 — the one session this client started is named, not guessed", () => {
  const S_STARTED = "44444444-4444-4444-8444-444444444444";

  it("its ONLY open started session: the write is placed in that session's project", async () => {
    h.work = {
      source: "client",
      sessionId: S_STARTED,
      autoOpened: false,
      unclaimedOpenCount: null,
    };

    const out = await createEntity({});

    expect(out.sessionId).toBe(S_STARTED);
    expect(out.namedSessionId).toBe(S_STARTED);
    expect(out.derivedSessionId).toBeNull();
    expect(out.projectId).toBe(P_SESSION);
    // The report still says how it was found: the caller did not name it.
    expect(out.attribution).toMatchObject({
      session: "derived",
      via: "client",
    });
  });

  it("NEGATIVE: the started session has no project ⇒ nothing is filed", async () => {
    h.work = {
      source: "client",
      sessionId: S_STARTED,
      autoOpened: false,
      unclaimedOpenCount: null,
    };
    h.sessionProjectId = null;

    const out = await createEntity({});

    expect(out.namedSessionId).toBe(S_STARTED);
    expect(out.projectId).toBeNull();
  });

  it("NEGATIVE: the auto-opened RECEIPT stays a guess — grouped, never placed", async () => {
    h.work = {
      source: "client",
      sessionId: S_STARTED,
      autoOpened: true,
      receiptProjectId: P_SESSION,
      unclaimedOpenCount: null,
    };

    const out = await createEntity({});

    expect(out.sessionId).toBe(S_STARTED);
    expect(out.derivedSessionId).toBe(S_STARTED);
    expect(out.namedSessionId).toBeNull();
    expect(out.projectId).toBeNull();
  });

  it("NEGATIVE: TWO open started sessions ⇒ none is chosen, nothing is placed", async () => {
    h.work = {
      source: "none",
      unclaimedOpenCount: null,
      clientSessions: {
        count: 2,
        sessions: [
          { id: S_STARTED, title: "a", startedAt: null },
          { id: S_OLDER, title: "b", startedAt: null },
        ],
      },
    };

    const out = await createEntity({});

    expect(out.sessionId).toBeNull();
    expect(out.namedSessionId).toBeNull();
    expect(out.derivedSessionId).toBeNull();
    expect(out.projectId).toBeNull();
    expect(out.attribution).toMatchObject({ session: "none", ambiguous: true });
  });
});
