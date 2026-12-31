"use client";

/**
 * The types of a member's records, one tile each; a tile filters the list
 * below, pressed again it clears.
 *
 * A tile's number is the list's own total for that type.
 */
import {
  resolveObjectIdentity,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { TypeGlyph } from "../../components/card-preview";
import type { MemberKind } from "../../entities/_lib/member-entities-model";

export function KindTiles({
  kinds,
  selected,
  onSelect,
}: {
  kinds: readonly MemberKind[];
  /** The kind the list is filtered to, "" for none. */
  selected: string;
  onSelect: (slug: string) => void;
}) {
  const locale = useConsoleLocale();

  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {kinds.map((k) => {
        const pressed = selected === k.slug;
        return (
          <li key={k.slug}>
            <button
              type="button"
              aria-pressed={pressed}
              onClick={() => onSelect(pressed ? "" : k.slug)}
              className={`flex w-full items-center gap-3 rounded-2xl p-3 text-left ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                pressed
                  ? "bg-foreground/[0.09] ring-foreground/40"
                  : "bg-foreground/[0.04] ring-foreground/10 hover:bg-foreground/[0.07]"
              }`}
            >
              <TypeGlyph
                Icon={kindIcon(k.slug)}
                color={resolveObjectIdentity(k.slug).color}
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate type-caption font-medium text-foreground">
                  {resolveObjectNounPlural(k.slug, locale)}
                </span>
                <span className="type-meta tabular-nums text-foreground/65">
                  {k.count}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
