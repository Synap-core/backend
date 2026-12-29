"use client";

/**
 * The Page panel: one document made into a page, slides or a PDF, then
 * shared, in ONE floating panel (validated mockup, pod document ebf927c3).
 * It draws a `PanelState`; `page-door.tsx` holds it.
 *
 * ONE state at a time, ONE filled button each, at most 15 controls (counted
 * in `personalize.dom.test.tsx`). Saving a template and asking the AI wait in
 * ⋯: they are not the next move.
 *
 * "Open as full page" is in ⋯: the same state and the same bricks, in a wider
 * host (`page-studio.tsx`).
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Spinner } from "@heroui/react";
import { X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ErrorNote } from "../copy-button";
import type { PageRecipe } from "../object/content/made-page";
import type { ShareState } from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { More, NameTemplate } from "./more-menu";
import { NotSavedNote } from "./not-saved-note";
import { PdfFile, Preview } from "./page-preview";
import {
  currentRecipe,
  isAsShown,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SettingsFields } from "./settings-fields";
import { ShareStep, type MadePagesRead } from "./share-step";
import { SourceChangedNote } from "./source-changed-note";
import { TemplateGallery } from "./template-gallery";
import { TypeTabs } from "./type-tabs";
import { useMyTemplates } from "./use-my-templates";
import { templateWord } from "./words";

export interface PagePanelProps {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  /** Make it (or its new version), then show it or go on to Share. */
  onMake: (then: "made" | "share", replaceEdits?: boolean) => void;
  onClose: () => void;
  /** Go on in the full page (`page-studio.tsx`). */
  onFull: () => void;
  /** The last make was refused: this person may not write in the space. */
  refused: boolean;
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  spaceName: string | null;
  documentShare: ShareState;
  /** The page the recipe on screen makes or renews, when there is one. */
  page: { pageId: string; recipe: PageRecipe } | null;
  pageShare: ShareState;
  made: MadePagesRead;
}

/**
 * The panel's frame: a title and Close, a body that scrolls, one foot. A step
 * replaces the button that led to it, so each new title takes the focus: it is
 * read out, and Esc and Tab go on from the panel. `holdsFocus`: something in
 * the step took the focus itself; the title takes it back after.
 */
function Shell({
  title,
  holdsFocus = false,
  more,
  onClose,
  foot,
  children,
}: {
  title: string;
  holdsFocus?: boolean;
  more?: ReactNode;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const locale = useConsoleLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!holdsFocus) heading.current?.focus();
  }, [title, holdsFocus]);
  return (
    <div className="flex max-h-[calc(100dvh-5rem)] w-full flex-col">
      <div className="flex items-center gap-1 px-4 pb-2 pt-3">
        <h2
          ref={heading}
          tabIndex={-1}
          className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground outline-none"
        >
          {title}
        </h2>
        {more}
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={resolveActionLabel("close", "imperative", locale)}
          onPress={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        {children}
      </div>
      {foot && (
        <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-4 py-3">
          {foot}
        </div>
      )}
    </div>
  );
}

export function PagePanel(props: PagePanelProps) {
  const { state, onMove, onMake, onClose, title, page } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const recipe = currentRecipe(state);
  switch (state.step) {
    case "personalize":
      return <Personalize {...props} />;
    case "making":
      return (
        <Shell title={t("making.title")} onClose={onClose}>
          <p
            role="status"
            className="type-caption flex items-center gap-3 text-foreground/70"
          >
            <Spinner size="sm" aria-hidden />
            {t("making.line", {
              title,
              template: templateWord(t, recipe.template),
            })}
          </p>
        </Shell>
      );
    case "failed":
      return (
        <Shell
          title={t("failed.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("failed.back")}
              </Button>
              <Button
                size="sm"
                color="primary"
                onPress={() => onMake(state.then)}
              >
                {resolveActionLabel("retry", "imperative", locale)}
              </Button>
            </>
          }
        >
          <ErrorNote
            message={t(props.refused ? "failed.refused" : "failed.line")}
          />
        </Shell>
      );
    case "edited":
      return (
        <Shell
          title={t("edited.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("failed.back")}
              </Button>
              <Button
                size="sm"
                color="primary"
                onPress={() => onMake(state.then, true)}
              >
                {t("edited.replace")}
              </Button>
            </>
          }
        >
          <p role="alert" className="type-caption text-foreground/70">
            {t("edited.line")}
          </p>
        </Shell>
      );
    case "made":
      return (
        <Shell
          title={t("made.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("made.edit")}
              </Button>
              <Button
                size="sm"
                color="primary"
                onPress={() => onMove({ do: "share" })}
              >
                {t("act.share")}
              </Button>
            </>
          }
        >
          <Preview {...props} recipe={recipe} />
          {recipe.type === "pdf" && (
            <PdfFile documentId={props.documentId} made />
          )}
          {page && (
            <>
              <SourceChangedNote pageId={page.pageId} />
              <Button
                as={Link}
                href={`/open/document/${page.pageId}`}
                size="sm"
                variant="flat"
                className="self-start"
              >
                {resolveActionLabel("open", "imperative", locale)}
              </Button>
            </>
          )}
        </Shell>
      );
    case "share":
      return (
        <Shell
          title={t("share.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("share.back")}
              </Button>
              {state.sharing === "page" &&
                (page ? (
                  // Beside the sections' own filled act: quiet.
                  !isAsShown(page, state) && (
                    <Button
                      size="sm"
                      variant="flat"
                      onPress={() => onMake("share")}
                    >
                      {t("share.makeAgain")}
                    </Button>
                  )
                ) : (
                  <Button
                    size="sm"
                    color="primary"
                    onPress={() => onMake("share")}
                  >
                    {t("share.make")}
                  </Button>
                ))}
            </>
          }
        >
          <ShareStep {...props} />
        </Shell>
      );
  }
}

function Personalize(props: PagePanelProps) {
  const { state, onMove, onMake, onClose, title } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  const recipe = currentRecipe(state);
  const mine = useMyTemplates();
  const [naming, setNaming] = useState(false);
  return (
    <Shell
      title={t("panel.title")}
      holdsFocus={naming}
      onClose={onClose}
      more={
        // Naming a template is its own small step: the menu waits.
        !naming && (
          <More
            state={state}
            mine={mine}
            title={title}
            documentId={props.documentId}
            onSave={() => setNaming(true)}
            onMove={onMove}
            onFull={props.onFull}
          />
        )
      }
      foot={
        naming ? (
          <NameTemplate
            mine={mine}
            recipe={recipe}
            onDone={() => setNaming(false)}
          />
        ) : (
          <>
            <Button size="sm" variant="light" onPress={() => onMake("made")}>
              {t("act.justSave")}
            </Button>
            <Button
              size="sm"
              color="primary"
              onPress={() => onMove({ do: "share" })}
            >
              {t("act.share")}
            </Button>
          </>
        )
      }
    >
      {state.notSaved && <NotSavedNote />}
      <TypeTabs type={state.type} onMove={onMove} />
      <TemplateGallery recipe={recipe} onMove={onMove} />
      <SettingsFields recipe={recipe} onMove={onMove} />
      <Preview {...props} recipe={recipe} />
      {recipe.type === "pdf" && <PdfFile documentId={props.documentId} />}
    </Shell>
  );
}
