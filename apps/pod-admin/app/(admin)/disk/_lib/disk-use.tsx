"use client";

/**
 * Storage › What uses the disk (ui-design 2b7e9075, variant A): per disk, one
 * bar and one row per category, then what is left ("System and other"), from
 * `podHealth.storage`. A category not measured says so, never 0; "other" is
 * shown only when every category of its disk was measured. A failed read is
 * the failure with Retry; a host that reports no disk says so.
 */
import { useT } from "../../../../lib/i18n/locale-provider";
import { humanizeBytes } from "../../../../lib/format";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { STORAGE_CATALOGS } from "./copy";

type Key = "database" | "files" | "backups" | "images" | "buildCache";

/** The slice of `podHealth.storage` this section reads. */
export interface StorageUsageLike {
  hostRead: "ok" | "absent" | "unreadable";
  disks: Array<{
    label: string;
    totalBytes: number | null;
    usedBytes: number | null;
    availBytes: number | null;
    otherBytes: number | null;
    categories: Array<{
      key: Key;
      bytes: number | null;
      parts?: Array<{
        key: "dumps" | "mirror" | "cache";
        bytes: number | null;
      }>;
    }>;
  }>;
}

export type DiskUseState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "ready"; usage: StorageUsageLike };

/** One neutral step per category, darkest first (no status colour on data). */
const SHADES = [
  "bg-foreground/70",
  "bg-foreground/55",
  "bg-foreground/40",
  "bg-foreground/28",
  "bg-foreground/18",
  "bg-foreground/10",
];

export function DiskUseSection({ state }: { state: DiskUseState }) {
  const t = useT(STORAGE_CATALOGS);
  const size = (n: number | null) => (n === null ? null : humanizeBytes(n));
  const diskName = (label: string) =>
    label === "data"
      ? t("use.disk.data")
      : label === "docker"
        ? t("use.disk.docker")
        : label === "backups"
          ? t("use.disk.backups")
          : t("use.disk.other", { label });

  let body;
  if (state.kind === "loading") body = <ResourceRowSkeleton count={4} />;
  else if (state.kind === "failed")
    body = (
      <ResourceRowError
        message={t("use.read.failed")}
        onRetry={state.onRetry}
      />
    );
  else if (state.usage.hostRead !== "ok" || state.usage.disks.length === 0)
    body = (
      <p className="text-small text-foreground/70" data-testid="disk-use-none">
        {state.usage.hostRead === "unreadable"
          ? t("use.unreadable")
          : t("use.absent")}
      </p>
    );
  else
    body = (
      <div className="flex flex-col gap-6">
        {state.usage.disks.map((d) => {
          const rows = [
            ...d.categories.map((c) => ({
              key: c.key as Key | "other",
              name: t(`use.cat.${c.key}`),
              bytes: c.bytes,
              sub:
                c.key === "backups" && c.parts && c.bytes !== null
                  ? t("use.part.backups", {
                      dumps: size(c.parts[0]?.bytes ?? null) ?? "—",
                      mirror: size(c.parts[1]?.bytes ?? null) ?? "—",
                      cache: size(c.parts[2]?.bytes ?? null) ?? "—",
                    })
                  : null,
            })),
            {
              key: "other" as const,
              name: t("use.cat.other"),
              bytes: d.otherBytes,
              sub: d.otherBytes === null ? t("use.otherUnknown") : null,
            },
          ];
          const total = d.totalBytes ?? 0;
          return (
            <section
              key={d.label}
              aria-label={diskName(d.label)}
              className="flex flex-col gap-3"
              data-testid={`disk-use-${d.label}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-small font-medium text-foreground">
                  {diskName(d.label)}
                </p>
                {d.usedBytes !== null &&
                  d.totalBytes !== null &&
                  d.availBytes !== null && (
                    <p className="text-[12px] text-foreground/65">
                      {t("use.disk.line", {
                        used: humanizeBytes(d.usedBytes),
                        total: humanizeBytes(d.totalBytes),
                        free: humanizeBytes(d.availBytes),
                      })}
                    </p>
                  )}
              </div>
              {total > 0 && (
                <div
                  className="flex h-3 overflow-hidden rounded-md border border-foreground/10"
                  aria-hidden="true"
                >
                  {rows.map((r, i) =>
                    r.bytes !== null && r.bytes > 0 ? (
                      <span
                        key={r.key}
                        className={`${SHADES[i % SHADES.length]} h-full border-r border-background`}
                        style={{ width: `${(r.bytes / total) * 100}%` }}
                      />
                    ) : null
                  )}
                </div>
              )}
              <ul className="flex flex-col divide-y divide-foreground/[0.05]">
                {rows.map((r, i) => (
                  <li
                    key={r.key}
                    className="flex items-center gap-3 py-2"
                    data-testid={`disk-use-row-${r.key}`}
                  >
                    <span
                      className={`h-3 w-3 shrink-0 rounded-sm ${SHADES[i % SHADES.length]}`}
                      aria-hidden="true"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-small text-foreground">
                        {r.name}
                      </span>
                      {r.sub && (
                        <span className="text-[12px] text-foreground/65">
                          {r.sub}
                        </span>
                      )}
                    </span>
                    <span className="text-small tabular-nums text-foreground/85">
                      {r.bytes === null
                        ? t("use.notMeasured")
                        : humanizeBytes(r.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    );
  return (
    <SectionCard title={t("use.title")} hint={t("use.hint")}>
      {body}
    </SectionCard>
  );
}
