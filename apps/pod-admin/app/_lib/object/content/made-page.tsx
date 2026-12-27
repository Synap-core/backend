"use client";

/**
 * A page made from a document, as the console draws it BEFORE it is made: the
 * same pure renderer the pod stores the result of
 * (`@synap-core/markdown-core/made-page`), run here on the same text and
 * facts, in the console's one page frame. It wears what the made page will:
 * the console's tokens, then the project's brand (`anchor`), inside the
 * frame only. Nothing answers its reads (no `surface`), and it is a picture:
 * drawn small, not focusable, no link to follow.
 *
 * The recipe's lists come through here too: this folder is the console's one
 * door to `@synap-core/markdown-core` (`__tripwires__/content-renderer`).
 */

import { useMemo } from "react";
import {
  renderPage,
  type PageLanguage,
  type PageRecipe,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";
import { FillRegionContext } from "./fill-height";
import { HtmlFrame } from "./html-frame";

export {
  PAGE_TYPES,
  PAGE_VARIABLES,
  countSpeakerNotes,
  defaultRecipe,
  pageDate,
  recipeKey,
  settingsOf,
  templatesOf,
  type PageLanguage,
  type PageRecipe,
  type PageSettingField,
  type PageTemplate,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";

/** How small each type is drawn: a page's column, a whole slide, a sheet's width. */
const SCALE: Record<PageType, number> = { page: 0.42, slides: 0.3, pdf: 0.42 };

export function MadePagePreview({
  documentId,
  workspaceId,
  title,
  markdown,
  variables,
  recipe,
  lang,
  label,
}: {
  /** The source document: its project's brand is the page's. */
  documentId: string;
  workspaceId: string | null;
  title: string;
  /** The source's READABLE markdown (`documents.get`, format `readable`). */
  markdown: string;
  variables: PageVariables;
  recipe: PageRecipe;
  lang: PageLanguage;
  /** What the picture shows, in words. */
  label: string;
}) {
  const html = useMemo(
    () => renderPage({ title, markdown, recipe, variables, lang }),
    [title, markdown, recipe, variables, lang]
  );
  const scale = SCALE[recipe.type];
  const size = `${100 / scale}%`;
  return (
    <div
      role="img"
      aria-label={label}
      data-made-page-preview={recipe.type}
      className="relative h-40 w-full shrink-0 overflow-hidden rounded-xl ring-1 ring-inset ring-foreground/10"
    >
      <div
        inert
        className="absolute left-0 top-0 flex origin-top-left flex-col"
        style={{ width: size, height: size, transform: `scale(${scale})` }}
      >
        <FillRegionContext.Provider value>
          <HtmlFrame
            html={html}
            workspaceId={workspaceId}
            title={label}
            anchor={{ kind: "document", id: documentId }}
            fill
          />
        </FillRegionContext.Provider>
      </div>
    </div>
  );
}
