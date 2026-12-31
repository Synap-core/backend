"use client";

/**
 * The spaces one invitation gives: the pod's own list
 * (`workspaces.podInviteSpaces`: the spaces the reader may invite into), each
 * with a tick and "can edit" / "can view". A space open to the pod is read by
 * every member whatever is ticked, so its tick cannot be taken off: only its
 * right is chosen. The others start unticked.
 */

import { Checkbox, Select, SelectItem } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

const RIGHTS = ["editor", "viewer"] as const;
export type SpaceRight = (typeof RIGHTS)[number];

export interface OfferedSpace {
  id: string;
  name: string;
  description: string | null;
  openToPod: boolean;
}

/** What the reader changed: the ticked closed spaces, and the rights chosen. */
export interface SpaceChoice {
  ticked: ReadonlySet<string>;
  rights: ReadonlyMap<string, SpaceRight>;
}

export function isGiven(space: OfferedSpace, choice: SpaceChoice): boolean {
  return space.openToPod || choice.ticked.has(space.id);
}

/** What the invitation carries: each given space with its right. */
export function chosenSeats(
  spaces: readonly OfferedSpace[],
  choice: SpaceChoice
): Array<{ id: string; role: SpaceRight }> {
  return spaces
    .filter((space) => isGiven(space, choice))
    .map(({ id }) => ({ id, role: choice.rights.get(id) ?? "editor" }));
}

export function InviteSpaces({
  spaces,
  choice,
  onChange,
  isDisabled,
}: {
  spaces: readonly OfferedSpace[];
  choice: SpaceChoice;
  onChange: (next: SpaceChoice) => void;
  isDisabled: boolean;
}) {
  const t = useT(CATALOGS);
  const closed = spaces.filter((space) => !isGiven(space, choice));

  const tick = (id: string, on: boolean) => {
    const ticked = new Set(choice.ticked);
    if (on) ticked.add(id);
    else ticked.delete(id);
    onChange({ ...choice, ticked });
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        role="group"
        aria-label={t("add.spaces")}
        className="flex flex-col divide-y divide-foreground/[0.06]"
      >
        <span aria-hidden className="type-meta font-medium text-foreground/70">
          {t("add.spaces")}
        </span>
        {spaces.map((space) => {
          const given = isGiven(space, choice);
          const about = [
            space.description,
            space.openToPod ? t("add.spaces.open") : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div key={space.id} className="flex min-h-14 items-center gap-2">
              <Checkbox
                size="md"
                isSelected={given}
                isReadOnly={space.openToPod}
                isDisabled={isDisabled}
                onValueChange={(on) => {
                  if (!space.openToPod) tick(space.id, on);
                }}
                classNames={{
                  base: "m-0 min-w-0 max-w-full flex-1 px-0",
                  label: "flex min-w-0 flex-col",
                }}
              >
                <span
                  className={`type-body break-words ${given ? "text-foreground" : "text-foreground/65"}`}
                >
                  {space.name}
                </span>
                {about ? (
                  <span className="line-clamp-2 type-meta text-foreground/65">
                    {about}
                  </span>
                ) : null}
              </Checkbox>
              {given ? (
                <Select
                  size="sm"
                  radius="md"
                  className="w-36 shrink-0"
                  aria-label={t("add.right", { space: space.name })}
                  selectedKeys={[choice.rights.get(space.id) ?? "editor"]}
                  disallowEmptySelection
                  isDisabled={isDisabled}
                  onSelectionChange={(keys) => {
                    const next = [...keys][0] as SpaceRight | undefined;
                    if (next)
                      onChange({
                        ...choice,
                        rights: new Map(choice.rights).set(space.id, next),
                      });
                  }}
                >
                  {RIGHTS.map((right) => (
                    <SelectItem key={right}>
                      {t(`add.right.${right}`)}
                    </SelectItem>
                  ))}
                </Select>
              ) : null}
            </div>
          );
        })}
      </div>
      <p aria-live="polite" className="type-meta text-foreground/80">
        {closed.length === spaces.length
          ? t("add.spaces.pick")
          : closed.length === 0
            ? t("add.spaces.all")
            : t("add.spaces.closed", {
                n: closed.length,
                names: closed.map((space) => space.name).join(", "),
              })}
      </p>
    </div>
  );
}
