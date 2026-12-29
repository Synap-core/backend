"use client";

/**
 * The full page: the panel's settings beside a large preview. A second host of
 * the SAME `PanelState` (`page-door.tsx` holds it), drawn with the panel's own
 * parts, so what is chosen in one is chosen in the other and nothing is made
 * by opening it.
 *
 * It is the panel's preview step, enlarged: Save is the same button and opens
 * the page. Back and Esc lead to the panel, on its preview.
 *
 * At most 15 controls, ONE filled (counted in `personalize.dom.test.tsx`).
 * The list of slides or sections beside the preview is navigation, one door a
 * row. On a narrow window there is no list, the preview comes first and the
 * settings open under it, behind one button.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Button, Modal, ModalContent } from "@heroui/react";
import { ArrowLeft } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { LG_UP, useMediaQuery } from "../../../lib/use-media-query";
import { PERSONALIZE_CATALOGS } from "./copy";
import { More, NameTemplate } from "./more-menu";

import { DocumentFacts, Preview } from "./page-preview";
import {
  currentRecipe,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SaveButton, SaveNote, type MadePagesRead } from "./save";
import { SettingsFields } from "./settings-fields";
import { TemplateGallery } from "./template-gallery";
import { TypeTabs } from "./type-tabs";
import { useMyTemplates } from "./use-my-templates";

export interface PageStudioProps {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  /** Back to the document, where the panel is open. */
  onClose: () => void;
  onSave: (replaceEdits: boolean) => void;
  /** The page just saved is opening in this one's place. */
  opening: boolean;
  made: MadePagesRead;
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
}

export function PageStudio({
  isOpen,
  ...props
}: PageStudioProps & { isOpen: boolean }) {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <Modal
      isOpen={isOpen}
      onClose={props.onClose}
      size="full"
      // Esc leaves; a press outside is on a toast or a menu, never a wish to.
      isDismissable={false}
      hideCloseButton
      classNames={{ base: "bg-background" }}
    >
      <ModalContent aria-label={t("panel.title")}>
        {isOpen && <Studio {...props} />}
      </ModalContent>
    </Modal>
  );
}

function Studio({
  state,
  onMove,
  onClose,
  onSave,
  opening,
  made,
  documentId,
  title,
  workspaceId,
}: PageStudioProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  const recipe = currentRecipe(state);
  // Not only hidden on a narrow one: each card runs a frame.
  const wide = useMediaQuery(LG_UP);
  const mine = useMyTemplates();
  const [naming, setNaming] = useState(false);
  // A narrow window only: a wide one always shows them.
  const [setting, setSetting] = useState(false);
  const settingsId = useId();
  // The name's field goes with the naming: the title takes the focus back, so
  // Esc and Tab go on from the page.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!naming) heading.current?.focus();
  }, [naming]);
  const leave = () => (naming ? setNaming(false) : onClose());
  return (
    <div
      className="flex h-dvh min-h-0 w-full flex-col"
      // While a template is named, Esc ends that; the page stays.
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !naming) return;
        e.stopPropagation();
        setNaming(false);
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-foreground/[0.06] px-3 py-2 sm:px-4">
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="shrink-0 max-sm:min-w-0 max-sm:px-2"
          startContent={<ArrowLeft className="h-4 w-4" aria-hidden />}
          onPress={onClose}
        >
          <span className="max-sm:sr-only">{t("full.back")}</span>
        </Button>
        <h1
          ref={heading}
          tabIndex={-1}
          title={title}
          className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground outline-none"
        >
          {title}
        </h1>
        <div className="flex items-center justify-between gap-2 max-sm:order-last max-sm:w-full">
          {/* What is being saved is not changed under it. */}
          <div inert={state.saving !== null}>
            <TypeTabs type={state.type} onMove={onMove} />
          </div>
          {!naming && (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              className="shrink-0 lg:hidden"
              aria-expanded={setting}
              aria-controls={settingsId}
              onPress={() => setSetting(!setting)}
            >
              {t("full.settings")}
            </Button>
          )}
        </div>
        {/* Naming a template is its own small step: the rest waits. */}
        {!naming && (
          <>
            <More
              state={state}
              mine={mine}
              title={title}
              documentId={documentId}
              onSave={() => setNaming(true)}
              onMove={onMove}
            />
            <SaveButton
              state={state}
              made={made}
              onSave={onSave}
              opening={opening}
            />
          </>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section
          aria-label={t("full.preview")}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <div className="px-4 pt-4 empty:hidden max-sm:px-2">
            <SaveNote state={state} made={made} title={title} />
          </div>
          <Preview
            documentId={documentId}
            workspaceId={workspaceId}
            recipe={recipe}
            large={{ onEscape: leave }}
          />
        </section>
        <section
          id={settingsId}
          aria-label={t("full.settings")}
          className={`flex shrink-0 flex-col gap-4 overflow-y-auto border-foreground/[0.06] p-4 max-lg:max-h-[50dvh] max-lg:border-t lg:w-96 lg:border-l ${setting || naming ? "" : "max-lg:hidden"}`}
        >
          {naming && (
            <NameTemplate
              mine={mine}
              recipe={recipe}
              onDone={() => setNaming(false)}
            />
          )}
          <div className="flex flex-col gap-4" inert={state.saving !== null}>
            {/* A phone chose it one step before; naming one is its own step. */}
            {!naming && wide && (
              <TemplateGallery
                recipe={recipe}
                documentId={documentId}
                workspaceId={workspaceId}
                onMove={onMove}
              />
            )}
            <SettingsFields recipe={recipe} onMove={onMove} />
          </div>
          <DocumentFacts documentId={documentId} />
        </section>
      </div>
    </div>
  );
}
