"use client";

/**
 * "What came in" on a webhook source's page: ONE job, what this source
 * received and what happened to it. One state at a time
 * (`deliveriesBody`), one outcome mark per row, the row anatomy of the
 * connection page's feed (ResourceRow, status mark, a subline).
 */

import Link from "next/link";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ListCard } from "../../components/list-page";
import { ResourceRow, ResourceRowError } from "../../components/resource-row";
import {
  arrivalView,
  deliveriesBody,
  deliveryDetail,
  deliveryMark,
  deliveryTitle,
  type DeliveryInput,
} from "./webhook-deliveries-model";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";

const PAGE = 20;

export function WebhookDeliveries({
  sourceId,
  workspaceId,
  canRead,
  active,
}: {
  sourceId: string;
  workspaceId: string | null;
  /** A pod admin on a source with a space: the door's own condition. */
  canRead: boolean;
  active: boolean;
}) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const feed = trpc.integrations.adminListInboundDeliveries.useInfiniteQuery(
    { id: sourceId, workspaceId: workspaceId ?? "", limit: PAGE },
    {
      enabled: canRead && !!workspaceId,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      staleTime: 15_000,
      retry: false,
    }
  );
  const rows: DeliveryInput[] = (feed.data?.pages ?? []).flatMap((p) => p.rows);
  const body = deliveriesBody({
    canRead,
    isLoading: feed.isLoading,
    isError: feed.isError,
    rowCount: rows.length,
  });

  if (body === "admin_only") {
    return (
      <p className="type-meta text-foreground/65">
        {t("deliveries.adminOnly")}
      </p>
    );
  }

  return (
    <ListCard
      title={t("deliveries.title")}
      hint={t("deliveries.hint")}
      loading={body === "loading"}
      isError={body === "failed"}
      onRetry={() => void feed.refetch()}
      errorMessage={t("deliveries.failed")}
      rowCount={rows.length}
      emptyMessage={t("deliveries.empty")}
      above={
        !active ? (
          <p className="type-meta mb-2 text-foreground/65">
            {t("deliveries.pausedNote")}
          </p>
        ) : null
      }
      pagination={{
        kind: "more",
        hasNext: !!feed.hasNextPage && !feed.isError,
        isFetchingNext: feed.isFetchingNextPage,
        onLoadMore: () => void feed.fetchNextPage(),
      }}
      footer={
        feed.isError && rows.length > 0 ? (
          <ResourceRowError
            message={t("deliveries.nextFailed")}
            onRetry={() => void feed.fetchNextPage()}
          />
        ) : null
      }
    >
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {rows.map((row) => {
          const mark = deliveryMark(row.state);
          return (
            <ResourceRow
              key={row.id}
              wrap
              primary={deliveryTitle(row.event, t("deliveries.noEvent"))}
              secondary={<DeliveryLine row={row} />}
              status={{ kind: mark.tone, label: t(mark.labelKey) }}
            />
          );
        })}
      </div>
    </ListCard>
  );
}

/** Under a row's title: when it arrived, then what became of it. */
function DeliveryLine({ row }: { row: DeliveryInput }) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const detail = deliveryDetail(row);
  const when = formatRelative(row.receivedAt);
  const arrival = arrivalView(row.arrival);
  const became =
    row.arrival && row.arrival.kind === "fact"
      ? t(
          row.arrival.duplicate
            ? "deliveries.arrival.factAgain"
            : "deliveries.arrival.fact",
          {
            type: humanizeToken(row.arrival.type),
            subject: row.arrival.subjectRef,
          }
        )
      : arrival === "none"
        ? null
        : t(`deliveries.arrival.${arrival}`);
  if (became && detail.kind === "none")
    return (
      <span>
        {when} · {became}
      </span>
    );
  switch (detail.kind) {
    case "none":
      return <span>{when}</span>;
    case "retry":
      return (
        <span>
          {when} ·{" "}
          {detail.nextTryAt
            ? t("deliveries.retry", {
                attempts: detail.attempts,
                when: formatRelative(detail.nextTryAt),
              })
            : t("deliveries.retryNoDate", { attempts: detail.attempts })}
        </span>
      );
    case "error":
      return (
        <span>
          {when} ·{" "}
          {detail.message
            ? t("deliveries.error", { message: detail.message })
            : t("deliveries.errorNoMessage")}
        </span>
      );
    case "no_rule":
      return (
        <span>
          {when} · {t("deliveries.noRule")}
          {detail.message ? ` (${detail.message})` : ""}{" "}
          <Link
            href={navHref("automations")}
            className="underline underline-offset-2"
          >
            {t("deliveries.rules")}
          </Link>
        </span>
      );
  }
}
