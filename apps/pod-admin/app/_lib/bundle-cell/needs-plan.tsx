"use client";

/**
 * What a page says where a cell needs a Synap plan (`bundleCellAbsenceKind`
 * `plan`): the one sentence, the page's own `body` (what would be drawn), and
 * the door for an admin, or who can add it for a member. The page keeps its
 * own box and doors around it.
 */
import Link from "next/link";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { settingsHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { BUNDLE_CELL_CATALOGS } from "./copy";

export function NeedsPlan({ body }: { body: string }) {
  const t = useT(BUNDLE_CELL_CATALOGS);
  const isAdmin = useConsoleRole() === "admin";
  return (
    <>
      <p className="text-small font-medium text-foreground">
        {t("plan.title")}
      </p>
      <p className="max-w-prose text-small text-foreground/70">{body}</p>
      {isAdmin ? (
        <Link
          href={settingsHref("renderers")}
          className="text-small text-primary underline-offset-2 hover:underline"
        >
          {t("plan.door")}
        </Link>
      ) : (
        <p className="text-small text-foreground/70">{t("plan.member")}</p>
      )}
    </>
  );
}
