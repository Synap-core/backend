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
 *   • Right  — user avatar menu (personal pages — Security, My connections,
 *              My devices, My vault — the pod owner's "Show pod operations"
 *              switch, account links, sign out)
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
  KeyRound,
  LogOut,
  Menu,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { signOutOfConsole } from "../../../lib/kratos-flow";
import { openIn, type AccountPage } from "../../../lib/open-in";
import { useSecurityNudge } from "./recovery-codes-nudge";
import { useContinueSetupLine } from "./continue-setup-line";
import { nudgeMarks } from "../../_lib/presence/ways-in/ways-in-model";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { useConsoleRole, useOwnerOperations } from "./side-nav-role";
import { OperationsSwitch } from "./operations-switch";
import { LENS_CATALOGS } from "../../_lib/lens/copy";
import { LensHeader } from "./lens-header";

const CATALOGS = { en, fr };
type ShellKey = keyof typeof en;

/** The account surfaces a pod cannot host itself. Order is most-reached-first. */
const ACCOUNT_LINKS: { page: AccountPage; label: ShellKey }[] = [
  { page: "pod", label: "user.plan" },
  { page: "billing", label: "user.billing" },
  { page: "support", label: "user.support" },
];

/** Self-service pages about YOU (not the pod), beside Security. */
const PERSONAL_LINKS: { href: string; label: ShellKey }[] = [
  { href: "/my-connections", label: "user.connections" },
  { href: "/my-devices", label: "user.devices" },
  { href: "/my-notifications", label: "user.notifications" },
  { href: "/accounts", label: "user.vault" },
  // How you review (grouping, layouts, always-allow rules): yours, so it
  // sits with your account, not in the pod's sidebar (decision 8ec6b558).
  { href: "/settings/review", label: "user.review" },
];

interface TopNavProps {
  /** Operator email (from middleware-injected header on first paint). */
  operatorEmail?: string;
  /** Pod hostname rendered next to the brand. */
  podHost?: string;
  /** Open the global ⌘K search palette. */
  onOpenSearch?: () => void;
  /** Open the phone nav drawer (the side nav is hidden below md). */
  onOpenNav?: () => void;
}

export function TopNav({
  operatorEmail,
  podHost,
  onOpenSearch,
  onOpenNav,
}: TopNavProps) {
  const role = useConsoleRole();
  // The pod owner's own switch; null for anyone else.
  const operations = useOwnerOperations();
  const t = useT(CATALOGS);
  const tl = useT(LENS_CATALOGS);
  const initials = (operatorEmail ?? "?").charAt(0).toUpperCase();
  // A persistent ⚠ until the security nudge's ask is met: a first or second
  // way to confirm it's you under `enforce`, else recovery codes (Home's
  // card is skippable; this mark is not). The offer to set up a passkey on
  // this device is said in the menu, quietly, and never lights the mark.
  // One nudge at a time, the journey first: while "Continue setup" points
  // at the secure-access step or before it, that step asks for the same ways.
  const nudge = useSecurityNudge();
  const setup = useContinueSetupLine();
  const marked = nudgeMarks(nudge, setup?.step ?? null);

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
            text-[12.5px] text-foreground/65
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
              aria-label={nudge ? t(`user.menu.${nudge}`) : t("user.menu")}
              className="relative ml-1 p-0"
            >
              {marked ? (
                <span
                  aria-hidden
                  className="absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-warning ring-2 ring-background"
                />
              ) : null}
              <Avatar
                size="sm"
                showFallback
                fallback={
                  <span className="text-[10px] font-medium">{initials}</span>
                }
                className="h-6 w-6"
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="min-w-[220px] max-w-[320px] p-0">
            <div className="flex flex-col p-1">
              {operatorEmail && (
                <div className="px-3 pb-2 pt-2">
                  <p className="truncate text-[12px] font-medium text-foreground">
                    {operatorEmail}
                  </p>
                  <p className="text-[11px] text-foreground/65">
                    {operations
                      ? t("role.owner")
                      : role === "admin"
                        ? t("role.admin")
                        : t("role.member")}
                  </p>
                </div>
              )}
              {podHost && (
                <p className="px-3 pb-2 font-mono text-[11px] text-foreground/65">
                  {tl("lens.signedIn", { host: podHost })}
                </p>
              )}
              {operations && <OperationsSwitch choice={operations} />}
              <div className="h-px bg-foreground/[0.05]" />

              {/* A pod owner sitting in their pod's console could not reach
                  their plan, an invoice, support, or a single documentation
                  page: `openIn` knew these destinations, and nothing linked to
                  them. "Handed off" only counts if a door exists. These live on
                  the landing site because a pod cannot host its own billing. */}
              <a
                href={
                  nudge === "this-device"
                    ? "/settings/security#passkeys"
                    : "/settings/security"
                }
                className="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-[12.5px] text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {t("user.security")}
                {nudge === "this-device" ? (
                  <span className="flex items-center gap-1 text-[11px] text-foreground/60">
                    <KeyRound className="h-3.5 w-3.5" />
                    {t("user.mark.this-device")}
                  </span>
                ) : nudge ? (
                  <span className="flex items-center gap-1 text-[11px] text-warning">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {t(`user.mark.${nudge}`)}
                  </span>
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5 text-foreground/40" />
                )}
              </a>
              {/* Your own keys/apps and your own vault: self-service pages
                  every member may open, which nothing linked to before. */}
              {PERSONAL_LINKS.map(({ href, label }) => (
                <a
                  key={href}
                  href={href}
                  className="flex items-center rounded-md px-3 py-2 text-[12.5px] text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {t(label)}
                </a>
              ))}
              <div className="h-px bg-foreground/[0.05]" />

              {ACCOUNT_LINKS.map(({ page, label }) => (
                <a
                  key={page}
                  href={openIn({ kind: "account", page }).href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-[12.5px] text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
                className="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-[12.5px] text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
                  text-[12.5px] text-foreground/85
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
