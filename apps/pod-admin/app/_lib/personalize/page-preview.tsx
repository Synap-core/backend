"use client";

/**
 * What is being made, before it is made: the preview, and what the PDF type
 * says about its file. One for both hosts, the panel and the full page.
 */

import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import {
  MadePagePreview,
  PAGE_VARIABLES,
  countSpeakerNotes,
  pageDate,
  type PageRecipe,
} from "../object/content/made-page";
import { exportT } from "../object/export/copy";
import { madePageReason } from "../object/export/export-model";
import { PERSONALIZE_CATALOGS } from "./copy";
import { templateWord, typeWord, usePageLanguage } from "./words";

/**
 * What it will look like, with the document's own facts named under it. `large`:
 * the full page's, which takes the height it is given and scrolls.
 */
export function Preview({
  documentId,
  workspaceId,
  recipe,
  large = false,
}: {
  documentId: string;
  workspaceId: string | null;
  recipe: PageRecipe;
  large?: boolean;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  // Fresh each time the panel opens: the live editor changes the text without
  // telling this page.
  const text = trpc.documents.get.useQuery(
    { documentId, format: "readable" },
    { retry: false, staleTime: 0 }
  );
  const lang = usePageLanguage();
  const facts = trpc.documents.pageVariables.useQuery(
    { documentId },
    { retry: false }
  );
  if (text.isError || facts.isError) {
    return (
      <ResourceRowError
        compact
        message={t("preview.failed")}
        onRetry={() => {
          void text.refetch();
          void facts.refetch();
        }}
      />
    );
  }
  if (!text.data || !facts.data) {
    return (
      <div
        role="status"
        aria-label={t("preview.loading")}
        className={`${large ? "min-h-0 flex-1" : "h-40 shrink-0"} w-full animate-pulse rounded-xl bg-foreground/[0.04]`}
      />
    );
  }
  const { title } = text.data.document;
  const leftOut =
    recipe.type === "slides" && !recipe.settings.notes
      ? countSpeakerNotes(text.data.content)
      : 0;
  const values = {
    title,
    owner: facts.data.owner,
    date: pageDate(facts.data.date, lang),
  };
  return (
    <div
      className={
        large ? "flex min-h-0 flex-1 flex-col gap-2" : "flex flex-col gap-2"
      }
    >
      <MadePagePreview
        large={
          large
            ? {
                listLabel: t(
                  recipe.type === "slides" ? "full.slides" : "full.sections"
                ),
                unnamed: (n) => t("full.slide", { n }),
              }
            : undefined
        }
        documentId={documentId}
        workspaceId={workspaceId}
        title={title}
        markdown={text.data.content}
        variables={facts.data}
        recipe={recipe}
        lang={lang}
        label={t("preview.label", {
          type: typeWord(t, recipe.type),
          template: templateWord(t, recipe.template),
        })}
      />
      {leftOut > 0 && (
        <p className="type-meta text-foreground/65" data-notes-left-out="">
          {t("preview.notesLeftOut", { n: leftOut })}
        </p>
      )}
      <p className="type-label flex flex-wrap items-center gap-1.5 text-foreground/65">
        {t("variables.label")}
        {PAGE_VARIABLES.filter((name) => values[name]).map((name) => (
          <span
            key={name}
            title={values[name] ?? undefined}
            className="rounded-full px-2 font-mono ring-1 ring-inset ring-foreground/10"
          >
            {`{{${name}}}`}
          </span>
        ))}
      </p>
    </div>
  );
}

/**
 * Whether the PDF tab ends in a PDF file here, asked when it opens: what is
 * saved is the page laid out for paper, and the file is made from Share.
 */
export function PdfFile({
  documentId,
  made = false,
}: {
  documentId: string;
  /** The page is made: say where its file comes from. */
  made?: boolean;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const status = trpc.documents.exportStatus.useQuery(
    { documentId },
    { retry: false, staleTime: 60_000 }
  );
  if (!status.data && !status.isError) return null;
  const reason = madePageReason(
    status.data?.pdfEngine ?? "unread",
    status.data?.keep
  );
  if (!reason && !made) return null;
  return (
    <p className="type-meta text-foreground/65" data-pdf-file={reason ?? "ok"}>
      {reason ? exportT()(reason) : t("made.pdf")}
    </p>
  );
}
