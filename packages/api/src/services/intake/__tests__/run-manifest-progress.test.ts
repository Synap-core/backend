/**
 * A background run's progress and result ride the run manifest
 * (`focus_sessions.metadata.run.progress` / `.result`, intake waves 3+6),
 * through its one writer's merge: the latest writer wins, as a whole, and a
 * later structure call's patch (which carries neither) never drops them.
 *
 * Driven through `mergeRunManifest` → JSON (the jsonb column) →
 * `readSessionRunManifest`. NOT covered: the SQL write (owned by
 * `intake-run.pglite.test.ts`).
 */

import { describe, it, expect } from "vitest";
import {
  mergeRunManifest,
  readSessionRunManifest,
  type RunProgress,
} from "../record-session-run-manifest.js";

const stored = (manifest: unknown) =>
  readSessionRunManifest(JSON.parse(JSON.stringify({ run: manifest })));

const running: RunProgress = {
  state: "running",
  jobId: "job-1",
  filesTotal: 3,
  filesProcessed: 1,
  filesFailed: 0,
  chunk: 1,
  chunks: 3,
  updatedAt: "2026-12-11T10:00:00.000Z",
};

describe("run manifest progress and result", () => {
  it("round-trips progress and result", () => {
    const m = mergeRunManifest(undefined, {
      progress: running,
      result: {
        proposalId: "prop-1",
        filesProcessed: 3,
        reimport: { files: 3 },
      },
    });
    const read = stored(m)!;
    expect(read.progress).toEqual(running);
    expect(read.result).toEqual({
      proposalId: "prop-1",
      filesProcessed: 3,
      reimport: { files: 3 },
    });
  });

  it("the latest progress replaces the earlier one as a whole", () => {
    const first = mergeRunManifest(undefined, { progress: running });
    const finished: RunProgress = {
      state: "finished",
      jobId: "job-1",
      filesTotal: 3,
      filesProcessed: 3,
      filesFailed: null,
      updatedAt: "2026-12-11T10:05:00.000Z",
    };
    const read = stored(
      mergeRunManifest(stored(first), { progress: finished })
    )!;
    expect(read.progress).toEqual(finished);
    expect(read.progress).not.toHaveProperty("chunk");
  });

  it("a structure call's patch keeps the run's progress and result", () => {
    const withRun = stored(
      mergeRunManifest(undefined, {
        progress: running,
        result: { proposalId: "prop-1" },
      })
    );
    const read = stored(
      mergeRunManifest(withRun, {
        engine: "deterministic",
        model: null,
        sourceDocumentIds: ["doc-1"],
      })
    )!;
    expect(read.progress).toEqual(running);
    expect(read.result).toEqual({ proposalId: "prop-1" });
    expect(read.sourceDocumentIds).toEqual(["doc-1"]);
  });

  it("a manifest with neither reads none (every run before this field)", () => {
    const read = stored(mergeRunManifest(undefined, { engine: "agent" }))!;
    expect(read).not.toHaveProperty("progress");
    expect(read).not.toHaveProperty("result");
  });

  it("a malformed stored progress reads as none, never as a run in a state it is not", () => {
    const read = readSessionRunManifest({
      run: { progress: { state: "exploded", filesTotal: 3 }, result: [1] },
    })!;
    expect(read.progress).toBeUndefined();
    expect(read.result).toBeUndefined();
  });
});
