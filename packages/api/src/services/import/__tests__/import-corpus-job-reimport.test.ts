/**
 * A corpus re-run with nothing to file: the job says so in one line, closes
 * its run (minted at enqueue) instead of leaving it hanging, and its output
 * carries the re-run summary so a poller sees what changed and was not
 * applied. DB-free: analyze, the notice and the close are the seams.
 */
import { describe, it, expect, vi } from "vitest";
import type { ImportCorpusPayload } from "@synap/jobs/workers/import-corpus-worker.js";
import { runImportCorpusJob } from "../import-corpus-job.js";
import type { ReimportSummary } from "../../../import/import-stable-identity.js";

const SESSION = "00000000-0000-4000-8000-000000000001";
const JOB = "22222222-2222-4222-8222-222222222222";

const payload: ImportCorpusPayload = {
  userId: "user-1",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  source: "markdown",
  items: [
    { path: "a.md", content: "one" },
    { path: "b.md", content: "two" },
    { path: "c.md", content: "three" },
  ],
  sessionId: SESSION,
  sourceRootId: "vault-a",
};

const reimport: ReimportSummary = {
  provider: "import:user-1:vault-a",
  files: 3,
  new: 0,
  unchanged: 2,
  changed: 1,
  updated: 0,
  conflicts: 1,
  moved: 0,
  deletedInPod: 0,
  missing: 0,
  noLongerDrawn: 0,
  rows: {
    changed: [],
    moved: [],
    deletedInPod: [],
    missing: [],
    noLongerDrawn: [],
  },
};

describe("runImportCorpusJob — a re-run with nothing to file", () => {
  it("says so, closes the run, and carries the summary in its output", async () => {
    const notice = vi.fn(
      async (_sessionId: string | null, _content: string, _key: string) => {}
    );
    const closeRun = vi.fn(
      async (_sessionId: string, _userId: string, _summary: string) => {}
    );
    const runs: Array<{ result?: Record<string, unknown> }> = [];
    const out = await runImportCorpusJob(
      payload,
      { jobId: JOB },
      {
        notice,
        closeRun,
        recordRun: async (
          _sessionId: string | null,
          _userId: string,
          patch: { result?: Record<string, unknown> }
        ) => {
          runs.push(patch);
        },
        moveStage: async () => {},
        analyze: async () => ({
          proposalId: null,
          workspaceId: null,
          sessionId: SESSION,
          reimport,
        }),
      }
    );
    const finished = notice.mock.calls.find(([, , key]) =>
      key.endsWith(":finished")
    );
    expect(finished?.[1]).toBe(
      "Import finished: nothing changed since the last import that can be applied (3 files read: 1 field changed in the pod too (kept), 1 changed file not applied, 2 unchanged)."
    );
    expect(closeRun.mock.calls).toEqual([[SESSION, "user-1", finished?.[1]]]);
    expect(out.proposalId).toBeNull();
    expect(out.reimport).toMatchObject({ unchanged: 2, conflicts: 1 });
    // The run page reads it on the run's result.
    expect(runs.at(-1)?.result?.reimport).toMatchObject({ unchanged: 2 });
  });

  it("never closes a run that filed a proposal", async () => {
    const closeRun = vi.fn(
      async (_sessionId: string, _userId: string, _summary: string) => {}
    );
    await runImportCorpusJob(
      payload,
      { jobId: JOB },
      {
        notice: async () => {},
        closeRun,
        recordRun: async () => {},
        moveStage: async () => {},
        analyze: async () => ({
          proposalId: "prop-1",
          sessionId: SESSION,
          reimport: { ...reimport, updated: 1, changed: 1 },
        }),
      }
    );
    expect(closeRun).not.toHaveBeenCalled();
  });
});
