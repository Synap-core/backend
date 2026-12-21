"use client";

/**
 * The Marketplace modal (founder, 20 Dec 2026, plan 7dfb32f0): anywhere the
 * product proposes adding a tool, the Marketplace opens over the page, about
 * 80% of the window (at most 72rem), full screen on a phone, rather than
 * leaving the page. This overrides the page-grammar line "Modal = an Island
 * dialog or a short confirmation only", for the Marketplace.
 *
 *   - ONE host, mounted once in the root `Providers` beside the command bar:
 *     `useMarketplaceModal().open({ filter, entry, invalidate, onInstalled })`.
 *   - It draws the Marketplace's own parts, never a copy: the catalog tab
 *     (`CatalogTab`, on the caller's filter) and the package's detail and
 *     guided install (`Detail`, `frame="modal"`).
 *   - What it shows lives in the address (`?market=`, `market-address.ts`),
 *     written with `history.replaceState` as the beside host does: a reload
 *     reopens it, and a link followed from inside it (open the tool, Review)
 *     leaves the address without it, so the modal closes as the page changes.
 *   - After an install the pod answered "installed": the catalog, the tools,
 *     the spaces and the caller's own reads (`invalidate`) are read again,
 *     then `onInstalled`; Ready says the truth and Done closes. An install
 *     sent for review says so; Done closes.
 *   - It stays mounted while it closes (ui-rules: overlays stay mounted to
 *     close), showing what it showed until its exit has played.
 *   - Its code (the catalog, the guided install) loads the first time it
 *     opens (`marketplace-modal-host.tsx`), never with every page.
 */

import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";
import type { ConsoleRole } from "../../../../lib/route-policy";
import { ConsoleRoleProvider } from "../../components/side-nav-role";
import { BROWSER } from "../../../_lib/beside/beside-host";
import {
  MARKET_PARAM,
  marketEntryOf,
  marketFilterOf,
  withMarket,
  type MarketEntryRef,
  type MarketFilter,
  type MarketView,
} from "./market-address";
import type { InstallOutcome } from "./types";

/** What a caller asks for when it opens the Marketplace. */
export interface MarketplaceModalRequest {
  /** What the catalog opens narrowed to; each one a chip the person can clear. */
  filter?: MarketFilter;
  /** Open on one package instead of the catalog. */
  entry?: MarketEntryRef;
  /** The caller's own reads to read again after an install. */
  invalidate?: QueryKey[];
  /** After the pod installed a package (never for one sent for review). */
  onInstalled?: (outcome: InstallOutcome) => void;
}

export interface MarketplaceModalDoor {
  open: (request?: MarketplaceModalRequest) => void;
  close: () => void;
}

const MarketplaceModalContext = createContext<MarketplaceModalDoor | null>(
  null
);

/**
 * The Marketplace modal's door, or null where there is none (signed out):
 * the caller then keeps its link to the Marketplace page.
 */
export function useMarketplaceModal(): MarketplaceModalDoor | null {
  return useContext(MarketplaceModalContext);
}

/** Show `view` in the modal (null: close it), through the page's address. */
export function showMarket(view: MarketView | null) {
  const next = withMarket(BROWSER.href(), view);
  if (next !== BROWSER.href()) BROWSER.replace(next);
}

const MarketplaceModalHost = lazy(() =>
  import("./marketplace-modal-host").then((m) => ({
    default: m.MarketplaceModalHost,
  }))
);

export function MarketplaceModalProvider({
  signedIn,
  role,
  children,
}: {
  /** The proxy found an identity: the Marketplace reads the pod as them. */
  signedIn: boolean;
  /** The proxy's role, for what the install offers (the pod re-checks). */
  role: ConsoleRole;
  children: ReactNode;
}) {
  // What the caller asked for, kept while the modal shows (a reload has
  // none: the address alone reopens it, unfiltered).
  const [request, setRequest] = useState<MarketplaceModalRequest>({});
  // Each open starts fresh (search, steps), never a closing draft.
  const [session, setSession] = useState(0);
  const door = useMemo<MarketplaceModalDoor>(
    () => ({
      open(next = {}) {
        setRequest({ ...next, filter: marketFilterOf(next.filter) });
        setSession((n) => n + 1);
        showMarket(
          next.entry
            ? { at: "entry", entry: marketEntryOf(next.entry) }
            : { at: "catalog" }
        );
      },
      close() {
        showMarket(null);
      },
    }),
    []
  );
  if (!signedIn) return <>{children}</>;
  return (
    <MarketplaceModalContext.Provider value={door}>
      {children}
      {/* `useSearchParams` needs a Suspense boundary for the static build;
          the same boundary waits for the host's code. */}
      <Suspense fallback={null}>
        <ConsoleRoleProvider role={role}>
          <MarketplaceModalGate>
            <MarketplaceModalHost
              request={request}
              session={session}
              door={door}
              onGone={() => setRequest({})}
            />
          </MarketplaceModalGate>
        </ConsoleRoleProvider>
      </Suspense>
    </MarketplaceModalContext.Provider>
  );
}

/**
 * Draws the host from the first time the address asks for the modal, and
 * from then on (it must stay mounted to close).
 */
function MarketplaceModalGate({ children }: { children: ReactNode }) {
  const asked = useSearchParams().has(MARKET_PARAM);
  const [wanted, setWanted] = useState(asked);
  if (asked && !wanted) setWanted(true);
  return wanted ? <>{children}</> : null;
}
