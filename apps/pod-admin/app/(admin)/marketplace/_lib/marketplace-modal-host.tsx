"use client";

/**
 * The Marketplace modal itself, loaded the first time it opens
 * (`marketplace-modal.tsx` holds the door, the address and why). It draws
 * the Marketplace's own parts: the catalog tab on the caller's filter, and
 * the package's detail and guided install in the modal frame.
 */

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
} from "@heroui/react";
import { ArrowLeft, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { CatalogTab } from "./catalog-tab";
import { catalogDetailHref } from "./catalog-model";
import { en, fr } from "./copy";
import { Detail } from "./package-detail";
import {
  marketEntryKey,
  marketEntryOf,
  parseMarketParams,
  sameMarketView,
  type MarketView,
} from "./market-address";
import {
  showMarket,
  type MarketplaceModalDoor,
  type MarketplaceModalRequest,
} from "./marketplace-modal";
import type { InstallOutcome } from "./types";

const CATALOGS = { en, fr };

export function MarketplaceModalHost({
  request,
  session,
  door,
  onGone,
}: {
  request: MarketplaceModalRequest;
  session: number;
  door: MarketplaceModalDoor;
  onGone: () => void;
}) {
  const t = useT(CATALOGS);
  const params = useSearchParams();
  const view = parseMarketParams((name) => params.get(name));
  const isOpen = view !== null;

  // What it showed, kept through the exit (React's "state from the previous
  // render": set during render, never an effect).
  const [retained, setRetained] = useState<MarketView | null>(view);
  if (view && !sameMarketView(view, retained)) setRetained(view);
  const shown = view ?? retained;
  const entry = shown?.at === "entry" ? shown.entry : null;
  const entryKey = entry ? marketEntryKey(entry) : null;

  // Closed by any road (Close, Done, Escape, a link followed): the caller's
  // request is spent. Only the close matters, not a fresh `onGone`.
  useEffect(() => {
    if (!isOpen) onGone();
  }, [isOpen]);

  // Focus follows the person's move between the catalog and a package: to
  // Back on the way in, to the card they opened on the way out.
  const backRef = useRef<HTMLButtonElement | null>(null);
  const openedFrom = useRef<HTMLElement | null>(null);
  const moved = useRef<"in" | "out" | null>(null);
  useEffect(() => {
    const move = moved.current;
    moved.current = null;
    if (move === "in") backRef.current?.focus();
    if (move === "out") openedFrom.current?.focus();
  }, [entryKey]);

  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  function installed(outcome: InstallOutcome) {
    // The package's detail, the tools and the spaces are read again by the
    // install itself; the catalog and the caller's reads here.
    void utils.marketplace.invalidate();
    for (const queryKey of request.invalidate ?? [])
      void queryClient.invalidateQueries({ queryKey });
    request.onInstalled?.(outcome);
  }

  const asPage = entry
    ? catalogDetailHref({
        kind: entry.kind,
        slug: entry.slug,
        source: entry.source ?? OFFICIAL_SOURCE_ID,
      })
    : navHref("marketplace");

  return (
    <Modal
      isOpen={isOpen}
      onClose={door.close}
      size="5xl"
      placement="center"
      scrollBehavior="inside"
      hideCloseButton
      classNames={{
        base: "sm:h-[80vh] sm:w-[80vw] sm:max-w-[72rem] max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none",
      }}
    >
      <ModalContent>
        {/* The dialog is named by its title alone (`ModalHeader`); the
            controls sit beside it on the same row. */}
        <div className="flex items-center gap-2 border-b border-foreground/[0.07] px-3 py-2">
          {entry && (
            <Button
              ref={backRef}
              size="sm"
              variant="light"
              radius="md"
              startContent={<ArrowLeft className="h-4 w-4" aria-hidden />}
              onPress={() => {
                moved.current = "out";
                showMarket({ at: "catalog" });
              }}
            >
              {t("modal.back")}
            </Button>
          )}
          <ModalHeader className="min-w-0 flex-1 truncate p-0 text-[14px] font-medium text-foreground">
            {t("modal.title")}
          </ModalHeader>
          <Link
            href={asPage}
            prefetch={false}
            className="rounded-sm px-2 text-[12.5px] font-normal text-foreground/65 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("modal.asPage")}
          </Link>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            aria-label={t("modal.close")}
            onPress={door.close}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <ModalBody className="gap-4 py-4">
          {/* The catalog stays mounted under a package, so Back returns to
              the same search, filters and place. */}
          <div hidden={entry !== null}>
            <CatalogTab
              key={session}
              initialFilter={request.filter}
              onOpen={(row) => {
                openedFrom.current =
                  document.activeElement instanceof HTMLElement
                    ? document.activeElement
                    : null;
                moved.current = "in";
                showMarket({ at: "entry", entry: marketEntryOf(row) });
              }}
            />
          </div>
          {entry && (
            <Detail
              key={`${session}|${entryKey}`}
              target={entry}
              frame="modal"
              onInstalled={installed}
              onDone={door.close}
            />
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
