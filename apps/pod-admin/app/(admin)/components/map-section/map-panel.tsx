"use client";

/**
 * The panel beside a section's map (decision 573c6a88, preview baa01864):
 * at rest, the section's title and sentence, Needs you now (capped), its
 * cards, what the map leaves out and Earlier changes; for a selected node,
 * that node's detail, with a Close that returns to rest. What it holds is
 * `map-panel-model.ts`; this file draws it and makes the reads a selected
 * node needs (its latest records or runs), each said failed with Retry,
 * never as empty.
 */

import { Button } from "@heroui/react";
import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatRelative } from "@synap-core/types/value-format";
import type {
  EngineMapNode,
  MapSelection,
} from "@synap-core/types/cell-bridge";

import { navHref, navItem, navSection } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError, ResourceRowSkeleton } from "../resource-row";
import {
  EarlierLink,
  NeedsRows,
  NowCardView,
  useSectionDashboard,
} from "../section-hub";
import { en as hubEn, fr as hubFr } from "../section-hub-copy";
import { StatusPill } from "../status-pill";
import { machinePill } from "../status-tone";
import { en, fr } from "./copy";
import {
  ITEMS_CAP,
  LINKS_CAP,
  capped,
  kindName,
  panelRest,
  type EngineDetail,
  type KindDetail,
  type MapSectionId,
  type PanelState,
  type UnmappedRow,
  type UnmappedState,
  enginePartHref,
  scopedCards,
  type MapAnswer,
  type MapScope,
} from "./map-panel-model";

const CATALOGS = { en, fr };
const HUB_CATALOGS = { en: hubEn, fr: hubFr };

type Dashboard = ReturnType<typeof useSectionDashboard>;

const ROW =
  "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-foreground " +
  "hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-[12px] font-medium text-foreground/65">
        {title}
        {count !== undefined && (
          <span className="ml-1.5 font-normal tabular-nums text-foreground/45">
            {count}
          </span>
        )}
      </h2>
      {children}
    </section>
  );
}

/** A row that leads to a page. */
function DoorRow({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} prefetch={false} className={ROW}>
      {children}
      <ChevronRight
        className="ml-auto h-3.5 w-3.5 shrink-0 text-foreground/40"
        aria-hidden
      />
    </Link>
  );
}

/** A row that selects another node of the map. */
function SelectRow({
  onSelect,
  children,
}: {
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onSelect} className={ROW}>
      {children}
      <ChevronRight
        className="ml-auto h-3.5 w-3.5 shrink-0 text-foreground/40"
        aria-hidden
      />
    </button>
  );
}

// ── At rest ─────────────────────────────────────────────────────────────────

function unmappedHref(row: UnmappedRow): string {
  return navHref(row.page);
}

export function PanelRest({
  section,
  dash,
  unmapped,
  onRetryMap,
}: {
  section: MapSectionId;
  dash: Dashboard;
  unmapped: UnmappedState;
  /** Read the map's answer again (what it leaves out failed). */
  onRetryMap: () => void;
}) {
  const t = useT(CATALOGS);
  const th = useT(HUB_CATALOGS);
  const rest = panelRest(dash.dashboard);
  const admin = dash.role === "admin";
  return (
    <div
      className="flex flex-col gap-6"
      data-panel="rest"
      data-section={section}
    >
      <header className="flex flex-col gap-1">
        <h1
          tabIndex={-1}
          data-panel-heading
          className="font-heading text-[20px] font-medium tracking-tight text-foreground focus-visible:outline-none"
        >
          {dash.title}
        </h1>
        <p className="text-[12.5px] leading-relaxed text-foreground/65">
          {dash.about}
        </p>
      </header>

      {/* A member sees no health check: their dashboard has no rows to draw. */}
      {(admin || rest.needs.shown.length > 0) && (
        <Section title={th("needs.title")}>
          <NeedsRows
            dashboard={dash.dashboard}
            rows={rest.needs.shown}
            title={dash.title}
            onRetry={dash.retry}
          />
          {rest.needs.more > 0 && (
            <DoorRow href={navHref("home")}>
              <span className="text-foreground/65">
                {t("needs.more", { n: rest.needs.more })}
              </span>
            </DoorRow>
          )}
        </Section>
      )}

      {rest.cards.length > 0 && (
        <Section title={th("now.title")}>
          <ul className="grid grid-cols-2 gap-2">
            {rest.cards.map((card) => (
              <li key={card.page.id} className="flex flex-col">
                <NowCardView
                  card={card}
                  name={dash.pageName(card.page)}
                  onRetry={dash.retry}
                />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {unmapped.state === "failed" && (
        <Section title={t("unmapped.title")}>
          <ResourceRowError
            message={t("unmapped.failed")}
            onRetry={onRetryMap}
          />
        </Section>
      )}
      {unmapped.state === "ready" && unmapped.rows.length > 0 && (
        <Section title={t("unmapped.title")}>
          <div className="-mx-2 flex flex-col">
            {unmapped.rows.map((row) => (
              <DoorRow key={row.key} href={unmappedHref(row)}>
                <span className="min-w-0 flex-1">
                  {t(`unmapped.${row.key}`, { n: row.count })}
                </span>
                <span className="shrink-0 text-foreground/55">
                  {t("unmapped.show")}
                </span>
              </DoorRow>
            ))}
          </div>
        </Section>
      )}

      {rest.earlier && <EarlierLink href={rest.earlier.href} />}
    </div>
  );
}

/**
 * The section inside a space or a project (decision 573c6a88): its title
 * and sentence, the scope as a chip with the door back to the whole pod,
 * the cards counted from the map's own answer, what the map leaves out. No
 * Needs you now and no Earlier changes: the pod's health checks and audit
 * log are pod-wide, and a pod-wide row under a space's name would lie.
 */
export function ScopedRest({
  section,
  scope,
  name,
  dash,
  answer,
  unmapped,
  onRetryMap,
}: {
  section: MapSectionId;
  scope: Exclude<MapScope, { kind: "pod" }>;
  /** The scope's name; null while it is read. */
  name: string | null;
  dash: Dashboard;
  answer: MapAnswer | null;
  unmapped: UnmappedState;
  onRetryMap: () => void;
}) {
  const t = useT(CATALOGS);
  const shown = name ?? "";
  const home =
    scope.kind === "workspace"
      ? `/workspaces/${encodeURIComponent(scope.id)}`
      : `/projects/${encodeURIComponent(scope.id)}`;
  const cardName = (key: ReturnType<typeof scopedCards>[number]["key"]) =>
    key === "records"
      ? t(
          scope.kind === "workspace"
            ? "scope.records.workspace"
            : "scope.records.project"
        )
      : dash.pageName(navItem(key));
  const cards = answer ? scopedCards(answer, scope) : null;
  const empty =
    answer?.section === "data" &&
    answer.answer.kinds.length === 0 &&
    scope.kind === "workspace";
  return (
    <div
      className="flex flex-col gap-6"
      data-panel="rest"
      data-section={section}
      data-scope={scope.kind}
    >
      <header className="flex flex-col gap-1.5">
        <h1
          tabIndex={-1}
          data-panel-heading
          className="font-heading text-[20px] font-medium tracking-tight text-foreground focus-visible:outline-none"
        >
          {dash.title}
        </h1>
        <p className="text-[12.5px] leading-relaxed text-foreground/65">
          {t(section === "data" ? "scope.about.data" : "scope.about.engine", {
            name: shown,
          })}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
          <Link
            href={home}
            prefetch={false}
            className="inline-flex min-h-7 max-w-full items-center truncate rounded-md bg-foreground/[0.06] px-2 text-[12px] text-foreground hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t(
              scope.kind === "workspace" ? "scope.workspace" : "scope.project",
              { name: shown }
            )}
          </Link>
          <Link
            href={navSection(section).href}
            prefetch={false}
            className="inline-flex min-h-7 items-center gap-1 rounded-md text-[12px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("scope.whole")}
            <ChevronRight className="h-3 w-3" aria-hidden />
          </Link>
        </div>
      </header>

      {empty && (
        <Section title={t("scope.invite.title")}>
          <Button
            as={Link}
            href={`${navHref("kinds")}?scope=${encodeURIComponent(`${scope.kind}:${scope.id}`)}`}
            color="primary"
            size="sm"
            radius="md"
            className="self-start"
          >
            {t("scope.invite.action")}
          </Button>
        </Section>
      )}

      {cards && cards.length > 0 && !empty && (
        <Section title={t("scope.now")}>
          <ul className="grid grid-cols-2 gap-2">
            {cards.map((card) => {
              const body = (
                <>
                  <span className="text-[20px] font-semibold leading-tight tabular-nums text-foreground">
                    {card.count}
                  </span>
                  <span className="text-[12px] text-foreground/65">
                    {cardName(card.key)}
                  </span>
                </>
              );
              return (
                <li key={card.key}>
                  {card.href ? (
                    <Link
                      href={card.href}
                      prefetch={false}
                      className="flex flex-col gap-0.5 rounded-2xl bg-foreground/[0.04] p-3 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className="flex flex-col gap-0.5 rounded-2xl bg-foreground/[0.04] p-3 ring-1 ring-inset ring-foreground/10">
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {unmapped.state === "failed" && (
        <Section title={t("unmapped.title")}>
          <ResourceRowError
            message={t("unmapped.failed")}
            onRetry={onRetryMap}
          />
        </Section>
      )}
      {unmapped.state === "ready" && unmapped.rows.length > 0 && (
        <Section title={t("unmapped.title")}>
          {/* Said, not doors: the lists they would open show the whole pod. */}
          <ul className="flex flex-col gap-1">
            {unmapped.rows.map((row) => (
              <li key={row.key} className="text-[12.5px] text-foreground/65">
                {t(`unmapped.${row.key}`, { n: row.count })}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

// ── A selected node ─────────────────────────────────────────────────────────

function DetailHead({
  title,
  meta,
  closeLabel,
  onClose,
}: {
  title: string;
  meta: ReactNode;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <header className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h1
          tabIndex={-1}
          data-panel-heading
          className="break-words font-heading text-[20px] font-medium tracking-tight text-foreground focus-visible:outline-none"
        >
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-foreground/65">
          {meta}
        </div>
      </div>
      <Button
        isIconOnly
        size="sm"
        variant="light"
        radius="md"
        aria-label={closeLabel}
        onPress={onClose}
      >
        <X className="h-4 w-4" aria-hidden />
      </Button>
    </header>
  );
}

function KindPanel({
  detail,
  onSelect,
  onClose,
  closeLabel,
  scope,
}: {
  detail: KindDetail;
  onSelect: (s: MapSelection) => void;
  onClose: () => void;
  closeLabel: string;
  scope: MapScope;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const name = kindName(detail.kind, locale);
  const workspaceId = scope.kind === "workspace" ? scope.id : null;
  // A project's things span its spaces, and no list filters to a project
  // yet: its kind offers no records list (it would be the whole pod's).
  const lists = scope.kind !== "project";
  const records = navHref("entities", {
    kind: detail.kind,
    ...(workspaceId
      ? { space: workspaceId, scope: `workspace:${workspaceId}` }
      : {}),
  });
  const latest = trpc.entities.adminList.useQuery(
    {
      profileSlug: detail.kind,
      ...(workspaceId ? { workspaceId } : {}),
      limit: ITEMS_CAP,
      offset: 0,
    },
    { staleTime: 30_000, retry: false, enabled: lists }
  );
  const linkRows = (rows: KindDetail["out"]) => {
    const { shown, more } = capped(rows, LINKS_CAP);
    return (
      <div className="-mx-2 flex flex-col">
        {shown.map((r) => (
          <SelectRow
            key={r.kind}
            onSelect={() => onSelect({ type: "kind", id: r.kind })}
          >
            <span className="min-w-0 flex-1 truncate">
              {kindName(r.kind, locale)}
            </span>
            <span className="shrink-0 tabular-nums text-foreground/55">
              {t("kind.links", { n: r.links })}
            </span>
          </SelectRow>
        ))}
        {more > 0 && (
          <p className="px-2 py-1 text-[12px] text-foreground/55">
            {t("group.more", { n: more })}
          </p>
        )}
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-6" data-panel="kind">
      <DetailHead
        title={name}
        meta={<span>{t("kind.meta", { n: detail.count })}</span>}
        closeLabel={closeLabel}
        onClose={onClose}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          as={Link}
          href={`${navHref("kinds")}/${encodeURIComponent(detail.kind)}`}
          color="primary"
          size="sm"
          radius="md"
        >
          {t("kind.open", { kind: name })}
        </Button>
        {lists && (
          <Button as={Link} href={records} variant="flat" size="sm" radius="md">
            {t("kind.records")}
          </Button>
        )}
      </div>
      <Section title={t("kind.linksTo")} count={detail.out.length}>
        {detail.out.length > 0 ? (
          linkRows(detail.out)
        ) : (
          <p className="text-[12px] text-foreground/55">
            {t("kind.linksTo.none")}
          </p>
        )}
      </Section>
      <Section title={t("kind.linkedFrom")} count={detail.in.length}>
        {detail.in.length > 0 ? (
          linkRows(detail.in)
        ) : (
          <p className="text-[12px] text-foreground/55">
            {t("kind.linkedFrom.none")}
          </p>
        )}
      </Section>
      {lists && (
        <Section title={t("kind.latest")}>
          {latest.isLoading ? (
            <ResourceRowSkeleton count={2} />
          ) : latest.isError ? (
            <ResourceRowError
              message={t("kind.latest.failed")}
              onRetry={() => void latest.refetch()}
            />
          ) : (
            <div className="-mx-2 flex flex-col">
              {(latest.data?.items ?? []).length === 0 && (
                <p className="px-2 text-[12px] text-foreground/55">
                  {t("kind.latest.none")}
                </p>
              )}
              {(latest.data?.items ?? []).map((item) => (
                <DoorRow
                  key={item.id}
                  href={
                    openIn({
                      kind: "object",
                      objectKind: "entity",
                      id: item.id,
                    }).href
                  }
                >
                  <span className="min-w-0 flex-1 truncate">
                    {item.title?.trim() || t("untitled")}
                  </span>
                  <span className="shrink-0 text-foreground/55">
                    {formatRelative(item.updatedAt, Date.now(), { locale })}
                  </span>
                </DoorRow>
              ))}
            </div>
          )}
          {detail.count > 0 && (
            <Link
              href={records}
              prefetch={false}
              className="inline-flex min-h-8 items-center gap-1 self-start rounded-md text-[12.5px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t("kind.showAll", { n: detail.count })}
              <ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          )}
        </Section>
      )}
    </div>
  );
}

function EnginePanel({
  detail,
  role,
  onSelect,
  onClose,
  closeLabel,
}: {
  detail: EngineDetail;
  role: "admin" | "member";
  onSelect: (s: MapSelection) => void;
  onClose: () => void;
  closeLabel: string;
}) {
  const t = useT(CATALOGS);
  const { node } = detail;
  const pill =
    node.type === "tool" ? null : machinePill(node.type, node.status);
  const href = enginePartHref(node, role);
  return (
    <div className="flex flex-col gap-6" data-panel={node.type}>
      <DetailHead
        title={node.name.trim() || t("unnamed")}
        meta={
          <>
            {pill && <StatusPill kind={pill.kind} label={pill.label} />}
            <span>{t(`part.${node.type}`)}</span>
          </>
        }
        closeLabel={closeLabel}
        onClose={onClose}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button as={Link} href={href} color="primary" size="sm" radius="md">
          {t(`part.open.${node.type}`)}
        </Button>
      </div>
      {detail.groups.map((group) => {
        const { shown, more } = capped(group.rows, LINKS_CAP);
        return (
          <Section
            key={group.key}
            title={t(`group.${group.key}`)}
            count={group.rows.length}
          >
            {group.rows.length === 0 ? (
              <p className="text-[12px] text-foreground/55">
                {t(`group.${group.key}.none`)}
              </p>
            ) : (
              <div className="-mx-2 flex flex-col">
                {shown.map((r) => (
                  <SelectRow
                    key={r.id}
                    onSelect={() => onSelect({ type: r.type, id: r.id })}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {r.name.trim() || t("unnamed")}
                    </span>
                    <span className="shrink-0 text-foreground/55">
                      {t(`part.${r.type}`)}
                    </span>
                  </SelectRow>
                ))}
                {more > 0 && (
                  <p className="px-2 py-1 text-[12px] text-foreground/55">
                    {t("group.more", { n: more })}
                  </p>
                )}
              </div>
            )}
          </Section>
        );
      })}
      {node.type !== "tool" && <RecentRuns node={node} href={href} />}
    </div>
  );
}

/** An automation's or a process's last runs, each a door to its page. */
function RecentRuns({ node, href }: { node: EngineMapNode; href: string }) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const flowType = node.type === "automation" ? "automation" : "playbook";
  const runs = trpc.runs.list.useQuery(
    { flowType, flowId: node.id, limit: ITEMS_CAP },
    { staleTime: 15_000, retry: false }
  );
  const rows = runs.data?.runs ?? [];
  return (
    <Section title={t("runs.title")}>
      {runs.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : runs.isError ? (
        <ResourceRowError
          message={t("runs.failed")}
          onRetry={() => void runs.refetch()}
        />
      ) : rows.length === 0 ? (
        <p className="text-[12px] text-foreground/55">{t("runs.none")}</p>
      ) : (
        <div className="-mx-2 flex flex-col">
          {rows.map((run) => {
            const pill = machinePill("run", run.status, {
              stopReason: run.stopReason,
            });
            return (
              <DoorRow
                key={run.id}
                href={
                  openIn({
                    kind: "object",
                    objectKind: "run",
                    id: run.id,
                    params: { flowType: run.flowType },
                  }).href
                }
              >
                {pill && <StatusPill kind={pill.kind} label={pill.label} />}
                <span className="min-w-0 flex-1 truncate text-foreground/65">
                  {formatRelative(run.startedAt, Date.now(), { locale })}
                </span>
              </DoorRow>
            );
          })}
        </div>
      )}
      {rows.length >= ITEMS_CAP && (
        <Link
          href={href}
          prefetch={false}
          className="inline-flex min-h-8 items-center gap-1 self-start rounded-md text-[12.5px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("runs.showAll")}
          <ChevronRight className="h-3 w-3" aria-hidden />
        </Link>
      )}
    </Section>
  );
}

export function PanelSelected({
  state,
  dash,
  onSelect,
  onClose,
  onRetry,
  scope,
}: {
  state: Extract<PanelState, { mode: "selected" }>;
  dash: Dashboard;
  onSelect: (s: MapSelection) => void;
  onClose: () => void;
  onRetry: () => void;
  scope: MapScope;
}) {
  const t = useT(CATALOGS);
  const closeLabel = t("detail.close", { section: dash.title });
  const { detail } = state;
  if (detail.state !== "ready") {
    return (
      <div
        className="flex flex-col gap-4"
        data-panel={`detail-${detail.state}`}
      >
        <div className="flex items-start justify-end">
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={closeLabel}
            onPress={onClose}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        {detail.state === "loading" ? (
          <div role="status" aria-busy="true" aria-label={t("detail.reading")}>
            <ResourceRowSkeleton count={3} />
          </div>
        ) : detail.state === "failed" ? (
          <ResourceRowError message={t("detail.failed")} onRetry={onRetry} />
        ) : (
          <p className="text-[12.5px] text-foreground/65">
            {t("detail.missing")}
          </p>
        )}
      </div>
    );
  }
  return detail.detail.type === "kind" ? (
    <KindPanel
      detail={detail.detail}
      onSelect={onSelect}
      onClose={onClose}
      closeLabel={closeLabel}
      scope={scope}
    />
  ) : (
    <EnginePanel
      detail={detail.detail}
      role={dash.role}
      onSelect={onSelect}
      onClose={onClose}
      closeLabel={closeLabel}
    />
  );
}
