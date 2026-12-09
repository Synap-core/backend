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
 *   Display  Data  Engine   the pod's sections, filtered to the scope
 *   Chats ›  ×         (a space; the person may hide them, "Show chats"
 *                       at the foot brings them back)
 *   Settings           (a space)
 *
 * (decision 573c6a88, 9 Dec 2026: the kinds live on Data's map, the
 * processes under Engine, the views under Display.)
 *
 * Widths: ≥ md a 224px column; < md the same rows in a left drawer (a
 * sheet) opened from the top bar's menu button, with 44px rows. States:
 * loading (row skeletons), not found (no Retry), failed (Retry), a part
 * that failed says so with Retry.
 */
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  Tooltip,
} from "@heroui/react";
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
  Cog,
  Database,
  House,
  LayoutDashboard,
  MessagesSquare,
  PanelRight,
  PanelRightDashed,
  Settings,
  Target,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useBeside } from "../../../_lib/beside/beside-host";
import { CATALOGS as BESIDE_CATALOGS } from "../../../_lib/beside/copy";
import { SCOPE_NAV_CATALOGS } from "./copy";
import {
  readGroupHidden,
  writeGroupHidden,
  type GroupStorage,
} from "./hidden-groups";
import { activeRowKey, scopeHref } from "./scope";
import { useScopeNav, type ScopeNavState } from "./use-scope-nav";

/** The sections' icons are the pod sidebar's own (`console-nav` NAV_GROUPS). */
const SECTION_ICONS: Record<SpaceNavSection, LucideIcon> = {
  display: LayoutDashboard,
  data: Database,
  engine: Cog,
};

function iconOf(target: SpaceNavTarget): LucideIcon {
  switch (target.kind) {
    case "home":
      return House;
    case "settings":
      return Settings;
    case "section":
      return SECTION_ICONS[target.section];
    case "goal":
      return Target;
    case "chat":
      return MessagesSquare;
    case "space":
      return Building2;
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

function browserStorage(): GroupStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The groups the person hid (a space's chats), read after mount so the
 * server render and the first client render agree.
 */
function useHiddenGroups(): {
  hidden: ReadonlySet<SpaceNavGroupKey>;
  setHidden: (group: SpaceNavGroupKey, hide: boolean) => void;
} {
  const [hidden, setSet] = useState<ReadonlySet<SpaceNavGroupKey>>(new Set());
  useEffect(() => {
    if (readGroupHidden(browserStorage(), "chats")) setSet(new Set(["chats"]));
  }, []);
  return {
    hidden,
    setHidden: (group, hide) => {
      writeGroupHidden(browserStorage(), group, hide);
      setSet((prev) => {
        const next = new Set(prev);
        if (hide) next.add(group);
        else next.delete(group);
        return next;
      });
    },
  };
}

type Size = "column" | "sheet";

const ROW: Record<Size, string> = {
  column: "h-8 gap-2.5 px-2.5 text-[13px]",
  sheet: "h-11 gap-3 px-3 text-[14px]",
};
const CHILD_ROW: Record<Size, string> = {
  column: "h-7 px-2 text-[12.5px]",
  sheet: "h-11 px-3 text-[14px]",
};
const ROW_STATE = (active: boolean) =>
  active
    ? "bg-foreground/[0.07] font-semibold text-foreground"
    : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground";
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const HEADING =
  "px-2.5 pb-1.5 pt-3.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-foreground/65";

/** The ≥ md column. */
export function ScopeSideNav({ scope }: { scope: SpaceNavScope }) {
  const t = useT(SCOPE_NAV_CATALOGS);
  return (
    <nav
      aria-label={t(
        scope.kind === "workspace" ? "scope.nav.workspace" : "scope.nav.project"
      )}
      className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r border-foreground/[0.05] px-2 py-3 md:flex"
    >
      <ScopeNavBody scope={scope} size="column" />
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
          <nav
            aria-label={t(
              scope.kind === "workspace"
                ? "scope.nav.workspace"
                : "scope.nav.project"
            )}
            className="flex min-h-full flex-col"
          >
            <ScopeNavBody scope={scope} size="sheet" onNavigate={onClose} />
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
      <Link
        href="/home"
        onClick={onNavigate}
        aria-label={t("scope.back.aria")}
        className={[
          "flex items-center rounded-lg",
          ROW[size],
          FOCUS,
          ROW_STATE(false),
        ].join(" ")}
      >
        <ChevronLeft className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
        <span className="truncate">{t("scope.back")}</span>
      </Link>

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
        <p className="mt-3 px-2.5 text-[12.5px] text-foreground/65">
          {t(
            scope.kind === "workspace"
              ? "scope.notFound.workspace"
              : "scope.notFound.project"
          )}
        </p>
      )}

      {state.status === "failed" && (
        <div className="mt-3 flex flex-col items-start gap-2 px-2.5">
          <p className="text-[12.5px] text-foreground/65">
            {t(
              scope.kind === "workspace"
                ? "scope.failed.workspace"
                : "scope.failed.project"
            )}
          </p>
          <Button size="sm" variant="flat" onPress={state.retry}>
            {t("scope.retry")}
          </Button>
        </div>
      )}

      {state.status === "ready" && (
        <ReadyNav
          name={state.name}
          nav={state.nav}
          retry={state.retry}
          size={size}
          active={activeRowKey(state.nav, pathname, search)}
          onNavigate={onNavigate}
        />
      )}
    </>
  );
}

function ReadyNav({
  name,
  nav,
  retry,
  size,
  active,
  onNavigate,
}: {
  name: string;
  nav: SpaceNav;
  retry: () => void;
  size: Size;
  active: string | null;
  onNavigate?: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  const { hidden, setHidden } = useHiddenGroups();
  const word = (row: SpaceNavRow): string => {
    if (row.label) return row.label;
    switch (row.target.kind) {
      case "home":
        return t("scope.row.home");
      case "settings":
        return t("scope.row.settings");
      case "section":
        return t(`scope.row.${row.target.section}`);
      default:
        return "";
    }
  };
  const row = (r: SpaceNavRow) => (
    <NavRow
      key={r.key}
      href={scopeHref(nav.scope, r.target)}
      label={word(r)}
      Icon={iconOf(r.target)}
      active={active === r.key}
      size={size}
      onNavigate={onNavigate}
    />
  );
  const group = (g: SpaceNavGroup) =>
    hidden.has(g.key) ? null : (
      <NavGroup
        key={g.key}
        title={t(GROUP_WORD[g.key])}
        rows={g.rows}
        cap={g.cap}
        activeKey={active}
        renderRow={(r) => <li key={r.key}>{row(r)}</li>}
        size={size}
        onHide={
          g.hideable
            ? {
                label: t("scope.hide", { group: t(GROUP_WORD[g.key]) }),
                hide: () => setHidden(g.key, true),
              }
            : undefined
        }
      />
    );
  const hiddenGroups = nav.after.filter((g) => hidden.has(g.key));

  return (
    <>
      {/* `shrink-0`: a truncating line in the scrolling column would shrink
          under the rows below once the nav is taller than the window, and
          the Home row would cover the space's name. */}
      <p
        className="shrink-0 truncate px-2.5 pb-2 pt-3 text-[15px] font-semibold leading-normal text-foreground"
        data-scope-title=""
        style={{ fontFamily: "var(--synap-font-heading)" }}
        title={name}
      >
        {name}
      </p>
      <ul className="flex flex-col gap-px">
        <li>{row(nav.home)}</li>
      </ul>

      {nav.before.map(group)}

      <div className="h-2" aria-hidden />
      <ul className="flex flex-col gap-px">
        {nav.sections.map((r) => (
          <li key={r.key}>{row(r)}</li>
        ))}
      </ul>

      {nav.after.map(group)}

      {nav.unavailable.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-2 px-2.5">
          <p className="text-[12px] text-foreground/65">{t("scope.partial")}</p>
          <Button size="sm" variant="flat" onPress={retry}>
            {t("scope.retry")}
          </Button>
        </div>
      )}

      <div className="mt-auto flex flex-col gap-px pt-3">
        {/* The way back to a group the person hid: one quiet row each. */}
        {hiddenGroups.map((g) => (
          <button
            key={g.key}
            type="button"
            onClick={() => setHidden(g.key, false)}
            className={[
              "flex w-full items-center rounded-lg text-left text-foreground/65",
              CHILD_ROW[size],
              FOCUS,
              "hover:bg-content2/50 hover:text-foreground",
            ].join(" ")}
          >
            {t("scope.show", { group: t(GROUP_WORD[g.key]) })}
          </button>
        ))}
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

function NavGroup({
  title,
  rows,
  cap,
  activeKey,
  renderRow,
  size,
  onHide,
}: {
  title: string;
  rows: SpaceNavRow[];
  cap: number;
  activeKey: string | null;
  renderRow: (r: SpaceNavRow) => ReactNode;
  size: Size;
  /** The group can be hidden: its heading carries the close. */
  onHide?: { label: string; hide: () => void };
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  // The row you are on is never hidden behind "Show more".
  const activeHidden = rows.slice(cap).some((r) => r.key === activeKey);
  const [open, setOpen] = useState(activeHidden);
  const shown = open ? rows : rows.slice(0, cap);
  const hidden = rows.length - cap;
  return (
    <div>
      <div className="flex items-center justify-between pr-1">
        <p className={HEADING}>{title}</p>
        {onHide && (
          <Tooltip
            content={onHide.label}
            placement="right"
            delay={300}
            closeDelay={0}
          >
            <button
              type="button"
              onClick={onHide.hide}
              aria-label={onHide.label}
              className={[
                "mt-2 flex h-6 w-6 items-center justify-center rounded-md text-foreground/50 hover:bg-content2/50 hover:text-foreground",
                FOCUS,
              ].join(" ")}
            >
              <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            </button>
          </Tooltip>
        )}
      </div>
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

function NavRow({
  href,
  label,
  Icon,
  active,
  size,
  onNavigate,
}: {
  href: string;
  label: string;
  Icon: LucideIcon;
  active: boolean;
  size: Size;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      title={label}
      className={[
        "flex items-center rounded-lg tracking-tight transition-colors",
        ROW[size],
        FOCUS,
        ROW_STATE(active),
      ].join(" ")}
    >
      <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** The beside panel's switch: the side nav is where it always comes back on. */
function BesideSwitch({ size }: { size: Size }) {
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
