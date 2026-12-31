"use client";

/**
 * Every "find one in the Marketplace" door (founder, 20 Dec 2026): it opens
 * the Marketplace window over the page (`marketplace-modal.tsx`), never
 * leaving it. Where there is no window (signed out), the page is the door.
 *
 *   OpensMarketplace    around a link: the link keeps its href, so a
 *                       modifier or middle click still opens the page
 *   FindInMarketplace   the quiet header button of a list page
 *   useGoToMarketplace  for a press that is not a link (a menu item)
 *
 * A request is a FUNCTION, read on the click: its `invalidate` keys come from
 * `getQueryKey`, which a render has no need of.
 */
import { Button } from "@heroui/react";
import { Store } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { QueryKey } from "@tanstack/react-query";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import { navHref } from "../../../../lib/console-nav";
import { opensBesideOnClick } from "../../../_lib/beside/beside-model";
import { catalogDetailHref } from "./catalog-model";
import type { MarketKind } from "./market-address";
import {
  useMarketplaceModal,
  type MarketplaceModalRequest,
} from "./marketplace-modal";

export function OpensMarketplace({
  request,
  children,
}: {
  request: () => MarketplaceModalRequest;
  children: ReactNode;
}) {
  const market = useMarketplaceModal();
  return (
    // Capture: the default is stopped before the link reads it, so it stays.
    <span
      className="contents"
      onClickCapture={(event) => {
        if (!market || !opensBesideOnClick(event)) return;
        event.preventDefault();
        market.open(request());
      }}
    >
      {children}
    </span>
  );
}

export function FindInMarketplace({
  kind,
  label,
  reads,
}: {
  kind: MarketKind;
  label: string;
  /** The page's own reads an install changes. */
  reads?: () => QueryKey[];
}) {
  return (
    <OpensMarketplace
      request={() => ({ filter: { kind }, invalidate: reads?.() })}
    >
      <Button
        as={Link}
        href={navHref("marketplace")}
        size="sm"
        radius="md"
        variant="light"
        startContent={<Store className="h-3.5 w-3.5" aria-hidden />}
      >
        {label}
      </Button>
    </OpensMarketplace>
  );
}

export function useGoToMarketplace() {
  const market = useMarketplaceModal();
  const router = useRouter();
  return (request: MarketplaceModalRequest = {}) => {
    if (market) return market.open(request);
    const { entry } = request;
    router.push(
      entry
        ? catalogDetailHref({
            ...entry,
            source: entry.source ?? OFFICIAL_SOURCE_ID,
          })
        : navHref("marketplace")
    );
  };
}
