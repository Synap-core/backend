"use client";

/**
 * Disconnect one of the caller's connections, from its own page (the move the
 * old "Connectors by space" grid held for a connection whose tool was
 * removed). The mutation takes the BROKER's connection id (`disconnectId` of
 * the `connectors.connection` read), never the registry id the page is keyed
 * by. Confirmed in the shared modal: what it does and what it leaves.
 */

import { addToast } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ConfirmModal } from "../../components/confirm-modal";
import { SOURCE_CATALOGS } from "./source-copy";

export function DisconnectModal({
  brokerConnectionId,
  name,
  orphan,
  isOpen,
  onClose,
  onDone,
}: {
  brokerConnectionId: string;
  name: string;
  /** Its tool was removed: the words say so. */
  orphan: boolean;
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const disconnect = trpc.connectors.disconnect.useMutation();
  const utils = trpc.useUtils();
  return (
    <ConfirmModal
      isOpen={isOpen}
      onClose={onClose}
      title={t("disconnect.title", { name })}
      consequence={t(
        orphan ? "disconnect.orphanConsequence" : "disconnect.consequence"
      )}
      confirmLabel={t(orphan ? "disconnect.orphanItem" : "disconnect.confirm")}
      isPending={disconnect.isPending}
      onConfirm={() =>
        disconnect.mutate(
          { connectionId: brokerConnectionId },
          {
            onSuccess: (r) => {
              addToast({
                title: t(
                  r.alreadyGone ? "disconnect.alreadyGone" : "disconnect.done"
                ),
                color: "default",
              });
              void utils.connectors.allConnections.invalidate();
              void utils.connectors.syncStatus.invalidate();
              void utils.connectors.sources.invalidate();
              onDone();
            },
            onError: (err) =>
              addToast({
                title: t("disconnect.failed"),
                description: readableError(err.message),
                color: "danger",
              }),
          }
        )
      }
    />
  );
}
