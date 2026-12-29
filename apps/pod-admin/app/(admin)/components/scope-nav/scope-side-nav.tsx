"use client";

/**
 * A space's or a project's own sidebar (plan c3968cb8 S2; the founder's
 * sketch of 6 Dec 2026): opening `/workspaces/<id>` or `/projects/<id>`
 * turns the console's side nav into the scope's. Its rows come from ONE
 * pure derivation, `spaceNav` (`@synap-core/types/space-nav`); this file
 * only draws them and maps each target to a route (`scopeHref`).
 *
 *   ‹ Your pod         back to the console (its nav comes back)
 *   <name>
 *   Home
 *   Goals ›  Spaces ›  (a project; empty ones omitted)
 *   Interfaces › · Data › · Engine ›   the pod's sections, filtered to the scope
 *   Chats ›            (a space; always shown)
 *   Settings           (a space)
 *
 * Data, Interfaces and Engine ARE the pod sidebar's sections (founder, 9 Dec
 * 2026: "reuse the same capabilities already done by the main product
 * sidebar"): the same section views (`sectionFor`, console-nav), the same
 * row and arrow (`SidebarSection`, `DrawerSection`), the same words and
 * the same open lists, every door carrying the scope (`scopedSectionView`).
 * Chats cannot be hidden (founder, 9 Dec 2026: "The chat part should be
 * kept"); the per-browser hide #1755 kept is forgotten on mount.
 *
 * Widths: ≥ md a 224px column; < md the same rows in a left drawer (a
 * sheet) opened from the top bar's menu button, with 44px rows. States:
 * loading (row skeletons), not found (no Retry), failed (Retry), a part
 * that failed says so with Retry.
 *
 * Settings' menu (`settings-side-nav.tsx`) is drawn with the same pieces:
 * the column, the sheet, the way back, the title, a heading, a row.
 */
import { Drawer, DrawerBody, DrawerContent, Tooltip } from "@heroui/react";
import type {
  SpaceNav,
  SpaceNavGroup,
  SpaceNavGroupKey,
  SpaceNavRow,
  SpaceNavScope,
  SpaceNavSection,
  SpaceNavTarget,
} from "@synap-core/types/space-nav";
import {
  Building2,
  ChevronLeft,
  History,
  House,
  MapIcon,
  MessagesSquare,
  PanelRight,
  PanelRightDashed,
  Settings,
  Target,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  activeNavId,
  activeSectionId,
  navSection,
  sectionFor,
  type NavSectionView,
} from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useBeside } from "../../../_lib/beside/beside-host";
import { BesideFirstLink } from "../../../_lib/beside/beside-door";
import { CATALOGS as BESIDE_CATALOGS } from "../../../_lib/beside/copy";
import {
  DrawerSection,
  SidebarSection,
  useNavWords,
  useOpenSections,
} from "../side-nav";
import { useConsoleRole } from "../side-nav-role";
import { NAV_ICONS } from "../nav-icons";
import { SCOPE_NAV_CATALOGS } from "./copy";
import {
  activeRowKey,
  scopeBesideObject,
  scopeGoalsHref,
  scopeHref,
  scopedSectionView,
} from "./scope";
import { useScopeNav, type ScopeNavState } from "./use-scope-nav";
import { ResourceRowError } from "../resource-row";

/**
 * Where #1755 kept a hidden Chats group, per browser. Never read again:
 * Chats always show, and the key is removed so nothing is left behind.
 */
export const RETIRED_HIDDEN_CHATS_KEY = "pod-console.scope-nav.hidden.chats";

/** Forget the retired hide (a storage that throws keeps nothing anyway). */
export function forgetHiddenChats(
  storage: Pick<Storage, "removeItem"> | null | undefined
): void {
  try {
    storage?.removeItem(RETIRED_HIDDEN_CHATS_KEY);
  } catch {
    // Nothing to forget in a storage that cannot be reached.
  }
}

function iconOf(target: SpaceNavTarget): LucideIcon {
  switch (target.kind) {
    case "home":
      return House;
    case "settings":
      return Settings;
    case "section":
      // The pod sidebar's own icon (console-nav NAV_GROUPS).
      return NAV_ICONS[navSection(target.section).icon];
    case "goal":
      return Target;
    case "chat":
      return MessagesSquare;
    case "space":
      return Building2;
    case "map":
      return MapIcon;
    case "history":
      return History;
  }
}

const GROUP_WORD: Record<
  SpaceNavGroupKey,
  "scope.group.goals" | "scope.group.spaces" | "scope.group.chats"
> = {
  goals: "scope.group.goals",
  spaces: "scope.group.spaces",
  chats: "scope.group.chats",
};

export type Size = "column" | "sheet";

const ROW: Record<Size, string> = {
  column: "h-8 gap-2.5 px-2.5 type-caption",
  sheet: "h-11 gap-3 px-3 type-row-title",
};
const CHILD_ROW: Record<Size, string> = {
  column: "h-7 px-2 type-meta",
  sheet: "h-11 px-3 type-row-title",
};
const ROW_STATE = (active: boolean) =>
  active
    ? "bg-foreground/[0.07] font-semibold text-foreground"
    : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground";
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
export const HEADING =
  "px-2.5 pb-1.5 pt-3.5 type-label font-semibold uppercase tracking-[0.08em] text-foreground/65";

/** The ≥ md column. */
export function ScopeSideNav({ scope }: { scope: SpaceNavScope }) {
  const t = useT(SCOPE_NAV_CATALOGS);
  return (
    <NavColumn
      label={t(
        scope.kind === "workspace" ? "scope.nav.workspace" : "scope.nav.project"
      )}
    >
      <ScopeNavBody scope={scope} size="column" />
    </NavColumn>
  );
}

/** A menu's own column, 224px and in words from md up (never a rail). */
export function NavColumn({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <nav
      aria-label={label}
      className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r border-foreground/[0.05] px-2 py-3 md:flex"
    >
      {children}
    </nav>
  );
}

/** The < md sheet, opened from the top bar's menu button. */
export function ScopeNavDrawer({
  scope,
  isOpen,
  onClose,
}: {
  scope: SpaceNavScope;
  isOpen: boolean;
  onClose: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  return (
    <NavSheet
      label={t(
        scope.kind === "workspace" ? "scope.nav.workspace" : "scope.nav.project"
      )}
      isOpen={isOpen}
      onClose={onClose}
    >
      <ScopeNavBody scope={scope} size="sheet" onNavigate={onClose} />
    </NavSheet>
  );
}

/** A menu's own phone drawer. */
export function NavSheet({
  label,
  isOpen,
  onClose,
  children,
}: {
  label: string;
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      placement="left"
      size="xs"
      classNames={{
        base: "max-w-[300px] rounded-none",
        closeButton:
          "right-2 top-2 flex h-11 w-11 items-center justify-center text-foreground/65",
      }}
    >
      <DrawerContent>
        <DrawerBody className="gap-0 px-2 pb-3 pt-4">
          <nav aria-label={label} className="flex min-h-full flex-col">
            {children}
          </nav>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function ScopeNavBody({
  scope,
  size,
  onNavigate,
}: {
  scope: SpaceNavScope;
  size: Size;
  onNavigate?: () => void;
}) {
  const state = useScopeNav(scope);
  return (
    <ScopeNavView
      scope={scope}
      state={state}
      size={size}
      onNavigate={onNavigate}
    />
  );
}

/** The sidebar for one state. Exported for its test (no tRPC). */
export function ScopeNavView({
  scope,
  state,
  size,
  onNavigate,
}: {
  scope: SpaceNavScope;
  state: ScopeNavState;
  size: Size;
  onNavigate?: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  const pathname = usePathname() ?? "";
  const search = useSearchParams();

  return (
    <>
      <BackRow
        href="/home"
        label={t("scope.back")}
        ariaLabel={t("scope.back.aria")}
        size={size}
        onNavigate={onNavigate}
      />

      {state.status === "loading" && (
        <div
          role="status"
          aria-label={t("scope.loading")}
          className="mt-3 flex flex-col gap-1.5 px-2.5"
        >
          <span className="h-5 w-32 animate-pulse rounded bg-foreground/[0.06]" />
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className="h-6 animate-pulse rounded bg-foreground/[0.04]"
            />
          ))}
        </div>
      )}

      {state.status === "notFound" && (
        <p className="mt-3 px-2.5 type-meta text-foreground/65">
          {t(
            scope.kind === "workspace"
              ? "scope.notFound.workspace"
              : "scope.notFound.project"
          )}
        </p>
      )}

      {state.status === "failed" && (
        <div className="mt-3 px-2.5">
          <ResourceRowError
            compact
            message={t(
              scope.kind === "workspace"
                ? "scope.failed.workspace"
                : "scope.failed.project"
            )}
            onRetry={state.retry}
          />
        </div>
      )}

      {state.status === "ready" && (
        <ReadyNav
          name={state.name}
          nav={state.nav}
          retry={state.retry}
          size={size}
          pathname={pathname}
          active={activeRowKey(state.nav, pathname, search)}
          onNavigate={onNavigate}
        />
      )}
    </>
  );
}

/** The first row of a menu that is not the pod's: the way out of it. */
export function BackRow({
  href,
  label,
  ariaLabel,
  size,
  onNavigate,
}: {
  href: string;
  label: string;
  ariaLabel?: string;
  size: Size;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-label={ariaLabel}
      className={[
        "flex shrink-0 items-center rounded-lg",
        ROW[size],
        FOCUS,
        ROW_STATE(false),
      ].join(" ")}
    >
      <ChevronLeft className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** What the menu is of: the space, the project, Settings. */
export function NavTitle({ children }: { children: string }) {
  return (
    // `shrink-0`: a truncating line in the scrolling column would shrink
    // under the rows below once the nav is taller than the window, and
    // the Home row would cover the space's name.
    <p
      className="shrink-0 truncate px-2.5 pb-2 pt-3 type-body font-semibold leading-normal text-foreground"
      data-scope-title=""
      style={{ fontFamily: "var(--synap-font-heading)" }}
      title={children}
    >
      {children}
    </p>
  );
}

function ReadyNav({
  name,
  nav,
  retry,
  size,
  pathname,
  active,
  onNavigate,
}: {
  name: string;
  nav: SpaceNav;
  retry: () => void;
  size: Size;
  pathname: string;
  active: string | null;
  onNavigate?: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  useEffect(() => {
    try {
      forgetHiddenChats(window.localStorage);
    } catch {
      // No storage: nothing was kept.
    }
  }, []);
  const word = (row: SpaceNavRow): string => {
    if (row.label) return row.label;
    switch (row.target.kind) {
      case "home":
        return t("scope.row.home");
      case "settings":
        return t("scope.row.settings");
      case "map":
        return t("scope.row.map");
      case "history":
        return t("scope.row.history");
      default:
        return "";
    }
  };
  const row = (r: SpaceNavRow) => (
    <NavRow
      key={r.key}
      href={scopeHref(nav.scope, r.target)}
      beside={scopeBesideObject(r.target)}
      label={word(r)}
      Icon={iconOf(r.target)}
      active={active === r.key}
      size={size}
      onNavigate={onNavigate}
    />
  );
  const group = (g: SpaceNavGroup) => (
    <NavGroup
      key={g.key}
      title={t(GROUP_WORD[g.key])}
      // A project's Goals heading is the door to its goals map.
      titleHref={g.key === "goals" ? scopeGoalsHref(nav.scope) : null}
      onNavigate={onNavigate}
      rows={g.rows}
      cap={g.cap}
      activeKey={active}
      renderRow={(r) => <li key={r.key}>{row(r)}</li>}
      size={size}
    />
  );

  return (
    <>
      <NavTitle>{name}</NavTitle>
      <ul className="flex flex-col gap-px">
        <li>{row(nav.home)}</li>
        {nav.underHome?.map((r) => (
          <li key={r.key}>{row(r)}</li>
        ))}
      </ul>

      {nav.before.map(group)}

      <div className="h-2" aria-hidden />
      <ScopeSections
        scope={nav.scope}
        sections={nav.sections}
        pathname={pathname}
        size={size}
        onNavigate={onNavigate}
      />

      {nav.after.map(group)}

      {nav.unavailable.length > 0 && (
        <div className="mt-3 px-2.5">
          <ResourceRowError
            compact
            message={t("scope.partial")}
            onRetry={retry}
          />
        </div>
      )}

      <div className="mt-auto flex flex-col gap-px pt-3">
        {nav.settings && (
          <ul className="flex flex-col gap-px">
            <li>{row(nav.settings)}</li>
          </ul>
        )}
        <BesideSwitch size={size} />
      </div>
    </>
  );
}

/**
 * Data, Interfaces and Engine as the pod's sidebar draws them: its section
 * views for this viewer (`sectionFor`: a section their menu leaves out is
 * not drawn), its row and arrow, its words, its open lists (one memory for both
 * sidebars), each door opened inside the scope. Lit by the pod sidebar's
 * own reading of the path. No badge: the pod's counts are pod-wide, not the
 * scope's.
 */
function ScopeSections({
  scope,
  sections,
  pathname,
  size,
  onNavigate,
}: {
  scope: SpaceNavScope;
  sections: SpaceNavRow[];
  pathname: string;
  size: Size;
  onNavigate?: () => void;
}) {
  const role = useConsoleRole();
  const words = useNavWords();
  const activeSection = activeSectionId(pathname);
  const activePage = activeNavId(pathname);
  const [listOpen, toggle] = useOpenSections(activeSection);
  const views = sections
    .map((r) => (r.target.kind === "section" ? r.target.section : null))
    .filter((id): id is SpaceNavSection => id !== null)
    .map((id) => sectionFor(navSection(id), role))
    .filter((v): v is NavSectionView => v !== null)
    .map((v) => scopedSectionView(scope, v));
  return (
    <ul className="flex flex-col gap-px">
      {views.map((view) => {
        const id = view.section.id;
        const label = words.section(view.section);
        const shared = {
          view,
          label,
          pageLabel: words.page,
          toggleLabel: words.toggle(listOpen(id), label),
          activeSection,
          activePage,
          badge: undefined,
          open: listOpen(id),
          onToggle: () => toggle(id),
        };
        return (
          <li key={id} data-scope-section={id}>
            {size === "sheet" ? (
              <DrawerSection {...shared} onNavigate={onNavigate ?? noop} />
            ) : (
              <SidebarSection {...shared} rail={false} fit="wide" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

const noop = () => {};

function NavGroup({
  title,
  titleHref,
  onNavigate,
  rows,
  cap,
  activeKey,
  renderRow,
  size,
}: {
  title: string;
  /** The group's own page, when it has one: the heading is its door. */
  titleHref?: string | null;
  onNavigate?: () => void;
  rows: SpaceNavRow[];
  cap: number;
  activeKey: string | null;
  renderRow: (r: SpaceNavRow) => ReactNode;
  size: Size;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  // The row you are on is never hidden behind "Show more".
  const activeHidden = rows.slice(cap).some((r) => r.key === activeKey);
  const [open, setOpen] = useState(activeHidden);
  const shown = open ? rows : rows.slice(0, cap);
  const hidden = rows.length - cap;
  return (
    <div>
      {titleHref ? (
        <p className={HEADING}>
          <Link
            href={titleHref}
            onClick={onNavigate}
            className={["rounded-sm hover:text-foreground", FOCUS].join(" ")}
          >
            {title}
          </Link>
        </p>
      ) : (
        <p className={HEADING}>{title}</p>
      )}
      <ul className="flex flex-col gap-px">
        {shown.map(renderRow)}
        {hidden > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className={[
                "flex w-full items-center rounded-lg text-left text-foreground/65",
                CHILD_ROW[size],
                FOCUS,
                "hover:bg-content2/50 hover:text-foreground",
              ].join(" ")}
            >
              {open ? t("scope.showLess") : t("scope.showMore", { n: hidden })}
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

export function NavRow({
  href,
  beside,
  label,
  Icon,
  active,
  size,
  onNavigate,
}: {
  href: string;
  /** The object this row opens beside the page first (a chat), else none. */
  beside?: { kind: string; id: string } | null;
  label: string;
  /** None on a menu of words alone (Settings). */
  Icon?: LucideIcon;
  active: boolean;
  size: Size;
  onNavigate?: () => void;
}) {
  const className = [
    "flex items-center rounded-lg tracking-tight transition-colors",
    ROW[size],
    FOCUS,
    ROW_STATE(active),
  ].join(" ");
  const body = (
    <>
      {Icon ? (
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
      ) : null}
      <span className="truncate">{label}</span>
    </>
  );
  if (beside) {
    return (
      <BesideFirstLink
        kind={beside.kind}
        id={beside.id}
        href={href}
        onNavigate={onNavigate}
        aria-current={active ? "page" : undefined}
        title={label}
        className={className}
      >
        {body}
      </BesideFirstLink>
    );
  }
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      title={label}
      className={className}
    >
      {body}
    </Link>
  );
}

/** The beside panel's switch: the side nav is where it always comes back on. */
export function BesideSwitch({ size }: { size: Size }) {
  const beside = useBeside();
  const tb = useT(BESIDE_CATALOGS);
  if (!beside) return null;
  const Icon = beside.on ? PanelRight : PanelRightDashed;
  return (
    <Tooltip
      content={tb("nav.switch.hint")}
      placement="right"
      delay={300}
      closeDelay={0}
    >
      <button
        type="button"
        onClick={() => beside.setOn(!beside.on)}
        aria-pressed={beside.on}
        title={tb("nav.switch.hint")}
        className={[
          "flex w-full items-center rounded-lg",
          ROW[size],
          FOCUS,
          ROW_STATE(beside.on),
        ].join(" ")}
      >
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
        <span className="truncate">{tb("nav.switch")}</span>
      </button>
    </Tooltip>
  );
}
