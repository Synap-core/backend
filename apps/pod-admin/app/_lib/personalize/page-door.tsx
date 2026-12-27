"use client";

/**
 * Page: the ONE button in a text document's header. It opens the panel where
 * the document is made into a page, slides or a PDF, and shared, as it is or
 * as made (founder, 26 Dec 2026: "call the single button 'page'"). It took the
 * place of Share and "Make a page"; every other object keeps `ShareMenu`.
 *
 * What is set up, what was made and both Share states live HERE, outside the
 * popover: closing it loses no setting, no running PDF and no public link
 * (shown once). The page's own Share state comes from whoever draws the
 * header, with its one live region.
 */

import { useReducer, useState } from "react";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  ShareLiveRegion,
  WithShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { PagePanel } from "./page-panel";
import { PANEL_START, currentRecipe, panelMove } from "./personalize-model";
import { useMakePage } from "./use-make-page";

export interface PageDoorProps {
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  /** The space's name, once read; null for a document in no space. */
  spaceName: string | null;
}

export function PageDoor({
  share,
  ...document
}: PageDoorProps & { share: ShareState }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const [state, move] = useReducer(panelMove, PANEL_START);
  const make = useMakePage();
  const onMake = (then: "made" | "share") => {
    const recipe = currentRecipe(state);
    move({ do: "make", then });
    make.mutate(
      { documentId: document.documentId, ...recipe },
      {
        onSuccess: ({ pageId }) => move({ do: "madeIt", pageId, recipe }),
        onError: () => move({ do: "failed" }),
      }
    );
  };
  return (
    // Before a page is made this reads the document itself, already read.
    <WithShare documentId={state.made?.pageId ?? document.documentId} madePage>
      {(pageShare) => (
        <Popover placement="bottom-end" isOpen={open} onOpenChange={setOpen}>
          <PopoverTrigger>
            <Button size="sm" color="primary" radius="md" className="shrink-0">
              {resolveObjectNoun("html", locale)}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            aria-label={t("panel.title")}
            className="w-[420px] max-w-[92vw] items-stretch p-0"
          >
            <PagePanel
              {...document}
              state={state}
              onMove={move}
              onMake={onMake}
              onClose={() => setOpen(false)}
              refused={make.error?.data?.code === "FORBIDDEN"}
              documentShare={share}
              pageShare={pageShare}
            />
          </PopoverContent>
        </Popover>
      )}
    </WithShare>
  );
}

/** The Page button of a header that holds no Share state of its own. */
export function PageMenu(props: PageDoorProps) {
  return (
    <WithShare documentId={props.documentId}>
      {(share) => (
        <>
          <ShareLiveRegion share={share} />
          <PageDoor {...props} share={share} />
        </>
      )}
    </WithShare>
  );
}
