"use client";

/**
 * Share, on a web page: the page's ONE filled button, at every width (a page
 * is there to be shared, and nothing of it waits in ⋯ on a phone). The same
 * for a page somebody or an assistant wrote and for one made from a document
 * (`made`). It opens who can see the page now, Share's own sections (one
 * person with an end date, the link, a public copy, the PDF), and, for a made
 * page, the document's other public pages.
 *
 * The Share state is the header's (`WithShare`), so a PDF being made and a
 * public link shown once outlive the popover.
 */

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import type { PageRecipe, PageSettings } from "../object/content/made-page";
import { exportT } from "../object/export/copy";
import {
  ShareLiveRegion,
  ShareSections,
  WithShare,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { PanelHost } from "./panel-host";
import { PdfStep } from "./pdf-step";
import type { MadePage } from "./personalize-model";
import { WhoCanSee } from "./who-can-see";
import { templateWord, typeWord } from "./words";

/** Other public pages named before "and N more". */
const OTHERS_SHOWN = 3;

/** How a page was made from a document. */
export interface MadeFrom {
  /** The document it was made from. */
  sourceId: string;
  /** The titles of the Synap views on it: all a reader sees of them. */
  views?: readonly string[];
  recipe: PageRecipe;
  /** The paper to offer first for its PDF; null for the usual one. */
  paper: PageSettings | null;
}

export function PageShare({
  share,
  pageId,
  made,
  workspaceId,
  spaceName,
}: {
  share: ShareState;
  pageId: string;
  /** Null: a page written as it is, from no document. */
  made: MadeFrom | null;
  workspaceId: string | null;
  spaceName: string | null;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  // Its PDF is a step inside Share: what it will look like, then made.
  const [pdf, setPdf] = useState(false);
  const sections = useRef<HTMLDivElement>(null);
  const leavePdf = () => {
    flushSync(() => setPdf(false));
    // The button that was pressed is gone.
    sections.current?.focus();
  };
  // Asked again each time it opens: somebody may have published since.
  const pages = trpc.documents.madePages.useQuery(
    { documentId: made?.sourceId ?? "" },
    { enabled: open && made !== null, retry: false, staleTime: 0 }
  );
  const running = share.download?.state.running ?? false;
  const label = resolveActionLabel("share", "imperative", locale);
  const views = made?.views ?? [];
  const settings = made?.recipe.settings;
  const named = settings?.byline === true || settings?.cover === "byline";
  return (
    <PanelHost
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPdf(false);
        // The sections ask the pod only once they show.
        if (next) openShare(share);
      }}
      label={label}
      button={running ? exportT()("share.running") : label}
      running={running}
      width="w-[420px]"
      sheetTitle={label}
    >
      <>
        {pdf && (
          <PdfStep
            pageId={pageId}
            type={made?.recipe.type ?? "page"}
            slideSize={settings?.size}
            written={made === null}
            workspaceId={workspaceId}
            startsAs={made?.paper ?? null}
            onBack={leavePdf}
            onMake={(on) => {
              leavePdf();
              share.download?.makePdf(on);
            }}
          />
        )}
        <div
          ref={sections}
          tabIndex={-1}
          // Kept while the PDF is looked at: a link shown once stays.
          className={
            pdf
              ? "hidden"
              : "flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto p-4 outline-none"
          }
        >
          <WhoCanSee
            share={share}
            workspaceId={workspaceId}
            spaceName={spaceName}
          />
          {views.length > 0 && (
            <p className="type-meta text-foreground/65" data-shown-views="">
              {t("share.views", { names: views.join(", ") })}
            </p>
          )}
          <ShareSections
            link={currentShareLink(`/open/document/${pageId}`)}
            audience="page"
            share={share}
            onPdf={() => setPdf(true)}
            made={made !== null}
            spaceName={spaceName}
            publicNote={
              made && (
                <p className="type-meta pt-2 text-foreground/65">
                  {t(named ? "share.named.on" : "share.named.off")}
                </p>
              )
            }
          />
          {pages.isError && (
            <ResourceRowError
              compact
              message={t("share.pages.failed")}
              onRetry={() => void pages.refetch()}
            />
          )}
          <OtherPublicPages
            pages={(pages.data?.pages ?? []).filter((p) => p.pageId !== pageId)}
          />
        </div>
      </>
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

/** Every other page of the document anyone can open: a door to each, where it is stopped. */
function OtherPublicPages({ pages }: { pages: readonly MadePage[] }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const live = pages.filter((p) => p.public === "live");
  const unknown = pages.some((p) => p.public === "unknown");
  if (live.length === 0 && !unknown) return null;
  return (
    <div className="type-meta flex flex-col gap-1 border-t border-foreground/[0.06] pt-4 text-foreground/65">
      {live.length > 0 && (
        <>
          <span>{t("share.others")}</span>
          <ul className="flex flex-col gap-1" data-other-public-pages="">
            {live.slice(0, OTHERS_SHOWN).map((p) => (
              <li key={p.pageId}>
                <Link
                  href={`/open/document/${p.pageId}`}
                  className="text-foreground underline-offset-2 hover:underline"
                >
                  {typeWord(t, p.recipe.type)} ·{" "}
                  {templateWord(t, p.recipe.template)}
                </Link>
              </li>
            ))}
          </ul>
          {live.length > OTHERS_SHOWN && (
            <span>
              {t("share.others.more", { n: live.length - OTHERS_SHOWN })}
            </span>
          )}
        </>
      )}
      {unknown && <span>{t("share.others.unknown")}</span>}
    </div>
  );
}
