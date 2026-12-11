"use client";

/**
 * AN IMPORT RUN'S ITEMS — on the session page of an import run (an import run
 * IS its session): where its items stand, so the person sees how far it got
 * and what needs them.
 *
 * ONE read: `focusSessions.importRun` (the pod assembles the session, its
 * staged items and the proposals filed in it, and decides every status and
 * count). The arrangement is `./import-run-model.ts`; nothing here derives a
 * status, a count or a stage. The run's stages stay in "Where its work
 * stands" (the playbook bound to the session); a change it proposed is
 * reviewed on the proposal's own page, which each row opens.
 *
 * Top → down: the reconcile line (in the source · staged · unchanged · not
 * accounted for); then, each only when it has something (OMIT): failed and
 * skipped items with their reason, items waiting in a proposal, items not yet
 * built, items created; what needs a home; what changed since the last
 * import; how its folders were handled. Lists show {@link ITEMS_CAP} rows,
 * then "Show all N".
 *
 * Not an import run: nothing. A failed read: the section says so, with a
 * retry (never an empty list). Nothing staged and nothing recorded: EXPLAIN.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import {
  resolveImportStatusLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import { StatusPill } from "../../../(admin)/components/status-pill";
import {
  statusPillFor,
  unitTonePill,
} from "../../../(admin)/components/status-tone";
import { useReauthOnUnauthorized } from "../use-reauth";
import { objectPage } from "../content/markdown-model";
import { importRunT } from "./copy";
import {
  ITEMS_CAP,
  ITEMS_PAGE,
  itemHref,
  reconcileParts,
  runIsEmpty,
  statusGroups,
  type ItemStatus,
  type RunItem,
  type RunView,
} from "./import-run-model";

const LINK =
  "min-w-0 break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const DOOR =
  "self-start rounded-sm text-[12.5px] text-foreground/70 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const ROW =
  "flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-foreground/[0.05] py-2 last:border-b-0";
const QUIET = "text-[12px] text-foreground/65 [overflow-wrap:anywhere]";

export function ImportRunSection({ sessionId }: { sessionId: string }) {
  const t = importRunT();
  const query = trpc.focusSessions.importRun.useQuery(
    { sessionId },
    { retry: false, staleTime: 15_000 }
  );
  useReauthOnUnauthorized(query.error);
  // Like the page's other reads: nothing drawn until it answers.
  if (query.isLoading) return null;
  const title = t("items.title");
  if (query.error || !query.data) {
    return (
      <SectionCard variant="flat" title={title}>
        <ResourceRowError
          message={t("items.failed")}
          onRetry={() => void query.refetch()}
        />
      </SectionCard>
    );
  }
  if (query.data.status !== "import") return null;
  return <ImportRunBody sessionId={sessionId} view={query.data} />;
}

/** The section for a run the pod answered. Exported for its states' tests. */
export function ImportRunBody({
  sessionId,
  view,
}: {
  sessionId: string;
  view: RunView;
}) {
  const t = importRunT();
  const { counts } = view;
  const title = t("items.title");
  if (runIsEmpty(view)) {
    return (
      <SectionCard variant="flat" title={title}>
        <ResourceRowEmpty message={t("items.empty")} />
      </SectionCard>
    );
  }
  const parts = reconcileParts(counts);
  return (
    <SectionCard
      variant="flat"
      title={title}
      count={counts.source ?? counts.staged}
    >
      <p className="text-[12.5px] text-foreground/70" role="status">
        {parts.map((part, i) => (
          <span
            key={part.key}
            className={part.warn ? "text-status-stale" : undefined}
          >
            {i > 0 ? " · " : ""}
            {partText(t, part)}
          </span>
        ))}
      </p>
      {!!counts.structureFailed && (
        <p className="text-[12.5px] text-status-stale">
          {t("items.structureFailed", { n: counts.structureFailed })}
        </p>
      )}
      {view.truncated.items && (
        <p className="text-[12.5px] text-foreground/65">
          {t("items.truncated", { n: counts.staged })}
        </p>
      )}
      {statusGroups(view).map((group) => (
        <StatusGroup
          key={group.status}
          sessionId={sessionId}
          status={group.status}
          total={group.total}
          rows={group.rows}
        />
      ))}
      {view.needsAHome && <NeedsAHome home={view.needsAHome} />}
      {view.reimport && <Reimport reimport={view.reimport} />}
      {view.folders && <Folders folders={view.folders} />}
    </SectionCard>
  );
}

/** One part of the reconcile line, in words. */
function partText(
  t: ReturnType<typeof importRunT>,
  part: ReturnType<typeof reconcileParts>[number]
): string {
  switch (part.key) {
    case "source":
      return t("items.source", { n: part.n });
    case "staged":
      return t("items.staged", { n: part.n });
    case "unchanged":
      return t("items.unchanged", { n: part.n });
    case "unaccounted":
      return t("items.unaccounted", { n: part.n });
  }
}

/** One status: its mark and count, its first rows, then "Show all N". */
function StatusGroup({
  sessionId,
  status,
  total,
  rows,
}: {
  sessionId: string;
  status: ItemStatus;
  total: number;
  rows: RunItem[];
}) {
  const t = importRunT();
  const [all, setAll] = useState(false);
  const more = total > rows.length;
  const rest = trpc.focusSessions.importRun.useInfiniteQuery(
    { sessionId, status, limit: ITEMS_PAGE },
    {
      enabled: all && more,
      retry: false,
      getNextPageParam: (last) =>
        last.status === "import"
          ? (last.items[status].nextCursor ?? undefined)
          : undefined,
    }
  );
  const pill = statusPillFor(status);
  const loaded = (rest.data?.pages ?? []).flatMap((page) =>
    page.status === "import" ? page.items[status].rows : []
  );
  const shown = all && loaded.length > 0 ? loaded : rows;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="flex items-center gap-2">
        {pill && <StatusPill kind={pill.kind} label={pill.label} />}
        <span className="text-[12.5px] tabular-nums text-foreground/65">
          {total}
        </span>
      </h4>
      <ul className="flex flex-col">
        {shown.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </ul>
      {all && rest.error && (
        <ResourceRowError
          message={t("items.restFailed")}
          onRetry={() => void rest.refetch()}
        />
      )}
      {!all && more && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          {t("items.showAll", { n: total })}
        </button>
      )}
      {all && rest.hasNextPage && !rest.error && (
        <div className="flex items-center gap-2">
          <span className="text-[12px] tabular-nums text-foreground/65">
            {t("items.showing", { shown: shown.length, n: total })}
          </span>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isLoading={rest.isFetchingNextPage}
            onPress={() => void rest.fetchNextPage()}
          >
            {t("items.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** One item: a door to where it stands (its proposal, or its source), and why. */
function ItemRow({ item }: { item: RunItem }) {
  const t = importRunT();
  const href = itemHref(item);
  const name =
    item.title.trim() ||
    item.path ||
    (item.opens === null ? t("items.unreadable") : t("items.untitled"));
  return (
    <li className={ROW}>
      {href ? (
        <Link href={href} className={LINK}>
          {name}
        </Link>
      ) : (
        <span className="min-w-0 break-words text-[13px] text-foreground/85">
          {name}
        </span>
      )}
      {item.reason && (
        <span className={QUIET}>
          {/* A reason from a proposal is that proposal's status word. */}
          {item.opens === "proposal"
            ? resolveStatusLabel(item.reason)
            : resolveImportStatusLabel(item.reason)}
        </span>
      )}
      {item.path && item.path !== name && (
        <span className={QUIET}>{item.path}</span>
      )}
    </li>
  );
}

/** A list capped at {@link ITEMS_CAP}, then "Show all N" in place. */
function Capped<T>({
  items,
  total,
  render,
}: {
  items: T[];
  /** The full count, when the read listed fewer than there are. */
  total: number;
  render: (item: T, i: number) => ReactNode;
}) {
  const t = importRunT();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, ITEMS_CAP);
  return (
    <>
      <ul className="flex flex-col">{shown.map(render)}</ul>
      {!all && items.length > ITEMS_CAP && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          {t("items.showAll", { n: total })}
        </button>
      )}
      {all && total > items.length && (
        <span className="text-[12px] tabular-nums text-foreground/65">
          {t("items.showing", { shown: items.length, n: total })}
        </span>
      )}
    </>
  );
}

/** Items the import found no space for: their paths, and what to do. */
function NeedsAHome({ home }: { home: NonNullable<RunView["needsAHome"]> }) {
  const t = importRunT();
  return (
    <div className="flex flex-col gap-1">
      <h4 className="flex items-center gap-2">
        {/* Waiting on the person: the shared "your turn" tone. */}
        <StatusPill kind={unitTonePill("primary")} label={t("home.title")} />
        <span className="text-[12.5px] tabular-nums text-foreground/65">
          {home.count}
        </span>
      </h4>
      <p className="text-[12.5px] text-foreground/70">{t("home.why")}</p>
      <Capped
        items={home.paths}
        total={home.count}
        render={(path) => (
          <li key={path} className={ROW}>
            <span className="min-w-0 break-words text-[13px] text-foreground/85">
              {path}
            </span>
          </li>
        )}
      />
    </div>
  );
}

/** A re-import: what changed, each a door to the thing it changes. */
function Reimport({
  reimport,
}: {
  reimport: NonNullable<RunView["reimport"]>;
}) {
  const t = importRunT();
  const rows = [
    ...reimport.rows.changed.map((row) => ({ ...row, missing: false })),
    ...reimport.rows.missing.map((row) => ({
      ...row,
      conflicts: 0,
      applied: true,
      missing: true,
    })),
  ];
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-[12.5px] font-medium text-foreground/80">
        {t("reimport.title")}
      </h4>
      <p className="text-[12.5px] tabular-nums text-foreground/70">
        {t("reimport.counts", {
          changed: reimport.changed,
          conflicts: reimport.conflicts,
          moved: reimport.moved,
          deleted: reimport.deletedInPod,
          missing: reimport.missing,
        })}
      </p>
      <Capped
        items={rows}
        total={reimport.changed + reimport.missing}
        render={(row) => {
          const href = objectPage("entity", row.entityId);
          const name = row.title?.trim() || row.path;
          return (
            <li key={`${row.missing ? "m" : "c"}:${row.path}`} className={ROW}>
              {href ? (
                <Link href={href} className={LINK}>
                  {name}
                </Link>
              ) : (
                <span className="text-[13px] text-foreground/85">{name}</span>
              )}
              {row.missing && (
                <span className={QUIET}>{t("reimport.missing")}</span>
              )}
              {row.conflicts > 0 && (
                <span className="text-[12px] text-status-stale">
                  {t("reimport.conflicts", { n: row.conflicts })}
                </span>
              )}
              {!row.missing && !row.applied && (
                <span className={QUIET}>{t("reimport.notApplied")}</span>
              )}
              {row.path !== name && <span className={QUIET}>{row.path}</span>}
            </li>
          );
        }}
      />
    </div>
  );
}

/** How the run's folders were handled: folder notes first, then tags. */
function Folders({ folders }: { folders: NonNullable<RunView["folders"]> }) {
  const t = importRunT();
  return (
    <div className="flex flex-col gap-1">
      <h4 className="flex items-baseline gap-1.5 text-[12.5px] font-medium text-foreground/80">
        {t("folders.title")}
        <span className="tabular-nums text-foreground/65">
          {folders.folders}
        </span>
      </h4>
      <p className="text-[12.5px] text-foreground/70">
        {t("folders.summary", { notes: folders.folderNotes })}
      </p>
      <Capped
        items={folders.rows}
        total={folders.folders}
        render={(row) => (
          <li key={row.path} className={ROW}>
            <span className="min-w-0 break-words text-[13px] text-foreground/85">
              {row.path}
            </span>
            <span className={QUIET}>
              {resolveImportStatusLabel(row.handling)}
            </span>
            <span className={QUIET}>
              {t("folders.items", { n: row.items })}
            </span>
          </li>
        )}
      />
    </div>
  );
}
