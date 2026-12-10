/**
 * A corpus queued by a key runs under THAT key's grant (wave 1). The job used
 * to run with no grant at all, so the import fence (`fenceImportGraphOperations`
 * via `analyzeLarge`) never saw the key: a key limited to one space could queue
 * a corpus whose proposal the person's approval then applied anywhere.
 *
 * DB-free: the orchestrator is a stub that records the grant in force when its
 * `analyzeLarge` runs, and what it was asked to import.
 */
import { describe, it, expect, vi } from "vitest";
import type { KeyGrant } from "@synap/database";
import type { ImportCorpusPayload } from "@synap/jobs/workers/import-corpus-worker.js";

const h = vi.hoisted(() => ({
  seen: [] as Array<{ grant: unknown; items: unknown }>,
}));

vi.mock("../../import-orchestrator.js", async () => {
  const { getRequestGrant } = await import("@synap/database");
  return {
    ImportOrchestrator: class {
      async analyzeLarge(input: { items: unknown }) {
        h.seen.push({ grant: getRequestGrant(), items: input.items });
        return { proposalId: "p-1", sessionId: null };
      }
    },
  };
});

import { runImportCorpusJob } from "../import-corpus-job.js";

const SALES = "11111111-1111-4111-8111-111111111111";
const GRANT: KeyGrant = {
  scopes: [
    {
      permissions: ["entity.note.create"],
      workspaceIds: [SALES],
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: null,
};
const payload = (over: Partial<ImportCorpusPayload>): ImportCorpusPayload => ({
  userId: "user-1",
  workspaceId: SALES,
  source: "markdown",
  items: [{ path: "a.md", content: "one", workspaceId: SALES }],
  ...over,
});
const run = (p: ImportCorpusPayload) =>
  runImportCorpusJob(p, { jobId: "job-1" }, { notice: async () => {} });

describe("the import-corpus job", () => {
  it("runs the import under the grant of the key that queued it", async () => {
    h.seen.length = 0;
    await run(payload({ grant: GRANT }));
    expect(h.seen).toEqual([
      {
        grant: GRANT,
        items: [{ path: "a.md", content: "one", workspaceId: SALES }],
      },
    ]);
  });

  it("CONTROL: a person's corpus (no grant) runs with none", async () => {
    h.seen.length = 0;
    await run(payload({}));
    expect(h.seen[0]?.grant).toBeUndefined();
  });
});
