"use client";

/**
 * `ReceiverShell` — the frame for every page a link ARRIVES at.
 *
 * pod-admin has two halves. The `(admin)` tabs are an operator console, and
 * they have chrome: a header, a tab strip, an identity. The other half — the
 * routes people reach from an email, a CLI, a Discord unfurl, an agent, or the
 * backend's `{pod}/open/*` bounce — had no chrome at all. `app/(admin)/layout.tsx`
 * is what applies the console chrome, and none of these routes live under it.
 *
 * That half is the higher-stakes one. It is where a person who has never seen
 * Synap decides whether to approve a proposal, accept an invite, or authorise
 * an agent. Rendering that decision on an unbranded page with no indication of
 * which pod they are looking at, who they are signed in as, or where to go
 * afterwards is how a legitimate request reads as a phishing attempt.
 *
 * `/proposal/[id]` already had the right shape — a centered card, a terminal
 * outcome, and a footer. This is that shape, extracted, so a
 * person who lands on two of these recognises the second one.
 *
 * Deliberately NOT provided: navigation into the `(admin)` console. Most people
 * arriving here are not pod admins, and offering them a door they will be
 * bounced out of by `proxy.ts` is worse than offering none. The ONE exception
 * is Home, behind the Synap mark, and only when the route's server read the
 * role and found a member or an admin (`canGoHome`, `opensHome` in
 * `lib/route-policy.ts`): every member has a Home (backend#1312), so that door
 * never bounces. Anyone else sees the mark as plain brand.
 */

import { Card } from "@heroui/react";
import { createContext, useContext, type ReactNode } from "react";
import { HostName } from "./host-name";
import { SynapLockup } from "./brand/synap-mark";
import { navHref } from "../../lib/console-nav";
import { useT } from "../../lib/i18n/locale-provider";
import { RECEIVER_SHELL_CATALOGS } from "./receiver-shell-copy";

/**
 * Pod identity for a receiver page, provided once per route.
 *
 * `/open` renders its card from three different components, all of which need
 * the same header. Threading two props through all of them would mean the next
 * component someone adds silently renders a headerless card — the failure this
 * shell exists to prevent. A context makes the identity impossible to forget.
 */
interface ReceiverIdentity {
  podHost?: string;
  identity?: string;
  /**
   * The reader is a member or an admin of this pod, as the server asked it
   * (`opensHome`): the mark becomes the door to Home. Absent = plain brand.
   */
  canGoHome?: boolean;
}

const ReceiverIdentityContext = createContext<ReceiverIdentity>({});

/** The route's identity, for a frame that draws its own bar (the reader). */
export function useReceiverIdentity(): ReceiverIdentity {
  return useContext(ReceiverIdentityContext);
}

export function ReceiverIdentityProvider({
  podHost,
  identity,
  canGoHome,
  children,
}: ReceiverIdentity & { children: ReactNode }) {
  return (
    <ReceiverIdentityContext.Provider value={{ podHost, identity, canGoHome }}>
      {children}
    </ReceiverIdentityContext.Provider>
  );
}

interface ReceiverShellProps {
  /** The pod this decision concerns. Anchors the page against phishing. */
  podHost?: string;
  /** Who the reader is signed in as, when known. */
  identity?: string;
  /** The mark leads Home (`ReceiverIdentity.canGoHome`). */
  canGoHome?: boolean;
  /**
   * WHO asked, on WHAT, and WHEN — the third header line.
   *
   * The header above answers "which pod" and "who am I"; a consent page that
   * stops there has told the reader where they are but nothing about the
   * request they are being asked to authorise. Optional because only a route
   * that ACTUALLY holds that provenance may claim it — the four other receiver
   * routes pass nothing and render exactly as before. A slot rather than
   * fields: each route composes the line from what its own data genuinely
   * carries, so an unavailable signal is absent instead of guessed.
   */
  requested?: ReactNode;
  children: ReactNode;
  /** Exits and secondary affordances, rendered under the card. */
  footer?: ReactNode;
  /**
   * `sm` for a single decision (approve this agent, accept this invite, grant
   * this scope); `md` when the card renders an object with fields to read;
   * `lg` for a long read with tables and charts (a document, a report);
   * `auto` reads at `md` and widens to `lg` when the card holds content marked
   * `READS_WIDE_ATTR` (a proposal that shows a document, code or prose).
   */
  width?: ReceiverWidth;
  /**
   * The card holds a bar pinned to the window's bottom (a review's decision).
   * The card then clips nothing: a clipping card is the box a sticky child
   * pins to, and a card that does not scroll pins it nowhere.
   */
  pinsBar?: boolean;
  /**
   * The card alone, without the line above it that says which pod this is and
   * who is signed in. Only for a page that asks NOTHING of the reader (an
   * object read in a desktop window): that line is what tells a real request
   * from a copied one, so a page that asks for a decision never passes it.
   */
  cardOnly?: boolean;
  /** Small margins, for a page an app opens in a small window. */
  dense?: boolean;
}

export type ReceiverWidth = "sm" | "md" | "lg" | "auto";

/**
 * The mark a card's content carries when it reads wide (prose, code, a text
 * diff). An `auto` card widens to `lg` on it through CSS `:has()`, so the
 * width follows what the content draws, decided once, in the content's own
 * model, with no state passed up and no jump after the first paint.
 */
export const READS_WIDE_ATTR = "data-reads-wide";

/**
 * Width → container class. A pure function, and exported, ON PURPOSE.
 *
 * `width` shipped once as a prop that was declared, defaulted, documented and
 * passed by three routes — and never read. It typechecked perfectly and every
 * single-decision card rendered at the wrong width. A prop whose only proof is
 * "I can see it in the signature" is not proven at all; this is the smallest
 * shape a test can actually execute.
 */
export function receiverWidthClass(width: ReceiverWidth): string {
  if (width === "sm") return "max-w-md";
  // A document reads wide: the whole width on a small screen, 80% of the
  // window from 1024px (founder, 2026-10-22), never past 72rem.
  if (width === "lg") return "max-w-6xl lg:w-4/5";
  // `md` until the card holds `READS_WIDE_ATTR`, then `lg`'s two classes.
  // Tailwind reads class names as literals, so the attribute is spelled here.
  if (width === "auto")
    return "max-w-2xl has-[[data-reads-wide]]:max-w-6xl lg:has-[[data-reads-wide]]:w-4/5";
  return "max-w-2xl";
}

/**
 * The card's classes. Pure and exported for the reason `receiverWidthClass`
 * is: `pinsBar` must provably change the card, not only its signature.
 */
export function receiverCardClass(pinsBar: boolean): string {
  const base =
    "pa-glass bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10";
  return pinsBar ? `${base} overflow-visible` : base;
}

export function ReceiverShell({
  podHost,
  identity,
  canGoHome,
  requested,
  children,
  footer,
  width = "md",
  pinsBar = false,
  cardOnly = false,
  dense = false,
}: ReceiverShellProps) {
  // Explicit props win; otherwise fall back to the route-level provider.
  const inherited = useContext(ReceiverIdentityContext);
  const host = podHost ?? inherited.podHost;
  const who = identity ?? inherited.identity;
  const home = canGoHome ?? inherited.canGoHome ?? false;
  return (
    <main
      className={`flex min-h-screen flex-col items-center ${cardOnly ? "p-3" : dense ? "px-3 py-4" : "px-4 py-12 sm:px-6 sm:py-16"}`}
    >
      <div
        className={`flex w-full flex-col gap-4 ${receiverWidthClass(width)}`}
      >
        {!cardOnly && (
          <ReceiverHeader podHost={host} identity={who} canGoHome={home} />
        )}

        {/* Sits between the pod line and the card: it qualifies the REQUEST,
            not the reader, so it belongs above the decision it describes. */}
        {requested && <div className="px-1">{requested}</div>}

        <Card radius="lg" shadow="none" className={receiverCardClass(pinsBar)}>
          {children}
        </Card>

        {footer && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1">
            {footer}
          </div>
        )}
      </div>
    </main>
  );
}

/**
 * The one line that says WHERE the reader is.
 *
 * Rendered even when both values are unknown — an empty brand row still tells
 * the reader this is a Synap page, which is the minimum a decision surface
 * reached from an email owes them.
 */
function ReceiverHeader({
  podHost,
  identity,
  canGoHome = false,
}: {
  podHost?: string;
  identity?: string;
  canGoHome?: boolean;
}) {
  const t = useT(RECEIVER_SHELL_CATALOGS);
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
      <SynapLockup
        href={canGoHome ? navHref("home") : undefined}
        size={18}
        wordmarkClassName="text-sm font-medium"
      />

      {podHost && (
        <HostName host={podHost} className="text-xs text-foreground/75" />
      )}

      {identity && (
        <span className="ml-auto min-w-0 truncate text-xs text-foreground/65">
          {t("signedInAs")}{" "}
          <span className="text-foreground/80">{identity}</span>
        </span>
      )}
    </header>
  );
}
