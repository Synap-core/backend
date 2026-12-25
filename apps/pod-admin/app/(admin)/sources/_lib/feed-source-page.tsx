"use client";

/**
 * The page of ONE feed (`/sources/<id>` of a `source_config` row): an older
 * pod-level feed poller. An Object page: its name, ONE state chip, the facts
 * of its `sourceConfigs.list` row, "Test connection" (shows exactly what the
 * probe returned) and Remove. It used to open a drawer from the list, and the
 * connection page ("not yours") when linked to.
 *
 * The doors are pod admin's (`sourceConfigs.*`): another member is told so,
 * never shown a blank. A read that failed says so with Try again.
 */

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import {
  AlertTriangle,
  CheckCircle2,
  MoreHorizontal,
  Plug,
} from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import {
  formatRelative,
  formatTimestamp,
  readableError,
} from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ObjectPage } from "../../../_lib/object/object-page";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { ConfirmModal } from "../../components/confirm-modal";
import { SectionCard } from "../../components/section-card";
import { StopNote } from "../../components/stop-note";
import { useConsoleRole } from "../../components/side-nav-role";
import { SOURCE_CATALOGS } from "./copy";
import { SERVICE_PAGE_CATALOGS } from "./service-page-copy";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import {
  lastTestLine,
  scopeLabel,
  testCouldNotRun,
  testOutcome,
  type SourceConfigRow,
  type TestOutcome,
} from "./source-config-model";
import { toneOfState, type CardState } from "./source-list-model";

export function FeedSourcePage({
  id,
  state,
  serviceCrumb,
  extras,
}: {
  id: string;
  /** The connection page's shared sections (last used, what uses it). */
  extras?: ReactNode;
  /** The service step of the breadcrumb; null = it names no service. */
  serviceCrumb: Crumb | null;
  /** Its state from the `connectors.sources` row. */
  state: CardState;
}) {
  const t = useT(SOURCE_CATALOGS);
  const tPage = useT(SERVICE_PAGE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const isAdmin = useConsoleRole() === "admin";
  const configs = trpc.sourceConfigs.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
    enabled: isAdmin,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const [removing, setRemoving] = useState(false);
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  useEffect(() => setOutcome(null), [id]);

  const refresh = () => {
    void utils.sourceConfigs.list.invalidate();
    void utils.connectors.sources.invalidate();
  };
  const test = trpc.sourceConfigs.testConnection.useMutation({
    onSuccess: (res) => {
      setOutcome(testOutcome(res, t));
      // The probe persisted its verdict on the row: re-read it.
      refresh();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      setOutcome(testCouldNotRun(err.message, t));
    },
  });
  const remove = trpc.sourceConfigs.delete.useMutation({
    onSuccess: () => {
      setRemoving(false);
      addToast({ title: tPage("feed.removed"), color: "default" });
      refresh();
      router.push(navHref("sources"));
    },
    onError: (err) => {
      setRemoving(false);
      addToast({
        title: tPage("feed.removeFailed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  const row = ((configs.data ?? []) as SourceConfigRow[]).find(
    (c) => c.id === id
  );
  const crumbs = [{ label: navWord("sources"), href: navHref("sources") }];

  if (isAdmin && configs.isLoading) return <PageFallback />;
  if (!isAdmin || configs.isError || !row) {
    // A member cannot read a pod-level feed; a failed read is not "gone".
    const message = !isAdmin
      ? tPage("feed.adminOnly")
      : configs.isError
        ? tPage("failed")
        : tPage("notFound.body");
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: tPage(configs.isError ? "failed" : "notFound.title"),
            breadcrumb: [...crumbs, { label: tPage("notFound.title") }],
          }}
        >
          {configs.isError ? (
            <ResourceRowError
              message={message}
              onRetry={() => void configs.refetch()}
            />
          ) : (
            <StopNote
              icon={Plug}
              title={tPage("notFound.title")}
              body={message}
            />
          )}
        </ObjectPage>
      </PageShell>
    );
  }

  const spaceName =
    (spaces.data ?? []).find((s) => s.id === row.workspaceId)?.name ?? null;
  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          mark: <ServiceMark service={row.providerType} size={32} decorative />,
          title: row.name,
          summary: tPage("feed.summary"),
          status: {
            kind: toneOfState(state),
            label: tList(`state.${state}`),
          },
          overflow: (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={tPage("feed.more")}
                  title={tPage("feed.more")}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={tPage("feed.more")}>
                <DropdownItem
                  key="remove"
                  className="text-danger"
                  color="danger"
                  onPress={() => setRemoving(true)}
                >
                  {tPage("feed.remove")}
                </DropdownItem>
              </DropdownMenu>
            </Dropdown>
          ),
          breadcrumb: [
            ...crumbs,
            ...(serviceCrumb ? [serviceCrumb] : []),
            { label: row.name },
          ],
        }}
        facts={[
          {
            label: t("fact.provider"),
            value: resolveServiceName(row.providerType),
          },
          { label: t("fact.scope"), value: scopeLabel(row, spaceName, t) },
          {
            label: t("fact.lastTest"),
            value: lastTestLine(row, formatRelative(row.lastTestedAt), t),
          },
          ...(row.createdAt
            ? [
                {
                  label: t("fact.created"),
                  value: formatTimestamp(row.createdAt),
                },
              ]
            : []),
        ]}
        advanced={{ ids: [{ label: t("fact.id"), value: row.id }] }}
      >
        <ConfirmModal
          isOpen={removing}
          onClose={() => setRemoving(false)}
          onConfirm={() => remove.mutate({ id: row.id })}
          title={tPage("feed.removeTitle", { name: row.name })}
          consequence={tPage("feed.removeConsequence")}
          confirmLabel={tPage("feed.removeConfirm")}
          isPending={remove.isPending}
        />
        {row.description ? (
          <p className="text-[12.5px] leading-relaxed text-foreground/65">
            {row.description}
          </p>
        ) : null}
        <SectionCard title={t("test.title")} hint={t("test.hint")}>
          <div className="flex flex-col gap-3">
            <div>
              <Button
                size="sm"
                radius="md"
                variant="flat"
                isLoading={test.isPending}
                onPress={() => test.mutate({ id: row.id })}
              >
                {test.isPending ? t("test.running") : t("test.button")}
              </Button>
            </div>
            {outcome && (
              <p
                role="status"
                className={[
                  "flex items-start gap-2 text-[12.5px] leading-relaxed",
                  outcome.kind === "ok"
                    ? "text-status-healthy"
                    : "text-status-down",
                ].join(" ")}
              >
                {outcome.kind === "ok" ? (
                  <CheckCircle2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    strokeWidth={2}
                    aria-hidden
                  />
                ) : (
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    strokeWidth={2}
                    aria-hidden
                  />
                )}
                <span>{outcome.message}</span>
              </p>
            )}
          </div>
        </SectionCard>
        {extras}
      </ObjectPage>
    </PageShell>
  );
}
