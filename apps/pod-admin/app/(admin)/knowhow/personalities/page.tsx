"use client";

/**
 * Know-how › Personalities — ways of working any agent can take on (founder,
 * 10 Dec 2026), each with who wears it (founder, 28 Dec 2026, decision
 * c4e710b9: "One row per personality, each listing only the agents that wear
 * it (and their default), with an add button. No empty columns."; it replaces
 * the personalities × agents grid, which on the live pod drew 52 agent
 * columns for one mark). One list, the same on a phone.
 *
 * A row: the personality's mark and name, what it brings ("3 skills · 1
 * rule"), and opens its page. On the same line (under it when it does not
 * fit), who wears it: a filled dot for the
 * agents whose default it is, a ring for the ones that can also be it, each
 * agent a chip that opens its page (namesakes say their computer or program).
 * Agents that wear nothing are never drawn; a personality nobody wears says
 * so in one quiet line. The reader's own agents are changed here (the writes
 * of the agent's Knows tab, `useAgentPersonalityWrites`): "Add" picks one of
 * them as default or "can also be", and their chips carry a remove control;
 * the others are read. It never changes access, said once under the title.
 *
 * Reads: `personalities.list` (rows), `agentUsers.list` + `roster` (names,
 * whose each is, its computer or program), `personalities.usedBy` once per
 * personality (who wears it), `skills.list` (what each brings). An unread
 * `usedBy` is never drawn as "no agent".
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownSection,
  DropdownTrigger,
} from "@heroui/react";
import { Check, Lock, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { agentHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  changeHold,
  useAgentPersonalityWrites,
  type Hold,
} from "../../../_lib/knowhow/agent-personality-writes";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import { HoldMark } from "../../../_lib/knowhow/hold-mark";
import {
  livePersonalities,
  personalityHref,
  personalityParts,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import { PersonalityIcon } from "../../../_lib/knowhow/knowhow-parts";
import { DoorChip } from "../../../_lib/object/door-chip";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { useAgentPeople } from "../../../_lib/object/views/agent-object";
import { objectViewsT } from "../../../_lib/object/views/copy";
import {
  WriteRefusal,
  writeRefusalDetail,
} from "../../../_lib/receipt/write-refusal";
import { agentListName, agentWakeSource } from "../../agents/_lib/agent-roster";
import { en as agentsEn, fr as agentsFr } from "../../agents/_lib/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { PersonalityForm } from "../_lib/personality-form";
import {
  holdOf,
  labelled,
  readerFirst,
  whoWears,
  type KnownAgent,
  type Wearer,
} from "../_lib/personality-wearers";

const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/** The two ways to wear a personality, in the order a row says them. */
const WEARS = ["default", "also"] as const;
type Wears = (typeof WEARS)[number];

export default function PersonalitiesPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const ta = useT(AGENTS_CATALOGS);
  const tv = objectViewsT();
  const router = useRouter();

  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const rows = useMemo(
    () => livePersonalities(personalities.data?.personalities ?? []),
    [personalities.data]
  );
  const skills = useAllSkills({ includeExpired: true });
  const known = skills.skills as readonly KnowhowSkillSource[] | null;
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
  const usageFailed = usage.filter((u) => u.isError);

  const [creating, setCreating] = useState(false);
  const writes = useAgentPersonalityWrites();
  const words: Record<Wears, string> = {
    default: t("personality.default"),
    also: tv("agent.pers.canAlso"),
  };

  const carriesOf = (p: (typeof rows)[number]): string => {
    const parts = known ? personalityParts(p, known) : null;
    return [
      parts && parts.skills.length > 0
        ? t("personality.marks.skills", { n: parts.skills.length })
        : null,
      parts && parts.rules.length > 0
        ? t("personality.marks.rules", { n: parts.rules.length })
        : null,
      p.scope === "person" ? t("personality.onlyYou") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  const loading = personalities.isLoading || list.isLoading;

  return (
    <PageShell>
      <PageHeader
        title={t("section.personalities")}
        description={
          <span className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden />
            {t("personality.lock")}
          </span>
        }
        actions={
          <Button
            size="sm"
            color="primary"
            radius="md"
            startContent={<Plus className="h-4 w-4" aria-hidden />}
            onPress={() => setCreating(true)}
          >
            {t("personality.new")}
          </Button>
        }
      />
      {creating && <PersonalityForm onClose={() => setCreating(false)} />}
      {loading ? (
        <ResourceRowSkeleton count={3} />
      ) : personalities.isError ? (
        <ResourceRowError
          message={t("personalities.failed")}
          onRetry={() => void personalities.refetch()}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message={t("personalities.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {list.isError && (
            <ResourceRowError
              message={ta("list.failed")}
              onRetry={() => void list.refetch()}
            />
          )}
          {usageFailed.length > 0 && (
            <ResourceRowError
              message={t("personality.usageFailed")}
              onRetry={() => usageFailed.forEach((u) => void u.refetch())}
            />
          )}
          {skills.isError && (
            <ResourceRowError
              message={t("skills.failed")}
              onRetry={() => skills.refetch()}
            />
          )}
          {writes.failed && (
            <WriteRefusal
              focus
              title={tv("agent.pers.writeFailed")}
              detail={writeRefusalDetail(writes.failed)}
            />
          )}

          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {rows.map((p, i) => {
              const holders = usage[i]?.data?.agents;
              const change = (agentUserId: string, to: Hold) => {
                if (!holders || writes.pending) return;
                void changeHold(writes, {
                  agentUserId,
                  slug: p.slug,
                  from: holdOf(holders, agentUserId),
                  to,
                });
              };
              const worn = whoWears(
                holders,
                agents,
                t("personality.unnamedAgent")
              );
              return (
                <ResourceRow
                  key={p.id}
                  Icon={PersonalityIcon}
                  primary={p.name}
                  secondary={carriesOf(p) || undefined}
                  onSelect={() => router.push(personalityHref(p.slug))}
                  wrap
                  actionsFlow
                  actions={
                    holders && worn ? (
                      <WhoWears
                        name={p.name}
                        worn={worn}
                        own={own}
                        holdOfOwn={(id) => holdOf(holders, id)}
                        words={words}
                        pending={writes.pending}
                        onChange={change}
                      />
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        </div>
      )}
    </PageShell>
  );
}

/**
 * Who wears one personality, at its row's end: the default's agents, then the
 * "can also be" ones, each group led by its mark; "No agent yet" when nobody
 * does; "Add" for the reader's own agents. Not drawn while unread.
 */
function WhoWears({
  name,
  worn,
  own,
  holdOfOwn,
  words,
  pending,
  onChange,
}: {
  name: string;
  worn: { defaults: Wearer[]; also: Wearer[] };
  own: ReadonlyArray<KnownAgent & { label: string }>;
  holdOfOwn: (agentUserId: string) => Hold;
  words: Record<Wears, string>;
  pending: boolean;
  onChange: (agentUserId: string, to: Hold) => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const tv = objectViewsT();
  const groups = { default: worn.defaults, also: worn.also };
  const nobody = worn.defaults.length === 0 && worn.also.length === 0;
  const addLabel = t("personality.addAgent", { name });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {WEARS.map((hold) =>
        groups[hold].length > 0 ? (
          <span
            key={hold}
            data-wears={hold}
            role="group"
            aria-label={words[hold]}
            className="flex flex-wrap items-center gap-1.5"
          >
            <HoldMark hold={hold} word={words[hold]} />
            {groups[hold].map((w) => (
              <DoorChip
                key={w.id}
                href={agentHref(w.id)}
                leading={<AgentMark name={w.name} ai={w.synapAi} />}
                label={w.label}
                onRemove={w.mine ? () => onChange(w.id, "none") : undefined}
                removeLabel={t("personality.removeAgent", {
                  agent: w.label,
                  name,
                })}
              />
            ))}
          </span>
        ) : null
      )}
      {nobody && (
        <span className="type-meta text-foreground/55">
          {t("personality.noAgent")}
        </span>
      )}
      {own.length > 0 && (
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
      )}
    </div>
  );
}
