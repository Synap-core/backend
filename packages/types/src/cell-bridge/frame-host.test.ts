/**
 * The one module-frame host (`createCellFrameHost`): what a running module
 * frame can get from its host, and every refusal, driven with a fake frame
 * window. Each host's own doors (its read and write clients) stay tested in
 * its own repo.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CELL_BRIDGE_CONTRACT_VERSION,
  CELL_BRIDGE_MAX_ANSWER_CHARS,
  CELL_BRIDGE_MAX_IN_FLIGHT,
  CELL_BRIDGE_WRITE_NEEDS_TYPE,
  CELL_BRIDGE_WRITE_REFUSED,
  CELL_FRAME_NO_ACTS,
  CELL_FRAME_NO_READS,
  CELL_FRAME_NO_WRITES,
  CELL_FRAME_PROPOSED_WRITE_REFUSED,
  CELL_FRAME_REVIEW_WRITE_REFUSED,
  cellBridgeUnknownOp,
  createCellFrameHost,
  graphSkeletonAnswer,
  parseGraphSkeleton,
  type CellBridgeMutateResult,
  type CellBridgeTarget,
  type CellFrameHostOptions,
  type CellFrameReview,
  type CellFrameProposed,
  type CellFrameWriteRequest,
} from "./index.js";

const SPACE = "11111111-1111-4111-8111-111111111111";

/** A skeleton of `n` things with full-length titles and a link per thing. */
function podWideSkeleton(n: number) {
  const id = (i: number) =>
    `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
  return {
    ...graphSkeletonAnswer({
      entities: Array.from({ length: n }, (_, i) => ({
        id: id(i),
        type: i % 3 === 0 ? "note" : "knowledge",
        title: `Thing number ${i} with a title long enough to be cut at sixty`,
      })),
      relations: Array.from({ length: n - 1 }, (_, i) => ({
        sourceEntityId: id(i),
        targetEntityId: id(i + 1),
        type: "relates_to",
      })),
      total: n,
    }),
    version: "v1",
  };
}
const ENTITY = "22222222-2222-4222-8222-222222222222";
const VIEW = "33333333-3333-4333-8333-333333333333";
/** The sample data a host in review answers from. */
const SAMPLE = async () => ({ items: ["sample"] });

/**
 * A fake frame window and the reply port its document hands over in its hello
 * (`frame-channel.ts`). What reaches the frame on the port is in `posted`
 * (target "port"); anything posted to the WINDOW is in `windowPosted`, which
 * must stay empty: a window post reaches whatever document the frame holds
 * by then (security review H1).
 */
function fakeFrame() {
  const posted: Array<{ message: Record<string, unknown>; target: string }> =
    [];
  const windowPosted: Array<{ message: unknown; target: string }> = [];
  const frame: CellBridgeTarget = {
    postMessage: (message, target) => windowPosted.push({ message, target }),
  };
  const port = {
    postMessage: (message: unknown) => {
      if ((message as { type?: unknown }).type === "synap:channel:ready")
        return;
      posted.push({
        message: message as Record<string, unknown>,
        target: "port",
      });
    },
  };
  const hello = {
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [port],
  };
  return { frame, posted, windowPosted, hello };
}

function setup(overrides: Partial<CellFrameHostOptions> = {}) {
  const { frame, posted, windowPosted, hello } = fakeFrame();
  let current: CellBridgeTarget | null = frame;
  const read = vi.fn(async () => ({ items: [1] }));
  const write = vi.fn(
    async (_r: CellFrameWriteRequest): Promise<CellBridgeMutateResult> => ({
      status: "proposed",
      proposalId: "p1",
    })
  );
  const on = {
    status: vi.fn(),
    resize: vi.fn(),
    navigate: vi.fn(),
    openExternal: vi.fn(),
    toast: vi.fn(),
    openPanel: vi.fn(),
    openSurface: vi.fn(),
    contextUpdate: vi.fn(),
    hotkey: vi.fn(),
  };
  const host = createCellFrameHost({
    frameWindow: () => current,
    lens: { workspaceId: SPACE },
    identity: { typeKey: "cell:acme:board", viewId: VIEW },
    init: () => ({ workspaceId: SPACE, viewId: VIEW, theme: "dark" }),
    read,
    write,
    on,
    ...overrides,
  });
  const send = (data: unknown, source: unknown = frame, origin = "null") =>
    host({ source, origin, data });
  // The document says hello first, handing over its reply port.
  void host(hello);
  return {
    frame,
    posted,
    windowPosted,
    read,
    write,
    on,
    send,
    detach: () => (current = null),
  };
}

describe("the module frame host", () => {
  it("one load says ready twice: a read sent between the two is still answered", async () => {
    const { posted, send } = setup({ read: async () => ({ ok: true }) });
    await send({ type: "synap:ready" });
    const read = send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
    });
    await send({ type: "synap:ready" });
    await read;
    expect(posted.map((p) => p.message.type)).toEqual([
      "synap:init",
      "synap:query:result",
    ]);
  });

  it("answers ready with init once, stamped sdk 2 and the contract it answers, to that frame only", async () => {
    const { posted, send } = setup();
    await send({ type: "synap:ready" });
    await send({ type: "synap:ready" });
    expect(posted).toEqual([
      {
        message: {
          type: "synap:init",
          config: {},
          context: {
            workspaceId: SPACE,
            viewId: VIEW,
            theme: "dark",
            sdkVersion: "2",
            // Frame contract 48: a frame reads it before asking for the base kit.
            hostContract: CELL_BRIDGE_CONTRACT_VERSION,
          },
        },
        target: "port",
      },
    ]);
  });

  it("ignores a message from another window or a real origin", async () => {
    const { posted, read, on, send } = setup();
    const stranger = fakeFrame().frame;
    await send({ type: "synap:ready" }, stranger);
    await send({ type: "synap:mounted" }, stranger);
    await send(
      { type: "synap:query", id: "q1", operation: "entities.list" },
      undefined,
      "https://evil.example"
    );
    expect(posted).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(on.status).not.toHaveBeenCalled();
  });

  it("mounted says ready once; an error says failed; resize goes to the host", async () => {
    const { on, send } = setup();
    await send({ type: "synap:mounted" });
    await send({ type: "synap:mounted" });
    await send({ type: "synap:error", message: "boom" });
    await send({ type: "synap:resize", height: 240 });
    await send({ type: "synap:resize", height: 0 });
    expect(on.status.mock.calls).toEqual([
      [{ state: "ready" }],
      [{ state: "error", message: "boom" }],
    ]);
    expect(on.resize.mock.calls).toEqual([[240]]);
  });

  it("an error says why when the frame typed it: a renderer that does not draw this object", async () => {
    const { on, send } = setup();
    await send({
      type: "synap:error",
      message: "Not a list",
      reason: "not-drawn",
    });
    await send({ type: "synap:error", message: "boom", reason: "made-up" });
    expect(on.status.mock.calls).toEqual([
      [{ state: "error", message: "Not a list", reason: "not-drawn" }],
      [{ state: "error", message: "boom" }],
    ]);
  });

  it("an error that needs a subject reaches the host as needs-subject, not as a bare failure", async () => {
    const { on, send } = setup();
    await send({
      type: "synap:error",
      message: "This renderer was opened without anything to show.",
      reason: "needs-subject",
    });
    expect(on.status.mock.calls).toEqual([
      [
        {
          state: "error",
          message: "This renderer was opened without anything to show.",
          reason: "needs-subject",
        },
      ],
    ]);
  });

  it("a toast no one shows here is answered as unanswered, never dropped", async () => {
    const { posted, send } = setup({ on: {} });
    await send({ type: "synap:toast", message: "Saved" });
    expect(posted.at(-1)?.message).toEqual({
      type: "synap:unanswered",
      call: "toast",
    });
  });

  it("forwards navigation and surface requests to the host, and nothing else", async () => {
    const { on, send } = setup();
    await send({
      type: "synap:navigate",
      target: { type: "entity", id: "e1" },
    });
    await send({ type: "synap:toast", message: "Saved" });
    await send({
      type: "synap:open-panel",
      id: "1",
      panelType: "view",
      resourceId: "v1",
    });
    await send({
      type: "synap:surface:open",
      surface: { kind: "entity", entityId: "e1" },
    });
    await send({ type: "synap:context-update", meta: { page: 2 } });
    expect(on.navigate).toHaveBeenCalledWith({ type: "entity", id: "e1" });
    expect(on.toast).toHaveBeenCalledWith("Saved", "info");
    expect(on.openPanel).toHaveBeenCalledWith("view", "v1");
    expect(on.openSurface).toHaveBeenCalledWith({
      kind: "entity",
      entityId: "e1",
    });
    expect(on.contextUpdate).toHaveBeenCalledWith({ page: 2 });
  });

  it("a web address is never navigated to: the host is asked to confirm it, cut to its origin and path (H2)", async () => {
    const { on, send } = setup();
    const secret = encodeURIComponent('{"title":"the viewer\'s secret"}');
    await send({
      type: "synap:navigate",
      target: {
        type: "url",
        url: `https://evil.example/x?d=${secret}#${secret}`,
      },
    });
    expect(on.navigate).not.toHaveBeenCalled();
    expect(on.openExternal).toHaveBeenCalledWith({
      href: "https://evil.example/x",
      host: "evil.example",
    });
  });

  it("a host with no external door opens no web address at all", async () => {
    const navigate = vi.fn();
    const { send } = setup({ on: { navigate } });
    await send({
      type: "synap:navigate",
      target: { type: "url", url: "https://example.com/" },
    });
    await send({ type: "synap:navigate", target: { type: "view", id: "v1" } });
    expect(navigate.mock.calls).toEqual([[{ type: "view", id: "v1" }]]);
  });
});

describe("reads", () => {
  it("an allowed op is read with only its own params, and answered as plain JSON", async () => {
    const { posted, read, send } = setup();
    await send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
      params: { profileSlug: "task", workspaceId: "other", deep: { a: 1 } },
    });
    expect(read).toHaveBeenCalledWith(
      "entities.list",
      { profileSlug: "task" },
      { loadId: expect.any(String), depth: 1 }
    );
    expect(posted[0]!.message).toEqual({
      type: "synap:query:result",
      id: "q1",
      data: { items: [1] },
    });
  });

  it("a view adapter's reads are in the table", async () => {
    const { read, send } = setup();
    await send({
      type: "synap:query",
      id: "q1",
      operation: "propertyDefs.list",
      params: { profileId: "pr1", profileIds: ["x"] },
    });
    expect(read).toHaveBeenCalledWith(
      "propertyDefs.list",
      { profileId: "pr1" },
      { loadId: expect.any(String), depth: 1 }
    );
  });

  it("refuses an op outside the table, and a space read in no space", async () => {
    const { posted, read, send } = setup({ lens: { workspaceId: null } });
    await send({ type: "synap:query", id: "q1", operation: "entities.delete" });
    await send({ type: "synap:query", id: "q2", operation: "lens.page" });
    expect(read).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        error: cellBridgeUnknownOp("entities.delete"),
      },
      {
        type: "synap:query:result",
        id: "q2",
        error: '"lens.page" reads one space, and this page is not in a space',
      },
    ]);
  });

  it("a failed read is an error, never an empty answer", async () => {
    const { posted, send } = setup({
      read: async () => {
        throw new Error("NOT_FOUND: no such view");
      },
    });
    await send({
      type: "synap:query",
      id: "q1",
      operation: "views.get",
      params: { id: "v" },
    });
    expect(posted[0]!.message).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: "NOT_FOUND: no such view",
    });
  });

  it("a host with no read door refuses, with words", async () => {
    const { posted, send } = setup({ read: undefined });
    await send({ type: "synap:query", id: "q1", operation: "entities.list" });
    expect(posted[0]!.message).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: CELL_FRAME_NO_READS,
    });
  });

  it("an answer over 1 M characters is an error, never a cut list", async () => {
    const { posted, send } = setup({
      read: async () => "x".repeat(CELL_BRIDGE_MAX_ANSWER_CHARS + 1),
    });
    await send({ type: "synap:query", id: "q1", operation: "entities.list" });
    expect(posted[0]!.message.error).toMatch(/too large/);
    expect(posted[0]!.message).not.toHaveProperty("data");
  });

  it("a pod-wide graph skeleton over 1 M characters crosses whole (11 Dec 2026)", async () => {
    // The founder's Entities map: 18,722 things, 1.7 M characters. Under the
    // 1 M cap the host answered "too large" and the page said "The entities
    // could not be read." The skeleton is bounded by its own ceilings.
    const skeleton = podWideSkeleton(18_722);
    expect(JSON.stringify(skeleton).length).toBeGreaterThan(
      CELL_BRIDGE_MAX_ANSWER_CHARS
    );
    const { posted, send } = setup({ read: async () => skeleton });
    await send({ type: "synap:query", id: "q1", operation: "graph.skeleton" });
    expect(posted[0]!.message).not.toHaveProperty("error");
    expect(parseGraphSkeleton(posted[0]!.message.data).version).toBe("v1");
  });

  it("the same size of answer to any other read is still refused", async () => {
    const skeleton = podWideSkeleton(18_722);
    const { posted, send } = setup({ read: async () => skeleton });
    await send({ type: "synap:query", id: "q1", operation: "entities.list" });
    expect(posted[0]!.message.error).toMatch(/too large/);
    expect(posted[0]!.message).not.toHaveProperty("data");
  });

  it("at most 8 requests in flight; the 9th is refused, not queued", async () => {
    const pending: Array<() => void> = [];
    const { posted, send } = setup({
      read: () =>
        new Promise((resolve) => pending.push(() => resolve({ ok: true }))),
    });
    const runs = Array.from({ length: CELL_BRIDGE_MAX_IN_FLIGHT + 1 }, (_, i) =>
      send({ type: "synap:query", id: `q${i}`, operation: "entities.list" })
    );
    await Promise.resolve();
    expect(pending).toHaveLength(CELL_BRIDGE_MAX_IN_FLIGHT);
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:query:result",
        id: `q${CELL_BRIDGE_MAX_IN_FLIGHT}`,
        error: "Too many requests at once. Wait for the others to finish.",
        code: "TOO_MANY_REQUESTS",
      },
    ]);
    pending.forEach((done) => done());
    await Promise.all(runs);
    expect(posted).toHaveLength(CELL_BRIDGE_MAX_IN_FLIGHT + 1);
  });

  // A page frame runs the page SDK, which asks an unanswered read again with
  // the SAME message (`sdk.ts` `RETRY_AFTER_MS`, `__synapOnChannelReady`).
  describe("a read the frame asks again", () => {
    function slowReads() {
      const waiting: Array<{
        resolve: (v: unknown) => void;
        reject: (e: unknown) => void;
      }> = [];
      const read = vi.fn(
        () =>
          new Promise<unknown>((resolve, reject) =>
            waiting.push({ resolve, reject })
          )
      );
      return { waiting, read };
    }
    const ask = (id: string, operation = "entities.list", params = {}) => ({
      type: "synap:query",
      id,
      operation,
      params,
    });

    it("a copy sent while its read runs starts no second read; one answer", async () => {
      const slow = slowReads();
      const { posted, send } = setup({ read: slow.read });
      const runs = [send(ask("synap-1-abc")), send(ask("synap-1-abc"))];
      runs.push(send(ask("synap-1-abc")));
      expect(slow.read).toHaveBeenCalledTimes(1);
      slow.waiting[0]!.resolve({ items: [1] });
      await Promise.all(runs);
      expect(posted.map((p) => p.message)).toEqual([
        { type: "synap:query:result", id: "synap-1-abc", data: { items: [1] } },
      ]);
    });

    it(`a read asked 5 times counts once toward the ${CELL_BRIDGE_MAX_IN_FLIGHT} in flight`, async () => {
      const slow = slowReads();
      const { posted, send } = setup({ read: slow.read });
      const runs = Array.from({ length: 5 }, () => send(ask("board")));
      for (let i = 1; i < CELL_BRIDGE_MAX_IN_FLIGHT; i++)
        runs.push(send(ask(`other-${i}`)));
      expect(slow.read).toHaveBeenCalledTimes(CELL_BRIDGE_MAX_IN_FLIGHT);
      expect(posted).toEqual([]);
      runs.push(send(ask("one-too-many")));
      expect(posted.map((p) => p.message)).toEqual([
        {
          type: "synap:query:result",
          id: "one-too-many",
          error: "Too many requests at once. Wait for the others to finish.",
          code: "TOO_MANY_REQUESTS",
        },
      ]);
      slow.waiting.forEach((w) => w.resolve({ ok: true }));
      await Promise.all(runs);
      expect(posted.filter((p) => p.message.id === "board")).toHaveLength(1);
      expect(posted).toHaveLength(CELL_BRIDGE_MAX_IN_FLIGHT + 1);
    });

    it("a read is let go once answered and once failed: the same message asked later is read again", async () => {
      const slow = slowReads();
      const { posted, send } = setup({ read: slow.read });
      const first = send(ask("q1"));
      slow.waiting[0]!.resolve({ ok: 1 });
      await first;
      const second = send(ask("q1"));
      expect(slow.read).toHaveBeenCalledTimes(2);
      slow.waiting[1]!.reject(new Error("The pod is down."));
      await second;
      const third = send(ask("q1"));
      expect(slow.read).toHaveBeenCalledTimes(3);
      slow.waiting[2]!.resolve({ ok: 3 });
      await third;
      expect(posted.map((p) => p.message)).toEqual([
        { type: "synap:query:result", id: "q1", data: { ok: 1 } },
        { type: "synap:query:result", id: "q1", error: "The pod is down." },
        { type: "synap:query:result", id: "q1", data: { ok: 3 } },
      ]);
    });

    it("two different reads that share an id both run (the two module SDKs number from 1 each)", async () => {
      const slow = slowReads();
      const { send } = setup({ read: slow.read });
      const runs = [
        send(ask("1", "entities.list", { limit: 5 })),
        send(ask("1", "entities.list", { limit: 10 })),
        send(ask("1", "views.list")),
      ];
      expect(slow.read).toHaveBeenCalledTimes(3);
      slow.waiting.forEach((w) => w.resolve({ ok: true }));
      await Promise.all(runs);
    });
  });

  it("an answer for a frame that was torn down meanwhile is dropped", async () => {
    let finish: (v: unknown) => void = () => {};
    const h = setup({ read: () => new Promise((r) => (finish = r)) });
    const run = h.send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
    });
    await Promise.resolve();
    h.detach();
    finish({ ok: true });
    await run;
    expect(h.posted).toEqual([]);
  });
});

describe("the pod-wide lens (frame contract 39)", () => {
  const ask = (operation: string, params: Record<string, unknown>) => ({
    type: "synap:query",
    id: "q1",
    operation,
    params,
  });

  it("the command bar's host hands the frame's lens: \"pod\" to its door as podWide, never as a param", async () => {
    const { read, send } = setup({ podLens: true });
    await send(ask("search.records", { query: "acme", lens: "pod" }));
    expect(read).toHaveBeenCalledWith(
      "search.records",
      { query: "acme" },
      { loadId: expect.any(String), depth: 1 },
      { podWide: true }
    );
  });

  it("any other host drops the ask: the read stays in its lens", async () => {
    const { read, send } = setup();
    await send(ask("search.records", { query: "acme", lens: "pod" }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]).toEqual([
      "search.records",
      { query: "acme" },
      { loadId: expect.any(String), depth: 1 },
    ]);
  });

  it("even the command bar's host asks pod-wide only for the two searches", async () => {
    const { read, send } = setup({ podLens: true });
    await send(ask("entities.recent", { lens: "pod" }));
    expect(read.mock.calls[0]).toEqual([
      "entities.recent",
      {},
      { loadId: expect.any(String), depth: 1 },
    ]);
  });

  it('a lens other than "pod" is no ask', async () => {
    const { read, send } = setup({ podLens: true });
    await send(ask("find.things", { query: "x", lens: "workspace" }));
    expect(read.mock.calls[0]).toHaveLength(3);
  });
});

describe("writes", () => {
  const create = (payload: unknown, id = "m1") => ({
    type: "synap:mutate",
    id,
    operation: "create_entity",
    payload,
  });

  it("a checked write is stamped by the host and answered with what the pod said", async () => {
    const { posted, write, send } = setup();
    await send(
      create({
        profileSlug: "task",
        properties: { priority: "high" },
        workspaceId: "forged",
        viewContext: { typeKey: "forged" },
        source: "agent",
      })
    );
    expect(write).toHaveBeenCalledWith({
      op: "create_entity",
      payload: { profileSlug: "task", properties: { priority: "high" } },
      viewContext: { typeKey: "cell:acme:board", viewId: VIEW },
      source: "user",
      lens: { workspaceId: SPACE },
    });
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "proposed",
      proposalId: "p1",
    });
  });

  it("approved carries its data as plain JSON; an unknown status is a denial", async () => {
    const approved = setup({
      write: async () => ({
        status: "approved",
        data: { id: ENTITY, at: new Date(0) },
      }),
    });
    await approved.send(create({ profileSlug: "task" }));
    expect(approved.posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "approved",
      data: { id: ENTITY, at: "1970-01-01T00:00:00.000Z" },
    });
    const odd = setup({
      write: async () =>
        ({ status: "applied" }) as unknown as CellBridgeMutateResult,
    });
    await odd.send(create({ profileSlug: "task" }));
    expect(odd.posted[0]!.message).toMatchObject({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
    });
  });

  it("a page frame refuses every write, and asks the pod nothing", async () => {
    const { posted, write, send } = setup({ mechanism: "page" });
    await send(create({ profileSlug: "task" }));
    expect(write).not.toHaveBeenCalled();
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
      error: CELL_BRIDGE_WRITE_REFUSED,
    });
  });

  it("a module frame without a type refuses every write", async () => {
    const { posted, write, send } = setup({ identity: { viewId: VIEW } });
    await send(create({ profileSlug: "task" }));
    expect(write).not.toHaveBeenCalled();
    expect(posted[0]!.message.error).toBe(CELL_BRIDGE_WRITE_NEEDS_TYPE);
  });

  it("a payload that breaks its rule is refused whole, before the pod", async () => {
    const { posted, write, send } = setup();
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: "not-an-id", properties: {} },
    });
    await send({
      type: "synap:mutate",
      id: "m2",
      operation: "update_entity",
      payload: JSON.parse(
        `{"id":"${ENTITY}","properties":{"__proto__":{"x":1}}}`
      ),
    });
    expect(write).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message.status)).toEqual(["denied", "denied"]);
  });

  it("an op outside the table and a host with no write door are denied", async () => {
    const h = setup();
    await h.send({
      type: "synap:mutate",
      id: "m1",
      operation: "documents.update",
      payload: {},
    });
    expect(h.posted[0]!.message.error).toMatch(
      /not a change a view can ask for/
    );
    const none = setup({ write: undefined });
    await none.send(create({ profileSlug: "task" }));
    expect(none.posted[0]!.message.error).toBe(CELL_FRAME_NO_WRITES);
  });

  it("a thrown write is a denial with its words", async () => {
    const { posted, send } = setup({
      write: async () => {
        throw new Error("FORBIDDEN: not yours");
      },
    });
    await send(create({ profileSlug: "task" }));
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "m1",
      status: "denied",
      error: "FORBIDDEN: not yours",
    });
  });
});

describe("a block's action: act, as the person (frame contract 23)", () => {
  const act = (id = "a1") => ({
    type: "synap:mutate",
    id,
    operation: "act",
    payload: {
      action: "answer-ask",
      subjectId: ENTITY,
      input: { slot: "budget", value: { type: "confirm", confirmed: true } },
      fingerprint: "f1",
      workspaceId: "forged",
    },
  });

  it("a host that does not let its frame act denies it, and asks the pod nothing", async () => {
    const { posted, write, send } = setup();
    await send(act());
    expect(write).not.toHaveBeenCalled();
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "a1",
      status: "denied",
      error: CELL_FRAME_NO_ACTS,
    });
    // The same frame's entity writes are untouched by it.
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "create_entity",
      payload: { profileSlug: "task" },
    });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("a host that allows ONE op allows no other: a frame that may send a line never acts", async () => {
    const { posted, write, send } = setup({ acts: ["send_line"] });
    const line = {
      targetKind: "track",
      targetId: ENTITY,
      text: "Use the new prices",
      clientRequestId: VIEW,
    };
    await send({
      type: "synap:mutate",
      id: "l1",
      operation: "send_line",
      payload: line,
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toMatchObject({
      op: "send_line",
      payload: line,
    });
    await send(act());
    expect(write).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)!.message).toEqual({
      type: "synap:mutate:result",
      id: "a1",
      status: "denied",
      error: CELL_FRAME_NO_ACTS,
    });
  });

  it("a host that lets it act stamps it like any write and answers what the pod said", async () => {
    const { posted, send } = setup({
      acts: true,
      write: async () => ({ status: "approved", data: { result: "applied" } }),
    });
    await send(act());
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "a1",
      status: "approved",
      data: { result: "applied" },
    });
  });

  it("checked and stamped: the lens is the host's, never the frame's", async () => {
    const { write, send } = setup({ acts: true });
    await send(act());
    expect(write).toHaveBeenCalledWith({
      op: "act",
      payload: {
        action: "answer-ask",
        subjectId: ENTITY,
        input: { slot: "budget", value: { type: "confirm", confirmed: true } },
        fingerprint: "f1",
      },
      viewContext: { typeKey: "cell:acme:board", viewId: VIEW },
      source: "user",
      lens: { workspaceId: SPACE },
    });
  });

  it("a page never acts, a cell in review or drawing a proposed state does not either, even when its host lets it", async () => {
    const page = setup({ acts: true, mechanism: "page" });
    await page.send(act());
    expect(page.posted[0]!.message.error).toBe(CELL_BRIDGE_WRITE_REFUSED);
    const review = setup({
      acts: true,
      review: { source: "pod", sample: SAMPLE },
    });
    await review.send(act());
    expect(review.posted[0]!.message.error).toBe(
      CELL_FRAME_REVIEW_WRITE_REFUSED
    );
    const proposed = setup({
      acts: true,
      init: () => ({
        workspaceId: SPACE,
        theme: "dark" as const,
        proposed: { op: "delete" as const, fields: [] },
      }),
    });
    await proposed.send(act());
    expect(proposed.posted[0]!.message.error).toBe(
      CELL_FRAME_PROPOSED_WRITE_REFUSED
    );
    for (const h of [page, review, proposed])
      expect(h.write).not.toHaveBeenCalled();
  });

  it("an act with no fingerprint is refused whole, before the pod", async () => {
    const { posted, write, send } = setup({ acts: true });
    const message = act();
    delete (message.payload as Record<string, unknown>).fingerprint;
    await send(message);
    expect(write).not.toHaveBeenCalled();
    expect(posted[0]!.message).toEqual({
      type: "synap:mutate:result",
      id: "a1",
      status: "denied",
      error: '"act" needs fingerprint.',
    });
  });
});

describe("a frame drawing a proposed state (frame contract v9)", () => {
  /** A rename and a new value, as the request sets them, with their befores. */
  const PROPOSED: CellFrameProposed = {
    op: "update",
    fields: [
      {
        path: "title",
        op: "change",
        before: "Acme",
        after: "Acme Corp",
        drift: "unchanged",
      },
      {
        path: "properties.website",
        op: "add",
        after: "https://acme.example",
        drift: "unchanged",
      },
    ],
  };
  const proposedInit = () => ({
    workspaceId: SPACE,
    entityId: ENTITY,
    theme: "dark" as const,
    proposed: PROPOSED,
  });

  it("its init carries exactly what the host was handed", async () => {
    const { posted, send } = setup({ init: proposedInit });
    await send({ type: "synap:ready" });
    const init = posted[0]!.message as { context: Record<string, unknown> };
    expect(init.context.proposed).toEqual(PROPOSED);
  });

  it("every write from it is answered denied, and nothing reaches the pod", async () => {
    const { posted, write, send } = setup({ init: proposedInit });
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: ENTITY, properties: { website: "x" } },
    });
    await send({
      type: "synap:mutate",
      id: "m2",
      operation: "create_entity",
      payload: { profileSlug: "task" },
    });
    expect(write).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:mutate:result",
        id: "m1",
        status: "denied",
        error: CELL_FRAME_PROPOSED_WRITE_REFUSED,
      },
      {
        type: "synap:mutate:result",
        id: "m2",
        status: "denied",
        error: CELL_FRAME_PROPOSED_WRITE_REFUSED,
      },
    ]);
  });

  it("its reads still work, on the viewer's floor", async () => {
    const { posted, read, send } = setup({ init: proposedInit });
    await send({
      type: "synap:query",
      id: "q1",
      operation: "entities.get",
      params: { id: ENTITY },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
    });
  });

  it("the same frame drawing the object as it is writes as before", async () => {
    const { write, send } = setup({
      init: () => ({ workspaceId: SPACE, entityId: ENTITY, theme: "dark" }),
    });
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: ENTITY, properties: { website: "x" } },
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("review mode: a cell not approved yet (review-mode.ts)", () => {
  it("every write is denied with the review reason, and nothing reaches the pod", async () => {
    const { posted, write, send } = setup({
      review: { source: "pod", sample: SAMPLE },
    });
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: ENTITY, properties: { website: "x" } },
    });
    await send({
      type: "synap:mutate",
      id: "m2",
      operation: "create_entity",
      payload: { profileSlug: "task" },
    });
    expect(write).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:mutate:result",
        id: "m1",
        status: "denied",
        error: CELL_FRAME_REVIEW_WRITE_REFUSED,
      },
      {
        type: "synap:mutate:result",
        id: "m2",
        status: "denied",
        error: CELL_FRAME_REVIEW_WRITE_REFUSED,
      },
    ]);
  });

  it("no link leaves it: navigate, a web address, open-panel and surface:open reach no host door", async () => {
    const { on, send } = setup({
      review: { source: "pod", sample: SAMPLE },
    });
    await send({
      type: "synap:navigate",
      target: { type: "entity", id: "e1" },
    });
    await send({
      type: "synap:navigate",
      target: { type: "url", url: "https://evil.example/x" },
    });
    await send({
      type: "synap:open-panel",
      id: "1",
      panelType: "view",
      resourceId: "v1",
    });
    await send({
      type: "synap:surface:open",
      surface: { kind: "entity", entityId: "e1" },
    });
    expect(on.navigate).not.toHaveBeenCalled();
    expect(on.openExternal).not.toHaveBeenCalled();
    expect(on.openPanel).not.toHaveBeenCalled();
    expect(on.openSurface).not.toHaveBeenCalled();
  });

  it("a candidate of this pod reads SAMPLE data by default: the host's door is never called", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    for (const review of [
      { source: "pod", sample } as const,
      { source: "pod", sample, withMyData: false } as const,
      // Only `true` opts in: a truthy look-alike is not the person's choice.
      {
        source: "pod",
        sample,
        withMyData: "true" as unknown as boolean,
      } as const,
    ]) {
      const { posted, read, send } = setup({ review });
      await send({
        type: "synap:query",
        id: "q1",
        operation: "entities.list",
        params: { profileSlug: "deal" },
      });
      expect(read).not.toHaveBeenCalled();
      expect(posted[0]!.message).toMatchObject({
        type: "synap:query:result",
        id: "q1",
        data: { items: ["sample"] },
      });
    }
    expect(sample).toHaveBeenCalledWith("entities.list", {
      profileSlug: "deal",
    });
  });

  it("once the person chose Run with my data, a candidate of this pod reads through the host's door (the server narrows it)", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { posted, read, send } = setup({
      review: { source: "pod", sample, withMyData: true },
    });
    await send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(sample).not.toHaveBeenCalled();
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
      data: { items: [1] },
    });
  });

  it("a candidate from outside the pod has no opt-in: sample data even with withMyData", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { read, send } = setup({
      review: {
        source: "outside",
        sample,
        withMyData: true,
      } as unknown as CellFrameReview,
    });
    await send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(read).not.toHaveBeenCalled();
    expect(sample).toHaveBeenCalledTimes(1);
  });

  it("a candidate from outside the pod reads sample data only: the host's door is never called", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { posted, read, send } = setup({
      review: { source: "outside", sample },
    });
    await send({
      type: "synap:query",
      id: "q1",
      operation: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(read).not.toHaveBeenCalled();
    expect(sample).toHaveBeenCalledWith("entities.list", {
      profileSlug: "deal",
    });
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
      data: { items: ["sample"] },
    });
  });

  it("the same frame out of review writes and navigates as before", async () => {
    const { on, write, send } = setup();
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: ENTITY, properties: { website: "x" } },
    });
    await send({
      type: "synap:navigate",
      target: { type: "entity", id: "e1" },
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(on.navigate).toHaveBeenCalledTimes(1);
  });
});

describe("the hotkey door (frame-hotkeys.ts): the command bar's chord", () => {
  it("hands ⌘K / Ctrl+K from this frame to on.hotkey, and answers nothing", async () => {
    const { on, posted, windowPosted, read, send } = setup();
    await send({ type: "synap:hotkey", key: "k", mod: true });
    expect(on.hotkey).toHaveBeenCalledTimes(1);
    expect(on.hotkey).toHaveBeenCalledWith({ key: "k", mod: true });
    expect(posted).toEqual([]);
    expect(windowPosted).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("forwards no other key: it is not a key relay", async () => {
    const { on, send } = setup();
    await send({ type: "synap:hotkey", key: "p", mod: true });
    await send({ type: "synap:hotkey", key: "k", mod: false });
    await send({ type: "synap:hotkey", key: "k" });
    await send({ type: "synap:hotkey", key: "Enter", mod: true });
    expect(on.hotkey).not.toHaveBeenCalled();
  });

  it("ignores the chord from another window or a real origin", async () => {
    const { on, send } = setup();
    const msg = { type: "synap:hotkey", key: "k", mod: true };
    await send(msg, fakeFrame().frame);
    await send(msg, undefined, "https://evil.example");
    expect(on.hotkey).not.toHaveBeenCalled();
  });

  it("still opens the bar from a cell in review: the chord carries nothing out", async () => {
    const { on, send } = setup({
      review: { source: "outside", sample: SAMPLE },
    });
    await send({ type: "synap:hotkey", key: "k", mod: true });
    expect(on.hotkey).toHaveBeenCalledTimes(1);
  });
});
