"use client";

/**
 * `MakePageSheet` — the one sheet that turns a document into a page, wherever
 * it is opened from (the document page's door today; the document's menu, the
 * command bar and the Pages empty state use the SAME sheet by passing a
 * document and `isOpen`).
 *
 * ONE state at a time:
 *   choose  Look (3 radios) + "Make it" (the one filled button) + Close: 5
 *   making  the same sheet, "Make it" busy
 *   failed  the choose state with the failure (never an empty result), "Make
 *           it" again to retry
 *   made    "Open the page" (the one filled button) + "Back to the document": 2
 */

import { useState } from "react";
import Link from "next/link";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Radio,
  RadioGroup,
} from "@heroui/react";
import { PAGE_LOOKS, type PageLook } from "@synap-core/types/documents";
import {
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ErrorNote } from "../copy-button";
import { MAKE_PAGE_CATALOGS } from "./copy";
import { useMakePage } from "./use-make-page";

export function MakePageSheet({
  isOpen,
  onClose,
  documentId,
  title,
}: {
  isOpen: boolean;
  onClose: () => void;
  documentId: string;
  /** The document's name, for the sheet's heading. */
  title: string;
}) {
  const t = useT(MAKE_PAGE_CATALOGS);
  const locale = useConsoleLocale();
  const [look, setLook] = useState<PageLook>("page");
  const make = useMakePage();
  const made = make.data ?? null;

  const close = () => {
    if (make.isPending) return;
    onClose();
    make.reset();
  };
  const refused = make.error?.data?.code === "FORBIDDEN";

  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      size="md"
      placement="center"
      isDismissable={!make.isPending}
      hideCloseButton
    >
      <ModalContent>
        {made ? (
          <>
            <ModalHeader>{resolveObjectNoun("html", locale)}</ModalHeader>
            <ModalBody>
              <p className="type-caption text-foreground/70">
                {made.outcome === "created"
                  ? t("made.created", { title })
                  : t("made.regenerated")}
              </p>
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={close}>
                {t("made.back")}
              </Button>
              <Button
                as={Link}
                href={`/open/document/${made.pageId}`}
                color="primary"
              >
                {resolveActionLabel("open", "imperative", locale)}{" "}
                {resolveObjectNoun("html", locale).toLowerCase()}
              </Button>
            </ModalFooter>
          </>
        ) : (
          <>
            <ModalHeader>{t("sheet.title", { title })}</ModalHeader>
            <ModalBody>
              <p className="type-caption text-foreground/70">
                {t("sheet.lead")}
              </p>
              <RadioGroup
                aria-label={t("sheet.look.label")}
                value={look}
                isDisabled={make.isPending}
                onValueChange={(v) => {
                  if ((PAGE_LOOKS as readonly string[]).includes(v))
                    setLook(v as PageLook);
                }}
              >
                {PAGE_LOOKS.map((l) => (
                  <Radio key={l} value={l} description={t(`look.${l}.line`)}>
                    {t(`look.${l}`)}
                  </Radio>
                ))}
              </RadioGroup>
              {make.isError && (
                <ErrorNote
                  message={refused ? t("sheet.refused") : t("sheet.failed")}
                />
              )}
            </ModalBody>
            <ModalFooter>
              <Button
                variant="light"
                isDisabled={make.isPending}
                onPress={close}
              >
                {resolveActionLabel("close", "imperative", locale)}
              </Button>
              <Button
                color="primary"
                isLoading={make.isPending}
                onPress={() => make.mutate({ documentId, look })}
              >
                {make.isPending ? t("sheet.making") : t("sheet.make")}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
