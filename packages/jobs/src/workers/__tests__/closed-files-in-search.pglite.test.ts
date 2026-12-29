/**
 * The files migration 0600 moved are indexed again at once
 * (`closed-files-in-search.ts`), on PGlite, with an index that keeps its own copy
 * as the real one does. Rows hold:
 *   - after one pass search answers for them as the database does: their owner
 *     finds them, a file in the trash is out;
 *   - only what is done is noted, and nothing is written twice;
 *   - a pass has an end, in failures and in time, and the next one goes on;
 *   - what is still left after a quarter of an hour is counted, for the pod's
 *     health to tell (`pod-health/__tests__/evaluate.test.ts`, @synap/api).
 *
 * Stubbed: the search engine (a map). Cannot see: Typesense itself, nor the boot
 * and the cron calling the step.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

type Copy = { title: string; owner: string; home: string | null };
const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  index: new Map<string, Copy>(),
  ready: "ready" as "ready" | "not_ready" | "unknown",
  refuses: new Set<string>(),
  writes: 0,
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
vi.mock("@synap/search", () => ({
  checkSearchReadiness: async () => ({ status: h.ready }),
  indexingService: {
    indexNow: async (item: { operation: string; documentId: string }) => {
      h.writes += 1;
      if (h.refuses.has(item.documentId)) throw new Error("the engine failed");
      if (item.operation === "delete") {
        h.index.delete(item.documentId);
        return;
      }
      const { rows } = await h.client!.query<Copy>(
        `select title, user_id as owner, home_workspace_id as home from entities where id = $1`,
        [item.documentId]
      );
      h.index.set(item.documentId, rows[0]!);
    },
  },
}));

import { entities } from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  closeFilesInSearch,
  FAILS_IN_A_ROW,
  lateClosedFiles,
  PASS_MS,
} from "../closed-files-in-search.js";

const TEAM = randomUUID();
const [A, B, TRASHED, OTHER] = Array.from({ length: 4 }, () => randomUUID());
/** What a person finds: their own, and what their space's people may. */
const finds = (who: string, spaces: string[]) =>
  [...h.index.values()]
    .filter((c) => c.owner === who || (c.home && spaces.includes(c.home)))
    .map((c) => c.title)
    .sort();
const colleague = () => finds("ben", [TEAM]);

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(entities));
}, 60_000);

/** As the migration leaves the pod: the rows moved, search with its own copy. */
beforeEach(async () => {
  h.index.clear();
  h.refuses.clear();
  h.ready = "ready";
  h.writes = 0;
  await h.client!.exec("delete from entities");
  for (const [id, title, closed, trashed] of [
    [A, "contract", true, false],
    [B, "offer", true, false],
    [TRASHED, "old draft", true, true],
    [OTHER, "team plan", false, false],
  ] as const) {
    await h.client!.query(
      `insert into entities (id, user_id, type, title, home_workspace_id, system_data, deleted_at, updated_at)
       values ($1, 'ana', 'file', $2, $3, $4::jsonb, $5, '2026-01-01')`,
      [
        id,
        title,
        closed ? null : TEAM,
        closed
          ? JSON.stringify({
              leftSpace: {
                by: "0600",
                home: TEAM,
                at: new Date().toISOString(),
              },
            })
          : "{}",
        trashed ? new Date().toISOString() : null,
      ]
    );
    h.index.set(id, { title, owner: "ana", home: TEAM });
  }
});

const MINUTE = 60_000;
const waitedSince = (ms: number) =>
  h.client!.query(
    `update entities set system_data = jsonb_set(system_data, '{leftSpace,at}', to_jsonb($1::text)) where system_data ? 'leftSpace'`,
    [new Date(Date.now() - ms).toISOString()]
  );

describe("the files that left their space", () => {
  it("CONTROL: the index holds its own copy until the step runs", () => {
    expect(colleague()).toEqual([
      "contract",
      "offer",
      "old draft",
      "team plan",
    ]);
  });

  it("are found as the database says at once: by their owner", async () => {
    expect(await closeFilesInSearch()).toEqual({ closed: 3, left: 0 });
    expect(colleague()).toEqual(["team plan"]);
    expect(finds("ana", [])).toEqual(["contract", "offer", "team plan"]);
    // Noted on the file; not an edit of it, and not done twice.
    const { rows } = await h.client!.query<{ y: number }>(
      `select extract(year from updated_at)::int as y from entities where id = $1`,
      [A]
    );
    expect(rows).toEqual([{ y: 2026 }]);
    h.writes = 0;
    expect(await closeFilesInSearch()).toEqual({ closed: 0, left: 0 });
    expect(h.writes).toBe(0);
  });

  it("one that fails does not hold the others, and is tried again until it is done", async () => {
    h.refuses.add(A);
    expect(await closeFilesInSearch()).toEqual({ closed: 2, left: 1 });
    expect(colleague()).toEqual(["contract", "team plan"]);
    expect(await closeFilesInSearch()).toEqual({ closed: 0, left: 1 });
    h.refuses.clear();
    expect(await closeFilesInSearch()).toEqual({ closed: 1, left: 0 });
    expect(colleague()).toEqual(["team plan"]);
  });

  it("what is left after a quarter of an hour is counted, until it is done", async () => {
    h.refuses.add(A);
    await waitedSince(14 * MINUTE);
    await closeFilesInSearch();
    expect(await lateClosedFiles()).toBe(0);
    await waitedSince(16 * MINUTE);
    expect(await lateClosedFiles()).toBe(1);
    h.refuses.clear();
    await closeFilesInSearch();
    expect(await lateClosedFiles()).toBe(0);
  });

  const more = async (n: number) => {
    for (let i = 0; i < n; i++) {
      const id = randomUUID();
      await h.client!.query(
        `insert into entities (id, user_id, type, title, system_data, updated_at)
         select $1::uuid, user_id, type, 'more', system_data, updated_at from entities where id = $2::uuid`,
        [id, A]
      );
      h.index.set(id, { title: "more", owner: "ana", home: TEAM });
      h.refuses.add(id);
    }
  };

  it("a pass stops after a few failures in a row, and the next one goes on", async () => {
    await more(10);
    for (const id of [A, B, TRASHED]) h.refuses.add(id);
    expect(await closeFilesInSearch()).toEqual({ closed: 0, left: 13 });
    expect(h.writes).toBe(FAILS_IN_A_ROW);
    h.refuses.clear();
    expect(await closeFilesInSearch()).toEqual({ closed: 13, left: 0 });
    expect(colleague()).toEqual(["team plan"]);
  });

  it("a pass has an end in time too", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    // Each write takes half of a pass.
    clock.mockImplementation(() => start + h.writes * (PASS_MS / 2));
    const first = await closeFilesInSearch();
    clock.mockRestore();
    expect(first.left).toBeGreaterThan(0);
    expect(first.closed).toBeGreaterThan(0);
    expect((await closeFilesInSearch()).left).toBe(0);
  });

  it("two passes at once: the second does nothing", async () => {
    const [one, two] = await Promise.all([
      closeFilesInSearch(),
      closeFilesInSearch(),
    ]);
    expect([one, two]).toEqual([
      { closed: 3, left: 0 },
      { closed: 0, left: 0 },
    ]);
  });

  it("search down: nothing is done or noted; back up, they go", async () => {
    h.ready = "not_ready";
    expect(await closeFilesInSearch()).toEqual({ closed: 0, left: 3 });
    expect(h.writes).toBe(0);
    h.ready = "ready";
    expect(await closeFilesInSearch()).toEqual({ closed: 3, left: 0 });
    expect(colleague()).toEqual(["team plan"]);
  });

  it("a pod without a search engine has nothing to close", async () => {
    h.ready = "unknown";
    await closeFilesInSearch();
    expect(h.writes).toBe(0);
  });
});
