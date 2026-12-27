"use client";

/**
 * The templates of a type as small pictures, one chosen: a radio group, one
 * tab stop, the arrows move the choice (`radioKeyTarget`, the console's one
 * rule). The person's own templates follow the built-in ones, under their
 * names. A picture is a sketch of the layout, never of the document: the
 * preview below shows that.
 */

import { useRef, type KeyboardEvent } from "react";
import { radioKeyTarget } from "../../(admin)/components/segmented-choice";
import {
  templatesOf,
  type PageRecipe,
  type PageTemplate,
  type PageType,
} from "../object/content/made-page";
import { useT } from "../../../lib/i18n/locale-provider";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  myTemplateShown,
  type MyTemplate,
  type PanelMove,
} from "./personalize-model";
import { templateWord } from "./words";

/** The sketch: a title bar, then lines of these widths, in one or two columns. */
const SKETCH: Record<PageTemplate, { lines: readonly string[]; two?: true }> = {
  blank: { lines: [] },
  report: { lines: ["w-4/5", "w-3/5", "w-full", "w-2/3"] },
  update: { lines: ["w-1/3", "w-full", "w-1/3", "w-full"] },
  onepager: { lines: ["w-full", "w-full", "w-full", "w-full"], two: true },
  pitch: { lines: ["w-1/2"] },
  status: { lines: ["w-full", "w-4/5"] },
  recap: { lines: ["w-3/5", "w-3/5", "w-3/5"] },
  memo: { lines: ["w-1/4", "w-1/4", "w-full", "w-full"] },
  brief: { lines: ["w-full", "w-4/5", "w-full", "w-4/5"], two: true },
};

function Sketch({
  type,
  template,
}: {
  type: PageType;
  template: PageTemplate;
}) {
  const { lines, two } = SKETCH[template];
  return (
    <span
      aria-hidden
      className={`flex w-full flex-col gap-1 overflow-hidden rounded-lg bg-foreground/[0.04] p-1.5 ${type === "slides" ? "aspect-video justify-center" : "aspect-[4/3]"}`}
    >
      {template !== "blank" && (
        <span className="h-2 w-full shrink-0 rounded-sm bg-primary/40" />
      )}
      <span className={two ? "grid grid-cols-2 gap-1" : "flex flex-col gap-1"}>
        {lines.map((width, i) => (
          <span
            key={i}
            className={`h-1 rounded-sm bg-foreground/15 ${width}`}
          />
        ))}
      </span>
    </span>
  );
}

export function TemplateGallery({
  recipe,
  mine,
  onMove,
}: {
  recipe: PageRecipe;
  mine: readonly MyTemplate[];
  onMove: (move: PanelMove) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const { type } = recipe;
  const own = mine.filter((m) => m.recipe.type === type);
  const shown = myTemplateShown(own, recipe);
  const options: {
    key: string;
    label: string;
    template: PageTemplate;
    chosen: boolean;
    move: PanelMove;
  }[] = [
    ...templatesOf(type).map((template) => ({
      key: template,
      label: templateWord(t, template),
      template,
      chosen: !shown && recipe.template === template,
      move: { do: "template", template } as const,
    })),
    ...own.map((m) => ({
      key: m.id,
      label: m.name,
      template: m.recipe.template,
      chosen: shown?.id === m.id,
      move: { do: "recipe", recipe: m.recipe } as const,
    })),
  ];
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = radioKeyTarget(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    onMove(options[next]!.move);
    buttons.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={t("template.label")}
      className="grid grid-cols-4 gap-2"
    >
      {options.map((o, i) => (
        <button
          key={o.key}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.chosen}
          tabIndex={o.chosen ? 0 : -1}
          title={o.label}
          onClick={() => onMove(o.move)}
          onKeyDown={(e) => onKeyDown(e, i)}
          className={`flex min-w-0 flex-col gap-1 rounded-xl p-1.5 text-left ring-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${o.chosen ? "bg-primary/10 ring-2 ring-primary" : "ring-1 ring-foreground/10 hover:bg-foreground/[0.04]"}`}
        >
          <Sketch type={type} template={o.template} />
          <span className="type-meta w-full truncate text-foreground">
            {o.label}
          </span>
        </button>
      ))}
    </div>
  );
}
