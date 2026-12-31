"use client";

/**
 * The console's navigation, in three widths, from ONE list (`lib/console-nav.ts`):
 *
 *   • ≥ lg     — 224px sidebar of SECTIONS in groups (collapsible to the rail;
 *                the choice is remembered per browser). A section's row opens
 *                its page; its arrow lists its pages beneath it;
 *   • md – lg  — 56px icon rail: one icon per section, labels in tooltips;
 *   • < md     — `NavDrawer`, a left drawer opened from TopNav's menu button:
 *                Search first (the top bar has no room for it on a phone),
 *                then the same sections with 44px touch rows, the viewer last.
 *
 * Width is CSS (no layout flash on first paint), the collapse choice included
 * (`lib/nav-collapsed.ts`); JS only decides whether the rail's tooltips are
 * live. Sections and who sees them come from `navFor` (decision 8ec6b558),
 * for the console the viewer is shown. The role shapes the offer, never the
 * data. What is set up once is behind one row at the foot, Settings
 * (decision 7020a986), whose pages have a menu of their own
 * (`scope-nav/settings-side-nav.tsx`), so this nav is never drawn on one.
 *
 * A section's list is open when the page you are on is in it, and when you
 * opened it with its arrow (remembered per browser, `NAV_OPEN_KEY`).
 */

import {
  Avatar,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Dropdown,
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  Kbd,
  Tooltip,
} from "@heroui/react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import {
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PanelRightDashed,
  Search,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState, type MouseEvent } from "react";

import {
  activeNavId,
  activeSectionId,
  navFor,
  settingsHref,
  type NavGroupView,
  type NavId,
  type NavItem,
  type NavSection,
  type NavSectionView,
  type SettingsGroup,
  type SettingsPage,
} from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { useBeside } from "../../_lib/beside/beside-host";
import { opensBesideOnClick } from "../../_lib/beside/beside-model";
import { CATALOGS as BESIDE_CATALOGS } from "../../_lib/beside/copy";
import { useMarketplaceModal } from "../marketplace/_lib/marketplace-modal";
import { NAV_ICONS } from "./nav-icons";
import { en, fr } from "./copy";
import {
  NAV_COLLAPSED_ATTR,
  NAV_COLLAPSED_KEY,
} from "../../../lib/nav-collapsed";
import {
  useConsoleBadges,
  type BadgeTone,
  type NavBadge,
  type NavBadges,
} from "./side-nav-badges";
import { useConsoleRole, useViewAs } from "./side-nav-role";
import { LG_UP, useMediaQuery } from "../../../lib/use-media-query";

const BADGE_PILL: Record<BadgeTone, string> = {
  down: "bg-status-down/15 text-status-down",
  stale: "bg-status-stale/15 text-status-stale",
  review: "bg-primary/15 text-primary-900",
};

const BADGE_DOT: Record<BadgeTone, string> = {
  down: "bg-status-down",
  stale: "bg-status-stale",
  review: "bg-primary",
};

const CATALOGS = { en, fr };
type ShellKey = keyof typeof en;

/** The browser's remembered open sections. The ONE place it is named. */
export const NAV_OPEN_KEY = "pod-console.nav-open";

/**
 * The words of the nav: a group, a section, a page of a section's list, and
 * Settings' own groups and pages. Exported for the scope's sidebar
 * (`scope-nav/scope-side-nav.tsx`), which draws Interfaces, Data and Engine
 * with the same words, and for every other place that names a page of the nav.
 */
export function useNavWords() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  return {
    group: (id: string) => t(`nav.group.${id}` as ShellKey),
    section: (section: NavSection) =>
      section.kind
        ? resolveObjectNounPlural(section.kind, locale)
        : t(`nav.section.${section.id}` as ShellKey),
    page: (item: NavItem) =>
      item.kind
        ? resolveObjectNounPlural(item.kind, locale)
        : t(`nav.page.${item.id}` as ShellKey),
    settings: t("nav.settings"),
    settingsGroup: (group: SettingsGroup) =>
      t(`settings.group.${group.id}` as ShellKey),
    settingsPage: (page: SettingsPage) =>
      t(`settings.page.${page.id}` as ShellKey),
    toggle: (open: boolean, section: string) =>
      t(open ? "nav.section.hide" : "nav.section.show", { section }),
  };
}

/** The sections this viewer sees, and where the page they are on sits. */
function useNavState(): {
  groups: NavGroupView[];
  activeSection: string | null;
  activePage: NavId | null;
  badges: NavBadges;
} {
  const role = useConsoleRole();
  const pathname = usePathname() ?? "";
  return {
    groups: navFor(role),
    activeSection: activeSectionId(pathname, role),
    activePage: activeNavId(pathname),
    badges: useConsoleBadges(),
  };
}

/** The badge a section's row carries: its landing page's. */
function sectionBadge(
  view: NavSectionView,
  badges: NavBadges
): NavBadge | undefined {
  return view.section.landing ? badges[view.section.landing] : undefined;
}

/**
 * The Marketplace's row opens the Marketplace window over the page (decision
 * 7020a986). It stays a link to the Marketplace page: a ctrl, middle or any
 * modified click follows it, and so does every click where there is no window.
 */
function useOpensWindow(view: NavSectionView): {
  "aria-haspopup"?: "dialog";
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
} {
  const marketplace = useMarketplaceModal();
  if (view.section.id !== "marketplace" || !marketplace) return {};
  return {
    "aria-haspopup": "dialog",
    onClick: (e) => {
      if (!opensBesideOnClick(e)) return;
      e.preventDefault();
      marketplace.open();
    },
  };
}

/** What the arrows chose: a section opened (true) or closed (false) by hand. */
export type NavOpenChoices = Readonly<Record<string, boolean>>;

/**
 * PURE: whether a section's list is open. Your choice wins; with none, the
 * list of the section you are in is open and the others are closed. Only
 * the arrows write choices, so visiting a section never pins its list open.
 */
export function isSectionOpen(
  choices: NavOpenChoices,
  id: string,
  activeSection: string | null
): boolean {
  return choices[id] ?? id === activeSection;
}

/** PURE: the choices once the arrow of `id` is pressed. */
export function toggleSectionChoice(
  choices: NavOpenChoices,
  id: string,
  activeSection: string | null
): NavOpenChoices {
  return { ...choices, [id]: !isSectionOpen(choices, id, activeSection) };
}

/** The remembered choices, read leniently: anything but booleans is dropped. */
function readOpenChoices(): NavOpenChoices {
  const raw = window.localStorage.getItem(NAV_OPEN_KEY);
  const stored: unknown = raw ? JSON.parse(raw) : {};
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored).filter(
      (e): e is [string, boolean] => typeof e[1] === "boolean"
    )
  );
}

/**
 * Which section lists are open (`isSectionOpen`). First paint has no choices
 * (server and client alike), so only the active section's list is open; the
 * remembered choices are read once mounted. Storage can be absent or throw:
 * the arrows then still open and close, unremembered. The scope's sidebar
 * reads the same choices: a section opened in one is open in the other.
 */
export function useOpenSections(
  activeSection: string | null
): [(id: string) => boolean, (id: string) => void] {
  const [choices, setChoices] = useState<NavOpenChoices>({});
  useEffect(() => {
    try {
      setChoices(readOpenChoices());
    } catch {
      // Not remembered: the lists start from the active section.
    }
  }, []);
  const toggle = useCallback(
    (id: string) => {
      setChoices((prev) => {
        const next = toggleSectionChoice(prev, id, activeSection);
        try {
          window.localStorage.setItem(NAV_OPEN_KEY, JSON.stringify(next));
        } catch {
          // Not remembered this time; the list still opens and closes.
        }
        return next;
      });
    },
    [activeSection]
  );
  const isOpen = useCallback(
    (id: string) => isSectionOpen(choices, id, activeSection),
    [choices, activeSection]
  );
  return [isOpen, toggle];
}

// ─── Preferences ────────────────────────────────────────────────────

/**
 * The ≥lg collapse choice. The pre-paint script already put it on `<html>`;
 * state starts false on server and client alike (no hydration mismatch) and
 * reads the attribute once mounted — it only drives aria and tooltips, the
 * widths follow the attribute in CSS.
 */
function useCollapsedPreference(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(document.documentElement.hasAttribute(NAV_COLLAPSED_ATTR));
  }, []);
  const update = (next: boolean) => {
    setCollapsed(next);
    document.documentElement.toggleAttribute(NAV_COLLAPSED_ATTR, next);
    try {
      window.localStorage.setItem(NAV_COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      // Not remembered this time; the toggle still works.
    }
  };
  return [collapsed, update];
}

// ─── Desktop sidebar / rail ─────────────────────────────────────────

export function SideNav() {
  const { groups, activeSection, activePage, badges } = useNavState();
  const words = useNavWords();
  const t = useT(CATALOGS);
  // The beside panel's switch: the one place it always comes back on
  // (`app/_lib/beside`), for every viewer.
  const beside = useBeside();
  const tb = useT(BESIDE_CATALOGS);
  const [listOpen, toggle] = useOpenSections(activeSection);
  const [collapsed, setCollapsed] = useCollapsedPreference();
  const wide = useMediaQuery(LG_UP);
  // The rail shows below lg always, and at lg when the owner collapsed it.
  const rail = collapsed || !wide;

  return (
    <nav
      aria-label={t("nav.label")}
      className={[
        "pa-chrome hidden shrink-0 flex-col overflow-y-auto border-r border-foreground/[0.05] px-2 py-3 md:flex",
        "w-14 lg:w-56 lg:nav-collapsed:w-14",
      ].join(" ")}
    >
      {groups.map((group) => (
        <div key={group.id}>
          {group.label ? (
            <>
              {/* Rail: a hairline between groups; wide: the group's name. */}
              <div
                aria-hidden
                className="mx-2 my-2 h-px bg-foreground/[0.06] lg:hidden lg:nav-collapsed:block"
              />
              <p className="hidden px-2.5 pb-1.5 pt-3.5 type-label font-semibold uppercase tracking-[0.08em] text-foreground/65 lg:block lg:nav-collapsed:hidden">
                {words.group(group.id)}
              </p>
            </>
          ) : null}
          <ul className="flex flex-col gap-px">
            {group.sections.map((view) => (
              <li key={view.section.id}>
                <SidebarSection
                  view={view}
                  label={words.section(view.section)}
                  pageLabel={words.page}
                  toggleLabel={words.toggle(
                    listOpen(view.section.id),
                    words.section(view.section)
                  )}
                  activeSection={activeSection}
                  activePage={activePage}
                  badge={sectionBadge(view, badges)}
                  open={listOpen(view.section.id)}
                  onToggle={() => toggle(view.section.id)}
                  rail={rail}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}

      <div className="mt-auto flex flex-col gap-px pt-3">
        <Tooltip
          content={words.settings}
          placement="right"
          delay={300}
          closeDelay={0}
          isDisabled={!rail}
        >
          <Link
            href={settingsHref("profile")}
            className={[
              "flex h-8 items-center gap-2.5 rounded-lg type-caption tracking-tight transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              SECTION_FIT.responsive.align,
              "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground",
            ].join(" ")}
          >
            <SlidersHorizontal
              className="h-4 w-4 shrink-0"
              strokeWidth={2}
              aria-hidden
            />
            <span className={SECTION_FIT.responsive.label}>
              {words.settings}
            </span>
          </Link>
        </Tooltip>
        {beside && (
          <NavToggle
            // The shape says the state too, not the fill alone: a drawn
            // panel when on, a dashed one when off.
            Icon={beside.on ? PanelRight : PanelRightDashed}
            label={tb("nav.switch")}
            hint={tb("nav.switch.hint")}
            on={beside.on}
            onToggle={() => beside.setOn(!beside.on)}
            rail={rail}
          />
        )}
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? t("nav.expand.aria") : t("nav.collapse.aria")}
          aria-pressed={collapsed}
          className={[
            "hidden h-8 w-full items-center gap-2.5 rounded-lg px-2.5 type-meta text-foreground/65 lg:flex",
            "transition-colors hover:bg-content2/50 hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
            "nav-collapsed:justify-center nav-collapsed:px-0",
          ].join(" ")}
        >
          <PanelLeftOpen
            className="hidden h-4 w-4 shrink-0 nav-collapsed:block"
            aria-hidden
          />
          <PanelLeftClose
            className="h-4 w-4 shrink-0 nav-collapsed:hidden"
            aria-hidden
          />
          <span className="nav-collapsed:hidden">{t("nav.collapse")}</span>
        </button>
      </div>
    </nav>
  );
}

/**
 * The switch at the foot of the nav: "Open beside the page". A toggle
 * button (`aria-pressed`), the rail's icon in the 56px widths, its label and
 * state beside it when wide.
 */
function NavToggle({
  Icon,
  label,
  hint,
  on,
  onToggle,
  rail,
}: {
  Icon: LucideIcon;
  label: string;
  hint: string;
  on: boolean;
  onToggle: () => void;
  rail: boolean;
}) {
  return (
    <Tooltip
      content={label}
      placement="right"
      delay={300}
      closeDelay={0}
      isDisabled={!rail}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={on}
        title={hint}
        className={[
          "flex h-8 w-full items-center gap-2.5 rounded-lg type-meta transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
          "justify-center px-0 lg:justify-start lg:px-2.5",
          "lg:nav-collapsed:justify-center lg:nav-collapsed:px-0",
          on
            ? "bg-foreground/[0.07] font-semibold text-foreground"
            : "text-foreground/65 hover:bg-content2/50 hover:text-foreground",
        ].join(" ")}
      >
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
        <span className="sr-only lg:not-sr-only lg:nav-collapsed:sr-only">
          {label}
        </span>
      </button>
    </Tooltip>
  );
}

/** Whether the page you are on IS the section's row (not one of its pages). */
function rowIsCurrent(
  view: NavSectionView,
  activeSection: string | null,
  activePage: NavId | null
): boolean {
  if (activeSection !== view.section.id) return false;
  return !view.pages.some((p) => p.id === activePage);
}

/**
 * How a section's row sits in its column. `responsive`: the pod's sidebar,
 * a rail below lg and when collapsed, wide at lg (CSS, no flash). `wide`:
 * a column that is always wide (a scope's sidebar, 224px from md).
 */
const SECTION_FIT = {
  responsive: {
    align:
      "justify-center px-0 lg:justify-start lg:px-2.5 lg:nav-collapsed:justify-center lg:nav-collapsed:px-0",
    label: "sr-only truncate lg:not-sr-only lg:nav-collapsed:sr-only",
    wideOnly: "hidden lg:inline-flex lg:nav-collapsed:hidden",
    railOnly: "lg:hidden lg:nav-collapsed:block",
    list: "hidden lg:flex lg:nav-collapsed:hidden",
    // A section with pages: its link when wide, its menu in the rail.
    rowWithList: "hidden lg:flex lg:nav-collapsed:hidden",
    menu: "flex lg:hidden lg:nav-collapsed:flex",
  },
  wide: {
    align: "justify-start px-2.5",
    label: "truncate",
    wideOnly: "inline-flex",
    railOnly: "hidden",
    list: "flex",
    rowWithList: "flex",
    menu: "hidden",
  },
} as const;

/**
 * A section: its row (the link to its page, its badge) and, when it lists
 * pages, the arrow that opens the list beneath it. The rail shows the row's
 * icon only; there a section with pages opens a small menu of them
 * (`RailMenu`), so no page is without a door. Exported for the scope's
 * sidebar, which draws Data, Interfaces and Engine with it (`fit="wide"`).
 */
export function SidebarSection({
  view,
  label,
  pageLabel,
  toggleLabel,
  activeSection,
  activePage,
  badge,
  open,
  onToggle,
  rail,
  fit = "responsive",
}: {
  view: NavSectionView;
  label: string;
  pageLabel: (item: NavItem) => string;
  toggleLabel: string;
  activeSection: string | null;
  activePage: NavId | null;
  badge: NavBadge | undefined;
  open: boolean;
  onToggle: () => void;
  rail: boolean;
  fit?: keyof typeof SECTION_FIT;
}) {
  const Icon = NAV_ICONS[view.section.icon];
  const opensWindow = useOpensWindow(view);
  const current = rowIsCurrent(view, activeSection, activePage);
  const inside = activeSection === view.section.id && !current;
  const hasList = view.pages.length > 0;
  const listId = `nav-list-${view.section.id}`;
  // Wide-only pieces: hidden in the rail (md–lg, or collapsed at lg).
  const {
    align,
    label: labelFit,
    wideOnly,
    railOnly,
    list,
    rowWithList,
    menu,
  } = SECTION_FIT[fit];

  return (
    <>
      <div className="flex items-center gap-px">
        <Tooltip
          content={badge ? `${label} · ${badge.text}` : label}
          placement="right"
          delay={300}
          closeDelay={0}
          isDisabled={!rail}
        >
          <Link
            href={view.href}
            {...opensWindow}
            aria-current={current ? "page" : undefined}
            className={[
              "relative h-8 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 type-caption tracking-tight transition-colors",
              hasList ? rowWithList : "flex",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              align,
              current
                ? "bg-foreground/[0.07] font-semibold text-foreground"
                : inside
                  ? "font-semibold text-foreground hover:bg-content2/50"
                  : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground",
            ].join(" ")}
          >
            <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
            <span className={labelFit}>{label}</span>
            {badge && (
              <>
                <BadgePill badge={badge} className={`ml-auto ${wideOnly}`} />
                <span
                  aria-hidden
                  className={`absolute right-1.5 top-1 h-1.5 w-1.5 rounded-full ${BADGE_DOT[badge.tone]} ${railOnly}`}
                />
              </>
            )}
          </Link>
        </Tooltip>
        {hasList && (
          <RailMenu
            view={view}
            label={label}
            pageLabel={pageLabel}
            activePage={activePage}
            current={activeSection === view.section.id}
            badge={badge}
            className={menu}
          />
        )}
        {hasList && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-label={toggleLabel}
            className={[
              "h-8 w-7 shrink-0 items-center justify-center rounded-lg text-foreground/65 transition-colors",
              "hover:bg-content2/50 hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              wideOnly,
            ].join(" ")}
          >
            <ChevronRight
              className={[
                "h-3.5 w-3.5 transition-transform motion-reduce:transition-none",
                open ? "rotate-90" : "",
              ].join(" ")}
              strokeWidth={2}
              aria-hidden
            />
          </button>
        )}
      </div>
      {hasList && open && (
        <ul
          id={listId}
          className={`mb-1 ml-[18px] mt-px flex-col gap-px border-l border-foreground/[0.08] pl-2 ${list}`}
        >
          {view.pages.map((page) => (
            <li key={page.id}>
              <Link
                href={page.href}
                aria-current={activePage === page.id ? "page" : undefined}
                className={[
                  "flex h-7 items-center rounded-lg px-2 type-meta tracking-tight transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  activePage === page.id
                    ? "bg-foreground/[0.07] font-semibold text-foreground"
                    : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground",
                ].join(" ")}
              >
                <span className="truncate">{pageLabel(page)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The rail's door to a section with pages: its icon opens them as a menu,
 * the section's own page first.
 */
function RailMenu({
  view,
  label,
  pageLabel,
  activePage,
  current,
  badge,
  className,
}: {
  view: NavSectionView;
  label: string;
  pageLabel: (item: NavItem) => string;
  activePage: NavId | null;
  /** You are on the section, or on one of its pages. */
  current: boolean;
  badge: NavBadge | undefined;
  className: string;
}) {
  const Icon = NAV_ICONS[view.section.icon];
  const name = badge ? `${label} · ${badge.text}` : label;
  const pages = view.pages.map((page) => ({
    href: page.href,
    words: pageLabel(page),
    current: activePage === page.id,
  }));
  const own = pages.find((p) => p.href === view.href) ?? {
    href: view.href,
    words: label,
    current: current && !pages.some((p) => p.current),
  };
  const items = [own, ...pages.filter((p) => p.href !== view.href)];
  return (
    <Dropdown placement="right-start">
      <DropdownTrigger>
        <Button
          variant="light"
          radius="md"
          aria-label={name}
          title={name}
          className={[
            "relative h-8 w-full min-w-0 justify-center px-0",
            current
              ? "bg-foreground/[0.07] text-foreground"
              : "text-foreground/65",
            className,
          ].join(" ")}
        >
          <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
          {badge && (
            <span
              aria-hidden
              className={`absolute right-1.5 top-1 h-1.5 w-1.5 rounded-full ${BADGE_DOT[badge.tone]}`}
            />
          )}
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={label}>
        {items.map((item) => (
          <DropdownItem
            key={item.href}
            as={Link}
            href={item.href}
            aria-current={item.current ? "page" : undefined}
            className={item.current ? "font-semibold" : undefined}
          >
            {item.words}
          </DropdownItem>
        ))}
      </DropdownMenu>
    </Dropdown>
  );
}

function BadgePill({
  badge,
  className = "",
}: {
  badge: NavBadge;
  className?: string;
}) {
  return (
    <span
      className={[
        "h-[18px] min-w-5 items-center justify-center rounded-lg px-1.5 type-label font-semibold tabular-nums",
        BADGE_PILL[badge.tone],
        className,
      ].join(" ")}
    >
      {badge.text}
    </span>
  );
}

// ─── Phone drawer ───────────────────────────────────────────────────

/** The drawer's way into search: the top bar hides its own below `md`. */
export function DrawerSearch({
  onClose,
  onOpenSearch,
}: {
  onClose: () => void;
  onOpenSearch: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <button
      type="button"
      onClick={() => {
        onClose();
        onOpenSearch();
      }}
      className="mb-2 flex h-11 w-full items-center gap-3 rounded-lg bg-content2/40 px-3 text-left type-caption text-foreground/65 ring-1 ring-inset ring-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <Search className="h-4 w-4 shrink-0" aria-hidden />
      <span className="flex-1">{t("search.short")}</span>
      <Kbd keys={["command"]} className="hidden shrink-0 sm:inline-flex">
        K
      </Kbd>
    </button>
  );
}

interface NavDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenSearch: () => void;
  podHost?: string;
  operatorEmail?: string;
  operatorName?: string;
}

export function NavDrawer({
  isOpen,
  onClose,
  onOpenSearch,
  podHost,
  operatorEmail,
  operatorName,
}: NavDrawerProps) {
  const role = useConsoleRole();
  const { podRole } = useViewAs();
  const { groups, activeSection, activePage, badges } = useNavState();
  const words = useNavWords();
  const t = useT(CATALOGS);
  const [listOpen, toggle] = useOpenSections(activeSection);

  const who = operatorName ?? operatorEmail ?? t("user.signedIn");
  const initial = who.charAt(0).toUpperCase();

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      placement="left"
      size="xs"
      classNames={{
        base: "max-w-[300px] rounded-none",
        // A 44px target: HeroUI's default ✕ is too small for a thumb.
        closeButton:
          "right-2 top-2 flex h-11 w-11 items-center justify-center text-foreground/65",
      }}
    >
      <DrawerContent>
        <DrawerHeader className="flex flex-col gap-0.5 pb-2 pl-4 pr-14 pt-4">
          <span className="type-caption font-semibold text-foreground">
            {t("brand")}
          </span>
          {podHost && (
            <span className="truncate font-mono type-label text-foreground/65">
              {podHost}
            </span>
          )}
        </DrawerHeader>
        <DrawerBody className="gap-0 px-2 py-1">
          <DrawerSearch onClose={onClose} onOpenSearch={onOpenSearch} />
          <nav aria-label={t("nav.label")}>
            {groups.map((group) => (
              <div key={group.id}>
                {group.label && (
                  <p className="px-3 pb-1 pt-3 type-label font-semibold uppercase tracking-[0.08em] text-foreground/65">
                    {words.group(group.id)}
                  </p>
                )}
                <ul className="flex flex-col gap-px">
                  {group.sections.map((view) => (
                    <li key={view.section.id}>
                      <DrawerSection
                        view={view}
                        label={words.section(view.section)}
                        pageLabel={words.page}
                        toggleLabel={words.toggle(
                          listOpen(view.section.id),
                          words.section(view.section)
                        )}
                        activeSection={activeSection}
                        activePage={activePage}
                        badge={sectionBadge(view, badges)}
                        open={listOpen(view.section.id)}
                        onToggle={() => toggle(view.section.id)}
                        onNavigate={onClose}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <Link
            href={settingsHref("profile")}
            onClick={onClose}
            className={[
              "mt-2 flex h-11 shrink-0 items-center gap-3 rounded-lg px-3 type-row-title transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              "font-medium text-foreground/75 hover:bg-content2/50 hover:text-foreground",
            ].join(" ")}
          >
            <SlidersHorizontal
              className="h-[18px] w-[18px] shrink-0"
              strokeWidth={2}
              aria-hidden
            />
            {words.settings}
          </Link>
        </DrawerBody>
        <DrawerFooter className="border-t border-foreground/[0.05] px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Avatar
              size="sm"
              showFallback
              fallback={
                <span className="type-label font-medium">{initial}</span>
              }
              className="h-8 w-8 shrink-0"
            />
            <div className="flex min-w-0 flex-col">
              <span className="truncate type-caption font-medium text-foreground">
                {who}
              </span>
              <span className="type-meta text-foreground/65">
                {t(`role.${podRole ?? role}`)}
              </span>
            </div>
          </div>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * A section in the phone drawer: 44px rows, its list beneath its arrow.
 * Exported for the scope's sidebar sheet.
 */
export function DrawerSection({
  view,
  label,
  pageLabel,
  toggleLabel,
  activeSection,
  activePage,
  badge,
  open,
  onToggle,
  onNavigate,
}: {
  view: NavSectionView;
  label: string;
  pageLabel: (item: NavItem) => string;
  toggleLabel: string;
  activeSection: string | null;
  activePage: NavId | null;
  badge: NavBadge | undefined;
  open: boolean;
  onToggle: () => void;
  onNavigate: () => void;
}) {
  const Icon = NAV_ICONS[view.section.icon];
  const opensWindow = useOpensWindow(view);
  const current = rowIsCurrent(view, activeSection, activePage);
  const hasList = view.pages.length > 0;
  const listId = `nav-drawer-list-${view.section.id}`;
  return (
    <>
      <div className="flex items-center gap-px">
        <Link
          href={view.href}
          aria-haspopup={opensWindow["aria-haspopup"]}
          // Navigating closes the drawer: a drawer left over the page the
          // reader asked for would hide it (also when they tap the page they
          // are on).
          onClick={(e) => {
            onNavigate();
            opensWindow.onClick?.(e);
          }}
          aria-current={current ? "page" : undefined}
          className={[
            "flex h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 type-row-title transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
            current
              ? "bg-foreground/[0.07] font-semibold text-foreground"
              : "font-medium text-foreground/75 hover:bg-content2/50 hover:text-foreground",
          ].join(" ")}
        >
          <Icon
            className="h-[18px] w-[18px] shrink-0"
            strokeWidth={2}
            aria-hidden
          />
          <span className="flex-1 truncate">{label}</span>
          {badge && <BadgePill badge={badge} className="inline-flex" />}
        </Link>
        {hasList && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-label={toggleLabel}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-foreground/65 hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <ChevronRight
              className={[
                "h-4 w-4 transition-transform motion-reduce:transition-none",
                open ? "rotate-90" : "",
              ].join(" ")}
              strokeWidth={2}
              aria-hidden
            />
          </button>
        )}
      </div>
      {hasList && open && (
        <ul
          id={listId}
          className="mb-1 ml-[21px] flex flex-col gap-px border-l border-foreground/[0.08] pl-2"
        >
          {view.pages.map((page) => (
            <li key={page.id}>
              <Link
                href={page.href}
                onClick={onNavigate}
                aria-current={activePage === page.id ? "page" : undefined}
                className={[
                  "flex h-11 items-center rounded-lg px-3 type-row-title transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  activePage === page.id
                    ? "bg-foreground/[0.07] font-semibold text-foreground"
                    : "font-medium text-foreground/75 hover:bg-content2/50 hover:text-foreground",
                ].join(" ")}
              >
                <span className="truncate">{pageLabel(page)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
