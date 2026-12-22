/**
 * A running page's kept reads (`kept-page-reads.ts`): a revisit is answered
 * from the kept answer at once and refreshed behind it; what the refresh
 * learned (fresh, changed, failed, refused) is what the host acts on.
 */
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  KEPT_ANSWER_FRESH_MS,
  createKeptPageReads,
  isRefusedRead,
  sameAnswer,
} from "./kept-page-reads";
import { frameReadQueryKey, type FrameReadInput } from "./frame-read-cache";
import {
  mayStoreQuery,
  noteStoredAnswerSize,
} from "../../../../lib/query-persist";

const page = (id: string): FrameReadInput => ({
  surface: { kind: "document", id: "d671a4f6-177c-4b22-9d80-cd40f49df4c5" },
  op: "sessions.get",
  params: { id },
});

/** A pod whose answers the test controls, one pending promise per ask. */
function fakePod() {
  const asked: FrameReadInput[] = [];
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }> = [];
  const run = (input: FrameReadInput) => {
    asked.push(input);
    return new Promise<unknown>((resolve, reject) =>
      pending.push({ resolve, reject })
    );
  };
  return { asked, pending, run };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A client holding `answer` for `input`, read `age` ms ago. */
function holding(input: FrameReadInput, answer: unknown, age: number) {
  const client = new QueryClient();
  client.setQueryData(frameReadQueryKey(input), answer, {
    updatedAt: Date.now() - age,
  });
  return client;
}

const OLD = KEPT_ANSWER_FRESH_MS + 60_000;
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code } });

describe("a page's reads, kept between visits", () => {
  it("a first visit waits for the pod and keeps its answer", async () => {
    const client = new QueryClient();
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    const answer = kept.read(page("a"), pod.run);
    expect(pod.asked).toHaveLength(1);
    pod.pending[0]!.resolve({ id: "a", title: "One" });
    await expect(answer).resolves.toEqual({ id: "a", title: "One" });
    expect(client.getQueryData(frameReadQueryKey(page("a")))).toEqual({
      id: "a",
      title: "One",
    });
    expect(kept.state()).toEqual({ state: "fresh" });
  });

  it("a revisit is answered from the kept answer at once, while the pod is asked again", async () => {
    const client = holding(page("a"), { id: "a", title: "Old" }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    let answered: unknown = "nothing yet";
    void kept.read(page("a"), pod.run).then((v) => (answered = v));
    await tick();
    // Answered while the pod has not: the kept answer.
    expect(answered).toEqual({ id: "a", title: "Old" });
    expect(pod.asked).toHaveLength(1);
    expect(kept.state().state).toBe("refreshing");
  });

  it("the load-time fields are not part of what is kept", async () => {
    const client = holding(page("a"), { id: "a" }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    const withLoad = {
      ...page("a"),
      loadId: "load-2",
      depth: 0,
    } as unknown as FrameReadInput;
    await expect(kept.read(withLoad, pod.run)).resolves.toEqual({ id: "a" });
  });

  it("an answer read under 30 s ago is handed out with no refresh (a run again settles)", async () => {
    const client = holding(page("a"), { id: "a" }, 1_000);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await expect(kept.read(page("a"), pod.run)).resolves.toEqual({ id: "a" });
    expect(pod.asked).toHaveLength(0);
    expect(kept.state()).toEqual({ state: "fresh" });
  });

  it("a refresh that matches says fresh; one that differs says changed, with the new answer kept", async () => {
    const client = new QueryClient();
    client.setQueryData(
      frameReadQueryKey(page("a")),
      { n: 1 },
      {
        updatedAt: Date.now() - OLD,
      }
    );
    client.setQueryData(
      frameReadQueryKey(page("b")),
      { n: 2 },
      {
        updatedAt: Date.now() - OLD,
      }
    );
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    const changes: string[] = [];
    kept.subscribe(() => changes.push(kept.state().state));
    await kept.read(page("a"), pod.run);
    await kept.read(page("b"), pod.run);
    // Both refreshes run together, not one after the other.
    expect(pod.asked.map((i) => i.params.id)).toEqual(["a", "b"]);
    pod.pending[0]!.resolve({ n: 1 });
    await tick();
    expect(kept.state().state).toBe("refreshing");
    pod.pending[1]!.resolve({ n: 3 });
    await tick();
    expect(kept.state().state).toBe("changed");
    expect(changes.at(-1)).toBe("changed");
    expect(client.getQueryData(frameReadQueryKey(page("b")))).toEqual({ n: 3 });
  });

  it("all refreshes matching is fresh", async () => {
    const client = holding(page("a"), { n: 1 }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await kept.read(page("a"), pod.run);
    pod.pending[0]!.resolve({ n: 1 });
    await tick();
    expect(kept.state()).toEqual({ state: "fresh" });
  });

  it("a failed refresh keeps the drawn answer and says failed, from when it was read", async () => {
    const at = Date.now() - OLD;
    const client = new QueryClient();
    client.setQueryData(
      frameReadQueryKey(page("a")),
      { n: 1 },
      { updatedAt: at }
    );
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await kept.read(page("a"), pod.run);
    pod.pending[0]!.reject(new Error("fetch failed"));
    await tick();
    expect(kept.state()).toEqual({ state: "failed", since: at });
    expect(client.getQueryState(frameReadQueryKey(page("a")))?.data).toEqual({
      n: 1,
    });
  });

  it("a refresh the pod refuses drops the kept answer and says refused", async () => {
    const client = holding(page("a"), { secret: true }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await kept.read(page("a"), pod.run);
    pod.pending[0]!.reject(refusal("FORBIDDEN"));
    await tick();
    expect(kept.state()).toEqual({ state: "refused" });
    expect(client.getQueryState(frameReadQueryKey(page("a")))).toBeUndefined();
  });

  it("a run again after a slow refresh hands out what that refresh fetched, however long ago (it settles)", async () => {
    const client = new QueryClient();
    // Fetched 40 s ago by the previous load's refresh, which started 50 s ago.
    client.setQueryData(
      frameReadQueryKey(page("a")),
      { n: 2 },
      {
        updatedAt: Date.now() - 40_000,
      }
    );
    const pod = fakePod();
    const kept = createKeptPageReads(client, {
      freshSince: Date.now() - 50_000,
    });
    await expect(kept.read(page("a"), pod.run)).resolves.toEqual({ n: 2 });
    expect(pod.asked).toHaveLength(0);
    expect(kept.state()).toEqual({ state: "fresh" });
  });

  it("an answer from before the previous load is still refreshed in the run again (a Retry asks the failed ones)", async () => {
    const client = holding(page("a"), { n: 1 }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client, {
      freshSince: Date.now() - 5_000,
    });
    await kept.read(page("a"), pod.run);
    expect(pod.asked).toHaveLength(1);
  });

  it("a refusal is said at once, without waiting for the slowest refresh", async () => {
    const client = new QueryClient();
    for (const id of ["a", "b"]) {
      client.setQueryData(
        frameReadQueryKey(page(id)),
        { id },
        {
          updatedAt: Date.now() - OLD,
        }
      );
    }
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await kept.read(page("a"), pod.run);
    await kept.read(page("b"), pod.run);
    pod.pending[0]!.reject(refusal("NOT_FOUND"));
    await tick();
    // b's refresh still hangs.
    expect(kept.state()).toEqual({ state: "refused" });
  });

  it("a read asked twice in one load is refreshed once", async () => {
    const client = holding(page("a"), { n: 1 }, OLD);
    const pod = fakePod();
    const kept = createKeptPageReads(client);
    await kept.read(page("a"), pod.run);
    await kept.read(page("a"), pod.run);
    expect(pod.asked).toHaveLength(1);
  });
});

describe("what the kept reads compare and treat as a refusal", () => {
  it("compares by value, Dates included", () => {
    expect(
      sameAnswer({ at: new Date(5), a: [1] }, { at: new Date(5), a: [1] })
    ).toBe(true);
    expect(sameAnswer({ at: new Date(5) }, { at: new Date(6) })).toBe(false);
  });

  it("400, 403 and 404 are the pod saying no; anything else is a failure to answer", () => {
    expect(isRefusedRead(refusal("FORBIDDEN"))).toBe(true);
    expect(isRefusedRead(refusal("NOT_FOUND"))).toBe(true);
    expect(isRefusedRead(refusal("BAD_REQUEST"))).toBe(true);
    expect(isRefusedRead(refusal("INTERNAL_SERVER_ERROR"))).toBe(false);
    expect(isRefusedRead(new Error("fetch failed"))).toBe(false);
  });
});

describe("which kept answers reach this browser's disk", () => {
  const key = frameReadQueryKey(page("a"));
  const query = (status: string, data: unknown, queryHash = "h-small") => ({
    queryKey: key as readonly unknown[],
    queryHash,
    state: { status, data },
  });

  it("a frame read whose refresh failed still holds an answer: kept on disk", () => {
    expect(mayStoreQuery(query("success", { n: 1 }))).toBe(true);
    expect(mayStoreQuery(query("error", { n: 1 }))).toBe(true);
    expect(mayStoreQuery(query("error", undefined))).toBe(false);
  });

  it("another query that failed is not kept, as before", () => {
    expect(
      mayStoreQuery({
        queryKey: [["documents", "get"], { input: { id: "x" }, type: "query" }],
        queryHash: "h-doc",
        state: { status: "error", data: { id: "x" } },
      })
    ).toBe(false);
  });

  it("a frame op that names a secret word stays off disk; work sessions do not", () => {
    const op = (name: string) => ({
      queryKey: frameReadQueryKey({
        ...page("a"),
        op: name as FrameReadInput["op"],
      }) as readonly unknown[],
      queryHash: `h-${name}`,
      state: { status: "success", data: { n: 1 } },
    });
    expect(mayStoreQuery(op("connections.list"))).toBe(false);
    expect(mayStoreQuery(op("sessions.get"))).toBe(true);
    expect(mayStoreQuery(op("entities.list"))).toBe(true);
  });

  it("an answer too big for the stored cache stays in memory, until a small one replaces it", () => {
    noteStoredAnswerSize("h-big", { blob: "x".repeat(300_000) });
    expect(mayStoreQuery(query("success", { n: 1 }, "h-big"))).toBe(false);
    noteStoredAnswerSize("h-big", { blob: "x" });
    expect(mayStoreQuery(query("success", { n: 1 }, "h-big"))).toBe(true);
  });
});
