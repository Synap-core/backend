/**
 * The one page bridge host (`host.ts`): what a running HTML page can get from
 * its host, and every refusal, driven with a fake frame window. This is the
 * union of the two host suites it replaces (pod admin's
 * `html-bridge-host.test.ts` and the desktop's `bridge-host.test.ts`); each
 * host's own seam (its read door) stays tested in its own repo.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CELL_BRIDGE_MAX_ANSWER_CHARS,
  CELL_BRIDGE_MAX_IN_FLIGHT,
  CELL_BRIDGE_WRITE_REFUSED,
  CELL_FRAME_MAX_BYTES,
  GRAPH_SKELETON_ANSWER_MAX_CHARS,
  GRAPH_SKELETON_MAX_LINKS,
  GRAPH_SKELETON_MAX_NODES,
  GRAPH_SKELETON_TITLE_MAX,
  cellBridgeAnswer,
  cellBridgeAnswerCap,
  cellBridgeUnknownOp,
  createCellBridgeHost,
  graphSkeletonAnswer,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
  type CellBridgeTarget,
  type CellFrameReview,
} from "./index.js";

/** A fake frame window that records what the host posts to it. */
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

type Read = (
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>
) => Promise<unknown>;

function setup(
  read: Read = async () => ({ ok: true }),
  review?: CellFrameReview
) {
  const { frame, posted, windowPosted, hello } = fakeFrame();
  let current: CellBridgeTarget | null = frame;
  const readSpy = vi.fn(read);
  const host = createCellBridgeHost({
    frameWindow: () => current,
    read: readSpy,
    ...(review ? { review } : {}),
  });
  const send = (data: unknown, source: unknown = frame, origin = "null") =>
    host({ source, origin, data });
  // The document says hello first, handing over its reply port.
  void host(hello);
  return {
    frame,
    posted,
    windowPosted,
    read: readSpy,
    send,
    replaceFrame: (next: CellBridgeTarget | null) => {
      current = next;
    },
  };
}

const query = (operation: string, params: unknown = {}, id = "q1") => ({
  type: "synap:query",
  id,
  operation,
  params,
});

describe("the page bridge host — what it refuses", () => {
  it("refuses every write, and reads nothing for it", async () => {
    const { posted, read, send } = setup();
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "update_entity",
      payload: { id: "x", title: "pwned" },
    });
    await send({
      type: "synap:mutate",
      id: "m2",
      operation: "create_entity",
      payload: {},
    });
    expect(read).not.toHaveBeenCalled();
    expect(posted).toEqual(
      ["m1", "m2"].map((id) => ({
        message: {
          type: "synap:mutate:result",
          id,
          status: "denied",
          error: CELL_BRIDGE_WRITE_REFUSED,
        },
        target: "port",
      }))
    );
  });

  it("refuses an op outside the shared table", async () => {
    const { posted, read, send } = setup();
    await send(query("entities.create", { title: "x" }));
    await send(query("apiKeys.list", {}, "q2"));
    await send(query("secrets.dump", {}, "q3"));
    expect(read).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:query:result",
        id: "q1",
        error: '"entities.create" is not something a page can read.',
      },
      {
        type: "synap:query:result",
        id: "q2",
        error: '"apiKeys.list" is not something a page can read.',
      },
      {
        type: "synap:query:result",
        id: "q3",
        error: cellBridgeUnknownOp("secrets.dump"),
      },
    ]);
  });

  it("ignores a message whose source is not the frame", async () => {
    const { posted, read, send } = setup();
    const other = fakeFrame();
    await send(query("entities.list"), other.frame);
    await send(query("entities.list"), null);
    await send(query("entities.list"), { postMessage: () => {} });
    expect(read).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(other.posted).toEqual([]);
  });

  it("ignores the frame once it has a real origin (it navigated away)", async () => {
    const { posted, read, send, frame } = setup();
    await send(query("entities.list"), frame, "https://evil.example");
    await send(query("entities.list"), frame, "https://pod.example");
    expect(read).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it("ignores what is not a bridge message", async () => {
    const { posted, read, send } = setup();
    for (const data of [
      null,
      "hello",
      { type: "synap:ready" },
      { type: "synap:query" },
      { type: "not-ours", id: "x" },
      { type: "synap:query", id: "", operation: "entities.list" },
    ]) {
      await send(data);
    }
    expect(read).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it("with no frame running, nothing is answered", async () => {
    const { posted, read, send, replaceFrame, frame } = setup();
    replaceFrame(null);
    await send(query("entities.list"), frame);
    expect(read).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });
});

describe("the page bridge host — what it answers", () => {
  it("answers an allowed op with only that op's params, to the frame", async () => {
    const { posted, read, send } = setup(async () => ({
      items: [
        {
          id: "e1",
          title: "Ship it",
          updatedAt: new Date("2026-10-27T10:00:00Z"),
        },
      ],
    }));
    await send(
      query("entities.list", {
        profileSlug: "task",
        limit: 5,
        workspaceId: "another-space",
        projectId: "a-project",
        junk: { a: 1 },
      })
    );
    expect(read).toHaveBeenCalledTimes(1);
    // The page never chooses its lens: workspaceId and projectId are no op's
    // params; a param the op does not declare is dropped too.
    expect(read).toHaveBeenCalledWith(
      "entities.list",
      { profileSlug: "task", limit: 5 },
      { loadId: expect.any(String), depth: 1 }
    );
    expect(posted).toEqual([
      {
        message: {
          type: "synap:query:result",
          id: "q1",
          // Plain JSON data: the date crossed as a string.
          data: {
            items: [
              {
                id: "e1",
                title: "Ship it",
                updatedAt: "2026-10-27T10:00:00.000Z",
              },
            ],
          },
        },
        target: "port",
      },
    ]);
  });

  it("a failed read is an error the page can show — never an empty answer", async () => {
    const { posted, send } = setup(async () => {
      throw new Error("FORBIDDEN: not yours");
    });
    await send(query("entities.get", { id: "x" }));
    expect(posted[0]!.message).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: "FORBIDDEN: not yours",
    });
    expect(posted[0]!.message).not.toHaveProperty("data");
  });

  it("a failure that is not an Error, or has no words, still reaches the page as one", async () => {
    const { posted, send } = setup(async (op) => {
      if (op === "views.list") throw "not an Error";
      throw new Error("   ");
    });
    await send(query("views.list"));
    await send(query("entities.list", {}, "q2"));
    expect(posted.map((p) => p.message)).toEqual([
      { type: "synap:query:result", id: "q1", error: "The read failed." },
      { type: "synap:query:result", id: "q2", error: "The read failed." },
    ]);
  });

  it("an over-long failure is cut to 300 characters, and says it was cut", async () => {
    const { posted, send } = setup(async () => {
      throw new Error(`refused: ${"x".repeat(400)}`);
    });
    await send(query("profiles.list"));
    const error = String(posted[0]!.message.error);
    expect(error).toHaveLength(300);
    expect(error.startsWith("refused: xxx")).toBe(true);
    expect(error.endsWith("…")).toBe(true);
  });

  it("an answer too large to hand over is an error, never a cut list", async () => {
    const { posted, send } = setup(async () => ({
      text: "x".repeat(CELL_BRIDGE_MAX_ANSWER_CHARS),
    }));
    // `documents.get` carries a whole page, so it has a cap of its own.
    await send(query("entities.list", { profileSlug: "note" }));
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
      code: "ANSWER_TOO_LARGE",
    });
    expect(String(posted[0]!.message.error)).toContain("too large");
    expect(posted[0]!.message).not.toHaveProperty("data");
  });

  it("an answer for a frame that was reloaded meanwhile is dropped", async () => {
    let finish: (v: unknown) => void = () => {};
    const { posted, send, replaceFrame } = setup(
      () => new Promise((resolve) => (finish = resolve))
    );
    const pending = send(query("entities.list"));
    replaceFrame(fakeFrame().frame);
    finish({ items: [] });
    await pending;
    expect(posted).toEqual([]);
  });

  it("does not answer a frame that was replaced while the read ran", async () => {
    const first = fakeFrame();
    let current: CellBridgeTarget | null = first.frame;
    const host = createCellBridgeHost({
      frameWindow: () => current,
      read: async () => {
        current = fakeFrame().frame;
        return [];
      },
    });
    await host({
      source: first.frame,
      origin: "null",
      data: query("entities.list"),
    });
    expect(first.posted).toEqual([]);
  });

  it(`caps reads in flight at ${CELL_BRIDGE_MAX_IN_FLIGHT}`, async () => {
    const waiting: Array<(v: unknown) => void> = [];
    const { posted, read, send } = setup(
      () => new Promise((resolve) => waiting.push(resolve))
    );
    const sent = Array.from({ length: CELL_BRIDGE_MAX_IN_FLIGHT + 1 }, (_, i) =>
      send(query("views.list", {}, `q${i}`))
    );
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(CELL_BRIDGE_MAX_IN_FLIGHT);
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:query:result",
        id: `q${CELL_BRIDGE_MAX_IN_FLIGHT}`,
        error: "Too many reads at once. Wait for the others to finish.",
        code: "TOO_MANY_REQUESTS",
      },
    ]);
    waiting.forEach((resolve) => resolve([]));
    await Promise.all(sent);
    expect(posted).toHaveLength(CELL_BRIDGE_MAX_IN_FLIGHT + 1);
  });
});

/**
 * The page SDK asks an unanswered read again with the SAME message (`sdk.ts`:
 * `RETRY_AFTER_MS`, `__synapOnChannelReady`). The Work board page (document
 * 01593925, 3 Dec 2026) sent 3 reads and was told "Too many reads at once":
 * each copy of a slow read was read again and counted again.
 */
describe("the page bridge host — a read the page asks again", () => {
  function slowReads() {
    const waiting: Array<{
      resolve: (v: unknown) => void;
      reject: (e: unknown) => void;
    }> = [];
    const read: Read = () =>
      new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    return { waiting, read };
  }

  it("a copy sent while its read runs starts no second read; the page gets one answer", async () => {
    const slow = slowReads();
    const { posted, read, send } = setup(slow.read);
    const ask = query("views.list", { limit: 50 }, "synap-1-abc");
    const runs = [send(ask), send(ask), send(ask)];
    expect(read).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([]);
    slow.waiting[0]!.resolve([{ id: "v1" }]);
    await Promise.all(runs);
    expect(posted.map((p) => p.message)).toEqual([
      { type: "synap:query:result", id: "synap-1-abc", data: [{ id: "v1" }] },
    ]);
  });

  it(`a read asked 5 times counts once toward the ${CELL_BRIDGE_MAX_IN_FLIGHT} in flight`, async () => {
    const slow = slowReads();
    const { posted, read, send } = setup(slow.read);
    const ask = query("views.list", {}, "board");
    const runs = Array.from({ length: 5 }, () => send(ask));
    for (let i = 1; i < CELL_BRIDGE_MAX_IN_FLIGHT; i++)
      runs.push(send(query("views.list", {}, `other-${i}`)));
    expect(read).toHaveBeenCalledTimes(CELL_BRIDGE_MAX_IN_FLIGHT);
    expect(posted).toEqual([]);
    // The cap still holds for a read that is not a copy.
    runs.push(send(query("views.list", {}, "one-too-many")));
    expect(posted.map((p) => p.message)).toEqual([
      {
        type: "synap:query:result",
        id: "one-too-many",
        error: "Too many reads at once. Wait for the others to finish.",
        code: "TOO_MANY_REQUESTS",
      },
    ]);
    slow.waiting.forEach((w) => w.resolve([]));
    await Promise.all(runs);
    expect(posted.filter((p) => p.message.id === "board")).toHaveLength(1);
    expect(posted).toHaveLength(CELL_BRIDGE_MAX_IN_FLIGHT + 1);
  });

  it("a read is let go once answered and once failed: the same message asked later is read again", async () => {
    const slow = slowReads();
    const { posted, read, send } = setup(slow.read);
    const ask = query("views.list", {}, "q1");
    const first = send(ask);
    slow.waiting[0]!.resolve([]);
    await first;
    const second = send(ask);
    expect(read).toHaveBeenCalledTimes(2);
    slow.waiting[1]!.reject(new Error("The pod is down."));
    await second;
    const third = send(ask);
    expect(read).toHaveBeenCalledTimes(3);
    slow.waiting[2]!.resolve(["ok"]);
    await third;
    expect(posted.map((p) => p.message)).toEqual([
      { type: "synap:query:result", id: "q1", data: [] },
      { type: "synap:query:result", id: "q1", error: "The pod is down." },
      { type: "synap:query:result", id: "q1", data: ["ok"] },
    ]);
  });

  it("two different reads that share an id both run (a module frame's two SDKs number from 1 each)", async () => {
    const slow = slowReads();
    const { read, send } = setup(slow.read);
    const runs = [
      send(query("views.list", { limit: 5 }, "1")),
      send(query("views.list", { limit: 10 }, "1")),
      send(query("entities.list", {}, "1")),
    ];
    expect(read).toHaveBeenCalledTimes(3);
    slow.waiting.forEach((w) => w.resolve([]));
    await Promise.all(runs);
  });
});

describe("cellBridgeAnswer — what crosses into the page", () => {
  it("an answer is plain JSON; one too large to hand over is an error", () => {
    const at = new Date("2026-11-09T00:00:00.000Z");
    expect(cellBridgeAnswer("a", { at })).toEqual({
      type: "synap:query:result",
      id: "a",
      data: { at: at.toISOString() },
    });
    const big = cellBridgeAnswer("b", "x".repeat(1_000_001));
    expect(big).toMatchObject({ type: "synap:query:result", id: "b" });
    expect((big as { error?: string }).error).toMatch(/too large/);
    expect(big).not.toHaveProperty("data");
  });

  it("graph.skeleton has its own cap, sized to its ceilings; every other read keeps 1 M", () => {
    expect(cellBridgeAnswerCap()).toBe(CELL_BRIDGE_MAX_ANSWER_CHARS);
    expect(cellBridgeAnswerCap("entities.list")).toBe(
      CELL_BRIDGE_MAX_ANSWER_CHARS
    );
    expect(cellBridgeAnswerCap("graph.skeleton")).toBe(
      GRAPH_SKELETON_ANSWER_MAX_CHARS
    );
    const two = "w".repeat(2_000_000);
    expect(cellBridgeAnswer("s", two, "graph.skeleton")).toHaveProperty("data");
    expect(cellBridgeAnswer("t", two, "entities.list")).not.toHaveProperty(
      "data"
    );
    // A write's result (no op) keeps the 1 M cap.
    expect(cellBridgeAnswer("w", two)).not.toHaveProperty("data");
  });

  it("documents.get hands over the largest page, even one made of quotes and line breaks; past its cap the refusal is typed", () => {
    const page = '"\n'.repeat(CELL_FRAME_MAX_BYTES / 2);
    expect(
      cellBridgeAnswer(
        "p",
        { document: { id: "d", title: "Page" }, content: page },
        "documents.get"
      )
    ).toHaveProperty("data.content", page);
    expect(
      cellBridgeAnswer(
        "q",
        '"'.repeat(CELL_FRAME_MAX_BYTES * 2),
        "documents.get"
      )
    ).toMatchObject({ code: "ANSWER_TOO_LARGE" });
    // Any other read keeps its cap, and its refusal is typed too.
    expect(cellBridgeAnswer("r", page, "entities.list")).toMatchObject({
      code: "ANSWER_TOO_LARGE",
    });
  });

  it("a skeleton at its ceilings (things, titles, links) fits its cap", () => {
    const id = (i: number) =>
      `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
    const n = GRAPH_SKELETON_MAX_NODES;
    const body = graphSkeletonAnswer({
      entities: Array.from({ length: n }, (_, i) => ({
        id: id(i),
        type: `kind-${i % 400}`,
        title: "t".repeat(GRAPH_SKELETON_TITLE_MAX * 2),
      })),
      relations: Array.from({ length: GRAPH_SKELETON_MAX_LINKS }, (_, i) => ({
        sourceEntityId: id(n - 1 - (i % n)),
        targetEntityId: id((i * 7 + 1 + Math.floor(i / n)) % n),
        type: `rel-${i % 50}`,
      })),
      total: n,
    });
    const chars = JSON.stringify({ ...body, version: "x".repeat(22) }).length;
    expect(chars).toBeGreaterThan(CELL_BRIDGE_MAX_ANSWER_CHARS);
    expect(chars).toBeLessThan(GRAPH_SKELETON_ANSWER_MAX_CHARS);
  });

  it("no answer crosses as null; the cap counts the JSON text, quotes included", () => {
    expect(cellBridgeAnswer("u", undefined)).toEqual({
      type: "synap:query:result",
      id: "u",
      data: null,
    });
    // A string of exactly the cap is two characters over it once quoted.
    const atCap = cellBridgeAnswer(
      "z",
      "w".repeat(CELL_BRIDGE_MAX_ANSWER_CHARS)
    );
    expect(atCap).not.toHaveProperty("data");
    expect((atCap as { error?: string }).error).toMatch(/too large/);
    const under = cellBridgeAnswer(
      "v",
      "w".repeat(CELL_BRIDGE_MAX_ANSWER_CHARS - 2)
    );
    expect(under).toHaveProperty("data");
  });
});

describe("the page bridge host — a page in review (review-mode.ts)", () => {
  it("a candidate from outside the pod reads sample data only: the host's door is never called", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { posted, read, send } = setup(undefined, {
      source: "outside",
      sample,
    });
    await send(query("entities.list", { profileSlug: "task" }));
    expect(read).not.toHaveBeenCalled();
    expect(sample).toHaveBeenCalledWith("entities.list", {
      profileSlug: "task",
    });
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
      data: { items: ["sample"] },
    });
  });

  it("a candidate of this pod reads sample data by default: the host's door is never called", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { posted, read, send } = setup(undefined, { source: "pod", sample });
    await send(query("entities.list", { profileSlug: "task" }));
    expect(read).not.toHaveBeenCalled();
    expect(sample).toHaveBeenCalledTimes(1);
    expect(posted[0]!.message).toMatchObject({
      type: "synap:query:result",
      id: "q1",
      data: { items: ["sample"] },
    });
  });

  it("once the person chose Run with my data, a candidate of this pod reads through the host's door, and still writes nothing", async () => {
    const sample = vi.fn(async () => ({ items: ["sample"] }));
    const { posted, read, send } = setup(undefined, {
      source: "pod",
      sample,
      withMyData: true,
    });
    await send(query("entities.list", { profileSlug: "task" }));
    await send({
      type: "synap:mutate",
      id: "m1",
      operation: "create_entity",
      payload: { profileSlug: "task" },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(sample).not.toHaveBeenCalled();
    expect(posted.map((p) => p.message)).toEqual([
      { type: "synap:query:result", id: "q1", data: { ok: true } },
      {
        type: "synap:mutate:result",
        id: "m1",
        status: "denied",
        error: CELL_BRIDGE_WRITE_REFUSED,
      },
    ]);
  });
});
