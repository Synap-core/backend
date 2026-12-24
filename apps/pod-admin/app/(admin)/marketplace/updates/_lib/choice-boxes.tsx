"use client";

/**
 * What an update asks about, one box each: ticked, it is taken; left unticked,
 * it is a no the pod remembers. What somebody already said no to asks nothing:
 * it waits below, folded, and can still be ticked. The owner's page and a pod
 * admin's half draw these same boxes.
 */

import type { ReactNode } from "react";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

interface BoxesProps {
  /** Said under a box whose yes changes other spaces too. */
  reaches: string;
  ticked: ReadonlySet<string>;
  onTick: (id: string, on: boolean) => void;
}

export function ChoiceBoxes({
  title,
  foldTitle,
  choices,
  disabled,
  more,
  onUnfold,
  ...boxes
}: BoxesProps & {
  title: string;
  /** The fold's name, with how many lines it holds. */
  foldTitle: (n: number) => string;
  choices: readonly PackageUpdateItemChoice[] | undefined;
  disabled: boolean;
  /** After the open boxes, before the fold. */
  more?: ReactNode;
  /** The fold was opened: its lines were on the page. */
  onUnfold?: (ids: string[]) => void;
}) {
  const asked = choices?.filter((c) => !c.saidNo) ?? [];
  const refused = choices?.filter((c) => c.saidNo) ?? [];
  if (asked.length + refused.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {asked.length > 0 && (
        <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
          <legend className="pb-1 type-meta text-foreground/75">{title}</legend>
          <Boxes choices={asked} {...boxes} />
        </fieldset>
      )}
      {more}
      {refused.length > 0 && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open) onUnfold?.(refused.map((c) => c.id));
          }}
        >
          <summary className="w-fit cursor-pointer rounded-sm type-meta text-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {foldTitle(refused.length)}
          </summary>
          <fieldset
            aria-label={foldTitle(refused.length)}
            className="flex flex-col gap-1.5 pt-2"
            disabled={disabled}
          >
            <Boxes choices={refused} {...boxes} />
          </fieldset>
        </details>
      )}
    </div>
  );
}

function Boxes({
  choices,
  reaches,
  ticked,
  onTick,
}: BoxesProps & { choices: readonly PackageUpdateItemChoice[] }) {
  return choices.map((choice) => (
    <label
      key={choice.id}
      className="flex w-fit items-start gap-2 type-caption text-foreground"
    >
      <input
        type="checkbox"
        className="mt-1"
        checked={ticked.has(choice.id)}
        onChange={(e) => onTick(choice.id, e.target.checked)}
      />
      <span className="flex flex-col">
        {choice.label}
        {choice.note && (
          <span className="type-meta text-foreground/65">{choice.note}</span>
        )}
        {choice.reachesOthers && (
          <span className="type-meta text-foreground/65">{reaches}</span>
        )}
      </span>
    </label>
  ));
}
