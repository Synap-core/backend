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

import { Button } from "@heroui/react";
import { Lock, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { agentHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import type { Hold } from "../../../_lib/knowhow/agent-personality-writes";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import { HoldMark } from "../../../_lib/knowhow/hold-mark";
import {
  capped,
  personalityHref,
  personalityParts,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import { PersonalityIcon } from "../../../_lib/knowhow/knowhow-parts";
import { DoorChip } from "../../../_lib/object/door-chip";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { objectViewsT } from "../../../_lib/object/views/copy";
import {
  WriteRefusal,
  writeRefusalDetail,
} from "../../../_lib/receipt/write-refusal";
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
  whoWears,
  type KnownAgent,
  type Wearer,
} from "../_lib/personality-wearers";
import { AddAgentMenu, useWearing, WEARS, type Wears } from "../_lib/wearing";

const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/** A row's wearers shown before "+N", which opens the personality. */
const WEARERS_SHOWN = 5;

export default function PersonalitiesPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const ta = useT(AGENTS_CATALOGS);
  const tv = objectViewsT();
  const router = useRouter();

  const {
    personalities,
    rows,
    usage,
    list,
    agents,
    own,
    writes,
    defaultOf,
    change: changeWearing,
  } = useWearing();
  const skills = useAllSkills({ includeExpired: true });
  const known = skills.skills as readonly KnowhowSkillSource[] | null;
  const usageFailed = usage.filter((u) => u.isError);

  const [creating, setCreating] = useState(false);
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
                if (holders) changeWearing(p, holders, agentUserId, to);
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
                        slug={p.slug}
                        defaultOf={defaultOf}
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
  slug,
  defaultOf,
  worn,
  own,
  holdOfOwn,
  words,
  pending,
  onChange,
}: {
  name: string;
  slug: string;
  defaultOf: ReturnType<typeof useWearing>["defaultOf"];
  worn: { defaults: Wearer[]; also: Wearer[] };
  own: ReadonlyArray<KnownAgent & { label: string }>;
  holdOfOwn: (agentUserId: string) => Hold;
  words: Record<Wears, string>;
  pending: boolean;
  onChange: (agentUserId: string, to: Hold) => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  // The row's cap, defaults first; the rest is read on its page.
  const all = capped([...worn.defaults, ...worn.also], WEARERS_SHOWN);
  const groups = {
    default: all.shown.filter((w) => w.hold === "default"),
    also: all.shown.filter((w) => w.hold === "also"),
  };
  const nobody = all.total === 0;
  const hidden = all.total - all.shown.length;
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
      {hidden > 0 && (
        <Link
          href={personalityHref(slug)}
          aria-label={t("personality.moreAgents", { n: hidden })}
          onClick={(event) => event.stopPropagation()}
          className="inline-flex min-h-9 items-center rounded-md px-1.5 type-meta text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          +{hidden}
        </Link>
      )}
      <AddAgentMenu
        name={name}
        slug={slug}
        own={own}
        holdOfOwn={holdOfOwn}
        defaultOf={defaultOf}
        pending={pending}
        onChange={onChange}
      />
    </div>
  );
}
