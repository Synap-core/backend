"use client";

/**
 * The trail of one feed row, in the Source page's rail (it replaces the rail
 * while open: one side at a time). What the item was, how it came in, what
 * it became and where, each a door; for a row a sync run wrote, what else was
 * made from it (`connectors.sourceFeedTrail`).
 */

import Link from "next/link";
import { ObjectPageLink } from "../../../_lib/beside/beside-door";
import type { ReactNode } from "react";
import { Button } from "@heroui/react";
import { ArrowUpRight, X } from "lucide-react";
import {
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { StatusDot } from "../../components/status-pill";
import { SOURCE_CATALOGS } from "./source-copy";
import {
  hasTrail,
  outcomeTone,
  skipWhyWords,
  type FeedRowInput,
  type SkipWhy,
} from "./source-page-model";

type Landed = NonNullable<FeedRowInput["landed"]>;

/** A landed record as a door to its page; a record no longer there says so. */
export function LandedDoor({ landed }: { landed: Landed }) {
  const t = useT(SOURCE_CATALOGS);
  const name =
    landed.title ?? resolveObjectNoun(landed.profileSlug ?? landed.type);
  const href = landed.gone
    ? null
    : objectPage(landed.type === "channel" ? "channel" : "entity", landed.id);
  if (!href) {
    return (
      <span className="text-foreground/85">
        {name}
        {landed.gone && (
          <span className="text-foreground/65"> · {t("feed.gone")}</span>
        )}
      </span>
    );
  }
  // A room the record landed in opens beside first (`ObjectPageLink`).
  return (
    <ObjectPageLink
      href={href}
      className="font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {name}
    </ObjectPageLink>
  );
}

export function SourceTrailPanel({
  connectionId,
  row,
  title,
  skipReason,
  spaceName,
  onClose,
}: {
  connectionId: string;
  row: FeedRowInput;
  /** The row's title, as the feed shows it. */
  title: string;
  /** Why an item was skipped (`skipWhy`). */
  skipReason: (reason: string) => SkipWhy;
  spaceName: (workspaceId: string | null) => string;
  onClose: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const service = resolveServiceName(row.item.provider);
  const trail = trpc.connectors.sourceFeedTrail.useQuery(
    { connectionId, eventId: row.id, at: row.at },
    { enabled: hasTrail(row), staleTime: 60_000, retry: false }
  );

  return (
    <section aria-label={t("trail.title")} className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="break-words font-heading text-[16px] font-medium text-foreground">
            {title}
          </h2>
          <p className="text-[12px] text-foreground/65">
            {row.kind ? `${resolveObjectNoun(row.kind)} · ` : ""}
            {formatRelative(row.at)}
          </p>
          {row.item.url && (
            <a
              href={row.item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[12px] font-medium text-primary underline-offset-2 hover:underline"
            >
              {t("trail.openIn", { service })}
              <ArrowUpRight className="h-3 w-3" aria-hidden />
            </a>
          )}
        </div>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("trail.close")}
          title={t("trail.close")}
          onPress={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>

      <ol className="flex flex-col gap-3">
        <TrailStep tone="healthy" head={t("trail.cameIn")}>
          {t(`trail.via.${row.via}`)}
        </TrailStep>
        <TrailStep
          tone={outcomeTone(row.outcome)}
          head={resolveStatusLabel(row.outcome)}
        >
          {row.outcome === "skipped" ? (
            row.reason ? (
              skipWhyWords(skipReason(row.reason), t)
            ) : null
          ) : row.outcome === "waiting" ? (
            <span className="flex flex-col items-start gap-1">
              {row.waitingItems != null && (
                <span>{t("feed.waitingItems", { n: row.waitingItems })}</span>
              )}
              {row.proposalId && (
                <Link
                  href={navHref("review", { focus: row.proposalId })}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  {t("trail.review")}
                </Link>
              )}
            </span>
          ) : row.landed ? (
            <span className="flex flex-col gap-0.5">
              <LandedDoor landed={row.landed} />
              <span>
                {t("feed.landedIn", {
                  noun: resolveObjectNoun(
                    row.landed.profileSlug ?? row.landed.type
                  ),
                  space: spaceName(row.landed.workspaceId),
                })}
                {row.extractedFrom ? ` · ${t("feed.extracted")}` : ""}
              </span>
            </span>
          ) : null}
        </TrailStep>
      </ol>

      {hasTrail(row) && (
        <div className="flex flex-col gap-2">
          <h3 className="text-[11px] font-medium uppercase tracking-[0.04em] text-foreground/65">
            {t("trail.extracted")}
          </h3>
          {trail.isLoading ? (
            <ResourceRowSkeleton count={2} />
          ) : trail.isError ? (
            <ResourceRowError
              message={t("trail.failed")}
              onRetry={() => void trail.refetch()}
            />
          ) : trail.data && trail.data.extracted.length > 0 ? (
            <>
              <ul className="flex flex-col gap-2">
                {trail.data.extracted.map((step) => (
                  <li
                    key={step.eventId}
                    className="flex items-start gap-2 text-[12.5px] text-foreground/65"
                  >
                    <span className="mt-1">
                      <StatusDot
                        kind={outcomeTone(step.outcome)}
                        label={resolveStatusLabel(step.outcome)}
                      />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span>
                        {resolveStatusLabel(step.outcome)}{" "}
                        <LandedDoor landed={step.landed} />
                      </span>
                      <span>
                        {t("feed.landedIn", {
                          noun: resolveObjectNoun(
                            step.landed.profileSlug ?? step.landed.type
                          ),
                          space: spaceName(step.landed.workspaceId),
                        })}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              {trail.data.edges.length > 0 && (
                <p className="text-[12px] text-foreground/65">
                  {t("trail.links", { n: trail.data.edges.length })}
                </p>
              )}
              {trail.data.truncated && (
                <p className="text-[12px] text-foreground/65">
                  {t("trail.truncated")}
                </p>
              )}
            </>
          ) : (
            <p className="text-[12.5px] text-foreground/65">
              {t("trail.nothingMore")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function TrailStep({
  tone,
  head,
  children,
}: {
  tone: ReturnType<typeof outcomeTone>;
  head: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2">
      <span className="mt-1.5">
        <StatusDot kind={tone} label={head} />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5 text-[12.5px] text-foreground/65">
        <span className="font-medium text-foreground">{head}</span>
        {children}
      </div>
    </li>
  );
}
