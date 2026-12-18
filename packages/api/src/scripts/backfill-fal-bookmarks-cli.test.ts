/**
 * The fal bookmark backfill CLI starts the job queue before an apply writes
 * (finding 838195e4): on the founder's first real run every file it created
 * logged "[entities.create] Failed to queue embedding job", pg-boss throwing
 * "Cannot destructure property 'rows'" from `Manager.createJob`, because
 * nothing had called `startBoss()`.
 *
 * The CLI module is evaluated for real (argument parsing, start/stop, exit
 * code); `@synap/events` and the backfill service are stand-ins. The stand-in
 * queue fails a send exactly as pg-boss does before `start()`, and the last
 * test pins that failure on the REAL pg-boss of `@synap/events` (no database
 * needed: a never-started pg-boss fails before it opens a connection).
 *
 * WHAT IT CANNOT SEE: a real start against a database, and the real files'
 * jobs being queued (the service is a stand-in that sends one job per apply).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const WS = "3f0c2b9e-8f1a-4c7d-9b2e-5a6d7e8f9a0b";

const h = vi.hoisted(() => {
  const state = {
    log: [] as string[],
    started: false,
    stopped: undefined as undefined | "store_unavailable",
    failWith: null as null | Error,
  };
  return {
    ...state,
    // pg-boss 10 Manager.createJob before start(): db.executeSql returns
    // undefined and `const { rows } = ...` throws this. Kept out of the
    // `vi.mock` factory below: a quote inside a string in a factory makes the
    // total-mock scanner lose the keys after it (a false gap, still red).
    send: async (): Promise<string> => {
      if (!h.started) {
        throw new TypeError(
          "Cannot destructure property 'rows' of '(intermediate value)' as it is undefined."
        );
      }
      return "job-id";
    },
  };
});

// `dotenv` is a dependency of the api deploy (apps/api), not of packages/api.
vi.mock("dotenv/config", () => ({}));

vi.mock("@synap/events", () => ({
  startBoss: async () => {
    h.started = true;
    h.log.push("startBoss");
  },
  stopBoss: async () => {
    h.started = false;
    h.log.push("stopBoss");
  },
  getBoss: () => ({ send: h.send }),
}));

vi.mock("../services/media-copy/backfill-fal-bookmark-media.js", () => ({
  FAL_BOOKMARK_BACKFILL_RUN_CEILING: 2000,
  backfillFalBookmarkMedia: async (input: {
    workspaceId: string;
    apply: boolean;
  }) => {
    h.log.push(`backfill:${input.apply ? "apply" : "dry-run"}`);
    if (h.failWith) throw h.failWith;
    if (input.apply) {
      // What a created file does (entities.create): queue its embedding,
      // logging a failure instead of throwing.
      const { getBoss } = await import("@synap/events");
      try {
        await getBoss().send("entity-embedding", { entityId: "e1" });
        h.log.push("send:ok");
      } catch (err) {
        h.log.push(`send:failed ${(err as Error).message}`);
      }
    }
    return {
      mode: input.apply ? "apply" : "dry-run",
      workspaceId: input.workspaceId,
      inSpace: { total: 1, byState: {} },
      elsewhere: 0,
      scanned: 1,
      notReached: 0,
      withPost: 0,
      outcomes: {},
      ...(h.stopped ? { stopped: h.stopped } : {}),
    };
  },
}));

const argv0 = process.argv;

/** Evaluate the CLI with these arguments; resolves with its exit code. */
async function runCli(args: string[]): Promise<number> {
  vi.resetModules();
  process.argv = ["node", "backfill-fal-bookmarks.js", ...args];
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((r) => (resolveExit = r));
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    resolveExit(code ?? 0);
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await import("./backfill-fal-bookmarks-cli.js");
  return exited;
}

beforeEach(() => {
  h.log = [];
  h.started = false;
  h.stopped = undefined;
  h.failWith = null;
});
afterEach(() => {
  process.argv = argv0;
  vi.restoreAllMocks();
});

describe("backfill-fal-bookmarks CLI: the job queue", () => {
  it("an apply starts the queue before it writes, so the file's job is queued, and stops it after", async () => {
    const code = await runCli(["--workspace", WS, "--apply"]);
    expect(h.log).toEqual([
      "startBoss",
      "backfill:apply",
      "send:ok",
      "stopBoss",
    ]);
    expect(code).toBe(0);
  });

  it("a dry run writes nothing and starts no queue", async () => {
    const code = await runCli(["--workspace", WS]);
    expect(h.log).toEqual(["backfill:dry-run"]);
    expect(code).toBe(0);
  });

  it("a failed apply still stops the queue and exits 1", async () => {
    h.failWith = new Error("boom");
    const code = await runCli(["--workspace", WS, "--apply"]);
    expect(h.log).toEqual(["startBoss", "backfill:apply", "stopBoss"]);
    expect(code).toBe(1);
  });

  it("a run that stopped early exits non-zero (3) and stops the queue", async () => {
    h.stopped = "store_unavailable";
    const code = await runCli(["--workspace", WS, "--apply"]);
    expect(h.log.at(-1)).toBe("stopBoss");
    expect(code).toBe(3);
  });

  it("no arguments: usage and exit 2 before any queue or database work", async () => {
    const code = await runCli([]);
    expect(code).toBe(2);
    expect(h.log).toEqual([]);
  });
});

describe("the real pg-boss before start() (what the pod hit)", () => {
  it("a send on a never-started pg-boss fails with 'Cannot destructure property rows'", async () => {
    const actual =
      await vi.importActual<typeof import("@synap/events")>("@synap/events");
    try {
      await expect(
        actual.getBoss().send("entity-embedding", { entityId: "e1" })
      ).rejects.toThrow(/Cannot destructure property 'rows'/);
    } finally {
      await actual.stopBoss();
    }
  });
});
