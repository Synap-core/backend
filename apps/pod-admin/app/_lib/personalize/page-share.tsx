"use client";

/**
 * Share, on a web page: the page's ONE filled button, at every width (a page
 * is there to be shared, and nothing of it waits in ⋯ on a phone). The same
 * for a page somebody or an assistant wrote and for one made from a document
 * (`made`). The button shows what is shared before it is opened
 * (`shared-now.tsx`); it opens one list, each form one step further
 * (`page-share-steps.tsx`): beside the button, or a sheet from the bottom on
 * a phone.
 *
 * The Share state is the header's (`WithShare`), so a PDF being made and an
 * invite link shown once outlive the panel.
 */

import { useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  DEFAULT_PAPER,
  type PageRecipe,
  type PageSettings,
} from "../object/content/made-page";
import { exportT } from "../object/export/copy";
import type { PdfExportReceipt } from "../object/export/export-model";
import { PageShareSteps } from "../object/share/page-share-steps";
import {
  ShareLiveRegion,
  WithShare,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import {
  SharedMark,
  sharedWithWords,
  useSharedNow,
} from "../object/share/shared-now";
import { PERSONALIZE_CATALOGS } from "./copy";
import { PanelHost } from "./panel-host";

/** How a page was made from a document. */
export interface MadeFrom {
  /** The document it was made from. */
  sourceId: string;
  /** The titles of the Synap views on it: all a reader sees of them. */
  views?: readonly string[];
  recipe: PageRecipe;
  /** The paper its PDF is made on; null for the usual one. */
  paper: PageSettings | null;
}

export function PageShare({
  share,
  pageId,
  made,
  spaceName,
}: {
  share: ShareState;
  pageId: string;
  /** Null: a page written as it is, from no document. */
  made: MadeFrom | null;
  spaceName: string | null;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const [seenPdf, setSeenPdf] = useState<PdfExportReceipt | null>(null);
  const now = useSharedNow(pageId);
  const { sending, people, publicCopy, download } = share;
  // The state of a web page's Share holds all four (`WithShare`).
  if (!sending || !people || !publicCopy || !download) return null;

  const words = exportT();
  const { running } = download.state;
  const label = resolveActionLabel("share", "imperative", locale);
  const who = sharedWithWords(now);
  const views = made?.views ?? [];
  const settings = made?.recipe.settings;
  const named = settings?.byline === true || settings?.cover === "byline";
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    // The list asks the pod only once it shows.
    if (next) openShare(share);
    else setSeenPdf(download.receipt);
  };
  return (
    <PanelHost
      isOpen={open}
      onOpenChange={onOpenChange}
      label={label}
      button={running ? words("share.running") : label}
      mark={running ? undefined : <SharedMark now={now} />}
      name={
        !running && who ? words("share.now.name", { label, who }) : undefined
      }
      tip={who ? words("share.now.tip", { who }) : words("share.now.tip.none")}
      running={running}
      width="w-[360px]"
      sheet="bottom"
    >
      {(inSheet) => (
        <PageShareSteps
          sending={sending}
          people={people}
          publicCopy={publicCopy}
          download={download}
          made={made !== null}
          paper={
            made?.recipe.type === "slides"
              ? undefined
              : (made?.paper ?? DEFAULT_PAPER)
          }
          spaceName={spaceName}
          note={
            views.length > 0 && (
              <p
                className="type-meta leading-relaxed text-foreground/65"
                data-shown-views=""
              >
                {t("share.views", { names: views.join(", ") })}
              </p>
            )
          }
          publicNote={
            made &&
            named && (
              <p className="type-meta leading-relaxed text-foreground/65">
                {t("share.named.on")}
              </p>
            )
          }
          link={currentShareLink(`/open/document/${pageId}`)}
          linkFailed={share.copyFailed}
          onLinkCopied={share.onCopyResult}
          seenPdf={seenPdf}
          onClose={inSheet ? () => onOpenChange(false) : undefined}
        />
      )}
    </PanelHost>
  );
}

/** The button of a header that holds no Share state of its own. */
export function PageShareMenu(
  props: Omit<Parameters<typeof PageShare>[0], "share">
) {
  return (
    <WithShare documentId={props.pageId} webPage>
      {(share) => (
        <>
          <ShareLiveRegion share={share} />
          <PageShare {...props} share={share} />
        </>
      )}
    </WithShare>
  );
}
