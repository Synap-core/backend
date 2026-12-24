"use client";

/**
 * What an update asks about, one box each: ticked, it is taken; left unticked,
 * it is a no the pod remembers. The owner's page and a pod admin's half draw
 * these same boxes.
 */

import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

export function ChoiceBoxes({
  title,
  reaches,
  choices,
  ticked,
  disabled,
  onTick,
}: {
  title: string;
  /** Said under a box whose yes changes other spaces too; absent = not said. */
  reaches?: string;
  choices: readonly PackageUpdateItemChoice[] | undefined;
  ticked: ReadonlySet<string>;
  disabled: boolean;
  onTick: (id: string, on: boolean) => void;
}) {
  if (!choices?.length) return null;
  return (
    <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
      <legend className="pb-1 type-meta text-foreground/75">{title}</legend>
      {choices.map((choice) => (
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
              <span className="type-meta text-foreground/65">
                {choice.note}
              </span>
            )}
            {reaches && choice.reachesOthers && (
              <span className="type-meta text-foreground/65">{reaches}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
