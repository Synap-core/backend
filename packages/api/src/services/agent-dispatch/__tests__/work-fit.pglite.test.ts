/**
 * The ONE read of a session's work type (`work-fit.ts` `readShapes`), on
 * PGlite with every @synap/database table: what its playbook DECLARES
 * (decision 6b4012f0), never inferred.
 *
 * Pinned:
 *   - no playbook on the session: general work (work-folder), unless the
 *     session itself declares a code deliverable (pull_request, branch,
 *     code): then code (founder, 17 Dec 2026: the default is not code);
 *   - a playbook run: the work its latest run was launched with
 *     (`definitionSnapshot.work`), so a run in flight keeps the version it
 *     was pinned to after the playbook changes;
 *   - a run from before 0501 (no `work` in its snapshot): the playbook's;
 *   - a run of ANOTHER playbook (the session was re-pointed) is not read;
 *   - the playbook row is gone and no run kept a declaration: code, as with
 *     no playbook;
 *   - the session's own outputs and params are never read.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  readSessionWork,
  readSessionWorkProtocols,
  readSessionWorkShape,
} from "../work-fit.js";

const USER = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function playbook(work: "code" | "work-folder"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, created_by, name, goal_template, work) values ($1, $2, $3, 'Do it', $4)`,
    [id, USER, `Playbook ${id}`, work]
  );
  return id;
}

async function session(
  playbookId: string | null,
  own: { outputs?: unknown; params?: unknown } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, playbook_id, expected_outputs, metadata)
     values ($1, $2, 'Work', 'active', $3, $4::jsonb, $5::jsonb)`,
    [
      id,
      USER,
      playbookId,
      JSON.stringify(own.outputs ?? []),
      JSON.stringify({ params: own.params ?? {} }),
    ]
  );
  return id;
}

async function run(
  sessionId: string,
  playbookId: string,
  snapshot: Record<string, unknown>,
  startedAt: string
): Promise<void> {
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, status, definition_snapshot, started_at, created_by)
     values ($1, $2, $3, 'running', $4::jsonb, $5, $6)`,
    [
      randomUUID(),
      playbookId,
      sessionId,
      JSON.stringify(snapshot),
      startedAt,
      USER,
    ]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

describe("a session's work type: what is declared for it", () => {
  it("no playbook and no code deliverable: general work, never code", async () => {
    const report = await session(null, {
      outputs: [{ kind: "document", label: "Report" }],
      params: { repo: "Synap-core/backend" },
    });
    const bare = await session(null);
    const read = await readSessionWorkProtocols([report, bare]);
    expect(read.get(report)).toBe("work-folder");
    expect(read.get(bare)).toBe("work-folder");
  });

  it("no playbook: code when the session declares a code deliverable (a design included: the worker runs it as code)", async () => {
    for (const kind of ["pull_request", "branch", "code", "design"]) {
      const id = await session(null, {
        outputs: [
          { kind: "document", label: "Notes" },
          { kind, label: "The change" },
        ],
      });
      expect(await readSessionWork(id), kind).toBe("code");
      expect(await readSessionWorkShape(id)).toEqual({
        playbookId: null,
        playbookWork: null,
        declaresCode: true,
      });
    }
  });

  it("a slot that names its kind as `type` (a template's slot, slotKindOf) declares it too", async () => {
    const id = await session(null, {
      outputs: [{ type: "pull_request", label: "PR" }],
    });
    expect(await readSessionWork(id)).toBe("code");
  });

  it("expected outputs that are not a list declare nothing", async () => {
    const id = await session(null, {
      outputs: { kind: "pull_request", label: "PR" },
    });
    expect(await readSessionWork(id)).toBe("work-folder");
  });

  it("a playbook run with no run yet: the playbook's declaration", async () => {
    const code = await session(await playbook("code"));
    const folder = await session(await playbook("work-folder"), {
      outputs: [{ kind: "pull_request", label: "PR" }],
      params: { repo: "Synap-core/backend" },
    });
    const read = await readSessionWorkProtocols([code, folder]);
    expect(read.get(code)).toBe("code");
    expect(read.get(folder)).toBe("work-folder");
  });

  it("a run in flight keeps the work of the version it was launched with", async () => {
    const pb = await playbook("work-folder");
    const id = await session(pb);
    await run(id, pb, { version: 1, work: "code" }, "2026-12-01T10:00:00Z");
    // The playbook says work-folder today; the run was launched as code.
    expect(await readSessionWork(id)).toBe("code");
    // A rerun launched later, at a version declaring work-folder, wins.
    await run(
      id,
      pb,
      { version: 2, work: "work-folder" },
      "2026-12-02T10:00:00Z"
    );
    expect(await readSessionWork(id)).toBe("work-folder");
  });

  it("a run from before 0501 (no work in its snapshot) reads the playbook's", async () => {
    const pb = await playbook("code");
    const id = await session(pb);
    await run(id, pb, { version: 1 }, "2026-12-01T10:00:00Z");
    expect(await readSessionWork(id)).toBe("code");
  });

  it("a run of another playbook is not this session's declaration", async () => {
    const before = await playbook("code");
    const now = await playbook("work-folder");
    const id = await session(now);
    await run(id, before, { version: 1, work: "code" }, "2026-12-01T10:00:00Z");
    expect(await readSessionWork(id)).toBe("work-folder");
  });

  it("the playbook row is gone and no run kept a declaration: as with no playbook", async () => {
    const pb = await playbook("code");
    const id = await session(pb);
    await q(`delete from playbooks where id = $1`, [pb]);
    expect(await readSessionWorkShape(id)).toEqual({
      playbookId: null,
      playbookWork: null,
      declaresCode: false,
    });
    expect(await readSessionWork(id)).toBe("work-folder");
    const pr = await playbook("work-folder");
    const withPr = await session(pr, {
      outputs: [{ kind: "pull_request", label: "PR" }],
    });
    await q(`delete from playbooks where id = $1`, [pr]);
    expect(await readSessionWork(withPr)).toBe("code");
  });

  it("a missing session is absent, never a default", async () => {
    const ghost = randomUUID();
    expect((await readSessionWorkProtocols([ghost])).has(ghost)).toBe(false);
    expect(await readSessionWorkShape(ghost)).toBeNull();
    await expect(readSessionWork(ghost)).rejects.toThrow(/not found/);
  });
});
