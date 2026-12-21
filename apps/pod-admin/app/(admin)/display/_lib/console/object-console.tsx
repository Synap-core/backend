"use client";

/**
 * One item of a Building blocks section (a look, a cell) as its OWN full
 * page (founder, 7 Dec 2026; design validated 6 Dec 2026): ONE header (the
 * trail Building blocks › its section, the section's last crumb with a menu of its
 * siblings; the item's mark and name as the page's h1, ONE state badge, at
 * most one primary and a ⋯ menu), the CANVAS (the thing itself, with a
 * switch between its views) and ONE inspector beside it (tabs by type; in
 * each tab the first section open, the others folded). From 1024 px (`LG_UP`,
 * the Review page's breakpoint) the inspector is docked beside the canvas,
 * sticky and scrolling on its own; below, it is a drawer opened from the
 * header (Esc and the ✕ close it, HeroUI's drawer keeps the focus inside
 * while it is open): an editing inspector over a narrow canvas, where the
 * page grammar would stack a rail under the body.
 *
 * Pod admin chrome only: what the canvas draws is the item's own renderer
 * (a cell in its frame, a page in its page frame), never re-drawn here.
 *
 * "Open as its own page" (founder, 7 Dec 2026) is a small icon button at the
 * end of the canvas's switch row, never a header button or a ⋯ item: it opens
 * the item's reader page (`/open/cell/<key>`, `/open/document/<id>`), the
 * same one a shared link opens, in this tab.
 *
 * A SHEET (design f1979d03, "Use it for…") takes the inspector's place while
 * it is open: one side only, never a second panel beside the inspector.
 * Docked, it is drawn with its title and a ✕; below 1024 px it opens in the
 * same drawer.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Tab,
  Tabs,
  Tooltip,
} from "@heroui/react";
import {
  ChevronRight,
  Maximize2,
  MoreHorizontal,
  PanelRight,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useId, useState, type ReactNode } from "react";
import { navHref, navLabel } from "../../../../../lib/console-nav";
import { LG_UP, useMediaQuery } from "../../../../../lib/use-media-query";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { DetailDrawer } from "../../../components/detail-drawer";
import { markChipStyle } from "../../../components/gallery-card";
import { SegmentedChoice } from "../../../components/segmented-choice";
import { StatusPill, type StatusKind } from "../../../components/status-pill";
import { CATALOGS } from "../copy";
import type { ConsoleSectionKey } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { SiblingMenu } from "./section-tree";

/**
 * From this window width the inspector is docked; below, a drawer. The
 * Review page docks its detail at the same width: one breakpoint for both
 * list-and-detail pages.
 */
export const INSPECTOR_DOCKED = LG_UP;

/**
 * The trail of an item's page: its section's list (with the filters it was
 * opened from), the section's words, and the section itself (its sibling
 * menu reads the section's items).
 */
export interface ConsoleBack {
  href: string;
  label: string;
  section: ConsoleSectionKey;
}

export interface ConsoleView<K extends string = string> {
  key: K;
  label: string;
}

export interface ConsoleMenuItem {
  key: string;
  label: string;
  onPress?: () => void;
  href?: string;
  danger?: boolean;
}

/** A step-by-step task that takes the inspector's place while it is open. */
export interface ConsoleSheet {
  title: string;
  content: ReactNode;
  onClose: () => void;
}

export interface InspectorTab {
  key: string;
  label: string;
  content: ReactNode;
}

/** What the canvas may ask of the console: show one inspector tab. */
export interface ConsoleCanvasApi {
  /** Select the inspector's `tab`; under 1024 px, open its drawer too. */
  openInspector: (tab: string) => void;
}

export function ObjectConsole<K extends string>({
  back,
  Icon,
  color,
  title,
  badge,
  summary,
  primary,
  menu = [],
  views,
  view,
  onView,
  canvasCaption,
  pageHref,
  canvas,
  inspector,
  sheet = null,
}: {
  /** The trail: the section's list. */
  back: ConsoleBack;
  Icon: LucideIcon;
  /** The item's type colour (`objectMark`): tints its glyph chip. */
  color?: string;
  title: string;
  /** The ONE state mark of the header. */
  badge?: { kind: StatusKind; label: string } | null;
  summary?: ReactNode;
  /**
   * At most one: the next move. A function when the move opens an inspector
   * tab (Apply to a kind opens Used by).
   */
  primary?: ReactNode | ((api: ConsoleCanvasApi) => ReactNode);
  /** The ⋯ menu; omitted when empty. */
  menu?: readonly ConsoleMenuItem[];
  /** The canvas's views; the switch is drawn only with two or more. */
  views: readonly ConsoleView<K>[];
  view: K;
  onView: (next: K) => void;
  /** One quiet line over the canvas (what it is drawn on). */
  canvasCaption?: ReactNode;
  /** The item's own page: the small icon at the end of the switch row. */
  pageHref?: string | null;
  /** The thing itself; a function when its states lead to the inspector. */
  canvas: ReactNode | ((api: ConsoleCanvasApi) => ReactNode);
  inspector: readonly InspectorTab[];
  /** Open: drawn in the inspector's place (one side only). */
  sheet?: ConsoleSheet | null;
}) {
  const t = useT(CATALOGS);
  const docked = useMediaQuery(INSPECTOR_DOCKED);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const openInspector = (key: string) => {
    setTab(key);
    if (!docked) setDrawerOpen(true);
  };
  // Widening the window docks the inspector: a drawer left open would come
  // back open the next time the window narrows.
  useEffect(() => {
    if (docked) setDrawerOpen(false);
  }, [docked]);
  const panel = sheet ? (
    sheet.content
  ) : (
    <InspectorTabs
      tabs={inspector}
      label={t("console.inspector")}
      selected={tab}
      onSelect={setTab}
    />
  );
  const closeSheet = t("console.closeSheet", { name: sheet?.title ?? "" });
  const pageName = t("console.openPage");
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <ConsoleTrail back={back} />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={[
                "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                color ? "" : "bg-foreground/[0.06] text-foreground/70",
              ].join(" ")}
              style={color ? markChipStyle(color) : undefined}
            >
              <Icon size={16} aria-hidden />
            </span>
            <h1 className="min-w-0 truncate font-heading text-[22px] font-medium tracking-tight text-foreground">
              {title}
            </h1>
            {badge && <StatusPill kind={badge.kind} label={badge.label} />}
          </div>
          {summary && (
            <p className="max-w-2xl text-[12.5px] text-foreground/65">
              {summary}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {typeof primary === "function" ? primary({ openInspector }) : primary}
          {!docked && (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              startContent={<PanelRight className="h-3.5 w-3.5" aria-hidden />}
              aria-haspopup="dialog"
              onPress={() => setDrawerOpen(true)}
            >
              {t("console.inspector")}
            </Button>
          )}
          {menu.length > 0 && (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={t("console.more", { name: title })}
                  title={t("console.more", { name: title })}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={t("console.more", { name: title })}>
                {menu.map((item) =>
                  item.href ? (
                    <DropdownItem key={item.key} as={Link} href={item.href}>
                      {item.label}
                    </DropdownItem>
                  ) : (
                    <DropdownItem
                      key={item.key}
                      onPress={item.onPress}
                      className={item.danger ? "text-danger" : undefined}
                      color={item.danger ? "danger" : "default"}
                    >
                      {item.label}
                    </DropdownItem>
                  )
                )}
              </DropdownMenu>
            </Dropdown>
          )}
        </div>
      </header>

      <div
        className={
          docked
            ? "grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-6"
            : "flex flex-col"
        }
      >
        <section aria-label={title} className="flex min-w-0 flex-col gap-3">
          {(views.length > 1 || canvasCaption || pageHref) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {views.length > 1 ? (
                <SegmentedChoice<K>
                  ariaLabel={t("console.views")}
                  active={view}
                  onSelect={onView}
                  options={views}
                />
              ) : (
                <span />
              )}
              <div className="flex min-w-0 items-center gap-2">
                {canvasCaption && (
                  <span className="min-w-0 truncate text-[12px] text-foreground/65">
                    {canvasCaption}
                  </span>
                )}
                {pageHref && (
                  <Tooltip content={pageName} delay={300} closeDelay={0}>
                    <Button
                      as={Link}
                      href={pageHref}
                      isIconOnly
                      size="sm"
                      variant="light"
                      radius="md"
                      aria-label={pageName}
                      className="text-foreground/65"
                    >
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </Tooltip>
                )}
              </div>
            </div>
          )}
          <div className="min-h-[16rem] rounded-2xl bg-foreground/[0.03] p-4 ring-1 ring-inset ring-foreground/10 sm:p-6">
            {typeof canvas === "function" ? canvas({ openInspector }) : canvas}
          </div>
        </section>
        {docked ? (
          <aside
            aria-label={t("console.inspector")}
            // Sticky beside the canvas, at most the window's height (under
            // the top nav), scrolling on its own: a long Used-by list stays
            // in reach.
            className="sticky top-4 max-h-[calc(100dvh-5rem)] min-w-0 overflow-y-auto overscroll-contain border-l border-foreground/[0.08] pl-5 pr-1"
          >
            {sheet ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 pt-1">
                  <h2 className="min-w-0 truncate text-[14px] font-medium text-foreground">
                    {sheet.title}
                  </h2>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    radius="md"
                    aria-label={closeSheet}
                    title={closeSheet}
                    onPress={sheet.onClose}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
                {panel}
              </div>
            ) : (
              panel
            )}
          </aside>
        ) : (
          <DetailDrawer
            // An open sheet opens the drawer; closing the drawer closes it.
            isOpen={drawerOpen || sheet !== null}
            onClose={() => {
              setDrawerOpen(false);
              sheet?.onClose();
            }}
            title={sheet?.title ?? title}
          >
            {panel}
          </DetailDrawer>
        )}
      </div>
    </div>
  );
}

/**
 * The item page's trail (page-grammar §5: the trail IS "where am I", no
 * "← Back"): Building blocks › its section (the list it was opened from, with its
 * filters), then a menu of the section's other items.
 */
export function ConsoleTrail({ back }: { back: ConsoleBack }) {
  const t = useT(CATALOGS);
  const crumb = `rounded-sm text-[12px] font-medium text-foreground/65 hover:text-foreground ${FOCUS_OUTLINE}`;
  return (
    <nav aria-label={t("trail.label")}>
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        <li className="flex items-center gap-1">
          <Link href={navHref("buildingBlocks")} className={crumb}>
            {navLabel("buildingBlocks")}
          </Link>
          <ChevronRight className="h-3 w-3 text-foreground/55" aria-hidden />
        </li>
        <li className="flex items-center gap-0.5">
          <Link href={back.href} className={crumb}>
            {back.label}
          </Link>
          <Suspense fallback={null}>
            <SiblingMenu section={back.section} label={back.label} />
          </Suspense>
        </li>
      </ol>
    </nav>
  );
}

/**
 * An item page whose item is not there: the page keeps its trail, and says
 * whether the list could not be read (with Try again) or the item is gone or
 * out of reach (page-grammar §6: gone / no access is a state of the page).
 */
export function ConsoleItemMissing({
  back,
  failed,
  failedMessage,
  onRetry,
}: {
  back: ConsoleBack;
  failed: boolean;
  failedMessage: string;
  onRetry: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ConsoleTrail back={back} />
      <div
        role="status"
        className="flex flex-col items-start gap-2 rounded-2xl bg-foreground/[0.03] p-6 ring-1 ring-inset ring-foreground/10"
      >
        <p
          className={`text-[13px] ${failed ? "text-status-down" : "text-foreground/80"}`}
        >
          {failed ? failedMessage : t("console.notFound")}
        </p>
        {failed ? (
          <Button size="sm" variant="flat" radius="md" onPress={onRetry}>
            {t("console.tryAgain")}
          </Button>
        ) : (
          <Link
            href={back.href}
            className={`rounded-sm text-[12.5px] underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
          >
            {t("console.backTo", { section: back.label })}
          </Link>
        )}
      </div>
    </div>
  );
}

/** The inspector's tabs: one tab list, the current tab's sections under it. */
function InspectorTabs({
  tabs,
  label,
  selected,
  onSelect,
}: {
  tabs: readonly InspectorTab[];
  label: string;
  /** The tab shown; null = the first. */
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  if (tabs.length === 1) return <>{tabs[0]!.content}</>;
  const current = tabs.find((tab) => tab.key === selected)?.key ?? tabs[0]!.key;
  return (
    <Tabs
      aria-label={label}
      variant="underlined"
      selectedKey={current}
      onSelectionChange={(key) => onSelect(String(key))}
      classNames={{
        tabList: "gap-4 px-0",
        tab: "h-9 px-1",
        cursor: "bg-primary",
        tabContent:
          "text-[12.5px] font-medium text-foreground/65 group-data-[selected=true]:text-foreground",
        panel: "px-0 pt-2",
      }}
    >
      {tabs.map((tab) => (
        <Tab key={tab.key} title={tab.label}>
          {tab.content}
        </Tab>
      ))}
    </Tabs>
  );
}

/**
 * One section of an inspector tab: a row that folds what it holds. The first
 * section of a tab opens by default; the others wait folded. It reads as one
 * more row of the inspector (a hairline above), never a box in a box.
 */
export function InspectorSection({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count?: number | null;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="border-t border-foreground/[0.06] py-2 first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center gap-1.5 rounded-sm py-1.5 text-left text-[13px] font-medium text-foreground ${FOCUS_OUTLINE}`}
      >
        <ChevronRight
          aria-hidden
          className={`h-3.5 w-3.5 shrink-0 text-foreground/55 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {typeof count === "number" && (
          <span className="text-[11.5px] tabular-nums text-foreground/55">
            {count}
          </span>
        )}
      </button>
      <div id={id} hidden={!open} className="pb-2 pl-5 pt-1">
        {children}
      </div>
    </div>
  );
}

/** A label and its value, one line of an inspector section. */
export function InspectorFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-[12.5px]">
      <span className="shrink-0 text-foreground/65">{label}</span>
      <span className="min-w-0 text-right text-foreground">{children}</span>
    </div>
  );
}
