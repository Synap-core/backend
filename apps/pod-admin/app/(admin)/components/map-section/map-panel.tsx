"use client";

/**
 * The panel beside a section's map (decision 573c6a88; round 2, decision
 * 5e8b28d8, preview 8c3004ca, option A): at rest, the section's title and
 * sentence, Needs you now (capped), its four cards (one card component,
 * `SummaryCard`, counted from the map's answer: what the map leaves out is
 * said here, once) and Earlier changes; for a selected node, that node's
 * detail (an automation read top to bottom), with a Close that returns to
 * rest. What it holds is `map-panel-model.ts`; this file draws it and makes
 * the reads a selected node needs (its latest records or runs), each said
 * failed with Retry, never as empty.
 */

import { Button } from "@heroui/react";
import {
  Boxes,
  ChevronRight,
  CircleDashed,
  Clock,
  Diamond,
  ListOrdered,
  PenLine,
  Shapes,
  Unlink,
  UserRound,
  Workflow,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { cloneElement, isValidElement, useState, type ReactNode } from "react";
import { formatNumber, formatRelative } from "@synap-core/types/value-format";
import {
  engineAttentionOf,
  engineMapFamilyColor,
  engineMapWhenWords,
  engineRiverBoxWords,
  engineRiverCreatedKinds,
  type EngineMapNode,
  type MapSelection,
} from "@synap-core/types/cell-bridge";
import { humanizeToken, resolveObjectNoun } from "@synap-core/types/vocabulary";

import { navHref, navItem, navSection } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError, ResourceRowSkeleton } from "../resource-row";
import type { CardTone } from "../section-dashboard-model";
import {
  EarlierLink,
  NeedsRows,
  StateMark,
  SummaryCard,
  useSectionDashboard,
  type CardState,
} from "../section-hub";
import { en as hubEn, fr as hubFr } from "../section-hub-copy";
import { StatusPill } from "../status-pill";
import { machinePill } from "../status-tone";
import { en, fr } from "./copy";
import {
  ITEMS_CAP,
  LINKS_CAP,
  capped,
  dailyTimeOf,
  enginePartHref,
  kindName,
  panelRest,
  restCards,
  type AutomationFlow,
  type EngineDetail,
  type KindDetail,
  RIVER_ROWS_CAP,
  type RiverDetail,
  type MapScope,
  type MapSectionId,
  type PanelState,
  type RestAnswerState,
  type RestCard,
  type RestCardKey,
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

const CARD_ICON: Record<RestCardKey, LucideIcon> = {
  kinds: Shapes,
  records: Boxes,
  notDrawn: CircleDashed,
  unlinked: Unlink,
  automations: Zap,
  processes: Workflow,
  stepsOnly: ListOrdered,
  byPerson: UserRound,
};

/** The words of the cards no page names. */
const CARD_WORD: Record<
  Exclude<RestCardKey, "kinds" | "records" | "automations">,
  keyof typeof en
> = {
  notDrawn: "card.notDrawn",
  unlinked: "card.unlinked",
  processes: "card.processes",
  stepsOnly: "card.stepsOnly",
  byPerson: "card.byPerson",
};

const TONE_MARK: Record<CardTone, CardState["mark"]> = {
  ok: "healthy",
  attention: "stale",
  degraded: "down",
  neutral: "unknown",
};

function tintOf(tint: RestCard["tint"]): string | null {
  return tint === null ? null : engineMapFamilyColor(tint);
}

/**
 * The section at rest, the pod's or a scope's (decision 573c6a88; round 2,
 * decision 5e8b28d8, option A): its title and sentence (a scope's with the
 * scope as a chip and the door back to the whole pod), Needs you now (the
 * pod's only: its health checks are pod-wide), its four cards counted from
 * the map's own answer (`restCards`: what the map leaves out is said here,
 * once), Earlier changes (the pod's only). A failed read of the answer is
 * said with Retry, never as zeros.
 */
export function PanelRest({
  section,
  scope,
  name,
  dash,
  rest,
  onRetryMap,
}: {
  section: MapSectionId;
  scope: MapScope;
  /** A scope's name; null while it is read (the pod: unused). */
  name: string | null;
  dash: Dashboard;
  rest: RestAnswerState;
  /** Read the map's answer again (its cards failed). */
  onRetryMap: () => void;
}) {
  const t = useT(CATALOGS);
  const th = useT(HUB_CATALOGS);
  const locale = useConsoleLocale();
  const member = dash.role === "member";
  const pod = scope.kind === "pod";
  const needs = panelRest(dash.dashboard);
  // The pod's own cards carry the tone its checks give the same page.
  const toneOf = (page: string): CardTone | null => {
    const card = dash.dashboard.cards.find((c) => c.page.id === page);
    return card?.body.kind === "live" && card.body.tone !== "neutral"
      ? card.body.tone
      : null;
  };
  const cardName = (key: RestCardKey): string => {
    switch (key) {
      case "kinds":
        return member
          ? t("card.kinds.member")
          : dash.pageName(navItem("kinds"));
      case "records":
        if (scope.kind === "workspace") return t("scope.records.workspace");
        if (scope.kind === "project") return t("scope.records.project");
        return member
          ? t("card.records.member")
          : dash.pageName(navItem("entities"));
      case "automations":
        return dash.pageName(navItem("automations"));
      default:
        return t(CARD_WORD[key]);
    }
  };
  const stateOf = (card: RestCard): CardState | null => {
    if (card.key === "automations")
      return card.errors > 0
        ? { mark: "error", words: t("card.errors", { n: card.errors }) }
        : { mark: "healthy", words: t("card.ok") };
    if (!pod || member) return null;
    const tone =
      card.key === "kinds"
        ? toneOf("kinds")
        : card.key === "records"
          ? toneOf("entities")
          : null;
    return tone ? { mark: TONE_MARK[tone], words: th(`tone.${tone}`) } : null;
  };
  const shown =
    name ??
    t(
      scope.kind === "workspace" ? "scope.this.workspace" : "scope.this.project"
    );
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
          {pod
            ? dash.about
            : t(
                section === "data" ? "scope.about.data" : "scope.about.engine",
                { name: shown }
              )}
        </p>
        {scope.kind !== "pod" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
            <Link
              href={
                scope.kind === "workspace"
                  ? `/workspaces/${encodeURIComponent(scope.id)}`
                  : `/projects/${encodeURIComponent(scope.id)}`
              }
              prefetch={false}
              className="inline-flex min-h-7 max-w-full items-center truncate rounded-md bg-foreground/[0.06] px-2 text-[12px] text-foreground hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t(
                scope.kind === "workspace"
                  ? "scope.workspace"
                  : "scope.project",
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
        )}
      </header>

      {/* A member sees no health check: their dashboard has no rows to draw. */}
      {pod && (!member || needs.needs.shown.length > 0) && (
        <Section title={th("needs.title")}>
          <NeedsRows
            dashboard={dash.dashboard}
            rows={needs.needs.shown}
            title={dash.title}
            onRetry={dash.retry}
          />
          {needs.needs.more > 0 && (
            <DoorRow href={navHref("home")}>
              <span className="text-foreground/65">
                {t("needs.more", { n: needs.needs.more })}
              </span>
            </DoorRow>
          )}
        </Section>
      )}

      {rest.state !== "absent" && (
        <Section title={pod ? th("now.title") : t("scope.now")}>
          {rest.state === "failed" ? (
            <ResourceRowError
              message={t("detail.failed")}
              onRetry={onRetryMap}
            />
          ) : (
            <ul className="grid grid-cols-2 gap-2">
              {rest.state === "loading"
                ? (member ? [0, 1] : [0, 1, 2, 3]).map((i) => (
                    <li key={i}>
                      <SummaryCard
                        icon={CARD_ICON.kinds}
                        tint={null}
                        name=""
                        value={null}
                        loading
                      />
                    </li>
                  ))
                : restCards(rest.answer, {
                    scope,
                    pages: dash.pages,
                    member,
                  }).map((card) => (
                    <li key={card.key} className="min-w-0">
                      <SummaryCard
                        icon={CARD_ICON[card.key]}
                        tint={tintOf(card.tint)}
                        name={cardName(card.key)}
                        value={`${formatNumber(card.count, { locale })}${card.atLeast ? "+" : ""}`}
                        state={stateOf(card)}
                        href={card.href}
                      />
                    </li>
                  ))}
            </ul>
          )}
        </Section>
      )}

      {pod && needs.earlier && <EarlierLink href={needs.earlier.href} />}
    </div>
  );
}

// ── A selected node ─────────────────────────────────────────────────────────

function DetailHead({
  title,
  meta,
  icon: Icon,
  tint,
  closeLabel,
  onClose,
}: {
  title: string;
  meta: ReactNode;
  /** The part's mark tile, in its colour (the engine's parts). */
  icon?: LucideIcon;
  tint?: string;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <header className="flex items-start gap-2">
      {Icon && (
        <span
          className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-foreground"
          style={
            tint
              ? {
                  background: `color-mix(in oklch, ${tint} 32%, var(--synap-paper))`,
                }
              : undefined
          }
          aria-hidden
        >
          <Icon size={14} />
        </span>
      )}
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
        icon={Shapes}
        tint={engineMapFamilyColor(0)}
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

/** An engine part's name as a person reads it: an event's are its words. */
function usePartName(): (node: EngineMapNode) => string {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  return (node) =>
    node.type === "event" && node.trigger
      ? engineMapWhenWords(node.trigger, locale, (k) =>
          resolveObjectNoun(k, locale)
        ).name
      : node.name.trim() || t("unnamed");
}

/** One rung of an automation's read: its mark, its word, what it is. */
function FlowItem({
  tint,
  icon: Icon,
  label,
  value,
  bad = false,
  last = false,
  children,
}: {
  tint: string | null;
  icon: LucideIcon;
  label: string;
  value?: ReactNode;
  bad?: boolean;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="relative grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 pb-3">
      {!last && (
        <span
          className="absolute bottom-0 left-[0.85rem] top-7 w-px bg-foreground/15"
          aria-hidden
        />
      )}
      <span
        className={`flex h-7 w-7 items-center justify-center rounded-lg text-foreground ${tint ? "" : "bg-foreground/[0.07]"}`}
        style={
          tint
            ? {
                background: `color-mix(in oklch, ${tint} 32%, var(--synap-paper))`,
              }
            : undefined
        }
        aria-hidden
      >
        <Icon size={14} />
      </span>
      <div className="min-w-0">
        <p className="text-[11.5px] text-foreground/55">{label}</p>
        {value !== undefined && (
          <p
            className={`text-[13px] font-medium leading-snug ${bad ? "text-status-down" : "text-foreground"}`}
          >
            {value}
          </p>
        )}
        {children}
      </div>
    </li>
  );
}

/** A numbered list inside a rung (steps, stages): one surface, rows divided. */
function FlowList({ children }: { children: ReactNode }) {
  return (
    <ol className="mt-1.5 flex flex-col divide-y divide-foreground/[0.07] overflow-hidden rounded-xl ring-1 ring-inset ring-foreground/10">
      {children}
    </ol>
  );
}

function FlowRow({
  n,
  text,
  aside,
}: {
  n: number;
  text: string;
  aside?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-[12px]">
      <span className="flex h-[1.1rem] w-[1.1rem] shrink-0 items-center justify-center rounded-full bg-foreground/[0.07] text-[10px] tabular-nums">
        {n}
      </span>
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {aside}
    </li>
  );
}

/**
 * An automation read top to bottom (round 2, decision 5e8b28d8): When, If,
 * then the process it starts with its stages and who does each, or its own
 * steps with the tool each calls; Writes. Each part a rung, the way the
 * preview reads it.
 */
function FlowStrip({
  flow,
  onSelect,
}: {
  flow: AutomationFlow;
  onSelect: (s: MapSelection) => void;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const when = flow.when;
  const daily = when?.type === "schedule" ? dailyTimeOf(when.schedule) : null;
  const whenText = !when
    ? t("flow.noTrigger")
    : daily
      ? t("flow.at", { time: daily, zone: when?.timezone ?? "UTC" })
      : engineMapWhenWords(when, locale, (k) => resolveObjectNoun(k, locale))
          .name;
  const items: ReactNode[] = [];
  items.push(
    <FlowItem
      key="when"
      tint={engineMapFamilyColor("event")}
      icon={
        when?.type === "schedule"
          ? Clock
          : when?.type === "manual"
            ? UserRound
            : Zap
      }
      label={t("flow.when")}
      value={whenText}
    />
  );
  if (flow.condition)
    items.push(
      <FlowItem
        key="if"
        tint={null}
        icon={Diamond}
        label={t("flow.if")}
        value={flow.condition}
      />
    );
  if (flow.process) {
    const process = flow.process;
    items.push(
      <FlowItem
        key="process"
        tint={engineMapFamilyColor("playbook")}
        icon={Workflow}
        label={t("flow.starts")}
        value={
          <button
            type="button"
            onClick={() => onSelect({ type: "playbook", id: process.id })}
            className="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {process.name.trim() || t("unnamed")}
          </button>
        }
      >
        {flow.stages.length > 0 && (
          <FlowList>
            {flow.stages.map((st, i) => (
              <FlowRow
                key={`${i}:${st.label}`}
                n={i + 1}
                text={st.label}
                aside={
                  <span className="shrink-0 text-[11px] text-foreground/55">
                    {t(`flow.who.${st.who}`)}
                  </span>
                }
              />
            ))}
          </FlowList>
        )}
      </FlowItem>
    );
  } else {
    items.push(
      <FlowItem
        key="steps"
        tint={engineMapFamilyColor("automation")}
        icon={ListOrdered}
        label={t("flow.steps")}
        {...(flow.steps.length === 0 ? { value: t("flow.steps.none") } : {})}
      >
        {flow.steps.length > 0 && (
          <FlowList>
            {flow.steps.map((st, i) => (
              <FlowRow
                key={`${i}:${st.type}`}
                n={i + 1}
                text={st.label?.trim() || humanizeToken(st.type)}
                aside={
                  st.tool ? (
                    <button
                      type="button"
                      onClick={() =>
                        onSelect({ type: "tool", id: st.tool!.id })
                      }
                      className="inline-flex max-w-[45%] shrink-0 items-center truncate rounded-full px-1.5 text-[11px] text-foreground/70 ring-1 ring-inset ring-foreground/15 hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {st.tool.name.trim() || t("unnamed")}
                    </button>
                  ) : undefined
                }
              />
            ))}
          </FlowList>
        )}
      </FlowItem>
    );
  }
  if (flow.writes.length > 0)
    items.push(
      <FlowItem
        key="writes"
        tint={engineMapFamilyColor(150)}
        icon={PenLine}
        label={t("flow.writes")}
        value={flow.writes.map((k) => kindName(k, locale)).join(", ")}
      />
    );
  return (
    <Section title={t("flow.title")}>
      <ol className="flex flex-col">
        {items.map((item, i) =>
          i === items.length - 1 && isValidElement<{ last?: boolean }>(item)
            ? cloneElement(item, { last: true })
            : item
        )}
      </ol>
    </Section>
  );
}

const PART_ICON: Record<EngineMapNode["type"], LucideIcon> = {
  event: Zap,
  automation: Zap,
  playbook: Workflow,
  tool: Wrench,
};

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
  const locale = useConsoleLocale();
  const partName = usePartName();
  const { node } = detail;
  const href = enginePartHref(node, role);
  const state: CardState | null =
    node.type === "event"
      ? null
      : node.health === "error"
        ? { mark: "error", words: t("state.error") }
        : node.health === "warning"
          ? { mark: "warning", words: t("state.warning") }
          : { mark: "healthy", words: t("state.ok") };
  const sub =
    node.type === "event" && node.trigger
      ? engineMapWhenWords(node.trigger, locale, (k) =>
          resolveObjectNoun(k, locale)
        ).sub
      : t(`part.${node.type}`);
  return (
    <div className="flex flex-col gap-6" data-panel={node.type}>
      <DetailHead
        title={partName(node)}
        icon={PART_ICON[node.type]}
        tint={engineMapFamilyColor(node.type)}
        meta={
          <>
            {state && <StateMark state={state} />}
            <span>
              {sub}
              {node.runs
                ? ` · ${t("detail.runs", { n: node.runs.total })}`
                : ""}
            </span>
          </>
        }
        closeLabel={closeLabel}
        onClose={onClose}
      />
      {node.type === "automation" && node.health === "error" && (
        <div className="flex flex-col gap-0.5 rounded-2xl bg-status-down/10 p-3 text-[12.5px] ring-1 ring-inset ring-status-down/40">
          <p className="text-foreground">
            {node.runs && node.runs.failed > 0
              ? t("detail.error", {
                  failed: node.runs.failed,
                  total: node.runs.total,
                })
              : t("detail.errorNoRuns")}
          </p>
        </div>
      )}
      {href && (
        <div className="flex flex-wrap items-center gap-2">
          <Button as={Link} href={href} color="primary" size="sm" radius="md">
            {t(`part.open.${node.type as "automation" | "playbook" | "tool"}`)}
          </Button>
        </div>
      )}
      {detail.flow && <FlowStrip flow={detail.flow} onSelect={onSelect} />}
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
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: engineMapFamilyColor(r.type) }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {partName(r)}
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
      {node.type === "playbook" && node.stages.length > 0 && (
        <Section title={t("flow.stages")} count={node.stages.length}>
          <FlowList>
            {node.stages.map((st, i) => (
              <FlowRow
                key={`${i}:${st.label}`}
                n={i + 1}
                text={st.label}
                aside={
                  <span className="shrink-0 text-[11px] text-foreground/55">
                    {t(`flow.who.${st.who}`)}
                  </span>
                }
              />
            ))}
          </FlowList>
        </Section>
      )}
      {(node.type === "automation" || node.type === "playbook") && href && (
        <RecentRuns node={node} href={href} />
      )}
    </div>
  );
}

/**
 * A box, a band or the person's ribbon of the Engine's river (frame contract
 * 41): its words, how many it holds and how many need a look, then its
 * automations (copies of one as one line), each a row that selects the
 * automation (its read top to bottom is the story of one automation), and
 * the processes a person starts when it holds them.
 */
function RiverPanel({
  detail,
  onSelect,
  onClose,
  closeLabel,
}: {
  detail: RiverDetail;
  onSelect: (s: MapSelection) => void;
  onClose: () => void;
  closeLabel: string;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const [all, setAll] = useState(false);
  const { pick } = detail;
  const kinds = (slugs: string[]) =>
    slugs.map((k) => resolveObjectNoun(k, locale) || humanizeToken(k));
  const created = kinds(
    engineRiverCreatedKinds(detail.rows.map((r) => r.lead))
  );
  const words =
    pick.kind === "box"
      ? engineRiverBoxWords(pick.column, pick.key, locale, created)
      : pick.kind === "band"
        ? {
            name: `${engineRiverBoxWords(pick.column, pick.source, locale).name} → ${
              engineRiverBoxWords(
                (pick.column + 1) as 1 | 2,
                pick.target,
                locale
              ).name
            }`,
            sub: "",
          }
        : { name: t("river.skip"), sub: "" };
  const rows = all ? detail.rows : detail.rows.slice(0, RIVER_ROWS_CAP);
  return (
    <div className="flex flex-col gap-6" data-panel="river">
      <DetailHead
        title={words.name}
        meta={
          <>
            {words.sub && <span className="w-full">{words.sub}</span>}
            <span>
              {t("river.count", { n: detail.total })}
              {detail.person > 0
                ? ` · ${t("river.person", { n: detail.person })}`
                : ""}
            </span>
            {detail.errors > 0 && (
              <StateMark
                state={{
                  mark: "error",
                  words: t("river.errors", { n: detail.errors }),
                }}
              />
            )}
            {detail.warnings > 0 && (
              <StateMark
                state={{
                  mark: "warning",
                  words: t("river.warnings", { n: detail.warnings }),
                }}
              />
            )}
          </>
        }
        closeLabel={closeLabel}
        onClose={onClose}
      />
      {detail.rows.length > 0 && (
        <Section title={t("river.automations")} count={detail.rows.length}>
          <div className="-mx-2 flex flex-col">
            {rows.map(({ lead, copies }) => {
              const attention = engineAttentionOf(lead);
              return (
                <SelectRow
                  key={lead.id}
                  onSelect={() => onSelect({ type: "automation", id: lead.id })}
                >
                  {attention && (
                    <StateMark
                      state={{
                        mark: attention,
                        words: t(
                          attention === "error"
                            ? "state.error"
                            : "state.warning"
                        ),
                      }}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {lead.name || t("part.automation")}
                  </span>
                  {copies > 1 && (
                    <span className="shrink-0 text-foreground/55">
                      {t("river.copies", { n: copies })}
                    </span>
                  )}
                </SelectRow>
              );
            })}
          </div>
          {detail.rows.length > RIVER_ROWS_CAP && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              className="self-start"
              onPress={() => setAll((v) => !v)}
            >
              {all
                ? t("river.showFewer")
                : t("river.showAll", { n: detail.rows.length })}
            </Button>
          )}
        </Section>
      )}
      {detail.person > 0 && (
        <Section title={t("river.personTitle")} count={detail.person}>
          <p className="text-[12px] text-foreground/65">
            {t("river.personBody")}
          </p>
          <div className="-mx-2 flex flex-col">
            <DoorRow href={navHref("processes")}>
              {t("river.personDoor")}
            </DoorRow>
          </div>
        </Section>
      )}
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
  if (detail.detail.type === "river")
    return (
      <RiverPanel
        detail={detail.detail}
        onSelect={onSelect}
        onClose={onClose}
        closeLabel={closeLabel}
      />
    );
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
