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
  PAGE_TYPES,
  PAGE_VARIABLES,
  countSpeakerNotes,
  defaultRecipe,
  isPageType,
  pageDate,
  parseRecipe,
  recipeKey,
  settingsOf,
  shownViews,
  templatesOf,
  type PageLanguage,
  type PageRecipe,
  type PageSettingField,
  type PageSettings,
  type PageTemplate,
  type PageType,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";

/** How small each type is drawn in the panel. */
const SCALE: Record<PageType, number> = { page: 0.6, slides: 0.4 };
/** On a template's card: a variable, so a wide window can draw it larger. */
const CARD_SCALE = "var(--card-scale)";

/**
 * What a picture adds to the page, never a colour: it is not scrolled, and a
 * deck shows its first slide whole.
 */
const STILL =
  "<style>html{overflow:hidden}section.slide{min-height:0;padding:0;gap:0}section.slide~section.slide{display:none}.stage{width:100%;border:0;border-radius:0}</style>";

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
      scale={card ? CARD_SCALE : SCALE[recipe.type]}
      slide={recipe.type === "slides" ? recipe.settings.size : undefined}
      label={label}
      className={className}
    >
      {frame}
    </Picture>
  );
}

/**
 * A page drawn small: a picture, not focusable. A sheet in the page's own
 * colours, on a tinted ground: a page runs off the foot, a slide is whole.
 */
function Picture({
  type,
  scale,
  label,
  className = "",
  slide,
  children,
}: {
  type: PageType;
  /** A number, or a CSS variable's. */
  scale: number | string;
  /** Empty: a decoration of what already names it. */
  label: string;
  className?: string;
  /** Slides: their size, "16:9" or "4:3". */
  slide?: string | boolean;
  children: ReactNode;
}) {
  const size = `calc(100% / ${scale})`;
  const ratio = slide === "4:3" ? 4 / 3 : 16 / 9;
  const edge = label ? "inset-3 sm:inset-5" : "inset-2";
  const top = label
    ? "inset-x-3 bottom-0 top-3 rounded-t-md sm:inset-x-8 sm:top-6"
    : "inset-x-2 bottom-0 top-2 rounded-t";
  const sheet = (
    <div
      className={`overflow-hidden bg-background shadow-medium ring-1 ring-foreground/20 ${
        slide ? "relative shrink-0 rounded-sm" : `absolute ${top}`
      }`}
      style={
        slide
          ? {
              // As large as fits both ways.
              width: `min(100cqw, calc(100cqh * ${ratio}))`,
              aspectRatio: ratio,
            }
          : undefined
      }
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
  return (
    <div
      {...(label ? { role: "img", "aria-label": label } : {})}
      data-made-page-preview={label ? type : undefined}
      className={`relative overflow-hidden bg-foreground/10 ${label ? "rounded-xl" : ""} ${className}`}
    >
      {slide ? (
        <div
          className={`absolute flex items-center justify-center ${edge}`}
          style={{ containerType: "size" }}
        >
          {sheet}
        </div>
      ) : (
        sheet
      )}
    </div>
  );
}
