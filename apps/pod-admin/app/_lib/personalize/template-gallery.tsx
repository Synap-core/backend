"use client";

/**
 * The templates of a type as small pictures, one chosen: a radio group, one
 * tab stop, the arrows move the choice (`radioKeyTarget`, the console's one
 * rule). The person's own templates are in the panel's ⋯, one list whatever
 * their number. A picture is the person's own document in that template.
 */

import { useMemo, useRef, type KeyboardEvent } from "react";
import { radioKeyTarget } from "../../(admin)/components/segmented-choice";
import {
  MadePagePreview,
  defaultRecipe,
  templatesOf,
  type PageRecipe,
  type PageTemplate,
  type PageType,
} from "../object/content/made-page";
import { useT } from "../../../lib/i18n/locale-provider";
import { PERSONALIZE_CATALOGS } from "./copy";
import type { PanelMove } from "./personalize-model";
import { useSource } from "./use-source";
import { templateWord } from "./words";

/** Enough of the text to fill a card. */
const MINIATURE_TEXT = 2000;

/**
 * The person's own document in this template, small. In the template's own
 * settings, not those on screen: the cards stay still while settings change.
 */
function Miniature({
  source: { text, facts, lang },
  documentId,
  workspaceId,
  type,
  template,
}: {
  source: ReturnType<typeof useSource>;
  documentId: string;
  workspaceId: string | null;
  type: PageType;
  template: PageTemplate;
}) {
  const recipe = useMemo(
    () => ({ ...defaultRecipe(type), template }),
    [type, template]
  );
  const shape = type === "slides" ? "aspect-[8/9]" : "aspect-[4/5]";
  if (!text.data || !facts.data) {
    // Not read: the template can still be chosen by its name.
    return (
      <span
        className={`block w-full bg-foreground/[0.04] ${shape} ${text.isError || facts.isError ? "" : "animate-pulse"}`}
      />
    );
  }
  return (
    <MadePagePreview
      card
      documentId={documentId}
      workspaceId={workspaceId}
      title={text.data.document.title}
      markdown={text.data.content.slice(0, MINIATURE_TEXT)}
      variables={facts.data}
      recipe={recipe}
      lang={lang}
      className={shape}
    />
  );
}

export function TemplateGallery({
  recipe,
  documentId,
  workspaceId,
  onMove,
}: {
  recipe: PageRecipe;
  documentId: string;
  workspaceId: string | null;
  onMove: (move: PanelMove) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const source = useSource(documentId);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const { type } = recipe;
  const options = templatesOf(type);
  const pick = (template: PageTemplate) => onMove({ do: "template", template });
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = radioKeyTarget(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    pick(options[next]!);
    buttons.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={t("template.label")}
      className={`grid gap-3 ${options.length > 4 ? "grid-cols-3" : "grid-cols-4"}`}
    >
      {options.map((template, i) => {
        const chosen = recipe.template === template;
        const label = templateWord(t, template);
        return (
          <div key={template} className="group relative min-w-0 pb-6">
            <div
              aria-hidden
              className={`overflow-hidden rounded-lg ${chosen ? "ring-2 ring-primary ring-offset-2 ring-offset-content1" : "ring-1 ring-foreground/15 group-hover:ring-foreground/40"}`}
            >
              <Miniature
                source={source}
                documentId={documentId}
                workspaceId={workspaceId}
                type={type}
                template={template}
              />
            </div>
            {/* Over the picture, not around it: a frame is no button's child. */}
            <button
              ref={(el) => {
                buttons.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={chosen}
              tabIndex={chosen ? 0 : -1}
              title={label}
              onClick={() => pick(template)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className="absolute inset-0 flex min-w-0 items-end justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
            >
              <span
                className={`type-meta truncate ${chosen ? "font-medium text-foreground" : "text-foreground/65"}`}
              >
                {label}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
