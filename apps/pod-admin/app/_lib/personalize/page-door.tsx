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
 *
 * The panel has a wider host, the full page (`page-studio.tsx`): the same
 * state, at the document's own address with `?make=` (`page-address.ts`).
 */

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { exportT } from "../object/export/copy";
import {
  ShareLiveRegion,
  WithShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  MAKE_PARAM,
  makeHref,
  recipeAddress,
  recipeFromAddress,
} from "./page-address";
import { PagePanel } from "./page-panel";
import { PageStudio } from "./page-studio";
import {
  currentRecipe,
  pageOnScreen,
  panelMove,
  panelStart,
  type PanelState,
} from "./personalize-model";
import type { MadePagesRead } from "./share-step";
import { useMakePage } from "./use-make-page";
import { usePageLanguage } from "./words";

export interface PageDoorProps {
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  /** The space's name, once read; null for a document in no space. */
  spaceName: string | null;
}

/** The full page, open while the address says so. */
function useFullPage(state: PanelState) {
  const asked = useSearchParams()?.get(MAKE_PARAM) ?? null;
  const isOpen = recipeFromAddress(asked) !== null;
  const recipe = currentRecipe(state);
  const shown = recipeAddress(recipe);
  // Opened here, so the entry before it is the document.
  const pushed = useRef(false);
  // The address follows the settings, in place: Back leaves the full page, it
  // does not step through them. The state is always `null` (`beside-host.tsx`).
  const latest = useRef(recipe);
  latest.current = recipe;
  useEffect(() => {
    if (isOpen && asked !== shown)
      window.history.replaceState(
        null,
        "",
        makeHref(window.location.href, latest.current)
      );
  }, [isOpen, asked, shown]);
  const open = useCallback(() => {
    pushed.current = true;
    window.history.pushState(
      null,
      "",
      makeHref(window.location.href, latest.current)
    );
  }, []);
  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(
        null,
        "",
        makeHref(window.location.href, null)
      );
    }
  }, []);
  return { isOpen, open, close };
}

export function PageDoor({
  share,
  ...document
}: PageDoorProps & { share: ShareState }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const lang = usePageLanguage();
  const { documentId } = document;
  const params = useSearchParams();
  const [state, move] = useReducer(
    panelMove,
    recipeFromAddress(params?.get(MAKE_PARAM)),
    panelStart
  );
  const full = useFullPage(state);
  // Under the full page the panel waits, open: every way back leads to it.
  const [open, setOpen] = useState(full.isOpen);
  const make = useMakePage();
  // Asked again each time the panel opens: somebody may have published since.
  const pages = trpc.documents.madePages.useQuery(
    { documentId },
    { enabled: open, retry: false, staleTime: 0 }
  );
  const made: MadePagesRead = {
    pages: pages.data?.pages ?? null,
    failed: pages.isError,
    retry: () => void pages.refetch(),
  };
  const page = pageOnScreen(state, made.pages);
  const onMake = (then: "made" | "share", replaceEdits = false) => {
    const recipe = currentRecipe(state);
    move({ do: "make", then });
    make.mutate(
      { documentId, ...recipe, lang, replaceEdits },
      {
        onSuccess: ({ pageId }) => move({ do: "madeIt", pageId, recipe }),
        onError: (err) =>
          move({ do: err.data?.code === "CONFLICT" ? "edited" : "failed" }),
      }
    );
  };
  return (
    // With no page yet this reads the document itself, already read.
    <WithShare documentId={page?.pageId ?? documentId} madePage>
      {(pageShare) => {
        // A PDF being made outlives the panel: the button says so, as Share's does.
        const running = [share, pageShare].some(
          (s) => s.download?.state.running
        );
        return (
          <>
            <Popover
              placement="bottom-end"
              isOpen={open && !full.isOpen}
              onOpenChange={setOpen}
            >
              <PopoverTrigger>
                <Button
                  size="sm"
                  color="primary"
                  radius="md"
                  className="shrink-0"
                  startContent={
                    running ? (
                      <Spinner size="sm" color="current" aria-hidden />
                    ) : undefined
                  }
                >
                  {running ? exportT()("share.running") : t("type.page")}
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
                  onFull={full.open}
                  refused={make.error?.data?.code === "FORBIDDEN"}
                  documentShare={share}
                  page={page}
                  pageShare={pageShare}
                  made={made}
                />
              </PopoverContent>
            </Popover>
            <PageStudio
              isOpen={full.isOpen}
              onClose={full.close}
              state={state}
              onMove={move}
              documentId={documentId}
              title={document.title}
              workspaceId={document.workspaceId}
            />
          </>
        );
      }}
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
