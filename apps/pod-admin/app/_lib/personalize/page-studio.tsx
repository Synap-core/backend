"use client";

/**
 * The full page: the panel's settings beside a large preview. A second host of
 * the SAME `PanelState` (`page-door.tsx` holds it), drawn with the panel's own
 * parts, so what is chosen in one is chosen in the other and nothing is made
 * by opening it.
 *
 * It only sets up. Back, Esc and "Share…" lead to the panel, which holds the
 * steps that make, save and share: there is one of each.
 *
 * At most 15 controls, ONE filled (counted in `personalize.dom.test.tsx`).
 * On a narrow window the settings come first, then the preview, and the whole
 * scrolls; the bar with "Share…" stays.
 */

import { useState } from "react";
import { Button, Modal, ModalContent } from "@heroui/react";
import { ArrowLeft } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { PERSONALIZE_CATALOGS } from "./copy";
import { More, NameTemplate } from "./more-menu";
import { PdfFile, Preview } from "./page-preview";
import {
  currentRecipe,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SettingsFields } from "./settings-fields";
import { TemplateGallery } from "./template-gallery";
import { TypeTabs } from "./type-tabs";
import { useMyTemplates } from "./use-my-templates";

export interface PageStudioProps {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  /** Back to the document, where the panel is open. */
  onClose: () => void;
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
  documentId,
  title,
  workspaceId,
}: PageStudioProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  const recipe = currentRecipe(state);
  const mine = useMyTemplates();
  const [naming, setNaming] = useState(false);
  return (
    <div className="flex h-dvh min-h-0 w-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-foreground/[0.06] px-3 py-2 sm:px-4">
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
          title={title}
          className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground"
        >
          {title}
        </h1>
        <div className="max-sm:order-last max-sm:w-full">
          <TypeTabs type={state.type} onMove={onMove} />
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
            <Button
              size="sm"
              color="primary"
              radius="md"
              className="shrink-0"
              onPress={() => {
                onMove({ do: "share" });
                onClose();
              }}
            >
              {t("act.share")}
            </Button>
          </>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col max-lg:overflow-y-auto lg:flex-row-reverse">
        <section
          aria-label={t("full.settings")}
          className="flex shrink-0 flex-col gap-4 p-4 lg:w-96 lg:overflow-y-auto lg:border-l lg:border-foreground/[0.06]"
        >
          {naming && (
            <NameTemplate
              mine={mine}
              recipe={recipe}
              onDone={() => setNaming(false)}
            />
          )}
          <TemplateGallery recipe={recipe} onMove={onMove} />
          <SettingsFields recipe={recipe} onMove={onMove} />
          {recipe.type === "pdf" && <PdfFile documentId={documentId} />}
        </section>
        <section
          aria-label={t("full.preview")}
          className="flex min-w-0 flex-col p-4 max-lg:h-[70dvh] max-lg:shrink-0 lg:min-h-0 lg:flex-1"
        >
          <Preview
            documentId={documentId}
            workspaceId={workspaceId}
            recipe={recipe}
            large
          />
        </section>
      </div>
    </div>
  );
}
