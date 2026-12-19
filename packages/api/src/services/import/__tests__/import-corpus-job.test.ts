/**
 * The `import-corpus` job says in its run session when it starts, finishes and
 * fails. Before, a corpus run filed its proposal and the room stayed silent: a
 * run that failed left nothing in the session but the room it was minted with.
 *
 * DB-free: analyzeLarge and the room-notice door are the seams.
 */
import { describe, it, expect, vi } from "vitest";
import type { ImportCorpusPayload } from "@synap/jobs/workers/import-corpus-worker.js";

const h = vi.hoisted(() => ({ postSessionNotice: vi.fn(async () => true) }));
// The pod's one room-notice door, which the default notice goes through.
vi.mock("../../agent-dispatch/binding-call.js", () => ({
  postSessionNotice: h.postSessionNotice,
}));
// The run's progress and stage writes (their own suite:
// import-corpus-job.run-progress.test.ts): kept off the database here.
vi.mock("../../intake/record-session-run-manifest.js", () => ({
  recordSessionRunManifest: async () => ({ ok: true }),
}));
vi.mock("../run-stage.js", () => ({
  moveImportRunStage: async () => "moved",
}));

import { runImportCorpusJob } from "../import-corpus-job.js";

const SESSION = "00000000-0000-4000-8000-000000000001";
const JOB = "22222222-2222-4222-8222-222222222222";

function payload(over: Partial<ImportCorpusPayload> = {}): ImportCorpusPayload {
  return {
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
  };
}

describe("runImportCorpusJob — the run session hears about the run", () => {
  it("posts started, then finished with the file counts, keyed by the job", async () => {
    const notice = vi.fn(async () => {});
    const out = await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice,
        analyze: async () => ({
          proposalId: "prop-1",
          workspaceId: "ws",
          sessionId: SESSION,
          quality: {
            score: 41,
            counts: { filesProcessed: 1, filesFailed: 2 },
            findings: [
              { id: "x", severity: "info", message: "fine" },
              { id: "files-failed", severity: "warn", message: "2 failed" },
            ],
          },
        }),
      }
    );

    expect(notice.mock.calls).toEqual([
      [
        SESSION,
        "Import started: 3 files from obsidian.",
        `import-corpus:${JOB}:started`,
      ],
      [
        SESSION,
        "Import finished: 1 of 3 files structured; 2 files could not be structured. The result is waiting for your review.",
        `import-corpus:${JOB}:finished`,
      ],
    ]);
    // The job output is the same projection as before the move.
    expect(out).toEqual({
      proposalId: "prop-1",
      workspaceId: "ws",
      filesProcessed: 1,
      filesFailed: 2,
      qualityScore: 41,
      findings: [{ id: "files-failed", severity: "warn", message: "2 failed" }],
    });
  });

  it("a failed run says so in the room without the raw error, then still fails the job", async () => {
    const notice = vi.fn(async () => {});
    await expect(
      runImportCorpusJob(
        payload(),
        { jobId: JOB },
        {
          notice,
          analyze: async () => {
            throw new Error('relation "pgboss.job" password=hunter2 failed');
          },
        }
      )
    ).rejects.toThrow("hunter2");

    expect(notice).toHaveBeenLastCalledWith(
      SESSION,
      `Import did not finish (job ${JOB}); the reason is in the pod's log.`,
      `import-corpus:${JOB}:failed`
    );
    // Internal error text never reaches the room.
    for (const call of notice.mock.calls as unknown[][]) {
      expect(String(call[1])).not.toContain("hunter2");
    }
  });

  it("a re-run that lands on the earlier proposal says no second one was filed", async () => {
    const notice = vi.fn(async () => {});
    await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice,
        analyze: async () => ({
          proposalId: "prop-1",
          deduplicated: true,
          sessionId: SESSION,
        }),
      }
    );
    expect(notice).toHaveBeenLastCalledWith(
      SESSION,
      "Import finished: this same import was already proposed, so no second proposal was filed.",
      `import-corpus:${JOB}:finished`
    );
  });

  it("the job's output says the run was deduplicated, for the poller (finding 55b4b295)", async () => {
    const dedup = await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice: vi.fn(async () => {}),
        analyze: async () => ({
          proposalId: "prop-1",
          deduplicated: true,
          sessionId: SESSION,
        }),
      }
    );
    expect(dedup).toMatchObject({ proposalId: "prop-1", deduplicated: true });
    const filed = await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice: vi.fn(async () => {}),
        analyze: async () => ({ proposalId: "prop-2", sessionId: SESSION }),
      }
    );
    expect(filed).not.toHaveProperty("deduplicated");
  });

  it("a re-run deduplicated onto ANOTHER run's proposal closes, naming that run", async () => {
    const closeRun = vi.fn(async () => {});
    const markReplaced = vi.fn(async () => {});
    await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice: vi.fn(async () => {}),
        closeRun,
        markReplaced,
        proposalSession: async () => "earlier-run",
        analyze: async () => ({
          proposalId: "prop-1",
          deduplicated: true,
          sessionId: SESSION,
        }),
      }
    );
    expect(closeRun).toHaveBeenCalledWith(
      SESSION,
      expect.any(String),
      expect.stringContaining("already waits for review in run earlier-run")
    );
    // Where the work is, for the run's next move (finding 9ac8772b).
    expect(markReplaced).toHaveBeenCalledWith({
      sessionId: SESSION,
      userId: expect.any(String),
      replacedBy: { sessionId: "earlier-run", reason: "deduplicated" },
    });
  });

  it("a re-run that lands on its OWN run's proposal keeps that run open", async () => {
    const closeRun = vi.fn(async () => {});
    const markReplaced = vi.fn(async () => {});
    await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      {
        notice: vi.fn(async () => {}),
        closeRun,
        markReplaced,
        proposalSession: async () => SESSION,
        analyze: async () => ({
          proposalId: "prop-1",
          deduplicated: true,
          sessionId: SESSION,
        }),
      }
    );
    expect(closeRun).not.toHaveBeenCalled();
    expect(markReplaced).not.toHaveBeenCalled();
  });

  it("a job queued without a session posts its finish in the session analyzeLarge resolved", async () => {
    const notice = vi.fn(
      async (_sessionId: string | null, _content: string, _key: string) => {}
    );
    await runImportCorpusJob(
      payload({ sessionId: undefined }),
      { jobId: JOB },
      {
        notice,
        analyze: async () => ({ proposalId: "prop-1", sessionId: "minted" }),
      }
    );
    expect(notice.mock.calls[0]![0]).toBeNull();
    expect(notice.mock.calls[1]![0]).toBe("minted");
  });

  it("by default posts through the pod's room-notice door", async () => {
    h.postSessionNotice.mockClear();
    await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      { analyze: async () => ({ proposalId: "prop-1", sessionId: SESSION }) }
    );
    expect(h.postSessionNotice).toHaveBeenCalledWith(
      SESSION,
      "Import started: 3 files from obsidian.",
      `import-corpus:${JOB}:started`
    );
    expect(h.postSessionNotice).toHaveBeenCalledTimes(2);
  });

  it("a notice that cannot post never fails the import", async () => {
    h.postSessionNotice.mockRejectedValueOnce(new Error("db down"));
    const out = await runImportCorpusJob(
      payload(),
      { jobId: JOB },
      { analyze: async () => ({ proposalId: "prop-1", sessionId: SESSION }) }
    );
    expect(out.proposalId).toBe("prop-1");
  });
});
