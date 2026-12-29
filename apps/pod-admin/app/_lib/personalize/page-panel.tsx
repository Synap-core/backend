"use client";

/**
 * The Page panel: one document made into a page or slides, a step at a time
 * (founder, 29 Dec 2026):
 *
 *   its pages   what the document already has, first: open, update, another
 *   1 choose    type and template
 *   2 preview   what it will look like, its settings, Enlarge, and SAVE
 *
 * Saving opens the page itself, and the page is where it is shared
 * (`made-page-share.tsx`): there is no Share before a page exists. Sharing the
 * document as it is stays one quiet button away, until a page is chosen.
 *
 * It draws a `PanelState`; `page-door.tsx` holds it. ONE filled button a step,
 * at most 15 controls (counted in `personalize.dom.test.tsx`).
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  ShareSections,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { More, NameTemplate } from "./more-menu";
import { Preview } from "./page-preview";
import {
  currentRecipe,
  type MadePage,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { ExistsNote, SaveButton, SaveNote, type MadePagesRead } from "./save";
import { SettingsFields } from "./settings-fields";
import { TemplateGallery } from "./template-gallery";
import { TypeTabs } from "./type-tabs";
import { useMyTemplates } from "./use-my-templates";
import { WhoCanSee } from "./who-can-see";
import { templateWord, typeWord, usePageLanguage } from "./words";

export interface PagePanelProps {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  onSave: (replaceEdits: boolean) => void;
  onClose: () => void;
  /** Go on in the full page (`page-studio.tsx`). */
  onFull: () => void;
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  spaceName: string | null;
  documentShare: ShareState;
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
  step,
  holdsFocus = false,
  more,
  onClose,
  foot,
  children,
}: {
  title: string;
  /** Which of the two steps of making a page it is. */
  step?: 1 | 2;
  holdsFocus?: boolean;
  more?: ReactNode;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!holdsFocus) heading.current?.focus();
  }, [title, holdsFocus]);
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex items-center gap-1 px-4 pb-2 pt-3">
        <h2
          ref={heading}
          tabIndex={-1}
          className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground outline-none"
        >
          {title}
          {step && (
            <span className="type-meta block font-normal text-foreground/65">
              {t("step", { n: step })}
            </span>
          )}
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
        <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          {foot}
        </div>
      )}
    </div>
  );
}

export function PagePanel(props: PagePanelProps) {
  const { state, made, onClose } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  switch (state.step) {
    case "start":
      if (!made.pages && !made.failed) {
        return (
          <Shell title={t("panel.title")} onClose={onClose}>
            <div
              role="status"
              aria-label={t("preview.loading")}
              className="h-40 w-full shrink-0 animate-pulse rounded-xl bg-foreground/[0.04]"
            />
          </Shell>
        );
      }
      return made.pages?.length ? (
        <ItsPages {...props} pages={made.pages} />
      ) : (
        <Choose {...props} />
      );
    case "choose":
      return <Choose {...props} />;
    case "preview":
      return <PreviewStep {...props} />;
    case "document":
      return <DocumentAsItIs {...props} />;
  }
}

/** The quiet door to sharing the document itself, while no page is chosen. */
function AsItIs({ onMove }: Pick<PagePanelProps, "onMove">) {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <Button
      size="sm"
      variant="light"
      // Its words on the content's edge.
      className="-ms-3"
      onPress={() => onMove({ do: "document" })}
    >
      {t("asItIs")}
    </Button>
  );
}

/** Pages shown before "Show all". */
const PAGES_SHOWN = 3;

function ItsPages({
  pages,
  onMove,
  onClose,
}: PagePanelProps & { pages: readonly MadePage[] }) {
  const t = useT(PERSONALIZE_CATALOGS);
  const lang = usePageLanguage();
  // With the time: two made the same day are told apart.
  const when = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const [all, setAll] = useState(false);
  const shown = all ? pages : pages.slice(0, PAGES_SHOWN);
  const said = (p: MadePage): string | null =>
    p.public === "live"
      ? t("start.public")
      : p.public === "unknown"
        ? t("start.unknown")
        : null;
  return (
    <Shell
      title={t("start.title")}
      onClose={onClose}
      foot={
        <>
          <AsItIs onMove={onMove} />
          <Button
            size="sm"
            color="primary"
            onPress={() => onMove({ do: "choose" })}
          >
            {t("start.another")}
          </Button>
        </>
      }
    >
      <ul
        className="flex flex-col divide-y divide-foreground/[0.06]"
        data-its-pages=""
      >
        {shown.map((p) => (
          <li key={p.pageId} className="flex items-center gap-2 py-2">
            <Link
              href={`/open/document/${p.pageId}`}
              className="min-w-0 flex-1 rounded-lg text-foreground underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="type-caption block truncate">
                {typeWord(t, p.recipe.type)} ·{" "}
                {templateWord(t, p.recipe.template)}
              </span>
              <span className="type-meta block text-foreground/65">
                {[
                  when.format(p.changedAt),
                  p.pdf ? t("start.pdf") : null,
                  p.mine ? null : t("start.others"),
                  said(p),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Link>
            {/* A save renews the person's own pages only. */}
            {p.mine && (
              <Button
                size="sm"
                variant="flat"
                onPress={() =>
                  onMove({
                    do: "update",
                    pageId: p.pageId,
                    recipe: p.recipe,
                  })
                }
              >
                {t("start.update")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!all && pages.length > PAGES_SHOWN && (
        <Button
          size="sm"
          variant="light"
          className="self-start"
          onPress={() => setAll(true)}
        >
          {t("start.all", { n: pages.length })}
        </Button>
      )}
    </Shell>
  );
}

function Choose({
  state,
  made,
  title,
  documentId,
  workspaceId,
  onMove,
  onClose,
}: PagePanelProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  const recipe = currentRecipe(state);
  const mine = useMyTemplates();
  // Only when there is something of the person's own to choose.
  const own =
    mine.failed || mine.list.some((m) => m.recipe.type === recipe.type);
  return (
    <Shell
      title={t("choose.title")}
      step={1}
      onClose={onClose}
      more={
        <>
          {made.pages && made.pages.length > 0 && (
            <Button
              size="sm"
              variant="light"
              onPress={() => onMove({ do: "start" })}
            >
              {t("back")}
            </Button>
          )}
          {own && (
            <More
              state={state}
              mine={mine}
              title={title}
              documentId={documentId}
              onMove={onMove}
            />
          )}
        </>
      }
      foot={
        <>
          <AsItIs onMove={onMove} />
          <Button
            size="sm"
            color="primary"
            onPress={() => onMove({ do: "preview" })}
          >
            {t("choose.next")}
          </Button>
        </>
      }
    >
      <TypeTabs type={state.type} onMove={onMove} />
      <TemplateGallery
        recipe={recipe}
        documentId={documentId}
        workspaceId={workspaceId}
        wide
        onMove={onMove}
      />
      <ExistsNote state={state} made={made} />
    </Shell>
  );
}

function PreviewStep(props: PagePanelProps) {
  const { state, onMove, onClose, title, made, onSave } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  const recipe = currentRecipe(state);
  const mine = useMyTemplates();
  const [naming, setNaming] = useState(false);
  return (
    <Shell
      title={`${typeWord(t, recipe.type)} · ${templateWord(t, recipe.template)}`}
      step={2}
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
            <Button
              size="sm"
              variant="light"
              className="-ms-3"
              onPress={() => onMove({ do: "choose" })}
            >
              {t("back")}
            </Button>
            <SaveButton state={state} made={made} onSave={onSave} />
          </>
        )
      }
    >
      <SaveNote state={state} made={made} title={title} />
      <Preview {...props} recipe={recipe} onEnlarge={props.onFull} />
      {/* What is being saved is not changed under it. */}
      <div inert={state.saving !== null}>
        <SettingsFields recipe={recipe} onMove={onMove} />
      </div>
    </Shell>
  );
}

function DocumentAsItIs({
  documentId,
  documentShare,
  workspaceId,
  spaceName,
  onMove,
  onClose,
}: PagePanelProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  // The sections ask the pod only once they show.
  const latest = useRef(documentShare);
  latest.current = documentShare;
  useEffect(() => openShare(latest.current), []);
  return (
    <Shell
      title={t("asItIs")}
      onClose={onClose}
      foot={
        <Button
          size="sm"
          variant="light"
          onPress={() => onMove({ do: "start" })}
        >
          {t("back")}
        </Button>
      }
    >
      <WhoCanSee
        share={documentShare}
        workspaceId={workspaceId}
        spaceName={spaceName}
      />
      <ShareSections
        link={currentShareLink(`/open/document/${documentId}`)}
        audience="document"
        share={documentShare}
      />
    </Shell>
  );
}
