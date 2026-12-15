/**
 * The import run page's pure rules: the stage it stands on (from the page's
 * work read), when its reads are taken again (collect and structure only),
 * when the header leads with "Review N items", its progress line, and the
 * stage-key mirror of the Import playbook, pinned equal to the seed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  IMPORT_RUN_REFETCH_MS,
  IMPORT_RUN_STAGE_KEYS,
  importRunMoving,
  importRunRefetchMs,
  importRunStage,
  reconcileParts,
  reviewLeads,
  runProgressOf,
  type RunCounts,
} from "./import-run-model";
import type { WorkRead } from "../work-model";

const SESSION = "6f1c2c1e-0000-4000-8000-000000000001";

const read = (current: string | null, sessionId = SESSION): WorkRead =>
  ({
    truncated: false,
    items: [
      {
        sessionId,
        stages: {
          status: "ok",
          current,
          items: [
            { key: "collect", name: "Collect", position: "done", entry: null },
            { key: "review", name: "Review", position: "current", entry: null },
          ],
        },
      },
    ],
  }) as unknown as WorkRead;

describe("importRunStage", () => {
  it("is the stage its own session stands on, with the name it holds", () => {
    expect(importRunStage(read("review"), SESSION)).toEqual({
      key: "review",
      name: "Review",
    });
  });

  it("none when the read is missing, failed, another session's or on no stage", () => {
    expect(importRunStage(undefined, SESSION)).toBeNull();
    expect(
      importRunStage({ status: "unavailable" } as WorkRead, SESSION)
    ).toBeNull();
    expect(importRunStage(read("review", "other"), SESSION)).toBeNull();
    expect(importRunStage(read(null), SESSION)).toBeNull();
  });
});

describe("when the run's reads are taken again", () => {
  it("only while it brings items in or reads them", () => {
    expect(importRunRefetchMs("collect")).toBe(IMPORT_RUN_REFETCH_MS);
    expect(importRunRefetchMs("structure")).toBe(IMPORT_RUN_REFETCH_MS);
    for (const key of ["review", "commit", null, undefined, "other"]) {
      expect(importRunRefetchMs(key)).toBe(false);
      expect(importRunMoving(key)).toBe(false);
    }
  });
});

describe("reviewLeads", () => {
  it("the header leads with Review only on Review with items waiting", () => {
    expect(reviewLeads("review", 3)).toBe(true);
    expect(reviewLeads("review", 0)).toBe(false);
    expect(reviewLeads("commit", 3)).toBe(false);
    expect(reviewLeads(null, 3)).toBe(false);
  });
});

describe("runProgressOf", () => {
  const meta = (progress: unknown) => ({ run: { progress } });
  it("files read of the total, else the part, else how many it reads", () => {
    expect(
      runProgressOf(
        meta({ state: "running", filesTotal: 40, filesProcessed: 12 })
      )
    ).toEqual({ kind: "files", n: 12, total: 40 });
    expect(
      runProgressOf(
        meta({
          state: "running",
          filesTotal: 0,
          filesProcessed: null,
          chunk: 2,
          chunks: 5,
        })
      )
    ).toEqual({ kind: "part", chunk: 2, chunks: 5 });
    expect(
      runProgressOf(
        meta({ state: "running", filesTotal: 9, filesProcessed: null })
      )
    ).toEqual({ kind: "reading", total: 9 });
  });

  it("a stopped read says so; a finished, absent or malformed one says nothing", () => {
    expect(runProgressOf(meta({ state: "failed" }))).toEqual({
      kind: "failed",
    });
    expect(
      runProgressOf(meta({ state: "finished", filesTotal: 3 }))
    ).toBeNull();
    expect(runProgressOf({ run: {} })).toBeNull();
    expect(runProgressOf(null)).toBeNull();
    expect(runProgressOf(meta("running"))).toBeNull();
    expect(
      runProgressOf(
        meta({ state: "running", filesTotal: -1, filesProcessed: 2 })
      )
    ).toBeNull();
  });
});

describe("reconcileParts", () => {
  it("never folds what never reached the pod into the line (its own line says it)", () => {
    const counts = {
      source: 10,
      staged: 8,
      unchanged: null,
      needsAHome: null,
      unaccounted: 2,
      surplus: 0,
    } as unknown as RunCounts;
    expect(reconcileParts(counts).map((p) => p.key)).toEqual([
      "source",
      "staged",
    ]);
  });

  it("says the files the pod already held (linked) as a part of the line", () => {
    const counts = {
      source: 239,
      staged: 235,
      alreadyInPod: 4,
      unchanged: null,
      needsAHome: null,
      unaccounted: 0,
      surplus: 0,
    } as unknown as RunCounts;
    expect(reconcileParts(counts).map((p) => [p.key, p.n])).toEqual([
      ["source", 239],
      ["staged", 235],
      ["alreadyInPod", 4],
    ]);
  });

  it("says the empty files apart (they reached the pod)", () => {
    const counts = {
      source: 66,
      staged: 62,
      alreadyInPod: null,
      emptySkipped: 4,
      unchanged: null,
      needsAHome: null,
      unaccounted: 0,
      surplus: 0,
    } as unknown as RunCounts;
    expect(reconcileParts(counts).map((p) => [p.key, p.n])).toEqual([
      ["source", 66],
      ["staged", 62],
      ["emptySkipped", 4],
    ]);
  });
});

describe("the Import playbook's stage keys", () => {
  it("mirror the seed the import door moves runs through", () => {
    const seed = readFileSync(
      new URL(
        "../../../../../../packages/api/src/services/import/import-playbook.ts",
        import.meta.url
      ),
      "utf8"
    );
    const block =
      /export const IMPORT_STAGE_KEYS = \[([\s\S]*?)\] as const;/.exec(seed);
    expect(
      block,
      "IMPORT_STAGE_KEYS not found in import-playbook.ts"
    ).not.toBeNull();
    const keys = [...block![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual([...IMPORT_RUN_STAGE_KEYS]);
  });
});
