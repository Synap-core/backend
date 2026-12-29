"use client";

/**
 * The last save was refused or failed, and the settings moved before anybody
 * read it: said in one line beside them, until the next try.
 */

import { useT } from "../../../lib/i18n/locale-provider";
import { PERSONALIZE_CATALOGS } from "./copy";

export function NotSavedNote() {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <p role="alert" className="type-caption text-foreground/70">
      {t("notSaved")}
    </p>
  );
}
