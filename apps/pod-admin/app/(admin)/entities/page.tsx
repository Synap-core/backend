"use client";

/**
 * Entities tab — the whole graph of every entity the person can read (the
 * default view, decision 2329f2e0: `entity-graph-view.tsx`), and the pod-wide
 * entity browser with delete capabilities (`?view=list`).
 *
 * The list's features:
 *   1. Filter by profileSlug (dropdown), workspaceId (text input or null toggle), search
 *   2. Paginated table (limit 50) with title, type, workspace, created-by, created-at
 *   3. Per-row delete via `entities.adminDelete` with inline confirmation
 *   4. Bulk select + bulk delete via `entities.adminBatchDelete`
 *   5. Toast notifications after deletions
 */

import { addToast, Button, Checkbox, Tab, Tabs } from "@heroui/react";
import { Building2, Database, Globe, Trash2 } from "lucide-react";
import { keepPreviousData } from "@tanstack/react-query";
import Link from "next/link";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { entitiesFilterFrom } from "./filter-params";
import { entitiesViewFrom, type EntitiesView } from "./view-param";
import { EntityGraphView } from "./entity-graph-view";
import { bundleCellPlacement } from "../../_lib/bundle-cell/placement";
import { ENTITIES_CATALOGS } from "./copy";
import { useT } from "../../../lib/i18n/locale-provider";
import { useReplaceParams } from "../../../lib/use-replace-params";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { PageFallback, PageShell } from "../components/page-header";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../components/list-page";
import { kindOption } from "../components/filter-options";
import { ListSearch, useDebouncedQuery } from "../components/list-search-box";
import { ConfirmModal } from "../components/confirm-modal";
import { useFocusRow } from "../components/use-focus-row";
import { formatRelative, isUuid, readableError } from "../../../lib/format";
import { openIn } from "../../../lib/open-in";

// ─── Types ────────────────────────────────────────────────────────────

type EntityRow = {
  id: string;
  title: string | null;
  profileSlug: string;
  workspaceId: string | null;
  workspaceName: string | null;
  userId: string;
  createdAt: Date | string;
  propertiesPreview: string | null;
  /** Someone else's record, not shared with you: its name and content stay theirs. */
  contentWithheld: boolean;
};

/** `?focus=` must be a real entity id before we spend a query on it —
 * `entities.adminGet` rejects anything that is not a UUID. */

/** The scope chip's id for "no space"; a space id is a UUID, so no clash. */
const POD_WIDE = "pod-wide";

// ─── Page shell ───────────────────────────────────────────────────────

export default function EntitiesPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <EntitiesFromLink />
    </Suspense>
  );
}

/** The Map/List switch, in the header of both views (`?view=`). */
function EntitiesViewSwitch({ view }: { view: EntitiesView }) {
  const t = useT(ENTITIES_CATALOGS);
  const replace = useReplaceParams();
  return (
    <Tabs
      aria-label={t("view.label")}
      size="sm"
      radius="md"
      selectedKey={view}
      onSelectionChange={(key) =>
        replace((params) => params.set("view", String(key)))
      }
    >
      <Tab key="map" title={t("view.map")} />
      <Tab key="list" title={t("view.list")} />
    </Tabs>
  );
}

/**
 * Two views of one page (decision 2329f2e0): the whole graph (the default)
 * and the table. `?space=<id>&kind=<slug>` opens the list already filtered:
 * a kind's row in a space's sidebar lands here (plan c3968cb8 S2), as does
 * ⌘K's `?focus=` (`entitiesViewFrom`). Keyed by the link, so a second kind's
 * row starts from its own filters.
 */
function EntitiesFromLink() {
  const t = useT(ENTITIES_CATALOGS);
  const params = useSearchParams();
  const initial = entitiesFilterFrom(params);
  // The map is the page only where the pod's bundle draws it.
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const drawn = bundleCellPlacement(status, "entity-graph").state !== "absent";
  const view = entitiesViewFrom(params, drawn ? "map" : "list");
  const viewSwitch = <EntitiesViewSwitch view={view} />;
  if (view === "map") {
    return (
      <EntityGraphView
        space={initial.space}
        header={
          <PageHeader
            title={t("title")}
            description={t("map.description")}
            actions={viewSwitch}
          />
        }
      />
    );
  }
  return (
    <EntitiesInner
      key={`${initial.space ?? ""}|${initial.kind}`}
      initial={initial}
      viewSwitch={viewSwitch}
    />
  );
}

// ─── Main inner component ─────────────────────────────────────────────

function EntitiesInner({
  initial,
  viewSwitch,
}: {
  initial: { space: string | null; kind: string };
  viewSwitch: ReactNode;
}) {
  const searchBox = useDebouncedQuery();
  const search = searchBox.query;
  const [profileSlug, setProfileSlug] = useState<string>(initial.kind);
  /** The scope filter: nothing = every space, POD_WIDE = no space, else a space id. */
  const [scope, setScope] = useState<string | null>(initial.space);
  const [offset, setOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  /**
   * `?focus=<entityId>` from ⌘K.
   *
   * The highlight must not fire before we know whether the row is reachable:
   * this list is SERVER-paginated (limit 50) and carries profile / workspace /
   * search filters, so the focused id is frequently absent from the rendered
   * page. `focusResolved` is flipped only once both the page query AND the
   * unfiltered single-entity lookup below have settled — otherwise the hook
   * would exhaust its 8 retries against a DOM that has nothing to find yet and
   * then never retry.
   */
  const [focusResolved, setFocusResolved] = useState(false);
  const focusId = useFocusRow({ ready: focusResolved });

  const LIMIT = 50;

  // Compute the effective workspaceId filter
  const workspaceIdFilter: string | null | undefined =
    scope === null ? undefined : scope === POD_WIDE ? null : scope;

  const utils = trpc.useUtils();

  const spacesQuery = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });

  const profilesQuery = trpc.entities.adminListProfiles.useQuery(
    { workspaceId: workspaceIdFilter },
    { staleTime: 30_000 }
  );

  const entitiesQuery = trpc.entities.adminList.useQuery(
    {
      search: search.trim() || undefined,
      profileSlug: profileSlug || undefined,
      workspaceId: workspaceIdFilter,
      limit: LIMIT,
      offset,
    },
    // A search, filter or page change keeps the rows until the answer lands.
    { placeholderData: keepPreviousData, staleTime: 15_000 }
  );

  // Reset offset when filters change
  useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [search, profileSlug, scope]);

  // Expired session → login, not a dead "couldn't load" error.
  useEffect(() => {
    if (entitiesQuery.isError) {
      redirectToLoginIfUnauthorized(entitiesQuery.error);
    }
  }, [entitiesQuery.isError, entitiesQuery.error]);
  const isAuthRedirecting = entitiesQuery.error?.data?.code === "UNAUTHORIZED";

  const items = (entitiesQuery.data?.items ?? []) as EntityRow[];
  const total = entitiesQuery.data?.total ?? 0;
  const profiles = profilesQuery.data ?? [];

  /**
   * Focus resolution, deliberately against the UNFILTERED source.
   *
   * ⌘K searches every entity on the pod; this page shows one 50-row page of a
   * filtered slice. Looking the focused id up in `items` alone would repeat the
   * audit-tab bug: a result the palette listed is navigated to and then
   * silently focuses nothing. So when the id is not on the current page we ask
   * `entities.adminGet` — which takes an id and no filters — and pin the row
   * above the table with a plain line saying it is outside the current view.
   * The pin carries `data-row-id`, so the highlight lands on a real row either
   * way. We do NOT auto-clear the filters or hunt for the row's page: the
   * operator's filters are their state, and `adminList` cannot search by id, so
   * there is no honest way to page to it.
   */
  const focusOnPage = focusId != null && items.some((i) => i.id === focusId);
  const focusLookupEnabled =
    focusId != null &&
    !focusOnPage &&
    !entitiesQuery.isLoading &&
    isUuid(focusId);

  const focusLookup = trpc.entities.adminGet.useQuery(
    { id: focusId ?? "" },
    { enabled: focusLookupEnabled, retry: false, staleTime: 30_000 }
  );

  useEffect(() => {
    if (!focusId || focusResolved) return;
    if (entitiesQuery.isLoading) return;
    if (focusLookupEnabled && focusLookup.isLoading) return;
    setFocusResolved(true);
  }, [
    focusId,
    focusResolved,
    entitiesQuery.isLoading,
    focusLookupEnabled,
    focusLookup.isLoading,
  ]);

  const pinnedFocus = !focusOnPage ? focusLookup.data : undefined;

  const allSelected =
    items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const someSelected = selectedIds.size > 0;

  function toggleAll() {
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of items) next.delete(item.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of items) next.add(item.id);
        return next;
      });
    }
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const batchDeleteMutation = trpc.entities.adminBatchDelete.useMutation({
    onSuccess: (data) => {
      void utils.entities.adminList.invalidate();
      void utils.entities.adminListProfiles.invalidate();
      setSelectedIds(new Set());
      setConfirmBulkDelete(false);
      addToast({
        title: "Entities deleted",
        description: `${data.deletedCount} ${data.deletedCount === 1 ? "entity" : "entities"} permanently deleted.`,
        color: "default",
      });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Couldn't delete the selected entities",
        description: readableError(err.message),
        color: "danger",
      });
      setConfirmBulkDelete(false);
    },
  });

  function handleBulkDelete() {
    batchDeleteMutation.mutate({ ids: Array.from(selectedIds) });
  }

  return (
    <PageShell>
      <PageHeader
        title="Entities"
        description="Every entity on this pod, across all spaces. Deletions are permanent."
        actions={
          <>
            {someSelected && (
              <>
                <span className="type-meta text-foreground/65">
                  {selectedIds.size} selected
                </span>
                <Button
                  color="danger"
                  variant="flat"
                  radius="md"
                  size="sm"
                  startContent={<Trash2 className="h-3.5 w-3.5" />}
                  onPress={() => setConfirmBulkDelete(true)}
                >
                  Delete selected
                </Button>
              </>
            )}
            {viewSwitch}
          </>
        }
      />

      <ListToolbar
        search={
          <ListSearch
            value={searchBox.input}
            onChange={searchBox.setInput}
            label="Search title, preview, properties…"
            className=""
          />
        }
        filters={
          <>
            <FilterChip
              label="Type"
              allLabel="All types"
              value={profileSlug || null}
              onChange={(next) => setProfileSlug(next ?? "")}
              options={profiles.map((p) =>
                kindOption(p.profileSlug, { count: p.count })
              )}
            />
            <FilterChip
              label="Space"
              allLabel="All spaces"
              value={scope}
              onChange={setScope}
              options={[
                { id: POD_WIDE, label: "Pod-wide only", icon: Globe },
                ...(spacesQuery.data ?? []).map((s) => ({
                  id: s.id,
                  label: s.name,
                  icon: Building2,
                })),
              ]}
            />
          </>
        }
      />

      <ListCard
        title="Entities"
        count={total}
        loading={entitiesQuery.isLoading || isAuthRedirecting}
        isError={entitiesQuery.isError}
        onRetry={() => void entitiesQuery.refetch()}
        errorMessage="Couldn't load entities."
        rowCount={items.length}
        emptyMessage="No entities match the current filters."
        skeletonRows={6}
        above={
          <>
            {/* Focused row that no active filter / page reaches — surfaced rather
            than silently dropped. */}
            {pinnedFocus && (
              <div
                data-row-id={pinnedFocus.id}
                className="mb-3 rounded-md bg-content2/40 px-3 py-2 ring-1 ring-inset ring-foreground/10"
              >
                <p className="mb-1 type-label text-foreground/65">
                  Not in the current view — shown because you navigated to it.
                </p>
                <div className="flex min-w-0 items-center gap-2">
                  <Database className="h-3.5 w-3.5 shrink-0 text-foreground/35" />
                  <span className="truncate type-meta text-foreground">
                    {pinnedFocus.contentWithheld ? (
                      <span className="text-foreground/65 italic">
                        Private record
                      </span>
                    ) : (
                      (pinnedFocus.title ?? (
                        <span className="text-foreground/65 italic">
                          Untitled
                        </span>
                      ))
                    )}
                  </span>
                  <span className="truncate font-mono type-label text-foreground/65">
                    {pinnedFocus.type}
                  </span>
                  <span className="truncate font-mono type-label text-foreground/65">
                    {pinnedFocus.workspaceName ?? "Pod-wide"}
                  </span>
                </div>
              </div>
            )}
            {focusLookupEnabled && focusLookup.isError && (
              <p className="mb-3 type-meta text-foreground/65">
                The entity you navigated to could not be loaded — it may have
                been deleted.
              </p>
            )}
          </>
        }
        pagination={{
          kind: "offset",
          offset,
          limit: LIMIT,
          total,
          onOffsetChange: setOffset,
        }}
      >
        <div className="flex flex-col">
          {/* Table header */}
          <div className="flex items-center gap-3 border-b border-foreground/[0.06] px-3 pb-2 pt-1">
            <Checkbox
              size="sm"
              isSelected={allSelected}
              isIndeterminate={someSelected && !allSelected}
              onValueChange={toggleAll}
              aria-label="Select all on this page"
            />
            <div className="grid flex-1 grid-cols-[1fr_auto] gap-3 type-label font-medium uppercase tracking-wider text-foreground/65 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
              <span>Title</span>
              <span className="hidden sm:block">Type</span>
              <span className="hidden sm:block">Space</span>
              <span className="hidden sm:block">Created by</span>
              <span className="hidden sm:block">Created</span>
              <span className="hidden sm:block" />
            </div>
          </div>

          {/* Rows */}
          {items.map((item) => (
            <EntityTableRow
              key={item.id}
              item={item}
              isSelected={selectedIds.has(item.id)}
              onToggle={() => toggleOne(item.id)}
              onDeleted={() => {
                void utils.entities.adminList.invalidate();
                void utils.entities.adminListProfiles.invalidate();
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  next.delete(item.id);
                  return next;
                });
              }}
            />
          ))}
        </div>
      </ListCard>

      {/* Bulk delete confirm */}
      <ConfirmModal
        isOpen={confirmBulkDelete}
        onClose={() => setConfirmBulkDelete(false)}
        onConfirm={handleBulkDelete}
        title={`Delete ${selectedIds.size} entities?`}
        consequence={
          <>
            <p>
              This permanently deletes {selectedIds.size} entities from the
              database, along with the documents and stored files each one
              owned. This cannot be undone.
            </p>
            <p className="mt-2">
              Other entities that reference them are not deleted.
            </p>
          </>
        }
        confirmLabel={`Delete ${selectedIds.size} entities`}
        isPending={batchDeleteMutation.isPending}
      />
    </PageShell>
  );
}

// ─── Entity table row ─────────────────────────────────────────────────

function EntityTableRow({
  item,
  isSelected,
  onToggle,
  onDeleted,
}: {
  item: EntityRow;
  isSelected: boolean;
  onToggle: () => void;
  onDeleted: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const deleteMutation = trpc.entities.adminDelete.useMutation({
    onSuccess: () => {
      addToast({
        title: "Entity deleted",
        description: `"${item.title ?? item.id.slice(0, 8)}" permanently deleted.`,
        color: "default",
      });
      onDeleted();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Couldn't delete the entity",
        description: readableError(err.message),
        color: "danger",
      });
      setConfirmDelete(false);
    },
  });

  return (
    <>
      {/* `data-row-id` is the ⌘K focus receiver's hook — see `useFocusRow`. */}
      <div
        data-row-id={item.id}
        className="group flex items-center gap-3 rounded-md px-3 py-2 hover:bg-content2/30"
      >
        <Checkbox
          size="sm"
          isSelected={isSelected}
          onValueChange={onToggle}
          aria-label={`Select entity ${item.id}`}
        />
        <div className="grid flex-1 grid-cols-[1fr_auto] items-center gap-3 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
          <div className="flex min-w-0 items-center gap-2">
            <Database className="h-3.5 w-3.5 shrink-0 text-foreground/35" />
            {/* The name is the door to the entity's page; the checkbox and
                the delete act stay their own controls. */}
            <Link
              href={
                openIn({ kind: "object", objectKind: "entity", id: item.id })
                  .href
              }
              className="truncate type-meta text-foreground hover:underline focus-visible:underline focus-visible:outline-none"
            >
              {item.contentWithheld ? (
                <span className="text-foreground/65 italic">
                  Private record
                </span>
              ) : (
                (item.title ?? (
                  <span className="text-foreground/65 italic">Untitled</span>
                ))
              )}
            </Link>
          </div>
          <span className="hidden truncate font-mono type-label text-foreground/65 sm:block">
            {item.profileSlug}
          </span>
          <span className="hidden truncate font-mono type-label text-foreground/65 sm:block">
            {item.workspaceName ? (
              item.workspaceName
            ) : item.workspaceId ? (
              item.workspaceId.slice(0, 8) + "…"
            ) : (
              <span>Pod-wide</span>
            )}
          </span>
          <span className="hidden truncate font-mono type-label text-foreground/65 sm:block">
            {item.userId.slice(0, 8)}…
          </span>
          <span className="hidden truncate type-label text-foreground/65 sm:block">
            {formatRelative(item.createdAt)}
          </span>
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="full"
            color="danger"
            aria-label={`Delete entity ${item.id}`}
            className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
            onPress={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <ConfirmModal
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMutation.mutate({ id: item.id })}
        title={`Delete "${item.title ?? item.id.slice(0, 8)}"?`}
        consequence={
          <>
            <p>
              This permanently deletes the entity from the database, along with
              the documents and stored files it owned. This cannot be undone.
            </p>
            <p className="mt-2">
              Other entities that reference it are not deleted.
            </p>
          </>
        }
        confirmLabel="Delete entity"
        isPending={deleteMutation.isPending}
      />
    </>
  );
}
