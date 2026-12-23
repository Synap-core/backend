"use client";

/**
 * Audit → Activity log sub-tab.
 *
 * Backed by `trpc.system.listAuditLogs`. Renders as a vertical timeline
 * (denser than ResourceRow): timestamp · actor · action · subject. Click
 * a row → side Drawer with the event in words; ids and payload behind Details.
 *
 * Pagination is a "Load more" button — `listAuditLogs` already returns
 * up to 200 per page; we increment limit in 50-row chunks until we hit
 * the cap, then add an offset.
 */

import { Button, useDisclosure } from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  buildObjectActionTitle,
  humanizeToken,
  normalizeObjectKind,
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { AdvancedPanel } from "../../../_lib/object/advanced-panel";
import { FactsGrid } from "../../../_lib/object/facts-grid";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { DetailDrawer } from "../../components/detail-drawer";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { useFocusRow } from "../../components/use-focus-row";
import { useT } from "../../../../lib/i18n/locale-provider";
import { CATALOGS } from "./copy";
import { type PresenceMissingLens } from "./presence-missing-link";
import {
  type ActorSummary,
  type AuditFilters,
  type WorkspaceSummary,
} from "./filter-bar";
import { formatTimestamp } from "../../../../lib/format";
import { NEEDS_YOU_POLL_MS } from "../../components/attention-live";
import { AUDIT_PAGE_SIZE, auditQueryInput } from "./audit-live";
import { TimelineList } from "../../../_lib/timeline/timeline-list";
import { auditEntry } from "../../../_lib/timeline/timeline-model";

interface AuditEvent {
  id: string;
  timestamp: Date | string;
  eventType: string;
  action: string;
  phase: string;
  subjectType: string;
  subjectId: string;
  userId: string;
  workspaceId: string | null;
  source: string;
  correlationId: string | null;
  data: Record<string, unknown>;
  metadata?: Record<string, unknown> | null;
}

/** Rows shown before "Show all". */
const SHOWN_ROWS = 25;

/**
 * An audit row's `subjectType` is the DB TABLE the row touched — plural
 * (`api_keys`), where the object registry is keyed singular (`api_key`).
 *
 * Both halves come from the SSOT. `normalizeObjectKind` is the registry's own
 * depluralizer AND alias resolver, so `workflows` lands on `automation` — which
 * a hand-rolled `.slice(0, -1)` gets wrong. Writing that helper locally is the
 * very thing this file was being fixed for.
 */
function subjectTypeLabel(subjectType: string): string {
  return resolveObjectNoun(normalizeObjectKind(subjectType));
}

export function ActivitySection({
  filters,
  lens,
  onAvailableSubjectTypes,
  onAvailableActors,
  onAvailableWorkspaces,
}: {
  filters: AuditFilters;
  /** The "went through without a proof" lens, from the address; `null` = off. */
  lens: PresenceMissingLens | null;
  onAvailableSubjectTypes: (types: string[]) => void;
  onAvailableActors: (actors: ActorSummary[]) => void;
  onAvailableWorkspaces: (ws: WorkspaceSummary[]) => void;
}) {
  const [page, setPage] = useState(0);
  const t = useT(CATALOGS);

  // Every selected action goes to the server (`auditQueryInput`); a workspace
  // or a person only when exactly one is selected.
  const queryInput = useMemo(
    () => auditQueryInput(filters, page, lens),
    [filters, page, lens]
  );
  const actionsKey = filters.actions.join("\u0000");
  const workspacesKey = filters.workspaceIds.join("\u0000");
  const usersKey = filters.userIds.join("\u0000");

  // Reset to page 0 whenever filters (other than page) change.
  useEffect(() => {
    setPage(0);
  }, [
    workspacesKey,
    usersKey,
    filters.subjectType,
    actionsKey,
    filters.fromDate,
    filters.toDate,
    lens,
  ]);

  const auditQuery = trpc.system.listAuditLogs.useQuery(queryInput, {
    // A filter change or "Load more" keeps the rows on screen until the next
    // answer lands, instead of blanking to a skeleton.
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    // Kept live by the console's socket (`auditLiveRead`, `useAttentionLive`);
    // this poll only carries what the socket does not hear.
    refetchInterval: NEEDS_YOU_POLL_MS,
  });

  // Expired session → login, not a dead "couldn't load" error.
  useEffect(() => {
    if (auditQuery.isError) {
      redirectToLoginIfUnauthorized(auditQuery.error);
    }
  }, [auditQuery.isError, auditQuery.error]);
  const isAuthRedirecting = auditQuery.error?.data?.code === "UNAUTHORIZED";

  const events = (auditQuery.data?.events ?? []) as AuditEvent[];
  const actors =
    (auditQuery.data?.actors as Record<string, ActorSummary>) ?? {};
  const workspaces =
    (auditQuery.data?.workspaces as Record<string, WorkspaceSummary>) ?? {};
  const availableSubjectTypes = auditQuery.data?.availableSubjectTypes ?? [];

  // Surface available filter values up to the parent so the FilterBar
  // can render selects with real names. Only fires on data change.
  useEffect(() => {
    if (auditQuery.data) {
      onAvailableSubjectTypes(availableSubjectTypes);
      onAvailableActors(Object.values(actors));
      onAvailableWorkspaces(Object.values(workspaces));
    }
  }, [auditQuery.data]);

  // Apply client-side filters that the backend didn't apply:
  //   • workspace multi-select (only sent when exactly one)
  //   • user multi-select (only sent when exactly one)
  const filtered = useMemo(() => {
    let out = events;
    if (filters.workspaceIds.length > 1) {
      const set = new Set(filters.workspaceIds);
      out = out.filter((e) => e.workspaceId && set.has(e.workspaceId));
    }
    if (filters.userIds.length > 1) {
      const set = new Set(filters.userIds);
      out = out.filter((e) => set.has(e.userId));
    }
    return out;
  }, [events, filters.workspaceIds, filters.userIds]);

  const [showAll, setShowAll] = useState(false);
  const byId = useMemo(
    () => new Map(filtered.map((e) => [e.id, e])),
    [filtered]
  );
  const entries = useMemo(
    () =>
      filtered.map((ev) => {
        const actor = actors[ev.userId];
        return auditEntry({
          id: ev.id,
          timestamp: ev.timestamp,
          action: ev.action,
          phase: ev.phase,
          subject: subjectTypeLabel(ev.subjectType),
          subjectType: ev.subjectType,
          subjectId: ev.subjectId,
          userId: ev.userId,
          actorName: actor?.name ?? actor?.email ?? t("event.someone"),
        });
      }),
    [filtered, auditQuery.data, t]
  );

  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const drawer = useDisclosure({
    isOpen: !!selected,
    onClose: () => setSelected(null),
  });

  // ?focus=<eventId> from ⌘K. Open the drawer for the
  // matching event once data has landed; the row will scroll-and-highlight
  // as long as the event is on the current page.
  const focusId = useFocusRow({ ready: !auditQuery.isLoading });
  useEffect(() => {
    if (!focusId || selected) return;
    const found = filtered.find((e) => e.id === focusId);
    if (found) setSelected(found);
  }, [focusId, filtered]);

  return (
    <>
      <div className="rounded-lg ring-1 ring-inset ring-foreground/10 bg-foreground/[0.02]">
        {auditQuery.isLoading || isAuthRedirecting ? (
          <ResourceRowSkeleton count={6} />
        ) : auditQuery.isError ? (
          <ResourceRowError
            message="Couldn't load audit log."
            onRetry={() => void auditQuery.refetch()}
          />
        ) : filtered.length === 0 ? (
          <ResourceRowEmpty
            message={
              lens
                ? t("lens.empty")
                : "No audit events match the current filters."
            }
          />
        ) : (
          <TimelineList
            entries={entries}
            cap={SHOWN_ROWS}
            expanded={showAll || !!focusId}
            onExpand={() => setShowAll(true)}
            showAllLabel={t("showAll", { n: filtered.length })}
            onSelect={(e) => setSelected(byId.get(e.key) ?? null)}
            detail={(e) => {
              const ev = byId.get(e.key);
              if (!ev?.workspaceId) return t("podWide");
              return workspaces[ev.workspaceId]?.name ?? null;
            }}
          />
        )}
      </div>

      {/* Pagination */}
      {events.length >= AUDIT_PAGE_SIZE && (
        <div className="mt-3 flex justify-center">
          <Button
            size="sm"
            variant="flat"
            radius="md"
            onPress={() => setPage((p) => p + 1)}
            isLoading={auditQuery.isFetching}
          >
            Load more
          </Button>
        </div>
      )}

      <EventDrawer
        event={selected}
        actor={selected ? actors[selected.userId] : undefined}
        workspace={
          selected?.workspaceId ? workspaces[selected.workspaceId] : null
        }
        isOpen={drawer.isOpen}
        onOpenChange={drawer.onOpenChange}
      />
    </>
  );
}

// ─── Drawer ───────────────────────────────────────────────────────────────

function EventDrawer({
  event,
  actor,
  workspace,
  isOpen,
  onOpenChange,
}: {
  event: AuditEvent | null;
  actor?: ActorSummary;
  workspace?: WorkspaceSummary | null;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(CATALOGS);
  return (
    <DetailDrawer
      isOpen={isOpen}
      onClose={() => onOpenChange(false)}
      title={
        event
          ? buildObjectActionTitle({
              action: event.action,
              objectKind: normalizeObjectKind(event.subjectType),
              mood: "past",
            })
          : t("event.title")
      }
      headerAccessory={
        <span
          className="glass-icon flex h-7 w-7 items-center justify-center"
          style={{ background: "rgba(52, 211, 153, 0.15)" }}
        >
          <Activity className="h-3.5 w-3.5 text-foreground/85" />
        </span>
      }
    >
      {event ? (
        <div className="flex flex-col gap-4">
          <FactsGrid
            columns={2}
            facts={[
              {
                label: t("event.when"),
                value: formatTimestamp(event.timestamp),
              },
              {
                label: t("event.action"),
                value: resolveActionLabel(event.action, "past"),
              },
              {
                label: t("event.subject"),
                value: subjectTypeLabel(event.subjectType),
              },
              {
                label: t("event.actor"),
                value: actor?.name ?? actor?.email ?? t("event.someone"),
              },
              {
                label: t("event.space"),
                value: event.workspaceId
                  ? (workspace?.name ?? resolveObjectNoun("workspace"))
                  : t("podWide"),
              },
              {
                label: t("event.source"),
                value: humanizeToken(event.source),
              },
            ]}
          />

          {/* The row as the log holds it: ids, type and payload. */}
          <AdvancedPanel
            ids={[
              { label: t("event.type"), value: event.eventType },
              { label: t("event.phase"), value: event.phase },
              { label: t("event.subjectId"), value: event.subjectId },
              { label: t("event.actorId"), value: event.userId },
              ...(event.workspaceId
                ? [{ label: t("event.spaceId"), value: event.workspaceId }]
                : []),
              ...(event.correlationId
                ? [
                    {
                      label: t("event.correlation"),
                      value: event.correlationId,
                    },
                  ]
                : []),
            ]}
            raw={{ data: event.data, metadata: event.metadata }}
          />
        </div>
      ) : null}
    </DetailDrawer>
  );
}
