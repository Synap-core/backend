/**
 * A refusal's CODE crosses the bridge (frame contract 36, `error-codes.ts`),
 * end to end: the door's thrown error → the host (`createCellFrameHost`,
 * `createCellBridgeHost`) → the result message → the frame's SDK → the
 * rejected Error → the card's read (`askEmbedRead`, `proposalEmbedRead`).
 * Nothing is hand-built between the host and the card: the message the
 * host posts is the message the SDK receives.
 *
 * Rows, each ruling out a wrong outcome:
 *  - NOT_FOUND from the door arrives as `code: "NOT_FOUND"` and the card is
 *    hidden (rules out "every refusal draws failed", the defect this fixes);
 *  - a FORBIDDEN carrying `reasonCode: FRAME_READ_UNDECLARED` arrives as
 *    FRAME_READ_UNDECLARED and the card FAILS, loudly (rules out "a missing
 *    declaration hides as not yours");
 *  - signed out, too many at once and a pod that never answered are typed
 *    (contract 79) and the card FAILS saying which (rules out one sentence
 *    for every failure, and rules out hiding them);
 *  - a failure the door did not type (a 500, a plain Error) carries NO code
 *    (rules out a guessed code);
 *  - a write whose answer was lost carries NO code, as before 79: a code says
 *    nothing was stored (rules out a line sent twice);
 *  - a write's typed denial keeps its code; an approved answer never
 *    carries one (rules out a code leaking onto a success);
 *  - a message from an OLDER host (no code) still rejects with its words,
 *    and the card reads failed with a retry: an old pair keeps working.
 */
import { describe, expect, it } from "vitest";
import { askEmbedRead } from "../ask/index.js";
import { proposalEmbedRead } from "../proposals/card.js";
import {
  CELL_BRIDGE_SDK,
  FRAME_READ_UNDECLARED,
  SYNAP_VIEW_SDK,
  SYNAP_WIDGET_SDK,
  cellBridgeErrorCode,
  createCellBridgeHost,
  createCellFrameHost,
  type CellBridgeMutateResult,
  type CellBridgeTarget,
} from "./index.js";

const SPACE = "w-1";

/** A tRPC client error as pod admin's frame read door throws it. */
function clientError(
  message: string,
  data: { code?: string; reasonCode?: string }
) {
  return Object.assign(new Error(message), { data });
}

/** A server-side TRPCError's shape (`code`, `cause.reasonCode`). */
function serverError(message: string, code: string, reasonCode?: string) {
  return Object.assign(new Error(message), {
    code,
    ...(reasonCode ? { cause: { reasonCode } } : {}),
  });
}

/** tRPC's own client error when `fetch` itself failed: a cause, no `data`. */
const offline = () =>
  Object.assign(new Error("Failed to fetch"), {
    name: "TRPCClientError",
    cause: new TypeError("Failed to fetch"),
  });

describe("cellBridgeErrorCode: the code a refusal carries, or none", () => {
  it("reads a client error and a server error alike", () => {
    expect(cellBridgeErrorCode(clientError("x", { code: "NOT_FOUND" }))).toBe(
      "NOT_FOUND"
    );
    expect(cellBridgeErrorCode(serverError("x", "FORBIDDEN"))).toBe(
      "FORBIDDEN"
    );
    expect(cellBridgeErrorCode(serverError("x", "BAD_REQUEST"))).toBe(
      "BAD_REQUEST"
    );
  });

  it("FRAME_READ_UNDECLARED wins over the FORBIDDEN it travels as", () => {
    expect(
      cellBridgeErrorCode(
        clientError("undeclared", {
          code: "FORBIDDEN",
          reasonCode: FRAME_READ_UNDECLARED,
        })
      )
    ).toBe(FRAME_READ_UNDECLARED);
    expect(
      cellBridgeErrorCode(
        serverError("undeclared", "FORBIDDEN", FRAME_READ_UNDECLARED)
      )
    ).toBe(FRAME_READ_UNDECLARED);
  });

  it("a failure a person can act on is typed: signed out, too many, no pod answered", () => {
    for (const code of ["UNAUTHORIZED", "TOO_MANY_REQUESTS"] as const) {
      expect(cellBridgeErrorCode(clientError("x", { code }))).toBe(code);
      expect(cellBridgeErrorCode(serverError("x", code))).toBe(code);
    }
    expect(cellBridgeErrorCode(offline())).toBe("UNREACHABLE");
    // Wrapped, but not the network's (a cancelled call): nothing is guessed.
    const cancelled = Object.assign(new Error("aborted"), {
      name: "TRPCClientError",
      cause: Object.assign(new Error("aborted"), { name: "AbortError" }),
    });
    expect(cellBridgeErrorCode(cancelled)).toBeUndefined();
    // The pod answered this one (a 500): it is not unreachable.
    const answered = Object.assign(new Error("boom"), {
      name: "TRPCClientError",
      data: { code: "INTERNAL_SERVER_ERROR" },
    });
    expect(cellBridgeErrorCode(answered)).toBeUndefined();
  });

  it("any other failure carries none", () => {
    for (const err of [
      new Error("connection refused"),
      clientError("boom", { code: "INTERNAL_SERVER_ERROR" }),
      clientError("x", { code: "CONFLICT" }),
      "a string",
      null,
      undefined,
    ])
      expect(cellBridgeErrorCode(err)).toBeUndefined();
  });
});

/** A frame window with a reply port, as the host tests drive it. */
function fakeFrame() {
  const posted: Array<Record<string, unknown>> = [];
  const frame: CellBridgeTarget = { postMessage: () => {} };
  const port = {
    postMessage: (message: unknown) => {
      if ((message as { type?: unknown }).type === "synap:channel:ready")
        return;
      posted.push(message as Record<string, unknown>);
    },
  };
  const hello = {
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [port],
  };
  return { frame, posted, hello };
}

/** One module-frame host whose read throws `err`, and whose write answers `write`. */
async function moduleHostAnswers(
  readErr: unknown,
  write?: () => Promise<CellBridgeMutateResult>
) {
  const { frame, posted, hello } = fakeFrame();
  const host = createCellFrameHost({
    frameWindow: () => frame,
    lens: { workspaceId: SPACE },
    identity: { typeKey: "cell:acme:board", viewId: "v-1" },
    init: () => ({ workspaceId: SPACE, viewId: "v-1", theme: "dark" }),
    read: async () => {
      throw readErr;
    },
    ...(write ? { write } : {}),
  });
  await host(hello);
  await host({
    source: frame,
    origin: "null",
    data: {
      type: "synap:query",
      id: "q1",
      operation: "entities.get",
      params: { id: "e1" },
    },
  });
  if (write) {
    await host({
      source: frame,
      origin: "null",
      data: {
        type: "synap:mutate",
        id: "m1",
        operation: "delete_entity",
        payload: { id: "11111111-1111-4111-8111-111111111111" },
      },
    });
  }
  return posted;
}

/** Hand a host's message to the page SDK; returns how its read settled. */
async function pageSdkSettles(message: Record<string, unknown>) {
  const listeners: Array<(e: { source: unknown; data: unknown }) => void> = [];
  const sent: Array<Record<string, unknown>> = [];
  const parent = {
    postMessage: (msg: Record<string, unknown>) => sent.push(msg),
  };
  const win: Record<string, unknown> = {
    parent,
    addEventListener: (
      type: string,
      fn: (e: { source: unknown; data: unknown }) => void
    ) => {
      if (type === "message") listeners.push(fn);
    },
  };
  new Function("window", CELL_BRIDGE_SDK)(win);
  const synap = win.synap as {
    query: (op: string, params?: unknown) => Promise<unknown>;
  };
  const read = synap.query("proposals.get", { id: "p1" });
  const id = sent[0]!.id;
  listeners.forEach((fn) => fn({ source: parent, data: { ...message, id } }));
  return read.then(
    () => null,
    (e: unknown) => e as Error & { code?: unknown; data?: { code?: unknown } }
  );
}

/** Hand a host's message to a module frame's two SDKs; their rejections. */
async function frameSdksSettle(message: Record<string, unknown>) {
  const out: Array<Error & { code?: unknown; data?: { code?: unknown } }> = [];
  for (const [sdk, handle] of [
    [SYNAP_WIDGET_SDK, "synap"],
    [SYNAP_VIEW_SDK, "__synap"],
  ] as const) {
    const listeners: Array<(e: { data: unknown }) => void> = [];
    const sent: Array<Record<string, unknown>> = [];
    const win: Record<string, unknown> = {
      parent: {
        postMessage: (msg: Record<string, unknown>) => sent.push(msg),
      },
      addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
        if (type === "message") listeners.push(fn);
      },
    };
    const doc = { documentElement: { setAttribute: () => {} } };
    new Function("window", "document", sdk)(win, doc);
    const api = win[handle] as {
      query: (op: string, params?: unknown) => Promise<unknown>;
    };
    const read = api.query("proposals.get", { id: "p1" });
    const asked = sent.find((m) => m.type === "synap:query")!;
    listeners.forEach((fn) => fn({ data: { ...message, id: asked.id } }));
    out.push(
      await read.then(
        () => {
          throw new Error("resolved");
        },
        (e: unknown) =>
          e as Error & { code?: unknown; data?: { code?: unknown } }
      )
    );
  }
  return out;
}

const cardOf = (err: { data?: { code?: unknown } } | null) =>
  proposalEmbedRead({
    isLoading: false,
    error: err as { data?: { code?: string | null } },
    data: undefined,
  }).state;
const askReadOf = (err: { data?: { code?: unknown } } | null) =>
  askEmbedRead(
    {
      isLoading: false,
      error: err as { data?: { code?: string | null } },
      data: undefined,
    },
    { sessionId: "s1", slot: "budget" }
  );
const askCardOf = (err: { data?: { code?: unknown } } | null) =>
  askReadOf(err).state;
/** Why the ask card says it failed. */
const askWhyOf = (err: { data?: { code?: unknown } } | null) => {
  const read = askReadOf(err);
  return read.state === "failed" ? read.why : undefined;
};

describe("the code survives the bridge, host to card", () => {
  it("a NOT_FOUND read: the module host posts its code, both SDKs put it on the Error, the cards hide", async () => {
    const [query] = await moduleHostAnswers(
      clientError("Proposal not found", { code: "NOT_FOUND" })
    );
    expect(query).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: "Proposal not found",
      code: "NOT_FOUND",
    });
    const page = await pageSdkSettles(query!);
    expect(page?.message).toBe("Proposal not found");
    expect(page?.code).toBe("NOT_FOUND");
    expect(page?.data).toEqual({ code: "NOT_FOUND" });
    expect(cardOf(page)).toBe("hidden");
    expect(askCardOf(page)).toBe("hidden");
    for (const err of await frameSdksSettle(query!)) {
      expect(err.data).toEqual({ code: "NOT_FOUND" });
      expect(cardOf(err)).toBe("hidden");
    }
  });

  it("an undeclared read stays LOUD: FRAME_READ_UNDECLARED, a failed card, never hidden", async () => {
    const [query] = await moduleHostAnswers(
      clientError('This surface does not declare the read "proposals.get".', {
        code: "FORBIDDEN",
        reasonCode: FRAME_READ_UNDECLARED,
      })
    );
    expect(query).toMatchObject({ code: FRAME_READ_UNDECLARED });
    const page = await pageSdkSettles(query!);
    expect(page?.data).toEqual({ code: FRAME_READ_UNDECLARED });
    expect(cardOf(page)).toBe("failed");
    expect(askCardOf(page)).toBe("failed");
    for (const err of await frameSdksSettle(query!))
      expect(cardOf(err)).toBe("failed");
  });

  it.each([
    ["signed out", clientError("x", { code: "UNAUTHORIZED" }), "signed-out"],
    ["too many", clientError("x", { code: "TOO_MANY_REQUESTS" }), "busy"],
    ["no pod answered", offline(), "unreachable"],
  ])(
    "%s: the card fails and says why, from the host's own message",
    async (_name, thrown, why) => {
      const [query] = await moduleHostAnswers(thrown);
      const errors = [
        await pageSdkSettles(query!),
        ...(await frameSdksSettle(query!)),
      ];
      expect(errors.length).toBeGreaterThanOrEqual(2);
      for (const err of errors) {
        expect(askCardOf(err)).toBe("failed");
        expect(askWhyOf(err)).toBe(why);
        expect(cardOf(err)).toBe("failed");
      }
    }
  );

  it("a failure the door did not type carries no code: failed, with its words", async () => {
    const [query] = await moduleHostAnswers(new Error("connection refused"));
    expect(query).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: "connection refused",
    });
    const page = await pageSdkSettles(query!);
    expect(page?.message).toBe("connection refused");
    expect(page?.code).toBeUndefined();
    expect(cardOf(page)).toBe("failed");
  });

  it("an older host's answer (no code) still rejects with its words, and the card fails with a retry", async () => {
    const old = {
      type: "synap:query:result",
      error: "Proposal not found",
    };
    const page = await pageSdkSettles(old);
    expect(page?.message).toBe("Proposal not found");
    expect(page?.code).toBeUndefined();
    expect(page?.data).toBeUndefined();
    expect(cardOf(page)).toBe("failed");
    for (const err of await frameSdksSettle(old)) {
      expect(err.message).toBe("Proposal not found");
      expect(err.data).toBeUndefined();
    }
  });

  it("the page host carries the code too", async () => {
    const { frame, posted, hello } = fakeFrame();
    const host = createCellBridgeHost({
      frameWindow: () => frame,
      read: async () => {
        throw serverError("Proposal not found", "NOT_FOUND");
      },
    });
    await host(hello);
    await host({
      source: frame,
      origin: "null",
      data: {
        type: "synap:query",
        id: "q1",
        operation: "entities.get",
        params: { id: "e1" },
      },
    });
    expect(posted).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        error: "Proposal not found",
        code: "NOT_FOUND",
      },
    ]);
  });
});

describe("a write's denial keeps its code; a success never carries one", () => {
  it("a typed denial from the host's write door: the code reaches the frame", async () => {
    const posted = await moduleHostAnswers(new Error("x"), async () => ({
      status: "denied",
      data: { result: "denied" },
      error: "Not authorized",
      code: "FORBIDDEN",
    }));
    expect(posted[1]).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
      data: { result: "denied" },
      error: "Not authorized",
      code: "FORBIDDEN",
    });
  });

  it("a write door that threw a typed refusal: denied, with its code", async () => {
    const posted = await moduleHostAnswers(new Error("x"), async () => {
      throw clientError("Entity not found", { code: "NOT_FOUND" });
    });
    expect(posted[1]).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
      error: "Entity not found",
      code: "NOT_FOUND",
    });
  });

  it("a write that failed for a read's reason carries no code: it is not known whether it was stored", async () => {
    const lost: Array<() => Promise<CellBridgeMutateResult>> = [
      async () => {
        throw offline();
      },
      async () => {
        throw clientError("x", { code: "UNAUTHORIZED" });
      },
      async () => {
        throw clientError("x", { code: "TOO_MANY_REQUESTS" });
      },
      // A write door that typed the failure itself (`act`).
      async () => ({
        status: "denied",
        data: { result: "failed" },
        error: "x",
        code: "UNREACHABLE",
      }),
    ];
    for (const write of lost) {
      const posted = await moduleHostAnswers(new Error("x"), write);
      expect(posted[1]).toMatchObject({
        type: "synap:mutate:result",
        status: "denied",
      });
      expect(posted[1]).not.toHaveProperty("code");
    }
  });

  it("a write whose status is unreadable keeps the pod's own words (and a typed code)", async () => {
    const said = await moduleHostAnswers(new Error("x"), async () => ({
      status: "bogus" as never,
      error: "Proposal not found",
    }));
    expect(said[1]).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
      error: "Proposal not found",
    });
    const typed = await moduleHostAnswers(new Error("x"), async () => ({
      status: "bogus" as never,
      error: "Proposal not found",
      code: "NOT_FOUND",
    }));
    expect(typed[1]).toMatchObject({
      status: "denied",
      error: "Proposal not found",
      code: "NOT_FOUND",
    });
    // No words at all: the host says it does not know.
    const silent = await moduleHostAnswers(new Error("x"), async () => ({
      status: "bogus" as never,
    }));
    expect(silent[1]).toMatchObject({
      status: "denied",
      error: "The pod did not say whether the change was made.",
    });
  });

  it("an approved answer, or a code outside the set, never reaches the frame", async () => {
    const approved = await moduleHostAnswers(new Error("x"), async () => ({
      status: "approved",
      data: { id: "e1" },
      code: "FORBIDDEN",
    }));
    expect(approved[1]).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "approved",
      data: { id: "e1" },
    });
    const foreign = await moduleHostAnswers(new Error("x"), async () => ({
      status: "denied",
      error: "No",
      code: "TEAPOT" as never,
    }));
    expect(foreign[1]).not.toHaveProperty("code");
  });
});
