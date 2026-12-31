"use client";

/**
 * Who wears which personality, and changing it: the reads and the "Add" menu
 * the Personalities list and a personality's page share. The writes are
 * `useAgentPersonalityWrites` (the agent's Knows tab's). Setting a default
 * replaces the agent's old one, so the menu names it first ("now Dev") and a
 * toast names the change.
 */

import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownSection,
  DropdownTrigger,
} from "@heroui/react";
import { Check, Plus } from "lucide-react";
import { useMemo } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  changeHold,
  useAgentPersonalityWrites,
  type Hold,
} from "../../../_lib/knowhow/agent-personality-writes";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import { livePersonalities } from "../../../_lib/knowhow/knowhow-model";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { useAgentPeople } from "../../../_lib/object/views/agent-object";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { agentListName, agentWakeSource } from "../../agents/_lib/agent-roster";
import { en as agentsEn, fr as agentsFr } from "../../agents/_lib/copy";
import {
  holdOf,
  labelled,
  readerFirst,
  type KnownAgent,
  type PersonalityHolder,
} from "./personality-wearers";

const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/** The two ways to wear a personality, in the order a row says them. */
export const WEARS = ["default", "also"] as const;
export type Wears = (typeof WEARS)[number];

/** An agent of the reader's, as "Add" offers it. */
type OwnAgent = KnownAgent & { label: string };

export function useWearing() {
  const t = useT(KNOWHOW_CATALOGS);
  const ta = useT(AGENTS_CATALOGS);
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const rows = useMemo(
    () => livePersonalities(personalities.data?.personalities ?? []),
    [personalities.data]
  );
  const usage = trpc.useQueries((q) =>
    rows.map((p) =>
      q.personalities.usedBy(
        { slug: p.slug },
        { staleTime: 30_000, retry: false }
      )
    )
  );
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  const { viewerId, ownerName } = useAgentPeople();

  const agents = ((): Map<string, KnownAgent> => {
    const wakes = agentWakeSource(roster);
    return new Map(
      (list.data ?? []).map((row): [string, KnownAgent] => {
        const mine = !!viewerId && row.createdByUserId === viewerId;
        const program =
          wakes.status === "read"
            ? (wakes.byAgent.get(row.id)?.template?.label ?? null)
            : null;
        return [
          row.id,
          {
            id: row.id,
            name: agentListName(row, viewerId, ownerName, {
              synapAi: ta("synapAi.name"),
              synapAiOf: (owner) => ta("synapAi.of", { owner }),
            }),
            synapAi: !!row.isPersonalAgent,
            mine,
            // What tells namesakes apart, as the Agents page says it.
            detail:
              row.hostComputer?.name ??
              program ??
              (mine ? null : ownerName(row.createdByUserId)),
          },
        ];
      })
    );
  })();
  /** The reader's own agents: the only ones "Add" offers. */
  const own = labelled([...agents.values()].filter((a) => a.mine)).sort(
    readerFirst
  );

  const writes = useAgentPersonalityWrites();
  /** The personality an agent takes by default; unknown while unread. */
  const defaultOf = (agentUserId: string) =>
    rows.find((_, i) =>
      usage[i]?.data?.agents.some(
        (a) => a.agentUserId === agentUserId && a.isDefault
      )
    );
  const change = (
    personality: { slug: string; name: string },
    holders: readonly PersonalityHolder[],
    agentUserId: string,
    to: Hold
  ) => {
    if (writes.pending) return;
    const was = defaultOf(agentUserId);
    const agent = own.find((a) => a.id === agentUserId)?.label;
    void changeHold(
      writes,
      {
        agentUserId,
        slug: personality.slug,
        from: holdOf(holders, agentUserId),
        to,
      },
      was && was.slug !== personality.slug && agent
        ? () =>
            addToast({
              title: t("personality.defaultChanged", {
                agent,
                from: was.name,
                to: personality.name,
              }),
              color: "success",
            })
        : undefined
    );
  };

  return {
    personalities,
    rows,
    usage,
    list,
    agents,
    own,
    writes,
    defaultOf,
    change,
  };
}

/** "Add": pick one of the reader's agents, as default or "can also be". */
export function AddAgentMenu({
  name,
  slug,
  own,
  holdOfOwn,
  defaultOf,
  pending,
  onChange,
}: {
  name: string;
  slug: string;
  own: readonly OwnAgent[];
  holdOfOwn: (agentUserId: string) => Hold;
  defaultOf: (
    agentUserId: string
  ) => { slug: string; name: string } | undefined;
  pending: boolean;
  onChange: (agentUserId: string, to: Hold) => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const tv = objectViewsT();
  const words: Record<Wears, string> = {
    default: t("personality.default"),
    also: tv("agent.pers.canAlso"),
  };
  const addLabel = t("personality.addAgent", { name });
  if (own.length === 0) return null;
  /** The default it would replace, said before it is replaced. */
  const replaces = (agentUserId: string) => {
    const now = defaultOf(agentUserId);
    return now && now.slug !== slug
      ? t("personality.nowDefault", { name: now.name })
      : undefined;
  };
  return (
    <Dropdown placement="bottom-start">
      <DropdownTrigger>
        <Button
          size="sm"
          radius="md"
          variant="light"
          aria-label={addLabel}
          isDisabled={pending}
          startContent={<Plus className="h-3.5 w-3.5" aria-hidden />}
        >
          {tv("agent.pers.add")}
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={addLabel}
        onAction={(key) => {
          const [to, id] = String(key).split("|");
          if (id && (to === "default" || to === "also")) onChange(id, to);
        }}
      >
        {WEARS.map((hold) => (
          <DropdownSection key={hold} title={words[hold]}>
            {own.map((a) => (
              <DropdownItem
                key={`${hold}|${a.id}`}
                textValue={a.label}
                description={hold === "default" ? replaces(a.id) : undefined}
                startContent={<AgentMark name={a.name} ai={a.synapAi} />}
                endContent={
                  holdOfOwn(a.id) === hold ? (
                    <Check className="h-4 w-4" aria-hidden />
                  ) : null
                }
              >
                {a.label}
              </DropdownItem>
            ))}
          </DropdownSection>
        ))}
      </DropdownMenu>
    </Dropdown>
  );
}
