"use client";

/**
 * A document's ⋯ menu: Delete (`documents.delete`, the governed soft delete).
 *
 * No confirm: nothing is lost, and the toast carries Undo
 * (`documents.restore`) for `UNDO_WINDOW_MS`. Where the pod's rule asks for a
 * yes first, the pod files a request and the toast says so, with its door. A
 * refusal (the body of a record, a shared document) says what to do instead.
 * The page stays where it is: read again, it says the document is gone, and
 * Undo brings it back in place.
 */

import {
  addToast,
  Button,
  closeToast,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { ambientCatalogLocale, createT } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { personError } from "../../person-error";
import { UNDO_WINDOW_MS } from "../../receipt/decision-receipt";
import { showReceipt } from "../../receipt/decision-receipt-toast";
import { DOCUMENT_DELETE_CATALOGS, REFUSED_WORDS } from "./copy";

function useReadAgain() {
  const utils = trpc.useUtils();
  return (documentId: string) => {
    void utils.documents.get.invalidate({ documentId });
    void utils.documents.list.invalidate();
    void utils.proposals.invalidate();
  };
}

export function DocumentMoreMenu({ documentId }: { documentId: string }) {
  const t = useT(DOCUMENT_DELETE_CATALOGS);
  const locale = useConsoleLocale();
  const readAgain = useReadAgain();
  // The callbacks sit on the mutation, not the call: the menu goes away with
  // the document, before the answer is drawn.
  const remove = trpc.documents.delete.useMutation({
    onSuccess: (answer) => {
      if (answer.status === "proposed") {
        showReceipt({
          title: t("proposed"),
          description: t("proposed.hint"),
          tone: "default",
          undo: false,
          action: {
            label: resolveActionLabel("review", "imperative", locale),
            href: `/proposal/${encodeURIComponent(answer.proposalId)}`,
          },
        });
      } else {
        const holder: { key: string | null } = { key: null };
        holder.key = addToast({
          title: t("deleted"),
          description: t("deleted.hint"),
          color: "default",
          timeout: UNDO_WINDOW_MS,
          endContent: (
            <UndoDocumentDelete
              documentId={documentId}
              onAnswered={() => {
                if (holder.key) closeToast(holder.key);
              }}
            />
          ),
        });
      }
      readAgain(documentId);
    },
    onError: (err) => {
      const code = (err.data as { reasonCode?: unknown } | null | undefined)
        ?.reasonCode;
      const refused =
        typeof code === "string" ? REFUSED_WORDS[code] : undefined;
      showReceipt({
        title: t("delete.failed"),
        description: refused ? t(refused) : personError(err),
        tone: "danger",
        undo: false,
      });
    },
  });

  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          size="sm"
          radius="md"
          variant="light"
          isIconOnly
          isLoading={remove.isPending}
          aria-label={t("more")}
          data-document-more=""
        >
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("more")}>
        <DropdownItem
          key="delete"
          className="text-danger"
          color="danger"
          onPress={() => remove.mutate({ documentId })}
        >
          {resolveActionLabel("delete", "imperative", locale)}
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  );
}

/**
 * The toast's Undo. It outlives the menu, so it reads the pod itself. Toasts
 * are drawn outside the locale provider: its words follow the ambient locale,
 * as every receipt's do (`receiptT`).
 */
export function UndoDocumentDelete({
  documentId,
  onAnswered,
}: {
  documentId: string;
  onAnswered: () => void;
}) {
  const locale = ambientCatalogLocale();
  const t = createT(locale, DOCUMENT_DELETE_CATALOGS);
  const readAgain = useReadAgain();
  const restore = trpc.documents.restore.useMutation({
    onSuccess: () => {
      showReceipt({ title: t("restored"), tone: "success", undo: false });
      readAgain(documentId);
      onAnswered();
    },
    onError: (err) => {
      showReceipt({
        title: t("restore.failed"),
        description: personError(err),
        tone: "danger",
        undo: false,
      });
      onAnswered();
    },
  });
  return (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      isLoading={restore.isPending}
      onPress={() => restore.mutate({ documentId })}
    >
      {resolveActionLabel("undo", "imperative", locale)}
    </Button>
  );
}
