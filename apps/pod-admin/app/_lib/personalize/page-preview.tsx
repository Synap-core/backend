"use client";

/**
 * What is being made, before it is made: the preview, and what the PDF type
 * says about its file. One for both hosts, the panel and the full page.
 */

import { Fragment } from "react";
import { Button } from "@heroui/react";
import { Maximize2 } from "lucide-react";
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

const FACT = "rounded-full px-2 font-mono ring-1 ring-inset ring-foreground/10";

/** The document as it is made from: its text, its facts, and their words. */
function useSource(documentId: string) {
  // Fresh each time it opens: the live editor changes the text without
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
  const said = {
    title: text.data?.document.title,
    owner: facts.data?.owner,
    date: pageDate(facts.data?.date ?? null, lang),
  };
  /** Only those there is something to say for. */
  const values = PAGE_VARIABLES.flatMap((name): [string, string][] => {
    const value = said[name];
    return value ? [[name, value]] : [];
  });
  return { text, facts, lang, values };
}

/**
 * What it will look like, with the document's own facts named under it. `large`:
 * the full page's, which takes the height it is given and scrolls.
 */
export function Preview({
  documentId,
  workspaceId,
  recipe,
  large,
  onEnlarge,
}: {
  documentId: string;
  workspaceId: string | null;
  recipe: PageRecipe;
  /** `onEscape`: Esc was pressed inside the preview's frame. */
  large?: { onEscape: () => void };
  /** The panel's: go on in the full page. */
  onEnlarge?: () => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const { text, facts, lang, values } = useSource(documentId);
  if (text.isError || facts.isError) {
    return (
      <div className={large ? "p-4" : undefined}>
        <ResourceRowError
          compact
          message={t("preview.failed")}
          onRetry={() => {
            void text.refetch();
            void facts.refetch();
          }}
        />
      </div>
    );
  }
  if (!text.data || !facts.data) {
    return (
      <div
        role="status"
        aria-label={t("preview.loading")}
        className={`${large ? "m-4 min-h-0 flex-1" : "h-64 w-full shrink-0"} animate-pulse rounded-xl bg-foreground/[0.04]`}
      />
    );
  }
  const { title } = text.data.document;
  const leftOut =
    recipe.type === "slides" && !recipe.settings.notes
      ? countSpeakerNotes(text.data.content)
      : 0;
  return (
    <div
      className={large ? "flex min-h-0 flex-1 flex-col" : "flex flex-col gap-2"}
    >
      <MadePagePreview
        large={
          large
            ? {
                listLabel: t(
                  recipe.type === "slides" ? "full.slides" : "full.sections"
                ),
                unnamed: (n) =>
                  t(recipe.type === "slides" ? "full.slide" : "full.section", {
                    n,
                  }),
                onEscape: large.onEscape,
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
      {onEnlarge && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          className="self-end"
          startContent={<Maximize2 className="h-3.5 w-3.5" aria-hidden />}
          onPress={onEnlarge}
        >
          {t("enlarge")}
        </Button>
      )}
      {leftOut > 0 && (
        <p
          className={`type-meta text-foreground/65 ${large ? "px-4 py-2" : ""}`}
          data-notes-left-out=""
        >
          {t("preview.notesLeftOut", { n: leftOut })}
        </p>
      )}
      {/* The full page has the room to say each value: `DocumentFacts`. */}
      {!large && (
        <p className="type-label flex flex-wrap items-center gap-1.5 text-foreground/65">
          {t("variables.label")}
          {values.map(([name, value]) => (
            <span key={name} title={value} className={FACT}>
              {`{{${name}}}`}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** The document's own facts, each name a text may use with what it stands for. */
export function DocumentFacts({ documentId }: { documentId: string }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const { text, facts, values } = useSource(documentId);
  // Reading, or not read: the preview says so.
  if (!text.data || !facts.data) return null;
  return (
    <section className="type-meta flex flex-col gap-2 border-t border-foreground/[0.06] pt-4 text-foreground/65">
      <h2>{t("variables.label")}</h2>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        {values.map(([name, value]) => (
          <Fragment key={name}>
            <dt className={`justify-self-start ${FACT}`}>{`{{${name}}}`}</dt>
            <dd title={value} className="truncate text-right text-foreground">
              {value}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

/**
 * Where a PDF's file comes from: what is saved is the page laid out for paper,
 * and the file is made from Share, on that page. Or that none can be made here.
 */
export function PdfFile({ documentId }: { documentId: string }) {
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
  return (
    <p className="type-meta text-foreground/65" data-pdf-file={reason ?? "ok"}>
      {reason ? exportT()(reason) : t("pdf.next")}
    </p>
  );
}
