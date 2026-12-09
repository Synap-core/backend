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
 *   Leads              a kind, its plural noun
 *     Find leads       a process that works it
 *   Processes ›  Views ›  Goals ›  Spaces ›  Chats ›   (doors, empty ones omitted)
 *   Settings           (a space)
 *
 * Widths: ≥ md a 224px column; < md the same rows in a left drawer (a
 * sheet) opened from the top bar's menu button, with 44px rows. States:
 * loading (row skeletons), not found (no Retry), failed (Retry), an empty
 * space INVITES to add a kind, a part that failed says so with Retry.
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
  SpaceNavGroupKey,
  SpaceNavRow,
  SpaceNavScope,
  SpaceNavTarget,
} from "@synap-core/types/space-nav";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  Boxes,
  Building2,
  ChevronLeft,
  FileText,
  House,
  LayoutDashboard,
  MessagesSquare,
  PanelRight,
  PanelRightDashed,
  Plus,
  Settings,
  Target,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { useBeside } from "../../../_lib/beside/beside-host";
import { CATALOGS as BESIDE_CATALOGS } from "../../../_lib/beside/copy";
import { SCOPE_NAV_CATALOGS } from "./copy";
import { activeRowKey, scopeHref } from "./scope";
import { useScopeNav, type ScopeNavState } from "./use-scope-nav";

const ICONS: Record<SpaceNavTarget["kind"], LucideIcon> = {
  home: House,
  settings: Settings,
  "add-kind": Plus,
  kind: Boxes,
  "all-kinds": Boxes,
  process: Workflow,
  "all-processes": Workflow,
  view: LayoutDashboard,
  document: FileText,
  goal: Target,
  chat: MessagesSquare,
  space: Building2,
};

const GROUP_WORD: Record<
  Exclude<SpaceNavGroupKey, "kinds">,
  | "scope.group.processes"
  | "scope.group.views"
  | "scope.group.goals"
  | "scope.group.spaces"
  | "scope.group.chats"
> = {
  processes: "scope.group.processes",
  views: "scope.group.views",
  goals: "scope.group.goals",
  spaces: "scope.group.spaces",
  chats: "scope.group.chats",
};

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
  const locale = useConsoleLocale();
  const word = (row: SpaceNavRow): string => {
    if (row.label) return row.label;
    switch (row.target.kind) {
      case "home":
        return t("scope.row.home");
      case "settings":
        return t("scope.row.settings");
      case "add-kind":
        return t("scope.row.addKind");
      case "document":
        return resolveObjectNoun("document", locale);
      default:
        return "";
    }
  };
  const row = (r: SpaceNavRow, child = false) => (
    <NavRow
      key={r.key}
      href={scopeHref(nav.scope, r.target)}
      label={word(r)}
      Icon={child ? null : ICONS[r.target.kind]}
      active={active === r.key}
      size={size}
      child={child}
      onNavigate={onNavigate}
    />
  );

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

      {nav.groups.map((group) => (
        <NavGroup
          key={group.key}
          title={group.key === "kinds" ? null : t(GROUP_WORD[group.key])}
          rows={group.rows}
          cap={group.cap}
          allHref={group.all ? scopeHref(nav.scope, group.all) : null}
          activeKey={active}
          renderRow={(r) => (
            <li key={r.key}>
              {row(r)}
              {r.children && r.children.length > 0 && (
                <ul className="mb-1 ml-[18px] mt-px flex flex-col gap-px border-l border-foreground/[0.08] pl-2">
                  {r.children.map((c) => (
                    <li key={c.key}>{row(c, true)}</li>
                  ))}
                </ul>
              )}
            </li>
          )}
          size={size}
          onNavigate={onNavigate}
        />
      ))}

      {nav.invite && (
        <div className="mt-3 flex flex-col gap-1">
          <p className="px-2.5 text-[12px] text-foreground/65">
            {t("scope.addKind.hint")}
          </p>
          <ul className="flex flex-col gap-px">
            <li>{row(nav.invite)}</li>
          </ul>
        </div>
      )}

      {nav.unavailable.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-2 px-2.5">
          <p className="text-[12px] text-foreground/65">{t("scope.partial")}</p>
          <Button size="sm" variant="flat" onPress={retry}>
            {t("scope.retry")}
          </Button>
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

function NavGroup({
  title,
  rows,
  cap,
  allHref,
  activeKey,
  renderRow,
  size,
  onNavigate,
}: {
  title: string | null;
  rows: SpaceNavRow[];
  cap: number;
  allHref: string | null;
  activeKey: string | null;
  renderRow: (r: SpaceNavRow) => ReactNode;
  size: Size;
  onNavigate?: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  // The row you are on is never hidden behind "Show all".
  const activeHidden = rows
    .slice(cap)
    .some(
      (r) => r.key === activeKey || r.children?.some((c) => c.key === activeKey)
    );
  const [open, setOpen] = useState(activeHidden);
  const shown = open ? rows : rows.slice(0, cap);
  const hidden = rows.length - cap;
  return (
    <div>
      {title ? (
        <p className={HEADING}>{title}</p>
      ) : (
        <div className="h-2" aria-hidden />
      )}
      <ul className="flex flex-col gap-px">
        {shown.map(renderRow)}
        {hidden > 0 && allHref && !open && (
          <li>
            <Link
              href={allHref}
              onClick={onNavigate}
              className={[
                "flex items-center rounded-lg text-foreground/65",
                CHILD_ROW[size],
                FOCUS,
                "hover:bg-content2/50 hover:text-foreground",
              ].join(" ")}
            >
              {t("scope.showAll")}
            </Link>
          </li>
        )}
        {hidden > 0 && !allHref && (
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
  child,
  onNavigate,
}: {
  href: string;
  label: string;
  Icon: LucideIcon | null;
  active: boolean;
  size: Size;
  child: boolean;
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
        child ? CHILD_ROW[size] : ROW[size],
        FOCUS,
        ROW_STATE(active),
      ].join(" ")}
    >
      {Icon && (
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
      )}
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
