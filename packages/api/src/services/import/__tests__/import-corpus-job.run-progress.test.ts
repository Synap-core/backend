/**
 * The corpus job's run is READABLE ON ITS SESSION (intake waves 3+6): where it
 * stands (`metadata.run.progress`: running → finished / failed, files of the
 * total, the chunk), what it produced (`metadata.run.result`, the same
 * projection pg-boss keeps as the job output) and its Import playbook stage
 * (`structure` when it starts).
 *
 * DB-free: the analyze, the manifest write and the stage move are the job's
 * own seams (`ImportCorpusJobDeps`); the manifest's merge is pinned in
 * `run-manifest-progress.test.ts`.
 */
import { describe, it, expect, vi } from "vitest";
import type { ImportCorpusPayload } from "@synap/jobs/workers/import-corpus-worker.js";
import {
  runImportCorpusJob,
  type ImportCorpusJobDeps,
} from "../import-corpus-job.js";

const SESSION = "00000000-0000-4000-8000-000000000001";
const JOB = "22222222-2222-4222-8222-222222222222";

const payload = (
  over: Partial<ImportCorpusPayload> = {}
): ImportCorpusPayload => ({
  userId: "user-1",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  source: "obsidian",
  items: [
    { path: "a.md", content: "one" },
    { path: "b.md", content: "two" },
    { path: "c.md", content: "three" },
  ],
  sessionId: SESSION,
  ...over,
});

function seams(analyze: NonNullable<ImportCorpusJobDeps["analyze"]>) {
  const writes: Array<{
    sessionId: string | null;
    patch: Record<string, any>;
  }> = [];
  const moves: Array<{ sessionId: string | null; toStage: string }> = [];
  const deps: ImportCorpusJobDeps = {
    notice: async () => {},
    analyze,
    recordRun: async (sessionId, _userId, patch) => {
      writes.push({ sessionId, patch: patch as Record<string, any> });
    },
    moveStage: async (sessionId, _userId, toStage) => {
      moves.push({ sessionId, toStage });
    },
  };
  return { deps, writes, moves };
}

describe("runImportCorpusJob — the run session carries its progress and result", () => {
  it("running at start, each chunk, then finished with the result the poll returns", async () => {
    const { deps, writes, moves } = seams(async (_p, hooks) => {
      await hooks?.onChunk?.({
        chunk: 1,
        chunks: 2,
        itemsProcessed: 2,
        itemsFailed: 0,
      });
      await hooks?.onChunk?.({
        chunk: 2,
        chunks: 2,
        itemsProcessed: 2,
        itemsFailed: 1,
      });
      return {
        proposalId: "prop-1",
        workspaceId: "ws",
        sessionId: SESSION,
        quality: { score: 70, counts: { filesProcessed: 2, filesFailed: 1 } },
      };
    });

    const out = await runImportCorpusJob(payload(), { jobId: JOB }, deps);

    expect(moves).toEqual([{ sessionId: SESSION, toStage: "structure" }]);
    expect(writes.map((w) => w.patch.progress?.state)).toEqual([
      "running",
      "running",
      "running",
      "finished",
    ]);
    expect(writes.every((w) => w.sessionId === SESSION)).toBe(true);
    expect(writes[0]!.patch.progress).toMatchObject({
      jobId: JOB,
      filesTotal: 3,
      filesProcessed: null,
    });
    expect(writes[2]!.patch.progress).toMatchObject({
      filesProcessed: 2,
      filesFailed: 1,
      chunk: 2,
      chunks: 2,
    });
    const last = writes[3]!.patch;
    expect(last.progress).toMatchObject({
      state: "finished",
      filesTotal: 3,
      filesProcessed: 2,
      filesFailed: 1,
    });
    // The SAME projection as the job output (the poll's answer), on the session.
    expect(last.result).toEqual(out);
    expect(last.result).toMatchObject({
      proposalId: "prop-1",
      filesProcessed: 2,
      filesFailed: 1,
    });
  });

  it("a failed run is recorded failed, and the error still fails the job", async () => {
    const { deps, writes } = seams(async () => {
      throw new Error("IS timeout");
    });
    await expect(
      runImportCorpusJob(payload(), { jobId: JOB }, deps)
    ).rejects.toThrow("IS timeout");
    expect(writes.map((w) => w.patch.progress?.state)).toEqual([
      "running",
      "failed",
    ]);
    expect(writes[1]!.patch.result).toBeUndefined();
  });

  it("a placement refusal is said in the room and on the progress; an internal error is not", async () => {
    const { TRPCError } = await import("@trpc/server");
    const notices: string[] = [];
    const { deps, writes } = seams(async () => {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "2 items need a home: Clients/contacts.csv.",
      });
    });
    deps.notice = async (_s, content) => {
      notices.push(content);
    };
    await expect(
      runImportCorpusJob(payload(), { jobId: JOB }, deps)
    ).rejects.toThrow("need a home");
    expect(writes[1]!.patch.progress).toMatchObject({
      state: "failed",
      reason: "2 items need a home: Clients/contacts.csv.",
    });
    expect(notices.at(-1)).toContain(
      "Import refused (job 22222222-2222-4222-8222-222222222222): 2 items need a home"
    );

    // CONTROL: an internal error's text stays in the log.
    const internal = seams(async () => {
      throw new Error('relation "x" does not exist');
    });
    const said: string[] = [];
    internal.deps.notice = async (_s, content) => {
      said.push(content);
    };
    await expect(
      runImportCorpusJob(payload(), { jobId: JOB }, internal.deps)
    ).rejects.toThrow();
    expect(internal.writes[1]!.patch.progress.reason).toBeUndefined();
    expect(said.at(-1)).toContain("the reason is in the pod's log");
  });

  it("a refused job is recorded failed before anything runs", async () => {
    const analyze = vi.fn();
    const { deps, writes, moves } = seams(analyze);
    await expect(
      runImportCorpusJob(
        payload({ agentUserId: "agent-1" }),
        { jobId: JOB },
        deps
      )
    ).rejects.toThrow(/refused/);
    expect(analyze).not.toHaveBeenCalled();
    expect(moves).toEqual([]);
    expect(writes.map((w) => w.patch.progress?.state)).toEqual(["failed"]);
  });

  it("a job queued without a session records its result in the session the analyze resolved", async () => {
    const { deps, writes } = seams(async () => ({
      proposalId: "prop-2",
      sessionId: "resolved-session",
    }));
    await runImportCorpusJob(
      payload({ sessionId: null }),
      { jobId: JOB },
      deps
    );
    // Nothing known before the analyze: the writes before name no session.
    expect(writes[0]!.sessionId).toBeNull();
    expect(writes[writes.length - 1]).toMatchObject({
      sessionId: "resolved-session",
      patch: { result: { proposalId: "prop-2" } },
    });
  });
});
