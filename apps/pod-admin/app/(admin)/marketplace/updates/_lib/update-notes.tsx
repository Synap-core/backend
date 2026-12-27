"use client";

/**
 * What an update brings, in the catalog's own words (`plan.notes`: a renderer
 * bundle's release notes, the newest version's notes the installed one lacks),
 * shown as written. Nothing when there are none (OMIT).
 */

import { useT } from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function UpdateNotes({
  notes,
}: {
  notes: readonly string[] | undefined;
}) {
  const t = useT(CATALOGS);
  if (!notes || notes.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="type-row-title font-medium tracking-tight text-foreground">
        {t("review.notes")}
      </h2>
      <ul className="flex list-disc flex-col gap-1 pl-5 type-caption leading-relaxed text-foreground/80">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </section>
  );
}
