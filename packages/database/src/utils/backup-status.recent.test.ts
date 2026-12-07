/**
 * What the Backups page reads beside the status (ui-design 83f02b68 A): the
 * newest runs and how often a backup runs, from the ledger alone. Pure.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the newest five runs, backups and drills, newest first, each with its
 *    kind (rules out "the page shows only the last backup");
 *  - the cadence is the median gap of the newest backup runs: one late run
 *    does not move it (rules out "the gap of the last two runs");
 *  - fewer than three runs: no cadence (rules out "a guess from one gap").
 */
import { describe, expect, it } from "vitest";
import {
  RECENT_BACKUP_RUNS,
  backupCadenceMinutes,
  projectBackupStatus,
  type BackupRunDbRow,
} from "./backup-status.js";

const T0 = Date.parse("2026-12-06T00:00:00.000Z");
const MIN = 60_000;

function run(
  kind: "backup" | "drill",
  minutes: number,
  over: Partial<BackupRunDbRow> = {}
): BackupRunDbRow {
  const at = new Date(T0 + minutes * MIN).toISOString();
  return {
    kind,
    status: "ok",
    started_at: at,
    finished_at: new Date(T0 + (minutes + 2) * MIN).toISOString(),
    size_bytes: 1000,
    snapshot_id: "abc",
    fingerprint: "1|2|3",
    drill_fingerprint: null,
    detail: null,
    ...over,
  };
}

describe("the newest runs and the cadence", () => {
  it("carries the newest runs, backups and drills, newest first", () => {
    const rows = [
      run("backup", 0),
      run("backup", 60),
      run("drill", 65, { detail: "files: 20 of 20 sampled objects restored" }),
      run("backup", 120),
      run("backup", 180, {
        status: "failed",
        snapshot_id: null,
        detail: "restic backup failed",
      }),
      run("backup", 240),
      run("backup", 300),
    ];
    const s = projectBackupStatus(rows, new Date(T0 + 310 * MIN));
    expect(s.recent).toHaveLength(RECENT_BACKUP_RUNS);
    expect(s.recent.map((r) => [r.kind, r.status])).toEqual([
      ["backup", "ok"],
      ["backup", "ok"],
      ["backup", "failed"],
      ["backup", "ok"],
      ["drill", "ok"],
    ]);
    expect(s.recent[2].detail).toBe("restic backup failed");
    expect(s.cadenceMinutes).toBe(60);
  });

  it("one late run does not move the cadence", () => {
    const newestFirst = [0, 60, 120, 180, 300, 360]
      .reverse()
      .map((m) => run("backup", m));
    expect(backupCadenceMinutes(newestFirst)).toBe(60);
  });

  it("fewer than three runs: no cadence", () => {
    expect(
      backupCadenceMinutes([run("backup", 60), run("backup", 0)])
    ).toBeNull();
    expect(projectBackupStatus([]).cadenceMinutes).toBeNull();
    expect(projectBackupStatus([]).recent).toEqual([]);
  });
});
