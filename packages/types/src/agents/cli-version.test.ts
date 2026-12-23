import { describe, expect, it } from "vitest";
import {
  CLI_MIN_VERSION,
  CLI_UPDATE_COUNTS_MS,
  CLI_UPDATE_TAKES_MS,
  CLI_UPDATE_WAIT_MS,
  cliUpdateStateOf,
  cliVersionBelow,
  compareCliVersions,
  computerAutoUpdateOf,
  raiseCliMinimum,
} from "./cli-version.js";
import {
  TRUSTED_FOLDERS_MAX,
  computerTrustedFoldersOf,
  isTrustedFolderPath,
} from "./work-protocol.js";

describe("compareCliVersions: semantic-version order", () => {
  it.each([
    ["1.13.1", "1.13.1", 0],
    ["1.13.0", "1.13.1", -1],
    ["1.14.0", "1.13.9", 1],
    ["2.0.0", "1.99.99", 1],
    ["1.10.0", "1.9.0", 1],
    ["1.13.1-beta.2", "1.13.1", -1],
    ["1.13.1-beta.10", "1.13.1-beta.2", 1],
    ["1.13.1-alpha", "1.13.1-beta", -1],
    ["1.13.1-1", "1.13.1-beta", -1],
    ["1.13.1+build.5", "1.13.1", 0],
    ["v1.13.1", "1.13.1", 0],
  ])("%s vs %s → %d", (a, b, order) => {
    expect(compareCliVersions(a, b)).toBe(order);
  });

  it("is null when either side is not a version", () => {
    for (const bad of [null, undefined, "", "latest", "1.13", "1.x.0"])
      expect(compareCliVersions(bad, "1.13.1")).toBeNull();
  });
});

describe("cliVersionBelow: the one rule the wake, the poll and the page read", () => {
  it("below, equal and above the minimum", () => {
    expect(cliVersionBelow("1.13.0", "1.13.1")).toBe(true);
    expect(cliVersionBelow("1.13.1-beta.4", "1.13.1")).toBe(true);
    expect(cliVersionBelow("1.13.1", "1.13.1")).toBe(false);
    expect(cliVersionBelow("1.14.0", "1.13.1")).toBe(false);
  });

  it("an unknown version is not below: the door refuses only what it reads", () => {
    expect(cliVersionBelow(null, "1.13.1")).toBe(false);
    expect(cliVersionBelow(undefined, "1.13.1")).toBe(false);
    expect(cliVersionBelow("dev", "1.13.1")).toBe(false);
  });

  it("the shipped minimum is a version", () => {
    expect(compareCliVersions(CLI_MIN_VERSION, CLI_MIN_VERSION)).toBe(0);
  });

  it("the shipped minimum is the 1.13.3 release: every 1.13.3 `next` build is refused, the next builds after it pass", () => {
    // Two `next` builds of one day sort by sha, which is not an order:
    // 1.13.3-next.20261216.bf289f4 (without synap-cli#171/#173) sorts above
    // 1.13.3-next.20261216.7cf23fc. No prerelease floor can tell them apart.
    expect(CLI_MIN_VERSION).toBe("1.13.3");
    for (const ok of [
      "1.13.3",
      "1.13.4-next.20261217.0a1b2c3",
      "1.13.4",
      "1.14.0",
    ])
      expect(cliVersionBelow(ok, CLI_MIN_VERSION), ok).toBe(false);
    for (const old of [
      "1.13.2",
      "1.13.3-next.20261216.7cf23fc",
      "1.13.3-next.20261216.bf289f4",
      "1.13.3-next.20261215.50091de",
      "1.13.0",
    ])
      expect(cliVersionBelow(old, CLI_MIN_VERSION), old).toBe(true);
  });
});

describe("raiseCliMinimum: a pod may only raise the minimum", () => {
  it("a higher override raises it", () => {
    expect(raiseCliMinimum("1.13.1", "1.14.0")).toBe("1.14.0");
    expect(raiseCliMinimum("1.13.1", " 1.14.0 ")).toBe("1.14.0");
  });
  it("a lower, equal, empty or invalid override changes nothing", () => {
    for (const o of ["1.12.0", "1.13.1", "", null, undefined, "next"])
      expect(raiseCliMinimum("1.13.1", o)).toBe("1.13.1");
  });
});

describe("computerAutoUpdateOf: on only when set", () => {
  it("absent or anything but true is off", () => {
    expect(computerAutoUpdateOf({ autoUpdate: true })).toBe(true);
    for (const meta of [null, {}, { autoUpdate: "true" }, { autoUpdate: 1 }])
      expect(computerAutoUpdateOf(meta)).toBe(false);
  });
});

describe("cliUpdateStateOf: where an update stands", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const state = (
    version: string | null,
    lastJob: {
      status: string;
      queuedAt: Date;
      leasedAt?: Date | null;
      finishedAt?: Date | null;
    } | null
  ) => cliUpdateStateOf({ version, minimum: "1.13.1", lastJob, now });

  it("at or above the minimum: nothing to update, whatever the jobs", () => {
    expect(state("1.13.1", null)).toBeNull();
    expect(
      state("1.14.0", { status: "failed", queuedAt: ago(60_000) })
    ).toBeNull();
  });

  it("an unknown version: nothing to update (the door lets it work)", () => {
    expect(state(null, null)).toBeNull();
    expect(state("dev", null)).toBeNull();
  });

  it("below with no update asked lately: needed", () => {
    expect(state("1.12.0", null)).toBe("needed");
    expect(
      state("1.12.0", {
        status: "done",
        queuedAt: ago(CLI_UPDATE_COUNTS_MS + 1),
        finishedAt: ago(CLI_UPDATE_COUNTS_MS),
      })
    ).toBe("needed");
  });

  it("an open update waits for running work: updating up to the wait cap and the time to show", () => {
    for (const status of ["queued", "leased", "running"])
      expect(
        state("1.12.0", { status, queuedAt: ago(CLI_UPDATE_WAIT_MS) })
      ).toBe("updating");
    expect(
      state("1.12.0", {
        status: "running",
        queuedAt: ago(CLI_UPDATE_WAIT_MS + CLI_UPDATE_TAKES_MS),
      })
    ).toBe("did_not_take");
  });

  it("the wait runs from when the runner took it, not from the click", () => {
    const late = {
      status: "leased",
      queuedAt: ago(CLI_UPDATE_WAIT_MS + CLI_UPDATE_TAKES_MS + 60_000),
    };
    expect(state("1.12.0", late)).toBe("did_not_take");
    expect(state("1.12.0", { ...late, leasedAt: ago(60_000) })).toBe(
      "updating"
    );
    expect(
      state("1.12.0", {
        ...late,
        leasedAt: ago(CLI_UPDATE_WAIT_MS + CLI_UPDATE_TAKES_MS),
      })
    ).toBe("did_not_take");
  });

  it("installed: updating until its new version shows, did not take past that", () => {
    expect(
      state("1.12.0", {
        status: "done",
        queuedAt: ago(CLI_UPDATE_WAIT_MS),
        finishedAt: ago(60_000),
      })
    ).toBe("updating");
    expect(
      state("1.12.0", {
        status: "done",
        queuedAt: ago(CLI_UPDATE_WAIT_MS),
        finishedAt: ago(CLI_UPDATE_TAKES_MS),
      })
    ).toBe("did_not_take");
  });

  it("the job failed, stopped or ran out of time: did not take", () => {
    for (const status of ["failed", "stopped", "timeout"])
      expect(
        state("1.12.0", { status, queuedAt: ago(1_000), finishedAt: now })
      ).toBe("did_not_take");
  });
});

describe("trusted folders", () => {
  it("accepts absolute and home paths, refuses the rest", () => {
    for (const ok of [
      "/Users/me/code",
      "/home/me/code/",
      "/srv/work",
      "~/code/synap",
    ])
      expect(isTrustedFolderPath(ok)).toBe(true);
    for (const bad of [
      "",
      "code",
      "./code",
      "~me/code",
      "/a/../etc",
      " /a",
      "/a\n/b",
      `/${"a".repeat(600)}`,
      42,
    ])
      expect(isTrustedFolderPath(bad)).toBe(false);
  });

  it("never the whole disk or a home folder itself: too wide to trust", () => {
    for (const wide of [
      "/",
      "//",
      "~",
      "~/",
      "/root",
      "/Users",
      "/Users/me",
      "/Users/me/",
      "/home",
      "/home/me",
      // A `.` or an empty part the CLI resolves away to one of the above.
      "/.",
      "~/.",
      "/Users/me/.",
      "/Users//me",
      "/Users/me/./",
    ])
      expect(isTrustedFolderPath(wide), wide).toBe(false);
  });

  it("absent is none added (the worker trusts its own folders anyway), a list is cleaned", () => {
    expect(computerTrustedFoldersOf({})).toEqual([]);
    expect(computerTrustedFoldersOf(null)).toEqual([]);
    expect(computerTrustedFoldersOf({ trustedFolders: [] })).toEqual([]);
    expect(
      computerTrustedFoldersOf({
        trustedFolders: ["/a", "rel", "/a", "~/b", 3],
      })
    ).toEqual(["/a", "~/b"]);
    const many = Array.from({ length: 30 }, (_, i) => `/f${i}`);
    expect(computerTrustedFoldersOf({ trustedFolders: many })).toHaveLength(
      TRUSTED_FOLDERS_MAX
    );
  });
});
