"use client";

/**
 * A page made from a document, as the console draws it BEFORE it is made: the
 * same pure renderer the pod stores the result of
 * (`@synap-core/markdown-core/made-page`), run here on the same text and
 * facts, in the console's one page frame. It wears what the made page will:
 * the console's tokens, then the project's brand (`anchor`), inside the
 * frame only. Nothing answers its reads (no `surface`), and no link in it
 * leads anywhere. In the panel it is a picture: drawn small, not focusable. In
 * the full page (`large`) it has its real size and scrolls.
 *
 * The recipe's lists come through here too: this folder is the console's one
 * door to `@synap-core/markdown-core` (`__tripwires__/content-renderer`).
 */

import { useMemo, type ReactNode } from "react";
import { useTheme } from "next-themes";
import {
  forPaper,
  pageOutline,
  renderPage,
  type PageLanguage,
  type PageRecipe,
  type PageSettings,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";
import { FillRegionContext } from "./fill-height";
import { HtmlFrame } from "./html-frame";
import { PreviewWithPlaces, withPlaces } from "./page-places";

export {
  DEFAULT_PAPER,
  PAGE_PAPER,
  PAGE_TYPES,
  PAGE_VARIABLES,
  countSpeakerNotes,
  defaultRecipe,
  isPageType,
  pageDate,
  parseRecipe,
  recipeKey,
  settingsOf,
  templatesOf,
  type PageLanguage,
  type PageRecipe,
  type PageSettingField,
  type PageSettings,
  type PageTemplate,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";

/** How small each type is drawn: a page's column (or a sheet's width), a whole slide. */
const SCALE: Record<PageType, number> = { page: 0.42, slides: 0.3 };

/**
 * A preview's links lead nowhere, by mouse or by keyboard: an `<a>` with no
 * address is no link. Every tag in the page is the renderer's own (the
 * document's text is escaped), so this meets no other `<a href`.
 */
const withoutLinks = (page: string): string =>
  page.replace(/<a href="[^"]*"/g, '<a style="text-decoration:underline"');

export function MadePagePreview({
  documentId,
  workspaceId,
  title,
  markdown,
  variables,
  recipe,
  lang,
  label,
  large,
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
  /**
   * The full page's: its real size, scrolling in its box, beside the list of
   * its slides or sections. The words the list needs.
   */
  large?: {
    listLabel: string;
    unnamed: (n: number) => string;
    onEscape: () => void;
  };
}) {
  const { resolvedTheme } = useTheme();
  const isLarge = Boolean(large);
  const { html, places } = useMemo(() => {
    const input = { title, markdown, recipe, variables, lang };
    const page = withoutLinks(renderPage(input));
    if (!isLarge) return { html: page, places: [] };
    const list = pageOutline(input);
    return {
      html: withPlaces(page, list),
      places: list,
    };
  }, [title, markdown, recipe, variables, lang, isLarge]);
  const frame = (
    <FillRegionContext.Provider value>
      <HtmlFrame
        // Another page, or another theme, is another frame: a frame handed new
        // HTML may add an entry to the browser's history, and Back would step
        // through settings.
        key={`${resolvedTheme}${html}`}
        html={html}
        workspaceId={workspaceId}
        title={label}
        anchor={{ kind: "document", id: documentId }}
        fill
      />
    </FillRegionContext.Provider>
  );
  if (large) {
    return (
      <PreviewWithPlaces type={recipe.type} places={places} {...large}>
        {frame}
      </PreviewWithPlaces>
    );
  }
  return (
    <Picture type={recipe.type} label={label}>
      {frame}
    </Picture>
  );
}

/** A page drawn small: a picture, not focusable. */
function Picture({
  type,
  label,
  children,
}: {
  type: PageType;
  label: string;
  children: ReactNode;
}) {
  const scale = SCALE[type];
  const size = `${100 / scale}%`;
  return (
    <div
      role="img"
      aria-label={label}
      data-made-page-preview={type}
      className="relative h-64 w-full shrink-0 overflow-hidden rounded-xl ring-1 ring-inset ring-foreground/10"
    >
      <div
        inert
        className="absolute left-0 top-0 flex origin-top-left flex-col"
        style={{ width: size, height: size, transform: `scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * A page already made, small, as the pod stores it: what somebody changed by
 * hand is in it. `paper`: laid out as its PDF will be (`forPaper`).
 */
export function StoredPagePreview({
  pageId,
  workspaceId,
  type,
  title,
  html,
  paper,
  label,
}: {
  pageId: string;
  workspaceId: string | null;
  type: PageType;
  title: string;
  html: string;
  paper?: PageSettings;
  label: string;
}) {
  const { resolvedTheme } = useTheme();
  const page = useMemo(
    () => withoutLinks(paper ? forPaper(html, paper, title) : html),
    [html, paper, title]
  );
  return (
    <Picture type={type} label={label}>
      <FillRegionContext.Provider value>
        <HtmlFrame
          key={`${resolvedTheme}${page}`}
          html={page}
          workspaceId={workspaceId}
          title={label}
          anchor={{ kind: "document", id: pageId }}
          fill
        />
      </FillRegionContext.Provider>
    </Picture>
  );
}
