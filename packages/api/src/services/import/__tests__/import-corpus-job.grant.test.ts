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
// Team roles (0595) are not under test here (their fixture has no seats):
// a run for a person enters the key's grant only. Pinned elsewhere:
// person-grant-reads.pglite.test.ts, person-grant-read-coverage tripwire.
vi.mock("../../../access/person-grant.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { runWithGrant } = await import("@synap/database");
  return {
    ...actual,
    runForPerson: (_person: unknown, grant: unknown, fn: () => unknown) =>
      runWithGrant(grant as never, fn),
  };
});
import type { KeyGrant } from "@synap/database";
import type { ImportCorpusPayload } from "@synap/jobs/workers/import-corpus-worker.js";

const h = vi.hoisted(() => ({
  seen: [] as Array<{ grant: unknown; items: unknown }>,
}));

// The vault import's pod reads (projects, held view keys): none here.
vi.mock("../vault-structure-context.js", () => ({
  readProjectsForModel: async () => [],
  readVaultStructureContext: async () => ({
    existingProjects: [],
    heldViewKeys: new Set<string>(),
    withheld: { projects: null, views: null },
  }),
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
const run = (
  p: ImportCorpusPayload,
  keyActive: (id: string) => Promise<boolean> = async () => true
) =>
  runImportCorpusJob(
    p,
    { jobId: "job-1" },
    { notice: async () => {}, keyActive }
  );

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

describe("a job the fence could not check is refused, nothing filed", () => {
  it("an agent's job with no grant (queued before the grant rode the job)", async () => {
    h.seen.length = 0;
    await expect(run(payload({ agentUserId: "agent-1" }))).rejects.toThrow(
      /queued by an agent before imports carried the key's grant/
    );
    expect(h.seen).toEqual([]);
  });

  it("a job whose key was revoked since it was queued", async () => {
    h.seen.length = 0;
    const asked: string[] = [];
    await expect(
      run(payload({ grant: GRANT, apiKeyId: "key-1" }), async (id) => {
        asked.push(id);
        return false;
      })
    ).rejects.toThrow(/no longer active/);
    expect(asked).toEqual(["key-1"]);
    expect(h.seen).toEqual([]);
  });

  it("CONTROL: an agent's job with its grant and a live key runs", async () => {
    h.seen.length = 0;
    await run(payload({ agentUserId: "agent-1", grant: GRANT, apiKeyId: "k" }));
    expect(h.seen).toHaveLength(1);
  });
});
