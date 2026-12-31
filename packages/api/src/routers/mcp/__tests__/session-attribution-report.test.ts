import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * EVERY ATTRIBUTED WRITE CARRIES ITS ATTRIBUTION AS DATA.
 *
 * A `synap_capture` sent with no `sessionId` while 10+ sessions are open is
 * filed under the newest one, and the reply says so as data (`attribution`),
 * not only as a trailing "Note: …" text. An explicit `sessionId` the caller
 * cannot name is refused, and the reply says nothing was written.
 *
 * Driven through the real `executeMCPToolViaHubProtocol` → real
 * `resolveSessionHandle` (ownership check + open-session read), with the
 * database mocked at `@synap/database` and the tool handler stubbed to a plain
 * `ok()`-shaped payload. The hub caller factory is stubbed (it only builds a
 * tRPC caller the stub handler never uses).
 */

const h = vi.hoisted(() => ({
  owned: false,
  ownershipThrows: false,
  openRows: [] as Array<{ id: string }>,
  openThrows: false,
  payloadText: JSON.stringify({ status: "applied" }),
  /** The call named a session ⇒ its one select is the ownership check. */
  explicit: false,
  /** What the gate's ledger says this call filed (`describeWriteSessions`). */
  filed: undefined as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: vi.fn(async () => ({})),
    db: {
      select: vi.fn((columns: Record<string, unknown>) => {
        // The resolver reads EITHER the ownership of a named session OR the
        // open unclaimed list (+ its exact count, when several) — never both.
        const isOpenList = !h.explicit;
        // The exact count (`countUnclaimedOpenWorkSessions`, B4) selects `n`
        // and has no `.limit()`: its query ends at `.where()`, over the whole
        // open population.
        const isOpenCount = isOpenList && "n" in (columns ?? {});
        const chain: Record<string, unknown> = {};
        chain.from = () => chain;
        chain.where = () =>
          isOpenCount
            ? (async () => {
                if (h.openThrows) throw new Error("db down");
                return [{ n: h.openRows.length }];
              })()
            : chain;
        chain.orderBy = () => chain;
        // The room read (`readSessionAccess`) joins the session's channel.
        chain.innerJoin = () => chain;
        chain.limit = async () => {
          if (isOpenList) {
            if (h.openThrows) throw new Error("db down");
            return h.openRows.map((r) => ({
              ...r,
              goal: null,
              startedAt: null,
            }));
          }
          if (h.ownershipThrows) throw new Error("db down");
          return h.owned ? [{ id: "S-EXPLICIT" }] : [];
        };
        return chain;
      }),
    },
  };
});

vi.mock("../handlers/shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../handlers/shared.js")>();
  return { ...actual, createHubProtocolCaller: vi.fn(async () => ({})) };
});

vi.mock("../handlers/capture.js", () => ({
  captureHandlers: {
    synap_capture: async () => ({
      content: [{ type: "text", text: h.payloadText }],
    }),
  },
}));

vi.mock("../handlers/session.js", () => ({
  sessionHandlers: {
    synap_start_session: async () => ({
      content: [{ type: "text", text: h.payloadText }],
    }),
  },
}));

vi.mock("../write-session-report.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../write-session-report.js")>()),
  describeWriteSessions: vi.fn(async () => h.filed),
}));

const FILED_IN_RECEIPT = {
  status: "ok",
  filedIn: [{ sessionId: "S-RECEIPT", title: "Grouped", kind: "receipt" }],
};

/** A well-formed session id the caller cannot name. */
const THEIRS = "5d6c7b8a-9e0f-4a1b-8c2d-3e4f5a6b7c8d";

const { executeMCPToolViaHubProtocol } = await import("../adapter.js");
const { resolveSessionHandle } = await import("../handlers/shared.js");

async function run(args: Record<string, unknown>, tool = "synap_capture") {
  h.explicit = typeof args.sessionId === "string";
  const result = await executeMCPToolViaHubProtocol(
    tool,
    { text: "x", ...args },
    "user-1",
    ["mcp.write"]
  );
  const blocks = result.content as Array<{ type: string; text: string }>;
  return { blocks, payload: JSON.parse(blocks[0].text) };
}

beforeEach(() => {
  h.owned = false;
  h.ownershipThrows = false;
  h.openRows = [];
  h.openThrows = false;
  h.payloadText = JSON.stringify({ status: "applied" });
  h.filed = undefined;
});

describe("structured session attribution on every attributed write", () => {
  it("(c) no sessionId with several unclaimed sessions open → NO guess, ambiguous, and the Note says so", async () => {
    h.openRows = [{ id: "S-NEWEST" }, { id: "S-OLDER" }];
    h.filed = FILED_IN_RECEIPT;

    const { blocks, payload } = await run({});

    expect(payload.attribution).toEqual({
      session: "none",
      ambiguous: true,
      openCount: 2,
      filed: FILED_IN_RECEIPT,
    });
    expect(payload.status).toBe("applied");
    expect(blocks).toHaveLength(2);
    expect(blocks[1].text).toMatch(
      /^Note: 2 of your focus sessions were active in the last 24 hours and none is yours/
    );
  });

  // A4-a: the Note says the write was "grouped in a session opened for you";
  // a call that filed nothing (validate-only, refused) or start_session (the
  // caller's own session) was grouped nowhere, so it carries no Note.
  it("ambiguous but nothing was filed → no Note (the attribution data stays)", async () => {
    h.openRows = [{ id: "S-NEWEST" }, { id: "S-OLDER" }];
    for (const filed of [
      undefined,
      { status: "ok", filedIn: [] },
      { status: "unavailable" },
    ]) {
      h.filed = filed;
      const { blocks, payload } = await run({});
      expect(blocks).toHaveLength(1);
      expect(payload.attribution).toMatchObject({
        session: "none",
        ambiguous: true,
      });
    }
  });

  it("synap_start_session never carries the Note, even ambiguous and filed", async () => {
    h.openRows = [{ id: "S-NEWEST" }, { id: "S-OLDER" }];
    h.filed = FILED_IN_RECEIPT;
    const { blocks } = await run({}, "synap_start_session");
    expect(blocks).toHaveLength(1);
  });

  it("one unclaimed open session → derived via unclaimed, not ambiguous, counted", async () => {
    h.openRows = [{ id: "S-ONLY" }];
    const { blocks, payload } = await run({});
    expect(payload.attribution).toEqual({
      session: "derived",
      via: "unclaimed",
      ambiguous: false,
      openCount: 1,
    });
    expect(blocks).toHaveLength(1);
  });

  it("(d) an explicit OWNED sessionId → explicit (open sessions never counted)", async () => {
    h.owned = true;
    h.openRows = [{ id: "S-NEWEST" }, { id: "S-OLDER" }];
    h.filed = {
      status: "ok",
      filedIn: [{ sessionId: "S-OTHER", title: "Other", kind: "session" }],
    };
    const { payload } = await run({ sessionId: "S-EXPLICIT" });
    expect(payload.attribution).toEqual({
      session: "explicit",
      ambiguous: false,
      openCount: null,
      filed: h.filed,
    });
  });

  // REPLY SHAPING (2026-11-05): the block that only repeats the caller's own
  // `sessionId` (16-54 tokens on every write) is left out; any news keeps it.
  it("an explicit sessionId whose writes all landed in it carries NO attribution block", async () => {
    h.owned = true;
    for (const filed of [
      undefined,
      { status: "ok", filedIn: [] },
      {
        status: "ok",
        filedIn: [{ sessionId: "S-EXPLICIT", title: "Mine", kind: "session" }],
      },
    ]) {
      h.filed = filed;
      const { payload } = await run({ sessionId: "S-EXPLICIT" });
      expect(payload).not.toHaveProperty("attribution");
      expect(payload.status).toBe("applied");
    }
  });

  it("an explicit sessionId keeps the block when the filing says something new", async () => {
    h.owned = true;
    const mine = { sessionId: "S-EXPLICIT", title: "Mine", kind: "session" };
    for (const filed of [
      { status: "unavailable" },
      {
        status: "ok",
        filedIn: [mine],
        topicHint: {
          sessionId: "S-EXPLICIT",
          sessionTitle: "Mine",
          sessionProject: { id: "P1", name: "One" },
          writeProject: { id: "P2", name: "Two" },
          suggest: "synap_start_session",
        },
      },
      { status: "ok", filedIn: [mine], handle: { sessionId: "R", note: "n" } },
    ]) {
      h.filed = filed;
      const { payload } = await run({ sessionId: "S-EXPLICIT" });
      expect(payload.attribution).toMatchObject({ session: "explicit", filed });
    }
  });

  // A named session carries its rule (a session whose writes are proposals):
  // one the pod cannot honour is REFUSED, as on the Hub door, never dropped
  // into a write with no session.
  it("(e) an explicit sessionId that is NOT the caller's is refused (FORBIDDEN), nothing run", async () => {
    h.owned = false;
    await expect(run({ sessionId: THEIRS })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/not yours/),
    });
  });

  it("a FAILED ownership check is refused too, never read as no session", async () => {
    h.ownershipThrows = true;
    await expect(run({ sessionId: THEIRS })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringMatching(/could not be read/),
    });
  });

  it("a named id that is not a session id is refused as such", async () => {
    h.ownershipThrows = true;
    await expect(run({ sessionId: "S-SOMEONE-ELSE" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("a FAILED open-session read is an uncounted null, never 0", async () => {
    h.openThrows = true;
    const failed = await run({});
    expect(failed.payload.attribution).toEqual({
      session: "none",
      ambiguous: false,
      openCount: null,
    });

    h.openThrows = false;
    h.openRows = [];
    const empty = await run({});
    expect(empty.payload.attribution).toEqual({
      session: "none",
      ambiguous: false,
      openCount: 0,
    });
  });

  it("a payload that is not a JSON object is returned unchanged", async () => {
    h.payloadText = "plain text failure";
    const result = await executeMCPToolViaHubProtocol(
      "synap_capture",
      { text: "x" },
      "user-1",
      ["mcp.write"]
    );
    expect(result.content).toEqual([
      { type: "text", text: "plain text failure" },
    ]);
  });

  it("reads are never attributed", async () => {
    expect(
      await resolveSessionHandle("synap_get_entity", {}, "user-1")
    ).toBeUndefined();
  });
});
