/**
 * The failed-read detector on REAL tRPC answers: a router served through the
 * installed `@trpc/server` fetch adapter with the pod's transformer
 * (superjson, `packages/api/src/init-trpc.ts`), never a hand-written body.
 * Each test has a negative control (negctl/page-timing-*-2 branches).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  judgeRun,
  readErrors,
  settleReads,
  watchReads,
  type ReadState,
} from "./read-errors.mjs";

// The repo root installs neither package: resolve the pod API's own copies.
const HERE = dirname(fileURLToPath(import.meta.url));
const api = createRequire(join(HERE, "../../packages/api/package.json"));

/** The body of `GET /trpc/<calls>`, streamed as `httpBatchStreamLink` asks. */
let answer: (
  calls: string,
  how?: "stream" | "batch" | "single"
) => Promise<{ status: number; body: string }>;

beforeAll(async () => {
  const { initTRPC } = api("@trpc/server");
  const { fetchRequestHandler } = api("@trpc/server/adapters/fetch");
  const { default: superjson } = await import(api.resolve("superjson"));
  const t = initTRPC.create({ transformer: superjson });
  const late = () =>
    new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 5));
  const router = t.router({
    ok: t.procedure.query(() => ({ at: new Date(0) })),
    bad: t.procedure.query(() => {
      throw new Error("boom");
    }),
    // A read that worked and whose DATA talks about an error.
    wordy: t.procedure.query(() => ({
      error: { message: "a stored fault" },
      items: [{ error: { json: { message: "x" } } }],
    })),
    latePart: t.procedure.query(() => ({ part: late() })),
    lateRow: t.procedure.query(async function* () {
      yield 1;
      await late();
    }),
  });
  answer = async (calls, how = "stream") => {
    const res: Response = await fetchRequestHandler({
      endpoint: "/trpc",
      router,
      req: new Request(
        `http://pod.test/trpc/${calls}${how === "single" ? "" : "?batch=1&input=%7B%7D"}`,
        how === "stream"
          ? { headers: { "trpc-accept": "application/jsonl" } }
          : {}
      ),
    });
    return { status: res.status, body: await res.text() };
  };
});

describe("failed pod reads", () => {
  it("finds the failed call of a streamed batch that answered 200", async () => {
    const { status, body } = await answer("ok,bad,ok");
    expect(status).toBe(200);
    expect(body.trim().split("\n").length).toBeGreaterThan(1);
    expect(readErrors(body)).toEqual([{ call: 1, message: "boom" }]);
  });

  it("finds a call that fails after its answer began", async () => {
    const { body } = await answer("ok,latePart,lateRow");
    const errors = readErrors(body).sort((a, b) => a.call! - b.call!);
    expect(errors).toEqual([
      { call: 1, message: "late" },
      { call: 2, message: "late" },
    ]);
  });

  it("does not take data that holds an `error` key for a failure", async () => {
    expect(readErrors((await answer("ok,wordy")).body)).toEqual([]);
  });

  it("reads plain answers too: a batch and a single call", async () => {
    const batch = await answer("ok,bad", "batch");
    expect(readErrors(batch.body)).toEqual([{ call: 1, message: "boom" }]);
    const single = await answer("bad", "single");
    expect(readErrors(single.body)).toEqual([{ call: 0, message: "boom" }]);
    expect(readErrors((await answer("ok", "single")).body)).toEqual([]);
  });

  it("a stream cut before its last line is a failed read", async () => {
    const { body } = await answer("ok");
    expect(readErrors(body)).toEqual([]);
    const cut = body.trim().split("\n").slice(0, -1).join("\n");
    expect(readErrors(cut)).toEqual([{ call: 0, message: "answer cut short" }]);
  });

  it("an empty or unreadable body is never a clean read", () => {
    expect(readErrors("")).toEqual([{ call: null, message: "empty body" }]);
    expect(readErrors("<html>busy</html>")).toEqual([
      { call: null, message: "unreadable body" },
    ]);
  });

  it("every /trpc/ answer of the page is read, not only frame reads", async () => {
    const listeners: Record<string, (arg: unknown) => void> = {};
    const page = {
      on: (event: string, fn: (arg: never) => void) => {
        listeners[event] = fn as (arg: unknown) => void;
      },
    };
    const state: ReadState = { failedReads: [], open: new Set() };
    watchReads(page, state);
    const request = {
      url: () =>
        "https://pod.test/trpc/projects.adminList,signals.list?batch=1",
    };
    listeners.request!(request);
    listeners.response!({
      url: request.url,
      request: () => request,
      status: () => 200,
      text: async () => "<html>busy</html>",
    });
    expect(await settleReads(state, 1000)).toEqual([]);
    expect(state.failedReads).toEqual([
      "/trpc/projects.adminList,signals.list: unreadable body",
    ]);
    // Asked, no answer yet: still in flight, and said so.
    listeners.request!({ url: () => "https://pod.test/trpc/views.execute" });
    expect(await settleReads(state, 50)).toEqual(["/trpc/views.execute"]);
  });

  it("a dropped connection is a failed read, our own abort is not", () => {
    const listeners: Record<string, (arg: unknown) => void> = {};
    const page = {
      on: (event: string, fn: unknown) => {
        listeners[event] = fn as (arg: unknown) => void;
      },
    };
    const state: ReadState = { failedReads: [], open: new Set() };
    watchReads(page, state);
    for (const errorText of ["net::ERR_ABORTED", "net::ERR_CONNECTION_ABORTED"])
      listeners.requestfailed!({
        url: () => `https://pod.test/trpc/${errorText.slice(5)}`,
        failure: () => ({ errorText }),
      });
    expect(state.failedReads).toEqual(["failed /trpc/ERR_CONNECTION_ABORTED"]);
  });

  it("a run with an unfinished read is an error, never ok", () => {
    const clean = { violations: [], failedReads: [], unread: [] };
    const ok = { status: "ok" as const, ms: 900 };
    expect(judgeRun(ok, clean)).toEqual({ ...ok, unreadBodies: 0 });
    const unread = ["/trpc/views.execute"];
    expect(judgeRun(ok, { ...clean, unread })).toEqual({
      status: "error",
      error: "unread /trpc/views.execute",
      unreadBodies: 1,
    });
  });
});
