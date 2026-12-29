"use client";

/**
 * Share, on a page made from a document: the page's ONE filled button, at
 * every width (a made page is there to be shared, and nothing of it waits in
 * ⋯ on a phone). It opens who can see the page now, Share's own sections (the
 * link, one person with an end date, a public copy, the PDF and the other
 * downloads), and the document's other public pages.
 *
 * The Share state is the header's (`WithShare`), so a PDF being made and a
 * public link shown once outlive the popover.
 */

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@heroui/react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import type { PageRecipe, PageSettings } from "../object/content/made-page";
import { exportT } from "../object/export/copy";
import {
  ShareSections,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { PdfStep } from "./pdf-step";
import type { MadePage } from "./personalize-model";
import { WhoCanSee } from "./who-can-see";
import { templateWord, typeWord } from "./words";

/** Other public pages named before "and N more". */
const OTHERS_SHOWN = 5;

export function MadePageShare({
  share,
  pageId,
  sourceId,
  recipe,
  paper,
  workspaceId,
  spaceName,
}: {
  share: ShareState;
  pageId: string;
  /** The document it was made from. */
  sourceId: string;
  recipe: PageRecipe;
  /** The paper to offer first for its PDF; null for the usual one. */
  paper: PageSettings | null;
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
    { documentId: sourceId },
    { enabled: open, retry: false, staleTime: 0 }
  );
  const running = share.download?.state.running ?? false;
  const label = resolveActionLabel("share", "imperative", locale);
  const named =
    recipe.settings.byline === true || recipe.settings.cover === "byline";
  return (
    <Popover
      placement="bottom-end"
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPdf(false);
        // The sections ask the pod only once they show.
        if (next) openShare(share);
      }}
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
          {running ? exportT()("share.running") : label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        className="w-[420px] max-w-[92vw] items-stretch p-0"
      >
        <div className="flex max-h-[calc(100dvh-5rem)] w-full flex-col gap-4 overflow-y-auto p-4">
          {pdf && (
            <PdfStep
              pageId={pageId}
              type={recipe.type}
              workspaceId={workspaceId}
              startsAs={paper}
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
            className={pdf ? "hidden" : "flex flex-col gap-4 outline-none"}
          >
            <WhoCanSee
              share={share}
              workspaceId={workspaceId}
              spaceName={spaceName}
            />
            <ShareSections
              link={currentShareLink(`/open/document/${pageId}`)}
              audience="page"
              share={share}
              onPdf={() => setPdf(true)}
              publicNote={
                <p className="type-meta pt-2 text-foreground/65">
                  {t(named ? "share.named.on" : "share.named.off")}
                </p>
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
              pages={(pages.data?.pages ?? []).filter(
                (p) => p.pageId !== pageId
              )}
            />
          </div>
        </div>
      </PopoverContent>
    </Popover>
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
