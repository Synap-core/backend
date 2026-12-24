"use client";

/**
 * What an AI agent may do, on its page in Agents (founder, 19 Dec 2026: one
 * way for EVERY AI, not only Synap AI). The rows are `AccessPanel`'s; its
 * main action, Change role, opens the ONE access chooser
 * (`AgentAccessChooser`): the roles, Normal for an agent with no grant yet,
 * the area levels one step under Customise. A role is saved as the agent's
 * one limit: every live key it holds, through `access.change {kind: 'role'}`
 * (BE-3, decision 5), then its posture.
 *
 * The chooser starts from what the agent holds now: its live keys' grants as
 * `apiKeys.list` serves them to the person it acts for. When that list holds
 * no live key of it (another member's agent read by a pod admin, an agent
 * with no working key, the list failed), nothing is guessed: Change keeps the
 * area editor (`AccessEditor`, `access.change {kind: 'areas'}`), the door
 * that already works for every agent.
 */

import { useMemo, useState, type ReactNode } from "react";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { AccessPanel } from "./access-panel";
import { useHolderAccess } from "./access-summary";
import { AgentAccessChooser } from "./agent-access-chooser";
import { agentLiveGrants, type ListedKey } from "./agent-access-model";
import { ACCESS_CATALOGS } from "./copy";

export function AgentAccess({
  agentUserId,
  title,
  lead,
  everyArea,
}: {
  agentUserId: string;
  /** As `AccessPanel`'s: its page heads the rows with its role. */
  title?: string;
  lead?: ReactNode;
  everyArea?: boolean;
}) {
  const t = useT(ACCESS_CATALOGS);
  const utils = trpc.useUtils();
  const holder = { kind: "agent", id: agentUserId } as const;
  const [choosing, setChoosing] = useState(false);
  const reading = useHolderAccess(holder);
  const keys = trpc.apiKeys.list.useQuery(undefined, { staleTime: 30_000 });
  const grants = useMemo(
    () =>
      keys.data
        ? agentLiveGrants(
            keys.data as unknown as readonly ListedKey[],
            agentUserId,
            Date.now()
          )
        : null,
    [keys.data, agentUserId]
  );
  const name = (reading.data as { holder?: { name?: string } } | undefined)
    ?.holder?.name;
  const chooses = grants !== null && !!name;
  return (
    <>
      <AccessPanel
        holder={holder}
        onChange={chooses ? () => setChoosing(true) : undefined}
        changeLabel={chooses ? t("access.panel.changeRole") : undefined}
        title={title}
        lead={lead}
        everyArea={everyArea}
      />
      {chooses ? (
        <AgentAccessChooser
          isOpen={choosing}
          agentUserId={agentUserId}
          name={name}
          grants={grants}
          onClose={() => {
            setChoosing(false);
            void utils.access.forHolder.invalidate(holder);
            void utils.access.refused.invalidate({ holder });
            void utils.apiKeys.list.invalidate();
          }}
        />
      ) : null}
    </>
  );
}
