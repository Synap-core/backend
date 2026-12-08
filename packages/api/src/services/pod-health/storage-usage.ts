/**
 * What fills the pod's disks, by category, for pod admin's Storage page
 * (design 427051bd §6, ui-design 2b7e9075). Nothing here walks a directory:
 * each figure comes from the place that already knows it.
 *
 *   database      Postgres's own size (`pg_database_size`, pod readings)
 *   files         what the pod stored in its file storage, as it records
 *                 it (the sum of `documents.size` with a storage key)
 *   backups       the local backup copies (dumps, the files' staging copy,
 *                 restic's cache), measured by the backup loop that wrote
 *                 them (`backups/postgres/.usage.json`, pgdata-safety.sh)
 *   images        every image layer Docker holds (heal sampler, hourly)
 *   buildCache    Docker's build cache (heal sampler, hourly)
 *
 * Each category sits on a disk: the backups on their own disk when the host
 * reports one (`backups`, a second disk mounted at backups/postgres), else
 * beside the deploy dir (`data`); Docker's volumes, images and cache under
 * Docker's root (`docker`); the same disk when the host names them one
 * filesystem (`mergedLabels`).
 * `other` is a disk's used bytes less its categories, only when every one of
 * them was measured (never a guess). A figure that could not be read is
 * `null` ("not measured"), never 0.
 */

import { readFile } from "node:fs/promises";
import { createLogger } from "@synap-core/core";
import { db, drizzleSql } from "@synap/database";
import {
  HOST_RESOURCES_PATH,
  readHostResources,
  type HostReadingsRead,
} from "./host-readings.js";
import { readPodOwnReadings } from "./pod-readings.js";

const logger = createLogger({ module: "pod-storage-usage" });

/** Where the backup loop writes what its copies take (the read-only deploy mount). */
export const BACKUP_USAGE_PATH =
  process.env.SYNAP_BACKUP_USAGE_PATH ||
  "/opt/synap/deploy/backups/postgres/.usage.json";

export type StorageCategoryKey =
  "database" | "files" | "backups" | "images" | "buildCache";

export interface StorageCategory {
  key: StorageCategoryKey;
  /** null = not measured (never 0 for unknown). */
  bytes: number | null;
  /** For backups: the dumps, the staging copy and the cache. */
  parts?: Array<{ key: "dumps" | "mirror" | "cache"; bytes: number | null }>;
  /** When it was measured, when the source says. */
  sampledAt: string | null;
}

export interface StorageDisk {
  label: string;
  totalBytes: number | null;
  usedBytes: number | null;
  availBytes: number | null;
  categories: StorageCategory[];
  /** Used less the categories, when every one was measured; else null. */
  otherBytes: number | null;
}

export interface StorageUsage {
  /** The host's readings: fresh, stale, unreadable or absent (as health reads them). */
  hostRead: HostReadingsRead["read"];
  hostSampledAt: string | null;
  disks: StorageDisk[];
}

export interface BackupUsage {
  sampledAt: string | null;
  dumpsBytes: number | null;
  mirrorBytes: number | null;
  cacheBytes: number | null;
}

const nonNegative = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** The backup loop's file, tolerant: a value it cannot read is null. */
export function parseBackupUsage(raw: unknown): BackupUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return null;
  return {
    sampledAt:
      typeof r.sampledAt === "string" ? r.sampledAt.slice(0, 40) : null,
    dumpsBytes: nonNegative(r.dumpsBytes),
    mirrorBytes: nonNegative(r.mirrorBytes),
    cacheBytes: nonNegative(r.cacheBytes),
  };
}

export interface StorageUsageInput {
  host: HostReadingsRead;
  databaseBytes: number | null;
  filesBytes: number | null;
  backups: BackupUsage | null;
}

const sumOrNull = (xs: Array<number | null>): number | null =>
  xs.some((x) => x === null)
    ? null
    : (xs as number[]).reduce((a, b) => a + b, 0);

/** Pure: the categories on the disks the host reports. */
export function composeStorageUsage(input: StorageUsageInput): StorageUsage {
  if (input.host.read !== "ok") {
    return { hostRead: input.host.read, hostSampledAt: null, disks: [] };
  }
  const r = input.host.resources;
  const labels = new Set(r.disks.map((d) => d.label));
  const dockerOn =
    labels.has("docker") && !r.mergedLabels.includes("docker")
      ? "docker"
      : "data";
  // The backup copies sit on their own disk when the host reports one (a
  // second disk mounted at backups/postgres); on the deploy dir's filesystem
  // (merged, or not reported) they are data's.
  const backupsOn =
    labels.has("backups") && !r.mergedLabels.includes("backups")
      ? "backups"
      : "data";
  const docker = r.docker;
  const b = input.backups;
  const categories: Array<{ disk: string; c: StorageCategory }> = [
    {
      disk: dockerOn,
      c: { key: "database", bytes: input.databaseBytes, sampledAt: null },
    },
    {
      disk: dockerOn,
      c: { key: "files", bytes: input.filesBytes, sampledAt: null },
    },
    {
      disk: backupsOn,
      c: {
        key: "backups",
        bytes: b
          ? sumOrNull([b.dumpsBytes, b.mirrorBytes, b.cacheBytes])
          : null,
        parts: [
          { key: "dumps", bytes: b?.dumpsBytes ?? null },
          { key: "mirror", bytes: b?.mirrorBytes ?? null },
          { key: "cache", bytes: b?.cacheBytes ?? null },
        ],
        sampledAt: b?.sampledAt ?? null,
      },
    },
    {
      disk: dockerOn,
      c: {
        key: "images",
        bytes: docker?.imagesBytes ?? null,
        sampledAt: docker?.sampledAt ?? null,
      },
    },
    {
      disk: dockerOn,
      c: {
        key: "buildCache",
        bytes: docker?.buildCacheBytes ?? null,
        sampledAt: docker?.sampledAt ?? null,
      },
    },
  ];
  const disks: StorageDisk[] = r.disks.map((d) => {
    const mine = categories.filter((x) => x.disk === d.label).map((x) => x.c);
    const known = sumOrNull(mine.map((c) => c.bytes));
    return {
      label: d.label,
      totalBytes: d.totalBytes,
      usedBytes: d.usedBytes,
      availBytes: d.availBytes,
      categories: mine,
      otherBytes:
        known !== null && d.usedBytes !== null && d.usedBytes >= known
          ? d.usedBytes - known
          : null,
    };
  });
  return { hostRead: "ok", hostSampledAt: r.sampledAt, disks };
}

async function filesBytes(): Promise<number | null> {
  try {
    const rows = (await db.execute(drizzleSql`
      SELECT COALESCE(SUM(size), 0)::bigint AS bytes
        FROM documents
       WHERE storage_key IS NOT NULL
    `)) as unknown as Array<{ bytes: number | string }>;
    const bytes = Number(rows[0]?.bytes);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch (err) {
    logger.warn({ err }, "Could not read the stored files' size");
    return null;
  }
}

async function backupUsage(path: string): Promise<BackupUsage | null> {
  try {
    return parseBackupUsage(JSON.parse(await readFile(path, "utf-8")));
  } catch (err) {
    if ((err as { code?: unknown })?.code !== "ENOENT") {
      logger.warn({ err }, "Could not read the backup copies' size");
    }
    return null;
  }
}

/** Every source, read together; a source that fails is null, never 0. */
export async function readStorageUsage(): Promise<StorageUsage> {
  const [host, pod, files, backups] = await Promise.all([
    readHostResources(HOST_RESOURCES_PATH),
    readPodOwnReadings(),
    filesBytes(),
    backupUsage(BACKUP_USAGE_PATH),
  ]);
  return composeStorageUsage({
    host,
    databaseBytes: pod.databaseSizeBytes,
    filesBytes: files,
    backups,
  });
}
