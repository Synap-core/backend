"use client";

/**
 * The templates of a type as small pictures, one chosen: a radio group, one
 * tab stop, the arrows move the choice (`radioKeyTarget`, the console's one
 * rule). The person's own templates are in the panel's ⋯, one list whatever
 * their number. A picture is the person's own document in that template.
 */

import { useId, useMemo, useRef, type KeyboardEvent } from "react";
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
  shape,
}: {
  source: ReturnType<typeof useSource>;
  documentId: string;
  workspaceId: string | null;
  type: PageType;
  template: PageTemplate;
  /** The card's proportions, as a class. */
  shape: string;
}) {
  const recipe = useMemo(
    () => ({ ...defaultRecipe(type), template }),
    [type, template]
  );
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
  wide = false,
  onMove,
}: {
  recipe: PageRecipe;
  documentId: string;
  workspaceId: string | null;
  /** In the panel, which is wide from `sm` up: larger, flatter cards. */
  wide?: boolean;
  onMove: (move: PanelMove) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const source = useSource(documentId);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const { type } = recipe;
  const forId = useId();
  // Never so large that a page falls under the width its columns need.
  const scale =
    type === "slides"
      ? "[--card-scale:0.2]"
      : wide
        ? "[--card-scale:0.23] sm:[--card-scale:0.34]"
        : "[--card-scale:0.23]";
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
      className="grid grid-cols-2 gap-x-3 gap-y-4"
    >
      {options.map((template, i) => {
        const chosen = recipe.template === template;
        const label = templateWord(t, template);
        return (
          <div key={template} className="group relative min-w-0">
            <div
              aria-hidden
              className={`overflow-hidden rounded-lg ${scale} ${chosen ? "ring-2 ring-primary ring-offset-2 ring-offset-content1" : "ring-1 ring-foreground/15 group-hover:ring-foreground/40"}`}
            >
              <Miniature
                source={source}
                documentId={documentId}
                workspaceId={workspaceId}
                type={type}
                template={template}
                shape={
                  wide
                    ? "aspect-[4/3] w-full sm:aspect-[2/1]"
                    : "aspect-[4/3] w-full"
                }
              />
            </div>
            {/* The button is its name; its pressable area is the whole card,
                laid over the picture: a frame is no button's child. */}
            <button
              ref={(el) => {
                buttons.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-describedby={`${forId}${template}`}
              tabIndex={chosen ? 0 : -1}
              title={label}
              onClick={() => pick(template)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`type-meta mt-2 block w-full truncate text-left font-medium outline-none before:absolute before:inset-0 before:rounded-lg before:content-[''] focus-visible:before:outline focus-visible:before:outline-2 focus-visible:before:outline-offset-4 focus-visible:before:outline-focus ${chosen ? "text-foreground" : "text-foreground/80"}`}
            >
              {label}
            </button>
            <p
              id={`${forId}${template}`}
              className="type-meta text-foreground/65"
            >
              {t(`template.${template}.for`)}
            </p>
          </div>
        );
      })}
    </div>
  );
}
