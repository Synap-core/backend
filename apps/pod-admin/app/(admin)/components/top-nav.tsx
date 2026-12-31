"use client";

/**
 * `TopNav` — 44px Pod Console header. Three slots:
 *
 *   • Left   — (phone: nav menu button) · the lens (`LensHeader`: the Synap
 *              mark, the door to Home, then the project and space you are
 *              in, in their colours; the pod address is in the avatar menu)
 *   • Center — ⌘K Search trigger — opens the global SearchModal palette,
 *              centred on the FULL bar width at md+ (a 1fr/28rem/1fr grid; the
 *              left lens truncates first)
 *   • Right  — user avatar menu: who you are, "View as" for whoever runs the
 *              pod (`view-as.tsx`), the door to Settings (where every page
 *              about you lives), account links, sign out
 *
 * Only global controls live here. Page freshness ("last checked · Check
 * again") belongs to the page it describes — Home's status line.
 *
 * The whole bar is non-sticky on purpose: in a dashboard the operator
 * scrolls the body, not the chrome. Sticky chrome with no shadow ends up
 * looking detached from the content; we bake depth via the inset ring
 * on the body cards instead.
 */

import {
  Avatar,
  Button,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  addToast,
} from "@heroui/react";
import {
  ArrowUpRight,
  ExternalLink,
  LogOut,
  Menu,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { navHref, settingsHref } from "../../../lib/console-nav";
import { signOutOfConsole } from "../../../lib/kratos-flow";
import { openIn, type AccountPage } from "../../../lib/open-in";
import { useSecurityNudge } from "./recovery-codes-nudge";
import { useDueSetupStep } from "./use-due-setup-step";
import { nudgeMarks } from "../../_lib/presence/ways-in/ways-in-model";
import { keepAccessHref } from "../../_lib/keep-access/keep-access-model";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { useConsoleRole, useViewAs } from "./side-nav-role";
import { ViewAsChoice } from "./view-as";
import { LENS_CATALOGS } from "../../_lib/lens/copy";
import { LensHeader } from "./lens-header";

const CATALOGS = { en, fr };
type ShellKey = keyof typeof en;

/** The account surfaces a pod cannot host itself. Order is most-reached-first. */
const ACCOUNT_LINKS: {
  page: Exclude<AccountPage, "renderer">;
  label: ShellKey;
  /** The plan is the owner's to change and pay, whatever they view as. */
  ownerOnly?: true;
}[] = [
  { page: "pod", label: "user.plan", ownerOnly: true },
  { page: "billing", label: "user.billing", ownerOnly: true },
  { page: "support", label: "user.support" },
];

const MENU_ROW =
  "flex items-center justify-between gap-2 rounded-md px-3 py-2 type-meta text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

interface TopNavProps {
  /** Operator email (from middleware-injected header on first paint). */
  operatorEmail?: string;
  /** Their name, when their identity carries one. */
  operatorName?: string;
  /** Pod hostname rendered next to the brand. */
  podHost?: string;
  /** Open the global ⌘K search palette. */
  onOpenSearch?: () => void;
  /** Open the phone nav drawer (the side nav is hidden below md). */
  onOpenNav?: () => void;
}

export function TopNav({
  operatorEmail,
  operatorName,
  podHost,
  onOpenSearch,
  onOpenNav,
}: TopNavProps) {
  const role = useConsoleRole();
  const { podRole } = useViewAs();
  const who = operatorName ?? operatorEmail;
  const t = useT(CATALOGS);
  const tl = useT(LENS_CATALOGS);
  const initials = (who ?? "?").charAt(0).toUpperCase();
  // ONE quiet pointer, a small neutral mark and a line in the menu, never a
  // warning. A setup step still due comes first: off Home the line leads to
  // it (secure access to its own page, any other to Home's card); on Home the
  // card says it, so nothing here. With no step due, "Keep your access" while
  // the ways-in rule says the person is short (`securityNudge`).
  const nudge = useSecurityNudge();
  const setup = useDueSetupStep();
  const onHome = usePathname() === navHref("home");
  const marked = setup ? !onHome : nudgeMarks(nudge);
  const toSetup = setup !== null && setup.step !== "start:access";

  const handleSignOut = async () => {
    try {
      await signOutOfConsole();
    } catch {
      // The pod did not confirm: stay signed in and say so (never a silent
      // reload that looks like nothing happened).
      addToast({
        title: t("user.signOutFailed.title"),
        description: t("user.signOutFailed.hint"),
        color: "danger",
      });
    }
  };

  return (
    <header
      className="
        pa-chrome flex h-11 shrink-0 items-center gap-3 px-4
        md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,28rem)_minmax(0,1fr)]
        border-b border-foreground/[0.05]
      "
    >
      {/* Left — brand. Below md the side nav is hidden, so the menu button
          (and the drawer it opens, which also carries Search) is the way in. */}
      <div className="flex min-w-0 items-center gap-2 self-stretch">
        {onOpenNav && (
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="md"
            aria-label={t("nav.open.aria")}
            onPress={onOpenNav}
            className="-ml-1.5 h-11 w-11 min-w-11 text-foreground/65 md:hidden"
          >
            <Menu className="h-5 w-5" />
          </Button>
        )}
        {/* The lens: WHERE you are (the pod, or the project and space, in
            their colours). Its mark leads Home: every console reader (admin
            or member) has one (backend#1312). The pod address lives in the
            avatar menu. */}
        <LensHeader />
      </div>

      {/* Center — search trigger.  Reads as a disabled-looking input but
          is actually a button: clicking opens the ⌘K palette mounted by
          AdminShell, which is also bound to the meta-K shortcut. */}
      <div className="hidden w-full items-center md:flex">
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={t("search.aria")}
          className="
            group flex h-8 w-full items-center gap-2 rounded-md
            bg-content2/40 px-3
            ring-1 ring-inset ring-foreground/[0.06]
            type-meta text-foreground/65
            transition-colors hover:bg-content2/60 hover:text-foreground/85
            focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40
          "
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-foreground/45" />
          <span className="flex-1 text-left">{t("search")}</span>
          <Kbd keys={["command"]} className="shrink-0">
            K
          </Kbd>
        </button>
      </div>

      {/* Right — user avatar */}
      <div className="ml-auto flex items-center gap-1.5 md:justify-self-end">
        <Popover placement="bottom-end">
          <PopoverTrigger>
            <Button
              isIconOnly
              variant="light"
              size="sm"
              radius="full"
              aria-label={t(
                !marked
                  ? "user.menu"
                  : toSetup
                    ? "user.menu.setup"
                    : "user.menu.keepAccess"
              )}
              className="relative ml-1 p-0"
            >
              {marked ? (
                <span
                  aria-hidden
                  data-keep-access-mark
                  className="absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-foreground/50 ring-2 ring-background"
                />
              ) : null}
              <Avatar
                size="sm"
                showFallback
                fallback={
                  <span className="type-label font-medium">{initials}</span>
                }
                className="h-6 w-6"
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="min-w-[220px] max-w-[320px] p-0">
            <div className="flex flex-col p-1">
              {who && (
                <div className="px-3 pb-2 pt-2">
                  <p className="truncate type-meta font-medium text-foreground">
                    {who}
                  </p>
                  <p className="type-label text-foreground/65">
                    {t(`role.${podRole ?? role}`)}
                  </p>
                </div>
              )}
              {podHost && (
                <p className="px-3 pb-2 font-mono type-label text-foreground/65">
                  {tl("lens.signedIn", { host: podHost })}
                </p>
              )}
              {podRole && <div className="h-px bg-foreground/[0.05]" />}
              <ViewAsChoice />
              <div className="h-px bg-foreground/[0.05]" />

              {marked ? (
                <a
                  href={toSetup ? navHref("home") : keepAccessHref(role)}
                  className={MENU_ROW}
                >
                  {t(toSetup ? "user.mark.setup" : "user.mark.keepAccess")}
                </a>
              ) : null}
              <a href={settingsHref("profile")} className={MENU_ROW}>
                {t("nav.settings")}
                <SlidersHorizontal className="h-3.5 w-3.5 text-foreground/40" />
              </a>

              {/* A pod owner sitting in their pod's console could not reach
                  their plan, an invoice, support, or a single documentation
                  page: `openIn` knew these destinations, and nothing linked to
                  them. "Handed off" only counts if a door exists. These live on
                  the landing site because a pod cannot host its own billing. */}
              {ACCOUNT_LINKS.filter(
                ({ ownerOnly }) => !ownerOnly || podRole === "owner"
              ).map(({ page, label }) => (
                <a
                  key={page}
                  href={openIn({ kind: "account", page }).href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={MENU_ROW}
                >
                  {t(label)}
                  <ArrowUpRight
                    className="h-3 w-3 text-foreground/40"
                    strokeWidth={1.75}
                  />
                </a>
              ))}
              <a
                href={openIn({ kind: "guide", slug: "quickstart" }).href}
                target="_blank"
                rel="noopener noreferrer"
                className={MENU_ROW}
              >
                {t("user.docs")}
                <ExternalLink className="h-3 w-3 text-foreground/40" />
              </a>

              <div className="h-px bg-foreground/[0.05]" />
              <button
                type="button"
                onClick={handleSignOut}
                className="
                  flex items-center gap-2 px-3 py-2 text-left
                  type-meta text-foreground/85
                  hover:bg-content2/60
                  rounded-md
                  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40
                "
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={2} />
                {t("user.signOut")}
              </button>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}
