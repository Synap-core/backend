/**
 * The Backups page's overview (ui-design 83f02b68, variant A), from the
 * ledger alone: what is copied, where it goes, whether it restores, what
 * happened.
 *
 * Rows, each ruling out a wrong outcome:
 *  - copies off this machine: the three scopes Copied, the destination Up to
 *    date with its size and next copy, the restore test with the files line;
 *  - copies on this server only: the database "This server only", files and
 *    settings "Not copied" (rules out "a local dump reads as every scope
 *    safe"), and the page says there is no copy off this machine;
 *  - no restore test yet: "Not tested", never "Restores";
 *  - a failed run and a kept-aside run are named with their reason in
 *    Happened (rules out "a failure folded into the last good copy");
 *  - never: no scope rows, the plain note (rules out "an empty healthy page");
 *  - destination first by default (founder, 7 Dec 2026): the destination
 *    row, then its scopes under it; the grid opens on the same rows, one
 *    column per destination, a scope not copied there says "No copy".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/backups",
}));
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import {
  backupGrid,
  backupOverview,
  cadenceWords,
  type BackupStatusLike,
} from "./backup-model";
import { BackupOverviewView } from "./backup-overview-view";

const NOW = Date.parse("2026-12-06T13:24:00.000Z");
const f = {
  relative: () => "12 min ago",
  time: () => "14:00",
  bytes: (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`,
  now: NOW,
};
const base = (over: Partial<BackupStatusLike> = {}): BackupStatusLike => ({
  status: "ok",
  lastBackupAt: "2026-12-06T13:12:00.000Z",
  sizeBytes: 8.9 * 1024 ** 3,
  offsite: true,
  lastAttemptAt: "2026-12-06T13:10:00.000Z",
  lastAttemptDetail: null,
  lastDrill: {
    at: "2026-12-06T03:10:00.000Z",
    status: "ok",
    detail: "files: 20 of 20 sampled objects restored and match MinIO",
  },
  cadenceMinutes: 60,
  recent: [
    {
      kind: "backup",
      status: "ok",
      at: "2026-12-06T13:12:00.000Z",
      sizeBytes: 8.9 * 1024 ** 3,
      offsite: true,
      detail: null,
    },
  ],
  ...over,
});

describe("backupOverview", () => {
  it("copies off this machine: every scope copied, the destination and the restore test", () => {
    const o = backupOverview(base(), f);
    expect(o.thisServerOnly).toBe(false);
    expect(o.scopes.map((r) => [r.title, r.mark.label])).toEqual([
      ["Database", "Copied"],
      ["Files", "Copied"],
      ["Settings and secrets", "Copied"],
    ]);
    expect(o.scopes[0].line).toBe(
      "Copied every hour · off this machine, encrypted"
    );
    expect(o.destination?.mark.label).toBe("Up to date");
    expect(o.destination?.line).toBe(
      "Last copy 12 min ago · 8.9 GB · next around 14:00"
    );
    expect(o.drill?.mark.label).toBe("Restores");
    expect(o.drill?.line).toContain("files: 20 of 20 sampled objects");
  });

  it("copies on this server only: files and settings are not copied, and the page says so", () => {
    const o = backupOverview(
      base({ offsite: false, lastDrill: null, recent: [] }),
      f
    );
    expect(o.thisServerOnly).toBe(true);
    expect(o.scopes.map((r) => r.mark.label)).toEqual([
      "This server only",
      "Not copied",
      "Not copied",
    ]);
    expect(o.drill?.mark.label).toBe("Not tested");
    const html = renderToStaticMarkup(
      <BackupOverviewView
        data={base({ offsite: false, lastDrill: null })}
        now={NOW}
      />
    );
    expect(html).toContain("No copy off this machine");
    expect(html).toContain("Not copied");
  });

  it("names a failed run and a kept-aside run with their reason", () => {
    const o = backupOverview(
      base({
        status: "error",
        recent: [
          {
            kind: "backup",
            status: "failed",
            at: "2026-12-06T13:00:00.000Z",
            sizeBytes: null,
            offsite: false,
            detail: "restic backup failed",
          },
          {
            kind: "backup",
            status: "suspect",
            at: "2026-12-06T12:00:00.000Z",
            sizeBytes: null,
            offsite: false,
            detail: "0 users",
          },
          {
            kind: "drill",
            status: "failed",
            at: "2026-12-06T03:00:00.000Z",
            sizeBytes: null,
            offsite: null,
            detail: "restore of abc failed",
          },
        ],
      }),
      f
    );
    expect(o.header.label).toBe("Failing");
    expect(o.destination?.mark.label).toBe("Failing");
    expect(o.happened.map((r) => [r.title, r.line])).toEqual([
      ["Copy failed", "12 min ago · restic backup failed"],
      ["Kept aside: data looked missing", "12 min ago · 0 users"],
      ["Restore test failed", "12 min ago · restore of abc failed"],
    ]);
  });

  it("never: no scope rows, the plain note, never a healthy page", () => {
    const o = backupOverview(
      { status: "never", lastBackupAt: null, sizeBytes: null },
      f
    );
    expect(o.scopes).toEqual([]);
    expect(o.destination).toBeNull();
    const html = renderToStaticMarkup(
      <BackupOverviewView
        data={{ status: "never", lastBackupAt: null, sizeBytes: null }}
        now={NOW}
      />
    );
    expect(html).toContain("never recorded a backup");
    expect(html).not.toContain("Copied");
  });

  it("destination first by default: the destination, then its scopes under it", () => {
    const html = renderToStaticMarkup(
      <BackupOverviewView data={base()} now={NOW} />
    );
    const dest = html.indexOf("Off this machine, encrypted");
    expect(dest).toBeGreaterThan(-1);
    expect(html.indexOf("Database")).toBeGreaterThan(dest);
    expect(html.indexOf("Restore test")).toBeGreaterThan(
      html.indexOf("Settings and secrets")
    );
    expect(html).toContain("Show as a grid");
    expect(html).not.toContain('data-testid="backups-grid"');
  });

  it("the grid: the same rows by destination, a scope not copied there says No copy", () => {
    const local = base({ offsite: false, lastDrill: null });
    const grid = backupGrid(backupOverview(local, f));
    expect(grid?.columns.map((c) => c.title)).toEqual(["This server’s disk"]);
    expect(
      grid?.rows.map((r) => [r.title, r.cells[0].mark.label, r.cells[0].line])
    ).toEqual([
      ["Database", "This server only", "Last copy 12 min ago"],
      ["Files", "Not copied", "No copy"],
      ["Settings and secrets", "Not copied", "No copy"],
      ["Restore test", "Not tested", "Runs only on copies off this machine"],
    ]);
    const html = renderToStaticMarkup(
      <BackupOverviewView data={local} now={NOW} initialLayout="grid" />
    );
    expect(html).toContain('data-testid="backups-grid"');
    expect(html).toContain("Show by destination");
    expect(html).toContain("No copy");
  });

  it("says a measured cadence as a person would: exact hours plainly, the rest about", () => {
    expect(cadenceWords(60)).toBe("every hour");
    expect(cadenceWords(67)).toBe("about every hour");
    expect(cadenceWords(125)).toBe("about every 2 hours");
    expect(cadenceWords(15)).toBe("about every 15 minutes");
    expect(cadenceWords(1440)).toBe("every day");
    expect(cadenceWords(null)).toBeNull();
  });
});
