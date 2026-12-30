"use client";

/**
 * `SourceChangedNote` — on a page made from a document: "Made from <document>"
 * (a door to it), and, only when the document moved past the revision the page
 * was made from, "The document changed since this page was made" with a quiet
 * "Regenerate" for the person whose page it is (a NEW version of the page; the
 * earlier one stays in its history). Nothing at all for a page that was not made from a document.
 *
 * A failed read says so with Try again: never an empty note.
 */

import Link from "next/link";
import { Button, addToast } from "@heroui/react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { leaveBy } from "../object/content/leave-holds";
import { PERSONALIZE_CATALOGS } from "./copy";
import { useMakePage } from "./use-make-page";

export function SourceChangedNote({ pageId }: { pageId: string }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const read = trpc.documents.pageSource.useQuery(
    { documentId: pageId },
    { retry: false }
  );
  const make = useMakePage();

  if (read.isError) {
    return (
      <p
        className="type-meta flex flex-wrap items-center gap-2 text-foreground/65"
        role="alert"
      >
        {t("source.readFailed")}
        <Button size="sm" variant="light" onPress={() => void read.refetch()}>
          {resolveActionLabel("retry", "imperative", locale)}
        </Button>
      </p>
    );
  }
  // Reading, or a page that was not made from a document: nothing to say.
  const info = read.data;
  if (!info || !info.madeFrom) return null;

  const { source, changed, madeFrom, mine } = info;
  // The page was changed by hand since: replacing that is the person's to say.
  const edited = make.error?.data?.code === "CONFLICT";
  const regenerate = (replaceEdits: boolean) =>
    make.mutate(
      {
        documentId: madeFrom.documentId,
        ...madeFrom.recipe,
        lang: madeFrom.lang,
        replaceEdits,
        // This very page, whatever type and template it had.
        pageId,
      },
      {
        onSuccess: () =>
          addToast({ title: t("source.regenerated"), color: "default" }),
      }
    );
  return (
    <p className="type-meta flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground/65">
      {source ? (
        <span>
          {t("source.madeFrom")}{" "}
          <Link
            href={`/open/document/${source.id}`}
            className="text-foreground underline-offset-2 hover:underline"
          >
            {source.title}
          </Link>
        </span>
      ) : (
        <span>{t("source.unreadable")}</span>
      )}
      {changed && source && (
        <>
          <span role={edited ? "alert" : undefined}>
            {t(edited ? "edited.line" : "source.changed")}
          </span>
          {mine && (
            <Button
              size="sm"
              variant="light"
              isLoading={make.isPending}
              onPress={() => leaveBy(() => regenerate(edited))}
            >
              {t(
                make.isPending
                  ? "source.regenerating"
                  : edited
                    ? "edited.replace"
                    : "source.regenerate"
              )}
            </Button>
          )}
          {make.isError && !edited && (
            <span role="alert" className="text-danger">
              {t("failed.line")}
            </span>
          )}
        </>
      )}
    </p>
  );
}
