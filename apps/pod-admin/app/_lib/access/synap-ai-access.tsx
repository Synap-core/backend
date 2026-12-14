"use client";

/**
 * What a person's Synap AI may do, on its page in Agents (founder, 3 Dec
 * 2026: "we need to consolidate this on pod-admin"). A Synap AI turn reads
 * and writes under ONE grant: the one on its pod-held key (decision 9bd40dfc;
 * `ensureSynapAiKey`), never narrowed by an app's. So this section reads THAT
 * key as the holder (`access.forHolder` kind key) and Change opens THAT key's
 * exact rows (`KeyPermissionsModal`: every family the access layer reads,
 * read / create / edit, and where), saved through `apiKeys.setGrants`. No
 * second grant store, no second editor: Intelligence › Your AI opens the same
 * modal on the same key. Nothing is granted until the person saves.
 */

import { useState, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { KeyPermissionsModal } from "../../(admin)/keys/_lib/key-permissions-modal";
import { AccessPanel } from "./access-panel";
import { ACCESS_CATALOGS } from "./copy";

export function SynapAiAccess({
  keyId,
  title,
  lead,
  everyArea,
}: {
  keyId: string;
  /** As `AccessPanel`'s: its page heads the rows with its role. */
  title?: string;
  lead?: ReactNode;
  everyArea?: boolean;
}) {
  const t = useT(ACCESS_CATALOGS);
  const utils = trpc.useUtils();
  const [choosing, setChoosing] = useState(false);
  const holder = { kind: "key", id: keyId } as const;
  return (
    <>
      <AccessPanel
        holder={holder}
        onChange={() => setChoosing(true)}
        title={title}
        lead={lead}
        everyArea={everyArea}
      />
      {choosing ? (
        <KeyPermissionsModal
          keyId={keyId}
          keyName={t("access.synapAi.name")}
          confinedSpaceId={null}
          onClose={() => {
            setChoosing(false);
            void utils.access.forHolder.invalidate(holder);
            void utils.access.refused.invalidate({ holder });
            void utils.synapAi.status.invalidate();
          }}
        />
      ) : null}
    </>
  );
}
