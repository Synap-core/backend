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
 * with no working key, the list failed), the same chooser starts from the
 * pod's own reading (its role and where it acts, `reachAsGrants`): the role
 * door writes its keys on the pod, so it needs no list. An agent with no
 * working key is refused there, in words ("Connect it first").
 */

import { useMemo, useState, type ReactNode } from "react";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { AccessPanel } from "./access-panel";
import { useHolderAccess } from "./access-summary";
import { AgentAccessChooser } from "./agent-access-chooser";
import {
  agentLiveGrants,
  reachAsGrants,
  type ListedKey,
} from "./agent-access-model";
import type { AccessReadingLike } from "./access-view";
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
  const data = reading.data as AccessReadingLike | undefined;
  const name = data?.holder.name;
  const spaces = data?.where.spaces;
  // Null while the key list is read: the chooser never starts from half.
  const listRead = keys.data !== undefined || keys.isError;
  const grants = useMemo(() => {
    if (!listRead || !spaces) return null;
    const listed = keys.data
      ? agentLiveGrants(
          keys.data as unknown as readonly ListedKey[],
          agentUserId,
          Date.now()
        )
      : null;
    return listed ?? reachAsGrants(spaces);
  }, [listRead, keys.data, spaces, agentUserId]);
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
