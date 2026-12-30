"use client";

/**
 * What is being made, before it is made. One for both hosts, the panel and the
 * full page.
 */

import { Fragment } from "react";
import { Button } from "@heroui/react";
import { Maximize2 } from "lucide-react";

import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import {
  MadePagePreview,
  countSpeakerNotes,
  type PageRecipe,
} from "../object/content/made-page";
import { PERSONALIZE_CATALOGS } from "./copy";
import { useSource } from "./use-source";
import { templateWord, typeWord } from "./words";

/** The preview's height in the panel; on a phone, all the sheet has left. */
const HERO =
  "h-[min(27rem,48dvh)] w-full shrink-0 max-sm:h-auto max-sm:min-h-72 max-sm:flex-1";

/**
 * What it will look like, and the largest thing in the panel. `large`:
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
  const { text, facts, lang } = useSource(documentId);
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
        className={`${large ? "m-4 min-h-0 flex-1" : HERO} animate-pulse rounded-xl bg-foreground/[0.04]`}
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
      className={
        large
          ? "flex min-h-0 flex-1 flex-col"
          : "flex flex-col gap-2 max-sm:flex-1"
      }
    >
      <div className={large ? "contents" : "relative flex max-sm:flex-1"}>
        <MadePagePreview
          className={HERO}
          large={
            large
              ? {
                  listLabel: t(
                    recipe.type === "slides" ? "full.slides" : "full.sections"
                  ),
                  unnamed: (n) =>
                    t(
                      recipe.type === "slides" ? "full.slide" : "full.section",
                      {
                        n,
                      }
                    ),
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
            // Over the picture's corner, where the page is cut anyway.
            className="absolute bottom-3 right-3 bg-content1 ring-1 ring-inset ring-foreground/10"
            startContent={<Maximize2 className="h-3.5 w-3.5" aria-hidden />}
            onPress={onEnlarge}
          >
            {t("enlarge")}
          </Button>
        )}
      </div>
      {leftOut > 0 && (
        <p
          className={`type-meta text-foreground/65 ${large ? "px-4 py-2" : ""}`}
          data-notes-left-out=""
        >
          {t("preview.notesLeftOut", { n: leftOut })}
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
            <dt title={`{{${name}}}`}>{t(`variables.${name}`)}</dt>
            <dd title={value} className="truncate text-right text-foreground">
              {value}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}
