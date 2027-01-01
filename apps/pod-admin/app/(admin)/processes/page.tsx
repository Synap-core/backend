"use client";

/**
 * Processes — every line of work on the pod (a playbook seen whole), and how
 * it is doing. Replaces Templates (`/templates` redirects here).
 *
 * Rows are `playbooks.processes()`, the pod's ONE process list
 * (`@synap-core/types/processes` `ProcessSummary`: health, run counts, needs),
 * archived ones left out. A row opens `/processes/[id]`; authoring is not on
 * this page. Automations, folded into this nav item, are always one
 * door away ("All automations" in the header); the ACTIVE ones that belong
 * to no process (the read's `automationsOutsideProcess`, membership decided
 * once on the pod) are counted under the list, a door to
 * `/automations?process=outside`, which opens on the same Active filter.
 * Filters live in the URL (`?space=`, `?health=`), like Automations.
 * `?focus=<playbookId>` is received by the row wrappers.
 */

import { Workflow, Building2, Circle, Globe } from "lucide-react";
import { Button } from "@heroui/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import {
  PROCESS_HEALTH_REASONS,
  processHealthNeedsAttention,
  type ProcessHealthReason,
} from "@synap-core/types/processes";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { navHref, objectHrefFor } from "../../../lib/console-nav";
import { navWord } from "../components/copy";
import { useConsoleRole } from "../components/side-nav-role";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { PageFallback, PageShell } from "../components/page-header";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../components/list-page";
import { statusOption } from "../components/filter-options";
import { ResourceRow } from "../components/resource-row";
import { useFocusRow } from "../components/use-focus-row";
import { filterBySearch } from "../components/list-search";
import { ListSearch, useDebouncedQuery } from "../components/list-search-box";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { ruleIsActive } from "../automations/_lib/rule-rows";
import { CATALOGS } from "./_lib/copy";
import {
  countDoors,
  healthFilterOptions,
  processHealthPill,
  sayWith,
  spaceWords,
} from "./_lib/process-page";
import { FindInMarketplace } from "../marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

/** The space filter's id for a process that belongs to no space. */
const NO_SPACE = "no-space";
/** "Needs attention" (the leaf's attention states), or one health reason. */
type HealthFilter = "attention" | ProcessHealthReason;

function healthFilterOf(raw: string | null): HealthFilter | null {
  if (raw === "attention") return raw;
  return (PROCESS_HEALTH_REASONS as readonly string[]).includes(raw ?? "")
    ? (raw as ProcessHealthReason)
    : null;
}

export default function ProcessesPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <ProcessesInner />
    </Suspense>
  );
}

function ProcessesInner() {
  const router = useRouter();
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const say = sayWith(t);
  const search = useDebouncedQuery();
  const searchParams = useSearchParams();
  const space = searchParams.get("space");
  const health = healthFilterOf(searchParams.get("health"));
  const list = trpc.playbooks.processes.useQuery({}, { staleTime: 30_000 });
  // Space names: every space for a pod admin, the member's own spaces for a
  // member (`workspaces.list`, Lane M); the rows are floored either way.
  const role = useConsoleRole();
  const isAdmin = role === "admin";
  const adminSpaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
    enabled: isAdmin,
  });
  const memberSpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: !isAdmin,
  });
  const spaces = isAdmin ? adminSpaces : memberSpaces;
  useReauthOnUnauthorized(list.error);
  const isAuthRedirecting = list.error?.data?.code === "UNAUTHORIZED";

  const rows = useMemo(
    () => (list.data?.processes ?? []).filter((p) => p.status !== "archived"),
    [list.data]
  );
  // null = that read failed (never "none"); undefined = still loading. The
  // footer counts the active ones: /automations opens on its Active filter.
  const outside = list.data?.automationsOutsideProcess;
  const outsideActive = outside?.filter(ruleIsActive).length ?? 0;
  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string | null) => {
      const w = spaceWords(id, byId, spaces.isError);
      return typeof w === "string" ? w : t(w.key);
    };
  }, [spaces.data, spaces.isError, t]);

  const shownRows = useMemo(
    () =>
      filterBySearch(
        rows.filter((p) => {
          if (space !== null && (p.workspaceId ?? NO_SPACE) !== space)
            return false;
          if (health === "attention")
            return processHealthNeedsAttention(p.health);
          return health === null || p.health.reason === health;
        }),
        search.query,
        (p) => [p.name, spaceName(p.workspaceId)]
      ),
    [rows, search.query, spaceName, space, health]
  );
  const spaceOptions = useMemo(() => {
    const ids = [...new Set(rows.map((p) => p.workspaceId ?? NO_SPACE))];
    return ids.map((id) => ({
      id,
      label: spaceName(id === NO_SPACE ? null : id),
      icon: id === NO_SPACE ? Globe : Building2,
      count: rows.filter((p) => (p.workspaceId ?? NO_SPACE) === id).length,
    }));
  }, [rows, spaceName]);

  const loading = list.isLoading || isAuthRedirecting;
  useFocusRow({ ready: !loading });

  return (
    <PageShell>
      <PageHeader
        title={navWord("processes")}
        description={t("list.description")}
        actions={
          <>
            <FindInMarketplace
              kind="template"
              label={t("list.find")}
              reads={() => [getQueryKey(trpc.playbooks.processes)]}
            />
            <Button
              as={Link}
              href={navHref("automations")}
              size="sm"
              variant="flat"
              radius="md"
            >
              {t("list.allAutomations")}
            </Button>
          </>
        }
      />

      <ListToolbar
        search={
          <ListSearch
            value={search.input}
            onChange={search.setInput}
            label={t("list.search")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip
              label={resolveObjectNoun("workspace")}
              allLabel={t("list.filter.allSpaces")}
              param="space"
              value={space}
              options={spaceOptions}
            />
            <FilterChip<HealthFilter>
              label={t("list.filter.health")}
              allLabel={t("list.filter.anyHealth")}
              param="health"
              value={health}
              options={[
                statusOption("attention", {
                  label: t("list.filter.attention"),
                }),
                // The healths the rows are in, in the pill's own words.
                ...healthFilterOptions(
                  rows.map((p) => p.health),
                  locale
                ).map((o) => ({ ...o, icon: Circle })),
              ]}
            />
          </>
        }
      />

      <ListCard
        title={navWord("processes")}
        hint={t("list.hint")}
        count={shownRows.length}
        loading={loading}
        isError={list.isError}
        onRetry={() => void list.refetch()}
        errorMessage={t("list.failed")}
        rowCount={shownRows.length}
        emptyMessage={rows.length === 0 ? t("list.empty") : t("list.noMatch")}
        skeletonRows={4}
        footer={
          loading || list.isError ? undefined : outside === null ? (
            <p className="px-1 pt-3 type-meta text-foreground/65">
              {t("list.outsideFailed")}
            </p>
          ) : outsideActive > 0 ? (
            <p className="flex flex-wrap items-center gap-2 px-1 pt-3 type-meta text-foreground/65">
              {t("list.outside", { n: outsideActive })}
              <Link
                href={navHref("automations", { process: "outside" })}
                className="text-foreground/85 underline-offset-2 hover:underline"
              >
                {t("list.outsideDoor")}
              </Link>
            </p>
          ) : undefined
        }
      >
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {shownRows.map((p) => {
            const week = countDoors(p.counts);
            const secondary = [
              spaceName(p.workspaceId),
              t("list.steps", { n: p.stepCount }),
              ...week.doors.map((d) => say(d.words)),
              // A count that could not be read is said, never dropped.
              ...(week.unmeasured ? [t("count.unmeasured")] : []),
            ].join(" · ");
            return (
              <div
                key={p.id}
                data-row-id={p.id}
                className="rounded-md transition-shadow"
              >
                <ResourceRow
                  Icon={Workflow}
                  primary={p.name}
                  secondary={secondary}
                  status={processHealthPill(p.health, locale)}
                  onSelect={() =>
                    router.push(
                      objectHrefFor(
                        role,
                        `${navHref("processes")}/${encodeURIComponent(p.id)}`,
                        "playbook",
                        p.id
                      )
                    )
                  }
                  wrap
                />
              </div>
            );
          })}
        </div>
      </ListCard>
    </PageShell>
  );
}
