"use client";

/**
 * What a person's Synap AI may do, on its page in Agents (founder, 3 Dec
 * 2026: "we need to consolidate this on pod-admin"). A Synap AI turn reads
 * and writes under ONE grant: the one on its pod-held key (decision 9bd40dfc;
 * `ensureSynapAiKey`), never narrowed by an app's. So this section reads THAT
 * key as the holder (`access.forHolder` kind key) and Change role opens the
 * ONE access chooser on it (`AgentAccessChooser`: the roles, the
 * kind-by-kind rows only under Customise), saved as a role on the agent and
 * its posture. No second grant store, no
 * second editor: Intelligence › Your AI opens the same chooser on the same
 * key. Nothing is granted until the person saves.
 */

import { useState, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { AccessPanel } from "./access-panel";
import { AgentAccessChooser } from "./agent-access-chooser";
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
  // Its live grants and agent: the same read the chat gate and Your AI use.
  const status = trpc.synapAi.status.useQuery(undefined, { staleTime: 30_000 });
  const own = status.data?.keyId === keyId ? status.data : null;
  const holder = { kind: "key", id: keyId } as const;
  return (
    <>
      <AccessPanel
        holder={holder}
        onChange={() => setChoosing(true)}
        changeLabel={t("access.panel.changeRole")}
        title={title}
        lead={lead}
        everyArea={everyArea}
      />
      {own ? (
        <AgentAccessChooser
          isOpen={choosing}
          keyId={keyId}
          agentUserId={own.agentUserId}
          name={t("access.synapAi.name")}
          grants={own.grants}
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
