"use client";

/**
 * Page: the ONE button in a text document's header. It opens the panel where
 * the document is made into a page or slides, and shared, as it is or
 * as made (founder, 26 Dec 2026: "call the single button 'page'"). It took the
 * place of Share and "Make a page"; every other object keeps `ShareMenu`.
 *
 * What is set up lives HERE, outside the popover: closing it loses no choice.
 * The document's own Share state comes from whoever draws the header, with its
 * one live region. A page made from it is shared on that page
 * (`made-page-share.tsx`), which Save opens.
 *
 * The panel has a wider host, the full page (`page-studio.tsx`): the same
 * state, at the document's own address with `?make=` (`page-address.ts`).
 */

import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { addToast } from "@heroui/react";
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
import { PanelHost } from "./panel-host";
import { PageStudio } from "./page-studio";
import {
  currentRecipe,
  pageToUpdate,
  panelMove,
  panelStart,
  type PanelState,
} from "./personalize-model";
import type { MadePagesRead } from "./save";
import { useMakePage } from "./use-make-page";
import { usePageLanguage } from "./words";

export interface PageDoorProps {
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  /** The space's name, once read; null for a document in no space. */
  spaceName: string | null;
  /** Each new number opens the panel (the document switch, with no page yet). */
  asked?: number;
}

/**
 * On the history entry the full page opened as its own, so the one before it
 * is the document. It is on the entry, not in this component: a reload and
 * Forward keep it (Next keeps an entry's own state).
 */
const OWN_ENTRY = "synapFullPage";
/** Beside it, the page picked to update: never in the address, only its keys. */
const PICKED = "synapUpdates";
const entry = (): Record<string, unknown> =>
  (typeof window === "undefined" ? null : window.history.state) ?? {};
const ownEntry = (): boolean => Boolean(entry()[OWN_ENTRY]);
const picked = (): string | null => {
  const id = entry()[PICKED];
  return typeof id === "string" ? id : null;
};

/** The full page, open while the address says so. */
function useFullPage(state: PanelState) {
  const asked = useSearchParams()?.get(MAKE_PARAM) ?? null;
  const isOpen = recipeFromAddress(asked) !== null;
  const recipe = currentRecipe(state);
  const shown = recipeAddress(recipe);
  // The address follows the settings, in place: Back leaves the full page, it
  // does not step through them. The state is never the entry's own, only our
  // mark: with Next's `__NA` in it, Next would not see the change
  // (`beside-host.tsx`).
  const latest = useRef(recipe);
  latest.current = recipe;
  const { updating } = state;
  useEffect(() => {
    if (isOpen && asked !== shown)
      window.history.replaceState(
        ownEntry() ? { [OWN_ENTRY]: true, [PICKED]: updating } : null,
        "",
        makeHref(window.location.href, latest.current)
      );
  }, [isOpen, asked, shown, updating]);
  const open = useCallback(() => {
    window.history.pushState(
      { [OWN_ENTRY]: true, [PICKED]: updating },
      "",
      makeHref(window.location.href, latest.current)
    );
  }, [updating]);
  // Going back takes a moment, and the page is still there: a second Esc then
  // would go back once more, out of the document.
  const leaving = useRef(false);
  useEffect(() => {
    leaving.current = false;
  }, [isOpen]);
  /**
   * On to the page just saved. Back from it leads to the document, never to
   * the full page it was saved from: that entry becomes the page's, or, when
   * it is the address the person came by, the document's again.
   */
  const router = useRouter();
  const goTo = useCallback(
    (path: string) => {
      if (ownEntry()) {
        router.replace(path);
        return;
      }
      const { href, search } = window.location;
      if (new URLSearchParams(search).has(MAKE_PARAM))
        window.history.replaceState(null, "", makeHref(href, null));
      router.push(path);
    },
    [router]
  );
  const close = useCallback(() => {
    if (leaving.current) return;
    if (ownEntry()) {
      leaving.current = true;
      window.history.back();
    } else {
      window.history.replaceState(
        null,
        "",
        makeHref(window.location.href, null)
      );
    }
  }, []);
  return { isOpen, open, close, goTo };
}

export function PageDoor({
  share,
  asked = 0,
  ...document
}: PageDoorProps & { share: ShareState }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const lang = usePageLanguage();
  const { documentId } = document;
  const params = useSearchParams();
  const [state, move] = useReducer(
    panelMove,
    recipeFromAddress(params?.get(MAKE_PARAM)),
    (recipe) => panelStart(recipe, picked())
  );
  const full = useFullPage(state);
  // Under the full page the panel waits, open and on its preview: every way
  // back leads to it. Forward opens the full page too, over whatever the
  // panel was left at, so this follows the page and not the button.
  const [open, setOpen] = useState(full.isOpen);
  useEffect(() => {
    if (!full.isOpen) return;
    setOpen(true);
    move({ do: "preview" });
  }, [full.isOpen]);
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
  const [opening, startOpening] = useTransition();
  // Closed while it was saved: the person is elsewhere, so it is only said.
  const looking = useRef(false);
  looking.current = open || full.isOpen;
  const onSave = (replaceEdits: boolean) => {
    const renews = pageToUpdate(state, made.pages ?? []);
    move({ do: "save", pageId: renews?.pageId ?? null });
    make.mutate(
      {
        documentId,
        ...currentRecipe(state),
        lang,
        replaceEdits,
        ...(renews ? { pageId: renews.pageId } : {}),
      },
      {
        onSuccess: ({ pageId }) => {
          move({ do: "saved" });
          if (looking.current) {
            setOpen(false);
            startOpening(() => full.goTo(`/open/document/${pageId}`));
          } else addToast({ title: t("saved.closed"), color: "success" });
        },
        onError: (err) => {
          const code = err.data?.code;
          // The page it would update is gone: the next save makes one.
          if (code === "NOT_FOUND") void pages.refetch();
          if (!looking.current)
            addToast({ title: t("saved.failed"), color: "danger" });
          move({
            do: "notSaved",
            why:
              code === "CONFLICT"
                ? "edited"
                : code === "FORBIDDEN"
                  ? "notAllowed"
                  : code === "NOT_FOUND"
                    ? "gone"
                    : "failed",
          });
        },
      }
    );
  };
  const onOpenChange = (next: boolean) => {
    if (next)
      move({
        do: "reopen",
        pages: made.pages?.some((p) => p.mine) ?? false,
      });
    setOpen(next);
  };
  const answered = useRef(asked);
  useEffect(() => {
    if (answered.current === asked) return;
    answered.current = asked;
    setOpen(true);
  }, [asked]);
  // A PDF of the document being made outlives the panel: the button says so.
  const running = share.download?.state.running ?? false;
  return (
    <>
      <PanelHost
        isOpen={open && !full.isOpen}
        onOpenChange={onOpenChange}
        label={t("panel.title")}
        button={running ? exportT()("share.running") : t("type.page")}
        running={running}
        width="w-[560px]"
      >
        <PagePanel
          {...document}
          state={state}
          onMove={move}
          onSave={onSave}
          onClose={() => setOpen(false)}
          onFull={full.open}
          documentShare={share}
          made={made}
        />
      </PanelHost>
      <PageStudio
        isOpen={full.isOpen}
        onClose={full.close}
        onSave={onSave}
        opening={opening}
        made={made}
        state={state}
        onMove={move}
        documentId={documentId}
        title={document.title}
        workspaceId={document.workspaceId}
      />
    </>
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
