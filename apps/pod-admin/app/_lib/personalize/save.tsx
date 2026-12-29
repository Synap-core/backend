"use client";

/**
 * Save, and what it says: one for the panel's preview and the full page. It
 * says "Update the page" when the person already has that page, so nobody
 * overwrites one by surprise, and it waits until the pod has said which exist.
 * A save that saved nothing is said here, beside the settings it was for; a
 * page changed by hand is replaced only by the button that says so.
 */

import { Button, Spinner } from "@heroui/react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { ErrorNote } from "../copy-button";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  pageToUpdate,
  saveProblem,
  type MadePage,
  type PanelState,
} from "./personalize-model";
import { templateWord } from "./words";

/** The pages made from the document, as the panel read them. */
export interface MadePagesRead {
  /** Null while read, or when the read failed. */
  pages: readonly MadePage[] | null;
  failed: boolean;
  retry: () => void;
}

export interface SaveProps {
  state: PanelState;
  made: MadePagesRead;
  /** `replaceEdits`: the person said yes to replacing what was changed by hand. */
  onSave: (replaceEdits: boolean) => void;
}

export function SaveButton({
  state,
  made,
  onSave,
  opening = false,
}: SaveProps & {
  /** The page just saved is on its way: once is enough. */
  opening?: boolean;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const replace = saveProblem(state, made.pages ?? []) === "replace";
  const updates = pageToUpdate(state, made.pages ?? []) !== null;
  return (
    <Button
      size="sm"
      color="primary"
      radius="md"
      className="shrink-0"
      isLoading={state.saving !== null || opening}
      isDisabled={
        state.saving !== null || opening || (!made.pages && !made.failed)
      }
      onPress={() => onSave(replace)}
    >
      {replace
        ? t("edited.replace")
        : updates
          ? t("act.update")
          : resolveActionLabel("save", "imperative", locale)}
    </Button>
  );
}

/** The page a save would update is there already: said before it is pressed. */
export function ExistsNote({ state, made }: Pick<SaveProps, "state" | "made">) {
  const t = useT(PERSONALIZE_CATALOGS);
  if (made.failed) {
    return (
      <ResourceRowError
        compact
        message={t("start.failed")}
        onRetry={made.retry}
      />
    );
  }
  return pageToUpdate(state, made.pages ?? []) ? (
    <p className="type-caption text-foreground/70" data-page-exists="">
      {t("choose.exists")}
    </p>
  ) : null;
}

/** What a save is doing, or why it saved nothing; else what it would update. */
export function SaveNote({
  state,
  made,
  title,
}: Pick<SaveProps, "state" | "made"> & { title: string }) {
  const t = useT(PERSONALIZE_CATALOGS);
  if (state.saving) {
    return (
      <p
        role="status"
        className="type-caption flex items-center gap-3 text-foreground/70"
      >
        <Spinner size="sm" aria-hidden />
        {t("making.line", {
          title,
          template: templateWord(t, state.saving.recipe.template),
        })}
      </p>
    );
  }
  const problem = saveProblem(state, made.pages ?? []);
  switch (problem) {
    case "failed":
      return <ErrorNote message={t("failed.line")} />;
    case "gone":
      return <ErrorNote message={t("problem.gone")} />;
    case "notAllowed":
      return <ErrorNote message={t("failed.refused")} />;
    case "replace":
    case "moved":
      return (
        <p
          role="alert"
          className="type-caption text-foreground/70"
          data-save-problem={problem}
        >
          {problem === "moved" ? (
            t("problem.moved")
          ) : (
            <>
              <span className="block font-medium text-foreground">
                {t("edited.title")}
              </span>
              {t("edited.line")}
            </>
          )}
        </p>
      );
    case null:
      return <ExistsNote state={state} made={made} />;
  }
}
