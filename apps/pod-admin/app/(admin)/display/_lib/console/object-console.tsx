"use client";

/**
 * One item of a Display section (a look, a cell, a page) open in the console
 * (founder-validated design, 6 Dec 2026): ONE header (the trail back to the
 * section, the item's mark and name, ONE state badge, at most one primary and
 * a ⋯ menu), the CANVAS (the thing itself, with a switch between its views)
 * and ONE inspector beside it (tabs by type; in each tab the first section
 * open, the others folded). From 1100 px the inspector is docked beside the
 * canvas, like the review page's list beside its detail; below, it is a
 * drawer opened from the header (Esc and the ✕ close it, HeroUI's drawer
 * keeps the focus inside while it is open).
 *
 * Pod admin chrome only: what the canvas draws is the item's own renderer
 * (a cell in its frame, a page in its page frame), never re-drawn here.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Tab,
  Tabs,
} from "@heroui/react";
import { ChevronRight, MoreHorizontal, PanelRight } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { useMediaQuery } from "../../../../../lib/use-media-query";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { DetailDrawer } from "../../../components/detail-drawer";
import { SegmentedChoice } from "../../../components/segmented-choice";
import { StatusPill, type StatusKind } from "../../../components/status-pill";
import { CATALOGS } from "../copy";

/** From this window width the inspector is docked; below, a drawer. */
export const INSPECTOR_DOCKED = "(min-width: 1100px)";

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

export interface InspectorTab {
  key: string;
  label: string;
  content: ReactNode;
}

export function ObjectConsole<K extends string>({
  back,
  Icon,
  title,
  badge,
  summary,
  primary,
  menu = [],
  views,
  view,
  onView,
  canvasCaption,
  canvas,
  inspector,
}: {
  /** The trail: the section's list. */
  back: { href: string; label: string };
  Icon: LucideIcon;
  title: string;
  /** The ONE state mark of the header. */
  badge?: { kind: StatusKind; label: string } | null;
  summary?: ReactNode;
  /** At most one: the next move. */
  primary?: ReactNode;
  /** The ⋯ menu; omitted when empty. */
  menu?: readonly ConsoleMenuItem[];
  /** The canvas's views; the switch is drawn only with two or more. */
  views: readonly ConsoleView<K>[];
  view: K;
  onView: (next: K) => void;
  /** One quiet line over the canvas (what it is drawn on). */
  canvasCaption?: ReactNode;
  canvas: ReactNode;
  inspector: readonly InspectorTab[];
}) {
  const t = useT(CATALOGS);
  const docked = useMediaQuery(INSPECTOR_DOCKED);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const panel = (
    <InspectorTabs tabs={inspector} label={t("console.inspector")} />
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            href={back.href}
            className="inline-flex w-fit items-center gap-1 rounded-sm text-[12px] font-medium text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {back.label}
            <ChevronRight className="h-3 w-3" aria-hidden />
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground/70">
              <Icon size={16} aria-hidden />
            </span>
            <h2 className="min-w-0 truncate font-heading text-[20px] font-medium tracking-tight text-foreground">
              {title}
            </h2>
            {badge && <StatusPill kind={badge.kind} label={badge.label} />}
          </div>
          {summary && (
            <p className="max-w-2xl text-[12.5px] text-foreground/65">
              {summary}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {primary}
          {!docked && (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              startContent={<PanelRight className="h-3.5 w-3.5" aria-hidden />}
              aria-expanded={drawerOpen}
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
          {(views.length > 1 || canvasCaption) && (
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
              {canvasCaption && (
                <span className="min-w-0 truncate text-[12px] text-foreground/65">
                  {canvasCaption}
                </span>
              )}
            </div>
          )}
          <div className="min-h-[16rem] rounded-2xl bg-foreground/[0.03] p-4 ring-1 ring-inset ring-foreground/10 sm:p-6">
            {canvas}
          </div>
        </section>
        {docked ? (
          <aside
            aria-label={t("console.inspector")}
            className="sticky top-4 min-w-0 border-l border-foreground/[0.08] pl-5"
          >
            {panel}
          </aside>
        ) : (
          <DetailDrawer
            isOpen={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            title={title}
          >
            {panel}
          </DetailDrawer>
        )}
      </div>
    </div>
  );
}

/** The inspector's tabs: one tab list, the current tab's sections under it. */
function InspectorTabs({
  tabs,
  label,
}: {
  tabs: readonly InspectorTab[];
  label: string;
}) {
  if (tabs.length === 1) return <>{tabs[0]!.content}</>;
  return (
    <Tabs
      aria-label={label}
      variant="underlined"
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
        className="flex w-full items-center gap-1.5 rounded-sm py-1.5 text-left text-[13px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
