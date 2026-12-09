/**
 * What fills the pod's disks (Storage page, ui-design 2b7e9075): the
 * categories put on the disk they sit on, and "other" only when every
 * category of that disk was measured. Pure.
 *
 * Rows, each ruling out a wrong outcome:
 *  - two filesystems: the backups on `data`, the database, files, images and
 *    build cache under Docker's root (`docker`), and each disk's other;
 *  - one filesystem (the host merged `docker` into `data`): every category on
 *    `data`;
 *  - a category not measured (no backup file yet): null, and no `other` on
 *    its disk (rules out "unmeasured reads as 0" and "other swallows it");
 *  - the host's readings absent or unreadable: no disk, said as such;
 *  - the backup loop's file: a value it cannot read is null, a wrong version
 *    is no file.
 */
import { describe, expect, it } from "vitest";
import { parseHostResources } from "../host-readings.js";
import {
  composeStorageUsage,
  parseBackupUsage,
  type BackupUsage,
} from "../storage-usage.js";

const GB = 1024 ** 3;
const AT = "2026-12-07T12:00:00Z";

function host(disks: Array<Record<string, unknown>>) {
  const resources = parseHostResources({
    version: 1,
    sampledAt: AT,
    hostKind: "lxc",
    memory: null,
    swap: null,
    pressure: {},
    load: null,
    disks,
    docker: {
      sampledAt: AT,
      buildCacheBytes: 6 * GB,
      imagesBytes: 9 * GB,
      imagesReclaimableBytes: 3 * GB,
    },
  });
  if (!resources) throw new Error("fixture");
  return { read: "ok" as const, resources };
}
const disk = (label: string, used: number, avail: number) => ({
  label,
  path: `/${label}`,
  totalBytes: used + avail,
  usedBytes: used,
  availBytes: avail,
  usedPct: (used / (used + avail)) * 100,
});
const backups: BackupUsage = {
  sampledAt: AT,
  dumpsBytes: 13 * GB,
  mirrorBytes: 7 * GB,
  cacheBytes: 1 * GB,
};

describe("composeStorageUsage", () => {
  it("two filesystems: backups on data, the rest under Docker's root, each disk's other", () => {
    const u = composeStorageUsage({
      host: host([
        disk("data", 30 * GB, 50 * GB),
        disk("docker", 40 * GB, 60 * GB),
      ]),
      databaseBytes: 10 * GB,
      filesBytes: 7 * GB,
      backups,
    });
    const data = u.disks.find((d) => d.label === "data");
    const dockerDisk = u.disks.find((d) => d.label === "docker");
    expect(data?.categories.map((c) => [c.key, c.bytes])).toEqual([
      ["backups", 21 * GB],
    ]);
    expect(data?.otherBytes).toBe(9 * GB);
    expect(dockerDisk?.categories.map((c) => [c.key, c.bytes])).toEqual([
      ["database", 10 * GB],
      ["files", 7 * GB],
      ["images", 9 * GB],
      ["buildCache", 6 * GB],
    ]);
    expect(dockerDisk?.otherBytes).toBe(8 * GB);
  });

  // Catches (finding 411cc554): the backup copies live on a second disk (the
  // mp0 HDD mounted at backups/postgres); counting them on data made data's
  // "other" go negative or wrong, and the HDD was not drawn at all.
  it("two mounts: the backup copies on their own disk, never on data", () => {
    const u = composeStorageUsage({
      host: host([
        { ...disk("data", 62 * GB, 18 * GB), device: "/dev/sda1" },
        { ...disk("backups", 900 * GB, 3100 * GB), device: "/dev/sdb1" },
      ]),
      databaseBytes: 10 * GB,
      filesBytes: 7 * GB,
      backups,
    });
    expect(u.disks.map((d) => d.label)).toEqual(["data", "backups"]);
    const data = u.disks.find((d) => d.label === "data");
    const hdd = u.disks.find((d) => d.label === "backups");
    expect(data?.categories.map((c) => c.key)).toEqual([
      "database",
      "files",
      "images",
      "buildCache",
    ]);
    expect(data?.otherBytes).toBe(30 * GB);
    expect(hdd?.categories.map((c) => [c.key, c.bytes])).toEqual([
      ["backups", 21 * GB],
    ]);
    expect(hdd?.otherBytes).toBe(879 * GB);
    // The same dir on data's filesystem: one disk, the copies on data.
    const same = composeStorageUsage({
      host: host([
        { ...disk("data", 62 * GB, 18 * GB), device: "/dev/sda1" },
        { ...disk("backups", 62 * GB, 18 * GB), device: "/dev/sda1" },
      ]),
      databaseBytes: 10 * GB,
      filesBytes: 7 * GB,
      backups,
    });
    expect(same.disks.map((d) => d.label)).toEqual(["data"]);
    expect(same.disks[0].categories.map((c) => c.key)).toContain("backups");
  });

  it("one filesystem: every category on data", () => {
    const u = composeStorageUsage({
      // Docker's root on the same filesystem: the host lists it twice.
      host: host([
        disk("data", 62 * GB, 18 * GB),
        disk("docker", 62 * GB, 18 * GB),
      ]),
      databaseBytes: 10 * GB,
      filesBytes: 7 * GB,
      backups,
    });
    expect(u.disks.map((d) => d.label)).toEqual(["data"]);
    expect(u.disks[0].categories.map((c) => c.key)).toEqual([
      "database",
      "files",
      "backups",
      "images",
      "buildCache",
    ]);
    expect(u.disks[0].otherBytes).toBe(9 * GB);
  });

  it("a category not measured is null, and its disk has no other", () => {
    const u = composeStorageUsage({
      host: host([disk("data", 62 * GB, 18 * GB)]),
      databaseBytes: null,
      filesBytes: 7 * GB,
      backups: null,
    });
    const d = u.disks[0];
    expect(d.categories.find((c) => c.key === "backups")?.bytes).toBeNull();
    expect(d.categories.find((c) => c.key === "database")?.bytes).toBeNull();
    expect(d.otherBytes).toBeNull();
  });

  it("the host's readings absent or unreadable: no disk, said as such", () => {
    for (const h of [
      { read: "absent" as const },
      { read: "unreadable" as const, error: "bad" },
    ]) {
      const u = composeStorageUsage({
        host: h,
        databaseBytes: 1,
        filesBytes: 1,
        backups,
      });
      expect(u.hostRead).toBe(h.read);
      expect(u.disks).toEqual([]);
    }
  });
});

describe("parseBackupUsage", () => {
  it("reads the loop's file; a value it cannot read is null; another version is no file", () => {
    expect(
      parseBackupUsage({
        version: 1,
        sampledAt: AT,
        dumpsBytes: 5,
        mirrorBytes: null,
        cacheBytes: "x",
      })
    ).toEqual({
      sampledAt: AT,
      dumpsBytes: 5,
      mirrorBytes: null,
      cacheBytes: null,
    });
    expect(parseBackupUsage({ version: 2, dumpsBytes: 5 })).toBeNull();
    expect(parseBackupUsage("nope")).toBeNull();
  });
});
