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

import { useEffect, useMemo, useRef, type RefObject } from "react";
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
  isPageType,
  pageDate,
  parseRecipe,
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

/** A preview's links lead nowhere, small or large. */
const NO_LINKS = "<style>a{pointer-events:none}</style>";

/**
 * A click in the large preview gives its frame the focus, and a frame keeps
 * every key: Esc would no longer leave the full page. So a click's focus comes
 * back to the box around it. Tab still goes in, to scroll with the keyboard.
 */
function useClickKeepsFocusOut(
  box: RefObject<HTMLElement | null>,
  on: boolean
) {
  useEffect(() => {
    if (!on) return;
    let tabbed = false;
    const onKey = (e: KeyboardEvent) => {
      tabbed = e.key === "Tab";
    };
    const onPointer = () => {
      tabbed = false;
    };
    const onBlur = () => {
      const at = document.activeElement;
      if (tabbed || at?.tagName !== "IFRAME" || !box.current?.contains(at))
        return;
      // After the browser is done moving it.
      setTimeout(() => box.current?.focus({ preventScroll: true }), 0);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointermove", onPointer, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [box, on]);
}

export function MadePagePreview({
  documentId,
  workspaceId,
  title,
  markdown,
  variables,
  recipe,
  lang,
  label,
  large = false,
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
  /** The full page's: its real size, filling its box and scrolling in it. */
  large?: boolean;
}) {
  const html = useMemo(
    () => renderPage({ title, markdown, recipe, variables, lang }),
    [title, markdown, recipe, variables, lang]
  );
  const box = useRef<HTMLDivElement>(null);
  useClickKeepsFocusOut(box, large);
  const frame = (
    <FillRegionContext.Provider value>
      <HtmlFrame
        // Another page is another frame: a frame handed new HTML may add an
        // entry to the browser's history, and Back would step through settings.
        key={html}
        html={large ? html.replace("</head>", `${NO_LINKS}</head>`) : html}
        workspaceId={workspaceId}
        title={label}
        anchor={{ kind: "document", id: documentId }}
        fill
      />
    </FillRegionContext.Provider>
  );
  if (large) {
    return (
      <div
        ref={box}
        tabIndex={-1}
        data-made-page-preview={recipe.type}
        className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-xl outline-none ring-1 ring-inset ring-foreground/10"
      >
        {frame}
      </div>
    );
  }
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
        {frame}
      </div>
    </div>
  );
}
