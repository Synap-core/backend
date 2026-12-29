"use client";

/**
 * `ExitLink` — the ONE way to render an `Exit` from `openIn()`.
 *
 * `open-in.ts` resolves WHERE an exit goes; this renders it: one link, the
 * same contrast and focus ring everywhere, a new tab only for an https page
 * outside pod admin. Every exit is a page (pod admin's own, or the landing
 * site's): pod admin is the one app and hands nothing to another one
 * (founder, 9 Dec 2026).
 */

import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { Exit } from "./open-in";
import { isPhone } from "./platform";

/** The exit's look, for a door drawn by another component (`BesideFirstLink`). */
export const PRIMARY_CLASS =
  "inline-flex min-h-11 min-w-11 items-center gap-1.5 rounded-md type-caption " +
  "text-foreground/70 transition-colors hover:text-foreground " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** Does clicking this take the reader out of pod admin? */
function leavesThisApp(href: string): boolean {
  return !href.startsWith("/");
}

/**
 * `openIn` returns pod admin's OWN routes (`/proposal/:id`,
 * `/open/:kind/:id`). Those must navigate in place: only an https page opens
 * a tab. Exported for a caller that draws its own anchor (a HeroUI
 * `Button as="a"`). One rule, one spelling.
 */
export function externalProps(href: string) {
  return /^https?:/.test(href)
    ? { target: "_blank", rel: "noopener noreferrer" as const }
    : {};
}

/**
 * Is this reader on a phone? False on the server and on the first client
 * render (so the two agree), then the browser's answer — the same
 * mount-then-measure shape as `useMediaQuery`. Width is NOT the question: a
 * narrow window on a computer is not a phone.
 */
export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & {
      userAgentData?: { mobile?: boolean };
    };
    setPhone(isPhone(nav.userAgent, nav.userAgentData?.mobile));
  }, []);
  return phone;
}

export function ExitLink({
  exit,
  label,
  ariaLabel,
}: {
  exit: Exit;
  label: string;
  /** Names the target when the visible label repeats down a list ("Open Acme CRM"). */
  ariaLabel?: string;
}) {
  const href = exit.href;
  return (
    <a
      href={href}
      {...externalProps(href)}
      className={PRIMARY_CLASS}
      aria-label={ariaLabel}
    >
      {label}
      {/* The icon is a promise about behaviour: it means "this opens away
          from here". Pod admin's own routes navigate in place, so they must
          not wear it. */}
      {leavesThisApp(href) && (
        <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden />
      )}
    </a>
  );
}
