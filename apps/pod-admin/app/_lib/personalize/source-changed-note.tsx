"use client";

/**
 * `SourceChangedNote`: on a page made from a document, only when the document
 * moved past the revision the page was made from, "The document changed since
 * this page was made" with a quiet "Regenerate" for the person whose page it is
 * (a NEW version of the page; the earlier one stays in its history), or that
 * its document is one they cannot open. Nothing otherwise: the bar's document
 * switch leads to the document.
 *
 * A page that follows its document says instead how many of its texts changed
 * in the document, and one press brings them in, look kept ("Use the newest
 * words", `documents.useNewestWords`), for whoever the press would accept (the
 * answer says so: `newest.mayPress`), not only the page's owner. Where that
 * cannot be worked out, or
 * for a page that does not follow, the lines above stay as they were.
 *
 * A failed read says so with Try again: never an empty note.
 */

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
  const utils = trpc.useUtils();
  const bring = trpc.documents.useNewestWords.useMutation({
    onSuccess: () => {
      void utils.documents.get.invalidate({ documentId: pageId });
      void utils.documents.getAt.invalidate({ documentId: pageId });
      void utils.documents.pageSource.invalidate({ documentId: pageId });
      void utils.shares.listPageShares.invalidate({ documentId: pageId });
      void utils.shares.pageSending.invalidate({ documentId: pageId });
      addToast({ title: t("newest.done"), color: "default" });
    },
  });

  if (read.isError) {
    return (
      <p
        className="type-meta flex px-3 py-1.5 flex-wrap items-center gap-2 text-foreground/65"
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

  const { source, changed, madeFrom, mine, newest } = info;
  // A page that follows its document: what changed in it, and one press.
  if (source && newest?.state === "ready") {
    const others = newest.added + newest.removed;
    const all = newest.texts + newest.left;
    if (all === 0 && others === 0) return null;
    return (
      <p className="type-meta flex px-3 py-1.5 flex-wrap items-center gap-x-2 gap-y-1 text-foreground/65">
        {all > 0 && <span>{t("newest.line", { n: all })}</span>}
        {newest.left > 0 && <span>{t("newest.left", { n: newest.left })}</span>}
        {others > 0 && <span>{t("newest.others", { n: others })}</span>}
        {newest.texts > 0 && newest.mayPress && (
          <Button
            size="sm"
            variant="light"
            isLoading={bring.isPending}
            onPress={() =>
              leaveBy(() =>
                bring.mutate({ documentId: pageId, baseRevision: newest.page })
              )
            }
          >
            {t(bring.isPending ? "newest.using" : "newest.use")}
          </Button>
        )}
        {bring.isError && (
          <span role="alert" className="text-danger">
            {t(
              bring.error.data?.code === "CONFLICT"
                ? "newest.conflict"
                : "newest.failed"
            )}
          </span>
        )}
      </p>
    );
  }
  // The document is one press away, in the bar (`document-switch.tsx`).
  if (source && !changed) return null;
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
    <p className="type-meta flex px-3 py-1.5 flex-wrap items-center gap-x-2 gap-y-1 text-foreground/65">
      {!source && <span>{t("source.unreadable")}</span>}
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
