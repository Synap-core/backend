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
  sheetSize,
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
  sheetSize,
  templatesOf,
  type PageLanguage,
  type PageRecipe,
  type PageSettingField,
  type PageSettings,
  type PageTemplate,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";

/** How small each type is drawn, in the panel and on a template's card. */
const SCALE: Record<PageType, number> = { page: 0.6, slides: 0.4 };
const CARD_SCALE: Record<PageType, number> = { page: 0.2, slides: 0.12 };
/** The narrowest place a sheet is shown in: a 360 px phone's Share. */
const NARROWEST = 328;
/** The ground around a sheet, above and below it (`paperCss`). */
const GROUND = 32;

/** The size that shows a whole sheet, upright or lying, on every window. */
function sheetPicture(paper: PageSettings) {
  const { width, height } = sheetSize(paper);
  // Lying, its width decides; upright, a height the popover has room for.
  const scale = Math.min(NARROWEST / width, 420 / (height + GROUND));
  return { scale, height: Math.ceil((height + GROUND) * scale) };
}

/** A picture is not scrolled, and its slides follow each other. */
const STILL =
  "<style>html{overflow:hidden}section.slide{min-height:0}.stage{width:100%}</style>";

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
  label = "",
  card = false,
  className,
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
  /** What the picture shows, in words; a card's is its button's name. */
  label?: string;
  /** On a template's card. */
  card?: boolean;
  /** The picture's size. */
  className?: string;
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
    if (!isLarge) return { html: page + STILL, places: [] };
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
    <Picture
      type={recipe.type}
      scale={(card ? CARD_SCALE : SCALE)[recipe.type]}
      label={label}
      className={className}
    >
      {frame}
    </Picture>
  );
}

/** A page drawn small: a picture, not focusable. */
function Picture({
  type,
  scale,
  label,
  className = "",
  height,
  children,
}: {
  type: PageType;
  scale: number;
  /** Empty: a decoration of what already names it. */
  label: string;
  className?: string;
  /** In pixels, when what it shows decides it. */
  height?: number;
  children: ReactNode;
}) {
  const size = `${100 / scale}%`;
  return (
    <div
      {...(label ? { role: "img", "aria-label": label } : {})}
      data-made-page-preview={label ? type : undefined}
      className={`relative overflow-hidden bg-background ${label ? "rounded-xl ring-1 ring-inset ring-foreground/10" : ""} ${className}`}
      style={{ height }}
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
    () => withoutLinks(paper ? forPaper(html, paper, title) : html) + STILL,
    [html, paper, title]
  );
  return (
    <Picture
      type={type}
      {...(paper
        ? { ...sheetPicture(paper), className: "w-full shrink-0" }
        : {
            scale: SCALE[type],
            className: "h-[min(27rem,52dvh)] w-full shrink-0",
          })}
      label={label}
    >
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
