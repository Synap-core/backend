"use client";

/**
 * AN IMPORT RUN'S ITEMS — on the session page of an import run (an import run
 * IS its session): where its items stand, so the person sees how far it got
 * and what needs them. Drawn only for a session that is an import run
 * (`isImportRunSession`, decided by the page from the session it already read).
 *
 * ONE read: `focusSessions.importRun` (the pod assembles the session, its
 * staged items and the proposals filed in it, and decides every status and
 * count). The arrangement is `./import-run-model.ts`; nothing here derives a
 * status, a count or a stage. The run's stages stay in "Where its work
 * stands" (the playbook bound to the session); its changes are reviewed on
 * Review, narrowed to this session, never in a second review list here.
 *
 * Top → down: the reconcile line (in the source · brought in · unchanged ·
 * need a home · never reached the pod), then what needs the person first:
 * failed (each with its reason, and what to do), waiting for your review (ONE
 * door to Review), needs a home, not built yet, skipped, created. A group with
 * nothing in it is OMITTED. Lists show the pod's overview rows, then "Show
 * all N", which moves focus to the first new row. A re-import's changes and
 * the folders' handling follow; the folders behind a disclosure.
 *
 * Loading: a skeleton in its place. A failed read: the section says so, with
 * a retry (never an empty list). Nothing brought in and nothing recorded:
 * EXPLAIN.
 */

import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { resolveImportStatusLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import {
  StatusPill,
  type StatusKind,
} from "../../../(admin)/components/status-pill";
import {
  statusPillFor,
  unitTonePill,
} from "../../../(admin)/components/status-tone";
import { sessionReviewHref } from "../../../proposal/[id]/proposal-session-model";
import { useReauthOnUnauthorized } from "../use-reauth";
import { objectPage } from "../content/markdown-model";
import { importRunT } from "./copy";
import {
  itemHref,
  pathToShow,
  reconcileParts,
  runGroups,
  runIsEmpty,
  type ItemStatus,
  type ReconcilePart,
  type RunItem,
  type RunView,
} from "./import-run-model";

const LINK =
  "min-w-0 break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const ROW =
  "flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-foreground/[0.05] py-2 last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const QUIET = "text-[12px] text-foreground/65 [overflow-wrap:anywhere]";
const PLAIN = "min-w-0 break-words text-[13px] text-foreground/85";

type T = ReturnType<typeof importRunT>;

export function ImportRunSection({ sessionId }: { sessionId: string }) {
  const t = importRunT();
  const query = trpc.focusSessions.importRun.useQuery(
    { sessionId },
    { retry: false, staleTime: 15_000 }
  );
  useReauthOnUnauthorized(query.error);
  const title = t("items.title");
  if (query.isLoading) {
    return (
      <SectionCard variant="flat" title={title}>
        <span className="sr-only">{t("items.loading")}</span>
        <ResourceRowSkeleton count={2} />
      </SectionCard>
    );
  }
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

/** The section for a run the pod answered. */
function ImportRunBody({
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
    <SectionCard variant="flat" title={title}>
      {parts.length > 0 && (
        <p className="text-[12.5px] text-foreground/70">
          {parts.map((part, i) => (
            <span
              key={part.key}
              className={part.warn ? "text-status-stale" : undefined}
            >
              {i > 0 ? " · " : ""}
              {partText(t, part.key, part.n)}
            </span>
          ))}
        </p>
      )}
      {/* Folded into Failed: said only when no item carries the failure. */}
      {!!counts.structureFailed && counts.failed === 0 && (
        <p className="text-[12.5px] text-status-down">
          {t("items.structureFailed", { n: counts.structureFailed })}
        </p>
      )}
      {(view.truncated.items || view.truncated.proposals) && (
        <p className="text-[12.5px] text-status-stale">
          {t("items.truncated")}
        </p>
      )}
      {runGroups(view).map((group) =>
        group.kind === "home" ? (
          <NeedsAHome
            key="home"
            count={group.count}
            paths={group.paths}
            cap={view.overviewRows}
          />
        ) : group.status === "proposed" ? (
          <ReviewDoor
            key="proposed"
            sessionId={sessionId}
            total={group.total}
          />
        ) : (
          <StatusGroup
            key={group.status}
            sessionId={sessionId}
            status={group.status}
            total={group.total}
            rows={group.rows}
          />
        )
      )}
      {view.reimport && (
        <Reimport reimport={view.reimport} cap={view.overviewRows} />
      )}
      {view.folders && (
        <Folders folders={view.folders} cap={view.overviewRows} />
      )}
    </SectionCard>
  );
}

/** One part of the reconcile line, in words. */
function partText(t: T, key: ReconcilePart, n: number): string {
  switch (key) {
    case "source":
      return t("items.source", { n });
    case "staged":
      return t("items.staged", { n });
    case "unchanged":
      return t("items.unchanged", { n });
    case "needsAHome":
      return t("items.needsAHome", { n });
    case "unaccounted":
      return t("items.unaccounted", { n });
    case "surplus":
      return t("items.surplus", { n });
  }
}

/** A group's heading: its mark (the vocabulary's word, the shared tone) and count. */
function GroupMark({
  word,
  kind,
  total,
}: {
  word: string;
  kind: StatusKind;
  total: number;
}) {
  return (
    <h4 className="flex items-center gap-2">
      <StatusPill kind={kind} label={word} />
      <span className="text-[12.5px] tabular-nums text-foreground/65">
        {total}
      </span>
    </h4>
  );
}

/**
 * The items waiting in a proposal: ONE door to Review narrowed to this run
 * (where Approve all lives), never a second review list of every item.
 */
function ReviewDoor({
  sessionId,
  total,
}: {
  sessionId: string;
  total: number;
}) {
  const t = importRunT();
  const pill = statusPillFor("proposed");
  return (
    <div className="flex flex-col gap-1">
      <GroupMark
        word={resolveImportStatusLabel("proposed")}
        kind={pill?.kind ?? "stale"}
        total={total}
      />
      <p className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-foreground/70">
        {t("items.review", { n: total })}
        <Link href={sessionReviewHref(sessionId)} className={LINK}>
          {t("items.reviewDoor")}
        </Link>
      </p>
    </div>
  );
}

/** Moves focus to row `index` of `list` once it is drawn (after "Show all"). */
function useFocusRow(
  list: RefObject<HTMLUListElement | null>,
  index: number | null
) {
  useEffect(() => {
    if (index === null) return;
    const row = list.current?.children.item(index) as HTMLElement | null;
    if (!row) return;
    const door = row.querySelector<HTMLElement>("a");
    (door ?? row).focus();
  }, [list, index]);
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
  const list = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const more = total > rows.length;
  const rest = trpc.focusSessions.importRun.useInfiniteQuery(
    { sessionId, status },
    {
      enabled: all && more,
      retry: false,
      getNextPageParam: (last) =>
        last.status === "import"
          ? (last.items[status].nextCursor ?? undefined)
          : undefined,
    }
  );
  const loaded = (rest.data?.pages ?? []).flatMap((page) =>
    page.status === "import" ? page.items[status].rows : []
  );
  const shown = all && loaded.length > 0 ? loaded : rows;
  useFocusRow(list, all && loaded.length > rows.length ? rows.length : null);
  const pill = statusPillFor(status);
  return (
    <div className="flex flex-col gap-1">
      <GroupMark
        word={resolveImportStatusLabel(status)}
        kind={pill?.kind ?? "unknown"}
        total={total}
      />
      {status === "failed" && (
        <p className="text-[12.5px] text-foreground/70">
          {t("items.failedWhat")}
        </p>
      )}
      <ul ref={list} className="flex flex-col">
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
      {more && !(all && loaded.length > 0) && !(all && rest.error) && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          isLoading={all && rest.isFetching}
          aria-label={all ? t("items.loadingMore") : undefined}
          onPress={() => setAll(true)}
        >
          {t("items.showAll", { n: total })}
        </Button>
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
  const reason = item.reason ? resolveImportStatusLabel(item.reason) : null;
  // A source that is gone has no name: its reason is its name, said once.
  const nameless = !item.title.trim() && !item.path;
  const name = nameless
    ? (reason ?? t("items.untitled"))
    : item.title.trim() || item.path!;
  const path = pathToShow(name, item.path);
  return (
    <li className={ROW} tabIndex={-1}>
      {/* A gone source (`opens` null) has no page: its name is plain text. */}
      {href ? (
        <Link href={href} className={LINK}>
          {name}
        </Link>
      ) : (
        <span className={PLAIN}>{name}</span>
      )}
      {reason && !nameless && <span className={QUIET}>{reason}</span>}
      {path && <span className={QUIET}>{path}</span>}
    </li>
  );
}

/** A list capped at the pod's overview rows, then "Show all N" in place. */
function Capped<X>({
  items,
  total,
  cap,
  render,
}: {
  items: X[];
  /** The full count, when the read listed fewer than there are. */
  total: number;
  cap: number;
  render: (item: X, i: number) => ReactNode;
}) {
  const t = importRunT();
  const list = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, cap);
  useFocusRow(list, all && items.length > cap ? cap : null);
  return (
    <>
      <ul ref={list} className="flex flex-col">
        {shown.map(render)}
      </ul>
      {!all && items.length > cap && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          onPress={() => setAll(true)}
        >
          {t("items.showAll", { n: total })}
        </Button>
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
function NeedsAHome({
  count,
  paths,
  cap,
}: {
  count: number;
  paths: string[];
  cap: number;
}) {
  const t = importRunT();
  return (
    <div className="flex flex-col gap-1">
      {/* Waiting on the person: the shared "your turn" tone. */}
      <GroupMark
        word={resolveImportStatusLabel("needs_a_home")}
        kind={unitTonePill("primary")}
        total={count}
      />
      <p className="text-[12.5px] text-foreground/70">{t("home.why")}</p>
      <Capped
        items={paths}
        total={count}
        cap={cap}
        render={(path) => (
          <li key={path} className={ROW} tabIndex={-1}>
            <span className={PLAIN}>{path}</span>
          </li>
        )}
      />
    </div>
  );
}

/** A re-import: what changed, each a door to the thing it changes. */
function Reimport({
  reimport,
  cap,
}: {
  reimport: NonNullable<RunView["reimport"]>;
  cap: number;
}) {
  const t = importRunT();
  const parts = [
    reimport.changed ? t("reimport.changed", { n: reimport.changed }) : null,
    reimport.conflicts
      ? t("reimport.conflicts", { n: reimport.conflicts })
      : null,
    reimport.moved ? t("reimport.moved", { n: reimport.moved }) : null,
    reimport.deletedInPod
      ? t("reimport.deleted", { n: reimport.deletedInPod })
      : null,
    reimport.missing ? t("reimport.missing", { n: reimport.missing }) : null,
  ].filter((p): p is string => p !== null);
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
      {parts.length > 0 && (
        <p className="text-[12.5px] tabular-nums text-foreground/70">
          {parts.join(" · ")}
        </p>
      )}
      <Capped
        items={rows}
        total={reimport.changed + reimport.missing}
        cap={cap}
        render={(row) => {
          // An id that is not a uuid has no page: its name stays plain text.
          const href = objectPage("entity", row.entityId);
          const name = row.title?.trim() || row.path;
          const path = pathToShow(name, row.path);
          return (
            <li
              key={`${row.missing ? "m" : "c"}:${row.path}`}
              className={ROW}
              tabIndex={-1}
            >
              {href ? (
                <Link href={href} className={LINK}>
                  {name}
                </Link>
              ) : (
                <span className={PLAIN}>{name}</span>
              )}
              {row.missing ? (
                <span className={QUIET}>{t("reimport.missingRow")}</span>
              ) : row.conflicts > 0 ? (
                <span className="text-[12px] text-status-stale">
                  {t("reimport.conflictWhat")}
                </span>
              ) : row.applied ? (
                <StatusPill
                  kind={statusPillFor("updated")?.kind ?? "healthy"}
                  label={resolveImportStatusLabel("updated")}
                />
              ) : (
                <span className={QUIET}>{t("reimport.notApplied")}</span>
              )}
              {path && <span className={QUIET}>{path}</span>}
            </li>
          );
        }}
      />
    </div>
  );
}

/** How the run's folders were handled, behind ONE disclosure. */
function Folders({
  folders,
  cap,
}: {
  folders: NonNullable<RunView["folders"]>;
  cap: number;
}) {
  const t = importRunT();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="self-start"
        aria-expanded={open}
        startContent={<Chevron aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => setOpen((v) => !v)}
      >
        {t("folders.door", { n: folders.folders })}
      </Button>
      {open && (
        <>
          <p className="text-[12.5px] text-foreground/70">
            {t("folders.summary", { notes: folders.folderNotes })}
          </p>
          <Capped
            items={folders.rows}
            total={folders.folders}
            cap={cap}
            render={(row) => (
              <li key={row.path} className={ROW} tabIndex={-1}>
                <span className={PLAIN}>{row.path}</span>
                <span className={QUIET}>
                  {resolveImportStatusLabel(row.handling)}
                </span>
                <span className={QUIET}>
                  {t("folders.items", { n: row.items })}
                </span>
              </li>
            )}
          />
        </>
      )}
    </div>
  );
}
